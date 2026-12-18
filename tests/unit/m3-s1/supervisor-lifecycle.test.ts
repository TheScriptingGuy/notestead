// M3-AC1 (docs/backlog/M3.md §M3-S1; docs/test-plans/M3-S1.md; ADR-0003 incl. Amendment A1): the supervisor's state
// machine `starting → syncing → serving ⇄ cycling → stopping`, plus `degraded`, under Jest's fake timers with a pinned
// clock. The CLI is the scripted FakeCli (unit layer: no process is spawned); /healthz is read over real HTTP from the
// supervisor's own health server.
//   - transitions (u01, u02); a cycle on request (u01);
//   - crash restart with exponential backoff 1 s → 60 s cap (u03 the cap, on a retryable failure; u04 one crash while
//     serving; u05 the doubling between crashes);
//   - NEG (u05): a CLI that crashes 5 times in 2 minutes → `degraded`, /healthz 503, and no tight restart loop;
//     controls: 4 crashes then success → serving (u06); 5 crashes spread over more than 2 minutes → not degraded (u07);
//   - graceful shutdown (u08-u13): SIGTERM → the CLI is stopped → exit 0 in under 10 s, from every state, also when the
//     server ignores SIGTERM; nothing starts after it.
// Seams the tests need (test plan §Seams): runSupervisor accepts `cli` (a CliLike) and `pingApi`, and every supervisor
// timer uses the global timer functions. They are declared here and the module is cast to them, so a missing seam fails
// each test with a message instead of failing the type check.
import { afterEach, beforeEach, describe, expect, jest, test } from '@jest/globals';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { get } from 'node:http';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as supervisorModule from '../../../packages/headless/src/supervisor.ts';
import { FakeCli, healthy, syncCompleted } from './support/fakeCli.ts';
import type { Behaviour, CliEvent } from './support/fakeCli.ts';

interface Probe {
	ok: boolean;
	detail: string;
}

interface ExpectedStrategy {
	status(): { state: string };
	requestSync?: (reason: 'timer' | 'write' | 'manual') => Promise<unknown>;
}

interface ExpectedSupervisor {
	strategy: ExpectedStrategy;
	health: Server;
	started: Promise<void>;
	shutdown: (code?: number) => Promise<void>;
}

interface ExpectedOptions {
	env: NodeJS.ProcessEnv;
	cliBinPath: string;
	cli: FakeCli;
	pingApi: () => Promise<Probe>;
	pingTarget: () => Promise<Probe>;
	secretsDir: string;
	profileDir: string;
	healthHost: string;
	healthPort: number;
	dataApiPort: number;
	pid: number;
	write: (line: string) => void;
	exit: (code: number) => void;
}

const runSupervisor = supervisorModule.runSupervisor as unknown as (options: ExpectedOptions) => Promise<ExpectedSupervisor | null>;

const pinned = new Date('2026-12-16T08:00:00.000Z');
// Allowed lateness of a timer-driven step (the nominal delay is a lower bound: no early restart, no jitter below it).
const slackMs = 250;
const backoffMs = [1_000, 2_000, 4_000, 8_000, 16_000, 32_000, 60_000, 60_000, 60_000];

const advance = async (ms: number): Promise<void> => {
	await jest.advanceTimersByTimeAsync(ms);
};

const healthz = (server: Server): Promise<{ status: number; body: Record<string, unknown> }> => new Promise((resolve, reject) => {
	const { port } = server.address() as AddressInfo;
	const req = get({ host: '127.0.0.1', port, path: '/healthz', agent: false }, res => {
		let text = '';
		res.setEncoding('utf8');
		res.on('data', chunk => {
			text += chunk;
		});
		res.on('end', () => {
			try {
				resolve({ status: res.statusCode ?? 0, body: JSON.parse(text) as Record<string, unknown> });
			} catch (error) {
				reject(new Error(`/healthz answered ${res.statusCode} with a body that is not JSON: ${text.slice(0, 200)} (${String(error)})`));
			}
		});
	});
	req.on('error', reject);
});

describe('M3-AC1 supervisor state machine (fake timers, scripted CLI)', () => {
	let dir: string;
	let secretsDir: string;
	let profileDir: string;
	let lines: string[];
	let exits: { code: number; t: number }[];
	let sup: ExpectedSupervisor | null;
	let cli: FakeCli;
	// The supervisor's state when each CLI start happened (sampled by the FakeCli wrapper below).
	let statesAtStart: { name: string; t: number; state: string | undefined }[];

	beforeEach(() => {
		jest.useFakeTimers({ now: pinned, doNotFake: ['nextTick', 'setImmediate', 'queueMicrotask'] });
		dir = mkdtempSync(join(tmpdir(), 'm3s1-unit-'));
		secretsDir = join(dir, 'secrets');
		profileDir = join(dir, 'data', 'profile');
		mkdirSync(secretsDir);
		writeFileSync(join(secretsDir, 'joplin_password'), 'nstm3s1syncpw Δ$x!\n');
		writeFileSync(join(secretsDir, 'e2ee_master_password'), 'nstm3s1masterpw Δ$x!');
		lines = [];
		exits = [];
		sup = null;
		statesAtStart = [];
	});

	afterEach(async () => {
		if (sup) {
			void sup.shutdown(0);
			await advance(30_000);
			sup.health.closeAllConnections?.();
			sup.health.close();
		}
		jest.useRealTimers();
		rmSync(dir, { recursive: true, force: true });
	});

	const boot = async (script: (name: string, n: number) => Behaviour, pingTarget: () => Promise<Probe> = async () => ({ ok: true, detail: 'ok' })): Promise<ExpectedSupervisor> => {
		cli = new FakeCli(script);
		const start = cli.start.bind(cli);
		cli.start = (command: string[], input?: string) => {
			const handle = start(command, input);
			statesAtStart.push({ name: cli.events[cli.events.length - 1].name, t: Date.now(), state: sup?.strategy.status().state });
			return handle;
		};
		const s = await runSupervisor({
			env: { JOPLIN_SERVER_URL: 'http://web:8089/joplin-server', JOPLIN_USERNAME: 'm3s1@example.com', PATH: process.env.PATH },
			// Never spawned when the `cli` seam is honoured; a missing seam spawns this and fails below.
			cliBinPath: join(dir, 'no-such-joplin-the-cli-seam-was-ignored.mjs'),
			cli,
			pingApi: cli.pingApi,
			pingTarget,
			secretsDir,
			profileDir,
			healthHost: '127.0.0.1',
			healthPort: 0,
			dataApiPort: 41184,
			pid: 4242,
			write: line => lines.push(line),
			exit: code => exits.push({ code, t: Date.now() }),
		});
		if (!s) throw new Error(`runSupervisor returned null; log:\n${lines.join('\n')}`);
		sup = s;
		await advance(0);
		if (cli.events.length === 0) {
			throw new Error('Seam missing (docs/test-plans/M3-S1.md §Seams): runSupervisor did not use the injected `cli` (CliLike) option; '
				+ `no CLI command reached the scripted CLI. Supervisor log:\n${lines.join('\n')}`);
		}
		return s;
	};

	const state = (): string => (sup as ExpectedSupervisor).strategy.status().state;

	const untilState = async (wanted: string, withinMs: number): Promise<number> => {
		const deadline = Date.now() + withinMs;
		while (Date.now() <= deadline) {
			if (state() === wanted) return Date.now();
			await advance(50);
		}
		throw new Error(`state did not become ${wanted} within ${withinMs} ms (fake clock); it is ${state()}; CLI events: ${JSON.stringify(cli.events.slice(-12))}; log tail:\n${lines.slice(-15).join('\n')}`);
	};

	// Marks are positions in the event log, not times: under the fake clock many events share one millisecond.
	const mark = (): number => cli.events.length;
	const startsSince = (m: number): CliEvent[] => cli.events.slice(m).filter(e => e.kind === 'start');

	const requestSync = (s: ExpectedSupervisor): Promise<unknown> => {
		if (typeof s.strategy.requestSync !== 'function') {
			throw new Error('Missing feature (ADR-0003 Decision 2; test plan §Seams): strategy.requestSync(reason) does not exist, so there is no cycle (serving ⇄ cycling)');
		}
		return s.strategy.requestSync('manual');
	};

	test('u01: starting → syncing → serving; a requested cycle goes serving → cycling → serving; /healthz 503 then 200', async () => {
		const s = await boot(name => {
			if (name === 'config') return { kind: 'exit', code: 0, afterMs: 500 };
			if (name === 'sync') return { kind: 'exit', code: 0, afterMs: 6_000, output: syncCompleted };
			if (name === 'e2ee decrypt') return { kind: 'exit', code: 0, afterMs: 5_000 };
			return healthy(name);
		});
		expect(state()).toBe('starting');
		expect((await healthz(s.health)).status).toBe(503);
		await advance(1_000); // config ended at 500 ms; sync runs until 6 500 ms
		expect(cli.starts('sync')).toHaveLength(1);
		expect(state()).toBe('syncing');
		expect((await healthz(s.health)).status).toBe(503);
		await untilState('serving', 30_000);
		expect(cli.serving()).toBe(true);
		const ready = await healthz(s.health);
		expect(ready.status).toBe(200);

		const cycleStart = Date.now();
		const cycle = requestSync(s);
		await advance(1_000);
		expect(cli.starts('sync').filter(e => e.t >= cycleStart)).toHaveLength(1);
		expect(state()).toBe('cycling');
		// D1: the scripted cycle takes ~11 s of fake time (sync 6 s + decrypt 5 s); the clock must pass it before the await.
		await advance(15_000);
		await cycle;
		await untilState('serving', 30_000);
		expect(cli.serving()).toBe(true);
		expect((await healthz(s.health)).status).toBe(200);
		// One server at a time, and the one from before the cycle was stopped by the supervisor (SIGTERM), not left running.
		expect(cli.running().filter(p => p.name === 'server start')).toHaveLength(1);
		expect(cli.processes.filter(p => p.name === 'server start' && !p.running).every(p => p.signals.some(x => x.signal === 'SIGTERM'))).toBe(true);
		expect(exits).toEqual([]);
	});

	test('u02: shutdown from serving goes to `stopping` before the server is signalled, and never leaves it', async () => {
		const s = await boot(healthy);
		await untilState('serving', 30_000);
		const server = cli.currentServer();
		void s.shutdown(0);
		await advance(0);
		expect(state()).toBe('stopping');
		await advance(10_000);
		expect(server?.signals[0]?.signal).toBe('SIGTERM');
		// The server's exit on SIGTERM must not be taken for a crash: nothing restarts, the state stays `stopping`.
		const after = mark();
		await advance(120_000);
		expect(startsSince(after)).toEqual([]);
		expect(state()).toBe('stopping');
	});

	test('u03: failed attempts back off 1 s, 2 s, 4 s … capped at 60 s (sync target unreachable: no sync is started)', async () => {
		const pings: number[] = [];
		const s = await boot(healthy, async () => {
			pings.push(Date.now());
			return { ok: false, detail: 'ECONNREFUSED' };
		});
		await advance(260_000);
		expect(pings.length).toBeGreaterThanOrEqual(backoffMs.length + 1);
		const delays = pings.slice(1, backoffMs.length + 1).map((t, i) => t - pings[i]);
		const verdicts = delays.map((d, i) => (d >= backoffMs[i] && d <= backoffMs[i] + slackMs ? 'ok' : `delay ${i + 1} was ${d} ms, expected ${backoffMs[i]} ms (+${slackMs})`));
		expect(verdicts).toEqual(backoffMs.map(() => 'ok'));
		expect(cli.starts('sync')).toEqual([]);
		expect(state()).not.toBe('serving');
		expect((await healthz(s.health)).status).toBe(503);
		expect(exits).toEqual([]);
	});

	test('u04: a server crash while serving restarts the CLI after 1 s (not before), back to serving; the supervisor does not exit', async () => {
		await boot(healthy);
		await untilState('serving', 30_000);
		await advance(30_000);
		const server = cli.currentServer();
		expect(server).toBeDefined();
		const crashedAt = Date.now();
		const m = mark();
		server?.crash({ code: 1 });
		await advance(1_000 - 1);
		expect(startsSince(m)).toEqual([]);
		await advance(slackMs + 1);
		const restart = startsSince(m);
		expect(restart.length).toBeGreaterThanOrEqual(1);
		expect(restart[0].t - crashedAt).toBeGreaterThanOrEqual(1_000);
		await untilState('serving', 60_000);
		expect(cli.serving()).toBe(true);
		expect(exits).toEqual([]);
	});

	test('u05 NEG: a CLI that crashes 5 times in 2 minutes → `degraded`, /healthz 503; backoff doubles between crashes; no restart loop', async () => {
		// `sync` killed by a signal nobody sent (for example the OOM killer under the 768 MiB limit), every time.
		const s = await boot(name => (name === 'sync' ? { kind: 'exit', signal: 'SIGKILL', afterMs: 100 } : healthy(name)));
		await advance(60_000);
		const crashes = cli.events.filter(e => e.kind === 'exit' && e.name === 'sync' && e.signal === 'SIGKILL');
		expect(crashes.length).toBe(5);
		expect(crashes[4].t - crashes[0].t).toBeLessThan(120_000);
		const delays = crashes.slice(0, 4).map(c => (startsSince(cli.events.indexOf(c) + 1)[0]?.t ?? Number.NaN) - c.t);
		const verdicts = delays.map((d, i) => (d >= backoffMs[i] && d <= backoffMs[i] + slackMs ? 'ok' : `restart ${i + 1} came ${d} ms after the crash, expected ${backoffMs[i]} ms (+${slackMs})`));
		expect(verdicts).toEqual(['ok', 'ok', 'ok', 'ok']);
		expect(state()).toBe('degraded');
		const health = await healthz(s.health);
		expect(health.status).toBe(503);
		expect(health.body.state).toBe('degraded');

		// No loop: over the next 10 minutes at most one attempt per 60 s, the state stays degraded, the process stays up.
		const degradedAt = Date.now();
		await advance(600_000);
		const later = cli.events.filter(e => e.kind === 'start' && e.t > degradedAt && e.name === 'sync');
		expect(later.length).toBeLessThanOrEqual(10);
		for (let i = 1; i < later.length; i++) expect(later[i].t - later[i - 1].t).toBeGreaterThanOrEqual(60_000);
		expect(state()).toBe('degraded');
		expect((await healthz(s.health)).status).toBe(503);
		expect(exits).toEqual([]);
		expect(cli.running().filter(p => p.name !== 'server start')).toEqual([]);
	});

	test('u06 control: 4 crashes and then a good sync → serving, never degraded (the threshold is 5)', async () => {
		const s = await boot((name, n) => (name === 'sync' && n <= 4 ? { kind: 'exit', signal: 'SIGKILL', afterMs: 100 } : healthy(name)));
		await untilState('serving', 120_000);
		expect(cli.events.filter(e => e.kind === 'exit' && e.name === 'sync' && e.signal === 'SIGKILL')).toHaveLength(4);
		expect(statesAtStart.map(x => x.state)).not.toContain('degraded');
		expect((await healthz(s.health)).status).toBe(200);
	});

	test('u07 control: 5 server crashes spread over more than 2 minutes (40 s of serving each) → still serving, never degraded', async () => {
		const s = await boot(healthy);
		const crashTimes: number[] = [];
		for (let i = 0; i < 5; i++) {
			await untilState('serving', 120_000);
			await advance(40_000);
			crashTimes.push(Date.now());
			cli.currentServer()?.crash({ code: 1 });
			await advance(0);
		}
		expect(crashTimes[4] - crashTimes[0]).toBeGreaterThan(120_000);
		await untilState('serving', 120_000);
		expect(statesAtStart.map(x => x.state)).not.toContain('degraded');
		expect((await healthz(s.health)).status).toBe(200);
		expect(exits).toEqual([]);
	});

	const expectCleanExit = (signalledAt: number): void => {
		expect(exits.map(e => e.code)).toEqual([0]);
		expect(exits[0].t - signalledAt).toBeLessThan(10_000);
		// At exit time no CLI child is left running.
		expect(cli.processes.filter(p => p.startedAt <= exits[0].t && (p.running || cli.events.some(e => e.kind === 'exit' && e.pid === p.pid && e.t > exits[0].t)))).toEqual([]);
	};

	test('u08: SIGTERM while serving → the server is stopped → exit 0 in under 10 s; nothing starts afterwards', async () => {
		const s = await boot(healthy);
		await untilState('serving', 30_000);
		const server = cli.currentServer();
		const t = Date.now();
		const m = mark();
		void s.shutdown(0);
		await advance(10_000);
		expect(server?.signals.map(x => x.signal)).toContain('SIGTERM');
		expectCleanExit(t);
		await advance(120_000);
		expect(startsSince(m)).toEqual([]);
	});

	test('u09: SIGTERM while serving, server ignores SIGTERM → SIGKILL in time, exit 0 in under 10 s', async () => {
		const s = await boot(name => (name === 'server start' ? { kind: 'serve', ignoreSigterm: true } : healthy(name)));
		await untilState('serving', 30_000);
		const server = cli.currentServer();
		const t = Date.now();
		void s.shutdown(0);
		await advance(10_000);
		expect(server?.signals.map(x => x.signal)).toEqual(['SIGTERM', 'SIGKILL']);
		expectCleanExit(t);
	});

	test('u10: SIGTERM during the initial sync (syncing) → the sync child is stopped, no decrypt or server starts, exit 0 in under 10 s', async () => {
		const s = await boot(name => (name === 'sync' ? { kind: 'hang' } : healthy(name)));
		await advance(1_000);
		expect(state()).toBe('syncing');
		const sync = cli.running().find(p => p.name === 'sync');
		const t = Date.now();
		const m = mark();
		void s.shutdown(0);
		await advance(10_000);
		expect(sync?.signals.map(x => x.signal)).toContain('SIGTERM');
		expectCleanExit(t);
		await advance(120_000);
		expect(startsSince(m)).toEqual([]);
	});

	test('u11: SIGTERM during a backoff wait → exit 0 within 1 s, no attempt afterwards', async () => {
		const s = await boot(healthy, async () => ({ ok: false, detail: 'ECONNREFUSED' }));
		await advance(5_000); // inside the 4 s wait after the third failure
		const t = Date.now();
		const m = mark();
		void s.shutdown(0);
		await advance(1_000);
		expect(exits.map(e => e.code)).toEqual([0]);
		expect(exits[0].t - t).toBeLessThanOrEqual(1_000);
		await advance(120_000);
		expect(startsSince(m)).toEqual([]);
	});

	test('u12: SIGTERM during a cycle (cycling) → the cycle\'s child is stopped, no server starts again, exit 0 in under 10 s', async () => {
		const s = await boot((name, n) => (name === 'sync' && n === 2 ? { kind: 'hang' } : healthy(name)));
		await untilState('serving', 30_000);
		void requestSync(s).catch(() => undefined);
		await advance(1_000);
		expect(state()).toBe('cycling');
		const t = Date.now();
		const m = mark();
		void s.shutdown(0);
		await advance(10_000);
		expectCleanExit(t);
		await advance(120_000);
		expect(startsSince(m)).toEqual([]);
	});

	// ADR-0003 A2 "where the check runs in a cycle", implemented in M3-S1 ahead of M3-AC3 (test plan §Round 3).
	test('u15 (A2): a cycle whose target check fails is skipped: the server is never stopped, no sync runs, the state stays serving (/healthz 200); it retries with backoff and cycles once the target is back', async () => {
		let targetUp = true;
		const checks: { t: number; state: string }[] = [];
		const s = await boot(healthy, async () => {
			checks.push({ t: Date.now(), state: sup?.strategy.status().state ?? 'none' });
			return targetUp ? { ok: true, detail: 'ok' } : { ok: false, detail: 'ECONNREFUSED' };
		});
		await untilState('serving', 30_000);
		const server = cli.currentServer();
		targetUp = false;
		const m = mark();
		const checksBefore = checks.length;
		const cycle = requestSync(s);
		let settled = false;
		void cycle.then(() => {
			settled = true;
		});
		await advance(10_000); // the first check and retries after 1, 2 and 4 s
		const outage = checks.slice(checksBefore);
		expect(outage.length).toBeGreaterThanOrEqual(3);
		expect(outage.map(c => c.state).filter(x => x !== 'serving')).toEqual([]);
		expect(outage[2].t - outage[1].t).toBeGreaterThanOrEqual(2_000); // backoff, not a tight loop
		expect(server?.signals).toEqual([]);
		expect(server?.running).toBe(true);
		expect(startsSince(m)).toEqual([]);
		expect(state()).toBe('serving');
		expect((await healthz(s.health)).status).toBe(200);
		expect(settled).toBe(false); // the requested cycle hasn't happened yet

		targetUp = true;
		await advance(10_000);
		await cycle;
		expect(server?.signals.map(x => x.signal)).toEqual(['SIGTERM']);
		expect(startsSince(m).filter(e => e.name === 'sync')).toHaveLength(1);
		await untilState('serving', 30_000);
		expect(exits).toEqual([]);
	});

	test('u16 (A2): a requestSync during a failing cycle\'s retry joins it: one sync when the target is back, no second cycle queued', async () => {
		let targetUp = true;
		const s = await boot(healthy, async () => (targetUp ? { ok: true, detail: 'ok' } : { ok: false, detail: 'ECONNREFUSED' }));
		await untilState('serving', 30_000);
		targetUp = false;
		const m = mark();
		const first = requestSync(s);
		await advance(2_000); // the cycle is now retrying (backing off)
		const second = requestSync(s);
		await advance(1_000);
		targetUp = true;
		await advance(30_000);
		await Promise.all([first, second]);
		await advance(120_000);
		expect(startsSince(m).filter(e => e.name === 'sync')).toHaveLength(1);
		expect(state()).toBe('serving');
	});

	test('u14 (ADR-0003 A3): degraded recovers by itself: the next attempt (≤ 60 s later) that succeeds serves again, /healthz 200, and the crash window is cleared', async () => {
		let healthySync = false;
		const s = await boot(name => (name === 'sync' && !healthySync ? { kind: 'exit', signal: 'SIGKILL', afterMs: 100 } : healthy(name)));
		const degradedAt = await untilState('degraded', 120_000);
		healthySync = true; // the fault has gone away (for example a transient OOM kill)
		const servedAt = await untilState('serving', 60_000 + slackMs + 1_000);
		expect(servedAt - degradedAt).toBeLessThanOrEqual(60_000 + slackMs + 1_000);
		expect((await healthz(s.health)).status).toBe(200);
		// The window was cleared: one crash right after recovery (well inside 120 s of the earlier five) is an ordinary
		// crash, restarted after 1 s, not a return to `degraded`.
		const m = mark();
		cli.currentServer()?.crash({ code: 1 });
		await advance(0);
		expect(state()).not.toBe('degraded');
		await advance(1_000 + slackMs);
		expect(startsSince(m).length).toBeGreaterThanOrEqual(1);
		await untilState('serving', 30_000);
		expect(statesAtStart.filter(x => x.t > servedAt).map(x => x.state)).not.toContain('degraded');
		expect(exits).toEqual([]);
	});

	test('u13: SIGTERM while degraded → exit 0 in under 10 s', async () => {
		const s = await boot(name => (name === 'sync' ? { kind: 'exit', signal: 'SIGKILL', afterMs: 100 } : healthy(name)));
		await untilState('degraded', 120_000);
		const t = Date.now();
		void s.shutdown(0);
		await advance(10_000);
		expectCleanExit(t);
	});

});
