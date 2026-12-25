// MCP client for the M4-S1a contract suite (docs/test-plans/M4-S1a.md; tests/contract/m4-s1a/mcp-http.test.ts). It runs in a node
// container on the `back` network (the supervisor's :8090 is reachable only there), with the repository's node_modules mounted
// read-only at /work/node_modules, so `@modelcontextprotocol/sdk` resolves to the pinned SDK of yarn.lock.
// Input (stdin, one JSON object; tokens never in argv): { steps: Step[] }. Output: one line `RESULT <json>`: one entry per step.
//   { op: 'sdk', url, headers }      the official client: connect (initialize), tools/list, ping, close →
//                                    { ok, serverName, protocolVersion, tools: [names], ping } or { ok: false, error }
//   { op: 'http', method, url, headers, body }  one raw request → { status, headers: {content-type, mcp-session-id, retry-after,
//                                    www-authenticate, cache-control}, body } (the whole body; over 4 MiB: cut, with
//                                    truncated: true and bodyLength)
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

const bodyLimit = 4 * 1024 * 1024; // inside the runners' 16 MiB maxBuffer once JSON-encoded

const all = h => Object.fromEntries([...h.entries()].filter(([k]) => k !== 'date').sort(([a], [b]) => a.localeCompare(b)));

const http = async step => {
	const started = Date.now();
	try {
		const res = await fetch(step.url, { method: step.method ?? 'POST', headers: step.headers ?? {}, body: step.body, signal: AbortSignal.timeout(step.timeoutMs ?? 60_000) });
		// The whole body: a silent 4000-character cut broke every tools/list parse once S2 served real tools (e2e 51659218349).
		// A body over 4 MiB is cut and says so (`truncated`, `bodyLength`), so a parse error names its cause.
		const text = await res.text();
		const cut = text.length > bodyLimit;
		return { status: res.status, headers: step.allHeaders ? all(res.headers) : pick(res.headers), body: cut ? text.slice(0, bodyLimit) : text, ...(cut ? { truncated: true, bodyLength: text.length } : {}), elapsedMs: Date.now() - started };
	} catch (error) {
		return { status: 0, error: String(error?.message ?? error).slice(0, 500), elapsedMs: Date.now() - started };
	}
};

const one = step => (step.op === 'sdk' ? sdk(step) : http(step));
const results = [];
// { op: 'all', steps } runs its steps at the same time and gives one entry per step, in order (M4-S1b, the slow-answer rows).
for (const step of input.steps) results.push(step.op === 'all' ? await Promise.all(step.steps.map(one)) : await one(step));
process.stdout.write(`RESULT ${JSON.stringify(results)}\n`);
