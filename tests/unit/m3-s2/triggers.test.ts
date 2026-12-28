// M3-AC3 triggers (docs/backlog/M3.md §M3-S2; docs/test-plans/M3-S2.md; ADR-0003 Decision 2 and A2): cycles are
// triggered by a timer (SYNC_INTERVAL, default 300 s), by a debounce after writes (WRITE_DEBOUNCE, default 30 s) and by
// sync_now ('manual'); concurrent triggers coalesce into one cycle; cycles started by triggers start at least 30 s
// apart (a trigger inside that window is deferred and coalesced), which keeps the session logins at ≤ 4 per minute;
// strategy.requestSync itself doesn't throttle.
// A cycle's start is its target check (the injected pingTarget, phase 'before'): one session login per attempt (A2).
// Healthy CLI with instant commands, so a cycle takes 0 ms of fake time and start = end.
//   t01 timer default 300 s · t02 SYNC_INTERVAL=60 · t03 SYNC_INTERVAL=30 (the minimum spacing) is accepted
//   t04 write debounce (default 30 s, from the last write); NEG: reads trigger nothing · t05 WRITE_DEBOUNCE=10
//   t06 coalescing: timer + write + manual at once → one cycle · t07 spacing: triggers within 30 s of a cycle's start
//   are deferred to start + 30 s and coalesced · t08 a trigger storm for 10 min: ≤ 2 cycles in any 60 s, ≥ 30 s apart,
//   and cycles keep coming (liveness) · t09 control: requestSync itself is not throttled (A2).
import { afterEach, describe, expect, test } from '@jest/globals';
import { advance, beforeChecks, expectSpacedAtLeast, healthy, makeHarness, slackMs, syncCompleted } from './support/harness.ts';
import type { Ctx } from './support/harness.ts';

const h = makeHarness('m3s2-triggers');

// The check times of phase 'before' after `since`, relative to `since`.
const checkOffsets = (ctx: Ctx, since: number): number[] => beforeChecks(ctx, since + 1).map(c => c.t - since);
const near = (actual: number[], expected: number[]): string[] => expected.map((e, i) => (actual[i] !== undefined && actual[i] >= e && actual[i] <= e + slackMs ? 'ok' : `cycle ${i + 1} at ${actual[i]} ms, expected ${e} ms (+${slackMs})`));

describe('M3-AC3 triggers, coalescing and the 30 s spacing (fake timers, scripted CLI)', () => {
	afterEach(async () => {
		await h.cleanup();
	});

	test('t01 the timer: with the default SYNC_INTERVAL a cycle starts every 300 s after serving, not before', async () => {
		const ctx = await h.boot();
		const served = await ctx.untilState('serving', 30_000);
		await advance(300_000 - (Date.now() - served) - 1);
		expect(checkOffsets(ctx, served)).toEqual([]);
		await advance(600_000 + 2 * slackMs);
		expect(near(checkOffsets(ctx, served), [300_000, 600_000, 900_000])).toEqual(['ok', 'ok', 'ok']);
		expect(ctx.cli.starts('sync')).toHaveLength(4);
	});

	test('t02 SYNC_INTERVAL=60 → a cycle every 60 s', async () => {
		const ctx = await h.boot({ env: { SYNC_INTERVAL: '60' } });
		const served = await ctx.untilState('serving', 30_000);
		await advance(180_000 + 2 * slackMs);
		expect(near(checkOffsets(ctx, served), [60_000, 120_000, 180_000])).toEqual(['ok', 'ok', 'ok']);
	});

	test('t03 SYNC_INTERVAL=30 (the minimum spacing) is accepted → a cycle every 30 s', async () => {
		const ctx = await h.boot({ env: { SYNC_INTERVAL: '30' } });
		const served = await ctx.untilState('serving', 30_000);
		await advance(90_000 + 2 * slackMs);
		expect(near(checkOffsets(ctx, served), [30_000, 60_000, 90_000])).toEqual(['ok', 'ok', 'ok']);
	});

	test('t04 a write starts a cycle WRITE_DEBOUNCE (default 30 s) after the last write; NEG: reads start none', async () => {
		const ctx = await h.boot({ env: { SYNC_INTERVAL: '3600' } });
		await ctx.untilState('serving', 30_000);
		await advance(100_000);
		// NEG: reads only, for two minutes.
		const readsFrom = Date.now();
		for (let i = 0; i < 12; i++) {
			await ctx.withApi(async () => 'read');
			await advance(10_000);
		}
		expect(checkOffsets(ctx, readsFrom)).toEqual([]);
		// Writes at 0, 10 and 20 s: one cycle, 30 s after the last one.
		const writesFrom = Date.now();
		for (let i = 0; i < 3; i++) {
			await ctx.withApi(async () => 'write', { write: true });
			if (i < 2) await advance(10_000);
		}
		await advance(30_000 - 1);
		expect(checkOffsets(ctx, writesFrom)).toEqual([]);
		await advance(slackMs + 1);
		expect(near(checkOffsets(ctx, writesFrom), [50_000])).toEqual(['ok']);
		await advance(120_000);
		expect(checkOffsets(ctx, writesFrom)).toHaveLength(1);
	});

	test('t05 WRITE_DEBOUNCE=10 → the cycle starts 10 s after the write', async () => {
		const ctx = await h.boot({ env: { SYNC_INTERVAL: '3600', WRITE_DEBOUNCE: '10' } });
		await ctx.untilState('serving', 30_000);
		await advance(100_000);
		const wrote = Date.now();
		await ctx.withApi(async () => 'write', { write: true });
		await advance(30_000);
		expect(near(checkOffsets(ctx, wrote), [10_000])).toEqual(['ok']);
	});

	test('t06 concurrent triggers coalesce: the timer and a write\'s debounce due at the same moment → one cycle; sync_now during it joins it (ADR-0004) and resolves at its end', async () => {
		const ctx = await h.boot({ env: { SYNC_INTERVAL: '120', WRITE_DEBOUNCE: '30' }, script: (name, n) => (name === 'sync' && n > 1 ? { kind: 'exit', code: 0, afterMs: 5_000, output: syncCompleted } : healthy(name)) });
		const served = await ctx.untilState('serving', 30_000);
		// The write 30 s before the timer: its debounce ends exactly when the timer fires.
		await advance(90_000 - (Date.now() - served));
		await ctx.withApi(async () => 'write', { write: true });
		await advance(32_000);
		expect(ctx.state()).toBe('cycling');
		const settled: number[] = [];
		const requests = [ctx.trigger('manual'), ctx.trigger('manual')].map(p => p.then(() => settled.push(Date.now())));
		await advance(10_000);
		await Promise.all(requests);
		const cycleEnd = ctx.cli.events.filter(e => e.kind === 'start' && e.name === 'server start').pop()?.t ?? Number.NaN;
		expect(near(checkOffsets(ctx, served), [120_000])).toEqual(['ok']);
		expect(ctx.cli.starts('sync')).toHaveLength(2);
		expect(settled.map(t => t >= cycleEnd && t <= cycleEnd + slackMs)).toEqual([true, true]);
		// Nothing else before the next timer cycle.
		await advance(240_000 - (Date.now() - served) - 1);
		expect(checkOffsets(ctx, served)).toHaveLength(1);
	});

	test('t07 the A2 spacing: triggers within 30 s of a cycle\'s start are deferred to start + 30 s and coalesced into one cycle', async () => {
		const ctx = await h.boot({ env: { SYNC_INTERVAL: '3600' } });
		await ctx.untilState('serving', 30_000);
		await advance(100_000);
		const c1 = Date.now();
		await Promise.all([ctx.trigger('manual'), advance(1_000)]);
		expect(checkOffsets(ctx, c1 - 1)).toHaveLength(1);
		const settled: number[] = [];
		const later: Promise<unknown>[] = [];
		for (const offset of [5_000, 12_000, 20_000]) {
			await advance(offset - (Date.now() - c1));
			later.push(ctx.trigger(offset === 12_000 ? 'write' : 'manual').then(() => settled.push(Date.now())));
		}
		await ctx.withApi(async () => 'write', { write: true });
		await advance(30_000 - (Date.now() - c1) - 1);
		expect(checkOffsets(ctx, c1 - 1)).toHaveLength(1);
		expect(settled).toEqual([]);
		await advance(slackMs + 1);
		await Promise.all(later);
		const offsets = checkOffsets(ctx, c1 - 1).map(o => o - 1);
		expect(near(offsets, [0, 30_000])).toEqual(['ok', 'ok']);
		expect(settled.every(t => t >= c1 + 30_000)).toBe(true);
		// The write's debounce (30 s from 20 s) is covered by the deferred cycle: nothing more for two minutes.
		await advance(120_000);
		expect(checkOffsets(ctx, c1 - 1)).toHaveLength(2);
	});

	test('t08 a 10 min trigger storm (sync_now every 1 s, a write every 7 s, SYNC_INTERVAL=30): ≤ 2 cycles in any 60 s, ≥ 30 s apart, and still a cycle every ≤ 30 s + slack', async () => {
		const ctx = await h.boot({ env: { SYNC_INTERVAL: '30' } });
		await ctx.untilState('serving', 30_000);
		await advance(60_000);
		const from = Date.now();
		for (let s = 0; s < 600; s++) {
			void ctx.trigger('manual');
			if (s % 7 === 0) await ctx.withApi(async () => 'write', { write: true });
			await advance(1_000);
		}
		const times = beforeChecks(ctx, from).map(c => c.t);
		expectSpacedAtLeast(times, 30_000);
		const crowded = times.filter(t => times.filter(u => u >= t && u < t + 60_000).length > 2);
		expect(crowded).toEqual([]);
		expect(times.length).toBeGreaterThanOrEqual(19);
		// 600 fake seconds of triggers over real HTTP: 1.9 s alone on the Pi, past Jest's default 5 s with four workers (M5-S3 round 2,
		// spikes/M5-S3/r2-unit-layer.log). A timed-out body keeps advancing the shared fake clock and shifted t09, so the budget is
		// explicit, as in rate-limited.test.ts. The assertions are unchanged.
	}, 60_000);

	test('t09 control (A2): strategy.requestSync itself is not throttled; two calls 1 s apart give two cycles 1 s apart', async () => {
		const ctx = await h.boot({ env: { SYNC_INTERVAL: '3600' } });
		await ctx.untilState('serving', 30_000);
		await advance(100_000);
		const from = Date.now();
		const first = ctx.sup.strategy.requestSync('manual');
		await advance(1_000);
		await first;
		const second = ctx.sup.strategy.requestSync('manual');
		await advance(1_000);
		await second;
		expect(checkOffsets(ctx, from - 1).map(o => o - 1)).toEqual([0, 1_000]);
	});

	test('t10 (A8 §3) the timer counts from the last scheduler cycle start: SYNC_INTERVAL=60 with a 70 s sync → timer cycles at 60 s and 180 s (not ~131 s, not 191 s); a write cycle at t moves the next timer to t + 60', async () => {
		// A 70 s sync in the scheduler's cycles (the initial attempt is the 1st sync).
		const ctx = await h.boot({
			env: { SYNC_INTERVAL: '60' },
			script: (name, n) => (name === 'sync' && n >= 2 ? { kind: 'exit', code: 0, afterMs: 70_000, output: syncCompleted } : healthy(name)),
		});
		const served = await ctx.untilState('serving', 30_000);
		await advance(200_000);
		const offsets = checkOffsets(ctx, served);
		expect({ offsets: offsets.length, near: near(offsets, [60_000, 180_000]) }).toEqual({ offsets: 2, near: ['ok', 'ok'] });
		await h.cleanup();
		// A write cycle at t (WRITE_DEBOUNCE=10, write at 20 s → cycle at 30 s) moves the timer to 90 s, then 150 s.
		const ctx2 = await h.boot({ env: { SYNC_INTERVAL: '60', WRITE_DEBOUNCE: '10' } });
		const served2 = await ctx2.untilState('serving', 30_000);
		await advance(20_000);
		await ctx2.withApi(async () => 'write', { write: true });
		await advance(140_000 + slackMs);
		expect(near(checkOffsets(ctx2, served2), [30_000, 90_000, 150_000])).toEqual(['ok', 'ok', 'ok']);
		expect(checkOffsets(ctx2, served2)).toHaveLength(3);
	});
});
