// stdio MCP client for the M4-S1b integration suite (docs/test-plans/M4-S1b.md, st02/st03; tests/integration/m4-s1b/stdio.test.ts).
// The official SDK client spawns the server under test with StdioClientTransport, then initialize, tools/list, ping, close.
// Input (stdin, one JSON object; the token travels in `env`, never in argv): { command, args, env, cwd }.
// Output: one line `RESULT <json>`: { ok, serverName, capabilities: [keys], tools: [names], ping, stderr } or { ok: false, error, stderr }.
// `stderr` is the server's whole stderr (the test scans it for the token); errors carry their message only.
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
const client = new Client({ name: 'nst-m4-s1b-stdio', version: '0.0.0' });
let result;
try {
	await client.connect(transport);
	const tools = await client.listTools();
	const ping = await client.ping();
	result = { ok: true, serverName: client.getServerVersion()?.name, capabilities: Object.keys(client.getServerCapabilities() ?? {}).sort(), tools: tools.tools.map(t => t.name), ping };
} catch (error) {
	result = { ok: false, error: String(error?.message ?? error).slice(0, 500) };
} finally {
	await client.close().catch(() => undefined);
}
process.stdout.write(`RESULT ${JSON.stringify({ ...result, stderr })}\n`);
