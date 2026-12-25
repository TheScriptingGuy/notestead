// Support for the M4-S2 contract suites (docs/test-plans/M4-S2.md §Harness). The REAL supervisor in this process with the real
// pinned CLI (tests/contract/m3-s3/support.ts bootSupervisor, with the `mcp_token` secret added), a throwaway joplin/server behind
// `web`. MCP is reached over real HTTP on the supervisor's health port (`/mcp`, Bearer); the Data API's own view (data-level
// checks) through withApi; the CLI's request log (`log-clipper.txt` in the local profile) read as `METHOD path` with the query
// dropped (it holds the token, ADR-0003 A11: never relayed, never kept).
import { randomBytes } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import type { HeadlessStack, Secret } from '../support/headless.ts';
import { apiGet, bootSupervisor, items } from '../m3-s3/support.ts';
import { waitFor } from '../support/podman.ts';
import type { Api, BootOptions, Running } from '../m3-s3/support.ts';

export const protocolVersion = '2025-06-18';

export interface Mcp {
	r: Running;
	url: string;
	token: Secret;
}

export const mcpToken = (): Secret => {
	const value = randomBytes(32).toString('hex');
	return { label: 'mcp_token', core: value, value };
};

// A supervisor with MCP on. `env` adds MCP_* (and other) settings.
export const bootMcp = async (hs: HeadlessStack, opts: Omit<BootOptions, 'extraSecrets'> & { token?: Secret }, running: Running[]): Promise<Mcp> => {
	const token = opts.token ?? mcpToken();
	const r = await bootSupervisor(hs, { ...opts, secrets: [...opts.secrets, token], extraSecrets: { mcp_token: `${token.value}\n` } }, running);
	const port = (r.sup.health.address() as AddressInfo).port;
	return { r, url: `http://127.0.0.1:${port}/mcp`, token };
};

let id = 0;
export interface Answer {
	status: number;
	retryAfter: string | null;
	result?: { tools?: Record<string, unknown>[]; content?: { type: string; text?: string; data?: string; mimeType?: string }[]; isError?: boolean };
	error?: { code: number; message: string };
	raw: string;
	ms: number;
	at: number;
}

export const rpcCall = async (m: Mcp, method: string, params: Record<string, unknown> = {}, timeoutMs = 5 * 60_000): Promise<Answer> => {
	const started = Date.now();
	const res = await fetch(m.url, {
		method: 'POST',
		headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', 'MCP-Protocol-Version': protocolVersion, Authorization: `Bearer ${m.token.value}` },
		body: JSON.stringify({ jsonrpc: '2.0', id: ++id, method, params }),
		signal: AbortSignal.timeout(timeoutMs),
	});
	const raw = await res.text();
	let parsed: { result?: Answer['result']; error?: Answer['error'] } = {};
	try {
		parsed = JSON.parse(raw) as typeof parsed;
	} catch {
		parsed = {};
	}
	return { status: res.status, retryAfter: res.headers.get('retry-after'), result: parsed.result, error: parsed.error, raw, ms: Date.now() - started, at: Date.now() };
};

export const tool = (m: Mcp, name: string, args: Record<string, unknown> = {}): Promise<Answer> => rpcCall(m, 'tools/call', { name, arguments: args });
export const listTools = async (m: Mcp): Promise<Record<string, unknown>[]> => (await rpcCall(m, 'tools/list')).result?.tools ?? [];
export const text = (a: Answer): string => (a.result?.content ?? []).map(c => c.text ?? '').join('\n');
export const json = (a: Answer): Record<string, unknown> => {
	try {
		return JSON.parse(a.result?.content?.[0]?.text ?? '') as Record<string, unknown>;
	} catch {
		return { notJson: (a.result?.content?.[0]?.text ?? a.raw).slice(0, 300) };
	}
};
export const unknownTool = (a: Answer): boolean => /unknown tool/i.test(a.error?.message ?? '') || (a.result?.isError === true && /unknown tool/i.test(text(a)));

// Upstream's own /mcp, called directly with the Data API token (the AC4 snapshot row; the "forced false" precondition).
export const upstreamMcp = (r: Running, method: string, params: Record<string, unknown> = {}): Promise<{ status: number; body: Record<string, unknown> }> => r.withApi(async (api: Api) => {
	const res = await fetch(`${api.baseUrl}/mcp?token=${encodeURIComponent(api.token)}`, {
		method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
		body: JSON.stringify({ jsonrpc: '2.0', id: ++id, method, params }), signal: AbortSignal.timeout(60_000),
	});
	const t = await res.text();
	try {
		return { status: res.status, body: JSON.parse(t) as Record<string, unknown> };
	} catch {
		return { status: res.status, body: { raw: t.slice(0, 200) } };
	}
});

// The CLI's request log as `METHOD /path` lines (query dropped before anything is kept).
export const clipperRequests = (r: Running): string[] => {
	const file = join(r.profileDir, 'log-clipper.txt');
	if (!existsSync(file)) return [];
	return readFileSync(file, 'utf8').split('\n').flatMap(line => {
		const m = /Request: ([A-Z]+) ([^?\s]+)/.exec(line);
		return m ? [`${m[1]} ${m[2]}`] : [];
	});
};
// The CLI writes log-clipper.txt behind the wire: a request already answered may not be in the file yet (M4-S7 VERIFY round 3, H-S3-1:
// `ac8-fb` saw every PUT on the wire and missed the last one in the log). A barrier: one GET of a note id nobody has (a 404 that changes
// nothing), then poll (named deadline) until that line is in the file. The file is written in order, so every earlier request is in it
// too. Read the log only through this, for a mark as well as for the lines after it.
export const settledClipper = async (r: Running, what = 'the CLI request log to catch up'): Promise<string[]> => {
	const id = randomBytes(16).toString('hex');
	await r.withApi(api => apiGet(api, `/notes/${id}?fields=id`));
	const line = `GET /notes/${id}`;
	let lines: string[] = [];
	await waitFor(`${what} (barrier ${line.slice(0, 18)}…)`, async () => {
		lines = clipperRequests(r);
		return lines.includes(line) ? true : undefined;
	}, { timeoutMs: 60_000, intervalMs: 100 });
	return lines;
};
export const writesIn = (lines: string[]): string[] => lines.filter(l => !l.startsWith('GET ') && !l.startsWith('OPTIONS ')).map(l => l.replace(/\/[0-9a-f]{32}/g, '/:id'));

// ---- REST (data level) ----

export const restWrite = (r: Running, method: string, path: string, body: unknown): Promise<{ status: number; body: Record<string, unknown> }> => r.withApi(async api => {
	const res = await fetch(`${api.baseUrl}${path}${path.includes('?') ? '&' : '?'}token=${encodeURIComponent(api.token)}`, { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(60_000) });
	const t = await res.text();
	try {
		return { status: res.status, body: JSON.parse(t) as Record<string, unknown> };
	} catch {
		return { status: res.status, body: { raw: t.slice(0, 200) } };
	}
}, { write: true });

export const restGet = (r: Running, path: string): Promise<{ status: number; body: Record<string, unknown> }> => r.withApi(api => apiGet(api, path));

// A 1×1 PNG, created through POST /resources (multipart) for read_image.
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
export const createPng = (r: Running): Promise<string> => r.withApi(async api => {
	const form = new FormData();
	form.append('data', new Blob([png], { type: 'image/png' }), 'm4s2.png');
	form.append('props', JSON.stringify({ title: 'm4s2.png' }));
	const res = await fetch(`${api.baseUrl}/resources?token=${encodeURIComponent(api.token)}`, { method: 'POST', body: form, signal: AbortSignal.timeout(60_000) });
	const body = await res.json() as { id?: string };
	if (res.status !== 200 || !body.id) throw new Error(`POST /resources answered ${res.status}`);
	return body.id;
}, { write: true });

export const noteTitlesIn = async (r: Running, folderId: string): Promise<string[]> => items((await restGet(r, `/folders/${folderId}/notes?fields=id,title&limit=100`)).body).map(n => String(n.title));

// ---- The functional scenario (M4-AC4: the same for the passthrough and the REST fallback) ----

export interface Functional {
	observed: Record<string, unknown>;
	expected: Record<string, unknown>;
	noteId: string;
	folderId: string;
	clipperWrites: string[];
}

const hex = (): string => randomBytes(4).toString('hex');

// Every allow-listed tool once, each checked at the data level through REST. `cycle` runs one sync cycle (the search index of the
// CLI catches up only in a cycle, limitation L6; search_notes then waits for it through { search: true }, M4-AC21).
export const functionalScenario = async (m: Mcp, cycle: () => Promise<void>): Promise<Functional> => {
	const t = hex();
	const word = `nstfunc${t}`;
	const resourceId = await createPng(m.r);
	const mark = (await settledClipper(m.r)).length;
	const nbTitle = `M4-S2 notebook ${t} Ünï`;
	const nb = await tool(m, 'create_notebook', { title: nbTitle });
	const folderId = String(json(nb).id ?? '');
	const title = `M4-S2 note ${t} 中文`;
	const body = `Body Grüße ${word}`;
	const created = await tool(m, 'create_note', { title, body, notebook_id: folderId });
	const noteId = String(json(created).id ?? '');
	const second = await tool(m, 'create_note', { title: `M4-S2 trash ${t}`, body: 'to the trash', notebook_id: folderId });
	const secondId = String(json(second).id ?? '');
	const nbList = await tool(m, 'list_notebooks');
	const read = await tool(m, 'read_note', { id: noteId });
	const updated = await tool(m, 'update_note', { id: noteId, append: ' appended' });
	const tagTitle = `m4s2tag${t}`;
	const tagged = await tool(m, 'manage_tags', { note_id: noteId, add: [tagTitle] });
	const tags = await tool(m, 'list_tags');
	const image = await tool(m, 'read_image', { id: resourceId });
	const deleted = await tool(m, 'delete_note', { id: secondId });
	const clipperWrites = writesIn((await settledClipper(m.r)).slice(mark));
	await cycle();
	const search = await tool(m, 'search_notes', { query: word });

	const restFolder = (await restGet(m.r, `/folders/${folderId}?fields=id,title`)).body;
	const restNote = (await restGet(m.r, `/notes/${noteId}?fields=id,title,body,parent_id`)).body;
	const restTags = items((await restGet(m.r, `/notes/${noteId}/tags?fields=title`)).body).map(x => String(x.title));
	const restTrash = (await restGet(m.r, `/notes/${secondId}?fields=id,deleted_time`)).body;
	const searchIds = ((json(search).results ?? []) as { id: string }[]).map(x => x.id);
	const listed = ((json(nbList).notebooks ?? []) as { id: string; title: string }[]).find(x => x.id === folderId);
	const tagList = ((json(tags).tags ?? []) as { title: string }[]).map(x => x.title);
	const answers = { nb, created, second, nbList, read, updated, tagged, tags, image, deleted, search };
	return {
		noteId, folderId, clipperWrites,
		observed: {
			errors: Object.entries(answers).filter(([, a]) => a.status !== 200 || a.result?.isError === true || a.error !== undefined).map(([k, a]) => `${k}: ${a.status} ${a.raw.slice(0, 200)}`),
			createNotebook: { title: json(nb).title, rest: restFolder.title },
			createNote: { title: json(created).title, parent: json(created).notebook_id, restTitle: restNote.title, restParent: restNote.parent_id },
			listNotebooks: listed ? { id: listed.id, title: listed.title } : null,
			readNote: { title: json(read).title, body: json(read).body, parent: json(read).notebook_id },
			updateNote: { restBody: restNote.body },
			manageTags: { added: json(tagged).added, rest: restTags },
			listTags: tagList.includes(tagTitle),
			readImage: (image.result?.content ?? []).map(c => ({ type: c.type, mimeType: c.mimeType, data: typeof c.data === 'string' && c.data.length > 0 })),
			deleteNote: { answer: json(deleted), trashed: Number(restTrash.deleted_time ?? 0) > 0 },
			searchNotes: searchIds,
		},
		expected: {
			errors: [],
			createNotebook: { title: nbTitle, rest: nbTitle },
			createNote: { title, parent: folderId, restTitle: title, restParent: folderId },
			listNotebooks: { id: folderId, title: nbTitle },
			readNote: { title, body, parent: folderId },
			updateNote: { restBody: `${body} appended` },
			manageTags: { added: [tagTitle], rest: [tagTitle] },
			listTags: true,
			readImage: [{ type: 'image', mimeType: 'image/png', data: true }],
			deleteNote: { answer: { id: secondId, trashed: true }, trashed: true },
			searchNotes: [noteId],
		},
	};
};

// Tokens and secrets: none of `values` in any of `texts`.
export const leaks = (texts: string[], values: string[]): number => values.filter(v => v.length > 0 && texts.some(t => t.includes(v))).length;
