// M3-AC4, unit part (docs/backlog/M3.md §M3-S2; docs/test-plans/M3-S2.md; ADR-0003 Decision 2, A6 §4, ADR-0006):
// Data API calls made while the Data API is down are queued (not failed) and complete after the cycle, up to
// CYCLE_QUEUE_TIMEOUT (default 60 s); after that they are refused with 503 and Retry-After, and their function never runs.
//   q01 queued calls complete after the cycle, on the new server, none lost · q02 a call waits up to 60 s by default and
//   is refused just after; the function never ran · q03 gate 1: CYCLE_QUEUE_TIMEOUT > 90 is refused at start, naming the
//   setting; NEG: 90 is accepted.
// Retry-After (A6 §4): clamp(ceil((outageMsP50 − elapsed) / 1000), 5, 60), with 20 s for outageMsP50 before the first
// measured cycle (the initial attempt is not a cycle); the body is {"error": "…Notestead is syncing… retry in N s"}.
//   r01 before any measured cycle → 20 s minus elapsed (19) · r02 a p50 of 40 s at 10.5 s → 30 · r03 an overrunning
//   cycle → 5 · r04 a p50 of 200 s → 60.
// The outage of a cycle here is exactly sync + decrypt (the scripted CLI stops and starts at once and /ping answers at
// the first probe), the same for every measured cycle, so the p50 is unambiguous.
import { afterEach, describe, expect, test } from '@jest/globals';
import { advance, healthy, makeHarness, syncCompleted } from './support/harness.ts';
import type { Behaviour, Ctx, SyncingRejection } from './support/harness.ts';

const h = makeHarness('m3s2-queue');

// Cycles 1..n-1 (sync starts 2..n) take `syncMs`; the n-th cycle's sync hangs until stopped. The initial sync is instant.
const cyclesThenHang = (syncMs: number, measured: number) => (name: string, n: number): Behaviour => {
	if (name !== 'sync' || n === 1) return healthy(name);
	if (n <= measured + 1) return { kind: 'exit', code: 0, afterMs: syncMs, output: syncCompleted };
	return { kind: 'hang' };
};

const runCycles = async (ctx: Ctx, count: number, eachMs: number): Promise<void> => {
	for (let i = 0; i < count; i++) {
		await advance(40_000);
		const done = ctx.sup.strategy.requestSync('manual');
		await advance(eachMs + 1_000);
		await done;
	}
};

// Starts the hanging cycle, queues one call `queuedAfterMs` into the outage and returns how it settled and when.
const refusedCall = async (ctx: Ctx, queuedAfterMs: number, waitMs: number): Promise<{ rejection?: SyncingRejection; ranFn: boolean; settledAfterMs?: number; outageStart: number }> => {
	await advance(40_000);
	const server = ctx.cli.currentServer();
	void ctx.sup.strategy.requestSync('manual');
	await advance(0);
	const outageStart = server?.signals[0]?.t ?? Number.NaN;
	expect(Number.isFinite(outageStart)).toBe(true);
	await advance(queuedAfterMs);
	let ranFn = false;
	let rejection: SyncingRejection | undefined;
	let settledAt: number | undefined;
	void ctx.withApi(async () => {
		ranFn = true;
		return 'ran';
	}).then(() => {
		settledAt = Date.now();
	}, (error: unknown) => {
		settledAt = Date.now();
		rejection = error as SyncingRejection;
	});
	await advance(waitMs);
	return { rejection, ranFn, settledAfterMs: settledAt === undefined ? undefined : settledAt - outageStart, outageStart };
};

const expectRetryAfter = (r: { rejection?: SyncingRejection; ranFn: boolean }, seconds: number): void => {
	expect(r.ranFn).toBe(false);
	expect(r.rejection).toBeDefined();
	expect({ status: r.rejection?.status, retryAfter: r.rejection?.retryAfter }).toEqual({ status: 503, retryAfter: seconds });
	expect(r.rejection?.body?.error).toMatch(/Notestead is syncing/);
	expect(r.rejection?.body?.error).toContain(`retry in ${seconds} s`);
};

describe('M3-AC4 queueing during a cycle, CYCLE_QUEUE_TIMEOUT and Retry-After (fake timers, scripted CLI)', () => {
	afterEach(async () => {
		await h.cleanup();
	});

	test('q01 calls made during a cycle are queued and all complete after it, on the new server', async () => {
		const ctx = await h.boot({ env: { SYNC_INTERVAL: '3600' }, script: (name, n) => (name === 'sync' && n > 1 ? { kind: 'exit', code: 0, afterMs: 15_000, output: syncCompleted } : healthy(name)) });
		await ctx.untilState('serving', 30_000);
		await advance(40_000);
		const old = ctx.cli.currentServer();
		void ctx.sup.strategy.requestSync('manual');
		const results: { i: number; pid?: number }[] = [];
		const calls: Promise<unknown>[] = [];
		for (let i = 0; i < 10; i++) {
			await advance(1_000);
			calls.push(ctx.withApi(async () => {
				results.push({ i, pid: ctx.cli.currentServer()?.pid });
				return i;
			}));
		}
		await advance(10_000);
		const values = await Promise.all(calls);
		expect(values).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
		const pids = new Set(results.map(r => r.pid));
		expect([...pids]).toEqual([ctx.cli.currentServer()?.pid]);
		expect(pids.has(old?.pid)).toBe(false);
	});

	test('q02 by default a queued call waits up to 60 s: a 50 s outage completes it, a longer one refuses it with 503 at 60 s and its function never runs', async () => {
		const ctx = await h.boot({ env: { SYNC_INTERVAL: '3600' }, script: (name, n) => {
			if (name === 'sync' && n === 2) return { kind: 'exit', code: 0, afterMs: 50_000, output: syncCompleted };
			if (name === 'sync' && n === 3) return { kind: 'hang' };
			return healthy(name);
		} });
		await ctx.untilState('serving', 30_000);
		await advance(40_000);
		void ctx.sup.strategy.requestSync('manual');
		await advance(0);
		const waited = ctx.withApi(async () => 'served');
		await advance(55_000);
		await expect(waited).resolves.toBe('served');

		const r = await refusedCall(ctx, 0, 62_000);
		expect(r.ranFn).toBe(false);
		expect(r.rejection?.status).toBe(503);
		expect(r.settledAfterMs ?? Number.NaN).toBeGreaterThanOrEqual(60_000);
		expect(r.settledAfterMs ?? Number.NaN).toBeLessThanOrEqual(60_000 + 250);
	});

	test('q03 gate 1 (ADR-0006): CYCLE_QUEUE_TIMEOUT=91 → refuses to start (exit 64), naming the setting, no CLI command runs; NEG: 90 is accepted', async () => {
		const refused = await h.bootRefused({ CYCLE_QUEUE_TIMEOUT: '91' });
		expect({ exits: refused.exits, cliStarts: refused.cliStarts }).toEqual({ exits: [64], cliStarts: 0 });
		expect(refused.lines.join('\n')).toMatch(/CYCLE_QUEUE_TIMEOUT/);
		await h.cleanup();
		const accepted = await h.boot({ env: { CYCLE_QUEUE_TIMEOUT: '90' } });
		await accepted.untilState('serving', 30_000);
		expect(accepted.exits).toEqual([]);
	});

	test('r01 Retry-After before the first measured cycle: 20 s minus the elapsed outage (1.5 s → 19); the initial attempt is not a measured cycle', async () => {
		const ctx = await h.boot({ env: { SYNC_INTERVAL: '3600', CYCLE_QUEUE_TIMEOUT: '1' }, script: cyclesThenHang(0, 0) });
		await ctx.untilState('serving', 30_000);
		expectRetryAfter(await refusedCall(ctx, 500, 2_000), 19);
	});

	test('r02 Retry-After from the measured p50: three 40 s outages, refused at 10.5 s → ceil(29.5) = 30', async () => {
		const ctx = await h.boot({ env: { SYNC_INTERVAL: '3600', CYCLE_QUEUE_TIMEOUT: '10' }, script: cyclesThenHang(40_000, 3) });
		await ctx.untilState('serving', 30_000);
		await runCycles(ctx, 3, 40_000);
		expectRetryAfter(await refusedCall(ctx, 500, 11_000), 30);
	});

	test('r03 an overrunning cycle: p50 6 s, refused at 60.5 s → clamped to 5', async () => {
		const ctx = await h.boot({ env: { SYNC_INTERVAL: '3600' }, script: cyclesThenHang(6_000, 3) });
		await ctx.untilState('serving', 30_000);
		await runCycles(ctx, 3, 6_000);
		expectRetryAfter(await refusedCall(ctx, 500, 61_000), 5);
	});

	test('r04 a long p50: three 200 s outages, refused at 1.5 s → clamped to 60', async () => {
		const ctx = await h.boot({ env: { SYNC_INTERVAL: '3600', CYCLE_QUEUE_TIMEOUT: '1' }, script: cyclesThenHang(200_000, 3) });
		await ctx.untilState('serving', 30_000);
		await runCycles(ctx, 3, 200_000);
		expectRetryAfter(await refusedCall(ctx, 500, 2_000), 60);
	});
});
