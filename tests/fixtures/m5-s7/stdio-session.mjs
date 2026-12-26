// stdio MCP client for the M5-S7 suites (docs/test-plans/M5-S7.md; sv01, sv02, pk05). The official SDK client spawns the server under
// test with StdioClientTransport, then initialize, tools/list and each requested tools/call, then close.
// Input (stdin, one JSON object; any token travels in `env`, never in argv): { command, args, env, cwd, calls: [{ name, arguments }] }.
// Output: one line `RESULT <json>`: { ok, serverInfo: { name, version }, tools: [names], calls: [{ isError, content } | { rpcError }],
// stderr } or { ok: false, error, stderr }.
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

const input = await new Promise(resolve => {
	let text = '';
	process.stdin.setEncoding('utf8');
	process.stdin.on('data', c => {
		text += c;
	});
	process.stdin.on('end', () => resolve(JSON.parse(text)));
});

let stderr = '';
const transport = new StdioClientTransport({ command: input.command, args: input.args, env: input.env, cwd: input.cwd, stderr: 'pipe' });
transport.stderr?.on('data', c => {
	stderr += String(c);
});
const client = new Client({ name: 'nst-m5-s7-stdio', version: '0.0.0' });
let result;
try {
	await client.connect(transport);
	const info = client.getServerVersion();
	const tools = (await client.listTools()).tools.map(t => t.name);
	const calls = [];
	for (const c of input.calls ?? []) {
		try {
			const r = await client.callTool({ name: c.name, arguments: c.arguments ?? {} });
			calls.push({ isError: r.isError === true, content: r.content });
		} catch (error) {
			calls.push({ rpcError: String(error?.message ?? error).slice(0, 500) });
		}
	}
	result = { ok: true, serverInfo: { name: info?.name, version: info?.version }, tools, calls };
} catch (error) {
	result = { ok: false, error: String(error?.message ?? error).slice(0, 500) };
} finally {
	await client.close().catch(() => undefined);
}
process.stdout.write(`RESULT ${JSON.stringify({ ...result, stderr })}\n`);
