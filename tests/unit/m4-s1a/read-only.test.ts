// M4-AC2 MCP_READ_ONLY at the library level (docs/test-plans/M4-S1a.md; ADR-0008 "MCP_READ_ONLY=true removes all write tools
// from tools/list"; ADR-0004 R-M4 §4). The registry is the M4-S1a test pair (a read tool and a write tool); the contract rows on
// upstream's real write tools come with M4-S2 (Interpretation I5).
//   ro01 with readOnly, tools/list has the read tool and no write tool.
//   ro02 with readOnly, calling the write tool is a tool error: HTTP 200, a JSON-RPC result with isError true and a text that says
//        the server is read-only; the tool never ran and no withApi call was made (the debounce stays unarmed, R-M4 §4).
//   ro03 control: without readOnly the same server lists both tools, and the same call runs inside one withApi call with
//        { write: true }.
import { afterEach, describe, expect, test } from '@jest/globals';
import { callTool, mcpHeaders, post, rpc, rpcResult, startMcp } from './support.ts';
import type { McpUnderTest } from './support.ts';

const open: McpUnderTest[] = [];
const start = async (...args: Parameters<typeof startMcp>): Promise<McpUnderTest> => {
	const m = await startMcp(...args);
	open.push(m);
	return m;
};
const names = async (m: McpUnderTest): Promise<string[]> => (rpcResult(await post(m, rpc('tools/list'), mcpHeaders(m.token))).tools as { name: string }[]).map(t => t.name).sort();

describe('M4-AC2 MCP_READ_ONLY (library)', () => {
	afterEach(async () => {
		while (open.length) await open.pop()?.close();
	});

	test('ro01 read-only: tools/list keeps the read tool and has no write tool', async () => {
		const m = await start({ tools: 'test', config: { readOnly: true } });
		expect(await names(m)).toEqual(['nst_read']);
	});

	test('ro02 read-only: calling the write tool → HTTP 200, isError, a read-only text; the tool never ran, no withApi call', async () => {
		const m = await start({ tools: 'test', config: { readOnly: true } });
		const r = await callTool(m, 'nst_write', { text: 'x' });
		expect(r.status).toBe(200);
		const result = rpcResult(r) as { isError?: boolean; content?: { type: string; text: string }[] };
		expect({ isError: result.isError, readOnlyText: (result.content ?? []).some(c => c.type === 'text' && /read[- ]only/i.test(c.text)) }).toEqual({ isError: true, readOnlyText: true });
		expect({ runs: m.runs, calls: m.calls }).toEqual({ runs: [], calls: [] });
	});

	test('ro03 control: without read-only both tools are listed and the write call runs in one withApi call with { write: true }', async () => {
		const m = await start({ tools: 'test', config: { readOnly: false } });
		expect(await names(m)).toEqual(['nst_read', 'nst_write']);
		const r = await callTool(m, 'nst_write', { text: 'y' });
		expect(rpcResult(r)).toMatchObject({ content: [{ type: 'text', text: 'wrote y' }] });
		expect(m.calls.map(c => c.options?.write === true)).toEqual([true]);
	});
});
