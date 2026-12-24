// The S2 registry (ADR-0004 Decision 2, R-S2 §2-§4): the ten tools. Each is answered by upstream's `/mcp` once its `tools/list` has been
// captured (the passthrough: upstream's description and schema, our annotations), and by the REST fallback before that, when upstream
// does not list it, and always on stdio. Both paths share M4-AC22's guard, which runs inside the tool's one `withApi` call.
import { DataApiHttpError, errorOf } from 'data-api-client';
import type { ApiAccess, DataApiClient } from 'data-api-client';
import { encryptedListItem, allItems, guardNote } from './encryptedGuard.ts';
import { createFallback } from './fallback.ts';
import type { McpTool, ToolResult, WithApi } from './sdkServer.ts';
import { callOptionsOf, toolTable } from './toolTable.ts';
import type { ToolRow } from './toolTable.ts';

export interface RegistryOptions {
	client: DataApiClient;
	// false: nothing is ever sent to upstream's `/mcp` (MCP_PASSTHROUGH=false, and stdio).
	passthrough: boolean;
	dataApi: WithApi;
	log: (line: string) => void;
}

export interface Registry {
	// The tools as they are now: captured descriptors where upstream gave them.
	tools: () => McpTool[];
	// One `withApi` call, one `tools/list` to upstream. true: the captured list is replaced; false: it is kept.
	captureUpstream: () => Promise<boolean>;
}

interface Descriptor {
	description: string;
	inputSchema: Record<string, unknown>;
}

const schema = (properties: Record<string, unknown>, required: string[] = []): Record<string, unknown> => ({ type: 'object', properties, ...(required.length ? { required } : {}) });
const id = (text: string): Record<string, unknown> => ({ type: 'string', description: text });

// What the fallback says about itself (our own words) while upstream's list is not captured.
export const fallbackDescriptors: Record<string, Descriptor> = {
	search_notes: { description: 'Search notes with Joplin search syntax. Returns matching notes with id, title, notebook id, update time and a snippet.', inputSchema: schema({ query: { type: 'string', description: 'The search query.' }, limit: { type: 'integer', description: 'Maximum number of results (1 to 100).', minimum: 1, maximum: 100 } }, ['query']) },
	read_note: { description: 'Read a note by id: title, Markdown body, notebook, tags and times. Use offset and max_chars to page through a long body.', inputSchema: schema({ id: id('The note id (32-character hex).'), offset: { type: 'integer', minimum: 0, description: 'Where in the body to start.' }, max_chars: { type: 'integer', minimum: 0, description: 'Maximum characters of the body to return; 0 or omitted for all.' } }, ['id']) },
	read_image: { description: 'View an image attachment (PNG, JPEG, GIF or WebP, up to 5 MiB), unresized.', inputSchema: schema({ id: id('The attachment id (32-character hex).'), resolution: { type: 'string', enum: ['low', 'medium', 'high'], description: 'Ignored by the REST fallback.' } }, ['id']) },
	list_notebooks: { description: 'List all notebooks with their ids, titles, parent ids and note counts.', inputSchema: schema({}) },
	list_tags: { description: 'List the tags that have at least one note.', inputSchema: schema({}) },
	create_note: { description: 'Create a note. Without notebook_id it goes to the default notebook.', inputSchema: schema({ title: { type: 'string', description: 'Note title.' }, body: { type: 'string', description: 'Note body in Markdown.' }, notebook_id: id('Notebook id; see list_notebooks.'), is_todo: { type: 'boolean', description: 'Create a to-do.' } }, ['title']) },
	update_note: { description: 'Change a note. Only the fields given change. Use append, prepend or replace_text for small edits; body replaces the whole body.', inputSchema: schema({ id: id('The note id.'), title: { type: 'string' }, body: { type: 'string', description: 'The whole new body.' }, append: { type: 'string', description: 'Text added after the body.' }, prepend: { type: 'string', description: 'Text added before the body.' }, replace_text: { type: 'object', description: 'Replace the single place where "find" occurs.', properties: { find: { type: 'string' }, replace: { type: 'string' } }, required: ['find', 'replace'] }, notebook_id: id('Move the note to this notebook.'), todo_completed: { type: 'boolean' } }, ['id']) },
	delete_note: { description: 'Move a note to the trash. It is not removed for good and can be restored.', inputSchema: schema({ id: id('The note id.') }, ['id']) },
	manage_tags: { description: 'Add or remove tags on a note by title. Tags that do not exist are created.', inputSchema: schema({ note_id: id('The note id.'), add: { type: 'array', items: { type: 'string' } }, remove: { type: 'array', items: { type: 'string' } } }, ['note_id']) },
	create_notebook: { description: 'Create a notebook, optionally inside another one.', inputSchema: schema({ title: { type: 'string' }, parent_id: id('The parent notebook id.') }, ['title']) },
};

const disabledMark = '(Disabled tool)';

export const createRegistry = (options: RegistryOptions): Registry => {
	const { client, passthrough, dataApi, log } = options;
	const fallback = createFallback(client);
	let captured = new Map<string, Descriptor>();
	let rpcId = 0;

	const forward = (name: string) => async (args: Record<string, unknown>, api: ApiAccess): Promise<ToolResult> => {
		const response = await client.mcp(api, { jsonrpc: '2.0', id: ++rpcId, method: 'tools/call', params: { name, arguments: args } });
		if (response.status !== 200) throw new DataApiHttpError('POST', '/mcp', response.status, errorOf(response));
		const message = response.json as { result?: unknown; error?: unknown } | undefined;
		// A JSON-RPC error carries upstream's text (it may name internals): not relayed (R-M4 §2).
		if (!message || message.error !== undefined || typeof message.result !== 'object' || message.result === null || !Array.isArray((message.result as { content?: unknown }).content)) {
			throw new Error('upstream MCP call failed');
		}
		return message.result as ToolResult;
	};

	const guarded = (row: ToolRow, run: (args: Record<string, unknown>, api: ApiAccess) => Promise<ToolResult>, extraForLists: boolean): McpTool['run'] => async (args, api) => {
		if (row.guardId) await guardNote(client, api, args[row.guardId]);
		const result = await run(args, api);
		// The fallback's list tools add their own item; the forwarded ones get it here.
		if (!extraForLists || !row.listKind || result.isError === true) return result;
		const path = row.listKind === 'notebooks' ? '/folders' : '/tags';
		const extra = await encryptedListItem(client, api, row.listKind, await allItems(client, api, path, { fields: 'id,encryption_applied' }));
		return extra.length ? { ...result, content: [...result.content, ...extra] } : result;
	};

	const tools = (): McpTool[] => toolTable.map(row => {
		const up = captured.get(row.name);
		const descriptor = up ?? fallbackDescriptors[row.name];
		const run = up ? guarded(row, forward(row.name), true) : guarded(row, fallback[row.name], false);
		return { name: row.name, description: descriptor.description, inputSchema: descriptor.inputSchema, annotations: row.annotations, write: row.write, callOptions: args => callOptionsOf(row, args), run };
	});

	const captureUpstream = async (): Promise<boolean> => {
		if (!passthrough) return false;
		try {
			const response = await dataApi(api => client.mcp(api, { jsonrpc: '2.0', id: ++rpcId, method: 'tools/list' }));
			const listed = (response.json as { result?: { tools?: unknown } } | undefined)?.result?.tools;
			if (response.status !== 200 || !Array.isArray(listed)) throw new Error('no tools/list');
			const next = new Map<string, Descriptor>();
			for (const entry of listed as Record<string, unknown>[]) {
				const name = entry?.name;
				if (typeof name !== 'string' || !toolTable.some(row => row.name === name)) continue;
				const { description, inputSchema } = entry;
				// A tool upstream lists as disabled is served by the fallback.
				if (typeof description !== 'string' || description === '' || description.includes(disabledMark) || typeof inputSchema !== 'object' || inputSchema === null) continue;
				next.set(name, { description, inputSchema: inputSchema as Record<string, unknown> });
			}
			if (next.size === 0) throw new Error('no allow-listed tool');
			captured = next;
			log(`MCP upstream tools captured: ${next.size} of ${toolTable.length}`);
			return true;
		} catch (error) {
			log(`MCP upstream capture failed: ${error instanceof Error ? error.name : 'error'}; the previous list stays`);
			return false;
		}
	};

	return { tools, captureUpstream };
};
