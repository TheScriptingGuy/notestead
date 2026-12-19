// Integration harness for M3-S5 (docs/test-plans/M3-S5.md §Fixtures): the real supervisor (runSupervisor) with its real CliRunner
// and the real-process fixture CLI (tests/fixtures/m3-s1/fixture-cli.mjs, steered by <profile>/control.json), the DEFAULT target
// check (no injected pingTarget) against a local stand-in of the two Joplin Server routes it uses (`GET /api/ping`,
// `POST /api/sessions`). The stand-in's answers are programmable per test, and it records every response it sent, so a test can
// prove that a planted marker reached the supervisor. Real timers, real HTTP. The stand-in is not a Joplin component.
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer as createHttpServer, request } from 'node:http';
import type { IncomingMessage, Server, ServerResponse } from 'node:http';
import { createServer } from 'node:net';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as supervisorModule from '../../../packages/headless/src/supervisor.ts';
import { waitFor, withTimeout } from '../../support/poll.ts';
import { findRepoRoot } from '../../support/repoRoot.ts';

export interface Api {
	baseUrl: string;
	token: string;
}

export interface ExpectedSupervisor {
	strategy: {
		status(): { state: string };
		requestSync(reason: 'timer' | 'write' | 'manual'): Promise<unknown>;
		withApi: <T>(fn: (api: Api) => Promise<T>) => Promise<T>;
	};
	health: Server;
	shutdown: (code?: number) => Promise<void>;
}

const runSupervisor = supervisorModule.runSupervisor as unknown as (options: Record<string, unknown>) => Promise<ExpectedSupervisor | null>;
export const fixtureCli = join(findRepoRoot(), 'tests', 'fixtures', 'm3-s1', 'fixture-cli.mjs');
export const password = 'nstm3s5PWMARKER Δ$x!';
export const master = 'nstm3s5MPMARKER';
export const email = 'm3s5@example.com';

// A stand-in route: answers the request. `note` records the text it sends (status line, headers, body) for the NEG of the marker
// cases: the marker reached the supervisor's probe.
export type Route = (req: IncomingMessage, res: ServerResponse, note: (text: string) => void) => void;

// Sends a response and notes all of its text.
export const reply = (status: number, body: string, opts: { reason?: string; headers?: Record<string, string> } = {}): Route => (_req, res, note) => {
	const headers = { 'Content-Type': 'application/json', ...(opts.headers ?? {}) };
	note(`${status} ${opts.reason ?? ''} ${JSON.stringify(headers)} ${body}`);
	if (opts.reason !== undefined) res.writeHead(status, opts.reason, headers).end(body);
	else res.writeHead(status, headers).end(body);
};
export const okPing: Route = reply(200, JSON.stringify({ status: 'ok', message: 'Joplin Server is running' }));
export const okSession: Route = reply(200, JSON.stringify({ id: 'nstm3s5session0123456789abcdef', user_id: 'u1' }));

export interface Served {
	t: number;
	path: string;
	// Everything the route noted for this response: status, reason phrase, headers, body.
	text: string;
}

export interface Rec {
	pid: number;
	command: string;
	t: number;
	code?: number | null;
	signal?: string | null;
}

export interface HttpJson {
	status: number;
	body: Record<string, unknown>;
	text: string;
}

export interface BootOptions {
	// Extra runSupervisor options (the M3-S5 seams: pinFile, cliPackageDir; nodePath, healthPort, …).
	options?: Record<string, unknown>;
	env?: Record<string, string>;
	// false: return without waiting for serving (default true).
	untilServing?: boolean;
	// Expect runSupervisor to return null (a refusal).
	refused?: boolean;
}

export interface Env {
	dir: string;
	profileDir: string;
	lines: string[];
	exits: number[];
	served: Served[];
	routes: { ping: Route; sessions: Route };
	control: (value: Record<string, unknown>) => void;
	boot: (opts?: BootOptions) => Promise<ExpectedSupervisor | null>;
	sup: () => ExpectedSupervisor;
	records: (file: 'pids.jsonl' | 'ends.jsonl') => Rec[];
	getJson: (path: string) => Promise<HttpJson>;
	// /healthz, /status, /healthz read back to back: returned only when both /healthz reads agree on the state (I-S5-2).
	both: () => Promise<{ healthz: HttpJson; status: HttpJson } | undefined>;
	pingOk: () => Promise<boolean>;
	dataApiPort: number;
	cleanup: () => Promise<void>;
}

export const freePort = (): Promise<number> => new Promise((resolve, reject) => {
	const srv = createServer();
	srv.once('error', reject);
	srv.listen(0, '127.0.0.1', () => {
		const { port } = srv.address() as AddressInfo;
		srv.close(() => resolve(port));
	});
});

const procAlive = (pid: number): boolean => {
	try {
		const stat = readFileSync(`/proc/${pid}/stat`, 'utf8');
		return stat.slice(stat.lastIndexOf(')') + 2).split(' ')[0] !== 'Z';
	} catch {
		return false;
	}
};

export const httpJson = (port: number, path: string): Promise<HttpJson> => new Promise((resolve, reject) => {
	const req = request({ host: '127.0.0.1', port, path, agent: false, timeout: 5_000 }, res => {
		let text = '';
		res.setEncoding('utf8');
		res.on('data', chunk => {
			text += chunk;
		});
		res.on('end', () => {
			try {
				resolve({ status: res.statusCode ?? 0, body: JSON.parse(text) as Record<string, unknown>, text });
			} catch (error) {
				reject(new Error(`${path}: ${res.statusCode} ${text.slice(0, 200)} (${String(error)})`));
			}
		});
	});
	req.on('timeout', () => req.destroy(new Error(`${path} did not answer within 5 s`)));
	req.on('error', reject);
	req.end();
});

export const makeEnv = async (prefix: string, opts: { master?: string | null } = {}): Promise<Env> => {
	const dir = mkdtempSync(join(tmpdir(), `${prefix}-`));
	const profileDir = join(dir, 'data', 'profile');
	const secretsDir = join(dir, 'secrets');
	mkdirSync(secretsDir);
	mkdirSync(profileDir, { recursive: true, mode: 0o700 });
	writeFileSync(join(secretsDir, 'joplin_password'), `${password}\n`);
	if (opts.master !== null) writeFileSync(join(secretsDir, 'e2ee_master_password'), opts.master ?? master);
	const lines: string[] = [];
	const exits: number[] = [];
	const served: Served[] = [];
	const routes = { ping: okPing, sessions: okSession };
	let sup: ExpectedSupervisor | null = null;
	const dataApiPort = await freePort();

	const target = createHttpServer((req, res) => {
		req.resume();
		req.on('end', () => {
			const path = (req.url ?? '/').split('?')[0];
			const record: Served = { t: Date.now(), path, text: '' };
			served.push(record);
			const note = (text: string): void => {
				record.text += text;
			};
			if (path === '/joplin-server/api/ping') routes.ping(req, res, note);
			else if (path === '/joplin-server/api/sessions' && req.method === 'POST') routes.sessions(req, res, note);
			else res.writeHead(404).end();
		});
	});
	await new Promise<void>(resolve => target.listen(0, '127.0.0.1', resolve));

	const records = (file: 'pids.jsonl' | 'ends.jsonl'): Rec[] => {
		const path = join(profileDir, file);
		if (!existsSync(path)) return [];
		return readFileSync(path, 'utf8').trim().split('\n').filter(l => l !== '').map(l => JSON.parse(l) as Rec);
	};
	const healthPort = (): number => {
		if (!sup) throw new Error('not booted');
		return (sup.health.address() as AddressInfo).port;
	};
	const getJson = (path: string): Promise<HttpJson> => httpJson(healthPort(), path);

	return {
		dir, profileDir, lines, exits, served, routes, dataApiPort,
		control: value => writeFileSync(join(profileDir, 'control.json'), JSON.stringify(value)),
		boot: async (b: BootOptions = {}) => {
			const s = await runSupervisor({
				env: { JOPLIN_SERVER_URL: `http://127.0.0.1:${(target.address() as AddressInfo).port}/joplin-server`, JOPLIN_USERNAME: email, PATH: process.env.PATH, SYNC_INTERVAL: '3600', WRITE_DEBOUNCE: '3600', ...(b.env ?? {}) },
				cliBinPath: fixtureCli,
				secretsDir,
				profileDir,
				healthHost: '127.0.0.1',
				healthPort: 0,
				dataApiPort,
				pid: 4242,
				write: (line: string) => lines.push(line),
				exit: (code: number) => exits.push(code),
				...(b.options ?? {}),
			});
			// A supervisor that started although a refusal was expected is still shut down by cleanup().
			if (s) sup = s;
			if (b.refused) return s;
			if (!s) throw new Error(`runSupervisor returned null; log:\n${lines.join('\n')}`);
			if (b.untilServing !== false) {
				await waitFor('the supervisor serving the fixture Data API', async () => (s.strategy.status().state === 'serving' ? true : undefined), { timeoutMs: 30_000, intervalMs: 20 })
					.catch(error => {
						throw new Error(`${(error as Error).message}; log tail:\n${lines.slice(-15).join('\n')}`);
					});
			}
			return s;
		},
		sup: () => {
			if (!sup) throw new Error('not booted');
			return sup;
		},
		records,
		getJson,
		both: async () => {
			const a = await getJson('/healthz');
			const status = await getJson('/status');
			const b = await getJson('/healthz');
			return a.body.state === b.body.state && a.status === b.status ? { healthz: a, status } : undefined;
		},
		pingOk: async () => {
			try {
				const res = await fetch(`http://127.0.0.1:${dataApiPort}/ping`, { signal: AbortSignal.timeout(1_000) });
				return (await res.text()) === 'JoplinClipperServer';
			} catch {
				return false;
			}
		},
		cleanup: async () => {
			if (sup && exits.length === 0) await withTimeout('cleanup shutdown', sup.shutdown(0), 20_000).catch(() => undefined);
			for (const { pid } of records('pids.jsonl')) {
				if (procAlive(pid)) {
					try {
						process.kill(pid, 'SIGKILL');
					} catch {
						// already gone
					}
				}
			}
			target.closeAllConnections();
			await new Promise<void>(resolve => target.close(() => resolve()));
			rmSync(dir, { recursive: true, force: true });
		},
	};
};
