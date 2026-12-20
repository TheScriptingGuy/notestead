// M3-AC9 `queuedRequests` (docs/backlog/M3.md §M3-S5; docs/test-plans/M3-S5.md; ADR-0003 A13 §4, the ruling on Q-S5-4): the
// `withApi` calls that have arrived and whose `fn` has not started: the closed-gate queue (st04) plus every `{ search }` and
// `{ resource }` hold, a hold whose readiness check is still running included. Not counted: running calls (a call still in
// flight during a drain included), calls refused at CYCLE_QUEUE_TIMEOUT (st04) and calls cancelled at shutdown. Each count is
// read after `fn` has started (or after the refusal or cancellation), never in the microtask where a hold is satisfied (A13 §4).
//   qr01 a `{ search: true }` hold made right after a cycle's /ping (searchReady false until the 11 s floor): 1 while held,
//        0 once fn has started (fn still running).
//   qr02 a `{ resource }` hold whose blob decrypts 5 s later: 1 while held, 0 once fn has started (fn still running).
//   qr03 NEG a running call is not counted: 0 while it runs; during the drain it holds up, 1 for one new call (not 2).
//   qr04 NEG a call cancelled at shutdown no longer counts: 1 while queued in a cycle, 0 in `stopping` once it was rejected.
import { afterEach, describe, expect, jest, test } from '@jest/globals';
import { advance, healthy, makeHarness } from '../m3-s2/support/harness.ts';
import type { Ctx } from '../m3-s2/support/harness.ts';
import { advanceTo, cycleUntilBack, holdWithApi } from '../m3-s3/support.ts';
import { quiet } from './support.ts';

jest.setTimeout(60_000);

const h = makeHarness('m3s5-queued');
const rid = 'f0e1d2c3b4a5968778695a4b3c2d1e0f';

const queued = async (ctx: Ctx): Promise<unknown> => (await ctx.status()).body.queuedRequests;

// A function that starts, records when, and runs until release() is called.
const pending = (): { fn: () => Promise<string>; started: () => boolean; release: () => void } => {
	let startedAt: number | undefined;
	let release: () => void = () => undefined;
	const done = new Promise<void>(resolve => {
		release = resolve;
	});
	return {
		fn: async () => {
			startedAt = Date.now();
			await done;
			return 'ran';
		},
		started: () => startedAt !== undefined,
		release: () => release(),
	};
};

describe('M3-AC9 queuedRequests counts the calls waiting to start (ADR-0003 A13 §4; fake timers, scripted CLI)', () => {
	afterEach(async () => {
		await h.cleanup();
	});

	test('qr01 a search hold counts 1 while held and 0 once fn has started', async () => {
		const ctx = await h.boot({ env: quiet, options: { probeSearchIndex: async () => ({ ready: true, cursorAtPing: 1 }) } });
		await ctx.untilState('serving', 30_000);
		await advance(40_000);
		const back = await cycleUntilBack(ctx);
		const call = pending();
		const result = holdWithApi(ctx)(call.fn, { search: true });
		await advanceTo(back + 5_000);
		const held = { started: call.started(), queued: await queued(ctx) };
		await advanceTo(back + 12_500);
		const running = { started: call.started(), queued: await queued(ctx) };
		call.release();
		expect({ held, running, result: await result }).toEqual({ held: { started: false, queued: 1 }, running: { started: true, queued: 0 }, result: 'ran' });
	});

	test('qr02 a resource hold counts 1 while held and 0 once fn has started', async () => {
		let decryptedFrom = Number.POSITIVE_INFINITY;
		const ctx = await h.boot({ env: quiet, options: { probeResource: async () => ({ encryption_applied: 0, encryption_blob_encrypted: Date.now() >= decryptedFrom ? 0 : 1 }) } });
		await ctx.untilState('serving', 30_000);
		await advance(15_000);
		const t0 = Date.now();
		decryptedFrom = t0 + 5_000;
		const call = pending();
		const result = holdWithApi(ctx)(call.fn, { resource: rid });
		await advanceTo(t0 + 2_000);
		const held = { started: call.started(), queued: await queued(ctx) };
		await advanceTo(t0 + 6_500);
		const running = { started: call.started(), queued: await queued(ctx) };
		call.release();
		expect({ held, running, result: await result }).toEqual({ held: { started: false, queued: 1 }, running: { started: true, queued: 0 }, result: 'ran' });
	});

	test('qr03 NEG a running call is not counted, also while a drain waits for it: 0, then 1 for one new call (not 2)', async () => {
		const ctx = await h.boot({ env: quiet });
		await ctx.untilState('serving', 30_000);
		await advance(40_000);
		const inFlight = pending();
		const first = ctx.withApi(inFlight.fn);
		await advance(0);
		const whileRunning = { started: inFlight.started(), queued: await queued(ctx) };
		void ctx.sup.strategy.requestSync('manual');
		await advance(1_000);
		const second = ctx.withApi(async () => 'second');
		await advance(1_000);
		// The drain waits for the first call (A7 §2): the server is still up, nothing has been stopped yet.
		const duringDrain = { serverSignalled: (ctx.cli.currentServer()?.signals.length ?? 0) > 0, queued: await queued(ctx) };
		inFlight.release();
		expect(await first).toBe('ran');
		await ctx.untilState('serving', 30_000);
		expect(await second).toBe('second');
		expect({ whileRunning, duringDrain, after: await queued(ctx) }).toEqual({ whileRunning: { started: true, queued: 0 }, duringDrain: { serverSignalled: false, queued: 1 }, after: 0 });
	});

	test('qr04 NEG a call cancelled at shutdown no longer counts: 1 queued in a cycle, 0 in stopping once rejected', async () => {
		const ctx = await h.boot({ env: quiet, script: (name, n) => (name === 'sync' && n === 2 ? { kind: 'hang', ignoreSigterm: true } : healthy(name)) });
		await ctx.untilState('serving', 30_000);
		await advance(40_000);
		void ctx.sup.strategy.requestSync('manual');
		await advance(1_000);
		let ran = false;
		const call = ctx.withApi(async () => {
			ran = true;
			return 'ran';
		}).then(() => 'resolved', () => 'rejected');
		await advance(500);
		const inCycle = await queued(ctx);
		void ctx.sup.shutdown(0);
		await advance(500);
		// The hung sync ignores SIGTERM: inside its kill grace the health server still answers `stopping`.
		const outcome = await call;
		const stopping = await ctx.status();
		expect({ inCycle, outcome, ran, state: stopping.body.state, queued: stopping.body.queuedRequests }).toEqual({ inCycle: 1, outcome: 'rejected', ran: false, state: 'stopping', queued: 0 });
	});
});
