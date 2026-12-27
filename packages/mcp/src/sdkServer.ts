// The SDK server both transports use (HTTP: one per request, stdio: one per process). Its handlers are the tool registry; each tool call is one
// `dataApi` call, which hands the tool the `ApiAccess` of that call (ADR-0004 R-M4 §1).
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { CallToolRequestSchema, ErrorCode, ListToolsRequestSchema, McpError } from '@modelcontextprotocol/sdk/types.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import type { ApiAccess } from './data-api-client/index.ts';
import { argumentStage } from './precheck.ts';
import { isItemId } from './toolTable.ts';

export type { ApiAccess };

export const serverName = 'notestead-mcp';

export interface McpConfig {
	// The bearer token (the `mcp_token` secret).
	token: string;
	// Exact origins (scheme, host, port) a browser client may come from; a request without Origin is always accepted.
	allowedOrigins: string[];
	readOnly: boolean;
	// ADR-0008 (O20 = B), R-S7 §3: true lets a body hold https images and embeds. https links are always allowed. Default false.
	allowRemoteLinks?: boolean;
	// MCP_TIMEZONE (R-S3 §1): the zone a due date without an offset is read in. Absent: the process's zone.
	timezone?: string;
	// MCP_ALLOW_PERMANENT_DELETE (R-S4 §1): default false.
	allowPermanentDelete?: boolean;
	// MCP_MAX_ATTACHMENT_BYTES (R-M4 §6): decoded bytes of an attach_file. Default and maximum 7 340 032.
	maxAttachmentBytes?: number;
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

// ADR-0006 R-M5-S7 §11: a refusal whose text is the whole result text: ". Nothing was changed." is not added (a write may have reached the server).
export class WholeText {
	public readonly text: string;

	public constructor(text: string) {
		this.text = text;
	}
}

// A refusal or a failure whose text is our own (a constant, with only ids the caller gave): it is the result's text as it is.
export class ToolError extends Error {}

// ADR-0004 R-S7 §2 (M4-AC24): a tool that made several write requests failed after one of them had succeeded. `describe` builds the result's text
// from the refusal's first part (the mapper's text, or `Internal error`): it says what exists and how to finish, and never "Nothing was changed".
export class PartialSuccess extends Error {
	public readonly describe: (reason: string) => string;
	// R-S9 §4: the id of the item this call created and kept, for the audit line.
	public readonly createdId?: string;

	public constructor(cause: unknown, describe: (reason: string) => string, createdId?: string) {
		super('partial success', { cause });
		this.describe = describe;
		this.createdId = createdId;
	}
}

export interface McpTool {
	name: string;
	description: string;
	inputSchema: Record<string, unknown>;
	annotations?: { readOnlyHint?: boolean; destructiveHint?: boolean; idempotentHint?: boolean; openWorldHint?: boolean };
	// More `withApi` options for a call with these arguments (the search hold, the attachment hold).
	callOptions?: (args: Record<string, unknown>) => CallOptions;
	// A tool that changes data: hidden by `readOnly`, counted by the writes limit, run with `withApi(fn, { write: true })`.
	write: boolean;
	// R-M4 §4, R-S7 §1: a refusal of the arguments on their own, decided before the call's `withApi` (nothing is armed, nothing is sent): the text of the
	// refusal, or undefined.
	precheck?: (args: Record<string, unknown>) => string | undefined;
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
	// The version `initialize` reports. The stdio bin reads it from its package.json at run time (ADR-0006 R-M5-S7 §7); required, and a non-empty string: there is no fallback (ADR-0006 R-M5-S1 §7).
	version: string;
	tools: McpTool[];
	readOnly: boolean;
	dataApi: WithApi;
	log: (line: string) => void;
	// ADR-0004 R-S2 §5: the first part of a refusal's text, or undefined when the error is not one the caller recognises.
	describeRefusal?: (error: unknown) => string | WholeText | undefined;
	// ADR-0004 R-S6 §5: the text of the write-result item (`{"synced":false,"next_sync_eta":...}`), read after a write tool's call has settled.
	// Absent (stdio): write results carry no item.
	writeResultItem?: () => string;
}

type AuditResult = 'ok' | 'refused' | 'partial' | 'error';
interface Answer {
	result: CallToolResult;
	outcome: AuditResult;
	createdId?: string;
}

// R-S9 §4: every argument named `id` or ending in `_id` whose value is a 32-hex id, nested ones included, in argument order. Iterative (no recursion on
// the data's depth); only 32-hex values are ever kept.
const idArguments = (args: Record<string, unknown>): string[] => {
	const ids: string[] = [];
	const stack: unknown[] = [args];
	while (stack.length > 0) {
		const value = stack.pop();
		if (Array.isArray(value)) {
			for (let i = value.length - 1; i >= 0; i--) if (typeof value[i] === 'object' && value[i] !== null) stack.push(value[i]);
		} else if (typeof value === 'object' && value !== null) {
			const entries = Object.entries(value);
			for (const [key, v] of entries) if ((key === 'id' || key.endsWith('_id')) && isItemId(v) && !ids.includes(v)) ids.push(v);
			for (let i = entries.length - 1; i >= 0; i--) stack.push(entries[i][1]);
		}
	}
	return ids;
};

// The id of the item a successful create tool made: its first text item is the JSON result (`id`, or `resource_id` for attach_file).
const createdIdOf = (tool: string, result: ToolResult): string | undefined => {
	if (!tool.startsWith('create_') && tool !== 'attach_file') return undefined;
	const first = result.content.find(c => c.type === 'text');
	if (first?.type !== 'text') return undefined;
	try {
		const parsed = JSON.parse(first.text) as Record<string, unknown> | null;
		const id = parsed?.[tool === 'attach_file' ? 'resource_id' : 'id'];
		return isItemId(id) ? id : undefined;
	} catch {
		return undefined;
	}
};

export const refusalSuffix = '. Nothing was changed.';

export const createSdkServer = (options: SdkServerOptions): Server => {
	if (typeof options.version !== 'string' || options.version === '') throw new Error('createSdkServer: version is required (a non-empty string)');
	const registry = options.tools;
	const visible = (): McpTool[] => registry.filter(tool => !(options.readOnly && tool.write));
	const server = new Server({ name: serverName, version: options.version }, { capabilities: { tools: {} } });
	server.setRequestHandler(ListToolsRequestSchema, () => ({
		tools: visible().map(tool => ({ name: tool.name, description: tool.description, inputSchema: tool.inputSchema as { type: 'object' }, ...(tool.annotations ? { annotations: tool.annotations } : {}) })),
	}));
	// R-S9 §4: one line per `tools/call` of a write tool, once the answer is known. Ids only: 32-hex id arguments and the id of the item created.
	const audit = (tool: McpTool, args: Record<string, unknown>, outcome: AuditResult, createdId: string | undefined): void => {
		if (!tool.write) return;
		const ids = idArguments(args);
		if ((outcome === 'ok' || outcome === 'partial') && createdId !== undefined && isItemId(createdId) && !ids.includes(createdId)) ids.push(createdId);
		options.log(`MCP audit tool=${tool.name} result=${outcome} ids=${ids.length > 0 ? ids.join(',') : '-'}`);
	};
	const refusedResult = (text: string): Answer => ({ result: { content: [{ type: 'text', text }], isError: true }, outcome: 'refused' });
	const answer = async (tool: McpTool, rawArgs: Record<string, unknown>, seen: { declared?: Record<string, unknown> }): Promise<Answer> => {
		// R-S9 §0: the one precheck stage, then what existed before it (read-only, the tool's own refusals).
		const staged = argumentStage(tool.name, tool.inputSchema, rawArgs);
		// The arguments that survived step 0 (R-S9 addendum 3): the audit line's ids come only from these, whatever the result.
		seen.declared = staged.args;
		if ('refused' in staged) return refusedResult(staged.refused);
		const args = staged.args;
		if (options.readOnly && tool.write) return refusedResult('This Notestead MCP server is read-only (MCP_READ_ONLY); nothing was changed.');
		const refused = tool.precheck?.(args);
		if (refused !== undefined) return refusedResult(refused);
		try {
			if (tool.local) {
				const local = { ...await tool.local(args) };
				return { result: local, outcome: local.isError === true ? 'refused' : 'ok' };
			}
			const result = { ...await options.dataApi(api => tool.run(args, api), { write: tool.write, ...tool.callOptions?.(args) }) };
			if (result.isError === true) return { result, outcome: 'refused' };
			const createdId = createdIdOf(tool.name, result);
			// After the call has settled: the debounce is armed in `withApi`'s `finally` (R-M4 §4), and the item names the cycle it will start.
			if (tool.write && options.writeResultItem) return { result: { ...result, content: [...result.content, { type: 'text', text: options.writeResultItem() }] }, outcome: 'ok', createdId };
			return { result, outcome: 'ok', createdId };
		} catch (error) {
			if (error instanceof ToolError) return refusedResult(error.message);
			const cause = error instanceof PartialSuccess ? error.cause : error;
			options.log(`MCP tool ${tool.name} failed${error instanceof PartialSuccess ? ' after a partial success' : ''}: ${cause instanceof Error ? cause.name : 'error'}`);
			// Not relayed: the gate's or the CLI's text may name internals. Only what the injected mapper recognises is told (R-M4 §2).
			let told: string | WholeText | undefined;
			try {
				told = options.describeRefusal?.(cause);
			} catch {
				told = undefined;
			}
			const refusal = told instanceof WholeText ? told.text : told;
			if (error instanceof PartialSuccess) return { result: { content: [{ type: 'text', text: error.describe(refusal ?? 'Internal error') }], isError: true }, outcome: 'partial', createdId: error.createdId };
			if (refusal === undefined) return { result: { content: [{ type: 'text', text: 'Internal error' }], isError: true }, outcome: 'error' };
			return { result: { content: [{ type: 'text', text: told instanceof WholeText ? refusal : `${refusal}${refusalSuffix}` }], isError: true }, outcome: 'refused' };
		}
	};
	server.setRequestHandler(CallToolRequestSchema, async (request): Promise<CallToolResult> => {
		const tool = registry.find(t => t.name === request.params.name);
		if (!tool) throw new McpError(ErrorCode.InvalidParams, 'Unknown tool');
		const args = request.params.arguments ?? {};
		const seen: { declared?: Record<string, unknown> } = {};
		const { result, outcome, createdId } = await answer(tool, args, seen);
		audit(tool, seen.declared ?? {}, outcome, createdId);
		return result;
	});
	return server;
};
