// M4-S6 in the supervisor (docs/test-plans/M4-S6.md; M4-AC14, M4-AC20; ADR-0004 Decision 3, Decision 4, gate 1 amendment, R-M4 §2,
// §4; ADR-0003 A2 spacing, A6 §4, A13 §3). The real supervisor under fake timers with the scripted CLI and a stub Data API; MCP over
// real HTTP at the health server's /mcp (tests/unit/m4-s6/support.ts).
//   sv01 sync_status over MCP equals GET /status at the same (fake) moment: every field, `cycle` included, same names and values.
//   sv02 sync_now {wait:true} on a serving supervisor runs one cycle and answers {state:'done', cycle:1, …} = /status.lastSync of that
//        cycle (startedAt, finishedAt, result, cycle); /status.cycle went 0 → 1.
//   sv03 NEG two concurrent sync_now {wait:true} produce ONE cycle: both answer the same cycle N, /status.cycle grew by exactly 1, one
//        `sync` child.
//   sv04 gate 1: MCP_SYNC_WAIT_MAX=2 and a 60 s sync: sync_now {wait:true} answers {state:'running', cycle:N} at 2 s (fake), the cycle
//        goes on and /status later reports cycle N done (lastSync.cycle N, ok); NEG no second cycle: one `sync` child, /status.cycle
//        still N, and nothing pending (nextSyncAt is the timer's, an hour away). Default (unset): the answer comes at 90 s.
//   sv05 a cycle that FAILS (the target check refuses) still answers {state:'done', cycle:N, result:'failed', error:<label>} when that
//        attempt ends, long before the cap (the M4-S2 ac22-01 lesson: strategy.requestSync settles only on a success).
//   sv06 sync_now goes through the scheduler (A2's 30 s spacing, the login budget): a second sync_now 1 s after a cycle started gets a
//        cycle that starts >= 30 s after the first one's start.
//   sv07 MCP_SYNC_WAIT_MAX: whole seconds 1-90; `0`, `91`, `1.5`, `2s`, `x`, empty, ` 5`, `+5`, `-1`, `1e1` exit 64 before any CLI start,
//        the line naming MCP_SYNC_WAIT_MAX and never the value. Control: `1` and `90` serve.
//   sv08 M4-AC14 bullet 3: a write tool's result carries {synced:false, next_sync_eta}; next_sync_eta = when the write's debounced cycle
//        is due (call time + WRITE_DEBOUNCE here); that cycle starts then (not before), and /status.cycle grows by 1.
//   sv09 M4-AC20: while a cycle has the Data API down (a sync that never ends), initialize, ping, tools/list, sync_status and
//        sync_now {wait:false} answer without the fake clock moving (no withApi wait), sync_now naming the running cycle; tools/list
//        equals its answer before the cycle. Control: a read tool sent at the same moment is still waiting.
import { afterEach, describe, expect, jest, test } from '@jest/globals';
import { healthy, syncCompleted } from '../m3-s2/support/harness.ts';
import type { Behaviour } from '../m3-s2/support/harness.ts';
import { syncItems, syncWaitMaxRefused } from '../../support/m4s6SyncTools.ts';
import { advance, answerOf, bootMcp, initializeParams, lastSyncOf, makeMcpHarness, mcpCall, sendMcp, statusNow, toolCall, untilStatus } from './support.ts';
import { newToken } from '../m4-s1a/support.ts';

jest.setTimeout(120_000);

const g = makeMcpHarness('m4s6-sup');
const slowSync = (ms: number): Behaviour => ({ kind: 'exit', code: 0, afterMs: ms, output: syncCompleted });
// The n-th `sync` (n >= 2: the cycles; 1 is the initial sync) takes `ms`.
const cyclesTake = (ms: number) => (name: string, n: number): Behaviour => (name === 'sync' && n >= 2 ? slowSync(ms) : healthy(name));
const syncStartsSince = (m: { ctx: { cli: { events: { kind: string; name: string }[] } } }, mark: number): number => m.ctx.cli.events.slice(mark).filter(e => e.kind === 'start' && e.name === 'sync').length;
const iso = (t: number): string => new Date(t).toISOString();

describe('M4-S6 sync_now and sync_status in the supervisor (unit, fake timers, scripted CLI)', () => {
	afterEach(async () => {
		await g.cleanup();
	});

	test('sv01 sync_status over MCP equals GET /status at the same moment, cycle included', async () => {
		const m = await bootMcp(g);
		const a = await toolCall(m, 'sync_status');
		const status = await statusNow(m);
		expect({ rpcError: a.error?.message ?? null, isError: a.result?.isError === true, body: a.body }).toEqual({ rpcError: null, isError: false, body: status });
		expect({ cycle: status.cycle, lastSyncCycle: lastSyncOf(status)?.cycle }).toEqual({ cycle: 0, lastSyncCycle: 0 });
	});

	test('sv02 sync_now {wait:true} runs one cycle and answers state done with that cycle\'s /status.lastSync and cycle 1', async () => {
		const m = await bootMcp(g, { script: cyclesTake(5_000) });
		const before = await statusNow(m);
		const mark = m.ctx.cli.events.length;
		const a = await toolCall(m, 'sync_now', { wait: true }, 60_000);
		const after = await statusNow(m);
		expect({ before: before.cycle, rpcError: a.error?.message ?? null, isError: a.result?.isError === true, body: a.body, after: after.cycle, syncs: syncStartsSince(m, mark) })
			.toEqual({ before: 0, rpcError: null, isError: false, body: { state: 'done', ...lastSyncOf(after) }, after: 1, syncs: 1 });
		expect({ result: lastSyncOf(after)?.result, cycle: lastSyncOf(after)?.cycle, tookAtLeastTheSync: a.fakeMs >= 5_000 }).toEqual({ result: 'ok', cycle: 1, tookAtLeastTheSync: true });
	});

	test('sv03 NEG two concurrent sync_now calls produce one cycle: the same cycle number, the counter +1, one sync child', async () => {
		const m = await bootMcp(g, { script: cyclesTake(10_000) });
		const mark = m.ctx.cli.events.length;
		const first = sendMcp(m, 'tools/call', { name: 'sync_now', arguments: { wait: true } });
		const second = sendMcp(m, 'tools/call', { name: 'sync_now', arguments: { wait: true } });
		const [a, b] = [await answerOf(first, 60_000), await answerOf(second, 60_000)];
		const after = await statusNow(m);
		expect({ states: [a.body.state, b.body.state], cycles: [a.body.cycle, b.body.cycle], counter: after.cycle, syncs: syncStartsSince(m, mark) })
			.toEqual({ states: ['done', 'done'], cycles: [1, 1], counter: 1, syncs: 1 });
	});

	for (const [label, env, capMs] of [['MCP_SYNC_WAIT_MAX=2', { MCP_SYNC_WAIT_MAX: '2' }, 2_000], ['unset (default 90)', {}, 90_000]] as const) {
		test(`sv04 gate 1 (${label}): a slow cycle → {state:'running', cycle:N} at the cap; the cycle goes on and is reported done; NEG no second cycle`, async () => {
			const m = await bootMcp(g, { env, script: cyclesTake(capMs + 60_000) });
			const mark = m.ctx.cli.events.length;
			const a = await toolCall(m, 'sync_now', { wait: true }, capMs + 5_000, 100);
			const during = await statusNow(m);
			expect({ rpcError: a.error?.message ?? null, body: a.body, atCap: a.fakeMs >= capMs && a.fakeMs <= capMs + 1_000, counter: during.cycle, runningLastSync: lastSyncOf(during)?.cycle })
				.toEqual({ rpcError: null, body: { state: 'running', cycle: 1 }, atCap: true, counter: 1, runningLastSync: 0 });
			const done = await untilStatus(m, 'cycle 1 reported done in /status', b => lastSyncOf(b)?.cycle === 1, 120_000, 500);
			// NEG: the cap neither restarted nor re-requested a cycle.
			expect({ counter: done.cycle, result: lastSyncOf(done)?.result, syncs: syncStartsSince(m, mark), nothingPending: Date.parse(String(done.nextSyncAt)) - Date.now() > 30 * 60_000 })
				.toEqual({ counter: 1, result: 'ok', syncs: 1, nothingPending: true });
		});
	}

	test('sv05 a failing cycle (the target check refuses) answers state done, result failed, with its label, before the cap', async () => {
		let targetUp = true;
		const m = await bootMcp(g, { target: phase => phase !== 'before' || targetUp });
		targetUp = false;
		const a = await toolCall(m, 'sync_now', { wait: true }, 95_000, 100);
		expect({ rpcError: a.error?.message ?? null, isError: a.result?.isError === true, state: a.body.state, cycle: a.body.cycle, result: a.body.result, label: String(a.body.error ?? ''), beforeCap: a.fakeMs < 10_000 })
			.toEqual({ rpcError: null, isError: false, state: 'done', cycle: 1, result: 'failed', label: expect.stringMatching(/^target:/), beforeCap: true });
	});

	test('sv06 sync_now goes through the scheduler: a second one 1 s after a cycle started gets a cycle starting >= 30 s after it (A2)', async () => {
		const m = await bootMcp(g, { script: cyclesTake(2_000) });
		const first = await toolCall(m, 'sync_now', { wait: true }, 30_000);
		await advance(1_000);
		const second = await toolCall(m, 'sync_now', { wait: true }, 90_000, 100);
		const gap = Date.parse(String(second.body.startedAt)) - Date.parse(String(first.body.startedAt));
		expect({ first: [first.body.state, first.body.cycle], second: [second.body.state, second.body.cycle], spaced: gap >= 30_000 }).toEqual({ first: ['done', 1], second: ['done', 2], spaced: true });
	});

	test('sv07 MCP_SYNC_WAIT_MAX: whole seconds 1-90; anything else exits 64 naming it, before any CLI start; control: 1 and 90 serve', async () => {
		const refused: Record<string, unknown>[] = [];
		for (const value of syncWaitMaxRefused) {
			const r = await g.h.bootRefused({ ...{ SYNC_INTERVAL: '3600', WRITE_DEBOUNCE: '3600' }, MCP_SYNC_WAIT_MAX: value }, undefined, { mcp_token: `${newToken()}\n` });
			refused.push({ value, exits: r.exits, cliStarts: r.cliStarts, named: r.lines.some(l => l.includes('MCP_SYNC_WAIT_MAX')), echoed: value.trim() !== '' && r.lines.some(l => l.includes(`MCP_SYNC_WAIT_MAX=${value}`) || l.includes(`"${value}"`)) });
			await g.cleanup();
		}
		expect(refused).toEqual(syncWaitMaxRefused.map(value => ({ value, exits: [64], cliStarts: 0, named: true, echoed: false })));
		for (const value of ['1', '90']) {
			const m = await bootMcp(g, { env: { MCP_SYNC_WAIT_MAX: value } });
			expect({ value, state: m.ctx.state() }).toEqual({ value, state: 'serving' });
			await g.cleanup();
		}
	});

	test('sv08 a write result carries synced:false and next_sync_eta = when its debounced cycle is due; that cycle starts then and the counter grows by 1', async () => {
		const m = await bootMcp(g, { env: { MCP_PASSTHROUGH: 'false', WRITE_DEBOUNCE: '5' } });
		m.b.stub.respond(req => (req.method === 'POST' && req.path === '/folders'
			? { status: 200, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: 'f6000000000000000000000000000008', title: 'M4-S6 sv08', parent_id: '' }) }
			: undefined));
		const calledAt = Date.now();
		const a = await toolCall(m, 'create_notebook', { title: 'M4-S6 sv08' });
		const items = syncItems(a.result?.content);
		const due = calledAt + 5_000;
		expect({ rpcError: a.error?.message ?? null, isError: a.result?.isError === true, items }).toEqual({ rpcError: null, isError: false, items: [{ synced: false, next_sync_eta: iso(due) }] });
		const early = await untilStatus(m, 'just before the debounce is due', () => Date.now() >= due - 200, 10_000, 100);
		const started = await untilStatus(m, 'the debounced cycle started', b => b.cycle === 1, 10_000, 50);
		const done = await untilStatus(m, 'the debounced cycle done', b => lastSyncOf(b)?.cycle === 1, 60_000, 100);
		expect({ before: early.cycle, after: started.cycle, startedAtDue: Math.abs(Date.parse(String(lastSyncOf(done)?.startedAt)) - due) <= 250, result: lastSyncOf(done)?.result })
			.toEqual({ before: 0, after: 1, startedAtDue: true, result: 'ok' });
	});

	test('sv09 M4-AC20: during a cycle, initialize, ping, tools/list, sync_status and sync_now {wait:false} answer at once; tools/list unchanged; control: a read waits', async () => {
		const m = await bootMcp(g, { env: { CYCLE_QUEUE_TIMEOUT: '90' }, script: (name, n) => (name === 'sync' && n >= 2 ? { kind: 'hang' } : healthy(name)) });
		const listBefore = await mcpCall(m, 'tools/list');
		void m.ctx.sup.strategy.requestSync('manual');
		await untilStatus(m, 'the Data API down in the cycle', b => b.apiUp === false, 10_000, 50);
		const read = sendMcp(m, 'tools/call', { name: 'read_note', arguments: { id: 'e6000000000000000000000000000009' } });
		const quick = [
			await mcpCall(m, 'initialize', initializeParams),
			await mcpCall(m, 'ping'),
			await mcpCall(m, 'tools/list'),
			await toolCall(m, 'sync_status'),
			await toolCall(m, 'sync_now', { wait: false }),
		];
		const still = await statusNow(m);
		let readSettled = false;
		// The held call ends when the harness shuts the supervisor down (its socket then closes): either way it is settled, never unhandled.
		void read.answer.then(() => {
			readSettled = true;
		}, () => {
			readSettled = true;
		});
		await advance(0);
		expect({
			answered: quick.map(a => ({ status: a.status, rpcError: a.error?.message ?? null, fakeMs: a.fakeMs })),
			toolsUnchanged: JSON.stringify(quick[2].result?.tools ?? null) === JSON.stringify(listBefore.result?.tools ?? null),
			syncStatusApiUp: quick[3].body.apiUp,
			syncNow: quick[4].body,
			apiStillDown: still.apiUp,
			readWaiting: !readSettled,
		}).toEqual({
			answered: quick.map(() => ({ status: 200, rpcError: null, fakeMs: 0 })),
			toolsUnchanged: true,
			syncStatusApiUp: false,
			syncNow: { state: 'running', cycle: 1 },
			apiStillDown: false,
			readWaiting: true,
		});
	});
});
