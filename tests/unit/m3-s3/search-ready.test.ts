// M3-S3 M3-AC6 unit cases (docs/test-plans/M3-S3.md): the `/status.searchReady` invariants that hold whatever mechanism
// the supervisor uses to learn that upstream's search index has caught up (§Questions Q-S3-1), under fake timers with the
// scripted CLI of M3-S1/M3-S2 (no process, no search engine: nothing here can make the index ready).
//   sr01 /status.searchReady is the boolean false before the first success (no Data API, no index).
//   sr02 during a cycle's outage it is false, and at the instant the new server answers /ping it is still false: upstream
//        indexes ~10 s after the CLI starts (SearchEngine.scheduleSyncTables), so readiness is never inherited across a
//        restart.
//   sr03 (§Seams 2) at that instant a withApi(fn, { search: true }) call does not run (and still has not 1 s later), while
//        a plain withApi call made at the same instant runs at once.
import { afterEach, describe, expect, test } from '@jest/globals';
import { advance, healthy, makeHarness, syncCompleted } from '../m3-s2/support/harness.ts';
import type { Api, Ctx } from '../m3-s2/support/harness.ts';

const h = makeHarness('m3s3-search-ready');
const quiet = { SYNC_INTERVAL: '3600', WRITE_DEBOUNCE: '3600' };

type SearchWithApi = <T>(fn: (api: Api) => Promise<T>, options?: { write?: boolean; search?: boolean }) => Promise<T>;

// After serving: request a cycle whose sync takes 10 s, then step 50 ms at a time until /status.apiUp is true again.
// Returns the /status body read during the outage and the one read at the first instant the Data API is back.
const cycleUntilBack = async (ctx: Ctx): Promise<{ down: Record<string, unknown>; back: Record<string, unknown>; backAt: number }> => {
	await advance(40_000);
	void ctx.sup.strategy.requestSync('manual');
	await advance(5_000);
	const down = (await ctx.status()).body;
	for (let i = 0; i < 2_000; i++) {
		await advance(50);
		const s = (await ctx.status()).body;
		if (s.apiUp === true) return { down, back: s, backAt: Date.now() };
	}
	throw new Error(`the Data API did not come back within 100 s (fake clock); state ${ctx.state()}; log tail:\n${ctx.lines.slice(-10).join('\n')}`);
};

describe('M3-AC6 /status.searchReady (fake timers, scripted CLI)', () => {
	afterEach(async () => {
		await h.cleanup();
	});

	test('sr01 /status.searchReady is false (a boolean) before the first success', async () => {
		const ctx = await h.boot({ env: quiet, script: name => (name === 'sync' ? { kind: 'exit', code: 0, afterMs: 1_000_000, output: syncCompleted } : healthy(name)) });
		await advance(5_000);
		const s = await ctx.status();
		expect({ status: s.status, searchReady: s.body.searchReady }).toEqual({ status: 200, searchReady: false });
	});

	test('sr02 during a cycle searchReady is false, and still false at the instant the new server answers /ping', async () => {
		const ctx = await h.boot({ env: quiet, script: (name, n) => (name === 'sync' && n > 1 ? { kind: 'exit', code: 0, afterMs: 10_000, output: syncCompleted } : healthy(name)) });
		await ctx.untilState('serving', 30_000);
		const { down, back } = await cycleUntilBack(ctx);
		expect({ apiUp: down.apiUp, searchReady: down.searchReady }).toEqual({ apiUp: false, searchReady: false });
		expect({ apiUp: back.apiUp, searchReady: back.searchReady }).toEqual({ apiUp: true, searchReady: false });
	});

	test('sr03 at that instant withApi(fn, { search: true }) is held (not run 1 s later); control: a plain withApi call runs at once', async () => {
		const ctx = await h.boot({ env: quiet, script: (name, n) => (name === 'sync' && n > 1 ? { kind: 'exit', code: 0, afterMs: 10_000, output: syncCompleted } : healthy(name)) });
		await ctx.untilState('serving', 30_000);
		const { backAt } = await cycleUntilBack(ctx);
		const withApi = ctx.sup.strategy.withApi as unknown as SearchWithApi | undefined;
		if (typeof withApi !== 'function') throw new Error('Missing feature (M3-S2 §Seams): strategy.withApi');
		let heldRanAt: number | undefined;
		let plainRanAt: number | undefined;
		const heldCall = withApi.call(ctx.sup.strategy, async () => {
			heldRanAt = Date.now();
		}, { search: true });
		heldCall.catch(() => undefined); // settled (or refused) at shutdown; never awaited here
		const plainCall = withApi.call(ctx.sup.strategy, async () => {
			plainRanAt = Date.now();
		});
		await advance(0);
		await plainCall;
		await advance(1_000);
		expect({ plain: plainRanAt === undefined ? 'not run' : plainRanAt - backAt, held: heldRanAt === undefined ? 'held' : `ran at +${heldRanAt - backAt} ms` })
			.toEqual({ plain: 0, held: 'held' });
	});
});
