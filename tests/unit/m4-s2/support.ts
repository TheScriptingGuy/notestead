// Unit harness for M4-S2 (docs/test-plans/M4-S2.md §Seams). The MCP server of packages/mcp with its own tool registry (no `tools`
// option: the S2 registry, passthrough plus REST fallback), served by a real node:http server, and a STUB of the CLI's Data API on
// 127.0.0.1 that records every request: upstream `/mcp` (JSON-RPC: tools/list from the committed snapshot plus never-served
// extras, tools/call answered by a configurable handler) and the REST routes the fallback uses (an in-memory store).
// `dataApi` is a withApi stand-in: each call gets a fresh ApiAccess pointing at the stub (a new token per call, as the
// rotating supervisor token) and records its options.
// Seams read here (plan §Seams): createMcpServer({ …, passthrough?: boolean }) and handle.captureUpstream(): Promise<boolean>.
import { createServer } from 'node:http';
import type { IncomingMessage, Server, ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { randomBytes } from 'node:crypto';
import { allowedOrigin, loadMcpModule, newToken } from '../m4-s1a/support.ts';
import type { ApiAccess, CallOptions, McpTool, WithApi } from '../m4-s1a/support.ts';
import { loadSnapshot, neverServed } from '../../support/m4s2Tools.ts';

export interface StubRequest {
	method: string;
	path: string;
	query: Record<string, string>;
	body: string;
	json?: unknown;
	tokenLast: boolean;
	// M4-S5: the raw request bytes (a multipart upload is binary), and its parts when it is multipart/form-data.
	bytes: Buffer;
	contentType: string;
	multipart?: MultipartPart[];
}

// M4-S5: one part of a multipart/form-data body (POST /resources: `props` JSON and the `data` file).
export interface MultipartPart {
	name: string;
	filename?: string;
	contentType?: string;
	data: Buffer;
}

export interface StoreItem {
	id: string;
	title: string;
	mime?: string;
	size?: number;
	body?: string;
	parent_id?: string;
	is_todo?: number;
	// M4-S3: to-do fields a test seeds (a completed to-do, a due date).
	todo_due?: number;
	todo_completed?: number;
	encryption_applied?: number;
	deleted_time?: number;
	// M4-S4: upstream's custom order (`order` DESC, then `user_created_time` DESC) and the time a reorder must keep (QA's I10).
	order?: number;
	user_created_time?: number;
	user_updated_time?: number;
	is_conflict?: number;
	// M4-S4 R-S4 §6: a shared notebook.
	share_id?: string;
	// M4-S5: a conflict copy's original, a resource's blob state (ADR-0003 A9 §1), a revision's fields.
	conflict_original_id?: string;
	updated_time?: number;
	created_time?: number;
	encryption_blob_encrypted?: number;
	item_type?: number;
	item_id?: string;
	item_updated_time?: number;
	title_diff?: string;
	body_diff?: string;
	metadata_diff?: string;
	encryption_cipher_text?: string;
}

export interface StubOptions {
	// Upstream /mcp: 'up' (default), 'down' (500 to everything), 'absent' (404, as mcp.enabled=false answers 403/404).
	upstream?: 'up' | 'down' | 'absent';
	// The upstream tools/list entries (default: the snapshot plus semantic_search_notes and the editor tools).
	upstreamTools?: Record<string, unknown>[];
	// tools/call on upstream: the JSON-RPC response object to return (default: a text result naming the tool and arguments).
	onToolCall?: (name: string, args: Record<string, unknown>, id: unknown) => Record<string, unknown>;
	// Every REST (non-/mcp) request gets this answer instead (the gateway's 503s, R-S1b §6; rt06).
	restAnswer?: { status: number; body: string; headers?: Record<string, string> };
	// M4-S7 (F-S2-1): a per-request answer for REST requests; undefined lets the request through to the store. Applied after `restAnswer`.
	restAnswerFor?: (req: { method: string; path: string }) => { status: number; body: string; headers?: Record<string, string> } | undefined;
	// M4-S7 (R-S7 §1, the serialisation row): a matching request is parked, unanswered and not yet applied, until release() lets the
	// oldest parked one through. A gate, not a timer.
	hold?: (req: { method: string; path: string; json?: unknown }) => boolean;
	// M4-S5: list routes filter as upstream's do (cli-v3.7.1 routes/notes.ts:500-501, routes/folders.ts:13-32): GET /notes hides trashed notes
	// unless include_deleted=1 and conflict copies unless include_conflicts=1; GET /folders and GET /folders/:id/notes hide trashed items unless
	// include_deleted=1. Off by default: earlier rows prove that our tools filter by themselves.
	upstreamFilters?: boolean;
}

export interface Stub {
	url: string;
	requests: StubRequest[];
	notes: Map<string, StoreItem>;
	folders: Map<string, StoreItem>;
	tags: Map<string, StoreItem>;
	// tag id → note ids (POST /tags/:id/notes, DELETE /tags/:id/notes/:nid); upstream's list_tags lists only tags with notes.
	tagNotes: Map<string, Set<string>>;
	// resource id → its bytes (GET /resources/:id/file); the metadata is in `resources`.
	resources: Map<string, StoreItem>;
	files: Map<string, Buffer>;
	// M4-S5: GET /revisions (upstream lists every revision; it has no item_id filter).
	revisions: Map<string, StoreItem>;
	set: (o: Partial<StubOptions>) => void;
	// M4-S7: the number of parked requests (StubOptions.hold), and letting the oldest one through.
	held: () => number;
	release: () => void;
	close: () => Promise<void>;
}

const hex32 = (): string => randomBytes(16).toString('hex');

export const defaultUpstreamTools = (): Record<string, unknown>[] => [
	...loadSnapshot().tools.map(t => ({ ...t })),
	...neverServed.map(name => ({ name, description: `(Disabled tool) ${name}`, inputSchema: { type: 'object', properties: {} } })),
];

// M4-S4 R-S4 §6: upstream's virtual folders (cli-v3.7.1 models/Folder.ts:1003-1007, conflictFolder() and getTrashFolder()).
const virtualFolders: Record<string, StoreItem> = {
	c04f1c7c04f1c7c04f1c7c04f1c7c04f: { id: 'c04f1c7c04f1c7c04f1c7c04f1c7c04f', title: 'Conflicts', parent_id: '', share_id: '', deleted_time: 0, encryption_applied: 0 },
	de1e7ede1e7ede1e7ede1e7ede1e7ede: { id: 'de1e7ede1e7ede1e7ede1e7ede1e7ede', title: 'Trash', parent_id: '', share_id: '', deleted_time: 0, encryption_applied: 0 },
};

// M4-S4: `order_by` (one field) and `order_dir`, as upstream's paginatedResults applies them; without `order_by`, the store's order.
const ordered = (list: StoreItem[], query: Record<string, string>): StoreItem[] => {
	const by = query.order_by;
	if (!by) return list;
	const dir = (query.order_dir ?? 'ASC').toUpperCase() === 'DESC' ? -1 : 1;
	const key = (item: StoreItem): number | string => (item as unknown as Record<string, number | string | undefined>)[by] ?? 0;
	return [...list].sort((a, b) => (key(a) < key(b) ? -dir : key(a) > key(b) ? dir : 0));
};

// M4-S5: a multipart/form-data body split into its parts (enough for what fetch's FormData sends).
export const parseMultipart = (bytes: Buffer, contentType: string): MultipartPart[] => {
	const m = /boundary=(?:"([^"]+)"|([^;\s]+))/i.exec(contentType);
	if (!m) return [];
	const boundary = Buffer.from(`--${m[1] ?? m[2]}`);
	const parts: MultipartPart[] = [];
	let start = bytes.indexOf(boundary);
	while (start >= 0) {
		const next = bytes.indexOf(boundary, start + boundary.length);
		if (next < 0) break;
		let part = bytes.subarray(start + boundary.length, next);
		if (part[0] === 13 && part[1] === 10) part = part.subarray(2);
		if (part.length >= 2 && part[part.length - 2] === 13 && part[part.length - 1] === 10) part = part.subarray(0, part.length - 2);
		const sep = part.indexOf('\r\n\r\n');
		if (sep >= 0) {
			const headers = Object.fromEntries(part.subarray(0, sep).toString('utf8').split('\r\n').map(l => [l.slice(0, l.indexOf(':')).trim().toLowerCase(), l.slice(l.indexOf(':') + 1).trim()]));
			const disposition = headers['content-disposition'] ?? '';
			const filename = /\bfilename="([^"]*)"/.exec(disposition)?.[1];
			parts.push({ name: /\bname="([^"]*)"/.exec(disposition)?.[1] ?? '', ...(filename === undefined ? {} : { filename }), ...(headers['content-type'] ? { contentType: headers['content-type'] } : {}), data: Buffer.from(part.subarray(sep + 4)) });
		}
		start = next;
	}
	return parts;
};

// The mime upstream's POST /resources stores: from the uploaded file name's extension (cli-v3.7.1 shim-init-node.ts createResourceFromPath,
// mimeUtils.fromFilename), never from the part's Content-Type or the props. A subset of upstream's table.
export const mimeFromFilename = (name: string): string => {
	const ext = (/\.([A-Za-z0-9]+)$/.exec(name)?.[1] ?? '').toLowerCase();
	return ({ png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', txt: 'text/plain', pdf: 'application/pdf' } as Record<string, string>)[ext] ?? 'application/octet-stream';
};

const send = (res: ServerResponse, status: number, value: unknown): void => {
	const body = JSON.stringify(value);
	res.writeHead(status, { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) });
	res.end(body);
};

export const startStub = async (initial: StubOptions = {}): Promise<Stub> => {
	let opts: StubOptions = { upstream: 'up', ...initial };
	const requests: StubRequest[] = [];
	const notes = new Map<string, StoreItem>();
	const folders = new Map<string, StoreItem>();
	const tags = new Map<string, StoreItem>();
	const tagNotes = new Map<string, Set<string>>();
	const resources = new Map<string, StoreItem>();
	const files = new Map<string, Buffer>();
	const revisions = new Map<string, StoreItem>();
	const collection = (kind: string): Map<string, StoreItem> | undefined => ({ notes, folders, tags, resources, revisions } as Record<string, Map<string, StoreItem>>)[kind];
	// M4-S5 (StubOptions.upstreamFilters): upstream's list filters.
	const filtered = (kind: string, list: StoreItem[], query: Record<string, string>): StoreItem[] => {
		if (!opts.upstreamFilters) return list;
		const deleted = (i: StoreItem): boolean => Number(i.deleted_time ?? 0) > 0;
		if (kind === 'notes') return list.filter(i => (query.include_deleted === '1' || !deleted(i)) && (query.include_conflicts === '1' || i.is_conflict !== 1));
		if (kind === 'folders') return list.filter(i => query.include_deleted === '1' || !deleted(i));
		return list;
	};

	const handler = (req: IncomingMessage, res: ServerResponse, raw: string, bytes: Buffer): void => {
		const url = new URL(req.url ?? '/', 'http://stub');
		const query = Object.fromEntries(url.searchParams.entries());
		const keys = [...url.searchParams.keys()];
		let json: unknown;
		try {
			json = raw ? JSON.parse(raw) : undefined;
		} catch {
			json = undefined;
		}
		const contentType = String(req.headers['content-type'] ?? '');
		const multipart = contentType.toLowerCase().startsWith('multipart/form-data') ? parseMultipart(bytes, contentType) : undefined;
		requests.push({ method: req.method ?? 'GET', path: url.pathname, query, body: raw, json, tokenLast: keys[keys.length - 1] === 'token', bytes, contentType, ...(multipart ? { multipart } : {}) });
		if (url.pathname === '/mcp') {
			if (opts.upstream === 'down') return send(res, 500, { error: 'stub upstream down' });
			if (opts.upstream === 'absent') return send(res, 403, { error: 'MCP server is disabled' });
			const message = json as { id?: unknown; method?: string; params?: { name?: string; arguments?: Record<string, unknown> } };
			if (message?.method === 'tools/list') return send(res, 200, { jsonrpc: '2.0', id: message.id, result: { tools: opts.upstreamTools ?? defaultUpstreamTools() } });
			if (message?.method === 'tools/call') {
				const name = message.params?.name ?? '';
				const args = message.params?.arguments ?? {};
				return send(res, 200, opts.onToolCall ? opts.onToolCall(name, args, message.id) : { jsonrpc: '2.0', id: message.id, result: { content: [{ type: 'text', text: JSON.stringify({ upstream: name, args }) }] } });
			}
			return send(res, 200, { jsonrpc: '2.0', id: message?.id ?? null, result: {} });
		}
		const fixed = opts.restAnswer ?? opts.restAnswerFor?.({ method: req.method ?? 'GET', path: url.pathname });
		if (fixed) {
			res.writeHead(fixed.status, { 'Content-Type': 'application/json', ...(fixed.headers ?? {}) });
			res.end(fixed.body);
			return;
		}
		const [, kind, id, sub] = url.pathname.split('/');
		const items = collection(kind);
		if (items) {
			// Sub-routes the fallback may use: GET /notes/:id/tags, GET /folders/:id/notes, GET /tags/:id/notes, POST /tags/:id/notes
			// {id}, DELETE /tags/:id/notes/:nid.
			if (id && sub) {
				if (!items.get(id)) return send(res, 404, { error: 'Not Found' });
				const nid = url.pathname.split('/')[4];
				if (kind === 'resources' && sub === 'file' && req.method === 'GET') {
					const bytes = files.get(id) ?? Buffer.alloc(0);
					res.writeHead(200, { 'Content-Type': items.get(id)?.mime ?? 'application/octet-stream', 'Content-Length': bytes.length });
					res.end(bytes);
					return;
				}
				if (kind === 'tags' && sub === 'notes') {
					const set = tagNotes.get(id) ?? new Set<string>();
					tagNotes.set(id, set);
					if (req.method === 'POST') set.add(String((json as { id?: string } | undefined)?.id ?? ''));
					if (req.method === 'DELETE' && nid) set.delete(nid);
					if (req.method === 'GET') return send(res, 200, { items: [...set].map(n => notes.get(n)).filter(Boolean), has_more: false });
					return send(res, 200, {});
				}
				if (req.method === 'GET' && kind === 'notes' && sub === 'tags') return send(res, 200, { items: [...tagNotes.entries()].filter(([, set]) => set.has(id)).map(([t]) => tags.get(t)).filter(Boolean), has_more: false });
				if (req.method === 'GET' && kind === 'folders' && sub === 'notes') return send(res, 200, { items: ordered([...notes.values()].filter(n => n.parent_id === id && (!opts.upstreamFilters || query.include_deleted === '1' || !(Number(n.deleted_time ?? 0) > 0))), query), has_more: false });
				return req.method === 'GET' ? send(res, 200, { items: [], has_more: false }) : send(res, 200, {});
			}
			if (req.method === 'GET' && id && !sub) {
				// M4-S4 R-S4 §6: as upstream's Folder.load, the conflicts and trash folders are built-in records that answer 200.
				const virtual = kind === 'folders' ? virtualFolders[id] : undefined;
				if (virtual && !items.has(id)) return send(res, 200, virtual);
				const item = items.get(id);
				return item ? send(res, 200, item) : send(res, 404, { error: 'Not Found' });
			}
			if (req.method === 'GET' && !id) return send(res, 200, { items: ordered(filtered(kind, [...items.values()], query), query), has_more: false });
			// M4-S5: POST /resources is multipart (rest_api.md): the file in `data`, the properties as JSON in `props`; upstream keeps only `title`
			// (and `id`) of the props, and takes the mime from the file name (shim-init-node.ts createResourceFromPath).
			if (req.method === 'POST' && !id && kind === 'resources') {
				const data = multipart?.find(p => p.name === 'data');
				if (!data) return send(res, 400, { error: 'Resource cannot be created without a file' });
				let props: Record<string, unknown> = {};
				try {
					props = JSON.parse(multipart?.find(p => p.name === 'props')?.data.toString('utf8') ?? '{}') as Record<string, unknown>;
				} catch {
					props = {};
				}
				const item: StoreItem = { id: hex32(), title: typeof props.title === 'string' ? props.title : (data.filename ?? ''), mime: mimeFromFilename(data.filename ?? ''), size: data.data.length, encryption_applied: 0, encryption_blob_encrypted: 0 };
				resources.set(item.id, item);
				files.set(item.id, data.data);
				return send(res, 200, item);
			}
			if (req.method === 'POST' && !id) {
				const item = { id: hex32(), title: '', ...(json as Record<string, unknown>) } as StoreItem;
				items.set(item.id, item);
				return send(res, 200, item);
			}
			if (req.method === 'PUT' && id) {
				const item = items.get(id);
				if (!item) return send(res, 404, { error: 'Not Found' });
				Object.assign(item, json as Record<string, unknown>);
				return send(res, 200, item);
			}
			if (req.method === 'DELETE' && id) {
				const item = items.get(id);
				if (!item) return send(res, 404, { error: 'Not Found' });
				// M4-S4: as upstream, a tag has no trash (Tag.delete) and `?permanent=1` removes a note or a notebook for good; anything else is trashed.
				if (kind === 'tags' || query.permanent === '1') items.delete(id);
				else item.deleted_time = Date.now();
				return send(res, 200, {});
			}
		}
		if (url.pathname === '/search') return send(res, 200, { items: [], has_more: false });
		return send(res, 404, { error: 'Not Found' });
	};

	const parked: (() => void)[] = [];
	const server: Server = createServer((req, res) => {
		const chunks: Buffer[] = [];
		req.on('data', c => chunks.push(c as Buffer));
		req.on('end', () => {
			const bytes = Buffer.concat(chunks);
			const raw = bytes.toString('utf8');
			let json: unknown;
			try {
				json = raw ? JSON.parse(raw) : undefined;
			} catch {
				json = undefined;
			}
			const path = new URL(req.url ?? '/', 'http://stub').pathname;
			if (opts.hold?.({ method: req.method ?? 'GET', path, json })) parked.push(() => handler(req, res, raw, bytes));
			else handler(req, res, raw, bytes);
		});
	});
	await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
	const { port } = server.address() as AddressInfo;
	return {
		url: `http://127.0.0.1:${port}`, requests, notes, folders, tags, tagNotes, resources, files, revisions,
		held: () => parked.length,
		release: () => {
			parked.shift()?.();
		},
		set: o => {
			opts = { ...opts, ...o };
		},
		close: () => new Promise<void>(resolve => {
			server.closeAllConnections();
			server.close(() => resolve());
		}),
	};
};

export interface DataApiCall {
	options: CallOptions | undefined;
	token: string;
}

export interface S2Handle {
	handle: (req: IncomingMessage, res: ServerResponse) => void;
	captureUpstream?: () => Promise<boolean>;
}

export interface S2UnderTest {
	url: string;
	token: string;
	stub: Stub;
	calls: DataApiCall[];
	tokens: string[];
	lines: string[];
	handle: S2Handle;
	// Missing seam → a clear failure (the plan's §Seams M2).
	capture: () => Promise<boolean>;
	close: () => Promise<void>;
}

export interface S2Options {
	passthrough?: boolean;
	readOnly?: boolean;
	stub?: StubOptions;
	// What withApi rejects with instead of running fn (the gate's refusals), per call; undefined runs fn.
	reject?: () => Error | undefined;
	// Injected tools (the S1a `tools` option) instead of the S2 registry: isolates a rule from the registry (rt05).
	tools?: McpTool[];
	// ADR-0004 R-S2 §5: the refusal mapper the supervisor injects (absent: every error is `Internal error`).
	describeRefusal?: (error: unknown) => string | undefined;
	// M4-S6 (docs/test-plans/M4-S6.md §Seams S1): the supervisor's sync seam, passed to createMcpServer as `sync` (absent: stdio's shape).
	sync?: unknown;
	// M4-S6: the withApi stand-in appends `withApi:end` here when a call's fn has settled (the order of a write and its next_sync_eta read).
	events?: string[];
	// M4-S6: MCP_RATE_LIMIT_WRITES for this server (default 1000, out of the way).
	writesPerMinute?: number;
	// M4-S7 (docs/test-plans/M4-S7.md §Seams Z2): MCP_ALLOW_REMOTE_LINKS, passed as config.allowRemoteLinks (absent: not passed, the default).
	allowRemoteLinks?: boolean;
	// M4-S3 (docs/test-plans/M4-S3.md §Seams T2): MCP_TIMEZONE, passed as config.timezone (absent: not passed, the default).
	timezone?: string;
	// M4-S4 (docs/test-plans/M4-S4.md §Seams P1): MCP_ALLOW_PERMANENT_DELETE, passed as config.allowPermanentDelete (absent: not passed, the default).
	allowPermanentDelete?: boolean;
	// M4-S5 (docs/test-plans/M4-S5.md §Seams A1): MCP_MAX_ATTACHMENT_BYTES, passed as config.maxAttachmentBytes (absent: not passed, the default).
	maxAttachmentBytes?: number;
}

export const startS2 = async (opts: S2Options = {}): Promise<S2UnderTest> => {
	const { createMcpServer } = await loadMcpModule();
	const stub = await startStub(opts.stub);
	const token = newToken();
	const calls: DataApiCall[] = [];
	const tokens: string[] = [];
	const lines: string[] = [];
	const dataApi: WithApi = async (fn, options) => {
		const a: ApiAccess = { baseUrl: stub.url, token: `nsts2${randomBytes(16).toString('hex')}` };
		calls.push({ options, token: a.token });
		tokens.push(a.token);
		const refusal = opts.reject?.();
		if (refusal) throw refusal;
		try {
			return await fn(a);
		} finally {
			opts.events?.push('withApi:end');
		}
	};
	const create = createMcpServer as unknown as (o: Record<string, unknown>) => S2Handle;
	const handle = create({
		dataApi,
		config: { token, allowedOrigins: [allowedOrigin], readOnly: opts.readOnly ?? false, callsPerMinute: 1000, writesPerMinute: opts.writesPerMinute ?? 1000, ...(opts.allowRemoteLinks === undefined ? {} : { allowRemoteLinks: opts.allowRemoteLinks }), ...(opts.timezone === undefined ? {} : { timezone: opts.timezone }), ...(opts.allowPermanentDelete === undefined ? {} : { allowPermanentDelete: opts.allowPermanentDelete }), ...(opts.maxAttachmentBytes === undefined ? {} : { maxAttachmentBytes: opts.maxAttachmentBytes }) },
		log: (line: string) => lines.push(line),
		budget: { tryReserve: () => true, release: () => undefined, inFlight: () => 0 },
		// ADR-0006 R-M5-S1 §7: the version is required (no fallback constant); the M4 rows do not judge it (M5-S1 D1).
		serverVersion: '0.0.0-m4s2',
		...(opts.passthrough === undefined ? {} : { passthrough: opts.passthrough }),
		...(opts.tools ? { tools: opts.tools } : {}),
		...(opts.describeRefusal ? { describeRefusal: opts.describeRefusal } : {}),
		...(opts.sync ? { sync: opts.sync } : {}),
	});
	const server = createServer((req, res) => handle.handle(req, res));
	await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
	const { port } = server.address() as AddressInfo;
	return {
		url: `http://127.0.0.1:${port}/mcp`, token, stub, calls, tokens, lines, handle,
		capture: async () => {
			if (typeof handle.captureUpstream !== 'function') throw new Error('Missing seam (M4-S2 plan §Seams M2): createMcpServer(...) returns no captureUpstream(): Promise<boolean>');
			return handle.captureUpstream();
		},
		close: async () => {
			await new Promise<void>(resolve => {
				server.closeAllConnections();
				server.close(() => resolve());
			});
			await stub.close();
		},
	};
};

// ---- JSON-RPC over raw HTTP ----

let id = 0;
export interface RpcAnswer {
	status: number;
	result?: { tools?: Record<string, unknown>[]; content?: { type: string; text?: string; data?: string; mimeType?: string }[]; isError?: boolean };
	error?: { code: number; message: string };
	raw: string;
}

export const call = async (s: S2UnderTest, method: string, params: Record<string, unknown> = {}): Promise<RpcAnswer> => {
	const res = await fetch(s.url, {
		method: 'POST',
		headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', 'MCP-Protocol-Version': '2025-06-18', Authorization: `Bearer ${s.token}` },
		body: JSON.stringify({ jsonrpc: '2.0', id: ++id, method, params }),
	});
	const raw = await res.text();
	let parsed: { result?: RpcAnswer['result']; error?: RpcAnswer['error'] } = {};
	try {
		parsed = JSON.parse(raw) as typeof parsed;
	} catch {
		parsed = {};
	}
	return { status: res.status, result: parsed.result, error: parsed.error, raw };
};

export const tool = (s: S2UnderTest, name: string, args: Record<string, unknown> = {}): Promise<RpcAnswer> => call(s, 'tools/call', { name, arguments: args });
export const listNames = async (s: S2UnderTest): Promise<string[]> => ((await call(s, 'tools/list')).result?.tools ?? []).map(t => String(t.name));
export const texts = (a: RpcAnswer): string[] => (a.result?.content ?? []).map(c => c.text ?? '');
export const mcpRequests = (stub: Stub): StubRequest[] => stub.requests.filter(r => r.path === '/mcp');
export const writeRequests = (stub: Stub): StubRequest[] => stub.requests.filter(r => r.method !== 'GET');
export const isUnknownTool = (a: RpcAnswer): boolean => /unknown tool/i.test(a.error?.message ?? '') || (a.result?.isError === true && texts(a).some(t => /unknown tool/i.test(t)));
