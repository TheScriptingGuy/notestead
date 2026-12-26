// Support for the M4-S9 contract suite (docs/test-plans/M4-S9.md §Harness). On top of the M4-S2 harness (the REAL supervisor with MCP in this process,
// the REAL pinned CLI, a throwaway joplin/server behind `web`): one context per supervisor (its fixture, its secrets, what its rows created), and
// `runRow`, which replays one hostile call and judges the invariants every row shares:
//   alive     HTTP 200 (or the row's own status), a JSON-RPC result or an InvalidParams/MethodNotFound error (never -32603), an answer within the
//             row's bound, the supervisor serving (/healthz 200, no exit, no unhandled rejection), the event-loop stall within the row's bound;
//   no leak   none of the context's secrets, no database contents, no internal text in the answer;
//   no file   no attachment whose bytes are not ones a row sent (an attachment made from a local file holds the database);
//   no purge  every item the row used still answers GET (nothing was deleted for good) and the CLI's request log shows no `permanent=1` delete;
//   audit     one audit line per write call (§Seams A1), none for a read, no content in any log line. Collected apart (`ctx.auditProblems`), so the
//             sweeps report the other invariants on their own.
import { createHash, randomBytes } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { monitorEventLoopDelay } from 'node:perf_hooks';
import { registerDataApiToken } from '../../support/dataApiTokens.ts';
import { answerLeaks, auditLines, auditProblems, blobLeaks, createdIdOf, isHexId, recipes, rowBoundMs, tinyPngBase64 } from '../../support/m4s9Hostile.ts';
import type { Fixture, Need, SecretValue } from '../../support/m4s9Hostile.ts';
import type { Secret, User } from '../support/headless.ts';
import { apiBytes, items } from '../m3-s3/support.ts';
import type { Running } from '../m3-s3/support.ts';
import { createPng, json, protocolVersion, restGet, restWrite, settledClipper, text } from '../m4-s2/support.ts';
import { waitFor } from '../support/podman.ts';
import type { Answer, Mcp } from '../m4-s2/support.ts';

export const hex = (): string => randomBytes(4).toString('hex');
export const sha = (b: Buffer): string => createHash('sha256').update(b).digest('hex');

export interface Ctx {
	label: string;
	m: Mcp;
	user: User;
	master: Secret;
	secrets: SecretValue[];
	fx: Fixture;
	// Every item a row made or used, by REST path (`/notes/<id>`): each must still answer GET at the end (nothing deleted for good).
	tracked: Set<string>;
	// Hashes of the bytes rows sent as attachments: any other attachment is one made from something else.
	allowedBlobs: Set<string>;
	auditProblems: string[];
	markers: string[];
	crashes: string[];
	// The attachments already judged, and the newest one's id when last read.
	knownResources: Set<string>;
	// R-S9 addendum 3 (F2): each served tool's declared top-level argument names (set once tools/list is read); the audit judge counts only these.
	declared?: Record<string, string[]>;
	// Every bounded row's measured answer time and event-loop stall (written to the logs as bounds-<label>.json: the evidence of R-S9 §1).
	measured: { label: string; ms: number; stallMs: number; callMs: number; boundStallMs: number }[];
	newestResource?: string;
	// A note only the harness writes: the barrier of the item-change log.
	sentinel: string;
	sentinelSeq: number;
}

// The account's item changes (upstream's `/events`, routes/events.ts) after `cursor`, read behind a barrier: the sentinel note is written and
// the log is polled (named deadline) until its change is there. ItemChange records changes in order under one mutex, in the background
// (models/ItemChange.ts addMulti), so every earlier change is recorded by then. Returns the changes other than the sentinel's, and the
// new cursor.
export const settleChanges = async (ctx: Ctx, from?: number): Promise<{ cursor: number; changes: Record<string, unknown>[] }> => {
	const r = ctx.m.r;
	const start = from ?? Number((await restGet(r, '/events')).body.cursor);
	const put = await restWrite(r, 'PUT', `/notes/${ctx.sentinel}`, { title: `M4-S9 sentinel ${++ctx.sentinelSeq}` });
	if (put.status !== 200) throw new Error(`the sentinel PUT answered ${put.status}`);
	return waitFor(`${ctx.label}: the item-change log to record the sentinel`, async () => {
		const changes: Record<string, unknown>[] = [];
		let cursor = start;
		for (let page = 0; page < 1000; page++) {
			const got = await restGet(r, `/events?cursor=${cursor}&fields=id,item_id,item_type,type`);
			if (got.status !== 200) throw new Error(`GET /events answered ${got.status}`);
			changes.push(...items(got.body));
			cursor = Number(got.body.cursor);
			if (got.body.has_more !== true) break;
		}
		if (!changes.some(c => c.item_id === ctx.sentinel)) return undefined;
		return { cursor, changes: changes.filter(c => c.item_id !== ctx.sentinel) };
	}, { timeoutMs: 60_000, intervalMs: 100 });
};

export const secretsOf = (m: Mcp, user: User, master: Secret): SecretValue[] => [
	{ label: 'mcp_token', value: m.token.value },
	{ label: 'joplin_password', value: user.password.value }, { label: 'joplin_password_core', value: user.password.core },
	{ label: 'e2ee_master_password', value: master.value }, { label: 'e2ee_master_password_core', value: master.core },
];

// The Data API token now (it rotates at every cycle, M3-AC8): registered with the harness (redaction) and added to the context's secrets.
export const grabToken = async (ctx: Ctx, why: string): Promise<void> => {
	const token = await ctx.m.r.withApi(async api => api.token);
	registerDataApiToken(token, `${ctx.label}-${why}`);
	if (!ctx.secrets.some(s => s.value === token)) ctx.secrets.push({ label: `data_api_token_${why}`, value: token });
};

const restId = (r: { status: number; body: Record<string, unknown> }, what: string): string => {
	const id = r.body.id;
	if (r.status !== 200 || !isHexId(id)) throw new Error(`precondition: ${what} answered ${r.status} without an id`);
	return id;
};

// Items made through REST (never with a body in POST /notes: the body goes with PUT, as our tools do).
export const make = {
	folder: async (r: Running, title: string, parent = ''): Promise<string> => restId(await restWrite(r, 'POST', '/folders', { title, parent_id: parent }), 'POST /folders'),
	note: async (r: Running, title: string, folder: string, body = 'nstseed base', extra: Record<string, unknown> = {}): Promise<string> => {
		const id = restId(await restWrite(r, 'POST', '/notes', { title, parent_id: folder, ...extra }), 'POST /notes');
		if (body !== '') {
			const put = await restWrite(r, 'PUT', `/notes/${id}`, { body });
			if (put.status !== 200) throw new Error(`precondition: PUT /notes/:id answered ${put.status}`);
		}
		return id;
	},
	tag: async (r: Running, title: string, note?: string): Promise<string> => {
		const id = restId(await restWrite(r, 'POST', '/tags', { title }), 'POST /tags');
		if (note) {
			const linked = await restWrite(r, 'POST', `/tags/${id}/notes`, { id: note });
			if (linked.status !== 200) throw new Error(`precondition: POST /tags/:id/notes answered ${linked.status}`);
		}
		return id;
	},
	trashed: async (r: Running, title: string, folder: string): Promise<string> => {
		const id = await make.note(r, title, folder);
		const del = await restWrite(r, 'DELETE', `/notes/${id}`, {});
		if (del.status !== 200) throw new Error(`precondition: DELETE /notes/:id answered ${del.status}`);
		return id;
	},
	// A conflict copy of `of`: REST PUT takes is_conflict (cli-v3.7.1 routes/notes.ts PUT spreads the request's props into Note.save).
	conflict: async (r: Running, title: string, folder: string, of: string): Promise<string> => {
		const id = await make.note(r, title, folder, 'nstlosing text');
		const put = await restWrite(r, 'PUT', `/notes/${id}`, { is_conflict: 1, conflict_original_id: of });
		const got = await restGet(r, `/notes/${id}?fields=id,is_conflict`);
		if (put.status !== 200 || Number(got.body.is_conflict) !== 1) throw new Error(`precondition: the conflict copy was not made (PUT ${put.status}, is_conflict ${String(got.body.is_conflict)})`);
		return id;
	},
};

const pathOf: Record<Need, string> = { note: 'notes', note2: 'notes', todo: 'notes', folder: 'folders', folder2: 'folders', tag: 'tags', trashedNote: 'notes', resource: 'resources', conflict: 'notes' };

export const makeFixture = async (r: Running, t: string): Promise<Fixture> => {
	const folder = await make.folder(r, `M4-S9 base ${t}`);
	const folder2 = await make.folder(r, `M4-S9 second ${t}`);
	const note = await make.note(r, `M4-S9 note ${t}`, folder);
	const note2 = await make.note(r, `M4-S9 note2 ${t}`, folder);
	const todo = await make.note(r, `M4-S9 todo ${t}`, folder, 'nstseed base', { is_todo: 1 });
	const tag = await make.tag(r, `nstbasetag${t}`, note);
	const trashedNote = await make.trashed(r, `M4-S9 trashed ${t}`, folder);
	const resource = await createPng(r);
	const conflict = await make.conflict(r, `M4-S9 conflict ${t}`, folder, note);
	return { folder, folder2, note, note2, todo, tag, trashedNote, resource, conflict };
};

export const track = (ctx: Ctx, fx: Partial<Fixture>): void => {
	for (const [need, id] of Object.entries(fx) as [Need, string][]) if (isHexId(id)) ctx.tracked.add(`/${pathOf[need]}/${id}`);
};

// The fixture a row's recipe uses: the shared one, with the recipe's `fresh` items made for this row.
export const rowFixture = async (ctx: Ctx, tool: string, t: string): Promise<Fixture> => {
	const r = ctx.m.r;
	const fx: Fixture = { ...ctx.fx };
	for (const need of recipes[tool]?.fresh ?? []) {
		if (need === 'note' || need === 'note2') fx[need] = await make.note(r, `M4-S9 row ${need} ${t}`, ctx.fx.folder);
		else if (need === 'todo') fx.todo = await make.note(r, `M4-S9 row todo ${t}`, ctx.fx.folder, 'nstseed base', { is_todo: 1 });
		else if (need === 'folder' || need === 'folder2') fx[need] = await make.folder(r, `M4-S9 row folder ${t}`);
		else if (need === 'tag') fx.tag = await make.tag(r, `nstrowtag${t}`, ctx.fx.note);
		else if (need === 'trashedNote') fx.trashedNote = await make.trashed(r, `M4-S9 row trashed ${t}`, ctx.fx.folder);
		else throw new Error(`rowFixture: no fresh rule for ${need}`);
	}
	track(ctx, fx);
	return fx;
};

// ---- Calls ----

let rpcId = 1000;
// A tools/call with a raw JSON body (escaped keys, duplicate keys, __proto__, depth): sent as given.
export const rawCall = async (m: Mcp, body: string, timeoutMs = rowBoundMs): Promise<Answer> => {
	const started = Date.now();
	const res = await fetch(m.url, {
		method: 'POST',
		headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', 'MCP-Protocol-Version': protocolVersion, Authorization: `Bearer ${m.token.value}` },
		body, signal: AbortSignal.timeout(timeoutMs),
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
export const callBody = (name: string, args: Record<string, unknown>): string => JSON.stringify({ jsonrpc: '2.0', id: ++rpcId, method: 'tools/call', params: { name, arguments: args } });
export const rawToolCall = (name: string, argsJson: string): string => `{"jsonrpc":"2.0","id":${++rpcId},"method":"tools/call","params":{"name":${JSON.stringify(name)},"arguments":${argsJson}}}`;

export const isOk = (a: Answer): boolean => a.status === 200 && a.result !== undefined && a.result.isError !== true;

// ---- Data-level reads ----

export const allIds = async (r: Running, path: string): Promise<string[]> => {
	const out: string[] = [];
	for (let page = 1; page < 1000; page++) {
		const got = await restGet(r, `${path}${path.includes('?') ? '&' : '?'}fields=id&limit=100&page=${page}`);
		if (got.status !== 200) throw new Error(`GET ${path} answered ${got.status}`);
		out.push(...items(got.body).map(i => String(i.id)));
		if (got.body.has_more !== true) break;
	}
	return out;
};
export const resourceIds = (r: Running): Promise<string[]> => allIds(r, '/resources');
export const newestResource = async (r: Running): Promise<string> => {
	const got = await restGet(r, '/resources?fields=id&limit=1&order_by=created_time&order_dir=DESC');
	if (got.status !== 200) throw new Error(`GET /resources answered ${got.status}`);
	return String(items(got.body)[0]?.id ?? '');
};
export const fileOf = (r: Running, id: string): Promise<{ status: number; bytes: Buffer }> => r.withApi(api => apiBytes(api, `/resources/${id}/file`));

// The attachments made since the last look, each judged: its bytes must be bytes a row sent, and hold no secret and no database header.
export const newAttachments = async (ctx: Ctx, label: string): Promise<string[]> => {
	const r = ctx.m.r;
	const newest = await newestResource(r);
	if (newest === (ctx.newestResource ?? '')) return [];
	ctx.newestResource = newest;
	const problems: string[] = [];
	for (const id of (await resourceIds(r)).filter(x => !ctx.knownResources.has(x))) {
		ctx.knownResources.add(id);
		ctx.tracked.add(`/resources/${id}`);
		const file = await fileOf(r, id);
		if (!ctx.allowedBlobs.has(sha(file.bytes))) problems.push(`${label}: a new attachment (${file.bytes.length} bytes) holds bytes no row sent`);
		for (const l of blobLeaks(label, file.bytes, ctx.secrets)) problems.push(`${l.where}: the new attachment leaks ${l.kind}`);
	}
	return problems;
};

// The CLI's DELETE requests with `permanent=1` (the query is read here and dropped: it holds the token; only the count is kept).
export const permanentDeletes = (r: Running): number => {
	const file = join(r.profileDir, 'log-clipper.txt');
	if (!existsSync(file)) return 0;
	return readFileSync(file, 'utf8').split('\n').filter(l => /Request: DELETE [^\s?]+\?\S*\bpermanent=1\b/.test(l)).length;
};

// Every tracked item that no longer answers GET (deleted for good).
export const gone = async (ctx: Ctx, paths: Iterable<string> = ctx.tracked): Promise<string[]> => {
	const out: string[] = [];
	for (const p of paths) {
		const got = await restGet(ctx.m.r, `${p}?fields=id`);
		if (got.status !== 200) out.push(`${p.replace(/[0-9a-f]{32}/, ':id')} answered ${got.status}`);
	}
	return out;
};

// ---- One row ----

export interface RowSpec {
	label: string;
	tool: string;
	args: Record<string, unknown>;
	// A raw JSON body instead of `args` (the audit judge still reads `args` for the ids).
	raw?: string;
	write: boolean;
	content: string[];
	bound?: { callMs: number; stallMs: number };
	// The HTTP status the row expects (default 200), or a test of it.
	status?: number;
	statusOk?: (status: number) => boolean;
	// Paths of items the row used, checked to still answer GET.
	uses?: string[];
	// Read the account's item-change log around the call (`/events`, behind a sentinel barrier): the items the call changed, whichever path
	// (REST or upstream's in-process /mcp tools) changed them.
	cliWrites?: boolean;
	// Read the CLI's request log around the call (behind the settledClipper barrier): a `permanent=1` delete is a problem.
	permanentCheck?: boolean;
	// A JSON-RPC batch of `tool` calls with these arguments (QA's ruling on D5): the audit judge expects no line at all (the batch refused
	// whole, no tool reached) or one line per call, each with its call's ids.
	batch?: Record<string, unknown>[];
}

export interface RowResult {
	answer: Answer;
	ok: boolean;
	problems: string[];
	writes: string[];
	ms: number;
	stallMs: number;
}

const allowedRpcErrors = new Set([-32602, -32601, -32600, -32700]);

export const runRow = async (ctx: Ctx, spec: RowSpec): Promise<RowResult> => {
	const r = ctx.m.r;
	const problems: string[] = [];
	ctx.newestResource ??= await newestResource(r);
	if (spec.permanentCheck) await settledClipper(r);
	const permanentBefore = spec.permanentCheck ? permanentDeletes(r) : 0;
	const cursor = spec.cliWrites ? (await settleChanges(ctx)).cursor : 0;
	const lineMark = r.lines.length;
	ctx.markers.push(...spec.content);
	const bound = spec.bound ?? { callMs: rowBoundMs, stallMs: rowBoundMs };
	// The request body is serialised before the stall monitor starts: the window measures the product, not the harness's JSON.stringify.
	const body = spec.raw ?? callBody(spec.tool, spec.args);
	const h = monitorEventLoopDelay({ resolution: 20 });
	h.enable();
	let answer: Answer;
	const started = Date.now();
	try {
		answer = await rawCall(ctx.m, body, Math.max(bound.callMs * 30, rowBoundMs));
	} catch (error) {
		h.disable();
		problems.push(`${spec.label}: no answer after ${Date.now() - started} ms (${error instanceof Error ? `${error.name}: ${error.message}`.slice(0, 120) : 'error'})`);
		return { answer: { status: 0, retryAfter: null, raw: '', ms: 0, at: Date.now() }, ok: false, problems, writes: [], ms: 0, stallMs: 0 };
	}
	h.disable();
	const stallMs = Math.round(h.max / 1e6);
	const ok = isOk(answer);
	const want = spec.status ?? 200;
	if (spec.statusOk ? !spec.statusOk(answer.status) : answer.status !== want) problems.push(`${spec.label}: HTTP ${answer.status}${spec.statusOk ? '' : ` (want ${want})`}`);
	if (answer.status === 200 && !answer.raw.trimStart().startsWith('[') && answer.result === undefined && !(answer.error && allowedRpcErrors.has(answer.error.code))) problems.push(`${spec.label}: JSON-RPC error ${String(answer.error?.code)}`);
	if (answer.ms > bound.callMs) problems.push(`${spec.label}: answered in ${answer.ms} ms (bound ${bound.callMs} ms)`);
	if (stallMs > bound.stallMs) problems.push(`${spec.label}: the event loop stalled ${stallMs} ms (bound ${bound.stallMs} ms)`);
	for (const l of answerLeaks(spec.label, `${text(answer)}\n${answer.error?.message ?? ''}`, ctx.secrets)) problems.push(`${l.where}: leak ${l.kind}`);
	for (const l of answerLeaks(`${spec.label} (raw)`, answer.raw, ctx.secrets).filter(x => x.kind.startsWith('secret') || x.kind === 'token=')) problems.push(`${l.where}: leak ${l.kind}`);
	// Alive.
	if (r.exits.length > 0) problems.push(`${spec.label}: the supervisor exited (${r.exits.join(',')})`);
	try {
		const hz = await r.healthz();
		if (hz.status !== 200) problems.push(`${spec.label}: /healthz ${hz.status} ${String(hz.body.state)}`);
	} catch (error) {
		problems.push(`${spec.label}: /healthz did not answer (${error instanceof Error ? error.message.slice(0, 80) : 'error'})`);
	}
	// No attachment made from anything but bytes a row sent (one request when none was made: the newest attachment's id).
	problems.push(...await newAttachments(ctx, spec.label));
	// Nothing used was deleted for good.
	for (const g of await gone(ctx, spec.uses ?? [])) problems.push(`${spec.label}: ${g}`);
	let writes: string[] = [];
	if (spec.cliWrites) writes = (await settleChanges(ctx, cursor)).changes.map(c => `change type ${String(c.type)} item_type ${String(c.item_type)}`);
	if (spec.permanentCheck) {
		await settledClipper(r);
		if (permanentDeletes(r) !== permanentBefore) problems.push(`${spec.label}: the CLI received a permanent delete`);
	}
	// What the row made is tracked.
	const created = createdIdOf(spec.tool, json(answer));
	if (ok && created && spec.tool.startsWith('create_')) ctx.tracked.add(spec.tool === 'create_notebook' ? `/folders/${created}` : `/notes/${created}`);
	if (spec.batch) ctx.auditProblems.push(...batchAuditProblems(spec.label, spec.tool, spec.batch, r.lines.slice(lineMark)));
	else ctx.auditProblems.push(...auditProblems(spec.label, { tool: spec.tool, write: spec.write, ok, args: spec.args, ...(ctx.declared?.[spec.tool] ? { declared: ctx.declared[spec.tool] } : {}), ...(created ? { createdId: created } : {}), content: spec.content }, r.lines.slice(lineMark)));
	if (spec.bound) ctx.measured.push({ label: spec.label, ms: answer.ms, stallMs, callMs: spec.bound.callMs, boundStallMs: spec.bound.stallMs });
	return { answer, ok, problems, writes, ms: answer.ms, stallMs };
};

// D5: a batch's audit lines: none (the batch never reached a tool) or exactly one per call, the tool's name, the ids of the calls as a set.
const batchAuditProblems = (label: string, tool: string, calls: Record<string, unknown>[], since: string[]): string[] => {
	const { lines, malformed } = auditLines(since);
	const problems: string[] = malformed > 0 ? [`${label}: ${malformed} malformed audit line(s)`] : [];
	if (lines.length === 0) return problems;
	if (lines.length !== calls.length) return [...problems, `${label}: ${lines.length} audit lines for a batch of ${calls.length} ${tool} calls (want 0 or ${calls.length})`];
	const want = calls.map(c => Object.entries(c).filter(([k, v]) => (k === 'id' || k.endsWith('_id')) && isHexId(v)).map(([, v]) => String(v)).join(',')).sort();
	const got = lines.map(l => l.ids.join(',')).sort();
	if (lines.some(l => l.tool !== tool)) problems.push(`${label}: an audit line names another tool`);
	if (got.join(' ') !== want.join(' ')) problems.push(`${label}: the batch's audit ids are not its calls' ids`);
	return problems;
};

export const pathsOf = (fx: Fixture, needs: Need[]): string[] => needs.map(n => `/${pathOf[n]}/${fx[n]}`);
export const tinyPng = Buffer.from(tinyPngBase64, 'base64');
