// M3-AC9 `outageMsP50` / `outageMsP95` (docs/backlog/M3.md §M3-S5; docs/test-plans/M3-S5.md; ADR-0003 A13 §2 and §5, the rulings on
// Q-S5-2 and Q-S5-5): the gate's ring of the last 25 measured outages (successful cycles only, the initial attempt never), in
// integer milliseconds. p50 is the gate's median (the mean of the two middle values for an even count), rounded with Math.round;
// p95 is nearest-rank, sorted[ceil(0.95 n) − 1] (the maximum below 20 samples, the 24th of 25).
// A measured outage is the cycle's sync time plus a constant overhead `c` (the same steps at the same fake times every cycle). `c`
// is read from the first measured cycle (p50 = its sync time + c), and every later expectation is exact up to 50 ms.
//   pc01 26 cycles: the first (100 s) and then 2 s, 3 s … 26 s. The window drops the first: p50 = 14 000 + c and p95 = 25 000 + c.
//        Without the drop they would read 14 500 / 26 000; a max-based p95 26 000; an interpolated p95 ≈ 25 600.
//   pc02 two cycles of 10 000 and 20 001 ms: p50 = Math.round(15 000.5) + c = 15 001 + c (an integer), p95 = 20 001 + c (the max).
import { afterEach, describe, expect, jest, test } from '@jest/globals';
import { advance, healthy, makeHarness, syncCompleted } from '../m3-s2/support/harness.ts';
import type { Ctx } from '../m3-s2/support/harness.ts';
import { quiet } from './support.ts';

jest.setTimeout(120_000);

const h = makeHarness('m3s5-pct');
const exactMs = 50;

interface Pct {
	p50: unknown;
	p95: unknown;
}

const pct = async (ctx: Ctx): Promise<Pct> => {
	const body = (await ctx.status()).body;
	return { p50: body.outageMsP50, p95: body.outageMsP95 };
};

// One requested cycle, stepped 500 ms at a time until it has settled (requestSync resolves when the cycle has ended).
const cycle = async (ctx: Ctx): Promise<void> => {
	let settled = false;
	void ctx.sup.strategy.requestSync('manual').then(() => {
		settled = true;
	});
	for (let waited = 0; !settled; waited += 500) {
		if (waited > 200_000) throw new Error(`a requested cycle did not end within 200 s (fake clock); log tail:\n${ctx.lines.slice(-10).join('\n')}`);
		await advance(500);
	}
	if (ctx.state() !== 'serving') throw new Error(`the cycle did not end serving (${ctx.state()}); log tail:\n${ctx.lines.slice(-10).join('\n')}`);
};

const bootWithSyncs = async (syncMs: number[]): Promise<Ctx> => {
	const ctx = await h.boot({ env: quiet, script: (name, n) => (name === 'sync' && n >= 2 && n - 2 < syncMs.length ? { kind: 'exit', code: 0, afterMs: syncMs[n - 2], output: syncCompleted } : healthy(name)) });
	await ctx.untilState('serving', 30_000);
	return ctx;
};

const integers = (p: Pct): boolean => Number.isInteger(p.p50) && Number.isInteger(p.p95);

describe('M3-AC9 the outage percentiles: last 25, integer ms, median and nearest-rank (ADR-0003 A13 §5; fake timers)', () => {
	afterEach(async () => {
		await h.cleanup();
	});

	test('pc01 26 measured cycles: the first is dropped; p50 = the median of the 25, p95 = the 24th sorted value', async () => {
		const syncs = [100_000, ...Array.from({ length: 25 }, (_, i) => (i + 2) * 1_000)];
		const ctx = await bootWithSyncs(syncs);
		await cycle(ctx);
		const one = await pct(ctx);
		expect({ integers: integers(one), equal: one.p50 === one.p95 }).toEqual({ integers: true, equal: true });
		const c = Number(one.p50) - 100_000;
		expect({ overheadNonNegative: c >= 0, overheadSmall: c < 5_000 }).toEqual({ overheadNonNegative: true, overheadSmall: true });
		for (let i = 1; i < syncs.length; i++) await cycle(ctx);
		const all = await pct(ctx);
		expect({ integers: integers(all), p50: Math.abs(Number(all.p50) - (14_000 + c)) <= exactMs ? 14_000 : Number(all.p50) - c, p95: Math.abs(Number(all.p95) - (25_000 + c)) <= exactMs ? 25_000 : Number(all.p95) - c })
			.toEqual({ integers: true, p50: 14_000, p95: 25_000 });
	});

	test('pc02 two cycles of 10 000 and 20 001 ms: p50 = 15 001 + c (Math.round of the mean), p95 = 20 001 + c', async () => {
		const ctx = await bootWithSyncs([10_000, 20_001]);
		await cycle(ctx);
		const one = await pct(ctx);
		const c = Number(one.p50) - 10_000;
		await cycle(ctx);
		const two = await pct(ctx);
		expect({ integers: integers(two), p50: Number(two.p50) - c, p95: Number(two.p95) - c }).toEqual({ integers: true, p50: 15_001, p95: 20_001 });
	});
});
