// M3-S8 contract suite, M3-AC16 (docs/test-plans/M3-S8.md; docs/backlog/M3.md §M3-S8; ADR-0003 Decision 2 and "Alternatives
// considered"): the profile's settings survive the supervisor's cycles, and the documented anti-pattern does not.
// Real components as in conflicts.test.ts: a throwaway joplin/server at the pin behind `web`, the real supervisor driving the
// real pinned CLI in this process (bootSupervisor), host CLI profiles of the same CLI (support.ts). Settings are read as data:
// settings.json (SettingStorage.File) and the `settings` table of database.sqlite (SettingStorage.Database).
//   ac16-c1  E2EE account (seedRich). Before the first boot, settings.json is planted with non-default values of
//            (a) keys the supervisor's import OWNS since ADR-0004 R-S2 §3: `mcp.enabled`, `ai.tool.search_notes.enabled`,
//            `ai.tool.read_note.enabled` and, since M5-AC22, `trackLocation` (planted true; MCP is off here, no mcp_token, so every
//            start writes them false), and
//            (b) desktop-only `ai.*` keys the import never names: `ai.enabled` (planted true) and `ai.tool.edit_current.enabled`
//            (planted false; R-S2 §12 I16). Only the file keeps these desktop keys. The supervisor boots, then runs 20 cycles (requestSync('manual'), each one a completed sync).
//            Between cycles the live `server start` is made to save its settings (a REST edit; its search indexer then saves
//            `searchEngine.lastProcessedChangeId`, which is the save the anti-pattern loses data in), and every 5th cycle the other
//            device changes a note so that the sync has something to download.
//            After the 20: settings.json differs from its content at the first `serving` only in `api.token`; at the first
//            `serving` the owned keys read the import's values (false: the plant corrected, R-S2 §3) and the unowned keys their
//            planted values; after the 20 both are exactly as at the first `serving` (the cycles' imports and saves clobber
//            nothing: M3-AC16 as amended, plan Q11); `sync.9.path` and `sync.9.username` are the
//            configured ones. Per cycle (the mutex's effect, as data): the `sync.9.context` the cycle's sync wrote is still
//            there after the live server has saved its settings.
//   ac16-c2  NEG, the anti-pattern (jspiers/headless-joplin and others; ADR-0003): a plain account; a CLI profile with a live
//            `server start`; the other device adds a note; `joplin sync` runs on the same profile while the server serves. The
//            sync writes a new `sync.9.context` (control). A REST edit makes the live server save its settings, and it writes
//            back the context it read at its own start: the sync's context is lost (the next sync starts from the stale one).
import { afterAll, beforeAll, describe, expect, test } from '@jest/globals';
import { randomBytes } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createBack, createUser, deviceImage, makeSecret, removeBack, startStack } from '../support/headless.ts';
import type { Back, HeadlessStack, Secret } from '../support/headless.ts';
import { createStack, repoRoot, teardownStack, waitFor } from '../support/podman.ts';
import type { Stack } from '../support/podman.ts';
import { bootSupervisor, freePort, seedRich, stopSupervisor, tag } from '../m3-s3/support.ts';
import type { Api, Running } from '../m3-s3/support.ts';
import { apiJson, changedKeys, decryptHost, hostProfile, joinHostDevice, pingUp, readSettings, saveHostLog, serverUrl, setBody, startLiveServer } from './support.ts';
import type { HostProfile, LiveServer } from './support.ts';

const minute = 60_000;
const cycles = 20;
const logsDir = (): string => join(repoRoot, 'test-results', 'contract', 'm3-s8', 'settings');
// (a) owned by the import (R-S2 §3; MCP off here, so it writes them false at every start); (b) never named by the import.
// trackLocation is owned since ADR-0006 R-M5-S4 addendum 2 (M5-AC22): planted true, every start writes it false, and it stays false.
const plantedOwned = { 'mcp.enabled': true, 'ai.tool.search_notes.enabled': true, 'ai.tool.read_note.enabled': true, trackLocation: true };
const importedOwned = { 'mcp.enabled': false, 'ai.tool.search_notes.enabled': false, 'ai.tool.read_note.enabled': false, trackLocation: false };
const plantedUnowned = { 'ai.enabled': true, 'ai.tool.edit_current.enabled': false };
const planted = { ...plantedOwned, ...plantedUnowned };
const contextKey = 'sync.9.context';
const indexKey = 'searchEngine.lastProcessedChangeId';

describe('M3-S8 settings integrity over the supervisor\'s cycles, and the anti-pattern (M3-AC16)', () => {
	let stack: Stack | undefined;
	let back: Back | undefined;
	let hs: HeadlessStack;
	const running: { r: Running; secrets: Secret[] }[] = [];
	const profiles: HostProfile[] = [];
	const servers: LiveServer[] = [];
	const dirs: string[] = [];

	beforeAll(async () => {
		stack = createStack('m3s8settings', 'm3-s8');
		back = createBack(stack);
		hs = await startStack(stack, back);
		deviceImage();
	}, 60 * minute);

	afterAll(async () => {
		for (const s of servers) await s.stop().catch(() => undefined);
		for (const { r, secrets } of running) await stopSupervisor(r, logsDir(), secrets);
		for (const p of profiles) {
			saveHostLog(p, logsDir());
			p.remove();
		}
		for (const d of dirs) rmSync(d, { recursive: true, force: true });
		teardownStack(stack);
		removeBack(back);
	}, 5 * minute);

	const record = (name: string, value: unknown): void => {
		mkdirSync(logsDir(), { recursive: true });
		writeFileSync(join(logsDir(), `${name}.json`), JSON.stringify(value, null, 1));
	};

	const put = async (api: Api, noteId: string, body: string): Promise<void> => {
		const res = await apiJson(api, 'PUT', `/notes/${noteId}`, { body });
		if (res.status !== 200) throw new Error(`PUT /notes/${noteId} answered ${res.status}`);
	};

	// The live server saved its settings: the indexer's change id moved in the settings table.
	const liveServerSaved = (profileDir: string, before: string | undefined): Promise<string> => waitFor('the live server to save its settings (searchEngine.lastProcessedChangeId moves)', async () => {
		const now = (await readSettings(profileDir)).db[indexKey];
		return now !== undefined && now !== before ? now : undefined;
	}, { timeoutMs: 2 * minute, intervalMs: 250 });

	test('ac16-c1 over 20 cycles settings.json changes only in api.token; mcp.enabled and ai.tool.* keep the import\'s values, unowned ai.* keys their planted ones, sync.9.path and the username theirs; each cycle\'s sync context survives the live server\'s save', async () => {
		const user = await createUser(hs.server);
		const master = makeSecret('e2ee_master_password');
		const seed = seedRich(hs, user, master, 'c1', logsDir());
		const own = mkdtempSync(join(tmpdir(), 'm3s8-c1-'));
		dirs.push(own);
		const profileDir = join(own, 'profile');
		mkdirSync(profileDir, { recursive: true, mode: 0o700 });
		writeFileSync(join(profileDir, 'settings.json'), `${JSON.stringify(planted, null, '\t')}\n`, { mode: 0o600 });
		const list: Running[] = [];
		const r = await bootSupervisor(hs, { label: 'c1', user, master, profileDir, secrets: [user.password, master], logsDir: logsDir() }, list).finally(() => {
			for (const x of list) running.push({ r: x, secrets: [user.password, master] });
		});
		const dev = joinHostDevice(hs, user, master, 'c1-device');
		profiles.push(dev);
		const ownNote = await r.withApi(async api => {
			const res = await apiJson(api, 'GET', `/notes?fields=id,title&limit=100`);
			const n = (res.json.items as { id: string; title: string }[]).find(i => i.id !== seed.note.id);
			if (!n) throw new Error('no second note to edit through REST');
			return n.id;
		});

		const initial = await readSettings(profileDir);
		const perCycle: { cycle: number; contextKept: boolean; deviceChange: boolean }[] = [];
		for (let k = 1; k <= cycles; k++) {
			const deviceChange = k % 5 === 0;
			if (deviceChange) {
				setBody(dev, seed.note.id, `nstm3s8 device change ${k} ${tag()}`);
				dev.sync(`device change ${k}`);
				decryptHost(dev);
			}
			const lastSync = r.sup.strategy.status().lastSync;
			await r.sup.strategy.requestSync('manual');
			const after = r.sup.strategy.status().lastSync;
			if (!after || after === lastSync) throw new Error(`cycle ${k} did not complete a sync (lastSync ${String(lastSync)} → ${String(after)}, state ${r.sup.strategy.status().state})`);
			const written = await readSettings(profileDir);
			await r.withApi(api => put(api, ownNote, `nstm3s8 rest ${k} ${tag()}`), { write: true });
			await liveServerSaved(profileDir, written.db[indexKey]);
			const kept = (await readSettings(profileDir)).db[contextKey] === written.db[contextKey];
			perCycle.push({ cycle: k, contextKept: kept, deviceChange });
		}
		const final = await readSettings(profileDir);
		const fileChanged = changedKeys(initial.file, final.file);
		const dbChanged = changedKeys(initial.db, final.db);
		record('ac16-c1', { perCycle, fileChanged, dbChanged });

		expect({ fileChanged }).toEqual({ fileChanged: ['api.token'] });
		const plantedNow = (s: Record<string, unknown>): Record<string, unknown> => Object.fromEntries(Object.keys(planted).map(key => [key, s[key]]));
		const expected = { ...importedOwned, ...plantedUnowned };
		expect({ atFirstServing: plantedNow(initial.file), after20: plantedNow(final.file) }).toEqual({ atFirstServing: expected, after20: expected });
		expect({ path: final.file['sync.9.path'], username: final.file['sync.9.username'] }).toEqual({ path: serverUrl(hs), username: user.email });
		expect({ contextLost: perCycle.filter(c => !c.contextKept).map(c => c.cycle) }).toEqual({ contextLost: [] });
	}, 60 * minute);

	test('ac16-c2 NEG the anti-pattern: `joplin sync` beside a live `server start` loses the sync context it wrote once the server saves its settings', async () => {
		const user = await createUser(hs.server);
		const port = await freePort();
		const token = randomBytes(32).toString('hex');
		const p = hostProfile('c2-antipattern', [user.password]);
		profiles.push(p);
		const imported = p.cli(['config', '--import'], JSON.stringify({ 'sync.target': 9, 'sync.9.path': serverUrl(hs), 'sync.9.username': user.email, 'sync.9.password': user.password.value, 'api.token': token, 'api.port': port, 'locale': 'en_GB' }));
		expect(imported.code).toBe(0);
		p.sync('initial');
		const dev = joinHostDevice(hs, user, null, 'c2-device');
		profiles.push(dev);
		const folder = `nstm3s8neg${tag()}`;
		for (const args of [['mkbook', folder], ['use', folder], ['mknote', `nstm3s8 neg note ${tag()}`]]) expect(dev.cli(args).code).toBe(0);
		dev.sync('a note to download');

		const server = startLiveServer(p);
		servers.push(server);
		await waitFor('the live server to answer /ping', async () => ((await pingUp(port)) ? true : undefined), { timeoutMs: 2 * minute, intervalMs: 250 });
		const atServerStart = (await readSettings(p.profileDir)).db;

		// The anti-pattern: a sync on the same profile while the server serves.
		p.sync('parallel');
		const written = (await readSettings(p.profileDir)).db;
		expect({ syncWroteContext: written[contextKey] !== atServerStart[contextKey] }).toEqual({ syncWroteContext: true });

		// Something the server does with its settings: a REST edit, after which its indexer saves.
		const res = await fetch(`http://127.0.0.1:${port}/notes?fields=id&token=${token}`, { signal: AbortSignal.timeout(30_000) });
		const ids = ((await res.json()) as { items: { id: string }[] }).items.map(i => i.id);
		expect(ids.length).toBeGreaterThan(0);
		const edit = await fetch(`http://127.0.0.1:${port}/notes/${ids[0]}?token=${token}`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ body: `nstm3s8 neg edit ${tag()}` }), signal: AbortSignal.timeout(30_000) });
		expect(edit.status).toBe(200);
		await liveServerSaved(p.profileDir, written[indexKey]);
		const after = (await readSettings(p.profileDir)).db;
		record('ac16-c2', { contextLost: after[contextKey] !== written[contextKey], revertedToServerStart: after[contextKey] === atServerStart[contextKey] });
		expect({ contextLost: after[contextKey] !== written[contextKey], revertedToServerStart: after[contextKey] === atServerStart[contextKey] }).toEqual({ contextLost: true, revertedToServerStart: true });
		await server.stop();
	}, 30 * minute);
});
