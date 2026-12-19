// ADR-0003 A2 in the running supervisor (docs/test-plans/M3-S1.md §Rulings applied): with the default target check (no
// injected pingTarget), each attempt runs `GET /api/ping` and then `POST /api/sessions` against JOPLIN_SERVER_URL before
// `joplin sync`, and starts no sync while the session probe fails. The post-sync check is ping only (the login budget).
// Real supervisor and CliRunner, the real-process fixture CLI (tests/fixtures/m3-s1/fixture-cli.mjs), and a local
// stand-in of the two Joplin Server routes on 127.0.0.1 that records every request (it is not a Joplin component: the
// contract case `ac1-ping-only` runs against the real server).
//   i05: 200 with an id → serving; exactly one session login per attempt, before the sync, with the configured email
//        and password; neither the password nor the session id is in any log line (control: the marker was sent).
//   i06: 403 → no `sync` ever starts, the log says auth:403, attempts back off, no secret in the log.
//   i07: the session request is reset (ping still answers: the ac1-ping-only shape) → no `sync` ever starts.
import { afterEach, beforeEach, describe, expect, jest, test } from '@jest/globals';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer as createHttpServer } from 'node:http';
import type { Server } from 'node:http';
import { createServer } from 'node:net';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as supervisorModule from '../../../packages/headless/src/supervisor.ts';
import { waitFor, withTimeout } from '../../support/poll.ts';
import { findRepoRoot } from '../../support/repoRoot.ts';

jest.setTimeout(90_000);

interface ExpectedSupervisor {
	strategy: { status(): { state: string } };
	health: Server;
	shutdown: (code?: number) => Promise<void>;
}

const runSupervisor = supervisorModule.runSupervisor as unknown as (options: Record<string, unknown>) => Promise<ExpectedSupervisor | null>;
const fixtureCli = join(findRepoRoot(), 'tests', 'fixtures', 'm3-s1', 'fixture-cli.mjs');
const password = 'nstm3s1PWMARKER Δ$x!';
const sessionId = 'nstm3s1SESSIONIDMARKER0123456789';
const email = 'm3s1@example.com';

const freePort = (): Promise<number> => new Promise((resolve, reject) => {
	const srv = createServer();
	srv.once('error', reject);
	srv.listen(0, '127.0.0.1', () => {
		const address = srv.address() as AddressInfo;
		srv.close(() => resolve(address.port));
	});
});

type Mode = 'ok' | 'forbidden' | 'reset';
interface Seen {
	t: number;
	method: string;
	path: string;
	body: string;
}

describe('ADR-0003 A2 target check in the supervisor (integration)', () => {
	let dir: string;
	let profileDir: string;
	let secretsDir: string;
	let lines: string[];
	let exits: number[];
	let sup: ExpectedSupervisor | null;
	let target: Server;
	let seen: Seen[];
	let mode: Mode;

	beforeEach(async () => {
		dir = mkdtempSync(join(tmpdir(), 'm3s1-sess-'));
		profileDir = join(dir, 'data', 'profile');
		secretsDir = join(dir, 'secrets');
		mkdirSync(secretsDir);
		mkdirSync(profileDir, { recursive: true, mode: 0o700 });
		writeFileSync(join(secretsDir, 'joplin_password'), `${password}\n`);
		writeFileSync(join(secretsDir, 'e2ee_master_password'), 'nstm3s1masterpw');
		lines = [];
		exits = [];
		sup = null;
		seen = [];
		mode = 'ok';
		target = createHttpServer((req, res) => {
			let body = '';
			req.setEncoding('utf8');
			req.on('data', chunk => {
				body += chunk;
			});
			req.on('end', () => {
				const path = (req.url ?? '/').split('?')[0];
				seen.push({ t: Date.now(), method: req.method ?? '', path, body });
				if (path === '/joplin-server/api/ping') {
					res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ status: 'ok', message: 'Joplin Server is running' }));
				} else if (path === '/joplin-server/api/sessions' && req.method === 'POST') {
					if (mode === 'reset') req.socket.destroy();
					else if (mode === 'forbidden') res.writeHead(403, { 'Content-Type': 'application/json' }).end(JSON.stringify({ error: 'Invalid email or password' }));
					else res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ id: sessionId, user_id: 'u1' }));
				} else {
					res.writeHead(404).end();
				}
			});
		});
		await new Promise<void>(resolve => target.listen(0, '127.0.0.1', resolve));
	});

	afterEach(async () => {
		if (sup && exits.length === 0) await withTimeout('cleanup shutdown', sup.shutdown(0), 20_000).catch(() => undefined);
		target.closeAllConnections();
		await new Promise<void>(resolve => target.close(() => resolve()));
		rmSync(dir, { recursive: true, force: true });
	});

	const pids = (): { pid: number; command: string; t: number }[] => {
		const file = join(profileDir, 'pids.jsonl');
		if (!existsSync(file)) return [];
		return readFileSync(file, 'utf8').trim().split('\n').filter(l => l !== '').map(l => JSON.parse(l) as { pid: number; command: string; t: number });
	};
	const sessionPosts = (): Seen[] => seen.filter(s => s.method === 'POST' && s.path === '/joplin-server/api/sessions');

	const boot = async (): Promise<ExpectedSupervisor> => {
		const s = await runSupervisor({
			env: { JOPLIN_SERVER_URL: `http://127.0.0.1:${(target.address() as AddressInfo).port}/joplin-server`, JOPLIN_USERNAME: email, PATH: process.env.PATH },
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
	};

	const expectNoSecretLogged = (): void => {
		const log = lines.join('\n');
		expect(log.includes('PWMARKER')).toBe(false);
		expect(log.includes('SESSIONIDMARKER')).toBe(false);
	};

	test('i05: 200 with an id → serving; one session login per attempt, before the sync, with the configured credentials; no password or session id logged', async () => {
		const s = await boot();
		await waitFor('serving', async () => (s.strategy.status().state === 'serving' ? true : undefined), { timeoutMs: 30_000, intervalMs: 50 })
			.catch(error => {
				throw new Error(`${(error as Error).message}; state ${s.strategy.status().state}; requests ${JSON.stringify(seen.map(x => `${x.method} ${x.path}`))}; log tail:\n${lines.slice(-12).join('\n')}`);
			});
		const posts = sessionPosts();
		const syncs = pids().filter(p => p.command === 'sync');
		expect(syncs).toHaveLength(1);
		expect(posts).toHaveLength(1); // the post-sync check is ping only (A2 login budget)
		expect(posts[0].t).toBeLessThanOrEqual(syncs[0].t);
		const ping = seen.find(x => x.method === 'GET' && x.path === '/joplin-server/api/ping');
		expect(ping && ping.t <= posts[0].t).toBe(true);
		expect(JSON.parse(posts[0].body)).toEqual({ email, password }); // control: the marker travelled
		expectNoSecretLogged();
	});

	// Amended by M3-S4 (docs/test-plans/M3-S4.md, M3-AC18; ADR-0003 A4 placed the classification in S4): a 403 is now
	// `degraded` with reason sync-auth and retried once per 60 s, so this case no longer waits for a second attempt or asserts
	// "not degraded". The timing is tests/unit/m3-s4/sync-auth.test.ts and tests/integration/m3-s4/sync-auth.test.ts.
	test('i06: 403 → no sync starts, the failure is logged as auth:403; no password logged', async () => {
		mode = 'forbidden';
		const s = await boot();
		await waitFor('the refused session attempt logged', async () => (sessionPosts().length >= 1 && lines.some(l => l.includes('auth:403')) ? true : undefined), { timeoutMs: 15_000, intervalMs: 50 })
			.catch(error => {
				throw new Error(`${(error as Error).message}; requests ${JSON.stringify(seen.map(x => `${x.method} ${x.path}`))}; log tail:\n${lines.slice(-12).join('\n')}`);
			});
		expect(pids().filter(p => p.command === 'sync')).toEqual([]);
		expect(s.strategy.status().state).not.toBe('serving');
		expect(lines.join('\n')).toContain('auth:403');
		expectNoSecretLogged();
	});

	test('i07: ping answers but the session request is reset (the ac1-ping-only shape) → no sync starts', async () => {
		mode = 'reset';
		const s = await boot();
		await waitFor('two session attempts', async () => (sessionPosts().length >= 2 ? true : undefined), { timeoutMs: 15_000, intervalMs: 50 })
			.catch(error => {
				throw new Error(`${(error as Error).message}; requests ${JSON.stringify(seen.map(x => `${x.method} ${x.path}`))}; log tail:\n${lines.slice(-12).join('\n')}`);
			});
		expect(pids().filter(p => p.command === 'sync')).toEqual([]);
		expect(s.strategy.status().state).not.toBe('serving');
		expect(lines.join('\n')).toMatch(/unreachable:/);
		expectNoSecretLogged();
	});
});
