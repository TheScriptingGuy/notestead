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

export interface SdkServerOptions {
	tools: McpTool[];
	readOnly: boolean;
	dataApi: WithApi;
	log: (line: string) => void;
}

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
			return { ...await options.dataApi(api => tool.run(args, api), { write: tool.write }) };
		} catch (error) {
			// Not relayed: the gate's or the CLI's text may name internals (R-M4 §2 gives the refusal texts to the tools' story).
			options.log(`MCP tool ${tool.name} failed: ${error instanceof Error ? error.name : 'error'}`);
			return { content: [{ type: 'text', text: 'Internal error' }], isError: true };
		}
	});
	return server;
};
