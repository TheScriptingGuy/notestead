// M4-AC2 authentication and the Origin check at the library level (docs/test-plans/M4-S1a.md; ADR-0008 "MCP exposure",
// ADR-0004 Decision 1). Raw JSON-RPC to createMcpServer's handler.
//   au01 NEG no Authorization, a wrong bearer token of the same length, a bearer token of another length, an empty bearer, a
//        `Basic` credential and the token as `?token=` (the MCP specification forbids tokens in the query; QA interpretation I3)
//        → 401, for initialize, tools/list and tools/call; nothing reaches withApi and no tool runs.
//   au02 control: the correct token without Origin → 200 (initialize and a tools/call); the scheme is case-insensitive.
//   au03 NEG `Origin: https://evil.example` with the correct token → 403; nothing reaches withApi. Also an Origin that only starts
//        like an allowed one, and `Origin: null`.
//   au04 control: the allow-listed Origin and no Origin are accepted with the correct token (200).
//   au05 every 401 and 403 is decided before the body is read: a POST that announces 1 MiB and has sent 1 KiB is answered.
//   au06 (ADR-0004 R-S1a §4, I3) a valid Bearer with a `token` query parameter is accepted (the parameter is ignored, the call runs),
//        whether the parameter holds the token or another value; no log line holds the query (a probe parameter), the token or
//        `token=`. Control for au01's query row: the same query without the Bearer is 401.
import { afterEach, describe, expect, test } from '@jest/globals';
import { randomBytes } from 'node:crypto';
import { allowedOrigin, callTool, evilOrigin, initializeParams, mcpHeaders, newToken, post, rpc, rpcResult, sameLengthWrong, startMcp } from './support.ts';
import type { McpUnderTest } from './support.ts';

const open: McpUnderTest[] = [];
const start = async (...args: Parameters<typeof startMcp>): Promise<McpUnderTest> => {
	const m = await startMcp(...args);
	open.push(m);
	return m;
};

const withoutAuth = (extra: Record<string, string> = {}): Record<string, string> => mcpHeaders(null, extra);

describe('M4-AC2 bearer token and Origin (library)', () => {
	afterEach(async () => {
		while (open.length) await open.pop()?.close();
	});

	test('au01 NEG no, wrong, empty, Basic and query tokens → 401 on initialize, tools/list and tools/call; nothing runs', async () => {
		const m = await start({ tools: 'test' });
		const variants: [string, Record<string, string>, string][] = [
			['none', withoutAuth(), '/mcp'],
			['wrong, same length', withoutAuth({ Authorization: `Bearer ${sameLengthWrong(m.token)}` }), '/mcp'],
			['wrong, other length', withoutAuth({ Authorization: `Bearer ${newToken()}x` }), '/mcp'],
			['empty bearer', withoutAuth({ Authorization: 'Bearer ' }), '/mcp'],
			['Basic', withoutAuth({ Authorization: `Basic ${Buffer.from(`x:${m.token}`).toString('base64')}` }), '/mcp'],
			['query token', withoutAuth(), `/mcp?token=${m.token}`],
		];
		const bodies = [rpc('initialize', initializeParams), rpc('tools/list'), rpc('tools/call', { name: 'nst_write', arguments: { text: 'x' } })];
		const seen: string[] = [];
		for (const [label, headers, path] of variants) {
			for (const body of bodies) {
				const r = await post(m, body, headers, { path });
				seen.push(`${label} ${JSON.parse(body).method} ${r.status}`);
			}
		}
		expect(seen).toEqual(variants.flatMap(([label]) => ['initialize', 'tools/list', 'tools/call'].map(method => `${label} ${method} 401`)));
		expect({ dataApi: m.calls, runs: m.runs }).toEqual({ dataApi: [], runs: [] });
	});

	test('au02 control: the correct token without Origin → 200 for initialize and tools/call; the scheme is case-insensitive', async () => {
		const m = await start({ tools: 'test' });
		const init = await post(m, rpc('initialize', initializeParams), mcpHeaders(m.token));
		expect(init.status).toBe(200);
		expect(rpcResult(init).protocolVersion).toEqual(expect.any(String));
		const call = await callTool(m, 'nst_read', { text: 'ok' }, mcpHeaders(null, { Authorization: `bearer ${m.token}` }));
		expect(call.status).toBe(200);
		expect(rpcResult(call)).toMatchObject({ content: [{ type: 'text', text: 'read ok' }] });
	});

	test('au03 NEG a foreign Origin with the correct token → 403 (evil.example, a look-alike prefix, null); nothing runs', async () => {
		const m = await start({ tools: 'test' });
		const statuses: [string, number][] = [];
		for (const origin of [evilOrigin, `${allowedOrigin}.evil.example`, 'null', 'http://notes.example.test']) {
			const r = await callTool(m, 'nst_write', { text: 'x' }, mcpHeaders(m.token, { Origin: origin }));
			statuses.push([origin, r.status]);
		}
		expect(statuses).toEqual([[evilOrigin, 403], [`${allowedOrigin}.evil.example`, 403], ['null', 403], ['http://notes.example.test', 403]]);
		expect({ dataApi: m.calls, runs: m.runs }).toEqual({ dataApi: [], runs: [] });
	});

	test('au04 control: the allow-listed Origin and no Origin → 200 with the correct token', async () => {
		const m = await start({ tools: 'test' });
		const allowed = await callTool(m, 'nst_read', { text: 'a' }, mcpHeaders(m.token, { Origin: allowedOrigin }));
		const none = await callTool(m, 'nst_read', { text: 'b' }, mcpHeaders(m.token));
		expect([allowed.status, none.status]).toEqual([200, 200]);
		expect(m.runs.map(r => r.args.text)).toEqual(['a', 'b']);
	});

	test('au05 401 and 403 are answered before the body is read (1 KiB of an announced 1 MiB sent)', async () => {
		const m = await start({ tools: 'test' });
		const body = Buffer.alloc(1024 * 1024, 0x20);
		const unauth = await post(m, body, withoutAuth({ 'Content-Length': String(body.length) }), { partial: 1024 });
		const foreign = await post(m, body, mcpHeaders(m.token, { Origin: evilOrigin, 'Content-Length': String(body.length) }), { partial: 1024 });
		expect([unauth.status, foreign.status]).toEqual([401, 403]);
	});

	test('au06 a valid Bearer with ?token= is accepted (the query ignored, the call runs); no log line holds the query; without the Bearer → 401', async () => {
		const m = await start({ tools: 'test' });
		const probe = `nstprobe${randomBytes(6).toString('hex')}`;
		const statuses: number[] = [];
		for (const value of [m.token, 'not-a-token']) {
			statuses.push((await post(m, rpc('tools/call', { name: 'nst_read', arguments: { text: 'q' } }), mcpHeaders(m.token), { path: `/mcp?token=${value}&${probe}=1` })).status);
		}
		statuses.push((await post(m, rpc('tools/list'), mcpHeaders(null), { path: `/mcp?token=${m.token}&${probe}=1` })).status);
		expect({ statuses, runs: m.runs.length }).toEqual({ statuses: [200, 200, 401], runs: 2 });
		expect(m.lines.filter(l => l.includes(probe) || l.includes(m.token) || l.includes('token=') || l.includes('not-a-token'))).toEqual([]);
	});
});
