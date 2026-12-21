// M3-AC22, unit part (docs/backlog/M3.md §M3-S5; docs/test-plans/M3-S5.md; ADR-0003 A3, A9 §4, A10 §4, A11 §4): /status carries
// `reason` exactly while `state` is `degraded`, equal to the `reason` in /healthz's 503 body at the same moment (both read with
// no fake time between them, I-S5-2). A crash loop now carries `reason: "crash-loop"` on both endpoints.
//   rs01 e2ee-decrypt (decrypt exit 1 without the password line)   rs02 e2ee-password (the line, decrypt exit 1)
//   rs03 sync-auth (the session probe's JSON 403)                  rs04 crash-loop before the first success (5 sync crashes)
//   rs05 crash-loop after the first success (a serve-only server that crashes every time, h14's shape): apiUp false
//   rs06 NEG: no `reason` key on /status (nor on /healthz) in starting, ready, syncing, stalled and stopping
//   rs07 NEG: after a crash loop recovers (the 60 s retry succeeds), ready with no `reason` key on either endpoint
import { afterEach, describe, expect, jest, test } from '@jest/globals';
import { advance, healthy, makeHarness, syncCompleted } from '../m3-s2/support/harness.ts';
import type { Behaviour, Ctx } from '../m3-s2/support/harness.ts';
import { passwordLine } from '../m3-s3/support.ts';
import { both, quiet, until } from './support.ts';
import type { Both } from './support.ts';

// Long fake-time waits (crash loops, 120 s) make many real HTTP reads.
jest.setTimeout(60_000);

const h = makeHarness('m3s5-reason');

const view = (b: Both): unknown => ({
	healthz: { status: b.healthz.status, body: b.healthz.body },
	status: { state: b.status.body.state, reason: b.status.body.reason, hasReason: 'reason' in b.status.body },
});

const degradedView = (reason: string): unknown => ({
	healthz: { status: 503, body: { state: 'degraded', reason } },
	status: { state: 'degraded', reason, hasReason: true },
});

const untilDegraded = (ctx: Ctx, withinMs: number): Promise<Both> => until(ctx, '/healthz degraded', b => b.healthz.body.state === 'degraded', withinMs);

describe('M3-AC22 the degraded reason on /status and /healthz (fake timers, scripted CLI)', () => {
	afterEach(async () => {
		await h.cleanup();
	});

	test('rs01 e2ee-decrypt: /status {state: degraded, reason: e2ee-decrypt} = /healthz 503 body at the same moment', async () => {
		const ctx = await h.boot({ env: quiet, script: name => (name === 'e2ee decrypt' ? { kind: 'exit', code: 1 } : healthy(name)) });
		expect(view(await untilDegraded(ctx, 10_000))).toEqual(degradedView('e2ee-decrypt'));
	});

	test('rs02 e2ee-password: the same with reason e2ee-password', async () => {
		const ctx = await h.boot({
			env: quiet,
			script: name => (name === 'sync' ? { kind: 'exit', code: 0, output: [...syncCompleted, passwordLine] } : name === 'e2ee decrypt' ? { kind: 'exit', code: 1 } : healthy(name)),
		});
		expect(view(await untilDegraded(ctx, 10_000))).toEqual(degradedView('e2ee-password'));
	});

	test('rs03 sync-auth: the same with reason sync-auth', async () => {
		const ctx = await h.boot({ env: quiet, target: phase => (phase === 'before' ? { ok: false, detail: 'auth:403' } : true) });
		expect(view(await untilDegraded(ctx, 10_000))).toEqual(degradedView('sync-auth'));
	});

	test('rs04 crash-loop before the first success: five sync crashes → reason crash-loop on both endpoints', async () => {
		const ctx = await h.boot({ env: quiet, script: name => (name === 'sync' ? { kind: 'exit', signal: 'SIGKILL', afterMs: 100 } : healthy(name)) });
		const b = await untilDegraded(ctx, 120_000);
		expect(view(b)).toEqual(degradedView('crash-loop'));
		expect(ctx.cli.starts('sync')).toHaveLength(5);
	});

	test('rs05 crash-loop after the first success (a serve-only server crashing every time): reason crash-loop on both, apiUp false', async () => {
		let targetUp = true;
		const ctx = await h.boot({
			env: { SYNC_INTERVAL: '86400' },
			target: phase => phase !== 'before' || targetUp,
			script: (name, n): Behaviour => {
				if (name === 'sync' && n === 2) return { kind: 'exit', code: 1, afterMs: 3_000 };
				if (name === 'server start' && n >= 2) return { kind: 'exit', code: 1, afterMs: 200 };
				return healthy(name);
			},
		});
		await ctx.untilState('serving', 30_000);
		await advance(40_000);
		void ctx.sup.strategy.requestSync('manual');
		await advance(0);
		targetUp = false;
		const b = await untilDegraded(ctx, 120_000);
		expect(view(b)).toEqual(degradedView('crash-loop'));
		expect(b.status.body.apiUp).toBe(false);
	});

	test('rs06 NEG: no reason key on /status (nor /healthz) in starting, ready, syncing, stalled and stopping; /status.state = /healthz state', async () => {
		const slow = (ms: number): Behaviour => ({ kind: 'exit', code: 0, afterMs: ms, output: syncCompleted });
		const ctx = await h.boot({
			env: { ...quiet, HEALTH_STALL_AFTER: '300' },
			script: (name, n) => {
				if (name === 'server start') return { kind: 'serve', ignoreSigterm: n === 3 };
				if (name === 'sync') return n === 1 ? slow(5_000) : n === 2 ? slow(10_000) : n === 3 ? slow(400_000) : healthy(name);
				return healthy(name);
			},
		});
		const seen: unknown[] = [];
		const look = async (): Promise<void> => {
			const b = await both(ctx);
			seen.push({ healthz: b.healthz.body.state, status: b.status.body.state, statusHasReason: 'reason' in b.status.body, healthzHasReason: 'reason' in b.healthz.body });
		};
		await advance(1_000);
		await look();
		await ctx.untilState('serving', 30_000);
		await look();
		await advance(40_000);
		void ctx.sup.strategy.requestSync('manual');
		await advance(5_000);
		await look();
		await ctx.untilState('serving', 30_000);
		await advance(40_000);
		void ctx.sup.strategy.requestSync('manual');
		await advance(301_000);
		await look();
		await ctx.untilState('serving', 200_000);
		// The third server ignores SIGTERM: inside the kill grace the health server still answers `stopping`.
		void ctx.sup.shutdown(0);
		await advance(1_000);
		await look();
		expect(seen).toEqual(['starting', 'ready', 'syncing', 'stalled', 'stopping'].map(state => ({ healthz: state, status: state, statusHasReason: false, healthzHasReason: false })));
	});

	test('rs07 NEG: a crash loop that recovers at the 60 s retry reads ready with no reason key on either endpoint', async () => {
		const ctx = await h.boot({ env: quiet, script: (name, n) => (name === 'sync' && n <= 5 ? { kind: 'exit', signal: 'SIGKILL', afterMs: 100 } : healthy(name)) });
		expect(view(await untilDegraded(ctx, 120_000))).toEqual(degradedView('crash-loop'));
		const ready = await until(ctx, '/healthz ready after the retry', b => b.healthz.body.state === 'ready', 70_000);
		expect({ state: ready.status.body.state, statusHasReason: 'reason' in ready.status.body, healthzHasReason: 'reason' in ready.healthz.body })
			.toEqual({ state: 'ready', statusHasReason: false, healthzHasReason: false });
	});
});
