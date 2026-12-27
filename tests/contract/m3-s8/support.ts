// Harness for the M3-S8 contract suites (docs/test-plans/M3-S8.md §Fixtures). On top of the M3-S3 harness (the real supervisor
// driving the real pinned CLI in this process, a throwaway joplin/server behind the `web` image), two things:
//   - a host "other device": a CLI profile of its own (the same pinned CLI, packages/headless/node_modules/joplin), joined to the
//     test's account through web's internal listener, persistent across steps, so it can pull, edit offline and push later;
//   - data-level reads of a CLI profile: the `notes` table (conflict copies included) and the settings, from `database.sqlite`
//     (read-only, through the CLI's own sqlite3 module) and `settings.json`.
// Secrets go to the CLI on stdin (`config --import`), never in argv; every saved output is scrubbed.
import { spawn, spawnSync } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { scrub } from '../support/headless.ts';
import type { HeadlessStack, Secret, User } from '../support/headless.ts';
import { repoRoot, waitFor } from '../support/podman.ts';
import { realCli } from '../m3-s3/support.ts';
import type { Api } from '../m3-s3/support.ts';
import { seedCliProfile } from '../../support/cliDefaults.ts';

interface Sqlite3Database {
	all: (sql: string, params: unknown[], cb: (error: Error | null, rows: Record<string, unknown>[]) => void) => void;
	close: (cb?: (error: Error | null) => void) => void;
}
interface Sqlite3Module {
	OPEN_READONLY: number;
	Database: new (file: string, mode: number, cb: (error: Error | null) => void) => Sqlite3Database;
}
const sqlite3 = createRequire(join(repoRoot, 'packages', 'headless', 'package.json'))('sqlite3') as Sqlite3Module;

export const serverUrl = (hs: HeadlessStack): string => `http://127.0.0.1:${hs.web.internalPort}/joplin-server`;

// SELECT on a CLI profile's database, read-only. A CLI child may hold a write lock for a moment: SQLITE_BUSY is retried.
export const query = async (profileDir: string, sql: string, params: unknown[] = []): Promise<Record<string, unknown>[]> => waitFor(`SELECT on ${profileDir}`, async () => {
	try {
		return await new Promise<Record<string, unknown>[]>((resolve, reject) => {
			const db = new sqlite3.Database(join(profileDir, 'database.sqlite'), sqlite3.OPEN_READONLY, error => {
				if (error) return reject(error);
				db.all(sql, params, (e, rows) => db.close(() => (e ? reject(e) : resolve(rows))));
			});
		});
	} catch (error) {
		if (/SQLITE_BUSY|SQLITE_LOCKED/.test(String(error))) return undefined;
		throw error;
	}
}, { timeoutMs: 30_000, intervalMs: 100 });

export interface NoteRow {
	id: string;
	title: string;
	body: string;
	is_conflict: number;
	conflict_original_id: string;
	parent_id: string;
	deleted_time: number;
}

export const noteRows = async (profileDir: string): Promise<NoteRow[]> => (await query(profileDir,
	'SELECT id, title, body, is_conflict, conflict_original_id, parent_id, deleted_time FROM notes ORDER BY is_conflict, id')) as unknown as NoteRow[];

export interface ProfileSettings {
	// The `settings` table (SettingStorage.Database, and secure keys the CLI saves there without a keychain).
	db: Record<string, string>;
	// settings.json (SettingStorage.File), as parsed.
	file: Record<string, unknown>;
}

export const readSettings = async (profileDir: string): Promise<ProfileSettings> => {
	const rows = await query(profileDir, 'SELECT key, value FROM settings');
	const path = join(profileDir, 'settings.json');
	return {
		db: Object.fromEntries(rows.map(r => [String(r.key), String(r.value)])),
		file: existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown> : {},
	};
};

// The keys whose values differ between two objects (missing counts as a value).
export const changedKeys = (a: Record<string, unknown>, b: Record<string, unknown>): string[] =>
	[...new Set([...Object.keys(a), ...Object.keys(b)])].filter(k => JSON.stringify(a[k]) !== JSON.stringify(b[k])).sort();

export interface CliRun {
	code: number | null;
	output: string;
}

// A CLI profile on the host with its own HOME and TMPDIR (the sync lock lives in TMPDIR, per profile).
export interface HostProfile {
	label: string;
	dir: string;
	profileDir: string;
	secrets: Secret[];
	log: string[];
	env: NodeJS.ProcessEnv;
	cli: (args: string[], input?: string) => CliRun;
	// `sync`, which must print `Completed:` and no `Last error:`.
	sync: (step: string) => string;
	remove: () => void;
}

export const hostProfile = (label: string, secrets: Secret[]): HostProfile => {
	const dir = mkdtempSync(join(tmpdir(), `m3s8-${label}-`));
	const profileDir = join(dir, 'profile');
	for (const d of ['home', 'tmp', 'profile']) mkdirSync(join(dir, d), { recursive: true, mode: 0o700 });
	// The harness default (M5-H1 C-H1-1): no geolocation lookup when the test makes notes on this profile.
	seedCliProfile(profileDir);
	const env = { PATH: process.env.PATH, HOME: join(dir, 'home'), TMPDIR: join(dir, 'tmp'), LANG: 'C.UTF-8', LC_ALL: 'C.UTF-8' };
	const log: string[] = [];
	const cli = (args: string[], input?: string): CliRun => {
		const r = spawnSync(process.execPath, [realCli, '--profile', profileDir, ...args], { env, input: input ?? '', encoding: 'utf8', timeout: 5 * 60_000, killSignal: 'SIGKILL' });
		const output = `${r.stdout ?? ''}${r.stderr ?? ''}${r.error ? `\n[spawn error] ${r.error.message}` : ''}`;
		log.push(`$ joplin ${args[0] === 'config' && args[1] === '--import' ? 'config --import <stdin>' : args.join(' ')} → ${String(r.status)}\n${output}`);
		return { code: r.status, output };
	};
	const sync = (step: string): string => {
		const r = cli(['sync']);
		const lines = r.output.split('\n');
		const lastError = lines.find(l => l.includes('Last error:'));
		if (r.code !== 0 || lastError !== undefined || !lines.some(l => l.includes('Completed:'))) {
			throw new Error(`${label}: sync (${step}) failed (exit ${String(r.code)}): ${scrub(lastError ?? r.output.slice(-600), secrets)}`);
		}
		return r.output;
	};
	return { label, dir, profileDir, secrets, log, env, cli, sync, remove: () => rmSync(dir, { recursive: true, force: true }) };
};

export const saveHostLog = (p: HostProfile, logsDir: string): void => {
	mkdirSync(logsDir, { recursive: true });
	writeFileSync(join(logsDir, `host-${p.label}.log`), scrub(p.log.join('\n'), p.secrets).replace(/token=[^&\s"']*/g, 'token=REDACTED'));
};

// The other device: joins the account (E2EE when `master` is given), syncs and decrypts.
export const joinHostDevice = (hs: HeadlessStack, user: User, master: Secret | null, label: string): HostProfile => {
	const p = hostProfile(label, master ? [user.password, master] : [user.password]);
	const imported = p.cli(['config', '--import'], JSON.stringify({
		'sync.target': 9,
		'sync.9.path': serverUrl(hs),
		'sync.9.username': user.email,
		'sync.9.password': user.password.value,
		...(master ? { 'encryption.masterPassword': master.value } : {}),
		'locale': 'en_GB',
	}));
	if (imported.code !== 0) throw new Error(`${label}: config --import exited ${String(imported.code)}`);
	p.sync('join');
	if (master) decryptHost(p);
	return p;
};

export const decryptHost = (p: HostProfile): void => {
	const r = p.cli(['e2ee', 'decrypt', '--force']);
	if (r.code !== 0) throw new Error(`${p.label}: e2ee decrypt exited ${String(r.code)}: ${scrub(r.output.slice(-600), p.secrets)}`);
};

// `set <note id> body <text>`: the edit a user makes on that device (no sync).
export const setBody = (p: HostProfile, noteId: string, body: string): void => {
	if (!/^[0-9a-f]{32}$/.test(noteId)) throw new Error(`not a note id: ${noteId}`);
	const r = p.cli(['set', noteId, 'body', body]);
	if (r.code !== 0) throw new Error(`${p.label}: set ${noteId} body exited ${String(r.code)}: ${scrub(r.output.slice(-600), p.secrets)}`);
};

// ---- Data API writes and reads (through the supervisor's withApi) ----

export const apiJson = async (api: Api, method: string, path: string, body?: unknown): Promise<{ status: number; json: Record<string, unknown> }> => {
	const sep = path.includes('?') ? '&' : '?';
	const res = await fetch(`${api.baseUrl}${path}${sep}token=${encodeURIComponent(api.token)}`, {
		method,
		headers: body === undefined ? {} : { 'Content-Type': 'application/json' },
		body: body === undefined ? undefined : JSON.stringify(body),
		signal: AbortSignal.timeout(30_000),
	});
	const text = await res.text();
	let json: Record<string, unknown> = {};
	try {
		json = JSON.parse(text) as Record<string, unknown>;
	} catch {
		json = { raw: text.slice(0, 200) };
	}
	return { status: res.status, json };
};

// Every page of GET /notes?include_conflicts=1 (the documented flag), with the conflict fields.
export const restNotesWithConflicts = async (api: Api): Promise<NoteRow[]> => {
	const all: NoteRow[] = [];
	for (let page = 1; page <= 20; page++) {
		const r = await apiJson(api, 'GET', `/notes?include_conflicts=1&fields=id,title,body,is_conflict,conflict_original_id,parent_id,deleted_time&limit=100&page=${page}`);
		if (r.status !== 200) throw new Error(`GET /notes?include_conflicts=1 answered ${r.status}`);
		all.push(...(r.json.items as NoteRow[]));
		if (r.json.has_more !== true) break;
	}
	return all;
};

// ---- The anti-pattern (ADR-0003 "Alternatives considered"): a long-lived `server start` on the profile ----

export interface LiveServer {
	child: ChildProcess;
	output: () => string;
	// SIGTERM, then SIGKILL after 15 s; resolves when the process has exited.
	stop: () => Promise<void>;
}

export const startLiveServer = (p: HostProfile): LiveServer => {
	const child = spawn(process.execPath, [realCli, '--profile', p.profileDir, 'server', 'start'], { env: p.env, stdio: ['ignore', 'pipe', 'pipe'] });
	let out = '';
	child.stdout?.on('data', (d: Buffer) => { out += d.toString('utf8'); });
	child.stderr?.on('data', (d: Buffer) => { out += d.toString('utf8'); });
	const exited = new Promise<void>(resolve => child.once('exit', () => resolve()));
	return {
		child,
		output: () => out,
		stop: async () => {
			if (child.exitCode === null && child.signalCode === null) {
				child.kill('SIGTERM');
				const killer = waitFor('the live server to exit', async () => (child.exitCode !== null || child.signalCode !== null ? true : undefined), { timeoutMs: 15_000, intervalMs: 100 })
					.catch(() => { child.kill('SIGKILL'); });
				await killer;
			}
			await exited;
			// The CLI logs every request URL with its token (ADR-0008): redacted before it reaches a saved log.
			p.log.push(`$ joplin server start (live, anti-pattern) output:\n${out.replace(/token=[^&\s"']*/g, 'token=REDACTED')}`);
		},
	};
};

export const pingUp = async (port: number): Promise<boolean> => {
	try {
		return (await (await fetch(`http://127.0.0.1:${port}/ping`, { signal: AbortSignal.timeout(1_000) })).text()) === 'JoplinClipperServer';
	} catch {
		return false;
	}
};

