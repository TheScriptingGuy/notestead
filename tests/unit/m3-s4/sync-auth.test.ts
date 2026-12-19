// M3-S4 M3-AC18 unit cases (docs/test-plans/M3-S4.md; ADR-0003 A2, A3, A4, A5): a wrong `joplin_password` secret is classified
// from the session probe's HTTP 403 (`auth:403`), never from the CLI's `Last error:` text, and is a configuration failure:
// `degraded` with `reason: "sync-auth"` (/healthz 503), no `joplin sync` while it lasts, at most one attempt per 60 s, and
// recovery without a restart once the probe passes. Real supervisor (runSupervisor) with the scripted CLI under fake timers
// (tests/unit/m3-s2/support/harness.ts); the target check is the injected pingTarget, which returns the probe's
// classification exactly as the default check does (`auth:403`, `rate-limited:<s>`, `unreachable:<code>`).
//   au01 initial 403 → degraded sync-auth at the first occurrence; /status lastSync.error target:auth:403; no sync child.
//   au02 attempts stay ≥ 60 s apart over 10 min (10 or 11 checks), never a sync, never an exit, never crash-loop.
//   au03 recovery: the probe passes again → the next attempt (≤ 60 s later) syncs and serves; /healthz 200 ready, no reason.
//   au04 after the first success, a cycle whose probe answers 403 → degraded sync-auth, the server is not stopped and keeps
//        answering calls, no sync; once the probe passes, a cycle runs and the state is serving (Interpretation I-S4-3).
//   au05 NEG 429 with Retry-After 90 → a failure, not sync-auth: never degraded, the next attempt 90 s later.
//   au06 NEG a reset (unreachable:ECONNRESET) → a failure, not sync-auth: never degraded, the 1 s backoff.
//   au07 NEG the probe passes and `sync` prints `Last error: Error: Invalid email or password` → verdict:last-error, never
//        sync-auth, the 1 s backoff (the CLI's text never classifies authentication, A4).
//   au08 control: the right password (the probe passes) → serving, /healthz 200 ready.
import { afterEach, describe, expect, test } from '@jest/globals';
import { advance, beforeChecks, expectSpacedAtLeast, healthy, makeHarness, slackMs, syncCompleted } from '../m3-s2/support/harness.ts';
import type { Behaviour, Ctx, Probe } from '../m3-s2/support/harness.ts';

const h = makeHarness('m3s4-auth');
const quiet = { SYNC_INTERVAL: '3600', WRITE_DEBOUNCE: '3600' };
const forbidden: Probe = { ok: false, detail: 'auth:403' };

interface Seen {
	healthz: number;
	state: unknown;
	reason: unknown;
	error: unknown;
}

const seen = async (ctx: Ctx): Promise<Seen> => {
	const hz = await ctx.healthz();
	const st = await ctx.status();
	return { healthz: hz.status, state: hz.body.state, reason: hz.body.reason, error: (st.body.lastSync as { error?: unknown } | undefined)?.error };
};

// Steps the fake clock until `n` target checks of phase 'before' have been made (or fails after `withinMs`).
const untilChecks = async (ctx: Ctx, n: number, withinMs: number, since = 0): Promise<void> => {
	for (let waited = 0; waited <= withinMs; waited += 50) {
		if (beforeChecks(ctx, since).length >= n) return;
		await advance(50);
	}
	throw new Error(`fewer than ${n} target checks within ${withinMs} ms (fake clock): ${beforeChecks(ctx, since).length}; state ${ctx.state()}`);
};

// Lets the attempt that just made its check finish (the classification, the state change) without reaching the next one.
const settle = async (): Promise<void> => {
	await advance(200);
};

describe('M3-AC18 a wrong joplin_password secret: degraded sync-auth (ADR-0003 A2/A3/A4; fake timers, scripted CLI)', () => {
	afterEach(async () => {
		await h.cleanup();
	});

	test('au01 the initial session probe answers 403 → degraded sync-auth at the first occurrence; lastSync.error target:auth:403; no sync child', async () => {
		const ctx = await h.boot({ env: quiet, target: phase => (phase === 'before' ? forbidden : true) });
		await untilChecks(ctx, 1, 5_000);
		await settle();
		expect(await seen(ctx)).toEqual({ healthz: 503, state: 'degraded', reason: 'sync-auth', error: 'target:auth:403' });
		expect(ctx.state()).toBe('degraded');
		expect(beforeChecks(ctx)).toHaveLength(1);
		expect(ctx.cli.starts('sync')).toEqual([]);
		expect(ctx.exits).toEqual([]);
	});

	test('au02 attempts stay at most one per 60 s for 10 min: 10 or 11 checks, each ≥ 60 s after the previous; no sync, no exit, never crash-loop', async () => {
		const ctx = await h.boot({ env: quiet, target: phase => (phase === 'before' ? forbidden : true) });
		const reasons = new Set<unknown>();
		for (let i = 0; i < 120; i++) {
			await advance(5_000);
			reasons.add((await ctx.healthz()).body.reason);
		}
		const times = beforeChecks(ctx).map(c => c.t);
		expectSpacedAtLeast(times, 60_000);
		expect(times.length).toBeGreaterThanOrEqual(10);
		expect(times.length).toBeLessThanOrEqual(11);
		expect([...reasons]).toEqual(['sync-auth']);
		expect(ctx.cli.starts('sync')).toEqual([]);
		expect(ctx.exits).toEqual([]);
	});

	test('au03 recovery without a restart: the probe passes again → the next attempt (≤ 60 s after the last 403) syncs and serves; /healthz 200 ready, no reason', async () => {
		let wrong = true;
		const ctx = await h.boot({ env: quiet, target: phase => (phase === 'before' && wrong ? forbidden : true) });
		await untilChecks(ctx, 3, 130_000);
		await settle();
		expect((await seen(ctx)).reason).toBe('sync-auth');
		const lastFailed = beforeChecks(ctx).pop()?.t ?? 0;
		wrong = false; // the account's password on the server now equals the secret
		await ctx.untilState('serving', 61_000 + slackMs);
		const firstPassing = beforeChecks(ctx).filter(c => c.t > lastFailed)[0]?.t ?? Number.NaN;
		expect(firstPassing - lastFailed).toBeLessThanOrEqual(60_000 + slackMs);
		const hz = await ctx.healthz();
		expect({ status: hz.status, state: hz.body.state, reason: hz.body.reason }).toEqual({ status: 200, state: 'ready', reason: undefined });
		expect(ctx.cli.starts('sync')).toHaveLength(1);
		expect(ctx.exits).toEqual([]);
	});

	test('au04 after the first success a cycle whose probe answers 403 → degraded sync-auth; the server keeps serving (not stopped, calls run); no sync; serving again once the probe passes', async () => {
		let wrong = false;
		const ctx = await h.boot({ env: quiet, target: phase => (phase === 'before' && wrong ? forbidden : true) });
		await ctx.untilState('serving', 30_000);
		await advance(40_000);
		wrong = true; // the password was changed on the server
		const from = Date.now();
		const syncsBefore = ctx.cli.starts('sync').length;
		void ctx.sup.strategy.requestSync('manual');
		await untilChecks(ctx, 1, 5_000, from);
		await settle();
		expect(await seen(ctx)).toEqual({ healthz: 503, state: 'degraded', reason: 'sync-auth', error: 'target:auth:403' });
		// The Data API keeps serving the last good data: the running server was never signalled, and a call runs at once.
		const signalled = ctx.cli.events.filter(e => e.kind === 'signal' && e.name === 'server start' && e.t >= from);
		expect(signalled).toEqual([]);
		let ran = false;
		void ctx.withApi(async () => {
			ran = true;
			return 0;
		});
		await advance(0);
		expect(ran).toBe(true);
		await advance(130_000);
		expectSpacedAtLeast(beforeChecks(ctx, from).map(c => c.t), 60_000);
		expect(ctx.cli.starts('sync')).toHaveLength(syncsBefore);
		wrong = false;
		await ctx.untilState('serving', 61_000 + slackMs);
		for (let i = 0; i < 100 && ctx.cli.starts('sync').length === syncsBefore; i++) await advance(100);
		expect(ctx.cli.starts('sync')).toHaveLength(syncsBefore + 1);
		const hz = await ctx.healthz();
		expect({ status: hz.status, state: hz.body.state, reason: hz.body.reason }).toEqual({ status: 200, state: 'ready', reason: undefined });
		expect(ctx.exits).toEqual([]);
	});

	test('au05 NEG a 429 with Retry-After 90 is a failure, not sync-auth: never degraded, no reason, label target:rate-limited:90, the next attempt 90 s later', async () => {
		let n = 0;
		const ctx = await h.boot({ env: quiet, target: phase => (phase === 'before' && n++ === 0 ? { ok: false, detail: 'rate-limited:90' } : true) });
		await untilChecks(ctx, 1, 5_000);
		await settle();
		expect(await seen(ctx)).toEqual({ healthz: 503, state: 'starting', reason: undefined, error: 'target:rate-limited:90' });
		const states = new Set<string>();
		for (let i = 0; i < 89; i++) {
			await advance(1_000);
			states.add(ctx.state());
		}
		expect(beforeChecks(ctx)).toHaveLength(1);
		expect(states.has('degraded')).toBe(false);
		await untilChecks(ctx, 2, 1_000 + slackMs);
		const [a, b] = beforeChecks(ctx).map(c => c.t);
		expect(b - a).toBeGreaterThanOrEqual(90_000);
		expect(b - a).toBeLessThanOrEqual(90_000 + slackMs);
		await ctx.untilState('serving', 10_000);
	});

	test('au06 NEG a reset (unreachable:ECONNRESET) is a failure, not sync-auth: never degraded, the 1 s backoff', async () => {
		let n = 0;
		const ctx = await h.boot({ env: quiet, target: phase => (phase === 'before' && n++ < 2 ? { ok: false, detail: 'unreachable:ECONNRESET' } : true) });
		await untilChecks(ctx, 1, 5_000);
		await settle();
		expect(await seen(ctx)).toEqual({ healthz: 503, state: 'starting', reason: undefined, error: 'target:unreachable:ECONNRESET' });
		await untilChecks(ctx, 3, 5_000);
		const t = beforeChecks(ctx).map(c => c.t);
		expect(t[1] - t[0]).toBeLessThanOrEqual(1_000 + slackMs);
		expect(t[2] - t[1]).toBeLessThanOrEqual(2_000 + slackMs);
		await ctx.untilState('serving', 10_000);
	});

	test('au07 NEG the probe passes and `sync` prints "Last error: Error: Invalid email or password" → verdict:last-error, never sync-auth, the 1 s backoff', async () => {
		const script = (name: string, n: number): Behaviour => (name === 'sync' && n === 1
			? { kind: 'exit', code: 0, output: [...syncCompleted, 'Last error: Error: Invalid email or password'] }
			: healthy(name));
		const ctx = await h.boot({ env: quiet, script });
		for (let i = 0; i < 100 && ctx.cli.starts('sync').length === 0; i++) await advance(10);
		await settle();
		expect(await seen(ctx)).toEqual({ healthz: 503, state: 'starting', reason: undefined, error: 'verdict:last-error' });
		await untilChecks(ctx, 2, 1_000 + slackMs);
		await ctx.untilState('serving', 10_000);
		expect(ctx.cli.starts('sync')).toHaveLength(2);
	});

	test('au08 control: the right password (the probe passes) → serving; /healthz 200 ready without a reason', async () => {
		const ctx = await h.boot({ env: quiet });
		await ctx.untilState('serving', 30_000);
		const hz = await ctx.healthz();
		expect({ status: hz.status, state: hz.body.state, reason: hz.body.reason }).toEqual({ status: 200, state: 'ready', reason: undefined });
	});
});
