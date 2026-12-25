// M4-S6, the strategy's `cycle` counter (docs/test-plans/M4-S6.md; ADR-0004 R-M4 §2: "the number of the last cycle started since the
// supervisor started, beginning at 0", an additive /status key). The real supervisor under fake timers with the scripted CLI (the M3-S2
// harness), /status read over real HTTP. QA's defaults until the architect rules (plan Q1, Q2): every attempt after the first success
// is a cycle and counts when it STARTS (a retry after a failed cycle included); the initial attempt and its retries are cycle 0;
// `/status.lastSync.cycle` is the number of the attempt it records, so "cycle N is done" reads `lastSync.cycle === N`.
//   cy01 the sequence: after the first success cycle 0 (lastSync.cycle 0); a requested cycle → 1; a later one → 2; a cycle whose target
//        check fails → 3 (lastSync failed, cycle 3); its retry → 4 (ok). /status.cycle and strategy.status().cycle agree throughout.
//   cy02 the initial attempt and its retries are cycle 0: after a failed initial attempt cycle 0 (lastSync failed, cycle 0), and after its
//        successful retry cycle 0 (lastSync ok, cycle 0). Presence before the first attempt ends: M3-S5 nl01 (alwaysKeys has `cycle`).
//   cy03 NEG joining is not starting: two requestSync calls at once, and one more while that cycle runs, make ONE cycle (+1, one sync).
//   cy04 while cycle N runs, /status.cycle is N and lastSync.cycle is still N-1; when it ends, lastSync.cycle is N (how a client tells
//        "running" from "done" with sync_status alone).
import { afterEach, describe, expect, jest, test } from '@jest/globals';
import { advance, healthy, makeHarness, syncCompleted } from '../m3-s2/support/harness.ts';
import type { Behaviour, Ctx } from '../m3-s2/support/harness.ts';

jest.setTimeout(60_000);

const h = makeHarness('m4s6-cycle');
const quiet = { SYNC_INTERVAL: '3600', WRITE_DEBOUNCE: '3600' };
const slow = (ms: number): Behaviour => ({ kind: 'exit', code: 0, afterMs: ms, output: syncCompleted });

interface Seen {
	cycle: unknown;
	strategyCycle: unknown;
	lastSync: { cycle?: unknown; result?: unknown } | null;
}

const look = async (ctx: Ctx): Promise<Seen> => {
	const body = (await ctx.status()).body;
	const last = body.lastSync as { cycle?: unknown; result?: unknown } | null | undefined;
	return { cycle: body.cycle, strategyCycle: (ctx.sup.strategy.status() as unknown as { cycle?: unknown }).cycle, lastSync: last ? { cycle: last.cycle, result: last.result } : null };
};

// Steps the fake clock until /status.lastSync records cycle `n`; fails naming the step.
const untilDone = async (ctx: Ctx, n: number, withinMs = 120_000): Promise<Seen> => {
	let last: Seen | undefined;
	for (let waited = 0; waited <= withinMs; waited += 100) {
		last = await look(ctx);
		if (last.lastSync?.cycle === n) return last;
		if (last.cycle === undefined) throw new Error(`Missing feature (docs/test-plans/M4-S6.md §Seams S2; ADR-0004 R-M4 §2): GET /status has no \`cycle\` (waiting for cycle ${n}); body lastSync ${JSON.stringify(last.lastSync)}`);
		await advance(100);
	}
	throw new Error(`step "cycle ${n} recorded in /status.lastSync": not within ${withinMs} ms (fake clock); last ${JSON.stringify(last)}; log tail:\n${ctx.lines.slice(-12).join('\n')}`);
};

describe('M4-S6 the cycle counter (unit, fake timers, scripted CLI)', () => {
	afterEach(async () => {
		await h.cleanup();
	});

	test('cy01 0 after the first success; +1 per cycle started, a failed cycle and its retry included; /status and the strategy agree', async () => {
		let targetUp = true;
		// While down, one refused check, then the target is back (the retry passes).
		const ctx = await h.boot({ env: quiet, target: phase => {
			if (phase !== 'before' || targetUp) return true;
			targetUp = true;
			return false;
		} });
		await ctx.untilState('serving', 30_000);
		const seen: Seen[] = [await look(ctx)];
		void ctx.sup.strategy.requestSync('manual');
		seen.push(await untilDone(ctx, 1));
		void ctx.sup.strategy.requestSync('manual');
		seen.push(await untilDone(ctx, 2));
		targetUp = false;
		void ctx.sup.strategy.requestSync('manual');
		seen.push(await untilDone(ctx, 3));
		seen.push(await untilDone(ctx, 4));
		expect(seen).toEqual([
			{ cycle: 0, strategyCycle: 0, lastSync: { cycle: 0, result: 'ok' } },
			{ cycle: 1, strategyCycle: 1, lastSync: { cycle: 1, result: 'ok' } },
			{ cycle: 2, strategyCycle: 2, lastSync: { cycle: 2, result: 'ok' } },
			{ cycle: 3, strategyCycle: 3, lastSync: { cycle: 3, result: 'failed' } },
			{ cycle: 4, strategyCycle: 4, lastSync: { cycle: 4, result: 'ok' } },
		]);
	});

	test('cy02 the initial attempt and its retries are cycle 0: a failed initial attempt, then its successful retry', async () => {
		let initialFails = true;
		const ctx = await h.boot({ env: quiet, script: (name, n) => (name === 'sync' && n === 1 ? slow(5_000) : healthy(name)), target: phase => {
			if (phase === 'before' && initialFails) {
				initialFails = false;
				return false;
			}
			return true;
		} });
		let failed: Seen | undefined;
		for (let waited = 0; waited <= 10_000 && !failed; waited += 50) {
			const seen = await look(ctx);
			if (seen.lastSync !== null) failed = seen;
			else await advance(50);
		}
		await ctx.untilState('serving', 60_000);
		const served = await look(ctx);
		// `cycle` is present before the first success too (M3-S5 nl01 checks it before the first attempt ends, via alwaysKeys).
		expect({ failed, served }).toEqual({
			failed: { cycle: 0, strategyCycle: 0, lastSync: { cycle: 0, result: 'failed' } },
			served: { cycle: 0, strategyCycle: 0, lastSync: { cycle: 0, result: 'ok' } },
		});
	});

	test('cy03 NEG two requestSync calls at once and one more while it runs make ONE cycle: the counter +1, one sync child', async () => {
		const ctx = await h.boot({ env: quiet, script: (name, n) => (name === 'sync' && n >= 2 ? slow(10_000) : healthy(name)) });
		await ctx.untilState('serving', 30_000);
		const mark = ctx.mark();
		void ctx.sup.strategy.requestSync('manual');
		void ctx.sup.strategy.requestSync('manual');
		await advance(2_000);
		void ctx.sup.strategy.requestSync('manual');
		const done = await untilDone(ctx, 1);
		await advance(5_000);
		const after = await look(ctx);
		expect({ done: done.cycle, after: after.cycle, syncs: ctx.startsSince(mark).filter(e => e.name === 'sync').length }).toEqual({ done: 1, after: 1, syncs: 1 });
	});

	test('cy04 while cycle N runs, cycle is N and lastSync.cycle N-1; when it ends, lastSync.cycle is N', async () => {
		const ctx = await h.boot({ env: quiet, script: (name, n) => (name === 'sync' && n >= 2 ? slow(20_000) : healthy(name)) });
		await ctx.untilState('serving', 30_000);
		void ctx.sup.strategy.requestSync('manual');
		await advance(5_000);
		const running = await look(ctx);
		const done = await untilDone(ctx, 1);
		expect({ running, done }).toEqual({
			running: { cycle: 1, strategyCycle: 1, lastSync: { cycle: 0, result: 'ok' } },
			done: { cycle: 1, strategyCycle: 1, lastSync: { cycle: 1, result: 'ok' } },
		});
	});
});
