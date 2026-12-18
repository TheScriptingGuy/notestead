// M3-S3 M3-AC6 unit cases for ADR-0003 A9 §2-§3 (docs/test-plans/M3-S3.md): how `/status.searchReady` is decided, with the
// injected `probeSearchIndex` seam (support.ts) under fake timers and the scripted CLI.
//   sr04 never true before /ping + 11 s, even with a probe that is ready at once; the probe gets the /ping time and the current
//        server's token.
//   sr05 a probe that never passes: true at /ping + 120 s (not at 119 s), with exactly one log line about it, carrying no note id.
//   sr06 a probe that is ready at its first call (no candidate: the floor alone decides): true at the floor, for the initial
//        start and for a cycle.
//   sr07 the window advances only on a confirmed start: a start stopped before readiness keeps the previous indexedCursor.
//   sr08 (A9 §3) a withApi(fn, { search: true }) call made at /ping with the flag stuck false is refused at CYCLE_QUEUE_TIMEOUT
//        from its arrival: 503, Retry-After 5 (clamp(ceil((pingAt + 15 s − now) / 1000), 5, 60)), fn never ran.
//        Control (sr08-control): the flag turning true at CYCLE_QUEUE_TIMEOUT − 1 s runs fn, no refusal.
import { afterEach, describe, expect, test } from '@jest/globals';
import { advance, makeHarness } from '../m3-s2/support/harness.ts';
import type { Ctx } from '../m3-s2/support/harness.ts';
import { advanceTo, cycleUntilBack, holdWithApi, ms, quiet, searchReady, untilApiUp } from './support.ts';
import type { SearchProbe, SearchProbeCtx } from './support.ts';

const h = makeHarness('m3s3-search-probe');

interface Call extends SearchProbeCtx {
	t: number;
	token: string;
}

const recorded = (answer: (call: Call) => { ready: boolean; cursorAtPing?: number }): { probe: SearchProbe; calls: Call[] } => {
	const calls: Call[] = [];
	return {
		calls,
		probe: async (api, ctx) => {
			const call = { t: Date.now(), pingAt: ctx.pingAt, indexedCursor: ctx.indexedCursor, token: api.token };
			calls.push(call);
			return answer(call);
		},
	};
};

const bootWith = async (probe: SearchProbe, env: Record<string, string> = {}): Promise<Ctx> => {
	const ctx = await h.boot({ env: { ...quiet, ...env }, options: { probeSearchIndex: probe } });
	await ctx.untilState('serving', 30_000);
	return ctx;
};

describe('M3-AC6 searchReady: floor, probe, fallback, window, bound (ADR-0003 A9 §2-§3; fake timers)', () => {
	afterEach(async () => {
		await h.cleanup();
	});

	test('sr04 never true before /ping + 11 s, even when the probe is ready at once; the probe gets the /ping time and the current token', async () => {
		const { probe, calls } = recorded(() => ({ ready: true, cursorAtPing: 7 }));
		const ctx = await bootWith(probe);
		await advance(40_000);
		const back = await cycleUntilBack(ctx);
		await advanceTo(back + 10_900);
		const before = await searchReady(ctx);
		await advanceTo(back + 11_600);
		const after = await searchReady(ctx);
		const cycleCalls = calls.filter(c => ms(c.pingAt) >= back - 100);
		expect({ before, after, probed: cycleCalls.length > 0 }).toEqual({ before: false, after: true, probed: true });
		expect(ms(cycleCalls[0].pingAt)).toBeGreaterThanOrEqual(back - 100);
		expect(ms(cycleCalls[0].pingAt)).toBeLessThanOrEqual(back);
		expect(cycleCalls[0].token).toBe(ctx.serverTokens().slice(-1)[0]);
	});

	test('sr05 a probe that never passes: true at /ping + 120 s, not at 119 s, with one log line about it and no note id in it', async () => {
		const { probe } = recorded(() => ({ ready: false, cursorAtPing: 3 }));
		const ctx = await h.boot({ env: quiet, options: { probeSearchIndex: probe } });
		const up = await untilApiUp(ctx);
		const mark = ctx.lines.length;
		await advanceTo(up + 119_000);
		const at119 = await searchReady(ctx);
		await advanceTo(up + 120_600);
		const at120 = await searchReady(ctx);
		await advanceTo(up + 125_000);
		const said = ctx.lines.slice(mark).filter(l => /search/i.test(l));
		expect({ at119, at120, lines: said.length }).toEqual({ at119: false, at120: true, lines: 1 });
		expect(said[0]).not.toMatch(/[0-9a-f]{32}/);
	});

	test('sr06 a probe ready at its first call (no candidate): true at the floor, for the initial start and for a cycle', async () => {
		const { probe } = recorded(() => ({ ready: true, cursorAtPing: 20 }));
		const ctx = await h.boot({ env: quiet, options: { probeSearchIndex: probe } });
		const up = await untilApiUp(ctx);
		await advanceTo(up + 10_900);
		const initialBefore = await searchReady(ctx);
		await advanceTo(up + 11_600);
		const initialAt = await searchReady(ctx);
		await advance(30_000);
		const back = await cycleUntilBack(ctx);
		await advanceTo(back + 10_900);
		const cycleBefore = await searchReady(ctx);
		await advanceTo(back + 11_600);
		const cycleAt = await searchReady(ctx);
		expect({ initialBefore, initialAt, cycleBefore, cycleAt }).toEqual({ initialBefore: false, initialAt: true, cycleBefore: false, cycleAt: true });
	});

	test('sr07 indexedCursor advances only on a confirmed start: a start stopped before readiness keeps the previous window', async () => {
		// Start k (by its pingAt): 0 initial → confirmed at cursor 10; 1 never ready (cursor 20), stopped by the next cycle;
		// 2 confirmed at cursor 30; 3 observes 30.
		const starts: number[] = [];
		const { probe, calls } = recorded(call => {
			const p = ms(call.pingAt);
			if (!starts.includes(p)) starts.push(p);
			const k = starts.indexOf(p);
			return k === 1 ? { ready: false, cursorAtPing: 20 } : { ready: true, cursorAtPing: [10, 20, 30, 40][k] };
		});
		const ctx = await h.boot({ env: quiet, options: { probeSearchIndex: probe } });
		const up = await untilApiUp(ctx);
		await advanceTo(up + 12_000);
		expect(await searchReady(ctx)).toBe(true);
		await advance(30_000);
		const back1 = await cycleUntilBack(ctx);
		await advanceTo(back1 + 13_000);
		expect(await searchReady(ctx)).toBe(false);
		const back2 = await cycleUntilBack(ctx);
		await advanceTo(back2 + 12_000);
		expect(await searchReady(ctx)).toBe(true);
		await advance(30_000);
		const back3 = await cycleUntilBack(ctx);
		await advanceTo(back3 + 12_000);
		const windowOf = (k: number): number[] => [...new Set(calls.filter(c => ms(c.pingAt) === starts[k]).map(c => c.indexedCursor))];
		expect({ s0: windowOf(0), s1: windowOf(1), s2: windowOf(2), s3: windowOf(3) }).toEqual({ s0: [0], s1: [10], s2: [10], s3: [30] });
	});

	test('sr08 a held search call with the flag stuck false is refused at CYCLE_QUEUE_TIMEOUT from its arrival: 503, Retry-After 5, fn never ran', async () => {
		const { probe } = recorded(() => ({ ready: false, cursorAtPing: 1 }));
		const ctx = await bootWith(probe);
		await advance(40_000);
		const back = await cycleUntilBack(ctx);
		let ran = false;
		let rejection: { status?: number; retryAfter?: number; body?: { error?: string } } | undefined;
		const call = holdWithApi(ctx)(async () => {
			ran = true;
		}, { search: true }).catch((error: unknown) => {
			rejection = error as typeof rejection;
		});
		await advanceTo(back + 59_500);
		const early = { ran, rejected: rejection !== undefined };
		await advanceTo(back + 60_600);
		await call;
		expect(early).toEqual({ ran: false, rejected: false });
		expect({ ran, status: rejection?.status, retryAfter: rejection?.retryAfter }).toEqual({ ran: false, status: 503, retryAfter: 5 });
		expect(rejection?.body?.error).toContain('retry in 5 s');
	});

	test('sr08-control the flag turning true at CYCLE_QUEUE_TIMEOUT − 1 s runs the held call, no refusal', async () => {
		let readyFrom = Number.POSITIVE_INFINITY;
		const { probe } = recorded(call => ({ ready: call.t >= readyFrom, cursorAtPing: 1 }));
		const ctx = await bootWith(probe);
		await advance(40_000);
		const back = await cycleUntilBack(ctx);
		readyFrom = back + 59_000;
		let ranAt: number | undefined;
		let rejected = false;
		const call = holdWithApi(ctx)(async () => {
			ranAt = Date.now();
		}, { search: true }).catch(() => {
			rejected = true;
		});
		await advanceTo(back + 60_600);
		await call;
		expect({ ran: ranAt !== undefined, rejected }).toEqual({ ran: true, rejected: false });
		expect(ranAt ?? 0).toBeGreaterThanOrEqual(back + 59_000);
	});
});
