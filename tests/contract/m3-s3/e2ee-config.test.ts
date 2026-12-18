// M3-S3 M3-AC21 (accounts without E2EE, E2EE configuration errors; ADR-0003 A9 §4-§5) and M3-AC5's recovery (A9 §6), with
// the REAL pinned CLI (docs/test-plans/M3-S3.md). Same harness as e2ee-decrypt.test.ts (support.ts). One fresh server user
// per test.
//   ac21-plain        an account without E2EE (its device never turns E2EE on), no e2ee_master_password secret: ready, the
//                     items readable (the attachment's file through the resource hold), `config --import` sets
//                     encryption.masterPassword to "", and no `e2ee decrypt` child ever (also not in a requested cycle).
//                     Control: the server holds the device's note in plain text.
//   ac21-nosecret     an E2EE account, no secret: degraded e2ee-password, no decrypt child, no plaintext of the seed in the
//                     CLI profile, never crash-loop, no exit.
//   ac21-plain-secret an account without E2EE, with a secret: degraded e2ee-decrypt, never crash-loop (decrypt starts ≥ 59 s
//                     apart), a log line naming the e2ee_master_password secret and saying to remove it, no secret value in
//                     any line.
//   ac5-recover       (A9 §6) a run with the wrong master password reaches degraded; a supervisor restarted on the SAME
//                     profile with the right secret reaches ready and returns the seeded items decrypted, the attachment's
//                     original bytes included.
import { afterAll, beforeAll, describe, expect, test } from '@jest/globals';
import { join } from 'node:path';
import { holdsFor } from '../../support/poll.ts';
import { createBack, createUser, deviceImage, makeSecret, removeBack, startStack } from '../support/headless.ts';
import type { Back, HeadlessStack, Secret, User } from '../support/headless.ts';
import { createStack, teardownStack, waitFor } from '../support/podman.ts';
import type { Stack } from '../support/podman.ts';
import {
	apiGet, attachmentBytes, bootSupervisor, filesContaining, items, joinDevice, readFileHeld, secretsIn, seedRich,
	serverEncryptionApplied, sha256, stopSupervisor, tag, uniqueWord,
} from './support.ts';
import type { Running } from './support.ts';

interface HealthSample {
	t: number;
	status: number;
	state?: unknown;
	reason?: unknown;
}

// /healthz 4 times a second until stopped.
const healthSampler = (r: Running): { samples: HealthSample[]; stop: () => Promise<void> } => {
	const samples: HealthSample[] = [];
	let on = true;
	const loop = waitFor('the /healthz sampler', async () => {
		try {
			const h = await r.healthz();
			samples.push({ t: Date.now(), status: h.status, state: h.body.state, reason: h.body.reason });
		} catch {
			samples.push({ t: Date.now(), status: 0 });
		}
		return on ? undefined : true;
	}, { timeoutMs: 30 * 60_000, intervalMs: 250 });
	return { samples, stop: async () => {
		on = false;
		await loop.catch(() => undefined);
	} };
};

const decryptStarts = (r: Running): number[] => r.events.filter(e => e.kind === 'start' && e.name === 'e2ee decrypt').map(e => e.t);

// A retry of `e2ee decrypt` sooner than 59 s after the previous one is a crash loop (I-S3-2).
const fastDecryptRetries = (r: Running): number[] => {
	const d = decryptStarts(r);
	return d.slice(1).map((t, i) => t - d[i]).filter(g => g < 59_000);
};

describe('M3-S3 M3-AC21 accounts without E2EE and configuration errors, M3-AC5 recovery (real CLI, in-process supervisor)', () => {
	let stack: Stack | undefined;
	let back: Back | undefined;
	let hs: HeadlessStack;
	const running: { r: Running; secrets: Secret[] }[] = [];
	const logsDir = (): string => join(stack?.logsDir ?? '/tmp', 'm3-s3');

	beforeAll(async () => {
		stack = createStack('m3s3config', 'm3-s3');
		back = createBack(stack);
		hs = await startStack(stack, back);
		deviceImage();
	}, 60 * 60_000);

	afterAll(async () => {
		for (const { r, secrets } of running) await stopSupervisor(r, logsDir(), secrets);
		teardownStack(stack);
		removeBack(back);
	}, 5 * 60_000);

	const boot = async (label: string, user: User, master: Secret | null, secrets: Secret[], extra: { waitServing?: boolean; profileDir?: string } = {}): Promise<Running> => {
		const list: Running[] = [];
		return bootSupervisor(hs, { label, user, master, secrets, logsDir: logsDir(), ...extra }, list).finally(() => {
			for (const x of list) running.push({ r: x, secrets });
		});
	};

	// A device of an account WITHOUT E2EE adds a folder, a note, a tag and an attachment (plain text on the server).
	const seedPlain = (user: User, label: string): { folder: string; note: { id: string; title: string; body: string; word: string }; tagTitle: string; attachmentNoteId: string; bytes: Buffer } => {
		const t = tag();
		const word = uniqueWord('m3s3plain');
		const note = { title: `M3-S3 plain note ${t}`, body: `Plain body ${word}` };
		const bytes = attachmentBytes();
		const folder = `M3-S3 plain folder ${t}`;
		const tagTitle = `m3s3plaintag${t}`;
		const joined = joinDevice(hs, user, null, label, { add: { folder, notes: [note], tag: { title: tagTitle, note: note.title }, attachment: { note: `M3-S3 plain attachment ${t}`, fileName: `m3s3-plain-${t}.bin`, bytes } } }, logsDir());
		const id = joined.added?.notes[0]?.id;
		const att = joined.added?.attachmentNote?.id;
		if (!id || !att) throw new Error(`the plain device reported no notes: ${JSON.stringify(joined)}`);
		return { folder, note: { id, ...note, word }, tagTitle, attachmentNoteId: att, bytes };
	};

	test('ac21-plain (M3-AC21) an account without E2EE and no master secret: ready, items readable, encryption.masterPassword imported as "", no e2ee decrypt child', async () => {
		const user = await createUser(hs.server);
		const seed = seedPlain(user, 'ac21-plain');
		// Control: the account really has no E2EE (the server holds the note in plain text).
		const stored = await serverEncryptionApplied(hs, user, seed.note.id);
		expect({ status: stored.status, encrypted: stored.encryptionApplied === '1', plaintext: stored.text.includes(seed.note.title) }).toEqual({ status: 200, encrypted: false, plaintext: true });

		const r = await boot('ac21-plain', user, null, [user.password]);
		const read = await r.withApi(async api => {
			const note = await apiGet(api, `/notes/${seed.note.id}?fields=title,body`);
			const tags = items((await apiGet(api, '/tags?fields=id,title&limit=100')).body);
			const t = tags.find(x => x.title === seed.tagTitle);
			const onNote = t ? items((await apiGet(api, `/tags/${String(t.id)}/notes?fields=id`)).body).some(n => n.id === seed.note.id) : false;
			const resources = items((await apiGet(api, `/notes/${seed.attachmentNoteId}/resources?fields=id`)).body);
			return { title: note.body.title, body: note.body.body, onNote, rid: resources[0] ? String(resources[0].id) : '' };
		});
		const file = await readFileHeld(r, read.rid);
		expect({ title: read.title, body: read.body, onNote: read.onNote, file: file.status, sha: sha256(file.bytes) }).toEqual({ title: seed.note.title, body: seed.note.body, onNote: true, file: 200, sha: sha256(seed.bytes) });
		await r.sup.strategy.requestSync('manual');
		expect(r.sup.strategy.status().state).toBe('serving');
		const imports = r.events.filter(e => e.kind === 'start' && e.name === 'config');
		expect({ decrypts: decryptStarts(r).length, imports: imports.length >= 2, allEmpty: imports.every(e => e.masterEmpty === true) }).toEqual({ decrypts: 0, imports: true, allEmpty: true });
	}, 30 * 60_000);

	test('ac21-nosecret (M3-AC21) an E2EE account and no master secret: degraded e2ee-password, no decrypt child, no plaintext in the profile, never crash-loop', async () => {
		const user = await createUser(hs.server);
		const master = makeSecret('e2ee_master_password');
		const seed = seedRich(hs, user, master, 'ac21-nosecret', logsDir());
		const r = await boot('ac21-nosecret', user, null, [user.password, master], { waitServing: false });
		const health = healthSampler(r);
		try {
			const at = await waitFor('/healthz 503 degraded e2ee-password', async () => health.samples.find(h => h.status === 503 && h.state === 'degraded' && h.reason === 'e2ee-password')?.t, {
				timeoutMs: 8 * 60_000, intervalMs: 500, failFast: () => (decryptStarts(r).length > 0 ? 'an e2ee decrypt child started without a master secret' : undefined),
			});
			await holdsFor('degraded e2ee-password, no decrypt child, no exit', async () => {
				if (decryptStarts(r).length > 0) return 'an e2ee decrypt child started';
				if (r.exits.length > 0) return `exit ${JSON.stringify(r.exits)}`;
				const off = health.samples.find(h => h.t > at && !(h.status === 503 && h.reason === 'e2ee-password'));
				return off ? `later /healthz ${JSON.stringify(off)}` : undefined;
			}, { windowMs: 70_000, intervalMs: 1_000 });
		} finally {
			await health.stop();
		}
		expect(health.samples.filter(h => h.reason === 'crash-loop')).toEqual([]);
		expect(filesContaining(r.profileDir, { body: seed.note.word, title: seed.note.title, folder: seed.folder })).toEqual([]);
	}, 30 * 60_000);

	test('ac21-plain-secret (M3-AC21) an account without E2EE with a master secret: degraded e2ee-decrypt, never crash-loop, the log says to remove the secret without its value', async () => {
		const user = await createUser(hs.server);
		seedPlain(user, 'ac21-plain-secret');
		const master = makeSecret('e2ee_master_password');
		const r = await boot('ac21-plain-secret', user, master, [user.password, master], { waitServing: false });
		const health = healthSampler(r);
		const loop = (): string | undefined => {
			const fast = fastDecryptRetries(r);
			return fast.length > 0 ? `crash loop: e2ee decrypt restarted after ${JSON.stringify(fast)} ms; /healthz ${JSON.stringify(health.samples[health.samples.length - 1])}` : undefined;
		};
		try {
			const at = await waitFor('/healthz 503 degraded e2ee-decrypt', async () => health.samples.find(h => h.status === 503 && h.state === 'degraded' && h.reason === 'e2ee-decrypt')?.t, { timeoutMs: 8 * 60_000, intervalMs: 500, failFast: loop });
			await holdsFor('degraded e2ee-decrypt, no crash loop, no exit', async () => {
				if (r.exits.length > 0) return `exit ${JSON.stringify(r.exits)}`;
				const l = loop();
				if (l) return l;
				const off = health.samples.find(h => h.t > at && !(h.status === 503 && h.reason === 'e2ee-decrypt'));
				return off ? `later /healthz ${JSON.stringify(off)}` : undefined;
			}, { windowMs: 70_000, intervalMs: 1_000 });
		} finally {
			await health.stop();
		}
		expect(health.samples.filter(h => h.reason === 'crash-loop')).toEqual([]);
		expect(r.lines.some(l => l.includes('e2ee_master_password') && /remov/i.test(l))).toBe(true);
		expect(secretsIn(r.lines, [master, user.password])).toEqual([]);
	}, 30 * 60_000);

	test('ac5-recover (M3-AC5, A9 §6) after a wrong-password run reached degraded, a restart on the same profile with the right secret serves every seeded item decrypted', async () => {
		const user = await createUser(hs.server);
		const master = makeSecret('e2ee_master_password');
		const wrong = makeSecret('e2ee_master_password_wrong');
		const seed = seedRich(hs, user, master, 'ac5-recover', logsDir());
		const secrets = [user.password, master, wrong];
		const first = await boot('ac5-recover-wrong', user, wrong, secrets, { waitServing: false });
		// Any degraded reason: the reason is ac5-neg's assertion; this test is about the profile and the account afterwards.
		await waitFor('the wrong-password run degraded', async () => {
			const h = await first.healthz();
			return h.status === 503 && h.body.state === 'degraded' ? true : undefined;
		}, { timeoutMs: 8 * 60_000, intervalMs: 500 });
		await first.sup.shutdown(0);

		const r = await boot('ac5-recover-right', user, master, secrets, { profileDir: first.profileDir });
		const read = await r.withApi(async api => {
			const note = await apiGet(api, `/notes/${seed.note.id}?fields=title,body,encryption_applied`);
			const todo = await apiGet(api, `/notes/${seed.todo.id}?fields=title,todo_due`);
			const folders = items((await apiGet(api, '/folders?fields=title&limit=100')).body).map(f => f.title);
			const tags = items((await apiGet(api, '/tags?fields=title&limit=100')).body).map(t => t.title);
			const resources = items((await apiGet(api, `/notes/${seed.attachment.noteId}/resources?fields=id`)).body);
			return { note: note.body, todo: todo.body, folder: folders.includes(seed.folder), tag: tags.includes(seed.tag.title), rid: resources[0] ? String(resources[0].id) : '' };
		});
		const file = await readFileHeld(r, read.rid);
		expect({
			note: { title: read.note.title, body: read.note.body, encryption_applied: read.note.encryption_applied },
			todo: { title: read.todo.title, todo_due: read.todo.todo_due },
			folder: read.folder, tag: read.tag, file: file.status, sha: sha256(file.bytes),
		}).toEqual({
			note: { title: seed.note.title, body: seed.note.body, encryption_applied: 0 },
			todo: { title: seed.todo.title, todo_due: seed.todo.due },
			folder: true, tag: true, file: 200, sha: seed.attachment.sha256,
		});
	}, 30 * 60_000);
});
