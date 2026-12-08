// SEARCH-1 M2-AC36 (docs/test-plans/SEARCH-1.md, S1-36-I01 to I06): a characterisation of upstream's search-index trigger at the pin, run in Node on the
// CLI's `@joplin/lib` 3.7.1 (P3, D1). Story: SearchEngine.scheduleSyncTables() arms a 10 s timer whose run reads item_changes in a loop; a change saved
// after the run's last read but before the run ends (the E2EE decryption's save) gets no new timer, because scheduleSyncTables() returns while the run's
// handle is set, and the run then deletes processed changes and ends. The note stays out of the index until the next trigger.
// The tests assert only their controls and the trigger's observable behaviour (timer count, search result), never a rate. Fake clock pinned; D2.
import { afterEach, beforeEach, describe, expect, jest, test } from '@jest/globals';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { findRepoRoot, readVersionPin } from '../../support/repoRoot.ts';
import { drive, libVersion, turns, withProfile, type Profile } from './upstreamLib.ts';

const NOW = new Date('2026-12-08T00:00:00Z');
// G1 (2026-12-08): the first beforeEach loads the lib and opens a profile (3.2 s measured on the idle Pi; S1-36-I01 took 5.07 s
// with hook and body under the full `corepack yarn test`, at Jest's 5 s default). One explicit limit for every hook and test of this
// file, sized with margin over that and over `drive`'s cap (200 000 iterations, about 8 s on the idle Pi), so load cannot time it out.
jest.setTimeout(60_000);
const RESULTS = join(findRepoRoot(), 'test-results', 'search-1', 'ac36-results.json');

interface Row { variant: string; foundBeforeHeal: boolean; foundAfterHeal: boolean }
const writeRow = (row: Row) => {
	mkdirSync(dirname(RESULTS), { recursive: true });
	let rows: Row[] = [];
	try { rows = JSON.parse(readFileSync(RESULTS, 'utf8')) as Row[]; } catch { rows = []; }
	rows = rows.filter(r => r.variant !== row.variant).concat(row).sort((a, b) => a.variant.localeCompare(b.variant));
	writeFileSync(RESULTS, `${JSON.stringify(rows, null, 2)}\n`);
};

let wordCounter = 0;
const uniqueWord = () => `zqx${(++wordCounter).toString(36)}${Math.random().toString(36).slice(2, 10)}`;

interface RunShape { events: string[]; changeReadRows: number[]; deleteCalls: number; resolved: boolean; handleAtResolve: unknown; handleAtStart: unknown }

describe('SEARCH-1 M2-AC36 upstream search-index trigger (CLI @joplin/lib, fake timers)', () => {
	let p: Profile;
	let timerCount: number;
	let runs: Promise<void>[];
	let shapes: RunShape[];
	let current: RunShape | null;
	let onDelete: (() => Promise<void>) | null;
	let onWait: (() => Promise<void>) | null;
	let originalWait: () => Promise<unknown>;

	beforeEach(async () => {
		jest.useFakeTimers({ now: NOW, doNotFake: ['setImmediate', 'nextTick', 'queueMicrotask'] });
		p = await withProfile();
		const { lib, engine } = p;
		timerCount = 0;
		runs = [];
		shapes = [];
		current = null;
		onDelete = null;
		onWait = null;
		// The "timer count": calls of shim.setTimeout with a 10 s interval (the trigger's timer).
		lib.shim.setTimeout = (fn, ms) => {
			if (ms === 10000) timerCount++;
			// eslint-disable-next-line no-restricted-syntax -- not a sleep: forwards the engine's own timer to Jest's fake clock (D2)
			return setTimeout(fn, ms);
		};
		originalWait = lib.ItemChange.waitForAllSaved.bind(lib.ItemChange);
		const origSyncTables = engine.syncTables.bind(engine);
		jest.spyOn(engine, 'syncTables').mockImplementation(() => {
			const shape: RunShape = { events: [], changeReadRows: [], deleteCalls: 0, resolved: false, handleAtResolve: undefined, handleAtStart: engine.scheduleSyncTablesIID_ };
			shapes.push(shape);
			current = shape;
			const run = origSyncTables().then(() => { shape.resolved = true; shape.events.push('syncTables:resolved'); });
			runs.push(run);
			return run;
		});
		jest.spyOn(lib.ItemChange, 'waitForAllSaved').mockImplementation(async () => {
			current?.events.push('waitForAllSaved');
			if (onWait) { const action = onWait; onWait = null; await action(); }
			return originalWait();
		});
		const origSelect = lib.ItemChange.modelSelectAll.bind(lib.ItemChange);
		jest.spyOn(lib.ItemChange, 'modelSelectAll').mockImplementation(async (sql: string, params?: unknown[]) => {
			const rows = await origSelect(sql, params);
			if (/item_changes/.test(sql) && current) { current.events.push('read'); current.changeReadRows.push(rows.length); }
			return rows;
		});
		const origDelete = lib.ItemChangeUtils.deleteProcessedChanges.bind(lib.ItemChangeUtils);
		jest.spyOn(lib.ItemChangeUtils, 'deleteProcessedChanges').mockImplementation(async (...args: unknown[]) => {
			if (current) { current.events.push('deleteProcessedChanges'); current.deleteCalls++; }
			if (onDelete) { const action = onDelete; onDelete = null; await action(); await originalWait(); }
			return origDelete(...args);
		});
	});

	afterEach(async () => {
		jest.restoreAllMocks();
		jest.useRealTimers();
		await p.close();
	});

	// A run from its timer: advance 10 s, take the run that started, drive it to its end, let the timer callback reset the handle.
	const fireAndFinish = async (label: string): Promise<RunShape> => {
		const before = runs.length;
		await jest.advanceTimersByTimeAsync(10000);
		await turns(5);
		expect(runs.length).toBe(before + 1);
		await drive(runs[before], `${label}: the run`);
		await turns(10);
		return shapes[before];
	};

	// The profile starts with a folder and one initial run (initial indexing), so each test starts from an idle, indexed engine with the counter at 0.
	const baseline = async (): Promise<string> => {
		const folder = await p.lib.Folder.save({ title: 'search-1 folder' });
		await fireAndFinish('baseline');
		timerCount = 0;
		return folder.id;
	};

	// The sync's save of an encrypted note (H5): empty title and body, a cipher text, the sync's options.
	const saveEncrypted = (id: string, folderId: string) => p.lib.Note.save({
		id, parent_id: folderId, title: '', body: '', encryption_applied: 1, encryption_cipher_text: 'JED01-cipher-placeholder', updated_time: NOW.getTime(), user_updated_time: NOW.getTime(), user_created_time: NOW.getTime(), created_time: NOW.getTime(),
	}, { autoTimestamp: false, changeSource: p.lib.ItemChange.SOURCE_SYNC, isNew: true });
	// The decryption's save (BaseItem.decrypt): the plain content, no new timestamp, SOURCE_DECRYPTION.
	const saveDecrypted = (id: string, folderId: string, word: string) => p.lib.Note.save({
		id, parent_id: folderId, title: `title ${word}`, body: `body ${word}`, encryption_applied: 0, encryption_cipher_text: '', updated_time: NOW.getTime(), user_updated_time: NOW.getTime(), user_created_time: NOW.getTime(), created_time: NOW.getTime(),
	}, { autoTimestamp: false, changeSource: p.lib.ItemChange.SOURCE_DECRYPTION });
	const found = async (word: string, id: string) => (await p.engine.search(word)).some(r => r.id === id);

	// I05: per run, waitForAllSaved, then at least one item_changes read, the last one empty, deleteProcessedChanges exactly once, syncTables resolved, handle null.
	const assertRunShape = (shape: RunShape, label: string) => {
		const e = shape.events;
		expect([label, e[0]]).toEqual([label, 'waitForAllSaved']);
		const firstRead = e.indexOf('read');
		expect([label, firstRead]).not.toEqual([label, -1]);
		expect(e.indexOf('waitForAllSaved')).toBeLessThan(firstRead);
		expect([label, shape.deleteCalls]).toEqual([label, 1]);
		const del = e.indexOf('deleteProcessedChanges');
		expect(e.lastIndexOf('read')).toBeLessThan(del);
		expect([label, shape.changeReadRows.at(-1)]).toEqual([label, 0]);
		expect(e.indexOf('syncTables:resolved')).toBeGreaterThan(del);
		expect([label, shape.resolved]).toEqual([label, true]);
		expect([label, (p.engine as unknown as { scheduleSyncTablesIID_: unknown }).scheduleSyncTablesIID_]).toEqual([label, null]);
	};

	test('s1-36-i01 defect: a decrypted save inside the run, after its last read, gets no new timer and the note is not indexed until the next trigger', async () => {
		const folderId = await baseline();
		const word = uniqueWord();
		const id = 'a'.repeat(32);
		p.engine.scheduleSyncTables();
		expect(timerCount).toBe(1);
		await saveEncrypted(id, folderId);
		expect(timerCount).toBe(1);
		onDelete = async () => {
			await saveDecrypted(id, folderId, word);
		};
		const handleBeforeRun = p.engine.scheduleSyncTablesIID_;
		const shape = await fireAndFinish('I01 first run');
		assertRunShape(shape, 'I01 first run');
		expect(shape.handleAtStart).toBe(handleBeforeRun);
		expect(shape.handleAtStart).not.toBeNull();
		// the decrypted save's dispatch reached the mirror while the run's handle was set: no second timer, and the run's handle was the only one
		expect(timerCount).toBe(1);
		expect(runs.length).toBe(2);
		await jest.advanceTimersByTimeAsync(60000);
		await turns(10);
		expect(runs.length).toBe(2);
		const foundBeforeHeal = await found(word, id);
		expect(foundBeforeHeal).toBe(false);
		expect(await p.engine.search(word)).toEqual([]);
		p.engine.scheduleSyncTables();
		expect(timerCount).toBe(2);
		assertRunShape(await fireAndFinish('I01 heal run'), 'I01 heal run');
		const foundAfterHeal = await found(word, id);
		expect(foundAfterHeal).toBe(true);
		writeRow({ variant: 'defect', foundBeforeHeal, foundAfterHeal });
	});

	test('s1-36-i02 control 1: the decrypted save before the run\'s first read is indexed in the same run, with no second timer', async () => {
		const folderId = await baseline();
		const word = uniqueWord();
		const id = 'b'.repeat(32);
		p.engine.scheduleSyncTables();
		expect(timerCount).toBe(1);
		await saveEncrypted(id, folderId);
		onWait = async () => {
			await saveDecrypted(id, folderId, word);
		};
		const shape = await fireAndFinish('I02 run');
		assertRunShape(shape, 'I02 run');
		expect(timerCount).toBe(1);
		const foundBeforeHeal = await found(word, id);
		expect(foundBeforeHeal).toBe(true);
		writeRow({ variant: 'control1', foundBeforeHeal, foundAfterHeal: foundBeforeHeal });
	});

	test('s1-36-i03 control 2: a decrypted save after the run resolved and the handle cleared arms a new timer and is found 10 s later', async () => {
		const folderId = await baseline();
		const word = uniqueWord();
		const id = 'c'.repeat(32);
		p.engine.scheduleSyncTables();
		expect(timerCount).toBe(1);
		await saveEncrypted(id, folderId);
		assertRunShape(await fireAndFinish('I03 first run'), 'I03 first run');
		expect(p.engine.scheduleSyncTablesIID_).toBeNull();
		expect(timerCount).toBe(1);
		await saveDecrypted(id, folderId, word);
		expect(timerCount).toBe(2);
		const foundBeforeHeal = await found(word, id);
		expect(foundBeforeHeal).toBe(false);
		assertRunShape(await fireAndFinish('I03 second run'), 'I03 second run');
		const foundAfterHeal = await found(word, id);
		expect(foundAfterHeal).toBe(true);
		writeRow({ variant: 'control2', foundBeforeHeal, foundAfterHeal });
	});

	test('s1-36-i04 non-E2EE: a plain note saved as the sync saves it, inside the run after its last read, also gets no new timer', async () => {
		const folderId = await baseline();
		const word = uniqueWord();
		const id = 'd'.repeat(32);
		p.engine.scheduleSyncTables();
		expect(timerCount).toBe(1);
		onDelete = async () => {
			await p.lib.Note.save({
				id, parent_id: folderId, title: `title ${word}`, body: `body ${word}`, encryption_applied: 0, updated_time: NOW.getTime(), user_updated_time: NOW.getTime(), user_created_time: NOW.getTime(), created_time: NOW.getTime(),
			}, { autoTimestamp: false, changeSource: p.lib.ItemChange.SOURCE_SYNC, isNew: true });
		};
		assertRunShape(await fireAndFinish('I04 first run'), 'I04 first run');
		expect(timerCount).toBe(1);
		await jest.advanceTimersByTimeAsync(60000);
		await turns(10);
		expect(runs.length).toBe(2);
		const foundBeforeHeal = await found(word, id);
		p.engine.scheduleSyncTables();
		expect(timerCount).toBe(2);
		assertRunShape(await fireAndFinish('I04 heal run'), 'I04 heal run');
		const foundAfterHeal = await found(word, id);
		expect(foundAfterHeal).toBe(true);
		writeRow({ variant: 'plain', foundBeforeHeal, foundAfterHeal });
	});

	test('s1-36-i05 hook shape: a plain run reads item_changes until empty, deletes processed changes once, then resolves and clears the handle', async () => {
		const folderId = await baseline();
		const word = uniqueWord();
		const id = 'e'.repeat(32);
		await p.lib.Note.save({ id, parent_id: folderId, title: `title ${word}`, body: `body ${word}` }, { isNew: true });
		const shape = await fireAndFinish('I05 plain run');
		assertRunShape(shape, 'I05 plain run');
		expect(shape.changeReadRows.some(n => n > 0)).toBe(true);
		expect(await found(word, id)).toBe(true);
	});

	test('s1-36-i06 pin guard: the loaded lib is the CLI copy the plan\'s P3 compared against the web pin', () => {
		const pin = readVersionPin();
		const message = 'pin changed: redo SEARCH-1.md P3 (CLI copy vs web pin) before updating this guard';
		const actual = { web: pin.web.tag, cli: pin.cli.version, lib: libVersion() };
		if (actual.web !== 'v3.7.21' || actual.cli !== '3.7.1' || actual.lib !== '3.7.1') throw new Error(`${message} (web ${actual.web}, cli ${actual.cli}, lib ${actual.lib})`);
		expect(actual).toEqual({ web: 'v3.7.21', cli: '3.7.1', lib: '3.7.1' });
	});
});
