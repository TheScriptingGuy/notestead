// The SDK server both transports use (HTTP: one per request, stdio: one per process). Its handlers are the tool registry; each tool call is one
// `dataApi` call, which hands the tool the `ApiAccess` of that call (ADR-0004 R-M4 §1).
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { CallToolRequestSchema, ErrorCode, ListToolsRequestSchema, McpError } from '@modelcontextprotocol/sdk/types.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import type { ApiAccess } from 'data-api-client';

export type { ApiAccess };

export const serverName = 'notestead-mcp';
export const serverVersion = '0.1.0';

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

export type ToolContent = { type: 'text'; text: string } | { type: 'image'; data: string; mimeType: string };

export interface ToolResult {
	content: ToolContent[];
	isError?: boolean;
	// Upstream's own result is passed on as it is.
	[key: string]: unknown;
}

// A refusal or a failure whose text is our own (a constant, with only ids the caller gave): it is the result's text as it is.
export class ToolError extends Error {}

export interface McpTool {
	name: string;
	description: string;
	inputSchema: Record<string, unknown>;
	annotations?: { readOnlyHint?: boolean; destructiveHint?: boolean; idempotentHint?: boolean; openWorldHint?: boolean };
	// More `withApi` options for a call with these arguments (the search hold, the attachment hold).
	callOptions?: (args: Record<string, unknown>) => CallOptions;
	// A tool that changes data: hidden by `readOnly`, counted by the writes limit, run with `withApi(fn, { write: true })`.
	write: boolean;
	run: (args: Record<string, unknown>, api: ApiAccess) => Promise<ToolResult>;
	// A tool that never touches the Data API (the sync tools): it runs without a `dataApi` call, so it never holds a token or waits for a cycle.
	local?: (args: Record<string, unknown>) => Promise<ToolResult>;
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

export interface SdkServerOptions {
	tools: McpTool[];
	readOnly: boolean;
	dataApi: WithApi;
	log: (line: string) => void;
	// ADR-0004 R-S2 §5: the first part of a refusal's text, or undefined when the error is not one the caller recognises.
	describeRefusal?: (error: unknown) => string | undefined;
	// ADR-0004 R-S6 §5: the text of the write-result item (`{"synced":false,"next_sync_eta":...}`), read after a write tool's call has settled.
	// Absent (stdio): write results carry no item.
	writeResultItem?: () => string;
}

export const refusalSuffix = '. Nothing was changed.';

export const createSdkServer = (options: SdkServerOptions): Server => {
	const registry = options.tools;
	const visible = (): McpTool[] => registry.filter(tool => !(options.readOnly && tool.write));
	const server = new Server({ name: serverName, version: serverVersion }, { capabilities: { tools: {} } });
	server.setRequestHandler(ListToolsRequestSchema, () => ({
		tools: visible().map(tool => ({ name: tool.name, description: tool.description, inputSchema: tool.inputSchema as { type: 'object' }, ...(tool.annotations ? { annotations: tool.annotations } : {}) })),
	}));
	server.setRequestHandler(CallToolRequestSchema, async (request): Promise<CallToolResult> => {
		const tool = registry.find(t => t.name === request.params.name);
		if (!tool) throw new McpError(ErrorCode.InvalidParams, 'Unknown tool');
		if (options.readOnly && tool.write) return { content: [{ type: 'text', text: 'This Notestead MCP server is read-only (MCP_READ_ONLY); nothing was changed.' }], isError: true };
		const args = request.params.arguments ?? {};
		try {
			if (tool.local) return { ...await tool.local(args) };
			const result = { ...await options.dataApi(api => tool.run(args, api), { write: tool.write, ...tool.callOptions?.(args) }) };
			// After the call has settled: the debounce is armed in `withApi`'s `finally` (R-M4 §4), and the item names the cycle it will start.
			if (tool.write && result.isError !== true && options.writeResultItem) return { ...result, content: [...result.content, { type: 'text', text: options.writeResultItem() }] };
			return result;
		} catch (error) {
			if (error instanceof ToolError) return { content: [{ type: 'text', text: error.message }], isError: true };
			options.log(`MCP tool ${tool.name} failed: ${error instanceof Error ? error.name : 'error'}`);
			// Not relayed: the gate's or the CLI's text may name internals. Only what the injected mapper recognises is told (R-M4 §2).
			let refusal: string | undefined;
			try {
				refusal = options.describeRefusal?.(error);
			} catch {
				refusal = undefined;
			}
			return { content: [{ type: 'text', text: refusal === undefined ? 'Internal error' : `${refusal}${refusalSuffix}` }], isError: true };
		}
	});
	return server;
};
