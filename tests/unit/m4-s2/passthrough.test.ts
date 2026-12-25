// M4-AC3, M4-AC4, M4-AC19 and R-M4 §2 at the unit layer (docs/test-plans/M4-S2.md; ADR-0004 Decision 2, R-M4 §1, §2). The S2
// registry of packages/mcp against the stub Data API (support.ts): the captured upstream list, the forward, the allow-list.
//   pt00 harness control: the stub is what the rows assume: upstream tools/list holds the ten snapshot entries plus the never-served
//        tools; `down` answers 500; REST POST then GET round-trips; a missing id is 404; every request is recorded.
//   tt01 (R-S2 §2) the product's annotation table equals tests/support/m4s2Tools.ts (openWorldHint false on every tool), read through
//        tools/list in every mode: the passthrough before and after a capture, and the fallback only; its write flags equal the
//        table's: MCP_READ_ONLY lists exactly the table's read tools.
//   pt01 before the first capture, tools/list serves the REST fallback's descriptors: exactly the ten allow-listed names, each with
//        the annotations of the tool table; tools/list makes no request to upstream (the capture is not a request-time fetch).
//   pt02 after captureUpstream() (true), tools/list serves upstream's entries verbatim (name, description, inputSchema; a description
//        the stub changed proves the source) plus our annotations, for the allow-listed names only; never semantic_search_notes,
//        the editor tools or an unknown upstream tool. The capture was one withApi call and one POST /mcp tools/list.
//   pt03 a failed capture (upstream down) returns false and keeps the previous list: after a good capture, a failing one leaves
//        tools/list unchanged; before any, the fallback's list stays.
//   pt04 tools/call of each allow-listed tool is forwarded as ONE POST /mcp with `token` (the call's own) last in the query, a
//        JSON-RPC tools/call with exactly the given name and arguments, an ASCII-only body (M4-AC19), inside ONE withApi call
//        with { write }, { search } and { resource } (read_image, R-S2 §11 Q10) per the tool table; upstream's result
//        (content and isError) comes back unchanged.
//   pt04b (R-S2 §11 Q10) the passthrough's read_image holds `resource: <id>` for a 32-hex id only (pt04 asserts the hold with the
//        table's options); NEG an uppercase, short, non-hex or `:/`-prefixed id is forwarded with no hold.
//   pt05 NEG semantic_search_notes, editor_replaceSelection, editor_readNoteBody and an unknown name → "unknown tool"; nothing is
//        forwarded and no withApi call runs.
//   pt06 notifications are never forwarded: notifications/initialized is answered locally, the stub sees no request.
//   pt07 an upstream JSON-RPC error (code -32603 with a message naming internals) → isError `Internal error`; the upstream text is
//        not relayed (R-M4 §2).
//   pt08 a tool missing from the captured list (upstream lists no read_image) is still listed and served by the fallback: its call
//        reaches REST, not /mcp.
//   pt09 no token in any log line or response of the passthrough (R-M4 §1).
import { afterEach, describe, expect, test } from '@jest/globals';
import { allowList, expectedEntry, expectedOptions, loadSnapshot, neverServed, readTools, seenOptions, toolTable } from '../../support/m4s2Tools.ts';
import { gapReadNames, gapToolNames, gapTools } from '../../support/m4s3TodoTools.ts';
import { call, defaultUpstreamTools, isUnknownTool, listNames, mcpRequests, startS2, tool } from './support.ts';
import type { S2UnderTest } from './support.ts';

const sample: Record<string, Record<string, unknown>> = {
	search_notes: { query: 'zebracorn', limit: 3 },
	read_note: { id: '0123456789abcdef0123456789abcdef' },
	read_image: { id: '0123456789abcdef0123456789abcdee', resolution: 'low' },
	list_notebooks: {},
	list_tags: {},
	create_note: { title: 'Grüße 中文 😀', body: 'Zeile Δ\n\u2028x', notebook_id: '0123456789abcdef0123456789abcded' },
	update_note: { id: '0123456789abcdef0123456789abcdef', append: ' – more' },
	delete_note: { id: '0123456789abcdef0123456789abcdef' },
	manage_tags: { note_id: '0123456789abcdef0123456789abcdef', add: ['ключ'] },
	create_notebook: { title: 'Ünïcode notebook' },
};

const isAscii = (s: string): boolean => [...Buffer.from(s, 'utf8')].every(b => b < 0x80);

describe('M4-S2 passthrough to upstream /mcp (unit, stub Data API)', () => {
	let s: S2UnderTest | undefined;
	afterEach(async () => {
		await s?.close();
		s = undefined;
	});

	test('pt00 harness control: the stub upstream lists the snapshot plus the never-served tools; down is 500; REST round-trips; missing is 404', async () => {
		s = await startS2();
		const post = (path: string, body: unknown): Promise<Response> => fetch(`${s?.stub.url}${path}`, { method: 'POST', body: JSON.stringify(body) });
		const listed = await (await post('/mcp?token=x', { jsonrpc: '2.0', id: 1, method: 'tools/list' })).json() as { result: { tools: { name: string }[] } };
		const created = await (await post('/folders?token=x', { title: 'pt00' })).json() as { id: string };
		const read = await fetch(`${s.stub.url}/folders/${created.id}?token=x`);
		const missing = await fetch(`${s.stub.url}/folders/ffffffffffffffffffffffffffffffff?token=x`);
		s.stub.set({ upstream: 'down' });
		const down = await post('/mcp?token=x', { jsonrpc: '2.0', id: 2, method: 'tools/list' });
		expect({
			names: listed.result.tools.map(t => t.name),
			read: { status: read.status, title: ((await read.json()) as { title: string }).title },
			missing: missing.status, down: down.status, recorded: s.stub.requests.length,
		}).toEqual({ names: [...loadSnapshot().tools.map(t => t.name), ...neverServed], read: { status: 200, title: 'pt00' }, missing: 404, down: 500, recorded: 5 });
	});

	test('tt01 (R-S2 §2) the annotations in every mode equal the tool table, openWorldHint false included; MCP_READ_ONLY lists exactly the read tools', async () => {
		// M4-S3, M4-S4: the gap tools are listed in every mode beside the ten (tests/support/m4s3TodoTools.ts gapTools).
		const table = Object.fromEntries([...toolTable, ...gapTools].map(t => [t.name, t.annotations]));
		const annotations = async (u: S2UnderTest): Promise<Record<string, unknown>> => Object.fromEntries(((await call(u, 'tools/list')).result?.tools ?? []).map(t => [t.name, t.annotations]));
		const seen: Record<string, unknown> = {};
		s = await startS2();
		seen.beforeCapture = await annotations(s);
		expect(await s.capture()).toBe(true);
		seen.afterCapture = await annotations(s);
		await s.close();
		s = await startS2({ passthrough: false });
		seen.fallbackOnly = await annotations(s);
		await s.close();
		s = await startS2({ readOnly: true, passthrough: false });
		seen.readOnly = Object.keys(await annotations(s)).sort();
		expect(seen).toEqual({ beforeCapture: table, afterCapture: table, fallbackOnly: table, readOnly: [...readTools, ...gapReadNames].sort() });
	});

	test('pt01 before the first capture, tools/list serves the fallback descriptors for exactly the ten names, with the table\'s annotations; no request to upstream', async () => {
		s = await startS2();
		const list = (await call(s, 'tools/list')).result?.tools ?? [];
		expect(list.map(t => t.name).sort()).toEqual([...allowList, ...gapToolNames].sort());
		expect(Object.fromEntries(list.map(t => [t.name, t.annotations]))).toEqual(Object.fromEntries([...toolTable, ...gapTools].map(t => [t.name, t.annotations])));
		expect(mcpRequests(s.stub)).toEqual([]);
	});

	test('pt02 after a capture, tools/list serves upstream\'s entries verbatim plus our annotations, allow-listed names only; one withApi call, one tools/list', async () => {
		const upstream = defaultUpstreamTools().map(t => (t.name === 'read_note' ? { ...t, description: 'CHANGED BY THE STUB' } : t));
		s = await startS2({ stub: { upstreamTools: [...upstream, { name: 'nst_unknown_upstream_tool', description: 'x', inputSchema: { type: 'object' } }] } });
		const callsBefore = s.calls.length;
		expect(await s.capture()).toBe(true);
		expect({ withApiCalls: s.calls.length - callsBefore, forwarded: mcpRequests(s.stub).map(r => (r.json as { method?: string }).method) }).toEqual({ withApiCalls: 1, forwarded: ['tools/list'] });
		const list = (await call(s, 'tools/list')).result?.tools ?? [];
		const want = loadSnapshot().tools.map(t => expectedEntry(t.name === 'read_note' ? { ...t, description: 'CHANGED BY THE STUB' } : t));
		const ours = list.filter(t => allowList.includes(String(t.name)));
		expect([...ours].sort((a, b) => String(a.name).localeCompare(String(b.name)))).toEqual([...want].sort((a, b) => String(a.name).localeCompare(String(b.name))));
		// M4-S3, M4-S4: besides upstream's ten, exactly the gap tools (ours, never upstream's).
		expect(list.map(t => String(t.name)).filter(n => !allowList.includes(n)).sort()).toEqual([...gapToolNames].sort());
		expect(list.map(t => t.name).filter(n => [...neverServed, 'nst_unknown_upstream_tool'].includes(String(n)))).toEqual([]);
	});

	test('pt03 a failed capture returns false and keeps the previous list (fallback before any capture; the captured list after one)', async () => {
		s = await startS2({ stub: { upstream: 'down' } });
		const fallbackList = (await call(s, 'tools/list')).result?.tools;
		expect(await s.capture()).toBe(false);
		expect((await call(s, 'tools/list')).result?.tools).toEqual(fallbackList);
		s.stub.set({ upstream: 'up', upstreamTools: defaultUpstreamTools().map(t => (t.name === 'list_tags' ? { ...t, description: 'CAPTURED' } : t)) });
		expect(await s.capture()).toBe(true);
		const captured = (await call(s, 'tools/list')).result?.tools;
		s.stub.set({ upstream: 'down' });
		expect(await s.capture()).toBe(false);
		expect((await call(s, 'tools/list')).result?.tools).toEqual(captured);
		expect(captured?.find(t => t.name === 'list_tags')?.description).toBe('CAPTURED');
	});

	test('pt04 each allow-listed tools/call is one POST /mcp (the call\'s token last, exact name and arguments, ASCII body) in one withApi call with the table\'s options; the result is upstream\'s', async () => {
		s = await startS2({ stub: { onToolCall: (name, args, rid) => ({ jsonrpc: '2.0', id: rid, result: { content: [{ type: 'text', text: `UPSTREAM:${name}` }], isError: name === 'delete_note' } }) } });
		expect(await s.capture()).toBe(true);
		const rows: Record<string, unknown>[] = [];
		const want: Record<string, unknown>[] = [];
		for (const row of toolTable) {
			const before = { calls: s.calls.length, mcp: mcpRequests(s.stub).length };
			const answer = await tool(s, row.name, sample[row.name]);
			const forwarded = mcpRequests(s.stub).slice(before.mcp);
			const calls = s.calls.slice(before.calls);
			const message = forwarded[0]?.json as { method?: string; params?: unknown } | undefined;
			rows.push({
				name: row.name,
				forwarded: forwarded.length,
				method: message?.method,
				params: message?.params,
				ascii: forwarded.every(f => isAscii(f.body)),
				tokenIsTheCalls: forwarded[0]?.query.token === calls[calls.length - 1]?.token,
				tokenLast: forwarded[0]?.tokenLast,
				withApi: calls.map(c => seenOptions(c.options)),
				result: answer.result,
			});
			want.push({
				name: row.name, forwarded: 1, method: 'tools/call', params: { name: row.name, arguments: sample[row.name] }, ascii: true, tokenIsTheCalls: true, tokenLast: true,
				// One withApi call when the tool needs no pre-check; M4-AC22's guard runs inside the same call (one fn per tool, R-M4 §1).
				withApi: [expectedOptions(row, sample[row.name])],
				result: { content: [{ type: 'text', text: `UPSTREAM:${row.name}` }], isError: row.name === 'delete_note' },
			});
		}
		expect(rows).toEqual(want);
	});

	test('pt04b (R-S2 §11 Q10) NEG read_image with an id that is not 32-hex is forwarded with no resource hold; control: a 32-hex id holds it', async () => {
		s = await startS2();
		expect(await s.capture()).toBe(true);
		const ids = ['0123456789abcdef0123456789abcdef', '0123456789ABCDEF0123456789ABCDEF', 'not-an-id', '0123456789abcdef0123456789abcde', ':/0123456789abcdef0123456789abcdef'];
		const out: Record<string, unknown>[] = [];
		for (const id of ids) {
			const before = { calls: s.calls.length, mcp: mcpRequests(s.stub).length };
			await tool(s, 'read_image', { id });
			out.push({ id, forwarded: mcpRequests(s.stub).length - before.mcp, withApi: s.calls.slice(before.calls).map(c => seenOptions(c.options)) });
		}
		expect(out).toEqual(ids.map((id, i) => ({ id, forwarded: 1, withApi: [{ write: false, search: false, resource: i === 0 ? id : null }] })));
	});

	test('pt05 NEG semantic_search_notes, the editor tools and an unknown name are "unknown tool": nothing forwarded, no withApi call', async () => {
		s = await startS2();
		expect(await s.capture()).toBe(true);
		const before = { calls: s.calls.length, mcp: mcpRequests(s.stub).length };
		const outcomes: Record<string, unknown>[] = [];
		for (const name of [...neverServed, 'nst_no_such_tool']) outcomes.push({ name, unknown: isUnknownTool(await tool(s, name, { query: 'x' })) });
		expect(outcomes).toEqual([...neverServed, 'nst_no_such_tool'].map(name => ({ name, unknown: true })));
		expect({ calls: s.calls.length - before.calls, mcp: mcpRequests(s.stub).length - before.mcp }).toEqual({ calls: 0, mcp: 0 });
	});

	test('pt06 notifications are answered locally and never forwarded', async () => {
		s = await startS2();
		expect(await s.capture()).toBe(true);
		const before = s.stub.requests.length;
		const res = await fetch(s.url, {
			method: 'POST',
			headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', 'MCP-Protocol-Version': '2025-06-18', Authorization: `Bearer ${s.token}` },
			body: JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }),
		});
		await res.text();
		expect({ accepted: res.status === 202 || res.status === 200, forwarded: s.stub.requests.length - before }).toEqual({ accepted: true, forwarded: 0 });
	});

	test('pt07 an upstream JSON-RPC error becomes isError "Internal error"; upstream\'s text is not relayed', async () => {
		s = await startS2({ stub: { onToolCall: (_n, _a, rid) => ({ jsonrpc: '2.0', id: rid, error: { code: -32603, message: 'SQLITE_BUSY at /data/profile/database.sqlite nstleak' } }) } });
		expect(await s.capture()).toBe(true);
		const a = await tool(s, 'list_tags');
		expect({ isError: a.result?.isError, content: a.result?.content, leaked: a.raw.includes('nstleak') }).toEqual({ isError: true, content: [{ type: 'text', text: 'Internal error' }], leaked: false });
	});

	test('pt08 a tool missing from the captured list is still listed and served by the fallback (REST, not /mcp)', async () => {
		s = await startS2({ stub: { upstreamTools: defaultUpstreamTools().filter(t => t.name !== 'list_tags') } });
		expect(await s.capture()).toBe(true);
		expect((await listNames(s)).includes('list_tags')).toBe(true);
		const before = { mcp: mcpRequests(s.stub).length, all: s.stub.requests.length };
		const a = await tool(s, 'list_tags');
		const sent = s.stub.requests.slice(before.all);
		expect({ isError: a.result?.isError === true, viaMcp: mcpRequests(s.stub).length - before.mcp, rest: sent.filter(r => r.path === '/tags').length > 0 }).toEqual({ isError: false, viaMcp: 0, rest: true });
	});

	test('pt09 no Data API token in any log line or response of the passthrough', async () => {
		s = await startS2();
		expect(await s.capture()).toBe(true);
		const answers: string[] = [];
		for (const row of toolTable) answers.push((await tool(s, row.name, sample[row.name])).raw);
		answers.push((await call(s, 'tools/list')).raw);
		const leaks = s.tokens.filter(t => s?.lines.some(l => l.includes(t)) || answers.some(a => a.includes(t)));
		expect({ tokens: s.tokens.length > 0, leaks }).toEqual({ tokens: true, leaks: [] });
	});
});
