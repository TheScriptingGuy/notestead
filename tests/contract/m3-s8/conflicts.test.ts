// M3-S8 contract suite, M3-AC15 (docs/test-plans/M3-S8.md; docs/backlog/M3.md §M3-S8): the same note is edited through the
// headless Data API and on another device between two syncs; upstream's conflict handling applies and neither edit is lost.
// Real components: a throwaway joplin/server at the pin behind `web`, the E2EE account seeded by the M1-S5 device image
// (seedRich), the real supervisor driving the real pinned CLI (bootSupervisor, as M3-S3), and a host "other device" profile of
// the same CLI (tests/contract/m3-s8/support.ts) that keeps its profile between steps. Every assertion reads data: the Data API
// (GET /notes?include_conflicts=1) on the headless side, the device's `notes` table on the other side.
//   ac15-c1  The headless edit loses. Control first: an uncontested REST edit syncs to the device and makes no conflict copy
//            anywhere. Then the headless edits through REST (not synced: WRITE_DEBOUNCE 3600) while the device edits and syncs
//            first. After the headless cycle (and one more, so anything it produced is uploaded) and a device sync:
//            the device's text (first on the server) is the note's body on both sides; the headless text is a conflict copy on
//            the headless (is_conflict 1, conflict_original_id = the note), served by include_conflicts=1 and not without it.
//   ac15-c2  The device edit loses: the device edits offline, the headless edits through REST and its cycle uploads first; the
//            device's sync then keeps its own text as a conflict copy (is_conflict 1, conflict_original_id = the note) and
//            takes the headless text as the note's body; after the next headless cycle both sides show the headless text.
// M3-AC15 as reworded by ADR-0003 A19 §1 (limitation L34): upstream never uploads a conflict copy (@joplin/lib 3.7.1
// models/BaseItem.ts:755, itemsThatNeedSync: `is_conflict = 0`), so the copy exists only on the side whose edit lost. Each row
// also asserts the characterisation: the winning side has no conflict copy of the note (fails if a pin bump starts syncing them).
import { afterAll, beforeAll, describe, expect, test } from '@jest/globals';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createBack, createUser, deviceImage, makeSecret, removeBack, startStack } from '../support/headless.ts';
import type { Back, HeadlessStack, Secret, User } from '../support/headless.ts';
import { createStack, repoRoot, teardownStack } from '../support/podman.ts';
import type { Stack } from '../support/podman.ts';
import { bootSupervisor, seedRich, stopSupervisor, tag } from '../m3-s3/support.ts';
import type { RichSeed, Running } from '../m3-s3/support.ts';
import { apiJson, decryptHost, joinHostDevice, noteRows, restNotesWithConflicts, saveHostLog, setBody } from './support.ts';
import type { HostProfile, NoteRow } from './support.ts';

const minute = 60_000;
const logsDir = (): string => join(repoRoot, 'test-results', 'contract', 'm3-s8', 'conflicts');

interface Side {
	main: string | undefined;
	conflicts: { body: string; original: string }[];
}

// The note's body and every conflict copy of it, live (not deleted).
const sideOf = (rows: NoteRow[], noteId: string): Side => ({
	main: rows.find(r => r.id === noteId && Number(r.is_conflict) === 0 && !Number(r.deleted_time))?.body,
	conflicts: rows.filter(r => Number(r.is_conflict) === 1 && r.conflict_original_id === noteId && !Number(r.deleted_time)).map(r => ({ body: r.body, original: r.conflict_original_id })),
});

describe('M3-S8 conflicts between the headless Data API and another device (M3-AC15)', () => {
	let stack: Stack | undefined;
	let back: Back | undefined;
	let hs: HeadlessStack;
	const running: { r: Running; secrets: Secret[] }[] = [];
	const devices: HostProfile[] = [];

	beforeAll(async () => {
		stack = createStack('m3s8conflict', 'm3-s8');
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

	const setUp = async (label: string): Promise<{ user: User; master: Secret; seed: RichSeed; r: Running; dev: HostProfile }> => {
		const user = await createUser(hs.server);
		const master = makeSecret('e2ee_master_password');
		const seed = seedRich(hs, user, master, label, logsDir());
		const list: Running[] = [];
		const r = await bootSupervisor(hs, { label, user, master, secrets: [user.password, master], logsDir: logsDir() }, list).finally(() => {
			for (const x of list) running.push({ r: x, secrets: [user.password, master] });
		});
		const dev = joinHostDevice(hs, user, master, `${label}-device`);
		devices.push(dev);
		return { user, master, seed, r, dev };
	};

	const restPut = (r: Running, noteId: string, body: string): Promise<void> => r.withApi(async api => {
		const res = await apiJson(api, 'PUT', `/notes/${noteId}`, { body });
		if (res.status !== 200) throw new Error(`PUT /notes/${noteId} answered ${res.status}`);
	}, { write: true });

	const headlessRows = (r: Running): Promise<NoteRow[]> => r.withApi(api => restNotesWithConflicts(api));
	const headlessWithoutConflicts = (r: Running, noteId: string): Promise<string[]> => r.withApi(async api => {
		const res = await apiJson(api, 'GET', `/notes?fields=id,is_conflict,conflict_original_id&limit=100`);
		return (res.json.items as NoteRow[]).filter(n => n.id === noteId || n.conflict_original_id === noteId).map(n => n.id);
	});

	// One cycle that must succeed: lastSync moves.
	const cycle = async (r: Running, why: string): Promise<void> => {
		const before = r.sup.strategy.status().lastSync;
		await r.sup.strategy.requestSync('manual');
		const after = r.sup.strategy.status().lastSync;
		if (!after || after === before) throw new Error(`the headless cycle (${why}) did not complete a sync: lastSync ${String(before)} → ${String(after)}; state ${r.sup.strategy.status().state}`);
	};

	const deviceSync = (dev: HostProfile, step: string): void => {
		dev.sync(step);
		decryptHost(dev);
	};

	const record = (name: string, value: unknown): void => {
		mkdirSync(logsDir(), { recursive: true });
		writeFileSync(join(logsDir(), `${name}.json`), JSON.stringify(value, null, 1));
	};

	test('ac15-c1 the headless edit loses: the device text wins on both sides; the headless text is a conflict copy on the headless (include_conflicts=1), none on the device. Control: an uncontested edit makes no copy', async () => {
		const { seed, r, dev } = await setUp('c1');
		const noteId = seed.note.id;
		const t = tag();

		// Control: an uncontested REST edit syncs over and creates no conflict copy on either side.
		const control = `nstm3s8 control ${t}`;
		await restPut(r, noteId, control);
		await cycle(r, 'control');
		deviceSync(dev, 'control');
		expect({ headless: sideOf(await headlessRows(r), noteId), device: sideOf(await noteRows(dev.profileDir), noteId) })
			.toEqual({ headless: { main: control, conflicts: [] }, device: { main: control, conflicts: [] } });

		// The contest: the headless edits (not synced), the device edits and syncs first.
		const headlessText = `nstm3s8 headless edit ${t}`;
		const deviceText = `nstm3s8 device edit ${t}`;
		await restPut(r, noteId, headlessText);
		setBody(dev, noteId, deviceText);
		deviceSync(dev, 'device edit first');
		await cycle(r, 'after the device edit');
		await cycle(r, 'upload what the first produced');
		deviceSync(dev, 'after the headless cycles');

		const headless = sideOf(await headlessRows(r), noteId);
		const device = sideOf(await noteRows(dev.profileDir), noteId);
		record('ac15-c1', { headless, device });
		// Characterisation (M3-AC15 as reworded by ADR-0003 A19 §1): the winning side, the device, has no conflict copy.
		expect({ headless, device }).toEqual({
			headless: { main: deviceText, conflicts: [{ body: headlessText, original: noteId }] },
			device: { main: deviceText, conflicts: [] },
		});
		// The copy is a conflict: GET /notes without include_conflicts=1 does not serve it.
		expect(await headlessWithoutConflicts(r, noteId)).toEqual([noteId]);
	}, 40 * minute);

	test('ac15-c2 the device edit loses: the headless text wins on both sides; the device text is a conflict copy on the device, none on the headless', async () => {
		const { seed, r, dev } = await setUp('c2');
		const noteId = seed.note.id;
		const t = tag();
		const deviceText = `nstm3s8 device offline edit ${t}`;
		const headlessText = `nstm3s8 headless edit first ${t}`;
		setBody(dev, noteId, deviceText);
		await restPut(r, noteId, headlessText);
		await cycle(r, 'the headless edit first');
		deviceSync(dev, 'the device syncs second');
		deviceSync(dev, 'upload what the first produced');
		await cycle(r, 'after the device');

		const headless = sideOf(await headlessRows(r), noteId);
		const device = sideOf(await noteRows(dev.profileDir), noteId);
		record('ac15-c2', { headless, device });
		// Characterisation (ADR-0003 A19 §1): the winning side, the headless, has no conflict copy (Data API, include_conflicts=1).
		expect({ headless, device }).toEqual({
			headless: { main: headlessText, conflicts: [] },
			device: { main: headlessText, conflicts: [{ body: deviceText, original: noteId }] },
		});
	}, 40 * minute);
});
