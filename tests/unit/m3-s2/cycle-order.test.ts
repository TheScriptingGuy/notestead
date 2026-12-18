// M3-AC3, the order of one cycle (docs/backlog/M3.md §M3-S2; docs/test-plans/M3-S2.md; ADR-0003 Decision 2, A2):
//   1 take the mutex · [A2: target check] · 2 drain in-flight Data API calls (bounded) · 3 stop `server start` ·
//   4 `joplin sync` · 5 `joplin e2ee decrypt --force` · 6 `server start --quiet` with a new token · 7 wait for /ping ·
//   8 release the mutex.
// Unit layer: the real supervisor under fake timers, the scripted FakeCli, Data API calls through strategy.withApi.
//   o01 control: the full order 1–8 with an in-flight call, a call made during the drain and one made during the sync.
//   o02 NEG: the target check fails → `server start` is never stopped, no CLI child starts, the queued call runs on the
//       old server with the old token, the state stays `serving`, and the next check waits out the backoff.
//   o03 every cycle's server runs with a fresh token, imported on stdin, never in argv (ADR-0008).
//   o04 the drain is bounded: an in-flight call that never ends doesn't hold the cycle past CYCLE_QUEUE_TIMEOUT.
import { afterEach, describe, expect, test } from '@jest/globals';
import { advance, healthy, makeHarness, syncCompleted } from './support/harness.ts';
import type { Api, Behaviour, Ctx } from './support/harness.ts';

const h = makeHarness('m3s2-order');

// sync 6 s and decrypt 5 s, as on the Pi (spike S3), for every start.
const timed = (name: string): Behaviour => {
	if (name === 'sync') return { kind: 'exit', code: 0, afterMs: 6_000, output: syncCompleted };
	if (name === 'e2ee decrypt') return { kind: 'exit', code: 0, afterMs: 5_000 };
	return healthy(name);
};

const deferred = (): { promise: Promise<void>; resolve: () => void } => {
	let resolve: () => void = () => {};
	const promise = new Promise<void>(r => {
		resolve = r;
	});
	return { promise, resolve };
};

interface Call {
	startedAt?: number;
	endedAt?: number;
	token?: string;
	serverRunning?: boolean;
	serverPid?: number;
}

// A Data API call: records when its function ran, with which token, and whether a server was running then.
const call = (ctx: Ctx, rec: Call, hold?: Promise<void>): Promise<string> => ctx.withApi(async (api: Api) => {
	rec.startedAt = Date.now();
	rec.token = api.token;
	rec.serverRunning = ctx.cli.serving();
	rec.serverPid = ctx.cli.currentServer()?.pid;
	if (hold) await hold;
	rec.endedAt = Date.now();
	return api.token;
});

describe('M3-AC3 cycle order (fake timers, scripted CLI)', () => {
	afterEach(async () => {
		await h.cleanup();
	});

	test('o01 control: a cycle runs strictly 1 mutex → check → 2 drain → 3 stop → 4 sync → 5 decrypt → 6 server start (new token) → 7 /ping → 8 release', async () => {
		const ctx = await h.boot({ script: timed });
		await ctx.untilState('serving', 60_000);
		await advance(40_000);
		const oldServer = ctx.cli.currentServer();
		const oldToken = ctx.serverTokens().pop();

		// An in-flight call, held by the test until it releases it.
		const inflight: Call = {};
		const hold = deferred();
		const inflightDone = call(ctx, inflight, hold.promise);
		await advance(0);
		expect(inflight.startedAt).toBeDefined();

		const m = ctx.mark();
		const trigger = Date.now();
		const checksBefore = ctx.checks.length;
		void ctx.sup.strategy.requestSync('manual');
		await advance(0);
		// 1: the mutex is taken. A call made now, while the old server still runs (the drain waits for `inflight`), queues.
		const duringDrain: Call = {};
		const duringDrainDone = call(ctx, duringDrain);
		await advance(3_000);
		expect(oldServer?.signals).toEqual([]);
		expect(duringDrain.startedAt).toBeUndefined();
		// 2: the drain waits for the in-flight call; 3 follows it.
		const released = Date.now();
		hold.resolve();
		await inflightDone;
		await advance(1_000);
		expect(oldServer?.signals.map(s => s.signal)).toEqual(['SIGTERM']);
		const sigterm = oldServer?.signals[0]?.t ?? Number.NaN;
		expect(sigterm).toBeGreaterThanOrEqual(released);
		// A call made during the sync queues as well.
		const duringSync: Call = {};
		const duringSyncDone = call(ctx, duringSync);
		await advance(20_000);
		await Promise.all([duringDrainDone, duringSyncDone]);

		// The target check (A2) came after the trigger and before the drain ended.
		const check = ctx.checks.slice(checksBefore).find(c => c.phase === 'before');
		expect(check).toBeDefined();
		expect(check?.t ?? Number.NaN).toBeGreaterThanOrEqual(trigger);
		expect(check?.t ?? Number.NaN).toBeLessThan(released);

		// 3-6, in this order and nothing else: the CLI events of the cycle. The new token's `config --import` (6) is the
		// only other command; it runs after the old server has exited and before the new one starts.
		const all = ctx.cli.events.slice(m).map(e => `${e.kind} ${e.name}`);
		expect(all.filter(e => !e.endsWith(' config'))).toEqual([
			'signal server start', 'exit server start',
			'start sync', 'exit sync',
			'start e2ee decrypt', 'exit e2ee decrypt',
			'start server start',
		]);
		const importAt = all.indexOf('start config');
		expect({ imports: all.filter(e => e === 'start config').length, afterOldExit: importAt > all.indexOf('exit server start'), beforeNewStart: importAt < all.indexOf('start server start') })
			.toEqual({ imports: 1, afterOldExit: true, beforeNewStart: true });
		// 6: the new server runs with a new token; 7, 8: the queued calls ran only once it answered, on it, with that token.
		const newServer = ctx.cli.currentServer();
		const newToken = ctx.serverTokens().pop();
		expect(newServer?.pid).not.toBe(oldServer?.pid);
		expect(newToken).toBeDefined();
		expect(newToken).not.toBe(oldToken);
		const newStart = ctx.startsSince(m).find(e => e.name === 'server start')?.t ?? Number.NaN;
		for (const c of [duringDrain, duringSync]) {
			expect({ ranAfterNewStart: (c.startedAt ?? Number.NaN) >= newStart, serverRunning: c.serverRunning, serverPid: c.serverPid, token: c.token })
				.toEqual({ ranAfterNewStart: true, serverRunning: true, serverPid: newServer?.pid, token: newToken });
		}
		// The in-flight call ran on the old server with the old token.
		expect({ token: inflight.token, serverPid: inflight.serverPid }).toEqual({ token: oldToken, serverPid: oldServer?.pid });
		expect(ctx.state()).toBe('serving');
		expect(ctx.exits).toEqual([]);
	});

	test('o02 NEG (A2): the target check fails → `server start` is never stopped, no CLI child starts, the queued call runs on the old server, state `serving`, backoff before the next check', async () => {
		let targetUp = true;
		const ctx = await h.boot({ script: timed, target: phase => phase !== 'before' || targetUp });
		await ctx.untilState('serving', 60_000);
		await advance(40_000);
		const oldServer = ctx.cli.currentServer();
		const oldToken = ctx.serverTokens().pop();
		targetUp = false;
		const m = ctx.mark();
		const checksBefore = ctx.checks.length;
		void ctx.sup.strategy.requestSync('manual');
		const queued: Call = {};
		const queuedDone = call(ctx, queued);
		await advance(500);
		await queuedDone;
		// The mutex was released: the call ran at once on the old, still running server with its token.
		expect({ serverRunning: queued.serverRunning, serverPid: queued.serverPid, token: queued.token }).toEqual({ serverRunning: true, serverPid: oldServer?.pid, token: oldToken });
		await advance(10_000);
		expect(oldServer?.signals).toEqual([]);
		expect(oldServer?.running).toBe(true);
		expect(ctx.startsSince(m)).toEqual([]);
		expect(ctx.state()).toBe('serving');
		const before = ctx.checks.slice(checksBefore).filter(c => c.phase === 'before');
		expect(before.length).toBeGreaterThanOrEqual(2);
		expect(before[1].t - before[0].t).toBeGreaterThanOrEqual(1_000);
		expect(before.map(c => c.state).filter(s => s !== 'serving')).toEqual([]);
	});

	test('o03 every cycle starts its server with a fresh token imported on stdin (`config --import`), never in argv', async () => {
		const ctx = await h.boot();
		await ctx.untilState('serving', 30_000);
		for (let i = 0; i < 3; i++) {
			await advance(40_000);
			const done = ctx.sup.strategy.requestSync('manual');
			await advance(5_000);
			await done;
		}
		const tokens = ctx.serverTokens();
		expect(tokens.length).toBe(4);
		expect(tokens.every(t => /^[0-9a-f]{64}$/.test(t))).toBe(true);
		expect(new Set(tokens).size).toBe(tokens.length);
		const argv = ctx.cli.processes.flatMap(p => p.command).join(' ');
		expect(tokens.filter(t => argv.includes(t))).toEqual([]);
	});

	test('o04 the drain is bounded: an in-flight call that never ends doesn\'t hold the cycle past CYCLE_QUEUE_TIMEOUT (60 s)', async () => {
		const ctx = await h.boot();
		await ctx.untilState('serving', 30_000);
		await advance(40_000);
		const oldServer = ctx.cli.currentServer();
		const stuck: Call = {};
		void call(ctx, stuck, new Promise<void>(() => {}));
		await advance(0);
		expect(stuck.startedAt).toBeDefined();
		const trigger = Date.now();
		void ctx.sup.strategy.requestSync('manual');
		await advance(61_000);
		const sigterm = oldServer?.signals[0]?.t;
		expect(sigterm).toBeDefined();
		expect((sigterm ?? Number.NaN) - trigger).toBeLessThanOrEqual(60_000);
		await advance(10_000);
		expect(ctx.state()).toBe('serving');
	});
});
