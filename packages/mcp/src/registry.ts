// The S2 registry (ADR-0004 Decision 2, R-S2 §2-§4): the ten tools. Each is answered by upstream's `/mcp` once its `tools/list` has been
// captured (the passthrough: upstream's description and schema, our annotations), and by the REST fallback before that, when upstream
// does not list it, and always on stdio. Both paths share M4-AC22's guard, which runs inside the tool's one `withApi` call.
import { DataApiHttpError, errorOf } from './data-api-client/index.ts';
import type { ApiAccess, DataApiClient } from './data-api-client/index.ts';
import { bodyPrecheck, partialRefusal } from './bodyGuard.ts';
import { parseDue, processTimezone } from './due.ts';
import { attachTrashDescriptors, attachTrashPrecheck, createAttachTrashTools, defaultMaxAttachmentBytes } from './attachTrashTools.ts';
import { encryptedListItem, allItems, failure, guardNote, guardResource } from './encryptedGuard.ts';
import { createFallback } from './fallback.ts';
import { createFolderTagTools, folderTagDescriptors, folderTagPrecheck } from './folderTagTools.ts';
import { ToolError } from './sdkServer.ts';
import type { McpTool, ToolResult, WithApi } from './sdkServer.ts';
import { callOptionsOf, isItemId, toolTable } from './toolTable.ts';
import { computeUpdatedBody, isPartial } from './updateBody.ts';
import type { ToolRow } from './toolTable.ts';

export interface RegistryOptions {
	client: DataApiClient;
	// false: nothing is ever sent to upstream's `/mcp` (MCP_PASSTHROUGH=false, and stdio).
	passthrough: boolean;
	dataApi: WithApi;
	log: (line: string) => void;
	// MCP_ALLOW_REMOTE_LINKS (NOTESTEAD_ALLOW_REMOTE_LINKS on stdio): https images and embeds in a body. Default false.
	allowRemoteLinks?: boolean;
	// MCP_TIMEZONE (NOTESTEAD_TIMEZONE on stdio): the zone a due date without an offset is read in. Default: the process's.
	timezone?: string;
	// MCP_ALLOW_PERMANENT_DELETE (NOTESTEAD_ALLOW_PERMANENT_DELETE on stdio): delete_tag, and delete_notebook with `permanent`. Default false.
	allowPermanentDelete?: boolean;
	// MCP_MAX_ATTACHMENT_BYTES (NOTESTEAD_MAX_ATTACHMENT_BYTES on stdio): decoded bytes of an attach_file. Default and maximum 7 340 032.
	maxAttachmentBytes?: number;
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
	set_todo_due: { description: 'Set or clear the due date (alarm) of a to-do. A plain note becomes a to-do. Pass null to clear it.', inputSchema: schema({ note_id: id('The note id.'), due: { type: ['string', 'integer', 'null'], description: 'ISO-8601 date and time (2027-01-15T09:00, or with an offset), or epoch milliseconds; null clears the due date.' } }, ['note_id', 'due']) },
	set_todo_completed: { description: 'Mark a to-do completed, or reopen it. A note that is not a to-do is refused.', inputSchema: schema({ note_id: id('The note id.'), completed: { type: 'boolean', description: 'true completes the to-do, false reopens it.' } }, ['note_id', 'completed']) },
	create_notebook: { description: 'Create a notebook, optionally inside another one.', inputSchema: schema({ title: { type: 'string' }, parent_id: id('The parent notebook id.') }, ['title']) },
};

const disabledMark = '(Disabled tool)';

// R-S7 §1: one in-process lock for the write tools, so two parallel calls can't form a refused target between them. Taken inside the call's
// `withApi`, before its first Data API request, and released after its last. A queued call holds no Data API state.
const createLock = (): <T>(fn: () => Promise<T>) => Promise<T> => {
	let tail: Promise<void> = Promise.resolve();
	return async fn => {
		const before = tail;
		let release!: () => void;
		tail = new Promise<void>(resolve => {
			release = resolve;
		});
		await before;
		try {
			return await fn();
		} finally {
			release();
		}
	};
};

export const createRegistry = (options: RegistryOptions): Registry => {
	const { client, passthrough, dataApi, log } = options;
	const sanitizer = { allowRemoteLinks: options.allowRemoteLinks === true };
	const timeZone = options.timezone ?? processTimezone();
	const allowPermanentDelete = options.allowPermanentDelete === true;
	const maxAttachmentBytes = options.maxAttachmentBytes ?? defaultMaxAttachmentBytes;
	const fallback = { ...createFallback(client, sanitizer, timeZone), ...createFolderTagTools(client), ...createAttachTrashTools(client, sanitizer) };
	// create_todo's description names the zone, so a model can't misread a time without an offset (QA's I2).
	const createTodoDescriptor: Descriptor = {
		description: `Create a to-do (a note with an alarm). due is ISO-8601, such as 2027-01-15T09:00, read as ${timeZone} time when it has no offset; an offset (2027-01-15T09:00+02:00) is always honoured, and so are epoch milliseconds. A date without a time is refused. Tags that do not exist are created.`,
		inputSchema: schema({ title: { type: 'string', description: 'To-do title.' }, body: { type: 'string', description: 'To-do body in Markdown.' }, notebook_id: id('Notebook id; see list_notebooks. Without it the default notebook is used.'), due: { type: ['string', 'integer'], description: `Due date and time; read as ${timeZone} time without an offset.` }, tags: { type: 'array', items: { type: 'string' }, description: 'Tag titles to attach.' } }, ['title']),
	};
	const descriptorFor = (name: string): Descriptor => (name === 'create_todo' ? createTodoDescriptor : fallbackDescriptors[name] ?? folderTagDescriptors[name] ?? attachTrashDescriptors[name]);
	// Before `withApi` (R-M4 §4): the body arguments (R-S7) and the due date (R-S3 §4), each refused on its own.
	const precheck = (name: string, args: Record<string, unknown>): string | undefined => {
		const body = bodyPrecheck(name, args, sanitizer);
		if (body !== undefined) return body;
		const early = folderTagPrecheck(name, args, allowPermanentDelete) ?? attachTrashPrecheck(name, args, maxAttachmentBytes);
		if (early !== undefined) return early;
		if (name !== 'create_todo' && name !== 'set_todo_due') return undefined;
		if (name === 'set_todo_due' && args.due === undefined) return 'Missing "due" parameter: give a date, or null to clear it. Nothing was changed.';
		if (args.due === undefined || args.due === null) return undefined;
		try {
			parseDue(args.due, timeZone);
			return undefined;
		} catch (error) {
			return `${error instanceof Error ? error.message : 'Invalid due'}. Nothing was changed.`;
		}
	};
	const writeLock = createLock();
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

	// R-S7 §1, the passthrough's half of the in-call check (the fallback's `update_note` does it with the note it already loads): read the stored body
	// and judge the body the forwarded call will produce, on the targets it adds. A note that is not there is upstream's to report.
	const checkPartialUpdate = async (args: Record<string, unknown>, api: ApiAccess): Promise<void> => {
		if (!isPartial(args) || !isItemId(args.id)) return;
		const path = `/notes/${args.id}`;
		const response = await client.get(api, path, { fields: 'body' });
		if (response.status === 404) return;
		if (response.status !== 200) throw failure('GET', path, response.status, response);
		const stored = String((response.json as { body?: unknown } | undefined)?.body ?? '');
		let computed: string;
		try {
			computed = computeUpdatedBody(stored, args);
		} catch {
			// A `replace_text` that doesn't match: upstream says so in its own words.
			return;
		}
		const refused = partialRefusal(stored, computed, sanitizer);
		if (refused !== undefined) throw new ToolError(refused);
	};

	const guarded = (row: ToolRow, run: (args: Record<string, unknown>, api: ApiAccess) => Promise<ToolResult>, extraForLists: boolean, before?: (args: Record<string, unknown>, api: ApiAccess) => Promise<void>): McpTool['run'] => async (args, api) => {
		const note = row.guardId ? await guardNote(client, api, args[row.guardId]) : undefined;
		// R-S5 §3: upstream's read_note and delete_note refuse a conflict copy, ours serve it: the guard's own read routed the call, in both modes.
		if (note?.conflict === true && row.conflictServed) return fallback[row.name](args, api);
		if (row.guardResource) await guardResource(client, api, args[row.guardResource]);
		await before?.(args, api);
		const result = await run(args, api);
		// The fallback's list tools add their own item; the forwarded ones get it here.
		if (!extraForLists || !row.listKind || result.isError === true) return result;
		const path = row.listKind === 'notebooks' ? '/folders' : '/tags';
		const extra = await encryptedListItem(client, api, row.listKind, await allItems(client, api, path, { fields: 'id,encryption_applied' }));
		return extra.length ? { ...result, content: [...result.content, ...extra] } : result;
	};

	const tools = (): McpTool[] => toolTable.map(row => {
		const up = captured.get(row.name);
		const descriptor = up ?? descriptorFor(row.name);
		const checked = up ? guarded(row, forward(row.name), true, row.name === 'update_note' ? checkPartialUpdate : undefined) : guarded(row, fallback[row.name], false);
		// The write tools run one at a time (R-S7 §1): the lock is taken before the call's first Data API request, the encryption probe included.
		const run: McpTool['run'] = row.write ? (args, api) => writeLock(() => checked(args, api)) : checked;
		return { name: row.name, description: descriptor.description, inputSchema: descriptor.inputSchema, annotations: row.annotations, write: row.write, callOptions: args => callOptionsOf(row, args), precheck: row.write || row.ours ? args => precheck(row.name, args) : undefined, run };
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
				if (typeof name !== 'string' || !toolTable.some(row => row.name === name && row.ours !== true)) continue;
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
