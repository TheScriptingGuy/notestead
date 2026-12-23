// M4-AC2 rate limits at the library level (docs/test-plans/M4-S1a.md; ADR-0008 "Per-token rate limit (default 60 tool calls/min,
// 10 writes/min)"; ADR-0004 R-M4 §4). The limiter's clock is the server's `now` option.
//   rl01 calls: with callsPerMinute 3, three tools/call requests in a minute are answered (200) and the fourth gets HTTP 429 with a
//        Retry-After of whole seconds in [1, 60]; once the minute has passed the next call is answered again.
//   rl02 what counts (QA interpretation I4): only tools/call. initialize, tools/list, ping and notifications made between them are
//        never refused and don't use the allowance.
//   rl03 writes: with writesPerMinute 2, the third write-tool call in a minute gets 429 while a read-tool call in the same minute is
//        still answered.
//   rl04 a refused call never ran: it made no withApi call, so the write debounce is not armed (R-M4 §4: checks that refuse before
//        withApi arm nothing). Control: the accepted write calls each made one withApi call with { write: true }.
//   rl05 (ADR-0004 R-S1a §3) a call refused with 429 is not counted, and the minute slides: with callsPerMinute 3, calls at
//        +0, +1 and +2 s are answered, calls at +30 and +59 s get 429; at +60.5 s the +0 call has left the minute, so a call is
//        answered (were the 429s counted, the minute would hold +1, +2, +30 and +59 and it would be refused), and the next at
//        +60.6 s gets 429 again (+1, +2 and +60.5 fill the minute). At +61.5 s the +1 call has left too, so one more is answered.
//   rl06 (R-S1a §3 "in a JSON-RPC batch, each tools/call counts"; the SDK 1.32.2 transport accepts batches, VERIFY 2026-12-23)
//        with callsPerMinute 3: a batch of two tools/call is answered (both run) and uses two of the three; a second batch of two
//        no longer fits and gets 429 with neither run; a single call then fits (the refused batch was not counted) and the next
//        single call gets 429. A batch of tools/list and ping uses nothing. Writes in a batch count toward
//        writesPerMinute too: with writesPerMinute 1, a batch of two write calls gets 429.
import { afterEach, describe, expect, test } from '@jest/globals';
import { callTool, initializeParams, mcpHeaders, notification, post, rpc, startMcp } from './support.ts';
import type { McpUnderTest } from './support.ts';

const open: McpUnderTest[] = [];
const start = async (...args: Parameters<typeof startMcp>): Promise<McpUnderTest> => {
	const m = await startMcp(...args);
	open.push(m);
	return m;
};
const t0 = Date.parse('2026-12-23T12:00:00.000Z');

const retryAfter = (h: Record<string, unknown>): number | string => {
	const v = String(h['retry-after'] ?? '');
	return /^\d+$/.test(v) ? Number(v) : `not whole seconds: "${v}"`;
};

describe('M4-AC2 rate limits (library)', () => {
	afterEach(async () => {
		while (open.length) await open.pop()?.close();
	});

	test('rl01 the fourth tools/call in a minute → 429 with Retry-After in [1, 60]; after the minute, answered again', async () => {
		const m = await start({ tools: 'test', config: { callsPerMinute: 3, writesPerMinute: 3 } });
		m.setNow(t0);
		const statuses: number[] = [];
		for (let i = 0; i < 3; i++) statuses.push((await callTool(m, 'nst_read', { text: String(i) })).status);
		const limited = await callTool(m, 'nst_read', { text: 'over' });
		expect([...statuses, limited.status]).toEqual([200, 200, 200, 429]);
		const after = retryAfter(limited.headers);
		expect(typeof after === 'number' && after >= 1 && after <= 60 ? 'ok' : after).toBe('ok');
		m.setNow(t0 + 61_000);
		expect((await callTool(m, 'nst_read', { text: 'later' })).status).toBe(200);
	});

	test('rl02 only tools/call counts: initialize, tools/list, ping and notifications are never refused and use no allowance', async () => {
		const m = await start({ tools: 'test', config: { callsPerMinute: 2, writesPerMinute: 2 } });
		m.setNow(t0);
		const others: number[] = [];
		for (let i = 0; i < 5; i++) {
			others.push((await post(m, rpc('initialize', initializeParams), mcpHeaders(m.token))).status);
			others.push((await post(m, rpc('tools/list'), mcpHeaders(m.token))).status);
			others.push((await post(m, rpc('ping'), mcpHeaders(m.token))).status);
			others.push((await post(m, notification('notifications/initialized'), mcpHeaders(m.token))).status);
		}
		expect(others.every(s => s === 200 || s === 202)).toBe(true);
		const calls = [(await callTool(m, 'nst_read')).status, (await callTool(m, 'nst_read')).status, (await callTool(m, 'nst_read')).status];
		expect(calls).toEqual([200, 200, 429]);
	});

	test('rl03 the third write in a minute → 429 while a read in the same minute is still answered', async () => {
		const m = await start({ tools: 'test', config: { callsPerMinute: 60, writesPerMinute: 2 } });
		m.setNow(t0);
		const writes = [(await callTool(m, 'nst_write', { text: 'a' })).status, (await callTool(m, 'nst_write', { text: 'b' })).status];
		const third = await callTool(m, 'nst_write', { text: 'c' });
		const read = await callTool(m, 'nst_read', { text: 'd' });
		expect([...writes, third.status, read.status]).toEqual([200, 200, 429, 200]);
		expect(typeof retryAfter(third.headers)).toBe('number');
	});

	test('rl04 a refused call made no withApi call (the debounce stays unarmed); control: each accepted write made one with { write: true }', async () => {
		const m = await start({ tools: 'test', config: { callsPerMinute: 60, writesPerMinute: 1 } });
		m.setNow(t0);
		expect((await callTool(m, 'nst_write', { text: 'accepted' })).status).toBe(200);
		expect((await callTool(m, 'nst_write', { text: 'refused' })).status).toBe(429);
		expect({ calls: m.calls.map(c => c.options?.write === true), runs: m.runs.map(r => r.args.text) }).toEqual({ calls: [true], runs: ['accepted'] });
	});

	test('rl05 a 429 is not counted and the minute slides: after the oldest call leaves the minute, one call is answered again', async () => {
		const m = await start({ tools: 'test', config: { callsPerMinute: 3, writesPerMinute: 3 } });
		const at = async (ms: number): Promise<string> => {
			m.setNow(t0 + ms);
			return `+${ms} ${(await callTool(m, 'nst_read', { text: String(ms) })).status}`;
		};
		const seen: string[] = [];
		for (const ms of [0, 1000, 2000, 30_000, 59_000, 60_500, 60_600, 61_500]) seen.push(await at(ms));
		expect(seen).toEqual(['+0 200', '+1000 200', '+2000 200', '+30000 429', '+59000 429', '+60500 200', '+60600 429', '+61500 200']);
		expect(m.runs.length).toBe(5);
	});

	test('rl06 each tools/call in a JSON-RPC batch counts; a batch that no longer fits is refused whole and counts nothing', async () => {
		const m = await start({ tools: 'test', config: { callsPerMinute: 3, writesPerMinute: 1 } });
		m.setNow(t0);
		const toolCall = (name: string, text: string): unknown => JSON.parse(rpc('tools/call', { name, arguments: { text } }));
		const batch = (...items: unknown[]): string => `[${items.map(i => JSON.stringify(i)).join(',')}]`;
		const others = await post(m, batch(JSON.parse(rpc('tools/list')), JSON.parse(rpc('ping'))), mcpHeaders(m.token));
		const first = await post(m, batch(toolCall('nst_read', 'a'), toolCall('nst_read', 'b')), mcpHeaders(m.token));
		const firstAnswers = (JSON.parse(first.text) as unknown[]).length;
		const second = await post(m, batch(toolCall('nst_read', 'c'), toolCall('nst_read', 'd')), mcpHeaders(m.token));
		const runsAfterSecond = m.runs.length;
		const single = await callTool(m, 'nst_read', { text: 'e' });
		const over = await callTool(m, 'nst_read', { text: 'f' });
		expect({ others: others.status, first: first.status, firstAnswers, second: second.status, runsAfterSecond, single: single.status, over: over.status })
			.toEqual({ others: 200, first: 200, firstAnswers: 2, second: 429, runsAfterSecond: 2, single: 200, over: 429 });
		const w = await start({ tools: 'test', config: { callsPerMinute: 60, writesPerMinute: 1 } });
		w.setNow(t0);
		const writes = await post(w, batch(toolCall('nst_write', 'x'), toolCall('nst_write', 'y')), mcpHeaders(w.token));
		expect({ status: writes.status, runs: w.runs.length, dataApi: w.calls.length }).toEqual({ status: 429, runs: 0, dataApi: 0 });
	});
});
