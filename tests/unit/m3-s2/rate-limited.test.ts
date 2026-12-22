// ADR-0003 A2, "a 429 from the probe is a failure, not a crash; the next attempt waits max(backoff, Retry-After)"
// (docs/test-plans/M3-S2.md §Lead minors 1, review M3-S1-r1 minor 1). The classification `rate-limited:<s>` exists
// since M3-S1 (probes.ts); M3-S2 owns the retry timing, so the wait is tested here. Unit layer: the target check is the
// injected pingTarget, which returns the probe's classification as the default check would.
//   ra01 a cycle's check is rate-limited with Retry-After 45 → the next check comes 45 s later, not after the 1 s backoff
//   ra02 Retry-After below the backoff step → the backoff wins (max) · ra03 the same in the initial attempt
//   ra04 NEG: a 429 never counts toward degraded (it is a failure): seven in a row, still not degraded
import { afterEach, describe, expect, test } from '@jest/globals';
import { advance, beforeChecks, makeHarness, slackMs } from './support/harness.ts';
import type { Probe } from './support/harness.ts';

const h = makeHarness('m3s2-429');
const quiet = { SYNC_INTERVAL: '3600' };

// The 'before' checks answer from this list in turn (then pass).
const scripted = (answers: Probe[]): ((phase: string) => Probe | boolean) => {
	let i = 0;
	return phase => (phase === 'before' && i < answers.length ? answers[i++] : true);
};
const limited = (s: number): Probe => ({ ok: false, detail: `rate-limited:${s}` });

describe('A2: the next attempt after a 429 waits max(backoff, Retry-After) (fake timers, scripted CLI)', () => {
	afterEach(async () => {
		await h.cleanup();
	});

	test('ra01 a cycle\'s session probe answers 429 with Retry-After 45 → the next check is 45 s later (not 1 s), then the cycle runs', async () => {
		let answers: (phase: string) => Probe | boolean = () => true;
		const ctx = await h.boot({ env: quiet, target: phase => answers(phase) });
		await ctx.untilState('serving', 30_000);
		await advance(40_000);
		answers = scripted([limited(45)]);
		const from = Date.now();
		void ctx.sup.strategy.requestSync('manual');
		await advance(46_000);
		const checks = beforeChecks(ctx, from).map(c => c.t - from);
		expect(checks.length).toBe(2);
		expect(checks[1] - checks[0]).toBeGreaterThanOrEqual(45_000);
		expect(checks[1] - checks[0]).toBeLessThanOrEqual(45_000 + slackMs);
		expect(ctx.cli.starts('sync')).toHaveLength(2);
	});

	test('ra02 Retry-After below the backoff step: the backoff wins (2nd failure waits 2 s although Retry-After is 0)', async () => {
		let answers: (phase: string) => Probe | boolean = () => true;
		const ctx = await h.boot({ env: quiet, target: phase => answers(phase) });
		await ctx.untilState('serving', 30_000);
		await advance(40_000);
		answers = scripted([{ ok: false, detail: 'ECONNREFUSED' }, limited(0)]);
		const from = Date.now();
		void ctx.sup.strategy.requestSync('manual');
		await advance(10_000);
		const checks = beforeChecks(ctx, from).map(c => c.t - from);
		expect(checks.slice(0, 3).map((t, i, all) => (i === 0 ? t : t - all[i - 1]))).toEqual([0, 1_000, 2_000]);
	});

	test('ra03 the initial attempt: 429 with Retry-After 20 → the next attempt 20 s later', async () => {
		const ctx = await h.boot({ env: quiet, target: scripted([limited(20)]) });
		await advance(25_000);
		const checks = beforeChecks(ctx).map(c => c.t);
		expect(checks.length).toBeGreaterThanOrEqual(2);
		expect(checks[1] - checks[0]).toBeGreaterThanOrEqual(20_000);
		expect(checks[1] - checks[0]).toBeLessThanOrEqual(20_000 + slackMs);
		await ctx.untilState('serving', 30_000);
	});

	test('ra04 NEG: 429s are failures, not crashes: seven in a row never make the state degraded', async () => {
		const ctx = await h.boot({ env: quiet, target: scripted(Array.from({ length: 7 }, () => limited(1))) });
		const states: string[] = [];
		for (let i = 0; i < 200; i++) {
			await advance(1_000);
			states.push(ctx.state());
		}
		expect(states).not.toContain('degraded');
		await ctx.untilState('serving', 120_000);
	});

	test('ra05 (A8 §4) Retry-After is honoured up to 3600 s: rate-limited:7200 → the next check 3600 s later; control: rate-limited:3599 → 3599 s', async () => {
		for (const [given, waited] of [[7_200, 3_600_000], [3_599, 3_599_000]]) {
			let answers: (phase: string) => Probe | boolean = () => true;
			const ctx = await h.boot({ env: { SYNC_INTERVAL: '86400' }, target: phase => answers(phase) });
			await ctx.untilState('serving', 30_000);
			await advance(40_000);
			answers = scripted([limited(given)]);
			const from = Date.now();
			void ctx.sup.strategy.requestSync('manual');
			await advance(waited - 1_000);
			expect({ given, checks: beforeChecks(ctx, from).length }).toEqual({ given, checks: 1 });
			await advance(1_000 + slackMs);
			const checks = beforeChecks(ctx, from).map(c => c.t - from);
			expect({ given, checks: checks.length, gapOk: checks[1] - checks[0] >= waited && checks[1] - checks[0] <= waited + slackMs })
				.toEqual({ given, checks: 2, gapOk: true });
			await h.cleanup();
		}
		// Real-time budget, not behaviour: the test advances the fake clock ~7.2 million ms over two boots (~1.06 s of CPU alone on
		// the Pi), and Jest's default 5 s was exceeded under the full suite's parallel load (docs/test-plans/M3-S6c.md §VERIFY).
	}, 60_000);
});
