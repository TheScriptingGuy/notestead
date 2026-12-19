// M3-AC20, integration part (docs/backlog/M3.md §M3-S2; docs/test-plans/M3-S2.md; ADR-0003 A6 §3): after the first
// success, an attempt that stopped `server start` and then fails or crashes runs `e2ee decrypt --force` (only if `sync`
// ran) and `server start --quiet` with a fresh token BEFORE its backoff wait; the state returns to `serving`, lastSync
// keeps its value, /status.lastSync.result is "failed" with the reason; requests queued in that cycle complete against
// the served-back API; the next attempt starts with the A2 check.
// The real supervisor and CliRunner drive REAL child processes: the fixture CLI (tests/fixtures/m3-s1/fixture-cli.mjs,
// steered by <profile>/control.json; its server answers 200 only with the token it was started with). Real timers.
// The target check is injected: the cycle's own check passes, every later one fails (the target "stays down").
//   sb01 negative sync verdict · sb02 `sync` crash · sb03 `e2ee decrypt` crash: each serves back before the backoff
//   sb04 `server start` crashing in the serve-back: a crash (A3), state `cycling`, /healthz 200 syncing until the next
//        attempt (inside the backoff)
//   sb05 NEG: the same failure in the INITIAL attempt starts no server; /healthz stays 503 starting
// ADR-0003 A8 §1, serve-only recovery: an attempt after the first success that fails (its target check included) and
// leaves no server running, without having started one, runs decrypt (only if pending), `config --import` and
// `server start` before its backoff; no sync, no probe.
//   sb06 after a crashed serve-back server, the failing-check attempt runs exactly `config --import` + `server start`
//        (no decrypt: the serve-back's decrypt exited 0), queued requests complete on the new server with the new token
//   sb07 decrypt pending (the cycle's decrypt crashed): the serve-only attempt runs exactly one decrypt, before its
//        server; control: sb06 runs none
//   sb08 the server ends on its own while serving, the check failing: the Data API answers again after the first
//        backoff step, with no sync
//   sb09 (A9 §4) a decrypt exit 1 without the password line: degraded e2ee-decrypt, served back without a decrypt.
//        The fixture's decrypt "crash" is a SIGKILL since M3-S3 (dispute D2): exit 1 is no longer a crash.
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
		// Inside the backoff (≥ 1 s) before the next attempt, which serves only (A8 §1: sb06).
		const health = await getJson(healthPort(), '/healthz');
		const observed = { state: s.strategy.status().state, ping: await pingOk(), checks: checks.length - checksBefore };
		expect({ ...observed, status: health.status, healthState: health.body.state, lastSync: health.body.lastSync })
			.toEqual({ state: 'cycling', ping: false, checks: 1, status: 200, healthState: 'syncing', lastSync });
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

	// A8 §1: the cycle fails (`failing`), its serve-back server crashes, and every later check fails. Returns the CLI
	// records from the serve-back server's crash to the serve-only server's /ping, and that server.
	const serveOnlyAfterCrashedServeBack = async (failing: Record<string, unknown>, then: Record<string, unknown>): Promise<{ s: ExpectedSupervisor; lastSync: unknown; between: Rec[]; server: Rec; crashedAt: number; checksAtCrash: number; tokenAtCrash: string }> => {
		const s = await boot();
		const lastSync = (await getJson(healthPort(), '/healthz')).body.lastSync;
		control({ ...failing, serverCrashStarts: [2] });
		passes = 1;
		void s.strategy.requestSync('manual');
		const crashed = await waitFor('the serve-back server to crash', async () => ends('server start').find(r => r.code === 1), { timeoutMs: 20_000, intervalMs: 5 });
		const checksAtCrash = checks.length;
		const tokenAtCrash = String((JSON.parse(readFileSync(join(profileDir, 'imported.json'), 'utf8')) as Record<string, unknown>)['api.token']);
		control(then);
		const server = await waitFor('a serve-only server answering /ping', async () => {
			const later = starts('server start').filter(r => r.t >= crashed.t && r.pid !== crashed.pid);
			return later.length > 0 && await pingOk() ? later[0] : undefined;
		}, { timeoutMs: 20_000, intervalMs: 20 }).catch(error => {
			throw new Error(`${(error as Error).message}; state ${s.strategy.status().state}; checks since the crash ${checks.length - checksAtCrash}; starts ${JSON.stringify(records('pids.jsonl').filter(r => r.t >= crashed.t))}; log tail:\n${tail()}`);
		});
		const between = records('pids.jsonl').filter(r => r.t >= crashed.t && r.pid !== crashed.pid && r.t <= server.t);
		return { s, lastSync, between, server, crashedAt: crashed.t, checksAtCrash, tokenAtCrash };
	};

	test('sb06 (A8 §1) serve-only after a crashed serve-back server: one failing check, then exactly config --import (new token) and server start; queued requests complete on it; ready, lastSync unchanged, result failed with a target: label; no sync over 3 more attempts', async () => {
		const r = await serveOnlyAfterCrashedServeBack({ sync: 'no-completed' }, { sync: 'no-completed' });
		expect(r.between.map(x => x.command)).toEqual(['config', 'server start']);
		expect(checks.length - r.checksAtCrash).toBe(1);
		const token = String((JSON.parse(readFileSync(join(profileDir, 'imported.json'), 'utf8')) as Record<string, unknown>)['api.token']);
		expect({ newToken: token !== r.tokenAtCrash, hex: /^[0-9a-f]{32,}$/.test(token) }).toEqual({ newToken: true, hex: true });
		const results = await withTimeout('requests on the serve-only server', Promise.all([notes(r.s), notes(r.s), notes(r.s)]), 10_000);
		expect(results).toEqual([0, 1, 2].map(() => ({ status: 200, server: r.server.pid })));
		expect(r.s.strategy.status().state).toBe('serving');
		const health = await getJson(healthPort(), '/healthz');
		expect({ status: health.status, body: health.body }).toEqual({ status: 200, body: { state: 'ready', lastSync: r.lastSync } });
		const last = (await getJson(healthPort(), '/status')).body.lastSync as { result?: string; error?: string } | undefined;
		expect({ result: last?.result, target: String(last?.error).startsWith('target:') }).toEqual({ result: 'failed', target: true });
		const checksNow = checks.length;
		await waitFor('3 more failing attempts', async () => (checks.length >= checksNow + 3 ? true : undefined), { timeoutMs: 30_000, intervalMs: 50 });
		expect(starts('sync').filter(x => x.t > r.crashedAt)).toEqual([]);
		expect(procState(r.server.pid)).toBe('alive');
		expect(exits).toEqual([]);
	});

	test('sb07 (A8 §1) a pending decrypt (the cycle\'s decrypt crashed after its sync): the serve-only attempt runs exactly one decrypt, before config --import and server start (control: sb06 runs none)', async () => {
		const r = await serveOnlyAfterCrashedServeBack({ decrypt: 'crash' }, {});
		expect(r.between.map(x => x.command)).toEqual(['e2ee decrypt', 'config', 'server start']);
		expect(starts('sync').filter(x => x.t > r.crashedAt)).toEqual([]);
		expect((await withTimeout('a request on the serve-only server', notes(r.s), 10_000))).toEqual({ status: 200, server: r.server.pid });
	});

	test('sb08 (A8 §1) the server ends on its own while serving and the check fails: the Data API answers again after the first backoff step, with no sync', async () => {
		const s = await boot();
		const [first] = starts('server start');
		passes = 0;
		writeFileSync(join(profileDir, 'server-exit-now'), '');
		const died = await waitFor('the server to end on its own', async () => ends('server start').find(r => r.pid === first.pid), { timeoutMs: 10_000, intervalMs: 5 });
		const back = await waitFor('the Data API back on a new server', async () => {
			const later = starts('server start').filter(r => r.pid !== first.pid);
			return later.length > 0 && await pingOk() ? { at: Date.now(), server: later[0] } : undefined;
		}, { timeoutMs: 20_000, intervalMs: 20 }).catch(error => {
			throw new Error(`${(error as Error).message}; state ${s.strategy.status().state}; checks ${checks.length}; starts ${JSON.stringify(records('pids.jsonl').filter(r => r.t >= died.t))}; log tail:\n${tail()}`);
		});
		expect(back.server.t - died.t).toBeGreaterThanOrEqual(1_000 - 50);
		expect(back.at - died.t).toBeLessThanOrEqual(10_000);
		expect(starts('sync').filter(x => x.t > died.t)).toEqual([]);
		// A request through the queue runs only once the supervisor's own /ping probe has seen the new server (D2: the
		// test's /ping poller can see it up to one probe interval earlier); then the state is serving within 1 s.
		expect((await withTimeout('a request on the new server', notes(s), 10_000))).toEqual({ status: 200, server: back.server.pid });
		await waitFor('the state serving', async () => (s.strategy.status().state === 'serving' ? true : undefined), { timeoutMs: 1_000, intervalMs: 10 });
	});

	test('sb09 (ADR-0003 A9 §4, M3-S3 dispute D2) an `e2ee decrypt` exit 1 without the password line is a configuration failure, not a crash: served back WITHOUT a decrypt, degraded e2ee-decrypt, no exit (control: sb03 crashes by a signal and decrypts in the serve-back)', async () => {
		const s = await boot();
		control({ decrypt: 'exit-1' });
		passes = 1;
		void s.strategy.requestSync('manual');
		const failedEnd = await waitFor('the cycle\'s decrypt to exit 1', async () => ends('e2ee decrypt').find(r => r.code === 1), { timeoutMs: 15_000, intervalMs: 10 });
		const serveBack = await waitFor('a serve-back server answering /ping', async () => {
			const later = starts('server start').filter(r => r.t >= failedEnd.t);
			return later.length > 0 && await pingOk() ? later[0] : undefined;
		}, { timeoutMs: 20_000, intervalMs: 10 }).catch(error => {
			throw new Error(`${(error as Error).message}; state ${s.strategy.status().state}; starts ${JSON.stringify(records('pids.jsonl').filter(r => r.t >= failedEnd.t))}; log tail:\n${tail()}`);
		});
		expect(starts('e2ee decrypt').filter(r => r.pid !== failedEnd.pid && r.t >= failedEnd.t && r.t <= serveBack.t)).toEqual([]);
		const health = await waitFor('/healthz degraded', async () => {
			const h = await getJson(healthPort(), '/healthz');
			return h.body.state === 'degraded' ? h : undefined;
		}, { timeoutMs: 5_000, intervalMs: 20 });
		const status = await getJson(healthPort(), '/status');
		const last = status.body.lastSync as { result?: string; error?: string } | undefined;
		expect({ healthz: health.status, reason: health.body.reason, apiUp: status.body.apiUp, result: last?.result, error: last?.error })
			.toEqual({ healthz: 503, reason: 'e2ee-decrypt', apiUp: true, result: 'failed', error: 'e2ee:decrypt' });
		expect((await withTimeout('a request on the served-back server', notes(s), 10_000))).toEqual({ status: 200, server: serveBack.pid });
		expect(exits).toEqual([]);
	});
});
