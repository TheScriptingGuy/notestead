// Unit harness for M4-S1a (docs/test-plans/M4-S1a.md; ADR-0004 R-M4 §1, §4, §6; ADR-0008; ADR-0013). The two new packages are
// loaded at run time from their seam paths (§Seams of the plan), so a missing package is one clear "Missing seam" failure and the
// test sources still type-check before the packages exist. The interfaces below are QA's reading of the seams; the plan states them
// for the engineer.
//   S1 notestead-mcp/data-api-client (ADR-0006 R-M5-S7 §12: packages/mcp/src/data-api-client/index.ts, exported as that subpath;
//      packages/data-api-client until M5-S7): toAsciiJson, createDataApiClient({ fetch?, log? }) → DataApiClient;
//   S2 packages/mcp/src/index.ts: createMcpServer({ dataApi, config, log, budget, tools?, now? }) → { handle(req, res) }.
// The MCP server is served here by a real node:http server on 127.0.0.1 (the supervisor mounts the same handler at :8090/mcp),
// reached with the official SDK client and with raw HTTP (tests/unit/m3-s6/support.ts `send`).
import { jest } from '@jest/globals';
import { randomBytes } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { createServer } from 'node:http';
import type { IncomingMessage, Server, ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join, relative } from 'node:path';
import { findRepoRoot } from '../../support/repoRoot.ts';
import { clientSourceDir, clientSpecifier, resolveWorkspaceExport } from '../../support/workspaces.ts';
import { send } from '../m3-s6/support.ts';
import type { GwRequest, GwResponse } from '../m3-s6/support.ts';

export const repo = findRepoRoot();
export const MiB = 1024 * 1024;
// ADR-0008: MCP request bodies are capped at 10 MiB; ADR-0004 R-M4 §6: a request reserves 4 × its Content-Length, 4 × the cap when
// chunked; a short budget is answered 503 with Retry-After: 5.
export const mcpMaxBodyBytes = 10 * MiB;
export const reserveFactor = 4;

// ---- S1 data-api-client ----

export interface ApiAccess {
	baseUrl: string;
	token: string;
}

export interface DataApiResponse {
	status: number;
	json?: unknown;
	text: string;
}

export interface MultipartFile {
	name: string;
	mime: string;
	data: Uint8Array;
}

export type Query = Record<string, string | number>;

export interface DataApiClient {
	get: (access: ApiAccess, path: string, query?: Query) => Promise<DataApiResponse>;
	post: (access: ApiAccess, path: string, json: unknown, query?: Query) => Promise<DataApiResponse>;
	put: (access: ApiAccess, path: string, json: unknown, query?: Query) => Promise<DataApiResponse>;
	delete: (access: ApiAccess, path: string, query?: Query) => Promise<DataApiResponse>;
	postMultipart: (access: ApiAccess, path: string, parts: { props: Record<string, unknown>; file: MultipartFile }) => Promise<DataApiResponse>;
	// One JSON-RPC message (or batch) to upstream's `/mcp` (ADR-0004 Decision 2: the passthrough's forward).
	mcp: (access: ApiAccess, message: unknown) => Promise<DataApiResponse>;
}

export type FetchLike = (url: string, init?: { method?: string; headers?: Record<string, string> | Headers; body?: unknown; signal?: AbortSignal }) => Promise<Response>;

export interface DataApiClientModule {
	toAsciiJson: (value: unknown) => string;
	createDataApiClient: (options?: { fetch?: FetchLike; log?: (line: string) => void }) => DataApiClient;
}

// R-M5-S7 §12: the client is the module notestead-mcp exports as `./data-api-client`. The path is resolved through that manifest
// entry (tests/support/workspaces.ts), so a tree where the subpath is not exported fails as a missing seam, not as a path typo.
export const clientModulePath = resolveWorkspaceExport(clientSpecifier, repo) ?? join(clientSourceDir(repo), 'index.ts');

// Throws the one "Missing seam" error when notestead-mcp exports no ./data-api-client or its target file does not exist.
export const requireClientSeam = (): string => {
	const resolved = resolveWorkspaceExport(clientSpecifier, repo);
	if (resolved === undefined) throw new Error(`Missing seam (ADR-0006 R-M5-S7 §12): packages/mcp/package.json "exports" has no "./data-api-client", so ${clientSpecifier} does not resolve`);
	if (!existsSync(resolved)) throw new Error(`Missing seam (ADR-0006 R-M5-S7 §12): ${clientSpecifier} resolves to ${relative(repo, resolved)}, which does not exist`);
	return resolved;
};

export const loadClientModule = async (): Promise<DataApiClientModule> => {
	const mod = await import(requireClientSeam()) as Partial<DataApiClientModule>;
	if (typeof mod.toAsciiJson !== 'function') throw new Error(`Missing seam (M4-S1a §Seams S1): ${clientSpecifier} exports no toAsciiJson(value): string`);
	if (typeof mod.createDataApiClient !== 'function') throw new Error(`Missing seam (M4-S1a §Seams S1): ${clientSpecifier} exports no createDataApiClient({ fetch?, log? })`);
	return mod as DataApiClientModule;
};

// ---- S2 mcp ----

export interface McpConfig {
	// The bearer token (the `mcp_token` secret).
	token: string;
	// MCP_ALLOWED_ORIGINS
	allowedOrigins: string[];
	// MCP_READ_ONLY
	readOnly: boolean;
	// MCP_RATE_LIMIT_CALLS / MCP_RATE_LIMIT_WRITES: tools/call requests per minute (ADR-0008 defaults 60 and 10).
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
	// A tool that changes data: hidden by MCP_READ_ONLY, counted by the writes limit, run with withApi(fn, { write: true }).
	write: boolean;
	run: (args: Record<string, unknown>, api: ApiAccess) => Promise<ToolResult>;
}

export interface CallOptions {
	write?: boolean;
	search?: boolean;
	resource?: string;
}

export type WithApi = <T>(fn: (api: ApiAccess) => Promise<T>, options?: CallOptions) => Promise<T>;

export interface Budget {
	tryReserve: (bytes: number) => boolean;
	release: (bytes: number) => void;
	inFlight: () => number;
}

export interface McpServerOptions {
	dataApi: WithApi;
	config: McpConfig;
	log: (line: string) => void;
	budget: Budget;
	tools?: McpTool[];
	now?: () => number;
	// ADR-0006 R-M5-S1 §7: required by the product (no fallback version).
	serverVersion: string;
}

export interface McpServerHandle {
	handle: (req: IncomingMessage, res: ServerResponse) => void;
}

export interface McpModule {
	createMcpServer: (options: McpServerOptions) => McpServerHandle;
}

export const mcpModulePath = join(repo, 'packages', 'mcp', 'src', 'index.ts');

export const loadMcpModule = async (): Promise<McpModule> => {
	if (!existsSync(mcpModulePath)) throw new Error('Missing seam (docs/test-plans/M4-S1a.md §Seams S2): packages/mcp/src/index.ts does not exist');
	const mod = await import(mcpModulePath) as Partial<McpModule>;
	if (typeof mod.createMcpServer !== 'function') throw new Error('Missing seam (M4-S1a §Seams S2): packages/mcp exports no createMcpServer({ dataApi, config, log, budget, tools?, now? })');
	return mod as McpModule;
};

// ---- Fixtures ----

export const newToken = (): string => randomBytes(32).toString('hex');
export const sameLengthWrong = (token: string): string => (token[0] === 'f' ? 'e' : 'f') + token.slice(1);
export const allowedOrigin = 'https://notes.example.test';
export const evilOrigin = 'https://evil.example';

export const access = (n: number): ApiAccess => ({ baseUrl: `http://127.0.0.${n}:8091`, token: `nsttoken${n}${randomBytes(16).toString('hex')}` });

export interface ToolRun {
	name: string;
	args: Record<string, unknown>;
	token: string;
}

// A read tool and a write tool (the registry the server serves; S2 brings the real ones). Each records its runs.
export const testTools = (runs: ToolRun[]): McpTool[] => [
	{
		name: 'nst_read', description: 'M4-S1a test read tool', inputSchema: { type: 'object', properties: { text: { type: 'string' } } },
		annotations: { readOnlyHint: true }, write: false,
		run: async (args, api) => {
			runs.push({ name: 'nst_read', args, token: api.token });
			return { content: [{ type: 'text', text: `read ${String(args.text ?? '')}` }] };
		},
	},
	{
		name: 'nst_write', description: 'M4-S1a test write tool', inputSchema: { type: 'object', properties: { text: { type: 'string' } } },
		annotations: { readOnlyHint: false, destructiveHint: false }, write: true,
		run: async (args, api) => {
			runs.push({ name: 'nst_write', args, token: api.token });
			return { content: [{ type: 'text', text: `wrote ${String(args.text ?? '')}` }] };
		},
	},
];

export interface DataApiCall {
	options: CallOptions | undefined;
	token: string;
}

export interface McpUnderTest {
	server: Server;
	url: string;
	token: string;
	calls: DataApiCall[];
	runs: ToolRun[];
	lines: string[];
	budget: Budget & { tryReserve: jest.Mock<(bytes: number) => boolean>; release: jest.Mock<(bytes: number) => void> };
	setNow: (ms: number) => void;
	close: () => Promise<void>;
}

export interface StartOptions {
	config?: Partial<McpConfig>;
	tools?: McpTool[] | 'test';
	// What tryReserve answers (default: a real 160 MiB budget's answer).
	reserve?: (bytes: number) => boolean;
}

// The MCP server under a real HTTP server. `dataApi` hands each call a fresh ApiAccess (a new token per call, as a rotating
// supervisor token would be), runs `fn` with it and records the call.
export const startMcp = async (opts: StartOptions = {}): Promise<McpUnderTest> => {
	const { createMcpServer } = await loadMcpModule();
	const token = opts.config?.token ?? newToken();
	const calls: DataApiCall[] = [];
	const runs: ToolRun[] = [];
	const lines: string[] = [];
	let n = 0;
	let nowMs = Date.parse('2026-12-23T12:00:00.000Z');
	let reserved = 0;
	const limit = 160 * MiB;
	const tryReserve = jest.fn((bytes: number): boolean => {
		const ok = opts.reserve ? opts.reserve(bytes) : bytes <= 0 || reserved + bytes <= limit;
		if (ok && bytes > 0) reserved += bytes;
		return ok;
	});
	const release = jest.fn((bytes: number): void => {
		reserved = Math.max(0, reserved - bytes);
	});
	const budget = { tryReserve, release, inFlight: () => reserved };
	const dataApi: WithApi = async (fn, options) => {
		n++;
		const a = access(n + 10);
		calls.push({ options, token: a.token });
		return fn(a);
	};
	const handle = createMcpServer({
		dataApi,
		config: { token, allowedOrigins: [allowedOrigin], readOnly: false, callsPerMinute: 60, writesPerMinute: 10, ...(opts.config ?? {}) },
		log: line => lines.push(line),
		budget,
		tools: opts.tools === 'test' ? testTools(runs) : (opts.tools ?? []),
		now: () => nowMs,
		// R-M5-S1 §7: the version is required (no fallback constant); the M4 rows do not judge it.
		serverVersion: '0.0.0-m4s1a',
	});
	const server = createServer((req, res) => handle.handle(req, res));
	await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
	const { port } = server.address() as AddressInfo;
	return {
		server, url: `http://127.0.0.1:${port}/mcp`, token, calls, runs, lines, budget,
		setNow: ms => {
			nowMs = ms;
		},
		close: () => new Promise<void>(resolve => {
			server.closeAllConnections();
			server.close(() => resolve());
		}),
	};
};

// ---- JSON-RPC over raw HTTP ----

export const protocolVersion = '2025-06-18';
let rpcId = 0;

export const rpc = (method: string, params: Record<string, unknown> = {}): string => JSON.stringify({ jsonrpc: '2.0', id: ++rpcId, method, params });
export const notification = (method: string): string => JSON.stringify({ jsonrpc: '2.0', method });
export const initializeParams = { protocolVersion, capabilities: {}, clientInfo: { name: 'nst-m4-s1a', version: '0.0.0' } };

export const mcpHeaders = (token: string | null, extra: Record<string, string> = {}): Record<string, string> => ({
	'Content-Type': 'application/json',
	Accept: 'application/json, text/event-stream',
	'MCP-Protocol-Version': protocolVersion,
	...(token === null ? {} : { Authorization: `Bearer ${token}` }),
	...extra,
});

export const post = (m: McpUnderTest, body: string | Buffer, headers: Record<string, string>, extra: Partial<GwRequest> = {}): Promise<GwResponse> =>
	send(m.server, { method: 'POST', path: '/mcp', headers, body, ...extra });

export const callTool = (m: McpUnderTest, name: string, args: Record<string, unknown> = {}, headers: Record<string, string> = mcpHeaders(m.token)): Promise<GwResponse> =>
	post(m, rpc('tools/call', { name, arguments: args }), headers);

export const rpcResult = (r: GwResponse): Record<string, unknown> => {
	let v: unknown;
	try {
		v = JSON.parse(r.text);
	} catch {
		throw new Error(`HTTP ${r.status} with a body that is not JSON (content-type ${String(r.headers['content-type'])}): ${r.text.slice(0, 300)}`);
	}
	const msg = v as { result?: Record<string, unknown>; error?: unknown };
	if (!msg.result) throw new Error(`HTTP ${r.status}: no JSON-RPC result: ${r.text.slice(0, 300)}`);
	return msg.result;
};

// ---- Static scans ----

export const sourcesUnder = (dir: string): string[] => (existsSync(dir) ? readdirSync(dir).flatMap(name => {
	const path = join(dir, name);
	if (statSync(path).isDirectory()) return name === 'node_modules' ? [] : sourcesUnder(path);
	return /\.(ts|mts|cts|js|mjs|cjs)$/.test(name) && !/\.test\.[cm]?[jt]s$/.test(name) ? [path] : [];
}) : []);

export interface SourceHit {
	file: string;
	line: number;
	text: string;
}

// Lines matching `pattern`, with comment lines and the tails of `//` comments removed first.
export const grepSources = (files: string[], pattern: RegExp): SourceHit[] => files.flatMap(file => readFileSync(file, 'utf8').split('\n').flatMap((raw, i) => {
	const code = raw.replace(/^\s*(\/\/|\*|\/\*).*$/, '').replace(/\s\/\/\s.*$/, '');
	return pattern.test(code) ? [{ file: relative(repo, file), line: i + 1, text: raw.trim() }] : [];
}));

export const isAscii = (b: Buffer): boolean => b.every(x => x < 0x80);

export const bodyBytes = async (body: unknown): Promise<Buffer> => {
	if (body === undefined || body === null) return Buffer.alloc(0);
	if (typeof body === 'string') return Buffer.from(body, 'utf8');
	if (Buffer.isBuffer(body)) return body;
	if (body instanceof Uint8Array) return Buffer.from(body);
	if (body instanceof ArrayBuffer) return Buffer.from(new Uint8Array(body));
	// FormData, Blob, URLSearchParams, a stream: serialise it the way fetch would.
	return Buffer.from(await new Response(body as ConstructorParameters<typeof Response>[0]).arrayBuffer());
};
