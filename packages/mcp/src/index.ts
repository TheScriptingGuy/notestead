// The Notestead MCP server (ADR-0004 Decision 1, R-M4 §1, R-S1a; ADR-0008). `createMcpServer` returns a request handler for one
// endpoint; the headless supervisor mounts it at :8090/mcp. Stateless streamable HTTP with JSON responses (no session): a fresh
// SDK server and transport serve each request.
// Per request, in this order:
//   1. authenticate (Bearer only, constant time; 401), 2. Origin (exact match against the allow-list; 403), 3. method (405),
//   4. Content-Length cap (413, before the body is read), 5. reserve 4 x the body from the shared in-flight budget (503 + Retry-After: 5),
//   6. read the body (413 past the cap), 7. rate limits for each tools/call in it (429), 8. the SDK transport answers.
// A tool call is exactly one `dataApi` call (the supervisor's `withApi`), which hands the tool that call's `ApiAccess`: the server
// never holds a Data API token, and it never sends an HTTP request itself (packages/data-api-client does).
import { createHash, timingSafeEqual } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { CallToolRequestSchema, ErrorCode, ListToolsRequestSchema, McpError } from '@modelcontextprotocol/sdk/types.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import type { ApiAccess } from 'data-api-client';
import { createLimiter } from './rateLimit.ts';

export type { ApiAccess };

export interface McpConfig {
	// The bearer token (the `mcp_token` secret).
	token: string;
	// Exact origins (scheme, host, port) a browser client may come from; a request without Origin is always accepted.
	allowedOrigins: string[];
	readOnly: boolean;
	// tools/call requests per sliding minute; writes are a second, smaller allowance.
	callsPerMinute: number;
	writesPerMinute: number;
}

export interface ToolResult {
	content: { type: 'text'; text: string }[];
	isError?: boolean;
}

export interface McpTool {
	name: string;
	description: string;
	inputSchema: Record<string, unknown>;
	annotations?: { readOnlyHint?: boolean; destructiveHint?: boolean; idempotentHint?: boolean };
	// A tool that changes data: hidden by `readOnly`, counted by the writes limit, run with `withApi(fn, { write: true })`.
	write: boolean;
	run: (args: Record<string, unknown>, api: ApiAccess) => Promise<ToolResult>;
}

export interface CallOptions {
	write?: boolean;
	search?: boolean;
	resource?: string;
}

export type WithApi = <T>(fn: (api: ApiAccess) => Promise<T>, options?: CallOptions) => Promise<T>;

export interface InFlightBudget {
	tryReserve: (bytes: number) => boolean;
	release: (bytes: number) => void;
	inFlight: () => number;
}

export interface McpServerOptions {
	dataApi: WithApi;
	config: McpConfig;
	// The supervisor's logger (adds the time, redacts secrets). Lines never hold a query, a token or a request body.
	log: (line: string) => void;
	// The supervisor's one budget, shared with the gateway (R-M4 §6).
	budget: InFlightBudget;
	// The registry. Empty by default: S1a ships no tools (R-S1a §1).
	tools?: McpTool[];
	now?: () => number;
}

export interface McpServerHandle {
	handle: (req: IncomingMessage, res: ServerResponse) => void;
}

// ADR-0008: request bodies are capped at 10 MiB; a request reserves 4 x its body (parsed JSON, the escaped copy and the SDK's
// own copies), and 4 x the cap when it is chunked.
export const mcpMaxBodyBytes = 10 * 1024 * 1024;
export const reserveFactor = 4;
const busyRetryAfterS = 5;
const serverName = 'notestead-mcp';
const serverVersion = '0.1.0';

const sendJson = (res: ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}): void => {
	const text = JSON.stringify(body);
	res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': Buffer.byteLength(text), 'Cache-Control': 'no-store', ...headers });
	res.end(text);
};

const digest = (value: string): Buffer => createHash('sha256').update(value).digest();
const tokenMatches = (presented: string, expected: string): boolean => timingSafeEqual(digest(presented), digest(expected));

// The Bearer credential(s) of a request: one per Authorization header. Anything but one Bearer credential is no credential.
const bearerCredential = (rawHeaders: string[]): string | null => {
	const values: string[] = [];
	for (let i = 0; i + 1 < rawHeaders.length; i += 2) if (rawHeaders[i].toLowerCase() === 'authorization') values.push(rawHeaders[i + 1]);
	if (values.length !== 1) return null;
	const match = /^bearer ([^\s]+)$/i.exec(values[0]);
	return match ? match[1] : null;
};

// Every Origin header must be one of the allowed origins, byte for byte.
const originRefused = (rawHeaders: string[], allowed: readonly string[]): boolean => {
	for (let i = 0; i + 1 < rawHeaders.length; i += 2) if (rawHeaders[i].toLowerCase() === 'origin' && !allowed.includes(rawHeaders[i + 1])) return true;
	return false;
};

type Buffered = { body: Buffer } | { gone: true } | { tooLarge: true };

const readBody = (req: IncomingMessage, res: ServerResponse, cap: number): Promise<Buffered> => new Promise<Buffered>(resolve => {
	const chunks: Buffer[] = [];
	let size = 0;
	let settled = false;
	const settle = (result: Buffered): void => {
		if (settled) return;
		settled = true;
		req.off('data', onData);
		resolve(result);
	};
	const onData = (chunk: Buffer): void => {
		size += chunk.length;
		if (size > cap) settle({ tooLarge: true });
		else chunks.push(chunk);
	};
	req.on('data', onData);
	req.once('end', () => settle({ body: Buffer.concat(chunks) }));
	req.once('error', () => settle({ gone: true }));
	req.once('aborted', () => settle({ gone: true }));
	res.once('close', () => settle({ gone: true }));
});

const knownMethods = new Set(['initialize', 'ping', 'tools/list', 'tools/call']);

export const createMcpServer = (options: McpServerOptions): McpServerHandle => {
	const { config, budget } = options;
	const now = options.now ?? Date.now;
	const registry = options.tools ?? [];
	const visible = (): McpTool[] => registry.filter(tool => !(config.readOnly && tool.write));
	const calls = createLimiter(config.callsPerMinute);
	const writes = createLimiter(config.writesPerMinute);

	// One SDK server per request (stateless): its handlers are the registry, and each call is one `dataApi` call.
	const sdkServer = (): Server => {
		const server = new Server({ name: serverName, version: serverVersion }, { capabilities: { tools: {} } });
		server.setRequestHandler(ListToolsRequestSchema, () => ({
			tools: visible().map(tool => ({ name: tool.name, description: tool.description, inputSchema: tool.inputSchema as { type: 'object' }, ...(tool.annotations ? { annotations: tool.annotations } : {}) })),
		}));
		server.setRequestHandler(CallToolRequestSchema, async (request): Promise<CallToolResult> => {
			const tool = registry.find(t => t.name === request.params.name);
			if (!tool) throw new McpError(ErrorCode.InvalidParams, 'Unknown tool');
			if (config.readOnly && tool.write) return { content: [{ type: 'text', text: 'This Notestead MCP server is read-only (MCP_READ_ONLY); nothing was changed.' }], isError: true };
			const args = request.params.arguments ?? {};
			try {
				return { ...await options.dataApi(api => tool.run(args, api), { write: tool.write }) };
			} catch (error) {
				// Not relayed: the gate's or the CLI's text may name internals (R-M4 §2 gives the refusal texts to the tools' story).
				options.log(`MCP tool ${tool.name} failed: ${error instanceof Error ? error.name : 'error'}`);
				return { content: [{ type: 'text', text: 'Internal error' }], isError: true };
			}
		});
		return server;
	};

	// The rate limits (R-S1a §3): every tools/call counts, a known write tool counts a second time; a batch is judged as a whole.
	const rateLimited = (parsed: unknown): number | null => {
		const messages = Array.isArray(parsed) ? parsed : [parsed];
		let callCount = 0;
		let writeCount = 0;
		for (const message of messages) {
			if (typeof message !== 'object' || message === null || (message as { method?: unknown }).method !== 'tools/call') continue;
			callCount++;
			const name = (message as { params?: { name?: unknown } }).params?.name;
			if (registry.some(tool => tool.write && tool.name === name)) writeCount++;
		}
		if (callCount === 0) return null;
		const t = now();
		const wait = [calls.retryAfter(t, callCount), writes.retryAfter(t, writeCount)].filter((w): w is number => w !== null);
		if (wait.length > 0) return Math.max(...wait);
		calls.record(t, callCount);
		writes.record(t, writeCount);
		return null;
	};

	const rpcMethods = (parsed: unknown): string => (Array.isArray(parsed) ? parsed : [parsed])
		.map(m => (typeof m === 'object' && m !== null && typeof (m as { method?: unknown }).method === 'string' && knownMethods.has((m as { method: string }).method) ? (m as { method: string }).method : 'other')).join(',');

	return {
		handle: (req, res) => {
			let what = '-';
			// One access line per request, without the path's query, the token or the body.
			res.once('close', () => options.log(`MCP ${req.method ?? '-'} ${what} -> ${res.statusCode}`));
			const refuse = (status: number, error: string, headers: Record<string, string> = {}): void => sendJson(res, status, { error }, { Connection: 'close', ...headers });

			// 1. Authenticate, before anything else and without reading the body. A `token` query parameter is not a credential.
			const credential = bearerCredential(req.rawHeaders);
			if (credential === null || !tokenMatches(credential, config.token)) {
				refuse(401, 'Invalid or missing bearer token', { 'WWW-Authenticate': 'Bearer' });
				return;
			}
			// 2. Origin.
			if (originRefused(req.rawHeaders, config.allowedOrigins)) {
				refuse(403, 'Origin not allowed');
				return;
			}
			// 3. Method: the endpoint is stateless, so it only takes POST.
			if (req.method !== 'POST') {
				refuse(405, 'Method not allowed', { Allow: 'POST' });
				return;
			}
			// 4. The cap, on the announced length, before any of the body is read.
			const announced = req.headers['content-length'];
			if (Number(announced) > mcpMaxBodyBytes) {
				refuse(413, `Request body too large: at most ${mcpMaxBodyBytes} bytes`);
				return;
			}
			// 5. The reservation, fixed before the body is read: 4 x the length, 4 x the cap when chunked.
			const chunked = req.headers['transfer-encoding'] !== undefined;
			const size = chunked ? mcpMaxBodyBytes : Number(announced ?? 0);
			const reservation = size > 0 ? size * reserveFactor : 0;
			if (reservation > 0 && !budget.tryReserve(reservation)) {
				refuse(503, 'The server is busy with other large requests; retry in 5 s', { 'Retry-After': String(busyRetryAfterS) });
				return;
			}
			// Released once, when the exchange with the client is over and the handling has settled.
			let exchangeOver = false;
			let handled = false;
			let released = false;
			const maybeRelease = (): void => {
				if (released || !exchangeOver || !handled || reservation === 0) return;
				released = true;
				budget.release(reservation);
			};
			if (res.closed) exchangeOver = true;
			else {
				res.once('close', () => {
					exchangeOver = true;
					maybeRelease();
				});
			}
			void readBody(req, res, mcpMaxBodyBytes).then(async buffered => {
				if ('tooLarge' in buffered) {
					refuse(413, `Request body too large: at most ${mcpMaxBodyBytes} bytes`);
					return;
				}
				if ('gone' in buffered || res.destroyed || res.closed) return;
				let parsed: unknown;
				try {
					parsed = JSON.parse(buffered.body.toString('utf8'));
				} catch {
					sendJson(res, 400, { jsonrpc: '2.0', id: null, error: { code: ErrorCode.ParseError, message: 'Parse error' } });
					return;
				}
				what = rpcMethods(parsed);
				// 7. Rate limits.
				const wait = rateLimited(parsed);
				if (wait !== null) {
					sendJson(res, 429, { error: `Rate limit reached; retry in ${wait} s` }, { 'Retry-After': String(wait) });
					return;
				}
				// 8. The SDK's transport answers; the parsed body is handed over, the request stream is not read again.
				const server = sdkServer();
				const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
				res.once('close', () => {
					void transport.close();
					void server.close();
				});
				await server.connect(transport);
				await transport.handleRequest(req, res, parsed);
			}).catch((error: unknown) => {
				options.log(`MCP unexpected error: ${error instanceof Error ? error.name : 'error'}`);
				if (res.headersSent) res.destroy();
				else sendJson(res, 500, { error: 'Internal error' });
			}).finally(() => {
				handled = true;
				maybeRelease();
			});
		},
	};
};
