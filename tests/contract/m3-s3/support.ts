// Harness for the M3-S3 contract suite (docs/test-plans/M3-S3.md §Fixtures). Real components over real HTTP, as the M3-S2
// `cycle-real-cli` suite: a throwaway joplin/server at the pin behind the `web` image (its internal listener :8089 on
// 127.0.0.1), E2EE "other device" sessions in the M1-S5 device image, and the real supervisor (runSupervisor) driving the
// real pinned CLI (packages/headless/node_modules/joplin) as child processes in this process. Data API calls go through
// strategy.withApi, the surface the gateway (M3-S6) and MCP (M4) use (M3-S2 §Interpretations I3).
// Secrets: throwaway values generated per test (makeSecret), written to a temp secrets dir and to the device on stdin;
// every log and artifact is scrubbed of them.
import { createHash, randomBytes } from 'node:crypto';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { get } from 'node:http';
import type { Server } from 'node:http';
import { createServer } from 'node:net';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CliRunner } from '../../../packages/headless/src/cliRunner.ts';
import type { CliProcess } from '../../../packages/headless/src/cliRunner.ts';
import { Redactor } from '../../../packages/headless/src/redact.ts';
import * as supervisorModule from '../../../packages/headless/src/supervisor.ts';
import { deviceImage, hosts, runLogged, scrub, sessionFor } from '../support/headless.ts';
import type { HeadlessStack, Secret, User } from '../support/headless.ts';
import { direct } from '../support/services.ts';
import { containerName, ipOf, repoRoot, runId, runLabel, testLabel, waitFor } from '../support/podman.ts';

export const realCli = join(repoRoot, 'packages', 'headless', 'node_modules', 'joplin', 'main.js');
const joinScript = join(repoRoot, 'tests', 'fixtures', 'm3-s3', 'device-join.mjs');
// The joining device's address on `front` (the seeding device uses hosts.device).
const joinHost = hosts.device + 1;

export const tag = (): string => randomBytes(5).toString('hex');
// One FTS token: letters and digits only.
export const uniqueWord = (prefix: string): string => `${prefix}${randomBytes(6).toString('hex')}`;
export const sha256 = (b: Buffer): string => createHash('sha256').update(b).digest('hex');

// ---- The in-process supervisor with the real CLI ----

export interface Api {
	baseUrl: string;
	token: string;
}

export interface Rejection {
	status?: number;
	retryAfter?: number;
	body?: { error?: string };
}

export interface WithApiOptions {
	write?: boolean;
	// M3-S3 §Seams 2: hold the call until /status.searchReady is true (search_notes, /search through the gateway).
	search?: boolean;
	// ADR-0003 A9 §1, O16 = A: hold the call while this resource's blob is still encrypted (file reads).
	resource?: string;
}

export interface ExpectedSupervisor {
	strategy: {
		status(): { state: string; lastSync?: string; apiUp?: boolean };
		requestSync(reason: 'timer' | 'write' | 'manual'): Promise<unknown>;
		withApi: <T>(fn: (api: Api) => Promise<T>, options?: WithApiOptions) => Promise<T>;
	};
	health: Server;
	shutdown: (code?: number) => Promise<void>;
}

const runSupervisor = supervisorModule.runSupervisor as unknown as (options: Record<string, unknown>) => Promise<ExpectedSupervisor | null>;

export interface Ev {
	t: number;
	kind: 'start' | 'exit' | 'signal';
	name: string;
	pid?: number;
	code?: number | null;
	signal?: string | null;
	// `config --import` only: whether its stdin carried the master password this test gave the supervisor (a control that
	// the secret under test is the one the CLI received; the value itself is never kept), and whether it set
	// encryption.masterPassword to "" (M3-AC21, no secret).
	carriesMaster?: boolean;
	masterEmpty?: boolean;
}

const commandName = (command: string[]): string => command.filter(a => !a.startsWith('-')).join(' ');

const importFacts = (input: string | undefined, masterValue: string | null): { carriesMaster: boolean; masterEmpty: boolean } => {
	let master: unknown;
	try {
		master = (JSON.parse(input ?? '{}') as Record<string, unknown>)['encryption.masterPassword'];
	} catch {
		master = undefined;
	}
	return { carriesMaster: masterValue !== null && master === masterValue, masterEmpty: master === '' };
};

const recording = (runner: CliRunner, events: Ev[], masterValue: string | null): { start: (command: string[], input?: string) => CliProcess } => ({
	start: (command, input) => {
		const name = commandName(command);
		const p = runner.start(command, input);
		events.push({ t: Date.now(), kind: 'start', name, pid: p.pid, ...(name === 'config' ? importFacts(input, masterValue) : {}) });
		void p.exited.then(e => events.push({ t: Date.now(), kind: 'exit', name, pid: p.pid, code: e.code, signal: e.signal }));
		return { ...p, stop: (graceMs?: number) => {
			if (p.isRunning()) events.push({ t: Date.now(), kind: 'signal', name, pid: p.pid });
			return p.stop(graceMs);
		} };
	},
});

export const freePort = (): Promise<number> => new Promise((resolve, reject) => {
	const srv = createServer();
	srv.once('error', reject);
	srv.listen(0, '127.0.0.1', () => {
		const { port } = srv.address() as AddressInfo;
		srv.close(() => resolve(port));
	});
});

export interface HttpJson {
	status: number;
	body: Record<string, unknown>;
}

export const getJson = (server: Server, path: string): Promise<HttpJson> => new Promise((resolve, reject) => {
	const { port } = server.address() as AddressInfo;
	const req = get({ host: '127.0.0.1', port, path, agent: false, timeout: 5_000 }, res => {
		let text = '';
		res.setEncoding('utf8');
		res.on('data', chunk => {
			text += chunk;
		});
		res.on('end', () => {
			try {
				resolve({ status: res.statusCode ?? 0, body: JSON.parse(text) as Record<string, unknown> });
			} catch (error) {
				reject(new Error(`${path} answered ${res.statusCode} with a body that is not JSON (${String(error)})`));
			}
		});
	});
	req.on('timeout', () => req.destroy(new Error(`${path} did not answer within 5 s`)));
	req.on('error', reject);
});

export interface Running {
	label: string;
	sup: ExpectedSupervisor;
	events: Ev[];
	lines: string[];
	exits: number[];
	dir: string;
	profileDir: string;
	port: number;
	withApi: <T>(fn: (api: Api) => Promise<T>, options?: WithApiOptions) => Promise<T>;
	healthz: () => Promise<HttpJson>;
	status: () => Promise<HttpJson>;
	// /status.searchReady; throws "Missing feature" when /status has no boolean searchReady (M3-S3 §Seams 1).
	searchReady: () => Promise<boolean>;
	pingUp: () => Promise<boolean>;
}

export interface BootOptions {
	label: string;
	user: User;
	// The e2ee_master_password secret the supervisor gets (a wrong one in the NEG); null = no secret file (M3-AC21).
	master: Secret | null;
	// Reuse this CLI profile (a restart on the same profile, ac5-recover); its directory is then not removed by stopSupervisor.
	profileDir?: string;
	env?: Record<string, string>;
	// Wait for `serving` (default true). The NEG boots without waiting.
	waitServing?: boolean;
	logsDir: string;
	// Every secret to scrub from artifacts.
	secrets: Secret[];
	// More secret files by name (M4-S2: `mcp_token`, `gateway_token`), written as given (no newline added).
	extraSecrets?: Record<string, string>;
	// The CLI entry point the runner starts (default: the real pinned CLI). M4-S6: tests/fixtures/m3-s2/slow-cli.mjs, the real CLI with
	// an artificially slow `sync` (its control file is <dir>/slow-cli.json, next to the profile).
	binPath?: string;
}

export const bootSupervisor = async (hs: HeadlessStack, opts: BootOptions, running: Running[]): Promise<Running> => {
	const dir = mkdtempSync(join(tmpdir(), `m3s3-${opts.label}-`));
	const profileDir = opts.profileDir ?? join(dir, 'profile');
	const secretsDir = join(dir, 'secrets');
	mkdirSync(secretsDir);
	writeFileSync(join(secretsDir, 'joplin_password'), `${opts.user.password.value}\n`);
	if (opts.master) writeFileSync(join(secretsDir, 'e2ee_master_password'), opts.master.value);
	for (const [name, value] of Object.entries(opts.extraSecrets ?? {})) writeFileSync(join(secretsDir, name), value, { mode: 0o600 });
	const events: Ev[] = [];
	const lines: string[] = [];
	const exits: number[] = [];
	const redactor = new Redactor();
	redactor.addSecret(opts.user.password.value);
	if (opts.master) redactor.addSecret(opts.master.value);
	mkdirSync(profileDir, { recursive: true, mode: 0o700 });
	// The runner's own log goes to `lines` unredacted by the test: what the supervisor wrote is what is scanned (NEG).
	const runner = new CliRunner({ nodePath: process.execPath, binPath: opts.binPath ?? realCli, profileDir, redactor, log: line => lines.push(`${new Date().toISOString()} ${line}`), env: process.env });
	const port = await freePort();
	const sup = await runSupervisor({
		env: { JOPLIN_SERVER_URL: `http://127.0.0.1:${hs.web.internalPort}/joplin-server`, JOPLIN_USERNAME: opts.user.email, PATH: process.env.PATH, HOME: process.env.HOME, SYNC_INTERVAL: '3600', WRITE_DEBOUNCE: '3600', ...(opts.env ?? {}) },
		cliBinPath: opts.binPath ?? realCli,
		cli: recording(runner, events, opts.master?.value ?? null),
		secretsDir,
		profileDir,
		healthHost: '127.0.0.1',
		healthPort: 0,
		dataApiPort: port,
		pid: 4242,
		write: (line: string) => lines.push(line),
		exit: (code: number) => exits.push(code),
	});
	if (!sup) throw new Error(`runSupervisor returned null; log:\n${scrub(lines.join('\n'), opts.secrets)}`);
	const status = (): Promise<HttpJson> => getJson(sup.health, '/status');
	const r: Running = {
		label: opts.label, sup, events, lines, exits, dir, profileDir, port,
		withApi: (fn, options) => sup.strategy.withApi(fn, options),
		healthz: () => getJson(sup.health, '/healthz'),
		status,
		searchReady: async () => {
			const s = await status();
			if (typeof s.body.searchReady !== 'boolean') {
				throw new Error(`Missing feature (M3-S3 test plan §Seams 1; ADR-0003 Decision 2 "Search readiness"): GET /status has no boolean searchReady; body keys ${JSON.stringify(Object.keys(s.body))}`);
			}
			return s.body.searchReady;
		},
		pingUp: async () => {
			try {
				return (await (await fetch(`http://127.0.0.1:${port}/ping`, { signal: AbortSignal.timeout(1_000) })).text()) === 'JoplinClipperServer';
			} catch {
				return false;
			}
		},
	};
	running.push(r);
	if (opts.waitServing !== false) {
		await waitFor(`${opts.label}: the supervisor serving (initial sync and decrypt with the real CLI)`, async () => (sup.strategy.status().state === 'serving' ? true : undefined), { timeoutMs: 10 * 60_000, intervalMs: 250 })
			.catch(error => {
				throw new Error(`${(error as Error).message}; state ${sup.strategy.status().state}; log tail:\n${scrub(lines.slice(-20).join('\n'), opts.secrets)}`);
			});
	}
	return r;
};

export const stopSupervisor = async (r: Running, logsDir: string, secrets: Secret[]): Promise<void> => {
	await r.sup.shutdown(0).catch(() => undefined);
	mkdirSync(logsDir, { recursive: true });
	writeFileSync(join(logsDir, `supervisor-${r.label}.log`), scrub(r.lines.join('\n'), secrets));
	writeFileSync(join(logsDir, `cli-events-${r.label}.json`), JSON.stringify(r.events, null, 1));
	rmSync(r.dir, { recursive: true, force: true });
};

// A file read through the resource hold (ADR-0003 A9 §1, O16 = A): waits while the blob is still encrypted.
export const readFileHeld = (r: Running, resourceId: string): Promise<{ status: number; bytes: Buffer }> => r.withApi(api => apiBytes(api, `/resources/${resourceId}/file`), { resource: resourceId });

// ---- Data API reads (through withApi) ----

export const apiGet = async (api: Api, path: string): Promise<{ status: number; body: Record<string, unknown> }> => {
	const sep = path.includes('?') ? '&' : '?';
	const res = await fetch(`${api.baseUrl}${path}${sep}token=${encodeURIComponent(api.token)}`, { signal: AbortSignal.timeout(30_000) });
	const text = await res.text();
	let body: Record<string, unknown> = {};
	try {
		body = JSON.parse(text) as Record<string, unknown>;
	} catch {
		body = { raw: text.slice(0, 200) };
	}
	return { status: res.status, body };
};

export const apiBytes = async (api: Api, path: string): Promise<{ status: number; bytes: Buffer }> => {
	const res = await fetch(`${api.baseUrl}${path}?token=${encodeURIComponent(api.token)}`, { signal: AbortSignal.timeout(60_000) });
	return { status: res.status, bytes: Buffer.from(await res.arrayBuffer()) };
};

export const items = (body: Record<string, unknown>): Record<string, unknown>[] => (Array.isArray(body.items) ? body.items as Record<string, unknown>[] : []);

// GET /search?query=<word> (the upstream route, FTS through SearchEngineUtils.notesForQuery): the ids found.
export const searchIds = async (api: Api, word: string): Promise<string[]> => {
	const r = await apiGet(api, `/search?query=${encodeURIComponent(word)}&fields=id,title`);
	if (r.status !== 200) throw new Error(`GET /search answered ${r.status}`);
	return items(r.body).map(i => String(i.id));
};

export const createRestNote = async (r: Running, folderId: string, title: string, body: string): Promise<string> => r.withApi(async api => {
	const res = await fetch(`${api.baseUrl}/notes?token=${encodeURIComponent(api.token)}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ title, body, parent_id: folderId }), signal: AbortSignal.timeout(30_000) });
	const note = await res.json() as { id?: string };
	if (res.status !== 200 || !note.id) throw new Error(`POST /notes returned ${res.status}`);
	return note.id;
}, { write: true });

export const folderIdByTitle = async (r: Running, title: string): Promise<string> => r.withApi(async api => {
	const f = await apiGet(api, '/folders?fields=id,title&limit=100');
	const found = items(f.body).find(i => i.title === title);
	if (!found) throw new Error(`folder ${JSON.stringify(title)} is not in the Data API: ${JSON.stringify(items(f.body).map(i => i.title))}`);
	return String(found.id);
});

// ---- The Joplin Server's own view (as the user) ----

export const serverRaw = async (hs: HeadlessStack, user: User, path: string): Promise<{ status: number; body: Buffer; text: string }> => {
	const session = await sessionFor(hs.server, user.email, user.password.value);
	const res = await direct(hs.server, `/api/items/${path}:/content`, { headers: { 'X-API-AUTH': session } });
	return { status: res.status, body: res.body, text: res.text };
};

// The `encryption_applied` property of an item as stored on the server (null if absent or not found).
export const serverEncryptionApplied = async (hs: HeadlessStack, user: User, id: string): Promise<{ status: number; encryptionApplied: string | null; text: string }> => {
	const r = await serverRaw(hs, user, `root:/${id}.md`);
	const m = /^encryption_applied: *(\d)\s*$/m.exec(r.text);
	return { status: r.status, encryptionApplied: m ? m[1] : null, text: r.text };
};

export interface SyncInfoDigest {
	e2ee: unknown;
	activeMasterKeyId: unknown;
	masterKeyIds: string[];
	ppkId: unknown;
}

export const serverSyncInfo = async (hs: HeadlessStack, user: User): Promise<SyncInfoDigest> => {
	const r = await serverRaw(hs, user, 'root:/info.json');
	if (r.status !== 200) throw new Error(`info.json on the server: ${r.status}`);
	const info = JSON.parse(r.text) as { e2ee?: { value?: unknown }; activeMasterKeyId?: { value?: unknown }; masterKeys?: { id: string }[]; ppk?: { value?: { id?: unknown } } };
	return { e2ee: info.e2ee?.value, activeMasterKeyId: info.activeMasterKeyId?.value, masterKeyIds: (info.masterKeys ?? []).map(k => k.id).sort(), ppkId: info.ppk?.value?.id ?? null };
};

// ---- Devices ----

export interface RichSeed {
	folder: string;
	note: { id: string; title: string; body: string; word: string };
	todo: { id: string; title: string; due: number };
	tag: { title: string; noteId: string };
	attachment: { noteId: string; noteTitle: string; bytes: Buffer; sha256: string };
}

// Known attachment bytes: random, so neither text nor any compressible pattern; with every byte value present.
export const attachmentBytes = (): Buffer => Buffer.concat([Buffer.from(Array.from({ length: 256 }, (_, i) => i)), randomBytes(8 * 1024)]);

// The M1-S5 device (E2EE on, then a folder, a note, a to-do with todo_due, a tag on the note and a note with an attachment,
// one batch and sync), as seedDevice with the M2-S2 `extras`.
export const seedRich = (hs: HeadlessStack, user: User, master: Secret, label: string, logsDir: string): RichSeed => {
	const t = tag();
	const word = uniqueWord('m3s3seed');
	const folder = `M3-S3 folder ${t}`;
	const note = { title: `M3-S3 note ${t}`, body: `Decrypted body ${t} ${word}` };
	const todo = { title: `M3-S3 todo ${t}`, due: Date.UTC(2027, 0, 15, 9, 30) };
	const tagTitle = `m3s3tag${t}`;
	const bytes = attachmentBytes();
	const attachmentNote = `M3-S3 attachment ${t}`;
	const name = containerName(hs.stack, `device-${label}`);
	const r = runLogged(`m3-s3-device-${label}`, 'podman', ['run', '--rm', '-i', '--name', name, '--network', hs.stack.net, '--ip', ipOf(hs.stack, hosts.device),
		'--label', `${testLabel}=contract`, '--label', `${runLabel}=${runId()}`, deviceImage()], {
		input: JSON.stringify({
			syncUrl: `http://${hs.web.ip}:8080/joplin-server`, email: user.email, password: user.password.value, masterPassword: master.value, folder, notes: [note],
			extras: { todo, tag: { title: tagTitle, note: note.title }, attachment: { note: attachmentNote, fileName: `m3s3-${t}.bin`, contentBase64: bytes.toString('base64') } },
		}),
		timeoutMs: 10 * 60_000,
		secrets: [user.password, master],
	});
	copyLog(r.log, logsDir);
	const line = r.stdout.split('\n').filter(l => l.startsWith('RESULT ')).pop();
	if (r.code !== 0 || !line) throw new Error(`the E2EE device failed (exit ${r.code}; log ${r.log}):\n${scrub(`${r.stdout}\n${r.stderr}`, [user.password, master]).slice(-2000)}`);
	const result = JSON.parse(line.slice('RESULT '.length)) as { e2ee: string; notes: { id: string; title: string }[]; todo: { id: string }; attachmentNote: { id: string } };
	if (result.e2ee !== 'Enabled') throw new Error(`the device reports E2EE ${result.e2ee}, not Enabled (log ${r.log})`);
	return {
		folder,
		note: { id: result.notes[0].id, ...note, word },
		todo: { id: result.todo.id, ...todo },
		tag: { title: tagTitle, noteId: result.notes[0].id },
		attachment: { noteId: result.attachmentNote.id, noteTitle: attachmentNote, bytes, sha256: sha256(bytes) },
	};
};

export interface JoinPlan {
	add?: { folder: string; notes: { title: string; body: string }[]; tag: { title: string; note: string }; attachment: { note: string; fileName: string; bytes: Buffer } };
	read?: string[];
}

export interface JoinResult {
	added?: { notes: { id: string; title: string }[]; attachmentNote: { id: string; title: string } };
	read?: { id: string; text: string }[];
}

// A second session of the other device (tests/fixtures/m3-s3/device-join.mjs in the device image). master null: a device of an
// account without E2EE (nothing is encrypted).
export const joinDevice = (hs: HeadlessStack, user: User, master: Secret | null, label: string, plan: JoinPlan, logsDir: string): JoinResult => {
	const name = containerName(hs.stack, `join-${label}`);
	const add = plan.add ? { ...plan.add, attachment: { note: plan.add.attachment.note, fileName: plan.add.attachment.fileName, contentBase64: plan.add.attachment.bytes.toString('base64') } } : undefined;
	const r = runLogged(`m3-s3-join-${label}`, 'podman', ['run', '--rm', '-i', '--name', name, '--network', hs.stack.net, '--ip', ipOf(hs.stack, joinHost),
		'--label', `${testLabel}=contract`, '--label', `${runLabel}=${runId()}`,
		'-v', `${joinScript}:/fixture/m3-s3/device-join.mjs:ro,Z`, '--entrypoint', 'node', deviceImage(), '/fixture/m3-s3/device-join.mjs'], {
		input: JSON.stringify({ syncUrl: `http://${hs.web.ip}:8080/joplin-server`, email: user.email, password: user.password.value, ...(master ? { masterPassword: master.value } : {}), ...(add ? { add } : {}), ...(plan.read ? { read: plan.read } : {}) }),
		timeoutMs: 10 * 60_000,
		secrets: master ? [user.password, master] : [user.password],
	});
	copyLog(r.log, logsDir);
	const line = r.stdout.split('\n').filter(l => l.startsWith('RESULT ')).pop();
	if (r.code !== 0 || !line) throw new Error(`the joining device failed (exit ${r.code}; log ${r.log}):\n${scrub(`${r.stdout}\n${r.stderr}`, master ? [user.password, master] : [user.password]).slice(-2000)}`);
	return JSON.parse(line.slice('RESULT '.length)) as JoinResult;
};

const copyLog = (log: string, logsDir: string): void => {
	mkdirSync(logsDir, { recursive: true });
	writeFileSync(join(logsDir, log.split('/').pop() ?? 'device.log'), readFileSync(log));
};

// ---- Scans ----

// Which of `needles` (label → text) occur in any file under `dir` (the CLI profile: database.sqlite and its journal or
// WAL, the resource files, the logs). Byte search, so text in any SQLite page counts.
export const filesContaining = (dir: string, needles: Record<string, string>): string[] => {
	const found = new Set<string>();
	const visit = (d: string): void => {
		for (const entry of readdirSync(d)) {
			const p = join(d, entry);
			const s = statSync(p);
			if (s.isDirectory()) {
				visit(p);
				continue;
			}
			if (!s.isFile()) continue;
			const bytes = readFileSync(p);
			for (const [label, text] of Object.entries(needles)) if (bytes.includes(Buffer.from(text, 'utf8'))) found.add(label);
		}
	};
	visit(dir);
	return [...found].sort();
};

// Which secrets (value or its plain core) occur in `lines`.
export const secretsIn = (lines: string[], secrets: Secret[]): string[] => {
	const text = lines.join('\n');
	return secrets.filter(s => text.includes(s.value) || text.includes(s.core)).map(s => s.label);
};
