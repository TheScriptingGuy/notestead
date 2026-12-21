// ADR-0003 A8 §1, serve-only recovery (docs/test-plans/M3-S2.md; docs/backlog/M3.md M3-AC20): after the first success,
// an attempt that fails or crashes (its target check included) and leaves no `server start` running, without having
// started one itself, serves back before its backoff: decrypt only if a decrypt is pending, `config --import` unless an
// unused token is already imported, `server start`, /ping. No sync, no probe; the result stays failed.
// The real supervisor under fake timers with the scripted FakeCli.
//   h13   the outage keeps its original `since` across the failed attempt (/status.outageSince equals it) while the
//         serve-only attempt runs; then 200 ready with lastSync unchanged, apiUp true, outageSince absent.
//   h14   a serve-only server that crashes every time: degraded after the 5th crash in 120 s, then ≤ 1 attempt per 60 s,
//         each with one `server start` and never a `sync`. Amended 2026-12-21 (M3-S5 dispute D1, ADR-0003 A13 §6): once the
//         server is healthy with the target still down, the serve-back brings the Data API back (apiUp true) but is not a
//         success, so the state stays degraded crash-loop; when the target is up again, the next attempt succeeds → ready.
//         (Before A13 this step expected `serving` from the serve-back alone.)
//   sb05b NEG: in the initial attempt a failing check starts no server; /healthz stays 503 starting.
import { afterEach, describe, expect, test } from '@jest/globals';
import { advance, healthy, makeHarness, slackMs } from './support/harness.ts';
import type { Behaviour, Ctx } from './support/harness.ts';

const h = makeHarness('m3s2-serveonly');
const quiet = { SYNC_INTERVAL: '86400' };
const iso = (t: number): string => new Date(t).toISOString();

// After serving: wait 40 s, request a cycle; returns the time the old server got SIGTERM (the outage's start).
const startCycle = async (ctx: Ctx): Promise<number> => {
	await advance(40_000);
	const server = ctx.cli.currentServer();
	void ctx.sup.strategy.requestSync('manual');
	await advance(0);
	const t = server?.signals[0]?.t;
	if (t === undefined) throw new Error(`the requested cycle did not stop the server; log tail:\n${ctx.lines.slice(-10).join('\n')}`);
	return t;
};

const namesSince = (ctx: Ctx, from: number): string[] => ctx.cli.events.slice(from).filter(e => e.kind === 'start').map(e => e.name);

describe('A8 §1 serve-only recovery (fake timers, scripted CLI)', () => {
	afterEach(async () => {
		await h.cleanup();
	});

	test('h13 a serve-only attempt after a crashed serve-back: /healthz stays 200 syncing with the original since (outageSince equal) until /ping, then ready with lastSync unchanged', async () => {
		let targetUp = true;
		const ctx = await h.boot({
			env: quiet,
			target: phase => phase !== 'before' || targetUp,
			script: (name, n): Behaviour => {
				if (name === 'sync' && n === 2) return { kind: 'exit', code: 1, afterMs: 3_000 };
				if (name === 'server start' && n === 2) return { kind: 'exit', code: 1, afterMs: 200 };
				// The serve-only attempt's import takes 2 s, so the test can look inside that attempt.
				if (name === 'config' && n === 3) return { kind: 'exit', code: 0, afterMs: 2_000 };
				return healthy(name);
			},
		});
		await ctx.untilState('serving', 30_000);
		const lastSync = (await ctx.healthz()).body.lastSync;
		const since = await startCycle(ctx);
		targetUp = false;
		const syncing = { status: 200, body: { state: 'syncing', lastSync, since: iso(since) } };
		// Inside the backoff after the crashed serve-back server (crash at ~3.2 s, next attempt at ~4.2 s).
		await advance(3_600);
		expect(ctx.cli.starts('server start')).toHaveLength(2);
		const r1 = await ctx.healthz();
		expect({ status: r1.status, body: r1.body }).toEqual(syncing);
		expect((await ctx.status()).body.outageSince).toBe(iso(since));
		// Inside the serve-only attempt: its check failed, its import runs.
		const checksBefore = ctx.checks.length;
		await advance(1_600);
		expect(ctx.checks.length).toBe(checksBefore + 1);
		expect(ctx.cli.starts('config').length).toBe(3);
		const r2 = await ctx.healthz();
		expect({ status: r2.status, body: r2.body, serving: ctx.cli.serving() }).toEqual({ ...syncing, serving: false });
		expect((await ctx.status()).body.outageSince).toBe(iso(since));
		// Import done → server start → /ping: ready.
		await advance(2_000 + slackMs);
		expect({ serving: ctx.cli.serving(), state: ctx.state(), syncs: ctx.cli.starts('sync').length }).toEqual({ serving: true, state: 'serving', syncs: 2 });
		const r3 = await ctx.healthz();
		expect({ status: r3.status, body: r3.body }).toEqual({ status: 200, body: { state: 'ready', lastSync } });
		const st = await ctx.status();
		expect({ apiUp: st.body.apiUp, hasOutageSince: 'outageSince' in st.body }).toEqual({ apiUp: true, hasOutageSince: false });
	});

	test('h14 a serve-only server that crashes every time: degraded after the 5th crash in 120 s, then ≤ 1 attempt per 60 s with one server start and no sync; a healthy serve-back keeps crash-loop (A13 §6); ready once an attempt succeeds', async () => {
		let targetUp = true;
		let serverHealthy = false;
		const ctx = await h.boot({
			env: quiet,
			target: phase => phase !== 'before' || targetUp,
			script: (name, n): Behaviour => {
				if (name === 'sync' && n === 2) return { kind: 'exit', code: 1, afterMs: 3_000 };
				if (name === 'server start' && n >= 2 && !serverHealthy) return { kind: 'exit', code: 1, afterMs: 200 };
				return healthy(name);
			},
		});
		await ctx.untilState('serving', 30_000);
		await startCycle(ctx);
		targetUp = false;
		// Crashes: the sync (1), the serve-back server (2), then one server per serve-only attempt (backoff 1, 2, 4 s).
		const degradedAt = await ctx.untilState('degraded', 120_000);
		const crashedServers = ctx.cli.events.filter(e => e.kind === 'exit' && e.name === 'server start' && e.code === 1);
		expect(crashedServers.length).toBeGreaterThanOrEqual(4);
		// In degraded, for 5 min: each attempt starts exactly one server (preceded by its import), never a sync.
		const mark = ctx.cli.events.length;
		await advance(300_000);
		const starts = ctx.cli.events.slice(mark).filter(e => e.kind === 'start' && e.name === 'server start').map(e => e.t);
		expect(starts.length).toBeGreaterThanOrEqual(4);
		expect(starts.length).toBeLessThanOrEqual(6);
		expect(starts.slice(1).map((t, i) => t - starts[i]).filter(gap => gap < 60_000 - slackMs)).toEqual([]);
		expect(ctx.cli.events.slice(mark).filter(e => e.kind === 'start' && e.name === 'sync')).toEqual([]);
		expect(ctx.state()).toBe('degraded');
		expect(degradedAt).toBeGreaterThan(0);
		// The server is healthy again, the target still down: the next attempt serves back (the Data API answers), but a
		// serve-back is not a success (A8 §1), so crash-loop holds (A13 §6, M3-S5 dispute D1; rp08 is the M3-S5 twin).
		serverHealthy = true;
		const servedAt = Date.now();
		for (let i = 0; i < 1_300 && !(ctx.cli.serving() && ctx.cli.starts('server start').some(e => e.t > servedAt)); i++) await advance(50);
		await advance(1_000);
		const servedBack = await ctx.healthz();
		expect({ serving: ctx.cli.serving(), apiUp: (await ctx.status()).body.apiUp, state: ctx.state(), status: servedBack.status, body: servedBack.body, syncs: ctx.cli.starts('sync').length })
			.toEqual({ serving: true, apiUp: true, state: 'degraded', status: 503, body: { state: 'degraded', reason: 'crash-loop' }, syncs: 2 });
		// The target is up again: the next attempt (≤ 60 s) syncs and succeeds, which ends the crash loop.
		targetUp = true;
		await ctx.untilState('serving', 60_000 + slackMs);
		const ready = await ctx.healthz();
		expect({ serving: ctx.cli.serving(), syncs: ctx.cli.starts('sync').length, status: ready.status, state: ready.body.state, reason: ready.body.reason }).toEqual({ serving: true, syncs: 3, status: 200, state: 'ready', reason: undefined });
	});

	test('sb05b NEG: in the initial attempt a failing target check starts no server; /healthz stays 503 starting', async () => {
		const ctx = await h.boot({ env: quiet, target: () => false });
		const mark = 0;
		await advance(120_000);
		expect(ctx.checks.length).toBeGreaterThanOrEqual(5);
		expect(namesSince(ctx, mark).filter(n => n !== 'config')).toEqual([]);
		const r = await ctx.healthz();
		expect({ status: r.status, body: r.body }).toEqual({ status: 503, body: { state: 'starting' } });
	});
});
