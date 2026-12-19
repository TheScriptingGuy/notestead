// Integration harness for M3-S4 (docs/test-plans/M3-S4.md): the real supervisor (runSupervisor) with its real CliRunner and the
// real-process fixture CLI (tests/fixtures/m3-s1/fixture-cli.mjs, steered by <profile>/control.json), the default target check
// (no injected pingTarget) against a local stand-in of the two Joplin Server routes it uses (`GET /api/ping`,
// `POST /api/sessions`), which records every request. Real timers, real HTTP. The stand-in is not a Joplin component: the
// contract layer runs the same criteria against the real server.
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer as createHttpServer, get } from 'node:http';
import type { Server } from 'node:http';
import { createServer } from 'node:net';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as supervisorModule from '../../../packages/headless/src/supervisor.ts';
import { withTimeout } from '../../support/poll.ts';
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
export const password = 'nstm3s4PWMARKER Δ$x!';
export const master = 'nstm3s4MPMARKER';
export const email = 'm3s4@example.com';

export type Mode = 'ok' | 'forbidden' | 'reset' | 'limited' | 'proxy-403';
export const proxyMarker = 'nstm3s4PROXYPAGEMARKER';

export interface Post {
	t: number;
	body: string;
}

export interface Env {
	dir: string;
	profileDir: string;
	lines: string[];
	exits: number[];
	posts: Post[];
	setMode: (mode: Mode, retryAfter?: number) => void;
	control: (value: Record<string, unknown>) => void;
	boot: () => Promise<ExpectedSupervisor>;
	importedToken: () => string;
	syncStarts: () => number;
	getJson: (path: string) => Promise<{ status: number; body: Record<string, unknown> }>;
	cleanup: () => Promise<void>;
}

const freePort = (): Promise<number> => new Promise((resolve, reject) => {
	const srv = createServer();
	srv.once('error', reject);
	srv.listen(0, '127.0.0.1', () => {
		const { port } = srv.address() as AddressInfo;
		srv.close(() => resolve(port));
	});
});

export const makeEnv = async (prefix: string): Promise<Env> => {
	const dir = mkdtempSync(join(tmpdir(), `${prefix}-`));
	const profileDir = join(dir, 'data', 'profile');
	const secretsDir = join(dir, 'secrets');
	mkdirSync(secretsDir);
	mkdirSync(profileDir, { recursive: true, mode: 0o700 });
	writeFileSync(join(secretsDir, 'joplin_password'), `${password}\n`);
	writeFileSync(join(secretsDir, 'e2ee_master_password'), master);
	const lines: string[] = [];
	const exits: number[] = [];
	const posts: Post[] = [];
	let mode: Mode = 'ok';
	let retryAfter = 0;
	let sup: ExpectedSupervisor | null = null;
	const target = createHttpServer((req, res) => {
		let body = '';
		req.setEncoding('utf8');
		req.on('data', chunk => {
			body += chunk;
		});
		req.on('end', () => {
			const path = (req.url ?? '/').split('?')[0];
			if (path === '/joplin-server/api/ping') {
				res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ status: 'ok', message: 'Joplin Server is running' }));
			} else if (path === '/joplin-server/api/sessions' && req.method === 'POST') {
				posts.push({ t: Date.now(), body });
				if (mode === 'reset') req.socket.destroy();
				else if (mode === 'forbidden') res.writeHead(403, { 'Content-Type': 'application/json' }).end(JSON.stringify({ error: 'Invalid email or password' }));
				else if (mode === 'proxy-403') res.writeHead(403, { 'Content-Type': 'text/html' }).end(`<!doctype html><html><body><h1>403 Forbidden</h1><p>${proxyMarker}</p></body></html>`);
				else if (mode === 'limited') res.writeHead(429, { 'Content-Type': 'application/json', 'Retry-After': String(retryAfter) }).end(JSON.stringify({ error: 'Too many login attempts' }));
				else res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ id: 'nstm3s4SESSIONIDMARKER012345678', user_id: 'u1' }));
			} else {
				res.writeHead(404).end();
			}
		});
	});
	await new Promise<void>(resolve => target.listen(0, '127.0.0.1', resolve));
	const getJson = (path: string): Promise<{ status: number; body: Record<string, unknown> }> => new Promise((resolve, reject) => {
		if (!sup) {
			reject(new Error('not booted'));
			return;
		}
		const { port } = sup.health.address() as AddressInfo;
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
					reject(error instanceof Error ? error : new Error(String(error)));
				}
			});
		});
		req.on('timeout', () => req.destroy(new Error(`${path} did not answer within 5 s`)));
		req.on('error', reject);
	});
	return {
		dir, profileDir, lines, exits, posts,
		setMode: (m, s = 0) => {
			mode = m;
			retryAfter = s;
		},
		control: value => writeFileSync(join(profileDir, 'control.json'), JSON.stringify(value)),
		boot: async () => {
			const s = await runSupervisor({
				env: { JOPLIN_SERVER_URL: `http://127.0.0.1:${(target.address() as AddressInfo).port}/joplin-server`, JOPLIN_USERNAME: email, PATH: process.env.PATH, SYNC_INTERVAL: '3600', WRITE_DEBOUNCE: '3600' },
				cliBinPath: fixtureCli,
				secretsDir,
				profileDir,
				healthHost: '127.0.0.1',
				healthPort: 0,
				dataApiPort: await freePort(),
				pid: 4242,
				write: (line: string) => lines.push(line),
				exit: (code: number) => exits.push(code),
			});
			if (!s) throw new Error(`runSupervisor returned null; log:\n${lines.join('\n')}`);
			sup = s;
			return s;
		},
		importedToken: () => String((JSON.parse(readFileSync(join(profileDir, 'imported.json'), 'utf8')) as Record<string, unknown>)['api.token'] ?? ''),
		syncStarts: () => {
			const file = join(profileDir, 'pids.jsonl');
			return existsSync(file) ? readFileSync(file, 'utf8').split('\n').filter(l => l.includes('"command":"sync"')).length : 0;
		},
		getJson,
		cleanup: async () => {
			if (sup && exits.length === 0) await withTimeout('cleanup shutdown', sup.shutdown(0), 20_000).catch(() => undefined);
			target.closeAllConnections();
			await new Promise<void>(resolve => target.close(() => resolve()));
			rmSync(dir, { recursive: true, force: true });
		},
	};
};

// GET <baseUrl><path>?token=<token> straight to the (fixture) Data API: its status, and which server answered.
export const apiStatus = async (baseUrl: string, token: string, path = '/notes'): Promise<number> => {
	const res = await fetch(`${baseUrl}${path}?token=${encodeURIComponent(token)}`, { signal: AbortSignal.timeout(5_000) });
	await res.text();
	return res.status;
};
