// M3-AC19, unit part (docs/backlog/M3.md §M3-S2; docs/test-plans/M3-S2.md; ADR-0003 A6 §2): /healthz follows A6's
// projection table; /status.apiUp is the instant "Data API up" fact. Plus the health side of M3-AC20 (serve-back).
//   h01 NEG: before the first success the same outage reads 503 {"state":"starting"}, also past HEALTH_STALL_AFTER
//   h02 serving → 200 {"state":"ready","lastSync"}
//   h03 a requested cycle after the first success → 200 {"state":"syncing","lastSync","since"}, then ready again
//   h04 a crash recovery after the first success → 200 syncing (since = the crash), then ready
//   h05 the stall boundary (default HEALTH_STALL_AFTER 900 s): 200 syncing at exactly 900 s, 503 {"state":"stalled",…}
//       from 900 s + 1 ms; logged once; the child is not killed; ready once the cycle ends
//   h06 HEALTH_STALL_AFTER=300 moves the boundary · h07 300–3600 accepted, 299 and 3601 refused naming the setting
//   h08 a skipped cycle (A2 check failed) stays 200 ready · h09 degraded and stopping read 503 with their state
//   h10 /status.apiUp: true serving, false exactly during the outage (outageSince = since), true again
//   h11 (M3-AC20) a failed cycle serves back: 200 syncing during it, then 200 ready with lastSync unchanged,
//       /status.lastSync.result "failed" with the reason · h12 (M3-AC20) `server start` crashing in the serve-back:
//       state cycling, 200 syncing (a crash, A3) until the next attempt, which serves only (A8 §1, serve-only.test.ts)
import { afterEach, describe, expect, test } from '@jest/globals';
import { advance, healthy, makeHarness, syncCompleted } from './support/harness.ts';
import type { Behaviour, Ctx } from './support/harness.ts';

const h = makeHarness('m3s2-healthz');
const quiet = { SYNC_INTERVAL: '3600' };

const iso = (t: number): string => new Date(t).toISOString();

// After serving: wait 40 s, request a cycle; returns the time the old server got SIGTERM (the outage's start).
const startCycle = async (ctx: Ctx): Promise<number> => {
	await advance(40_000);
	const server = ctx.cli.currentServer();
	void ctx.sup.strategy.requestSync('manual');
	await advance(0);
	const t = server?.signals[0]?.t;
	if (t === undefined) throw new Error(`the requested cycle did not stop the server; log tail:\n${ctx.lines.slice(-10).join('\n')}`);
	return t;
};

describe('M3-AC19 /healthz during cycles, M3-AC20 serve-back health (fake timers, scripted CLI)', () => {
	afterEach(async () => {
		await h.cleanup();
	});

	test('h01 NEG: before the first success an outage reads 503 {"state":"starting"}, also past HEALTH_STALL_AFTER (M1-AC15 unchanged)', async () => {
		const ctx = await h.boot({ env: quiet, script: name => (name === 'sync' ? { kind: 'exit', code: 0, afterMs: 1_000_000, output: syncCompleted } : healthy(name)) });
		for (const at of [0, 600_000, 900_001, 990_000]) {
			await advance(at - (Date.now() - ctx.checks[0].t));
			const r = await ctx.healthz();
			expect({ at, status: r.status, body: r.body }).toEqual({ at, status: 503, body: { state: 'starting' } });
		}
	});

	test('h02 serving → 200 {"state":"ready","lastSync"}', async () => {
		const ctx = await h.boot({ env: quiet });
		await ctx.untilState('serving', 30_000);
		const r = await ctx.healthz();
		expect(r.status).toBe(200);
		expect(r.body).toEqual({ state: 'ready', lastSync: expect.stringMatching(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/) as unknown });
		expect(r.headers['cache-control']).toBe('no-store');
	});

	test('h03 a requested cycle after the first success → 200 {"state":"syncing","lastSync","since"}; then 200 ready with a newer lastSync', async () => {
		const ctx = await h.boot({ env: quiet, script: (name, n) => (name === 'sync' && n > 1 ? { kind: 'exit', code: 0, afterMs: 10_000, output: syncCompleted } : healthy(name)) });
		await ctx.untilState('serving', 30_000);
		const lastSync = (await ctx.healthz()).body.lastSync;
		const since = await startCycle(ctx);
		for (const dt of [0, 5_000, 9_000]) {
			await advance(dt - (Date.now() - since));
			const r = await ctx.healthz();
			expect({ dt, status: r.status, body: r.body }).toEqual({ dt, status: 200, body: { state: 'syncing', lastSync, since: iso(since) } });
		}
		await advance(5_000);
		const after = await ctx.healthz();
		expect(after.status).toBe(200);
		expect(after.body.state).toBe('ready');
		expect(Date.parse(String(after.body.lastSync))).toBeGreaterThan(Date.parse(String(lastSync)));
	});

	test('h04 a crash recovery after the first success → 200 syncing with since = the crash; then ready', async () => {
		const ctx = await h.boot({ env: quiet });
		await ctx.untilState('serving', 30_000);
		await advance(40_000);
		const lastSync = (await ctx.healthz()).body.lastSync;
		const crashedAt = Date.now();
		ctx.cli.currentServer()?.crash({ code: 1 });
		await advance(500); // inside the 1 s backoff
		const r = await ctx.healthz();
		expect({ status: r.status, body: r.body }).toEqual({ status: 200, body: { state: 'syncing', lastSync, since: iso(crashedAt) } });
		await ctx.untilState('serving', 30_000);
		expect((await ctx.healthz()).body.state).toBe('ready');
	});

	const stallCase = async (env: Record<string, string>, stallMs: number): Promise<void> => {
		const ctx = await h.boot({ env: { ...quiet, ...env }, script: (name, n) => (name === 'sync' && n === 2 ? { kind: 'exit', code: 0, afterMs: stallMs + 100_000, output: syncCompleted } : healthy(name)) });
		await ctx.untilState('serving', 30_000);
		const lastSync = (await ctx.healthz()).body.lastSync;
		const since = await startCycle(ctx);
		const sync = ctx.cli.running().find(p => p.name === 'sync');
		await advance(stallMs - (Date.now() - since));
		const at = await ctx.healthz();
		expect({ status: at.status, body: at.body }).toEqual({ status: 200, body: { state: 'syncing', lastSync, since: iso(since) } });
		await advance(1);
		const over = await ctx.healthz();
		expect({ status: over.status, body: over.body }).toEqual({ status: 503, body: { state: 'stalled', lastSync, since: iso(since) } });
		await advance(50_000);
		expect((await ctx.healthz()).status).toBe(503);
		// A signal, not an action: the child is not killed, and the stall is logged once.
		expect(sync?.signals).toEqual([]);
		expect(sync?.running).toBe(true);
		expect(ctx.lines.filter(l => /stall/i.test(l))).toHaveLength(1);
		await advance(60_000);
		const back = await ctx.healthz();
		expect({ status: back.status, state: back.body.state }).toEqual({ status: 200, state: 'ready' });
	};

	test('h05 stall boundary at the default HEALTH_STALL_AFTER (900 s): 200 syncing at 900 000 ms, 503 stalled at 900 001 ms; logged once; the sync is not killed; ready after it', async () => {
		await stallCase({}, 900_000);
	});

	test('h06 HEALTH_STALL_AFTER=300 → the boundary is at 300 000 ms', async () => {
		await stallCase({ HEALTH_STALL_AFTER: '300' }, 300_000);
	});

	test('h07 HEALTH_STALL_AFTER: 299 and 3601 are refused at start (exit 64) naming the setting; 300 and 3600 are accepted', async () => {
		for (const value of ['299', '3601']) {
			const refused = await h.bootRefused({ HEALTH_STALL_AFTER: value });
			expect({ value, exits: refused.exits, cliStarts: refused.cliStarts, named: refused.lines.some(l => l.includes('HEALTH_STALL_AFTER')) })
				.toEqual({ value, exits: [64], cliStarts: 0, named: true });
			await h.cleanup();
		}
		for (const value of ['300', '3600']) {
			const ctx = await h.boot({ env: { HEALTH_STALL_AFTER: value } });
			await ctx.untilState('serving', 30_000);
			expect({ value, exits: ctx.exits }).toEqual({ value, exits: [] });
			await h.cleanup();
		}
	});

	test('h08 a skipped cycle (the A2 check fails) stays 200 ready throughout', async () => {
		let targetUp = true;
		const ctx = await h.boot({ env: quiet, target: phase => phase !== 'before' || targetUp });
		await ctx.untilState('serving', 30_000);
		await advance(40_000);
		targetUp = false;
		void ctx.sup.strategy.requestSync('manual');
		for (let i = 0; i < 20; i++) {
			await advance(500);
			const r = await ctx.healthz();
			expect({ i, status: r.status, state: r.body.state }).toEqual({ i, status: 200, state: 'ready' });
		}
	});

	test('h09 degraded and stopping read 503 with their state', async () => {
		const ctx = await h.boot({ env: quiet, script: name => (name === 'sync' ? { kind: 'exit', signal: 'SIGKILL', afterMs: 100 } : healthy(name)) });
		await ctx.untilState('degraded', 120_000);
		const d = await ctx.healthz();
		expect({ status: d.status, state: d.body.state }).toEqual({ status: 503, state: 'degraded' });
		await h.cleanup();
		const s = await h.boot({ env: quiet, script: name => (name === 'server start' ? { kind: 'serve', ignoreSigterm: true } : healthy(name)) });
		await s.untilState('serving', 30_000);
		void s.sup.shutdown(0);
		await advance(1_000); // inside the kill grace: the health server still answers
		const st = await s.healthz();
		expect({ status: st.status, body: st.body }).toEqual({ status: 503, body: { state: 'stopping' } });
	});

	test('h10 /status.apiUp is true while serving, false during the outage (outageSince = /healthz since), true again', async () => {
		const ctx = await h.boot({ env: quiet, script: (name, n) => (name === 'sync' && n > 1 ? { kind: 'exit', code: 0, afterMs: 10_000, output: syncCompleted } : healthy(name)) });
		await ctx.untilState('serving', 30_000);
		const up = await ctx.status();
		expect({ status: up.status, apiUp: up.body.apiUp, outageSince: up.body.outageSince }).toEqual({ status: 200, apiUp: true, outageSince: undefined });
		const since = await startCycle(ctx);
		await advance(5_000);
		const down = await ctx.status();
		expect({ apiUp: down.body.apiUp, outageSince: down.body.outageSince }).toEqual({ apiUp: false, outageSince: iso(since) });
		expect((await ctx.healthz()).body.since).toBe(iso(since));
		await advance(10_000);
		expect((await ctx.status()).body.apiUp).toBe(true);
	});

	const serveBackScript = (failing: Behaviour) => (name: string, n: number): Behaviour => (name === 'sync' && n === 2 ? failing : healthy(name));

	test('h11 (M3-AC20) a cycle whose sync fails the verdict serves back: 200 syncing during it, then 200 ready, lastSync unchanged, /status.lastSync.result "failed" with the reason', async () => {
		let targetUp = true;
		// A sync that exits 0 without the report's Completed line: a negative verdict (ADR-0003 A1), not a crash.
		const ctx = await h.boot({ env: quiet, target: phase => phase !== 'before' || targetUp, script: serveBackScript({ kind: 'exit', code: 0, afterMs: 8_000, output: ['Starting synchronisation...'] }) });
		await ctx.untilState('serving', 30_000);
		const lastSync = (await ctx.healthz()).body.lastSync;
		const since = await startCycle(ctx);
		targetUp = false; // the following attempts fail their check: no further outage
		await advance(4_000);
		expect((await ctx.healthz()).body).toEqual({ state: 'syncing', lastSync, since: iso(since) });
		await advance(10_000);
		expect(ctx.cli.serving()).toBe(true);
		expect(ctx.state()).toBe('serving');
		const r = await ctx.healthz();
		expect({ status: r.status, body: r.body }).toEqual({ status: 200, body: { state: 'ready', lastSync } });
		const st = await ctx.status();
		const last = st.body.lastSync as { result?: string; error?: string } | undefined;
		expect({ apiUp: st.body.apiUp, result: last?.result, hasError: typeof last?.error === 'string' && last.error !== '' }).toEqual({ apiUp: true, result: 'failed', hasError: true });
	});

	test('h12 (M3-AC20) `server start` crashing in the serve-back is a crash (A3): state cycling, /healthz 200 syncing', async () => {
		let targetUp = true;
		const ctx = await h.boot({
			env: quiet,
			target: phase => phase !== 'before' || targetUp,
			script: (name, n) => {
				if (name === 'sync' && n === 2) return { kind: 'exit', code: 1, afterMs: 3_000 };
				if (name === 'server start' && n === 2) return { kind: 'exit', code: 1, afterMs: 200 };
				return healthy(name);
			},
		});
		await ctx.untilState('serving', 30_000);
		const lastSync = (await ctx.healthz()).body.lastSync;
		const since = await startCycle(ctx);
		targetUp = false;
		// Inside the backoff after the crash (sync crash at ~3 s, serve-back server crash at ~3.2 s, next attempt at ~4.2 s,
		// which serves again under A8 §1: h13).
		await advance(3_600);
		expect(ctx.cli.starts('server start')).toHaveLength(2);
		expect(ctx.cli.serving()).toBe(false);
		expect(ctx.state()).toBe('cycling');
		const r = await ctx.healthz();
		expect({ status: r.status, body: r.body }).toEqual({ status: 200, body: { state: 'syncing', lastSync, since: iso(since) } });
	});
});
