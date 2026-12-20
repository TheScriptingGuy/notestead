// M3-AC22, which degraded reason applies and when it ends (docs/backlog/M3.md §M3-S5; docs/test-plans/M3-S5.md; ADR-0003 A13 §6,
// the ruling on Q-S5-6 and the lead's M3-S4 nit 2). One reason at a time; the most recent degrading event decides: a configuration
// failure (sync-auth, e2ee-password, e2ee-decrypt) sets its reason, and a crash that leaves ≥ 5 crashes in 120 s sets crash-loop,
// also when the state is already degraded. A failure that never reaches the current reason's deciding step keeps it. A
// configuration reason ends when a later attempt passes its deciding step (the target check / session probe for sync-auth, an
// `e2ee decrypt --force` exit 0 for e2ee-*): one line `degraded (<reason>) cleared: <the step> passed`, and the state is then what
// the remaining failure gives (crash-loop with ≥ 5 crashes in the window; otherwise not degraded). crash-loop ends only with a
// success or when a configuration reason replaces it. Every read takes /healthz and /status at the same moment (I-S5-2).
// In the unit layer the target check is the injected pingTarget, so "the session probe passes" is its 'before' phase passing.
//   rp01 crash-loop → sync-auth: five sync crashes, then the target check answers auth:403 → reason sync-auth on both.
//   rp02 e2ee-decrypt → crash-loop: four sync crashes, an attempt that ends in e2ee-decrypt, then one more sync crash (5 in the
//        120 s window) → crash-loop; no "cleared" line (the decrypt never passed).
//   rp03 the lead's nit: sync-auth, then the target is unreachable for three attempts → sync-auth and 503 throughout; lastSync.error
//        target:unreachable:ECONNREFUSED; no "cleared" line.
//   rp04 the disproved case: after the first success, sync-auth; then the check passes and the sync fails (verdict:no-completed)
//        → no reason key, not degraded, 200 ready after the serve-back, lastSync.error verdict:no-completed, one "cleared" line;
//        it stays so over later failing attempts.
//   rp05 e2ee-decrypt and e2ee-password cleared: a decrypt that exits 0, then a `server start` crash (1 crash in the window) →
//        not degraded (503 starting), no reason key, lastSync.error crash:server:exit-1, one "cleared" line; then ready.
//   rp06 cleared, but the window still holds 5: four sync crashes, sync-auth, then the check passes and the sync crashes →
//        crash-loop, and one "cleared" line for sync-auth.
//   rp07 NEG crash-loop followed only by non-crash failures (the target down, then sync verdicts) stays crash-loop; no "cleared".
//   rp08 NEG crash-loop after the first success whose serve-backs succeed: a served-back failure is not a success, so the state
//        stays degraded crash-loop (apiUp true) over four more attempts, also once the 120 s window holds fewer than 5 crashes.
import { afterEach, describe, expect, jest, test } from '@jest/globals';
import { advance, beforeChecks, healthy, makeHarness, syncCompleted } from '../m3-s2/support/harness.ts';
import type { Behaviour, Ctx, Probe } from '../m3-s2/support/harness.ts';
import { passwordLine } from '../m3-s3/support.ts';
import { both, lastSyncOf, quiet, until } from './support.ts';
import type { Both } from './support.ts';

jest.setTimeout(90_000);

const h = makeHarness('m3s5-precedence');
const kill: Behaviour = { kind: 'exit', signal: 'SIGKILL', afterMs: 100 };
const noCompleted: Behaviour = { kind: 'exit', code: 0, afterMs: 500, output: ['Starting synchronisation...'] };
const forbidden: Probe = { ok: false, detail: 'auth:403' };
const refused: Probe = { ok: false, detail: 'ECONNREFUSED' };

interface View {
	healthz: number;
	state: unknown;
	reason: unknown;
	statusState: unknown;
	statusReason: unknown;
	statusHasReason: boolean;
}

const view = (b: Both): View => ({
	healthz: b.healthz.status,
	state: b.healthz.body.state,
	reason: b.healthz.body.reason,
	statusState: b.status.body.state,
	statusReason: b.status.body.reason,
	statusHasReason: 'reason' in b.status.body,
});

const degradedWith = (reason: string): View => ({ healthz: 503, state: 'degraded', reason, statusState: 'degraded', statusReason: reason, statusHasReason: true });

const clearedLine = /^degraded \((sync-auth|e2ee-password|e2ee-decrypt)\) cleared: [^:]+ passed$/;
const cleared = (ctx: Ctx): string[] => ctx.lines.map(l => l.replace(/^\S+ /, '')).filter(l => / cleared/.test(l));

const untilReason = (ctx: Ctx, reason: string, withinMs: number): Promise<Both> =>
	until(ctx, `/healthz degraded ${reason}`, b => b.healthz.body.state === 'degraded' && b.healthz.body.reason === reason, withinMs, 200);

// Steps until the n-th target check (phase 'before') has been made, then lets that attempt end.
const throughCheck = async (ctx: Ctx, n: number, withinMs: number): Promise<void> => {
	for (let waited = 0; beforeChecks(ctx).length < n; waited += 200) {
		if (waited > withinMs) throw new Error(`fewer than ${n} target checks within ${withinMs} ms (fake clock): ${beforeChecks(ctx).length}; log tail:\n${ctx.lines.slice(-10).join('\n')}`);
		await advance(200);
	}
	await advance(2_000);
};

describe('M3-AC22 one reason at a time; a reason ends with a success or when its deciding step passes (ADR-0003 A13 §6; fake timers)', () => {
	afterEach(async () => {
		await h.cleanup();
	});

	test('rp01 crash-loop → sync-auth: a later 403 from the target check replaces crash-loop', async () => {
		let auth = false;
		const ctx = await h.boot({ env: quiet, target: phase => (phase === 'before' && auth ? forbidden : true), script: name => (name === 'sync' ? kill : healthy(name)) });
		const loop = await untilReason(ctx, 'crash-loop', 120_000);
		auth = true;
		const replaced = await untilReason(ctx, 'sync-auth', 61_000 + 2_000);
		expect({ loop: view(loop), replaced: view(replaced), error: lastSyncOf(replaced)?.error }).toEqual({ loop: degradedWith('crash-loop'), replaced: degradedWith('sync-auth'), error: 'target:auth:403' });
	});

	test('rp02 e2ee-decrypt → crash-loop: one more crash leaving 5 in the 120 s window replaces the configuration reason; no "cleared" line', async () => {
		const ctx = await h.boot({
			env: quiet,
			script: (name, n) => {
				if (name === 'sync') return n <= 4 || n === 6 ? kill : healthy(name);
				if (name === 'e2ee decrypt') return { kind: 'exit', code: 1 };
				return healthy(name);
			},
		});
		const decrypt = await untilReason(ctx, 'e2ee-decrypt', 60_000);
		const loop = await untilReason(ctx, 'crash-loop', 61_000 + 2_000);
		expect({ decrypt: view(decrypt), loop: view(loop), error: lastSyncOf(loop)?.error, syncs: ctx.cli.starts('sync').length, cleared: cleared(ctx) })
			.toEqual({ decrypt: degradedWith('e2ee-decrypt'), loop: degradedWith('crash-loop'), error: 'crash:sync:SIGKILL', syncs: 6, cleared: [] });
	});

	test('rp03 sync-auth, then an unreachable target for three attempts: sync-auth and 503 throughout (the probe never ran); no "cleared" line', async () => {
		let n = 0;
		const ctx = await h.boot({ env: quiet, target: phase => (phase !== 'before' ? true : n++ === 0 ? forbidden : refused) });
		const first = await untilReason(ctx, 'sync-auth', 10_000);
		const seen: View[] = [];
		for (let k = 2; k <= 4; k++) {
			await throughCheck(ctx, k, 65_000);
			seen.push(view(await both(ctx)));
		}
		const last = await both(ctx);
		expect({ first: view(first), seen, error: lastSyncOf(last)?.error, cleared: cleared(ctx) })
			.toEqual({ first: degradedWith('sync-auth'), seen: [1, 2, 3].map(() => degradedWith('sync-auth')), error: 'target:unreachable:ECONNREFUSED', cleared: [] });
	});

	test('rp04 the disproved case: sync-auth, then the check passes and the sync fails → not degraded, 200 ready after the serve-back, one "cleared" line', async () => {
		let auth = false;
		const ctx = await h.boot({ env: quiet, target: phase => (phase === 'before' && auth ? forbidden : true), script: (name, n) => (name === 'sync' && n >= 2 ? noCompleted : healthy(name)) });
		await ctx.untilState('serving', 30_000);
		await advance(40_000);
		auth = true;
		void ctx.sup.strategy.requestSync('manual');
		const degraded = await untilReason(ctx, 'sync-auth', 10_000);
		const checks = beforeChecks(ctx).length;
		auth = false;
		await throughCheck(ctx, checks + 1, 65_000);
		const after = await until(ctx, 'ready after the serve-back', b => b.healthz.status === 200 && lastSyncOf(b)?.result === 'failed' && b.status.body.apiUp === true, 10_000, 100);
		const later: View[] = [];
		for (let k = 2; k <= 3; k++) {
			await throughCheck(ctx, checks + k, 65_000);
			later.push(view(await until(ctx, 'served back again', b => b.status.body.apiUp === true, 10_000, 100)));
		}
		const ready: View = { healthz: 200, state: 'ready', reason: undefined, statusState: 'ready', statusReason: undefined, statusHasReason: false };
		expect({ degraded: view(degraded), after: view(after), error: lastSyncOf(after)?.error, later, cleared: cleared(ctx) })
			.toEqual({ degraded: degradedWith('sync-auth'), after: ready, error: 'verdict:no-completed', later: [ready, ready], cleared: [expect.stringMatching(clearedLine)] });
		expect(cleared(ctx)[0]).toMatch(/^degraded \(sync-auth\) cleared: /);
	});

	test.each([
		{ reason: 'e2ee-decrypt', line: false },
		{ reason: 'e2ee-password', line: true },
	])('rp05 $reason cleared: a decrypt that exits 0, then a server start crash (1 in the window) → not degraded, no reason, one "cleared" line; then ready', async ({ reason, line }) => {
		const ctx = await h.boot({
			env: quiet,
			script: (name, n) => {
				if (name === 'sync') return { kind: 'exit', code: 0, output: line ? [...syncCompleted, passwordLine] : syncCompleted };
				if (name === 'e2ee decrypt') return { kind: 'exit', code: n === 1 ? 1 : 0 };
				if (name === 'server start' && n === 1) return { kind: 'exit', code: 1, afterMs: 100 };
				return healthy(name);
			},
		});
		const degraded = await untilReason(ctx, reason, 10_000);
		const crashed = await until(ctx, 'the attempt that decrypted and then crashed', b => lastSyncOf(b)?.error === 'crash:server:exit-1', 65_000, 200);
		const ready = await until(ctx, 'ready', b => b.healthz.status === 200, 70_000, 200);
		expect({ degraded: view(degraded), crashed: view(crashed), ready: { state: view(ready).state, hasReason: view(ready).statusHasReason }, cleared: cleared(ctx) }).toEqual({
			degraded: degradedWith(reason),
			crashed: { healthz: 503, state: 'starting', reason: undefined, statusState: 'starting', statusReason: undefined, statusHasReason: false },
			ready: { state: 'ready', hasReason: false },
			cleared: [expect.stringMatching(clearedLine)],
		});
		expect(cleared(ctx)[0].startsWith(`degraded (${reason}) cleared: `)).toBe(true);
	});

	test('rp06 cleared, but the window still holds 5 crashes: sync-auth, then the check passes and the sync crashes → crash-loop, one "cleared" line', async () => {
		let auth = false;
		const ctx = await h.boot({ env: quiet, target: phase => (phase === 'before' && auth ? forbidden : true), script: (name, n) => (name === 'sync' && n <= 5 ? kill : healthy(name)) });
		// Four crashes (1, 2, 4 s backoff), then the fifth attempt's check answers 403.
		for (let i = 0; i < 400 && ctx.cli.starts('sync').length < 4; i++) await advance(50);
		for (let i = 0; i < 40 && ctx.cli.processes.some(p => p.name === 'sync' && p.running); i++) await advance(50);
		auth = true;
		const auth403 = await untilReason(ctx, 'sync-auth', 20_000);
		auth = false;
		const loop = await untilReason(ctx, 'crash-loop', 61_000 + 2_000);
		expect({ auth403: view(auth403), loop: view(loop), syncs: ctx.cli.starts('sync').length, cleared: cleared(ctx) })
			.toEqual({ auth403: degradedWith('sync-auth'), loop: degradedWith('crash-loop'), syncs: 5, cleared: [expect.stringMatching(clearedLine)] });
		expect(cleared(ctx)[0]).toMatch(/^degraded \(sync-auth\) cleared: /);
	});

	test('rp07 NEG crash-loop followed only by non-crash failures (target down, then sync verdicts) stays crash-loop; no "cleared" line', async () => {
		let down = false;
		const ctx = await h.boot({ env: quiet, target: phase => (phase === 'before' && down ? refused : true), script: (name, n) => (name === 'sync' ? (n <= 5 ? kill : noCompleted) : healthy(name)) });
		await untilReason(ctx, 'crash-loop', 120_000);
		down = true;
		const checks = beforeChecks(ctx).length;
		const seen: { view: View; error: unknown }[] = [];
		for (let k = 1; k <= 4; k++) {
			if (k === 3) down = false;
			await throughCheck(ctx, checks + k, 65_000);
			const b = await both(ctx);
			seen.push({ view: view(b), error: lastSyncOf(b)?.error });
		}
		expect({ seen, cleared: cleared(ctx) }).toEqual({
			seen: [
				{ view: degradedWith('crash-loop'), error: 'target:unreachable:ECONNREFUSED' },
				{ view: degradedWith('crash-loop'), error: 'target:unreachable:ECONNREFUSED' },
				{ view: degradedWith('crash-loop'), error: 'verdict:no-completed' },
				{ view: degradedWith('crash-loop'), error: 'verdict:no-completed' },
			],
			cleared: [],
		});
	});

	test('rp08 NEG crash-loop after the first success with successful serve-backs stays crash-loop over four more attempts (a serve-back is not a success)', async () => {
		const ctx = await h.boot({ env: quiet, script: (name, n) => (name === 'sync' && n >= 2 ? kill : healthy(name)) });
		await ctx.untilState('serving', 30_000);
		await advance(40_000);
		void ctx.sup.strategy.requestSync('manual');
		await untilReason(ctx, 'crash-loop', 60_000);
		const checks = beforeChecks(ctx).length;
		const seen: { view: View; apiUp: unknown }[] = [];
		for (let k = 1; k <= 4; k++) {
			await throughCheck(ctx, checks + k, 65_000);
			const b = await both(ctx);
			seen.push({ view: view(b), apiUp: b.status.body.apiUp });
		}
		expect(seen).toEqual([1, 2, 3, 4].map(() => ({ view: degradedWith('crash-loop'), apiUp: true })));
	});
});
