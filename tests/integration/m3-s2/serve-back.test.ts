// M3-AC20, integration part (docs/backlog/M3.md §M3-S2; docs/test-plans/M3-S2.md; ADR-0003 A6 §3): after the first
// success, an attempt that stopped `server start` and then fails or crashes runs `e2ee decrypt --force` (only if `sync`
// ran) and `server start --quiet` with a fresh token BEFORE its backoff wait; the state returns to `serving`, lastSync
// keeps its value, /status.lastSync.result is "failed" with the reason; requests queued in that cycle complete against
// the served-back API; the next attempt starts with the A2 check.
// The real supervisor and CliRunner drive REAL child processes: the fixture CLI (tests/fixtures/m3-s1/fixture-cli.mjs,
// steered by <profile>/control.json; its server answers 200 only with the token it was started with). Real timers.
// The target check is injected: the cycle's own check passes, every later one fails (the target "stays down").
//   sb01 negative sync verdict · sb02 `sync` crash · sb03 `e2ee decrypt` crash: each serves back before the backoff
//   sb04 `server start` crashing in the serve-back: a crash (A3), state `cycling`, /healthz 200 syncing
//   sb05 NEG: the same failure in the INITIAL attempt starts no server; /healthz stays 503 starting
import { afterEach, beforeEach, describe, expect, jest, test } from '@jest/globals';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import type { Server } from 'node:http';
import { get } from 'node:http';
import { createServer } from 'node:net';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as supervisorModule from '../../../packages/headless/src/supervisor.ts';
import { waitFor, withTimeout } from '../../support/poll.ts';
import { findRepoRoot } from '../../support/repoRoot.ts';

jest.setTimeout(120_000);

interface Api {
	baseUrl: string;
	token: string;
}

interface ExpectedSupervisor {
	strategy: {
		status(): { state: string };
		requestSync(reason: 'timer' | 'write' | 'manual'): Promise<unknown>;
		withApi?: <T>(fn: (api: Api) => Promise<T>, options?: { write?: boolean }) => Promise<T>;
	};
	health: Server;
	shutdown: (code?: number) => Promise<void>;
}

const runSupervisor = supervisorModule.runSupervisor as unknown as (options: Record<string, unknown>) => Promise<ExpectedSupervisor | null>;
const fixtureCli = join(findRepoRoot(), 'tests', 'fixtures', 'm3-s1', 'fixture-cli.mjs');

const freePort = (): Promise<number> => new Promise((resolve, reject) => {
	const srv = createServer();
	srv.once('error', reject);
	srv.listen(0, '127.0.0.1', () => {
		const { port } = srv.address() as AddressInfo;
		srv.close(() => resolve(port));
	});
});

const procState = (pid: number): 'gone' | 'zombie' | 'alive' => {
	try {
		const stat = readFileSync(`/proc/${pid}/stat`, 'utf8');
		return stat.slice(stat.lastIndexOf(')') + 2).split(' ')[0] === 'Z' ? 'zombie' : 'alive';
	} catch {
		return 'gone';
	}
};

const getJson = (port: number, path: string): Promise<{ status: number; body: Record<string, unknown> }> => new Promise((resolve, reject) => {
	const req = get({ host: '127.0.0.1', port, path, agent: false }, res => {
		let text = '';
		res.setEncoding('utf8');
		res.on('data', chunk => {
			text += chunk;
		});
		res.on('end', () => {
			try {
				resolve({ status: res.statusCode ?? 0, body: JSON.parse(text) as Record<string, unknown> });
			} catch {
				reject(new Error(`${path}: ${res.statusCode} ${text.slice(0, 200)}`));
			}
		});
	});
	req.on('error', reject);
});

interface Rec {
	pid: number;
	command: string;
	t: number;
	code?: number | null;
	signal?: string | null;
}

describe('M3-AC20 serve-back with real fixture children (integration)', () => {
	let dir: string;
	let profileDir: string;
	let secretsDir: string;
	let dataApiPort: number;
	let lines: string[];
	let exits: number[];
	let sup: ExpectedSupervisor | null;
	let checks: number[];
	// How many more 'before' checks pass (Infinity: all).
	let passes: number;

	beforeEach(async () => {
		dir = mkdtempSync(join(tmpdir(), 'm3s2-sb-'));
		profileDir = join(dir, 'data', 'profile');
		secretsDir = join(dir, 'secrets');
		mkdirSync(secretsDir);
		mkdirSync(profileDir, { recursive: true, mode: 0o700 });
		writeFileSync(join(secretsDir, 'joplin_password'), 'nstm3s2syncpw\n');
		writeFileSync(join(secretsDir, 'e2ee_master_password'), 'nstm3s2masterpw');
		dataApiPort = await freePort();
		lines = [];
		exits = [];
		sup = null;
		checks = [];
		passes = Number.POSITIVE_INFINITY;
	});

	afterEach(async () => {
		if (sup && exits.length === 0) await withTimeout('cleanup shutdown', sup.shutdown(0), 20_000).catch(() => undefined);
		for (const { pid } of records('pids.jsonl')) {
			if (procState(pid) === 'alive') {
				try {
					process.kill(pid, 'SIGKILL');
				} catch {
					// already gone
				}
			}
		}
		rmSync(dir, { recursive: true, force: true });
	});

	const records = (file: string): Rec[] => {
		const path = join(profileDir, file);
		if (!existsSync(path)) return [];
		return readFileSync(path, 'utf8').trim().split('\n').filter(l => l !== '').map(l => JSON.parse(l) as Rec);
	};
	const starts = (command: string): Rec[] => records('pids.jsonl').filter(r => r.command === command);
	const ends = (command: string): Rec[] => records('ends.jsonl').filter(r => r.command === command);
	const control = (value: Record<string, unknown>): void => writeFileSync(join(profileDir, 'control.json'), JSON.stringify(value));
	const healthPort = (): number => (sup?.health.address() as AddressInfo).port;
	const tail = (): string => lines.slice(-15).join('\n');

	const boot = async (initial: Record<string, unknown> = {}, untilServing = true): Promise<ExpectedSupervisor> => {
		control(initial);
		const s = await runSupervisor({
			env: { JOPLIN_SERVER_URL: 'http://web:8089/joplin-server', JOPLIN_USERNAME: 'm3s2@example.com', PATH: process.env.PATH, SYNC_INTERVAL: '3600' },
			cliBinPath: fixtureCli,
			secretsDir,
			profileDir,
			healthHost: '127.0.0.1',
			healthPort: 0,
			dataApiPort,
			pid: 4242,
			pingTarget: async (phase?: string) => {
				if (phase === 'after') return { ok: true, detail: 'ok' };
				checks.push(Date.now());
				if (passes <= 0) return { ok: false, detail: 'ECONNREFUSED' };
				passes--;
				return { ok: true, detail: 'ok' };
			},
			write: (line: string) => lines.push(line),
			exit: (code: number) => exits.push(code),
		});
		if (!s) throw new Error(`runSupervisor returned null; log:\n${lines.join('\n')}`);
		sup = s;
		if (untilServing) {
			await waitFor('the supervisor serving the fixture Data API', async () => (s.strategy.status().state === 'serving' ? true : undefined), { timeoutMs: 30_000, intervalMs: 20 })
				.catch(error => {
					throw new Error(`${(error as Error).message}; log tail:\n${tail()}`);
				});
		}
		return s;
	};

	const withApi = <T>(s: ExpectedSupervisor, fn: (api: Api) => Promise<T>): Promise<T> => {
		if (typeof s.strategy.withApi !== 'function') throw new Error('Missing feature (M3-S2 test plan §Seams): strategy.withApi(fn) does not exist, so no request can be queued');
		return s.strategy.withApi(fn);
	};

	// A Data API request through the queue: which server answered, with which status.
	const notes = (s: ExpectedSupervisor): Promise<{ status: number; server?: number }> => withApi(s, async api => {
		const res = await fetch(`${api.baseUrl}/notes?token=${encodeURIComponent(api.token)}`, { signal: AbortSignal.timeout(10_000) });
		const body = await res.json() as { server?: number };
		return { status: res.status, server: body.server };
	});

	const pingOk = async (): Promise<boolean> => {
		try {
			const res = await fetch(`http://127.0.0.1:${dataApiPort}/ping`, { signal: AbortSignal.timeout(1_000) });
			return (await res.text()) === 'JoplinClipperServer';
		} catch {
			return false;
		}
	};

	// A cycle whose attempt fails with `failing` (control.json) after its check passed; every later check fails.
	const serveBackCase = async (failing: Record<string, unknown>, failingCommand: 'sync' | 'e2ee decrypt'): Promise<void> => {
		const s = await boot();
		const health0 = await getJson(healthPort(), '/healthz');
		expect(health0.status).toBe(200);
		const lastSync = health0.body.lastSync;
		const [firstServer] = starts('server start');
		control({ ...failing, syncMs: 1_000 });
		passes = 1;
		const checksBefore = checks.length;
		void s.strategy.requestSync('manual');
		// Requests queued in the cycle (the old server is being stopped or is stopped).
		await waitFor('the old server stopped', async () => (procState(firstServer.pid) === 'gone' ? true : undefined), { timeoutMs: 15_000, intervalMs: 10 });
		const queued = [notes(s), notes(s), notes(s)];
		const settled = Promise.allSettled(queued);
		await waitFor(`the failing ${failingCommand} to end`, async () => (ends(failingCommand).length >= 2 ? true : undefined), { timeoutMs: 15_000, intervalMs: 10 });
		const failedEnd = ends(failingCommand)[1];
		const failedAt = failedEnd.t;
		// The Data API answers again, then the next attempt's check comes (after the backoff).
		const apiBackAt = await waitFor('the Data API to answer /ping again', async () => (await pingOk() ? Date.now() : undefined), { timeoutMs: 20_000, intervalMs: 10 })
			.catch(error => {
				throw new Error(`${(error as Error).message}; state ${s.strategy.status().state}; server starts ${JSON.stringify(starts('server start'))}; log tail:\n${tail()}`);
			});
		const nextCheck = await waitFor('the next attempt\'s target check', async () => checks.slice(checksBefore + 1)[0], { timeoutMs: 20_000, intervalMs: 10 });
		const serveBack = starts('server start').filter(r => r.t >= failedAt);
		expect(serveBack).toHaveLength(1);
		expect({ serveBackBeforeNextCheck: serveBack[0].t < nextCheck, apiBackBeforeNextCheck: apiBackAt <= nextCheck, backoffAfterFailure: nextCheck - failedAt >= 1_000 })
			.toEqual({ serveBackBeforeNextCheck: true, apiBackBeforeNextCheck: true, backoffAfterFailure: true });
		// decrypt ran in the serve-back because `sync` ran in this attempt. The failing process itself is excluded by pid:
		// a fixture child that crashes at once can record its start and its end in the same millisecond (CI runs 50329773867).
		const decrypts = starts('e2ee decrypt').filter(r => r.pid !== failedEnd.pid && r.t >= failedAt && r.t <= serveBack[0].t);
		expect(decrypts).toHaveLength(1);
		// The queued requests completed against the served-back API with its token: none lost, none refused.
		const results = await withTimeout('the queued requests', settled, 30_000);
		expect(results.map(r => (r.status === 'fulfilled' ? r.value : { rejected: String(r.reason) }))).toEqual([0, 1, 2].map(() => ({ status: 200, server: serveBack[0].pid })));
		// serving again, lastSync unchanged, the failure recorded in /status.
		expect(s.strategy.status().state).toBe('serving');
		const health = await getJson(healthPort(), '/healthz');
		expect({ status: health.status, body: health.body }).toEqual({ status: 200, body: { state: 'ready', lastSync } });
		const status = await getJson(healthPort(), '/status');
		const last = status.body.lastSync as { result?: string; error?: string } | undefined;
		expect({ status: status.status, apiUp: status.body.apiUp, result: last?.result, hasError: typeof last?.error === 'string' && last.error !== '' })
			.toEqual({ status: 200, apiUp: true, result: 'failed', hasError: true });
		// The following attempts fail their check: no further sync, the served-back server keeps running.
		await waitFor('two more failed checks', async () => (checks.length >= checksBefore + 3 ? true : undefined), { timeoutMs: 30_000, intervalMs: 50 });
		expect(starts('sync').filter(r => r.t > failedAt)).toEqual([]);
		expect(procState(serveBack[0].pid)).toBe('alive');
		expect(exits).toEqual([]);
	};

	test('sb01 a negative sync verdict (no Completed line) in a cycle → served back before the backoff wait; queued requests complete; lastSync kept; result failed', async () => {
		await serveBackCase({ sync: 'no-completed' }, 'sync');
	});

	test('sb02 a `sync` crash (exit 1) in a cycle → served back the same way', async () => {
		await serveBackCase({ sync: 'crash' }, 'sync');
	});

	test('sb03 an `e2ee decrypt` crash in a cycle → served back the same way (decrypt runs again in the serve-back)', async () => {
		await serveBackCase({ decrypt: 'crash' }, 'e2ee decrypt');
	});

	test('sb04 `server start` crashing in the serve-back is a crash (A3): state cycling, /healthz 200 syncing; served once an attempt succeeds', async () => {
		const s = await boot();
		const lastSync = (await getJson(healthPort(), '/healthz')).body.lastSync;
		control({ sync: 'crash', serverCrashStarts: [2] });
		passes = 1;
		const checksBefore = checks.length;
		void s.strategy.requestSync('manual');
		await waitFor('the serve-back server to crash', async () => (ends('server start').some(r => r.code === 1) ? true : undefined), { timeoutMs: 20_000, intervalMs: 10 })
			.catch(error => {
				throw new Error(`${(error as Error).message}; server starts ${JSON.stringify(starts('server start'))}; log tail:\n${tail()}`);
			});
		await waitFor('the next (failing) check', async () => (checks.length >= checksBefore + 2 ? true : undefined), { timeoutMs: 20_000, intervalMs: 10 });
		expect(s.strategy.status().state).toBe('cycling');
		const health = await getJson(healthPort(), '/healthz');
		expect({ status: health.status, state: health.body.state, lastSync: health.body.lastSync }).toEqual({ status: 200, state: 'syncing', lastSync });
		expect(await pingOk()).toBe(false);
		// The target is back and the CLI healthy: the next attempt serves.
		control({});
		passes = Number.POSITIVE_INFINITY;
		await waitFor('serving again', async () => (s.strategy.status().state === 'serving' && await pingOk() ? true : undefined), { timeoutMs: 60_000, intervalMs: 50 });
	});

	test('sb05 NEG: the same failure in the initial attempt starts no server; /healthz stays 503 starting', async () => {
		await boot({ sync: 'no-completed' }, false);
		await waitFor('three failed initial attempts', async () => (ends('sync').length >= 3 ? true : undefined), { timeoutMs: 30_000, intervalMs: 20 });
		expect(starts('server start')).toEqual([]);
		const health = await getJson(healthPort(), '/healthz');
		expect({ status: health.status, body: health.body }).toEqual({ status: 503, body: { state: 'starting' } });
		expect(await pingOk()).toBe(false);
	});
});
