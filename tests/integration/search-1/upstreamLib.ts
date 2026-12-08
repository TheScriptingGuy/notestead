// SEARCH-1 H4 (docs/test-plans/SEARCH-1.md P3, D1, D2): loads upstream's `@joplin/lib` from the pinned CLI's copy (packages/headless/node_modules,
// the CLI's own dependency: no new dependency) and sets up the minimum the search engine needs: a temp profile, a SQLite database, the Joplin
// models, and a NEW SearchEngine (not the singleton). Jest runs this file as CommonJS; `createRequire` resolves the lib from the headless package.
// Upstream is only read and its public members are assigned in the way its own test-utils do (constants, BaseModel.setDb, the shim's timers).
import { jest } from '@jest/globals';
import { createRequire } from 'node:module';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { findRepoRoot } from '../../support/repoRoot.ts';

// The lib is untyped here (compiled JS from the CLI's package); the tests call only the members declared below.
export interface NoteRow { id: string; title: string; body: string; parent_id: string }
export interface SearchHit { id: string }
export interface SearchEngineLike {
	scheduleSyncTables: () => void;
	syncTables: () => Promise<void>;
	setDb: (db: unknown) => void;
	search: (query: string) => Promise<SearchHit[]>;
	scheduleSyncTablesIID_: unknown;
}
export interface ShimLike {
	setTimeout: (fn: () => void, ms: number) => unknown;
	setInterval: (fn: () => void, ms: number) => unknown;
	clearTimeout: (handle: unknown) => void;
	clearInterval: (handle: unknown) => void;
}
export interface ItemChangeLike {
	waitForAllSaved: () => Promise<unknown>;
	modelSelectAll: (sql: string, params?: unknown[]) => Promise<unknown[]>;
	SOURCE_SYNC: number;
	SOURCE_DECRYPTION: number;
}
export interface ItemChangeUtilsLike { deleteProcessedChanges: (...args: unknown[]) => Promise<void> }
export interface NoteModelLike { save: (note: Record<string, unknown>, options?: Record<string, unknown>) => Promise<NoteRow> }
export interface FolderModelLike { save: (folder: Record<string, unknown>) => Promise<{ id: string }> }
export interface BaseModelLike { dispatch: (action: { type: string }) => void }

const repoRoot = findRepoRoot();
export const req = createRequire(join(repoRoot, 'packages', 'headless', 'package.json'));

// `req` returns `any`: the shapes are declared above, per member.
const load = <T>(id: string): T => req(id) as T;
const interop = <T>(id: string): T => { const m = load<{ default?: T }>(id); return (m.default ?? m) as T; };

export const libVersion = (): string => load<{ version: string }>('@joplin/lib/package.json').version;

interface Lib {
	shim: ShimLike & { nodeSqlite_?: unknown };
	shimInit: (options: { nodeSqlite: unknown }) => void;
	Setting: { reset: () => Promise<void>; setConstant: (key: string, value: unknown) => void; setValue: (key: string, value: unknown) => void; cancelScheduleSave: () => void; autoSaveEnabled: boolean };
	AppType: { Cli: string };
	Env: { Dev: string };
	BaseModel: BaseModelLike & { setDb: (db: unknown) => void };
	BaseItem: { loadClass: (name: string, model: unknown) => void };
	Note: NoteModelLike;
	Folder: FolderModelLike;
	ItemChange: ItemChangeLike;
	ItemChangeUtils: ItemChangeUtilsLike;
	SearchEngine: new () => SearchEngineLike;
	JoplinDatabase: new (driver: unknown) => { open: (o: { name: string }) => Promise<void>; close: () => Promise<void>; setLogger: (l: unknown) => void };
	DatabaseDriverNode: new () => unknown;
	loadKeychainServiceAndSettings: (drivers: unknown[]) => Promise<void>;
	KeychainServiceDriverDummy: unknown;
	BaseService: { logger_: unknown };
	Logger: (new () => { addTarget: (t: string) => void; setLevel: (l: number) => void }) & { initializeGlobalLogger: (l: unknown) => void; LEVEL_ERROR: number };
	uuid: { create: () => string };
	sqlite3: unknown;
}

let lib: Lib | undefined;
let loggerInstance: unknown;

export const getLib = (): Lib => {
	if (lib) return lib;
	// Jest's registry cannot load nanoid 5 (ESM only), which `@joplin/lib/uuid` imports for `customAlphabet` (inbox-email ids, not used by the search
	// path). Node itself loads it through require(esm); Jest does not. A test-local mock of that one export, registered for this file's registry
	// only (no config change, no dependency, nothing under node_modules touched). It throws if anything ever calls it.
	for (const specifier of ['nanoid/non-secure', 'nanoid']) {
		jest.doMock(req.resolve(specifier), () => ({
			customAlphabet: () => () => { throw new Error('nanoid customAlphabet is not available in the SEARCH-1 Jest set-up'); },
			nanoid: () => { throw new Error('nanoid is not available in the SEARCH-1 Jest set-up'); },
		}));
	}
	const settingMod = load<{ default: Lib['Setting']; AppType: Lib['AppType']; Env: Lib['Env'] }>('@joplin/lib/models/Setting');
	const loggerMod = load<{ default: Lib['Logger'] }>('@joplin/utils/Logger');
	const shim = interop<Lib['shim']>('@joplin/lib/shim');
	const l: Lib = {
		shim,
		shimInit: load<{ shimInit: Lib['shimInit'] }>('@joplin/lib/shim-init-node').shimInit,
		Setting: settingMod.default,
		AppType: settingMod.AppType,
		Env: settingMod.Env,
		BaseModel: interop<Lib['BaseModel']>('@joplin/lib/BaseModel'),
		BaseItem: interop<Lib['BaseItem']>('@joplin/lib/models/BaseItem'),
		Note: interop<Lib['Note']>('@joplin/lib/models/Note'),
		Folder: interop<Lib['Folder']>('@joplin/lib/models/Folder'),
		ItemChange: interop<Lib['ItemChange']>('@joplin/lib/models/ItemChange'),
		ItemChangeUtils: interop<Lib['ItemChangeUtils']>('@joplin/lib/services/ItemChangeUtils'),
		SearchEngine: interop<Lib['SearchEngine']>('@joplin/lib/services/search/SearchEngine'),
		JoplinDatabase: interop<Lib['JoplinDatabase']>('@joplin/lib/JoplinDatabase'),
		DatabaseDriverNode: load<{ DatabaseDriverNode: Lib['DatabaseDriverNode'] }>('@joplin/lib/database-driver-node').DatabaseDriverNode,
		loadKeychainServiceAndSettings: load<{ loadKeychainServiceAndSettings: Lib['loadKeychainServiceAndSettings'] }>('@joplin/lib/services/SettingUtils').loadKeychainServiceAndSettings,
		KeychainServiceDriverDummy: interop<unknown>('@joplin/lib/services/keychain/KeychainServiceDriver.dummy'),
		BaseService: interop<Lib['BaseService']>('@joplin/lib/services/BaseService'),
		Logger: loggerMod.default,
		uuid: interop<Lib['uuid']>('@joplin/lib/uuid'),
		sqlite3: req('sqlite3'),
	};
	l.shimInit({ nodeSqlite: l.sqlite3 });
	// D2: upstream's node shim uses `require('timers')`, which Jest's fake timers do not fake. Rebind the four public members to the globals.
	// These forward the engine's own timers to the (fake) globals; none is a test sleep.
	/* eslint-disable no-restricted-syntax -- not sleeps: the D2 rebinding of the shim's timers to Jest's fake clock */
	l.shim.setTimeout = (fn, ms) => setTimeout(fn, ms);
	l.shim.setInterval = (fn, ms) => setInterval(fn, ms);
	/* eslint-enable no-restricted-syntax */
	l.shim.clearTimeout = handle => clearTimeout(handle as NodeJS.Timeout);
	l.shim.clearInterval = handle => clearInterval(handle as NodeJS.Timeout);
	const logger = new l.Logger();
	logger.setLevel(l.Logger.LEVEL_ERROR);
	l.Logger.initializeGlobalLogger(logger);
	loggerInstance = logger;
	for (const [name, model] of [['Note', l.Note], ['Folder', l.Folder]] as const) l.BaseItem.loadClass(name, model);
	lib = l;
	return l;
};

export interface Profile {
	dir: string;
	engine: SearchEngineLike;
	lib: Lib;
	close: () => Promise<void>;
}

const MIRRORED_ACTIONS = ['NOTE_UPDATE_ONE', 'NOTE_DELETE', 'FOLDER_UPDATE_ONE', 'FOLDER_DELETE'];

// A fresh temp profile and database, and a new SearchEngine. The BaseModel.dispatch mirror reproduces what the mobile app's middleware does
// for these four actions (upstream packages/app-mobile/root.tsx:163-166): it calls `scheduleSyncTables()` on the engine, looked up at call time.
export const withProfile = async (): Promise<Profile> => {
	const l = getLib();
	const dir = await mkdtemp(join(tmpdir(), 'notestead-search1-'));
	l.Setting.cancelScheduleSave();
	await l.Setting.reset();
	l.Setting.setConstant('appId', 'net.cozic.notestead-search1');
	l.Setting.setConstant('appType', l.AppType.Cli);
	l.Setting.setConstant('tempDir', dir);
	l.Setting.setConstant('cacheDir', dir);
	l.Setting.setConstant('resourceDir', dir);
	l.Setting.setConstant('profileDir', dir);
	l.Setting.setConstant('rootProfileDir', dir);
	l.Setting.setConstant('isSubProfile', false);
	l.Setting.setConstant('env', l.Env.Dev);
	l.BaseService.logger_ = loggerInstance;
	l.Setting.autoSaveEnabled = false;
	const db = new l.JoplinDatabase(new l.DatabaseDriverNode());
	db.setLogger(loggerInstance);
	await db.open({ name: join(dir, 'db.sqlite') });
	l.BaseModel.setDb(db);
	await l.loadKeychainServiceAndSettings([l.KeychainServiceDriverDummy]);
	const engine = new l.SearchEngine();
	engine.setDb(db);
	l.BaseModel.dispatch = (action: { type: string }) => {
		if (MIRRORED_ACTIONS.includes(action.type)) engine.scheduleSyncTables();
	};
	return {
		dir, engine, lib: l,
		close: async () => {
			l.BaseModel.dispatch = () => {};
			await db.close();
			await rm(dir, { recursive: true, force: true });
		},
	};
};

// Runs `promise` to its end under Jest's fake timers: alternates a 10 ms advance of the fake clock with one real `setImmediate` turn (not faked:
// the test's `doNotFake`), so the engine's own timers (the 100 ms `waitForAllSaved` poll) fire while the real SQLite callbacks get their turns.
// No real sleep. The cap fails with what the test waited for.
export const drive = async <T>(promise: Promise<T>, waitedFor: string, maxIterations = 200_000): Promise<T> => {
	let settled = false;
	let value: T | undefined;
	let error: unknown;
	promise.then(v => { settled = true; value = v; }, e => { settled = true; error = e; });
	for (let i = 0; i < maxIterations && !settled; i++) {
		await jest.advanceTimersByTimeAsync(10);
		await new Promise<void>(resolve => setImmediate(resolve));
	}
	if (!settled) throw new Error(`drive: ${waitedFor} did not finish within ${maxIterations} iterations`);
	if (error !== undefined) throw error;
	return value as T;
};

// A few real turns so promise continuations (a timer callback's `await`, the handle reset) run without advancing the fake clock.
export const turns = async (n = 20): Promise<void> => {
	for (let i = 0; i < n; i++) await new Promise<void>(resolve => setImmediate(resolve));
};
