// MCP JSON-RPC probe for the E2E harness (docs/test-plans/M4-S8.md D2, D3). It runs INSIDE a headless container started with its
// MCP endpoint on (tests/stack/compose.headless-mcp.yaml), piped to `node -` on stdin by the `mcpClient` fixture
// (tests/e2e/support/fixtures.ts), so no test file is mounted and the bearer token never leaves the container: it is read from
// /run/secrets/mcp_token at call time. The request is real HTTP to the supervisor's own listener (127.0.0.1:8090/mcp), the same
// handler `web`'s /mcp route relays to (that route is contract M4-S1b's).
// Input: the fixture prepends one line `const NST_INPUT = {"method", "params", "timeoutMs"};` to this source.
// Output: one line `RESULT {"status", "result"?, "error"?, "ms"}` (the JSON-RPC result or error object; never a header, never the
// token). Any failure of the request itself prints `RESULT {"status": 0, "error": {"message"}}` and exits 0.
import { readFileSync } from 'node:fs';

/* global NST_INPUT */
const input = NST_INPUT;
const print = value => process.stdout.write(`RESULT ${JSON.stringify(value)}\n`);
const started = Date.now();

try {
	const token = readFileSync('/run/secrets/mcp_token', 'utf8').trim();
	if (token.length < 32) throw new Error('no usable /run/secrets/mcp_token (is the MCP override applied?)');
	const res = await fetch('http://127.0.0.1:8090/mcp', {
		method: 'POST',
		headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', 'MCP-Protocol-Version': '2025-06-18', Authorization: `Bearer ${token}` },
		body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: input.method, params: input.params ?? {} }),
		signal: AbortSignal.timeout(input.timeoutMs ?? 150_000),
	});
	const text = await res.text();
	let parsed;
	try {
		parsed = JSON.parse(text);
	} catch {
		parsed = { error: { message: `not JSON (HTTP ${res.status}): ${text.slice(0, 300)}` } };
	}
	print({ status: res.status, ...(parsed.result !== undefined ? { result: parsed.result } : {}), ...(parsed.error !== undefined ? { error: parsed.error } : {}), ms: Date.now() - started });
} catch (error) {
	print({ status: 0, error: { message: `${error.name}: ${error.message}${error.cause ? ` (${error.cause.code ?? error.cause.message})` : ''}` }, ms: Date.now() - started });
}
