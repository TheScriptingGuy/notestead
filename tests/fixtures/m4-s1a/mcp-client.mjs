// MCP client for the M4-S1a contract suite (docs/test-plans/M4-S1a.md; tests/contract/m4-s1a/mcp-http.test.ts). It runs in a node
// container on the `back` network (the supervisor's :8090 is reachable only there), with the repository's node_modules mounted
// read-only at /work/node_modules, so `@modelcontextprotocol/sdk` resolves to the pinned SDK of yarn.lock.
// Input (stdin, one JSON object; tokens never in argv): { steps: Step[] }. Output: one line `RESULT <json>`: one entry per step.
//   { op: 'sdk', url, headers }      the official client: connect (initialize), tools/list, ping, close →
//                                    { ok, serverName, protocolVersion, tools: [names], ping } or { ok: false, error }
//   { op: 'http', method, url, headers, body }  one raw request → { status, headers: {content-type, mcp-session-id, retry-after,
//                                    www-authenticate, cache-control}, body }
//     options (M4-S1b): allHeaders: true returns every response header (names lower case, `date` left out, ADR-0003 A17 §1);
//     timeoutMs (default 60000) bounds the request; the result then also carries elapsedMs.
//   { op: 'all', steps }             the steps at the same time → an array of their results, in order.
// Errors are reported with their message only (an SDK error carries the status and the server's text, never our headers).
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';

const input = await new Promise(resolve => {
	let text = '';
	process.stdin.setEncoding('utf8');
	process.stdin.on('data', c => {
		text += c;
	});
	process.stdin.on('end', () => resolve(JSON.parse(text)));
});

const pick = h => Object.fromEntries(['content-type', 'mcp-session-id', 'retry-after', 'www-authenticate', 'cache-control'].map(k => [k, h.get(k)]).filter(([, v]) => v !== null));

const sdk = async step => {
	const client = new Client({ name: 'nst-m4-s1a-contract', version: '0.0.0' });
	const transport = new StreamableHTTPClientTransport(new URL(step.url), { requestInit: { headers: step.headers ?? {} } });
	try {
		await client.connect(transport);
		const tools = await client.listTools();
		const ping = await client.ping();
		return { ok: true, serverName: client.getServerVersion()?.name, protocolVersion: transport.protocolVersion, tools: tools.tools.map(t => t.name), ping };
	} catch (error) {
		return { ok: false, error: String(error?.message ?? error).slice(0, 500) };
	} finally {
		await client.close().catch(() => undefined);
	}
};

const all = h => Object.fromEntries([...h.entries()].filter(([k]) => k !== 'date').sort(([a], [b]) => a.localeCompare(b)));

const http = async step => {
	const started = Date.now();
	try {
		const res = await fetch(step.url, { method: step.method ?? 'POST', headers: step.headers ?? {}, body: step.body, signal: AbortSignal.timeout(step.timeoutMs ?? 60_000) });
		const body = (await res.text()).slice(0, 4000);
		return { status: res.status, headers: step.allHeaders ? all(res.headers) : pick(res.headers), body, elapsedMs: Date.now() - started };
	} catch (error) {
		return { status: 0, error: String(error?.message ?? error).slice(0, 500), elapsedMs: Date.now() - started };
	}
};

const one = step => (step.op === 'sdk' ? sdk(step) : http(step));
const results = [];
// { op: 'all', steps } runs its steps at the same time and gives one entry per step, in order (M4-S1b, the slow-answer rows).
for (const step of input.steps) results.push(step.op === 'all' ? await Promise.all(step.steps.map(one)) : await one(step));
process.stdout.write(`RESULT ${JSON.stringify(results)}\n`);
