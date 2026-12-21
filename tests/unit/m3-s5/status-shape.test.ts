// M3-AC9, unit part (docs/backlog/M3.md §M3-S5; docs/test-plans/M3-S5.md; ADR-0003 A6, A7 §2/§5, A8 §1/§3): the full /status
// shape, read over real HTTP from the real supervisor under fake timers with the scripted CLI.
//   st01 serving after the first success: the M3-AC9 keys (no `reason`, no `outageSince`); state "ready"; cliVersion = the
//        installed joplin package's version; syncVersion = the pin's (3); lastSuccessAt = /healthz lastSync; lastSync the last
//        attempt (ok, no error); nextSyncAt = when the timer was armed + SYNC_INTERVAL; queuedRequests 0.
//   st02 /status.state is the /healthz body's state at the same moment (I-S5-1): starting, ready, syncing, stalled, ready again.
//   st03 lastSuccessAt is the last SUCCESS, lastSync the last ATTEMPT: after a failed cycle (served back) lastSync.result is
//        "failed" with its label and lastSuccessAt is unchanged (= /healthz lastSync); after a good cycle both move.
//   st04 queuedRequests counts the calls waiting at the closed gate: 0 serving, 3 while three calls wait in a cycle, 0 once
//        they ran; with CYCLE_QUEUE_TIMEOUT=1 a refused call no longer counts.
//   st05 outageMsP50/P95 are the measured cycle outages (SIGTERM to /ping, A7 §2): one 10 s cycle → both 10 000 ms; cycles of
//        10, 20, 30 s → p50 20 000 ms, p95 30 000 ms (nearest-rank, ADR-0003 A13 §5), integers. The initial attempt is not a cycle.
//   st06 NEG (A8 §1): a failed cycle that is served back is not a measured cycle: p50/p95 are unchanged.
//   st07 nextSyncAt follows the scheduler (A8 §3): start-to-start after a triggered cycle (+ SYNC_INTERVAL), and a write's
//        debounce (+ WRITE_DEBOUNCE) when that is earlier.
import { afterEach, describe, expect, jest, test } from '@jest/globals';
import { alwaysKeys, installedCliVersion, isoUtc, readPin } from '../../support/statusContract.ts';
import { advance, healthy, makeHarness, slackMs, syncCompleted } from '../m3-s2/support/harness.ts';
import type { Behaviour, Ctx } from '../m3-s2/support/harness.ts';
import { both, iso, keysOf, lastSyncOf, quiet, until } from './support.ts';

// Long fake-time waits (a 400 s sync, 120 s windows) make many real HTTP reads.
jest.setTimeout(60_000);

const h = makeHarness('m3s5-shape');

const slowSync = (ms: number): Behaviour => ({ kind: 'exit', code: 0, afterMs: ms, output: syncCompleted });

// Requests a cycle now and steps until the server it stopped is replaced and /status.apiUp is true again; returns the SIGTERM time.
const cycle = async (ctx: Ctx, withinMs = 120_000): Promise<number> => {
	const server = ctx.cli.currentServer();
	void ctx.sup.strategy.requestSync('manual');
	await advance(0);
	const stoppedAt = server?.signals[0]?.t;
	if (stoppedAt === undefined) throw new Error(`the requested cycle did not stop the server; log tail:\n${ctx.lines.slice(-10).join('\n')}`);
	await until(ctx, 'the Data API back after the cycle', b => b.status.body.apiUp === true && ctx.cli.currentServer() !== server, withinMs);
	return stoppedAt;
};

describe('M3-AC9 the full /status (fake timers, scripted CLI)', () => {
	afterEach(async () => {
		await h.cleanup();
	});

	test('st01 serving after the first success: the M3-AC9 keys, state ready, cliVersion, syncVersion, lastSuccessAt = /healthz lastSync, lastSync ok, nextSyncAt, queuedRequests 0', async () => {
		const ctx = await h.boot({ env: quiet });
		await ctx.untilState('serving', 30_000);
		const now = Date.now();
		const b = await both(ctx);
		expect(keysOf(b.status.body)).toEqual([...alwaysKeys].sort());
		const last = lastSyncOf(b);
		expect({
			status: b.status.status,
			cacheControl: b.status.headers['cache-control'],
			state: b.status.body.state,
			apiUp: b.status.body.apiUp,
			cliVersion: b.status.body.cliVersion,
			syncVersion: b.status.body.syncVersion,
			searchReady: typeof b.status.body.searchReady,
			lastSuccessAt: b.status.body.lastSuccessAt,
			lastSync: { result: last?.result, hasError: last !== undefined && 'error' in last, startedAt: isoUtc.test(String(last?.startedAt)), finishedAt: isoUtc.test(String(last?.finishedAt)) },
			queuedRequests: b.status.body.queuedRequests,
		}).toEqual({
			status: 200,
			cacheControl: 'no-store',
			state: 'ready',
			apiUp: true,
			cliVersion: installedCliVersion(),
			syncVersion: readPin().syncVersion,
			searchReady: 'boolean',
			lastSuccessAt: b.healthz.body.lastSync,
			lastSync: { result: 'ok', hasError: false, startedAt: true, finishedAt: true },
			queuedRequests: 0,
		});
		expect(Date.parse(String(last?.startedAt))).toBeLessThanOrEqual(Date.parse(String(last?.finishedAt)));
		// The timer runs from the first success (M3-S2): due SYNC_INTERVAL after it was armed, between the sync's end and now.
		expect(String(b.status.body.nextSyncAt)).toMatch(isoUtc);
		const armedAt = Date.parse(String(b.status.body.nextSyncAt)) - 3_600_000;
		expect({ notBeforeSuccess: armedAt >= Date.parse(String(b.status.body.lastSuccessAt)), notAfterNow: armedAt <= now }).toEqual({ notBeforeSuccess: true, notAfterNow: true });
	});

	test('st02 /status.state is the /healthz body state at the same moment: starting, ready, syncing, stalled, ready', async () => {
		const ctx = await h.boot({
			env: { ...quiet, HEALTH_STALL_AFTER: '300' },
			script: (name, n) => (name === 'sync' && n === 1 ? slowSync(5_000) : name === 'sync' && n === 2 ? slowSync(10_000) : name === 'sync' && n === 3 ? slowSync(400_000) : healthy(name)),
		});
		const seen: { healthz: unknown; status: unknown }[] = [];
		const look = async (): Promise<void> => {
			const b = await both(ctx);
			seen.push({ healthz: b.healthz.body.state, status: b.status.body.state });
		};
		await advance(1_000);
		await look(); // starting (the initial sync runs)
		await ctx.untilState('serving', 30_000);
		await look(); // ready
		await advance(40_000);
		void ctx.sup.strategy.requestSync('manual');
		await advance(5_000);
		await look(); // syncing
		await ctx.untilState('serving', 30_000);
		await advance(40_000);
		void ctx.sup.strategy.requestSync('manual');
		await advance(301_000);
		await look(); // stalled
		await ctx.untilState('serving', 200_000);
		await look(); // ready
		expect(seen).toEqual(['starting', 'ready', 'syncing', 'stalled', 'ready'].map(state => ({ healthz: state, status: state })));
	});

	test('st03 lastSuccessAt is the last success, lastSync the last attempt: a failed cycle keeps lastSuccessAt (= /healthz lastSync); a good cycle moves both', async () => {
		const ctx = await h.boot({
			env: quiet,
			script: (name, n) => (name === 'sync' && n === 2 ? { kind: 'exit', code: 0, afterMs: 2_000, output: ['Starting synchronisation...'] } : healthy(name)),
		});
		await ctx.untilState('serving', 30_000);
		const first = await both(ctx);
		const firstSuccess = first.status.body.lastSuccessAt;
		expect(firstSuccess).toBe(first.healthz.body.lastSync);
		await advance(40_000);
		void ctx.sup.strategy.requestSync('manual');
		// Inside the backoff after the failed (served-back) cycle: the attempt is recorded, the success is not.
		const failed = await until(ctx, 'the failed cycle recorded', b => lastSyncOf(b)?.result === 'failed', 10_000);
		expect({ lastSync: { result: lastSyncOf(failed)?.result, error: lastSyncOf(failed)?.error }, lastSuccessAt: failed.status.body.lastSuccessAt, healthzLastSync: failed.healthz.body.lastSync })
			.toEqual({ lastSync: { result: 'failed', error: 'verdict:no-completed' }, lastSuccessAt: firstSuccess, healthzLastSync: firstSuccess });
		// The retry after the 1 s backoff succeeds.
		const good = await until(ctx, 'the retry recorded as ok', b => lastSyncOf(b)?.result === 'ok', 10_000);
		expect(good.status.body.lastSuccessAt).toBe(good.healthz.body.lastSync);
		expect(Date.parse(String(good.status.body.lastSuccessAt))).toBeGreaterThan(Date.parse(String(firstSuccess)));
		expect(Date.parse(String(lastSyncOf(good)?.finishedAt))).toBeGreaterThanOrEqual(Date.parse(String(good.status.body.lastSuccessAt)));
	});

	test('st04 queuedRequests: 0 serving, 3 while three calls wait in a cycle, 0 once they ran; a call refused at CYCLE_QUEUE_TIMEOUT no longer counts', async () => {
		const ctx = await h.boot({ env: quiet, script: (name, n) => (name === 'sync' && n === 2 ? slowSync(10_000) : healthy(name)) });
		await ctx.untilState('serving', 30_000);
		expect((await ctx.status()).body.queuedRequests).toBe(0);
		await advance(40_000);
		void ctx.sup.strategy.requestSync('manual');
		await advance(100);
		const calls = [1, 2, 3].map(n => ctx.withApi(async () => n));
		await advance(1_000);
		expect((await ctx.status()).body.queuedRequests).toBe(3);
		await advance(10_000);
		expect(await Promise.all(calls)).toEqual([1, 2, 3]);
		expect((await ctx.status()).body.queuedRequests).toBe(0);
		await h.cleanup();

		const short = await h.boot({ env: { ...quiet, CYCLE_QUEUE_TIMEOUT: '1' }, script: (name, n) => (name === 'sync' && n === 2 ? slowSync(10_000) : healthy(name)) });
		await short.untilState('serving', 30_000);
		await advance(40_000);
		void short.sup.strategy.requestSync('manual');
		await advance(100);
		const refused = short.withApi(async () => 'ran').then(() => 'ran', (e: { status?: number }) => e.status);
		await advance(500);
		expect((await short.status()).body.queuedRequests).toBe(1);
		await advance(1_000);
		expect(await refused).toBe(503);
		expect({ apiUp: (await short.status()).body.apiUp, queuedRequests: (await short.status()).body.queuedRequests }).toEqual({ apiUp: false, queuedRequests: 0 });
	});

	test('st05 outageMsP50/P95 are the measured cycle outages: one 10 s cycle → both 10 000; cycles of 10, 20, 30 s → p50 20 000, p95 30 000', async () => {
		const outages = [10_000, 20_000, 30_000];
		const ctx = await h.boot({ env: quiet, script: (name, n) => (name === 'sync' && n >= 2 && n <= 4 ? slowSync(outages[n - 2]) : healthy(name)) });
		await ctx.untilState('serving', 30_000);
		await advance(40_000);
		await cycle(ctx);
		const one = (await ctx.status()).body;
		expect({ p50: typeof one.outageMsP50, p95: typeof one.outageMsP95 }).toEqual({ p50: 'number', p95: 'number' });
		expect(Math.abs(Number(one.outageMsP50) - 10_000)).toBeLessThanOrEqual(slackMs);
		expect(Math.abs(Number(one.outageMsP95) - 10_000)).toBeLessThanOrEqual(slackMs);
		await advance(40_000);
		await cycle(ctx);
		await advance(40_000);
		await cycle(ctx);
		const three = (await ctx.status()).body;
		const p50 = Number(three.outageMsP50);
		const p95 = Number(three.outageMsP95);
		// ADR-0003 A13 §5: p95 is nearest-rank, sorted[ceil(0.95 × 3) − 1] = the maximum, 30 000.
		expect({ integers: Number.isInteger(three.outageMsP50) && Number.isInteger(three.outageMsP95), p50: Math.abs(p50 - 20_000) <= slackMs, p95: Math.abs(p95 - 30_000) <= slackMs })
			.toEqual({ integers: true, p50: true, p95: true });
	});

	test('st06 NEG: a failed cycle that is served back is not a measured cycle (A8 §1): outageMsP50/P95 unchanged', async () => {
		const ctx = await h.boot({
			env: quiet,
			script: (name, n) => (name === 'sync' && n === 2 ? slowSync(10_000) : name === 'sync' && n === 3 ? { kind: 'exit', code: 0, afterMs: 50_000, output: ['Starting synchronisation...'] } : healthy(name)),
		});
		await ctx.untilState('serving', 30_000);
		await advance(40_000);
		await cycle(ctx);
		const before = (await ctx.status()).body;
		expect({ p50: typeof before.outageMsP50, p95: typeof before.outageMsP95 }).toEqual({ p50: 'number', p95: 'number' });
		await advance(40_000);
		void ctx.sup.strategy.requestSync('manual');
		// Inside the 1 s backoff after the served-back failure (200 ms steps; the sync alone takes 50 s).
		const failed = await until(ctx, 'the failed cycle served back', b => lastSyncOf(b)?.result === 'failed' && b.status.body.apiUp === true, 120_000, 200);
		expect({ p50: failed.status.body.outageMsP50, p95: failed.status.body.outageMsP95 }).toEqual({ p50: before.outageMsP50, p95: before.outageMsP95 });
	});

	test('st07 nextSyncAt follows the scheduler: a triggered cycle → its start + SYNC_INTERVAL; a write → its end + WRITE_DEBOUNCE when that is earlier', async () => {
		const ctx = await h.boot({ env: { SYNC_INTERVAL: '3600', WRITE_DEBOUNCE: '60' } });
		await ctx.untilState('serving', 30_000);
		await advance(40_000);
		const triggeredAt = Date.now();
		const done = ctx.trigger('manual');
		await advance(0);
		await done;
		const next = Date.parse(String((await ctx.status()).body.nextSyncAt));
		expect(next - 3_600_000 - triggeredAt).toBeGreaterThanOrEqual(0);
		expect(next - 3_600_000 - triggeredAt).toBeLessThanOrEqual(slackMs);
		// A write 40 s later (past the 30 s spacing): the debounce is due first.
		await advance(40_000);
		await ctx.withApi(async () => 'written', { write: true });
		const wroteAt = Date.now();
		expect((await ctx.status()).body.nextSyncAt).toBe(iso(wroteAt + 60_000));
	});
});
