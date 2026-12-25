// The two sync tools (ADR-0004 Decision 3, R-S6 §3, §4). They answer from the supervisor's sync seam, never through `withApi`: they hold no
// Data API token and do not wait for a cycle's queue (M4-AC20). They are not write tools: listed under MCP_READ_ONLY, not counted by the
// writes limit, and without the write-result item.
import type { McpSync } from './index.ts';
import { ToolError } from './sdkServer.ts';
import type { McpTool, ToolResult } from './sdkServer.ts';

const result = (value: unknown): ToolResult => ({ content: [{ type: 'text', text: JSON.stringify(value) }] });
const unused = (): Promise<ToolResult> => Promise.reject(new Error('a local tool runs without the Data API'));

export const syncTools = (sync: McpSync): McpTool[] => [
	{
		name: 'sync_now',
		description: 'Sync with the Joplin Server now: runs a sync cycle, or joins the one already running. With wait true (the default) it answers when the cycle ends, with its result; if that takes longer than the server allows, it answers {state: "running", cycle} and the cycle goes on (check it with sync_status). With wait false it answers at once.',
		inputSchema: { type: 'object', properties: { wait: { type: 'boolean', description: 'Wait for the cycle to end (default true).' } } },
		annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
		write: false,
		run: unused,
		local: async args => {
			if (args.wait !== undefined && typeof args.wait !== 'boolean') throw new ToolError('"wait" must be a boolean');
			return result(await sync.syncNow(args.wait !== false));
		},
	},
	{
		name: 'sync_status',
		description: 'The sync status of this Notestead server: the same fields as its /status endpoint (state, lastSync with its cycle number, nextSyncAt, cycle, ...). Cycle N is done when lastSync.cycle is at least N.',
		inputSchema: { type: 'object', properties: {} },
		annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
		write: false,
		run: unused,
		local: async () => result(sync.status()),
	},
];
