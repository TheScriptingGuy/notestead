// M4-AC1 (HTTP part) and R-M4 §1 at the library level (docs/test-plans/M4-S1a.md; ADR-0004 Decision 1, R-M4 §1). createMcpServer's
// handler on a real HTTP server; the official @modelcontextprotocol/sdk client and raw JSON-RPC.
//   ht01 the SDK client: initialize, tools/list and ping succeed over streamable HTTP with the bearer token.
//   ht02 stateless, JSON responses: a raw initialize answers 200 with Content-Type application/json (not an SSE stream) and no
//        Mcp-Session-Id header; a tools/list without any earlier initialize is answered too (no session).
//   ht03 tools/list lists the registry: each tool's name, description, inputSchema and annotations as given.
//   ht04 one tool call is one withApi call (R-M4 §1): a tools/call runs the tool inside exactly one dataApi call, with
//        { write: true } for a write tool and without it for a read tool; the tool gets that call's ApiAccess. Two calls, two
//        ApiAccess values: each tool run saw its own call's token.
//   ht05 a notification (notifications/initialized) is answered by the server itself (202, no body) and never reaches withApi
//        (ADR-0004 Decision 2: notifications are never forwarded).
//   ht06 no response body or header, and no log line, holds the bearer token or an ApiAccess token.
import { afterEach, describe, expect, test } from '@jest/globals';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { callTool, initializeParams, mcpHeaders, notification, post, rpc, rpcResult, startMcp } from './support.ts';
import type { McpUnderTest } from './support.ts';

const open: McpUnderTest[] = [];
const start = async (...args: Parameters<typeof startMcp>): Promise<McpUnderTest> => {
	const m = await startMcp(...args);
	open.push(m);
	return m;
};

const sdkClient = async (m: McpUnderTest): Promise<Client> => {
	const client = new Client({ name: 'nst-m4-s1a', version: '0.0.0' });
	await client.connect(new StreamableHTTPClientTransport(new URL(m.url), { requestInit: { headers: { Authorization: `Bearer ${m.token}` } } }));
	return client;
};

describe('M4-AC1 streamable HTTP, stateless JSON (library)', () => {
	afterEach(async () => {
		while (open.length) await open.pop()?.close();
	});

	test('ht01 the SDK client: initialize, tools/list and ping succeed with the bearer token', async () => {
		const m = await start({ tools: 'test' });
		const client = await sdkClient(m);
		try {
			expect(client.getServerVersion()?.name).toEqual(expect.any(String));
			const tools = await client.listTools();
			expect(tools.tools.map(t => t.name).sort()).toEqual(['nst_read', 'nst_write']);
			expect(await client.ping()).toEqual({});
		} finally {
			await client.close();
		}
	});

	test('ht02 stateless JSON: initialize → 200 application/json, no Mcp-Session-Id; tools/list without initialize is answered', async () => {
		const m = await start({ tools: 'test' });
		const init = await post(m, rpc('initialize', initializeParams), mcpHeaders(m.token));
		expect({ status: init.status, json: /^application\/json/i.test(String(init.headers['content-type'])), session: init.headers['mcp-session-id'] }).toEqual({ status: 200, json: true, session: undefined });
		expect(rpcResult(init)).toMatchObject({ protocolVersion: expect.any(String), serverInfo: { name: expect.any(String) }, capabilities: { tools: expect.any(Object) } });
		const list = await post(m, rpc('tools/list'), mcpHeaders(m.token));
		expect({ status: list.status, json: /^application\/json/i.test(String(list.headers['content-type'])) }).toEqual({ status: 200, json: true });
		expect((rpcResult(list).tools as { name: string }[]).map(t => t.name).sort()).toEqual(['nst_read', 'nst_write']);
	});

	test('ht03 tools/list carries each registry entry\'s name, description, inputSchema and annotations', async () => {
		const m = await start({ tools: 'test' });
		const list = rpcResult(await post(m, rpc('tools/list'), mcpHeaders(m.token))).tools as Record<string, unknown>[];
		const read = list.find(t => t.name === 'nst_read');
		expect(read).toMatchObject({ name: 'nst_read', description: 'M4-S1a test read tool', inputSchema: { type: 'object', properties: { text: { type: 'string' } } }, annotations: { readOnlyHint: true } });
	});

	test('ht04 one tool call is one withApi call with { write } as the tool says; each run sees its own call\'s ApiAccess', async () => {
		const m = await start({ tools: 'test' });
		const r1 = await callTool(m, 'nst_write', { text: 'one' });
		const r2 = await callTool(m, 'nst_read', { text: 'two' });
		expect([r1.status, r2.status]).toEqual([200, 200]);
		expect(rpcResult(r1)).toMatchObject({ content: [{ type: 'text', text: 'wrote one' }] });
		expect(rpcResult(r2)).toMatchObject({ content: [{ type: 'text', text: 'read two' }] });
		expect(m.calls.map(c => c.options?.write === true)).toEqual([true, false]);
		expect(m.runs.map(r => r.token)).toEqual(m.calls.map(c => c.token));
		expect(new Set(m.runs.map(r => r.token)).size).toBe(2);
	});

	test('ht05 a notification is answered by the server (202, no body) and never reaches withApi', async () => {
		const m = await start({ tools: 'test' });
		const r = await post(m, notification('notifications/initialized'), mcpHeaders(m.token));
		expect({ status: r.status, body: r.text }).toEqual({ status: 202, body: '' });
		expect(m.calls).toEqual([]);
	});

	test('ht06 no body, header or log line holds the bearer token or an ApiAccess token', async () => {
		const m = await start({ tools: 'test' });
		const answers = [
			await post(m, rpc('initialize', initializeParams), mcpHeaders(m.token)),
			await post(m, rpc('tools/list'), mcpHeaders(m.token)),
			await callTool(m, 'nst_read', { text: 'x' }),
			await callTool(m, 'nst_write', { text: 'y' }),
			await callTool(m, 'nst_no_such_tool', {}),
			await post(m, rpc('tools/list'), mcpHeaders('wrong')),
		];
		const secrets = [m.token, ...m.calls.map(c => c.token)];
		expect(secrets.length).toBeGreaterThanOrEqual(3);
		const texts = [...answers.map(a => `${JSON.stringify(a.headers)}\n${a.text}`), ...m.lines];
		expect(texts.filter(t => secrets.some(s => t.includes(s)))).toEqual([]);
	});
});
