// M4-S5 contract suite with E2EE accounts and another device (docs/test-plans/M4-S5.md; M4.md §M4-S5: M4-AC12 (O16 = A), M4-AC13 (revisions
// synced from another device), M4-AC23 (on M3-AC15's real-CLI conflict setup); ADR-0003 A9 §1, A19 §1; ADR-0004 R-M4 §3, R-M4 §6).
// The REAL pinned CLI under the REAL supervisor in this process (bootMcp), a throwaway joplin/server behind `web`. Each account: the M1-S5 device
// seeds it with E2EE on (seedRich), the supervisor joins with the master password, and M3-S8's host "other device" (a CLI profile of the same
// pinned CLI) joins too and stays. SYNC_INTERVAL and WRITE_DEBOUNCE 3600 s: every cycle in this file is requested by the test, awaited only
// when it must succeed (cycle) and otherwise polled through its attempt record under a named deadline (cycleNoWait).
//   A  EP: passthrough, MCP_RATE_LIMIT_WRITES=1000
//   B  EF: MCP_PASSTHROUGH=false, CYCLE_QUEUE_TIMEOUT=15, MCP_RATE_LIMIT_WRITES=1000
// Rows (in file order; each account's rows share its supervisor and device, set up once, so the order is part of the design):
//   ac23-<EP|EF>  M4-AC23: control: list_conflicts is empty. Then M3-AC15's c1 flow, the losing edit made through MCP update_note: the device's
//                edit wins, the headless keeps a conflict copy. list_conflicts lists exactly that copy (conflict_original_id = the note, the five
//                keys, no body); read_note on the copy returns the losing text with is_conflict true and conflict_original_id (R-S5 §3); NEG: search_notes for the losing word never lists the copy (the
//                control search for the winning word lists the note), and REST GET /notes without include_conflicts doesn't serve it;
//                delete_note on the copy trashes it (REST deleted_time > 0, the row is kept); list_conflicts is then empty and list_trash lists it.
//   ac13-rev-EP   M4-AC13: the device writes two revisions of note N and one of the to-do T through its own Data API (POST /revisions) and
//                syncs; after one headless cycle list_note_revisions {N} lists exactly the two (I13's keys), {T} exactly the one; control:
//                the attachment note has none.
//   ac12-hold-<EP|EF> M4-AC12 / O16 = A: the device attaches a PNG (`attach`) and syncs; after one headless cycle read_image returns it (EF: the
//                image content's bytes equal the PNG; EP: an image content item), and the held REST file read has the same sha256.
//   ac12-timeout-EF (last on B) M4-AC12 / O16 = A NEG: the device attaches a second PNG and syncs; one character of its blob's cipher text is
//                changed on the server (D4: a deleted blob is not pending at the pin); a headless cycle (not awaited) brings the metadata, the blob
//                can't be decrypted (precondition: encryption_applied 0, encryption_blob_encrypted 1, held for 5 s). read_image is refused after
//                the CYCLE_QUEUE_TIMEOUT bound (15 s) with exactly I14's text.
import { afterAll, beforeAll, describe, expect, test } from '@jest/globals';
import { randomBytes } from 'node:crypto';
import { join } from 'node:path';
import { createBack, createUser, deviceImage, makeSecret, removeBack, startStack } from '../support/headless.ts';
import type { Back, HeadlessStack, Secret, User } from '../support/headless.ts';
import { createStack, repoRoot, teardownStack } from '../support/podman.ts';
import type { Stack } from '../support/podman.ts';
import { items, readFileHeld, seedRich, sha256, stopSupervisor } from '../m3-s3/support.ts';
import type { RichSeed, Running } from '../m3-s3/support.ts';
import { joinHostDevice, saveHostLog, setBody } from '../m3-s8/support.ts';
import type { HostProfile } from '../m3-s8/support.ts';
import { attachmentHoldText, conflictItemKeys, pngBytes, revisionItemKeys } from '../../support/m4s5Tools.ts';
import { bootMcp, json, mcpToken, restGet, text, tool } from '../m4-s2/support.ts';
import type { Answer, Mcp } from '../m4-s2/support.ts';
import { holdsFor } from '../../support/poll.ts';
import { blobState, corruptBlobOnServer, cycle, cycleNoWait, deviceAttach, deviceRevisions, deviceSync, revisionBody } from './support.ts';

const minute = 60_000;
const logsDir = (): string => join(repoRoot, 'test-results', 'contract', 'm4-s5', 'e2ee-device');
const hex = (): string => randomBytes(4).toString('hex');

interface Account { user: User; master: Secret; seed: RichSeed; m: Mcp; dev: HostProfile }

describe('M4-S5 conflicts, revisions and held attachments with E2EE and another device (contract, real CLI)', () => {
	let stack: Stack | undefined;
	let back: Back | undefined;
	let hs: HeadlessStack;
	const running: { r: Running; secrets: Secret[] }[] = [];
	const devices: HostProfile[] = [];
	const accounts: Record<string, Account | undefined> = {};

	beforeAll(async () => {
		stack = createStack('m4s5e2ee', 'm4-s5');
		back = createBack(stack);
		hs = await startStack(stack, back);
		deviceImage();
	}, 60 * minute);

	afterAll(async () => {
		for (const { r, secrets } of running) await stopSupervisor(r, logsDir(), secrets);
		for (const d of devices) {
			saveHostLog(d, logsDir());
			d.remove();
		}
		teardownStack(stack);
		removeBack(back);
	}, 5 * minute);

	const account = async (key: 'EP' | 'EF'): Promise<Account> => {
		if (accounts[key]) return accounts[key] as Account;
		const env: Record<string, Record<string, string>> = {
			EP: { MCP_RATE_LIMIT_WRITES: '1000' },
			EF: { MCP_PASSTHROUGH: 'false', CYCLE_QUEUE_TIMEOUT: '15', MCP_RATE_LIMIT_WRITES: '1000' },
		};
		const label = `m4s5-${key.toLowerCase()}`;
		const user = await createUser(hs.server);
		const master = makeSecret('e2ee_master_password');
		const seed = seedRich(hs, user, master, label, logsDir());
		const token = mcpToken();
		const secrets = [user.password, master, token];
		const list: Running[] = [];
		const m = await bootMcp(hs, { label, user, master, secrets, logsDir: logsDir(), env: env[key], token }, list).finally(() => {
			for (const x of list) running.push({ r: x, secrets });
		});
		const dev = joinHostDevice(hs, user, master, `${label}-device`);
		devices.push(dev);
		accounts[key] = { user, master, seed, m, dev };
		return accounts[key] as Account;
	};

	const succeeded = (a: Answer, what: string): Answer => {
		if (a.status !== 200 || a.result?.isError === true) throw new Error(`precondition: ${what} failed: HTTP ${a.status} ${a.raw.slice(0, 300)}`);
		return a;
	};
	const listAll = async (m: Mcp, name: string, args: Record<string, unknown> = {}): Promise<Record<string, unknown>[]> => {
		const out: Record<string, unknown>[] = [];
		let cursor: string | undefined;
		for (let i = 0; i < 50; i++) {
			const page = json(succeeded(await tool(m, name, { ...args, limit: 100, ...(cursor ? { cursor } : {}) }), name));
			out.push(...((page.items ?? []) as Record<string, unknown>[]));
			if (typeof page.next_cursor !== 'string') return out;
			cursor = page.next_cursor;
		}
		throw new Error(`${name}: more than 50 pages`);
	};
	const searchIds = async (m: Mcp, word: string): Promise<string[]> => {
		const a = succeeded(await tool(m, 'search_notes', { query: word }), `search_notes ${word}`);
		return [...new Set([...text(a).matchAll(/\b[0-9a-f]{32}\b/g)].map(x => x[0]))];
	};
	const keysOf = (o: Record<string, unknown>): string => Object.keys(o).sort().join(',');

	const conflictRow = (key: 'EP' | 'EF'): void => {
		test(`ac23-${key} M4-AC23 list_conflicts lists the copy of M3-AC15's c1 flow; read_note reads the losing text; search never finds it; delete_note trashes it`, async () => {
			const { seed, m, dev } = await account(key);
			const noteId = seed.note.id;
			const t = hex();
			// Control: no conflict copy yet, and an uncontested edit through MCP makes none.
			const control = await listAll(m, 'list_conflicts');
			succeeded(await tool(m, 'update_note', { id: noteId, body: `nst s5 control ${t}` }), 'update_note (control)');
			await cycle(m.r, 'control');
			deviceSync(dev, 'control');
			const afterControl = await listAll(m, 'list_conflicts');

			const losingWord = `nstlose${t}`;
			const winningWord = `nstwin${t}`;
			const losing = `nst s5 headless edit ${losingWord}`;
			succeeded(await tool(m, 'update_note', { id: noteId, body: losing }), 'update_note (the losing edit)');
			setBody(dev, noteId, `nst s5 device edit ${winningWord}`);
			deviceSync(dev, 'device edit first');
			await cycle(m.r, 'after the device edit');
			await cycle(m.r, 'upload what the first produced');
			deviceSync(dev, 'after the headless cycles');

			const conflicts = await listAll(m, 'list_conflicts');
			const copy = String(conflicts[0]?.id ?? '');
			const read = await tool(m, 'read_note', { id: copy });
			const winning = await searchIds(m, winningWord);
			const lost = await searchIds(m, losingWord);
			const plain = items((await restGet(m.r, '/notes?fields=id&limit=100')).body).map(n => String(n.id));
			const del = await tool(m, 'delete_note', { id: copy });
			const stored = await restGet(m.r, `/notes/${copy}?fields=id,deleted_time,is_conflict`);
			expect({
				control, afterControl,
				conflicts: conflicts.map(c => ({ keys: keysOf(c), original: c.conflict_original_id, body: 'body' in c })),
				read: { isError: read.result?.isError === true, losing: text(read).includes(losing), is_conflict: json(read).is_conflict, original: json(read).conflict_original_id },
				search: { winning: winning.includes(noteId), lostCopy: lost.includes(copy), plainCopy: plain.includes(copy) },
				del: { isError: del.result?.isError === true, status: stored.status, trashed: Number(stored.body.deleted_time) > 0, conflict: Number(stored.body.is_conflict) },
				after: { conflicts: (await listAll(m, 'list_conflicts')).length, inTrash: (await listAll(m, 'list_trash')).some(i => i.id === copy) },
			}).toEqual({
				control: [], afterControl: [],
				conflicts: [{ keys: [...conflictItemKeys].sort().join(','), original: noteId, body: false }],
				read: { isError: false, losing: true, is_conflict: true, original: noteId },
				search: { winning: true, lostCopy: false, plainCopy: false },
				del: { isError: false, status: 200, trashed: true, conflict: 1 },
				after: { conflicts: 0, inTrash: true },
			});
		}, 40 * minute);
	};

	const holdRow = (key: 'EP' | 'EF'): void => {
		test(`ac12-hold-${key} M4-AC12 O16 = A a PNG attached on the device is read through read_image after a cycle; the held file read has its bytes`, async () => {
			const { seed, m, dev } = await account(key);
			const t = hex();
			const png = pngBytes(32, 24, 3);
			const { resourceId } = await deviceAttach(dev, seed.folder, `nst s5 hold ${t}`, `hold-${t}.png`, png);
			await cycle(m.r, 'bring the attachment');
			const a = await tool(m, 'read_image', { id: resourceId });
			const image = (a.result?.content ?? []).find(c => c.type === 'image') as { data?: string } | undefined;
			const held = await readFileHeld(m.r, resourceId);
			expect({
				isError: a.result?.isError === true,
				image: key === 'EF' ? image?.data === png.toString('base64') : image !== undefined,
				held: { status: held.status, sha: sha256(held.bytes) },
			}).toEqual({ isError: false, image: true, held: { status: 200, sha: sha256(png) } });
		}, 30 * minute);
	};

	conflictRow('EP');

	test('ac13-rev-EP M4-AC13 revisions written on the device and synced are listed for their note, metadata only; control: a note with none', async () => {
		const { seed, m, dev } = await account('EP');
		const now = Date.now();
		const [n1, n2, t1] = await deviceRevisions(dev, [
			revisionBody(seed.note.id, 'nstrevone', now - 3000),
			revisionBody(seed.note.id, 'nstrevtwo', now - 2000),
			revisionBody(seed.todo.id, 'nstrevtodo', now - 1000),
		]);
		await cycle(m.r, 'bring the revisions');
		const ofNote = await listAll(m, 'list_note_revisions', { note_id: seed.note.id });
		const ofTodo = await listAll(m, 'list_note_revisions', { note_id: seed.todo.id });
		const none = await listAll(m, 'list_note_revisions', { note_id: seed.attachment.noteId });
		expect({
			note: ofNote.map(r => String(r.id)).sort(), todo: ofTodo.map(r => String(r.id)),
			keys: [...new Set([...ofNote, ...ofTodo].map(keysOf))], none,
		}).toEqual({ note: [n1, n2].sort(), todo: [t1], keys: [[...revisionItemKeys].sort().join(',')], none: [] });
	}, 30 * minute);

	holdRow('EP');
	holdRow('EF');
	conflictRow('EF');

	test('ac12-timeout-EF M4-AC12 O16 = A NEG an attachment whose blob can\'t be decrypted: read_image is refused after the 15 s bound with the hold text', async () => {
		const { user, seed, m, dev } = await account('EF');
		const t = hex();
		const { resourceId } = await deviceAttach(dev, seed.folder, `nst s5 damaged ${t}`, `damaged-${t}.png`, pngBytes(16, 16, 9));
		const damaged = await corruptBlobOnServer(hs, user, resourceId);
		if (damaged.get !== 200 || damaged.put >= 300 || damaged.put === 0) throw new Error(`precondition: the blob was not changed on the server (${JSON.stringify(damaged)})`);
		const attempt = await cycleNoWait(m.r, 'bring the attachment whose blob can\'t be decrypted');
		// Precondition, held for 5 s so a late flip (D4) can't pass for a pending blob: metadata decrypted, blob still encrypted.
		const state = await blobState(m.r, resourceId);
		if (state.status !== 200 || state.encryption_applied !== 0 || state.encryption_blob_encrypted !== 1) throw new Error(`precondition: the attachment is not pending (${JSON.stringify(state)}; cycle ${attempt})`);
		await holdsFor('the damaged attachment stays pending (encryption_blob_encrypted 1)', async () => {
			const now = await blobState(m.r, resourceId);
			return now.encryption_blob_encrypted === 1 ? undefined : `the blob state changed to ${JSON.stringify(now)}`;
		}, { windowMs: 5_000, intervalMs: 500 });
		const started = Date.now();
		const a = await tool(m, 'read_image', { id: resourceId });
		const waited = Date.now() - started;
		expect({ isError: a.result?.isError === true, text: text(a), waitedAtLeastBound: waited >= 14_000, waitedUnderTwice: waited < 30_000 })
			.toEqual({ isError: true, text: attachmentHoldText, waitedAtLeastBound: true, waitedUnderTwice: true });
	}, 30 * minute);
});
