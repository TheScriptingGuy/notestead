// M3-S3 M3-AC5 with the REAL pinned CLI (docs/test-plans/M3-S3.md; docs/backlog/M3.md §M3-S3). A throwaway joplin/server
// behind the `web` image, E2EE "other device" sessions (tests/fixtures/m1-s5/device, tests/fixtures/m3-s3/device-join.mjs)
// and the real supervisor in this process (support.ts). One fresh server user per test.
//   ac5-01 after the initial cycle, a notebook, a note, a to-do (todo_due), a tag on the note and an attachment the other
//          device created are returned decrypted by the REST API; GET /resources/:id/file, read through the resource hold
//          (withApi(fn, { resource: id }), ADR-0003 A9 §1, O16 = A) right at `ready`, returns the original bytes. Alongside, A9 §1's
//          measurement: the time from `ready` to encryption_blob_encrypted 0 and to the file's 200 (ac5-01-blob-timing.json). The
//          server holds them encrypted (control: the wire really was E2EE). Positive control of ac5-neg's scan: the
//          plaintext marker is in the CLI profile.
//   ac5-02 items the other device creates while the headless serves are returned decrypted after ONE cycle, the file through
//          the resource hold right after the cycle (control:
//          absent before it); a note written through REST before the cycle is on the server with encryption_applied: 1
//          after it, its plaintext is not in the server's item, and the other device reads it back decrypted.
//   ac5-neg a wrong e2ee_master_password secret: /healthz 503 {"state":"degraded","reason":"e2ee-password"}; no crash loop
//          (every `e2ee decrypt` start ≥ 59 s after the previous one, never reason crash-loop, the supervisor never exits);
//          items stay encrypted (no plaintext marker anywhere in the CLI profile); the password is in no line the
//          supervisor wrote; the server's info.json (master keys, active key, PPK) is unchanged.
import { afterAll, beforeAll, describe, expect, test } from '@jest/globals';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { holdsFor } from '../../support/poll.ts';
import { createBack, createUser, deviceImage, makeSecret, removeBack, startStack } from '../support/headless.ts';
import type { Back, HeadlessStack, Secret, User } from '../support/headless.ts';
import { createStack, teardownStack, waitFor } from '../support/podman.ts';
import type { Stack } from '../support/podman.ts';
import {
	apiBytes, apiGet, attachmentBytes, bootSupervisor, createRestNote, filesContaining, folderIdByTitle, items, joinDevice,
	readFileHeld, secretsIn, seedRich, serverEncryptionApplied, serverRaw, serverSyncInfo, sha256, stopSupervisor, tag, uniqueWord,
} from './support.ts';
import type { Api, RichSeed, Running } from './support.ts';

interface Decrypted {
	folder: { found: boolean; encryptionApplied?: unknown };
	note: { status: number; title?: unknown; body?: unknown; encryptionApplied?: unknown; parentIsFolder: boolean };
	tag: { found: boolean; encryptionApplied?: unknown; onNote: boolean };
	resource: { count: number; encryptionApplied?: unknown; fileStatus: number; sha256: string };
}

// Everything AC5 names, read through the Data API: the items in one queued call, then the attachment's file through the
// resource hold (ADR-0003 A9 §1, O16 = A), with no retry in the test.
const readDecrypted = async (r: Running, want: { folder: string; noteId: string; tagTitle: string; attachmentNoteId: string }): Promise<Decrypted> => {
	const got = await readItems(r, want);
	const rid = got.resourceId;
	const file = rid ? await readFileHeld(r, rid) : { status: 0, bytes: Buffer.alloc(0) };
	return { ...got.decrypted, resource: { ...got.decrypted.resource, fileStatus: file.status, sha256: sha256(file.bytes) } };
};

const readItems = (r: Running, want: { folder: string; noteId: string; tagTitle: string; attachmentNoteId: string }): Promise<{ decrypted: Decrypted; resourceId?: string }> => r.withApi(async (api: Api) => {
	const folders = items((await apiGet(api, '/folders?fields=id,title,encryption_applied&limit=100')).body);
	const folder = folders.find(f => f.title === want.folder);
	const note = await apiGet(api, `/notes/${want.noteId}?fields=id,title,body,parent_id,encryption_applied`);
	const tags = items((await apiGet(api, '/tags?fields=id,title,encryption_applied&limit=100')).body);
	const t = tags.find(x => x.title === want.tagTitle);
	const tagNotes = t ? items((await apiGet(api, `/tags/${String(t.id)}/notes?fields=id`)).body).map(n => n.id) : [];
	const resources = items((await apiGet(api, `/notes/${want.attachmentNoteId}/resources?fields=id,encryption_applied`)).body);
	return {
		resourceId: resources[0] ? String(resources[0].id) : undefined,
		decrypted: {
			folder: { found: folder !== undefined, encryptionApplied: folder?.encryption_applied },
			note: { status: note.status, title: note.body.title, body: note.body.body, encryptionApplied: note.body.encryption_applied, parentIsFolder: folder !== undefined && note.body.parent_id === folder.id },
			tag: { found: t !== undefined, encryptionApplied: t?.encryption_applied, onNote: tagNotes.includes(want.noteId) },
			resource: { count: resources.length, encryptionApplied: resources[0]?.encryption_applied, fileStatus: 0, sha256: '' },
		},
	};
});

// ADR-0003 A9 §1's measurement: from `ready`, poll the resource and its file (plain calls, no hold) every 250 ms for up to 60 s,
// recording when the blob reads encryption_blob_encrypted 0 and when the file first answers 200 (null: not within 60 s).
interface BlobTiming {
	readyAt: string;
	blobDecryptedAfterMs: number | null;
	fileOkAfterMs: number | null;
	polls: number;
	firstState?: unknown;
}
const measureBlob = async (r: Running, rid: string, readyAt: number): Promise<BlobTiming> => {
	let blobAt: number | null = null;
	let fileAt: number | null = null;
	let polls = 0;
	let firstState: unknown;
	await waitFor('the blob decrypted and its file answering 200 (A9 §1 measurement)', async () => {
		const probe = await r.withApi(async api => ({ state: (await apiGet(api, `/resources/${rid}?fields=encryption_applied,encryption_blob_encrypted`)).body, file: (await apiBytes(api, `/resources/${rid}/file`)).status }));
		polls++;
		if (firstState === undefined) firstState = { ...probe.state, file: probe.file };
		if (blobAt === null && probe.state.encryption_blob_encrypted === 0) blobAt = Date.now() - readyAt;
		if (fileAt === null && probe.file === 200) fileAt = Date.now() - readyAt;
		return blobAt !== null && fileAt !== null ? true : undefined;
	}, { timeoutMs: Math.max(1_000, 60_000 - (Date.now() - readyAt)), intervalMs: 250 }).catch(() => undefined);
	return { readyAt: new Date(readyAt).toISOString(), blobDecryptedAfterMs: blobAt, fileOkAfterMs: fileAt, polls, firstState };
};

const expectDecrypted = (got: Decrypted, want: { title: string; body: string; sha256: string }): void => {
	expect(got).toEqual({
		folder: { found: true, encryptionApplied: 0 },
		note: { status: 200, title: want.title, body: want.body, encryptionApplied: 0, parentIsFolder: true },
		tag: { found: true, encryptionApplied: 0, onNote: true },
		resource: { count: 1, encryptionApplied: 0, fileStatus: 200, sha256: want.sha256 },
	});
};

describe('M3-S3 M3-AC5 E2EE decrypt with the real CLI and a throwaway server (in-process supervisor)', () => {
	let stack: Stack | undefined;
	let back: Back | undefined;
	let hs: HeadlessStack;
	const running: { r: Running; secrets: Secret[] }[] = [];
	const logsDir = (): string => join(stack?.logsDir ?? '/tmp', 'm3-s3');

	beforeAll(async () => {
		stack = createStack('m3s3e2ee', 'm3-s3');
		back = createBack(stack);
		hs = await startStack(stack, back);
		deviceImage();
	}, 60 * 60_000);

	afterAll(async () => {
		for (const { r, secrets } of running) await stopSupervisor(r, logsDir(), secrets);
		teardownStack(stack);
		removeBack(back);
	}, 5 * 60_000);

	const boot = async (label: string, user: User, master: Secret, secrets: Secret[], extra: { waitServing?: boolean; env?: Record<string, string> } = {}): Promise<Running> => {
		const list: Running[] = [];
		const p = bootSupervisor(hs, { label, user, master, secrets, logsDir: logsDir(), ...extra }, list);
		// Registered for teardown as soon as runSupervisor returned, even if the wait for `serving` fails.
		const r = await p.finally(() => {
			for (const x of list) running.push({ r: x, secrets });
		});
		return r;
	};

	test('ac5-01 (M3-AC5) after the initial cycle the other device\'s notebook, note, to-do, tag and attachment are returned decrypted; the attachment file has the original bytes', async () => {
		const user = await createUser(hs.server);
		const master = makeSecret('e2ee_master_password');
		const seed: RichSeed = seedRich(hs, user, master, 'ac5-01', logsDir());
		// Control: the server holds the device's items encrypted (the fixture really used E2EE).
		for (const id of [seed.note.id, seed.todo.id, seed.attachment.noteId]) expect((await serverEncryptionApplied(hs, user, id)).encryptionApplied).toBe('1');

		const r = await boot('ac5-01', user, master, [user.password, master]);
		const readyAt = Date.now();
		const want = { folder: seed.folder, noteId: seed.note.id, tagTitle: seed.tag.title, attachmentNoteId: seed.attachment.noteId };
		const listed = await readItems(r, want);
		// The held read right at `ready`, and A9 §1's measurement alongside it (both run to the end before any assertion).
		const [held, timing] = await Promise.allSettled([readDecrypted(r, want), listed.resourceId ? measureBlob(r, listed.resourceId, readyAt) : Promise.reject(new Error('no resource listed'))]);
		mkdirSync(logsDir(), { recursive: true });
		writeFileSync(join(logsDir(), 'ac5-01-blob-timing.json'), JSON.stringify(timing.status === 'fulfilled' ? timing.value : { error: String(timing.reason) }, null, 1));
		if (held.status === 'rejected') throw held.reason;
		expectDecrypted(held.value, { title: seed.note.title, body: seed.note.body, sha256: seed.attachment.sha256 });
		const todo = await r.withApi(async api => (await apiGet(api, `/notes/${seed.todo.id}?fields=title,is_todo,todo_due,encryption_applied`)).body);
		expect({ title: todo.title, is_todo: todo.is_todo, todo_due: todo.todo_due, encryption_applied: todo.encryption_applied }).toEqual({ title: seed.todo.title, is_todo: 1, todo_due: seed.todo.due, encryption_applied: 0 });
		// The attachment's blob on the server is not the original bytes (encrypted), the one the Data API serves is.
		const rid = await r.withApi(async api => String(items((await apiGet(api, `/notes/${seed.attachment.noteId}/resources?fields=id`)).body)[0]?.id));
		const blob = await serverRaw(hs, user, `root:/.resource/${rid}`);
		expect({ status: blob.status, same: sha256(blob.body) === seed.attachment.sha256 }).toEqual({ status: 200, same: false });
		// Positive control for ac5-neg's profile scan: decrypted data lives in the profile, and the scan finds it.
		expect(filesContaining(r.profileDir, { body: seed.note.word, title: seed.note.title })).toEqual(['body', 'title']);
	}, 30 * 60_000);

	test('ac5-02 (M3-AC5) items created on the other device while the headless serves are decrypted after one cycle; a REST-written note is stored encrypted on the server after it', async () => {
		const user = await createUser(hs.server);
		const master = makeSecret('e2ee_master_password');
		const seed = seedRich(hs, user, master, 'ac5-02', logsDir());
		const r = await boot('ac5-02', user, master, [user.password, master]);

		// A note written through REST before the cycle (control: not on the server yet).
		const t = tag();
		const restTitle = `M3-S3 REST note ${t}`;
		const restBody = `Written through the Data API ${uniqueWord('m3s3rest')}`;
		const restId = await createRestNote(r, await folderIdByTitle(r, seed.folder), restTitle, restBody);
		expect((await serverEncryptionApplied(hs, user, restId)).status).toBe(404);

		// The other device, a new session on the same account, adds a notebook, a note, a tag and an attachment.
		const bytes = attachmentBytes();
		const add = {
			folder: `M3-S3 later folder ${t}`,
			notes: [{ title: `M3-S3 later note ${t}`, body: `Later body ${t} ${uniqueWord('m3s3later')}` }],
			tag: { title: `m3s3latertag${t}`, note: `M3-S3 later note ${t}` },
			attachment: { note: `M3-S3 later attachment ${t}`, fileName: `m3s3-later-${t}.bin`, bytes },
		};
		const joined = joinDevice(hs, user, master, 'ac5-02-add', { add }, logsDir());
		const later = joined.added?.notes[0];
		const laterAttachment = joined.added?.attachmentNote;
		if (!later || !laterAttachment) throw new Error(`the joining device reported no added notes: ${JSON.stringify(joined)}`);
		// Fixture post-condition: uploaded encrypted with the account's key.
		expect((await serverEncryptionApplied(hs, user, later.id)).encryptionApplied).toBe('1');
		// Control: the headless does not have them before the cycle.
		expect(await r.withApi(async api => (await apiGet(api, `/notes/${later.id}?fields=id`)).status)).toBe(404);

		await r.sup.strategy.requestSync('manual');
		expect(r.sup.strategy.status().state).toBe('serving');

		expectDecrypted(await readDecrypted(r, { folder: add.folder, noteId: later.id, tagTitle: add.tag.title, attachmentNoteId: laterAttachment.id }), { title: add.notes[0].title, body: add.notes[0].body, sha256: sha256(bytes) });

		// The REST note on the server after the cycle: encrypted, no plaintext.
		const stored = await serverEncryptionApplied(hs, user, restId);
		expect({ status: stored.status, encryptionApplied: stored.encryptionApplied, title: stored.text.includes(restTitle), body: stored.text.includes(restBody) })
			.toEqual({ status: 200, encryptionApplied: '1', title: false, body: false });
		// …and encrypted with the account's master key: the other device decrypts it.
		const read = joinDevice(hs, user, master, 'ac5-02-read', { read: [restId] }, logsDir());
		const text = read.read?.find(x => x.id === restId)?.text ?? '';
		expect({ title: text.includes(restTitle), body: text.includes(restBody) }).toEqual({ title: true, body: true });
	}, 30 * 60_000);

	test('ac5-neg (M3-AC5 NEG) a wrong master password secret: degraded e2ee-password, no crash loop, items stay encrypted, the password is never logged, info.json unchanged', async () => {
		const user = await createUser(hs.server);
		const master = makeSecret('e2ee_master_password');
		const wrong = makeSecret('e2ee_master_password_wrong');
		const seed = seedRich(hs, user, master, 'ac5-neg', logsDir());
		const infoBefore = await serverSyncInfo(hs, user);
		const secrets = [user.password, master, wrong];
		const r = await boot('ac5-neg', user, wrong, secrets, { waitServing: false });

		// Every /healthz answer from the start, 4 per second.
		const health: { t: number; status: number; state?: unknown; reason?: unknown; error?: string }[] = [];
		let observing = true;
		const sampler = waitFor('the /healthz sampler', async () => {
			try {
				const h = await r.healthz();
				health.push({ t: Date.now(), status: h.status, state: h.body.state, reason: h.body.reason });
			} catch (error) {
				health.push({ t: Date.now(), status: 0, error: String(error) });
			}
			return observing ? undefined : true;
		}, { timeoutMs: 20 * 60_000, intervalMs: 250 });
		const isPasswordDegraded = (h: { status: number; state?: unknown; reason?: unknown }): boolean => h.status === 503 && h.state === 'degraded' && h.reason === 'e2ee-password';
		const decryptStarts = (): number[] => r.events.filter(e => e.kind === 'start' && e.name === 'e2ee decrypt').map(e => e.t);
		// A retry of `e2ee decrypt` sooner than 59 s after the previous one is the crash loop itself: fail at once.
		const crashLoop = (): string | undefined => {
			const d = decryptStarts();
			const fast = d.slice(1).map((t, i) => t - d[i]).filter(g => g < 59_000);
			return fast.length > 0 ? `crash loop: e2ee decrypt restarted after ${JSON.stringify(fast)} ms (${d.length} starts); /healthz now ${JSON.stringify(health[health.length - 1])}` : undefined;
		};
		try {
			const degradedAt = await waitFor('/healthz 503 {"state":"degraded","reason":"e2ee-password"}', async () => health.find(isPasswordDegraded)?.t, { timeoutMs: 8 * 60_000, intervalMs: 500, failFast: crashLoop })
				.catch((error: unknown) => {
					const seen = [...new Set(health.map(h => `${h.status} ${String(h.state)}${h.reason ? `/${String(h.reason)}` : ''}`))];
					const decrypts = r.events.filter(e => e.kind === 'start' && e.name === 'e2ee decrypt').length;
					throw new Error(`${(error as Error).message}; /healthz answers seen: ${JSON.stringify(seen)}; e2ee decrypt starts: ${decrypts}; exits: ${JSON.stringify(r.exits)}`);
				});
			// Keep observing for two retry periods after degraded.
			await holdsFor('the supervisor stays up and degraded (e2ee-password)', async () => {
				if (r.exits.length > 0) return `the supervisor asked to exit with ${JSON.stringify(r.exits)}`;
				const loop = crashLoop();
				if (loop) return loop;
				const after = health.filter(h => h.t > degradedAt);
				const off = after.find(h => !isPasswordDegraded(h));
				return off ? `a later /healthz answer was ${JSON.stringify(off)}` : undefined;
			}, { windowMs: 130_000, intervalMs: 1_000 });
		} finally {
			observing = false;
			await sampler.catch(() => undefined);
		}

		// Control: the wrong secret is what the CLI received.
		expect(r.events.filter(e => e.name === 'config' && e.kind === 'start').map(e => e.carriesMaster)).toContain(true);
		// No crash loop: never reason crash-loop, and every `e2ee decrypt` start at least 59 s after the previous one (A3: at
		// most one attempt per 60 s once degraded; the wrong password is classified when it is first seen, not after 5 crashes).
		expect(health.filter(h => h.reason === 'crash-loop')).toEqual([]);
		const decrypts = decryptStarts();
		expect(decrypts.length).toBeGreaterThanOrEqual(1);
		const gaps = decrypts.slice(1).map((t, i) => t - decrypts[i]);
		expect(gaps.filter(g => g < 59_000)).toEqual([]);
		// Items stay encrypted: no plaintext of the seed anywhere in the CLI profile (ac5-01 is the scan's positive control).
		expect(filesContaining(r.profileDir, { body: seed.note.word, title: seed.note.title, folder: seed.folder, todo: seed.todo.title })).toEqual([]);
		// The password is never logged (value or its plain core), nor the right one; the scan itself finds a planted line.
		expect(secretsIn(r.lines, [wrong, master, user.password])).toEqual([]);
		expect(secretsIn([`planted ${wrong.value}`], [wrong])).toEqual([wrong.label]);
		// The account is untouched: same master keys, active key, E2EE flag and PPK.
		expect(await serverSyncInfo(hs, user)).toEqual(infoBefore);
	}, 30 * 60_000);
});
