// M3-AC9 `nextSyncAt` (docs/backlog/M3.md §M3-S5; docs/test-plans/M3-S5.md; ADR-0003 A13 §3, the ruling on Q-S5-3): when the next
// attempt of ANY kind is due to start. Idle and serving: the scheduler's due time (st07). Waiting to retry (between initial attempts,
// after a failed cycle, in `degraded`, after a 429): the retry's due time. While an attempt runs (from its start to the end of its
// serve-back) and in `stopping`: null. The oracle for a due time is the attempt that actually starts: the next target check
// (phase 'before', the first step of every attempt here), read from the injected pingTarget's record.
//   ns01 null while an attempt runs: the initial sync, a cycle's sync, and a failed cycle's serve-back (its slow decrypt).
//   ns02 between initial attempts: after a failed initial attempt, the retry's due time (the 1 s, then the 2 s backoff) = the next
//        target check ± slack; not null (Q-S5-2's premise "no nextSyncAt before the first success" is replaced).
//   ns03 after a failed, served-back cycle: the retry's due time (= the next check), NOT the timer's (+SYNC_INTERVAL).
//   ns04 degraded (sync-auth): the last attempt's end + 60 s = the next check.
//   ns05 a 429 with Retry-After 90: max(backoff, Retry-After) = the check + 90 s = the next check.
//   ns06 stopping: null.
import { afterEach, describe, expect, jest, test } from '@jest/globals';
import { isoUtc } from '../../support/statusContract.ts';
import { advance, beforeChecks, healthy, makeHarness, slackMs, syncCompleted } from '../m3-s2/support/harness.ts';
import type { Behaviour, Ctx } from '../m3-s2/support/harness.ts';
import { both, lastSyncOf, quiet, until } from './support.ts';
import type { Both } from './support.ts';

jest.setTimeout(60_000);

const h = makeHarness('m3s5-next');
const noCompleted: Behaviour = { kind: 'exit', code: 0, afterMs: 2_000, output: ['Starting synchronisation...'] };

const nextOf = (b: Both): unknown => b.status.body.nextSyncAt;

// Steps until the n-th target check (phase 'before') has been made; returns its time.
const untilCheck = async (ctx: Ctx, n: number, withinMs: number): Promise<number> => {
	for (let waited = 0; waited <= withinMs; waited += 50) {
		const checks = beforeChecks(ctx);
		if (checks.length >= n) return checks[n - 1].t;
		await advance(50);
	}
	throw new Error(`fewer than ${n} target checks within ${withinMs} ms (fake clock): ${beforeChecks(ctx).length}; log tail:\n${ctx.lines.slice(-10).join('\n')}`);
};

// nextSyncAt at this moment must be a timestamp that the next attempt (check number n) then meets within the slack.
const expectDueAtCheck = async (ctx: Ctx, b: Both, n: number, withinMs: number): Promise<void> => {
	const next = nextOf(b);
	expect({ type: next === null ? 'null' : typeof next, iso: isoUtc.test(String(next)) }).toEqual({ type: 'string', iso: true });
	const checkedAt = await untilCheck(ctx, n, withinMs);
	expect(Math.abs(checkedAt - Date.parse(String(next)))).toBeLessThanOrEqual(slackMs);
};

describe('M3-AC9 nextSyncAt: the next attempt of any kind (ADR-0003 A13 §3; fake timers, scripted CLI)', () => {
	afterEach(async () => {
		await h.cleanup();
	});

	test('ns01 null while an attempt runs: the initial sync, a cycle\'s sync and a failed cycle\'s serve-back', async () => {
		const ctx = await h.boot({
			env: quiet,
			script: (name, n) => {
				if (name === 'sync') return n === 1 ? { kind: 'exit', code: 0, afterMs: 5_000, output: syncCompleted } : n === 2 ? { kind: 'exit', code: 0, afterMs: 10_000, output: syncCompleted } : n === 3 ? noCompleted : healthy(name);
				// The serve-back of the failed third sync decrypts (sync ran) for 3 s: a phase of the attempt that can be observed.
				if (name === 'e2ee decrypt' && n === 3) return { kind: 'exit', code: 0, afterMs: 3_000 };
				return healthy(name);
			},
		});
		await advance(1_000);
		const initial = await both(ctx);
		await ctx.untilState('serving', 30_000);
		await advance(40_000);
		void ctx.sup.strategy.requestSync('manual');
		await advance(1_000);
		const cycle = await both(ctx);
		await ctx.untilState('serving', 30_000);
		await advance(40_000);
		void ctx.sup.strategy.requestSync('manual');
		// The failed sync ends at +2 s; its serve-back decrypt runs until +5 s.
		await advance(3_000);
		const serveBack = await both(ctx);
		expect({
			initial: { state: initial.status.body.state, next: nextOf(initial) },
			cycle: { state: cycle.status.body.state, next: nextOf(cycle) },
			serveBack: { apiUp: serveBack.status.body.apiUp, decrypting: ctx.cli.processes.some(p => p.name === 'e2ee decrypt' && p.running), next: nextOf(serveBack) },
		}).toEqual({
			initial: { state: 'starting', next: null },
			cycle: { state: 'syncing', next: null },
			serveBack: { apiUp: false, decrypting: true, next: null },
		});
	});

	test('ns02 between initial attempts: the retry\'s due time (1 s, then 2 s backoff) = the next target check', async () => {
		const ctx = await h.boot({ env: quiet, script: (name, n) => (name === 'sync' && n <= 2 ? noCompleted : healthy(name)) });
		const afterFirst = await until(ctx, 'the first initial attempt recorded as failed', b => lastSyncOf(b)?.result === 'failed', 10_000);
		await expectDueAtCheck(ctx, afterFirst, 2, 5_000);
		const firstEnded = Date.parse(String(lastSyncOf(afterFirst)?.finishedAt));
		const afterSecond = await until(ctx, 'the second initial attempt recorded as failed', b => lastSyncOf(b)?.result === 'failed' && Date.parse(String(lastSyncOf(b)?.startedAt)) > firstEnded, 10_000);
		const due = Date.parse(String(nextOf(afterSecond)));
		const ended = Date.parse(String(lastSyncOf(afterSecond)?.finishedAt));
		expect(Math.abs(due - ended - 2_000)).toBeLessThanOrEqual(slackMs);
		await expectDueAtCheck(ctx, afterSecond, 3, 5_000);
	});

	test('ns03 after a failed, served-back cycle: the retry\'s due time (= the next check), not the timer\'s', async () => {
		const ctx = await h.boot({ env: quiet, script: (name, n) => (name === 'sync' && n === 2 ? noCompleted : healthy(name)) });
		await ctx.untilState('serving', 30_000);
		await advance(40_000);
		const checksBefore = beforeChecks(ctx).length;
		void ctx.sup.strategy.requestSync('manual');
		const back = await until(ctx, 'the failed cycle served back', b => lastSyncOf(b)?.result === 'failed' && b.status.body.apiUp === true, 10_000);
		const due = Date.parse(String(nextOf(back)));
		expect({ withinBackoff: due - Date.now() <= 1_000 + slackMs && due >= Date.now() - slackMs }).toEqual({ withinBackoff: true });
		await expectDueAtCheck(ctx, back, checksBefore + 2, 5_000);
	});

	test('ns04 degraded (sync-auth): the last attempt\'s end + 60 s = the next check', async () => {
		const ctx = await h.boot({ env: quiet, target: phase => (phase === 'before' ? { ok: false, detail: 'auth:403' } : true) });
		const degraded = await until(ctx, 'degraded sync-auth', b => b.healthz.body.state === 'degraded' && lastSyncOf(b)?.finishedAt !== undefined, 10_000);
		const ended = Date.parse(String(lastSyncOf(degraded)?.finishedAt));
		expect(Math.abs(Date.parse(String(nextOf(degraded))) - ended - 60_000)).toBeLessThanOrEqual(slackMs);
		await expectDueAtCheck(ctx, degraded, 2, 61_000 + slackMs);
	});

	test('ns05 a 429 with Retry-After 90 before the first success: the check + 90 s = the next check', async () => {
		let n = 0;
		const ctx = await h.boot({ env: quiet, target: phase => (phase === 'before' && n++ === 0 ? { ok: false, detail: 'rate-limited:90' } : true) });
		const limited = await until(ctx, 'the 429 recorded', b => lastSyncOf(b)?.error === 'target:rate-limited:90', 5_000);
		const checkedAt = beforeChecks(ctx)[0].t;
		expect(Math.abs(Date.parse(String(nextOf(limited))) - checkedAt - 90_000)).toBeLessThanOrEqual(slackMs);
		await expectDueAtCheck(ctx, limited, 2, 91_000 + slackMs);
	});

	test('ns06 stopping: null', async () => {
		const ctx = await h.boot({ env: quiet, script: name => (name === 'server start' ? { kind: 'serve', ignoreSigterm: true } : healthy(name)) });
		await ctx.untilState('serving', 30_000);
		const serving = await both(ctx);
		void ctx.sup.shutdown(0);
		await advance(1_000);
		const stopping = await both(ctx);
		expect({ serving: isoUtc.test(String(nextOf(serving))), state: stopping.status.body.state, next: nextOf(stopping) }).toEqual({ serving: true, state: 'stopping', next: null });
	});
});
