// ADR-0003 A2 in the running supervisor, the two M3-S1 review minors that are behaviour (docs/test-plans/M3-S2.md
// §Lead minors; review M3-S1-r1 minors 1 and 3):
//   pl01 "The supervisor logs the method, the path /api/sessions, the status and the error code. It never logs headers
//        or bodies": a refused probe (403) is logged with `POST /api/sessions` and its status; no password, no body.
//   pl02 "A 429 from the probe is a failure, not a crash. The next attempt waits max(backoff, Retry-After)": with
//        Retry-After 3 the second session request comes ≥ 3 s after the first (not after the 1 s backoff), and the
//        refusal is logged with `POST /api/sessions` and 429.
// Whether a SUCCESSFUL probe is logged too is open (§Questions Q-S2-3); nothing here depends on it.
// Real supervisor and CliRunner (the default target check: ping, then the session probe), the fixture CLI (never reached:
// every probe fails), a local stand-in of the two Joplin Server routes that records each request. Real timers.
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

jest.setTimeout(60_000);

interface ExpectedSupervisor {
	strategy: { status(): { state: string } };
	shutdown: (code?: number) => Promise<void>;
}

const runSupervisor = supervisorModule.runSupervisor as unknown as (options: Record<string, unknown>) => Promise<ExpectedSupervisor | null>;
const fixtureCli = join(findRepoRoot(), 'tests', 'fixtures', 'm3-s1', 'fixture-cli.mjs');
const password = 'nstm3s2PWMARKER Δ$x!';
const bodyMarker = 'nstm3s2BODYMARKER';

const freePort = (): Promise<number> => new Promise((resolve, reject) => {
	const srv = createServer();
	srv.once('error', reject);
	srv.listen(0, '127.0.0.1', () => {
		const { port } = srv.address() as AddressInfo;
		srv.close(() => resolve(port));
	});
});

describe('A2 probe logging and the 429 wait in the running supervisor (integration)', () => {
	let dir: string;
	let profileDir: string;
	let secretsDir: string;
	let lines: string[];
	let exits: number[];
	let sup: ExpectedSupervisor | null;
	let target: Server;
	let posts: number[];
	let answer: { status: number; headers: Record<string, string> };

	beforeEach(async () => {
		dir = mkdtempSync(join(tmpdir(), 'm3s2-probe-'));
		profileDir = join(dir, 'data', 'profile');
		secretsDir = join(dir, 'secrets');
		mkdirSync(secretsDir);
		mkdirSync(profileDir, { recursive: true, mode: 0o700 });
		writeFileSync(join(secretsDir, 'joplin_password'), `${password}\n`);
		writeFileSync(join(secretsDir, 'e2ee_master_password'), 'nstm3s2masterpw');
		lines = [];
		exits = [];
		sup = null;
		posts = [];
		answer = { status: 403, headers: {} };
		target = createHttpServer((req, res) => {
			req.resume();
			req.on('end', () => {
				const path = (req.url ?? '/').split('?')[0];
				if (path === '/joplin-server/api/ping') {
					res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ status: 'ok', message: 'Joplin Server is running' }));
				} else if (path === '/joplin-server/api/sessions' && req.method === 'POST') {
					posts.push(Date.now());
					res.writeHead(answer.status, { 'Content-Type': 'application/json', ...answer.headers }).end(JSON.stringify({ error: `refused ${bodyMarker}` }));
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

	const boot = async (): Promise<ExpectedSupervisor> => {
		const s = await runSupervisor({
			env: { JOPLIN_SERVER_URL: `http://127.0.0.1:${(target.address() as AddressInfo).port}/joplin-server`, JOPLIN_USERNAME: 'm3s2@example.com', PATH: process.env.PATH },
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

	const syncStarted = (): boolean => {
		const file = join(profileDir, 'pids.jsonl');
		return existsSync(file) && readFileSync(file, 'utf8').includes('"command":"sync"');
	};

	const expectNothingSecretLogged = (): void => {
		const log = lines.join('\n');
		expect({ password: log.includes('PWMARKER'), body: log.includes(bodyMarker) }).toEqual({ password: false, body: false });
	};

	// Amended by M3-S4 (M3-AC18): a 403 is retried once per 60 s now, so this waits for the first refusal's log line only.
	test('pl01 a refused probe (403) is logged with its method, path and status: `POST /api/sessions` … 403; never the password or the body', async () => {
		answer = { status: 403, headers: {} };
		await boot();
		await waitFor('a refused session request logged', async () => (posts.length >= 1 && lines.some(l => l.includes('POST /api/sessions')) ? true : undefined), { timeoutMs: 15_000, intervalMs: 20 });
		const probeLines = lines.filter(l => l.includes('POST /api/sessions'));
		expect({ logged: probeLines.length > 0, withStatus: probeLines.some(l => /\b403\b/.test(l)) }).toEqual({ logged: true, withStatus: true });
		expect(syncStarted()).toBe(false);
		expectNothingSecretLogged();
	});

	test('pl02 a 429 with Retry-After 3: the next session request comes ≥ 3 s later (not after the 1 s backoff); logged with `POST /api/sessions` and 429; never degraded', async () => {
		answer = { status: 429, headers: { 'Retry-After': '3' } };
		const s = await boot();
		await waitFor('two session requests', async () => (posts.length >= 2 ? true : undefined), { timeoutMs: 15_000, intervalMs: 20 });
		expect(posts[1] - posts[0]).toBeGreaterThanOrEqual(3_000);
		const probeLines = lines.filter(l => l.includes('POST /api/sessions'));
		expect({ logged: probeLines.length > 0, withStatus: probeLines.some(l => /\b429\b/.test(l)) }).toEqual({ logged: true, withStatus: true });
		expect(s.strategy.status().state).not.toBe('degraded');
		expect(syncStarted()).toBe(false);
		expectNothingSecretLogged();
	});
});
