// M4-S7 contract suite (docs/test-plans/M4-S7.md; M4.md §M4-S7: M4-AC7, M4-AC8; ADR-0008; ADR-0004 R-M4 §4, §6, §7). The REAL pinned
// CLI under the REAL supervisor in this process (tests/contract/m4-s2/support.ts bootMcp), a throwaway joplin/server behind `web`; plain
// accounts, one fresh server user per supervisor. SYNC_INTERVAL and WRITE_DEBOUNCE 3600 s (bootSupervisor's defaults): no cycle runs in
// this file, so no row counts cycles or awaits a sync. MCP over real HTTP on the health port. Three supervisors, one stack:
//   P  passthrough (upstream's tools/list captured: precondition), MCP_RATE_LIMIT_WRITES=1000     ac7-c-P, ac7-neg-P, ac7-flag (off half), ac8-pt
//   F  MCP_PASSTHROUGH=false (the REST fallback), MCP_RATE_LIMIT_WRITES=1000                    ac7-c-F, ac7-neg-F, ac8-fb
//   R  passthrough, MCP_ALLOW_REMOTE_LINKS=true, MCP_RATE_LIMIT_WRITES=1000                     ac7-flag (on half)
// Rows:
//   ac7-c-<P|F>   create_note, update_note {body} and update_note {append} with `![](file:///data/profile/database.sqlite)` → HTTP 200,
//                 isError, the text names the target; nothing reached the CLI (its request log has no POST /notes, no PUT /notes/:id,
//                 no POST /mcp after the mark); `GET /resources` count unchanged; the existing note's body unchanged; no new note.
//   ac7-neg-<P|F> NEG: the same tools with a safe body (a resource image of a real PNG, an https link, an anchor) succeed; REST reads the
//                 exact bodies back; `GET /resources` count unchanged.
//   ac7-flag      O20 = B with the real wiring: on P (flag unset) `![](https://img.example/…png)` → isError naming it, no note; on R
//                 (MCP_ALLOW_REMOTE_LINKS=true) the same call succeeds, REST reads the body back exactly, and `GET /resources` count is
//                 unchanged (Note.save and PUT never download, R-M4 §6); on R an http: image is still refused.
//   ac8-fb        M4-AC8 at the wire (a tap on the supervisor's own fetch to the CLI's port: method, path, the JSON keys and the PUT's body
//                 only; never the URL's query, which holds the token): every create_note (a note, and one with is_todo) is a POST /notes
//                 whose JSON keys are metadata only, followed by PUT /notes/:id carrying the body; the CLI's request log shows the same
//                 pairs; no POST /mcp. Control: the tap saw the GETs of the calls too.
//   ac8-pt        through the passthrough every create_note is one POST /mcp: the tap and the CLI's log show no POST /notes, no PUT /notes.
//   ac7-drift     R-S7 §1 (joins R-S2 §11's bump gate): one passthrough update_note with prepend, append and replace_text together on a seeded
//                 note; the body upstream stored (REST) equals our computeUpdatedBody (seam Z8) of the seeded body, and the literal
//                 expectation of upstream's order (prepend, append, then replace_text). A difference means upstream changed its semantics.
// fb01 (unit) and func-fb (M4-S2 contract) already show the fallback's create_note sends no body with POST /notes against a stub and as
// one log pair; ac8-* add the bytes the real supervisor puts on the wire, every create_note of the file's calls, and the to-do path.
import { afterAll, beforeAll, describe, expect, test } from '@jest/globals';
import { randomBytes } from 'node:crypto';
import { join } from 'node:path';
import { createBack, createUser, removeBack, startStack } from '../support/headless.ts';
import type { Back, HeadlessStack, Secret, User } from '../support/headless.ts';
import { createStack, teardownStack, waitFor } from '../support/podman.ts';
import type { Stack } from '../support/podman.ts';
import { items, stopSupervisor } from '../m3-s3/support.ts';
import type { Running } from '../m3-s3/support.ts';
import { loadSnapshot } from '../../support/m4s2Tools.ts';
import { bootMcp, settledClipper, createPng, json, listTools, mcpToken, noteTitlesIn, restGet, text, tool, writesIn } from '../m4-s2/support.ts';
import type { Answer, Mcp } from '../m4-s2/support.ts';
import { existsSync } from 'node:fs';
import { findRepoRoot } from '../../support/repoRoot.ts';

type ComputeUpdatedBody = (stored: string, args: Record<string, unknown>) => string;
const loadCompute = async (): Promise<ComputeUpdatedBody> => {
	const path = join(findRepoRoot(), 'packages', 'mcp', 'src', 'updateBody.ts');
	if (!existsSync(path)) throw new Error('Missing seam (docs/test-plans/M4-S7.md §Seams Z8): packages/mcp/src/updateBody.ts does not exist');
	const mod = await import(path) as { computeUpdatedBody?: unknown };
	if (typeof mod.computeUpdatedBody !== 'function') throw new Error('Missing seam (M4-S7 §Seams Z8): updateBody.ts exports no computeUpdatedBody(stored, args)');
	return mod.computeUpdatedBody as ComputeUpdatedBody;
};

const minute = 60_000;
const hex = (): string => randomBytes(4).toString('hex');
const exfil = '![](file:///data/profile/database.sqlite)';
const metadataKeys = ['is_todo', 'parent_id', 'title', 'todo_due'];

interface Tapped {
	method: string;
	path: string;
	keys: string[];
	body?: unknown;
}

// A tap on this process's fetch for requests to the CLI's Data API port (the supervisor's notestead-mcp/data-api-client resolves `fetch` per call).
// Only the method, the path, the JSON body's keys and its `body` field are kept: never the URL's query (it carries the token).
const tapDataApi = (port: number): { seen: Tapped[]; restore: () => void } => {
	const seen: Tapped[] = [];
	const original = globalThis.fetch;
	globalThis.fetch = (async (input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
		try {
			const href = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
			const u = new URL(href);
			if (u.port === String(port)) {
				let parsed: unknown;
				try {
					parsed = typeof init?.body === 'string' ? JSON.parse(init.body) : undefined;
				} catch {
					parsed = undefined;
				}
				const object = typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed) ? parsed as Record<string, unknown> : undefined;
				seen.push({ method: (init?.method ?? 'GET').toUpperCase(), path: u.pathname.replace(/[0-9a-f]{32}/g, ':id'), keys: object ? Object.keys(object).sort() : [], ...(object && 'body' in object ? { body: object.body } : {}) });
			}
		} catch {
			// The tap never changes what is sent.
		}
		return original(input, init);
	}) as typeof fetch;
	return { seen, restore: () => {
		globalThis.fetch = original;
	} };
};

describe('M4-S7 the body sanitizer and the POST /notes guard (contract, real CLI, in-process supervisor)', () => {
	let stack: Stack | undefined;
	let back: Back | undefined;
	let hs: HeadlessStack;
	const running: { r: Running; secrets: Secret[] }[] = [];
	const logsDir = (): string => join(stack?.logsDir ?? '/tmp', 'm4-s7');
	const servers: Record<string, { m: Mcp; user: User } | undefined> = {};

	const boot = async (label: string, env: Record<string, string>, passthrough: boolean): Promise<{ m: Mcp; user: User }> => {
		const user = await createUser(hs.server);
		const list: Running[] = [];
		const token = mcpToken();
		const secrets = [user.password, token];
		const m = await bootMcp(hs, { label, user, master: null, secrets, logsDir: logsDir(), env, token }, list).finally(() => {
			for (const x of list) running.push({ r: x, secrets });
		});
		if (passthrough) {
			// Precondition (named deadline): upstream's tools/list is captured, so create_note and update_note are forwarded to /mcp.
			const want = loadSnapshot().tools.find(t => t.name === 'create_note')?.description;
			await waitFor(`${label}: the passthrough's capture of upstream's tools/list`, async () => ((await listTools(m)).find(t => t.name === 'create_note')?.description === want ? true : undefined), { timeoutMs: 3 * minute, intervalMs: 250 });
		}
		return { m, user };
	};
	const live = async (key: 'P' | 'F' | 'R'): Promise<{ m: Mcp; user: User }> => {
		const env: Record<string, Record<string, string>> = {
			P: { MCP_RATE_LIMIT_WRITES: '1000' }, F: { MCP_PASSTHROUGH: 'false', MCP_RATE_LIMIT_WRITES: '1000' }, R: { MCP_ALLOW_REMOTE_LINKS: 'true', MCP_RATE_LIMIT_WRITES: '1000' },
		};
		servers[key] ??= await boot(`m4s7-${key.toLowerCase()}`, env[key], key !== 'F');
		return servers[key] as { m: Mcp; user: User };
	};
	// A setup write must succeed before any criterion is read.
	const createdId = (a: Answer, what: string): string => {
		const id = String(json(a).id ?? '');
		if (a.status !== 200 || a.result?.isError === true || !/^[0-9a-f]{32}$/.test(id)) throw new Error(`precondition: ${what} gave no id: HTTP ${a.status} ${a.raw.slice(0, 300)}`);
		return id;
	};
	const resourceCount = async (m: Mcp): Promise<number> => items((await restGet(m.r, '/resources?fields=id&limit=100')).body).length;
	const bodyOf = async (m: Mcp, id: string): Promise<unknown> => (await restGet(m.r, `/notes/${id}?fields=body`)).body.body;
	const refusal = (a: Answer, names: string): Record<string, unknown> => ({ status: a.status, isError: a.result?.isError === true, names: text(a).includes(names) });

	beforeAll(async () => {
		stack = createStack('m4s7sanitizer', 'm4-s7');
		back = createBack(stack);
		hs = await startStack(stack, back);
	}, 30 * minute);

	afterAll(async () => {
		for (const { r, secrets } of running) await stopSupervisor(r, logsDir(), secrets);
		teardownStack(stack);
		removeBack(back);
	}, 5 * minute);

	for (const key of ['P', 'F'] as const) {
		test(`ac7-c-${key} a file: image body is refused naming the target; nothing reaches the CLI; no resource, no note, the body unchanged`, async () => {
			const { m } = await live(key);
			const t = hex();
			const folder = createdId(await tool(m, 'create_notebook', { title: `M4-S7 c ${t}` }), 'create_notebook');
			const existing = createdId(await tool(m, 'create_note', { title: `M4-S7 existing ${t}`, body: `seed ${t}`, notebook_id: folder }), 'create_note (seed)');
			const resources = await resourceCount(m);
			const mark = (await settledClipper(m.r)).length;
			const answers = {
				create: await tool(m, 'create_note', { title: `M4-S7 exfil ${t}`, body: `Look: ${exfil}`, notebook_id: folder }),
				updateBody: await tool(m, 'update_note', { id: existing, body: exfil }),
				updateAppend: await tool(m, 'update_note', { id: existing, append: `\n${exfil}` }),
			};
			const cliWrites = writesIn((await settledClipper(m.r)).slice(mark));
			expect({
				answers: Object.fromEntries(Object.entries(answers).map(([k, a]) => [k, refusal(a, 'database.sqlite')])),
				cliWrites,
				resources: await resourceCount(m),
				titles: await noteTitlesIn(m.r, folder),
				body: await bodyOf(m, existing),
			}).toEqual({
				answers: { create: { status: 200, isError: true, names: true }, updateBody: { status: 200, isError: true, names: true }, updateAppend: { status: 200, isError: true, names: true } },
				cliWrites: [],
				resources,
				titles: [`M4-S7 existing ${t}`],
				body: `seed ${t}`,
			});
		}, 30 * minute);

		test(`ac7-neg-${key} NEG the same tools with a safe body (resource image, https link, anchor) succeed and REST reads the bodies back`, async () => {
			const { m } = await live(key);
			const t = hex();
			const png = await createPng(m.r);
			const folder = createdId(await tool(m, 'create_notebook', { title: `M4-S7 neg ${t}` }), 'create_notebook');
			const resources = await resourceCount(m);
			const body = `![chart](:/${png}) from [the source](https://example.com/m4s7/${t})`;
			const created = await tool(m, 'create_note', { title: `M4-S7 safe ${t}`, body, notebook_id: folder });
			const id = String(json(created).id ?? '');
			const replaced = `${body}\n\nSee [below](#notes).`;
			const updated = await tool(m, 'update_note', { id, body: replaced });
			const appended = await tool(m, 'update_note', { id, append: `\n[top](#top) ${t}` });
			expect({
				errors: [created, updated, appended].filter(a => a.status !== 200 || a.result?.isError === true).map(a => a.raw.slice(0, 300)),
				body: await bodyOf(m, id),
				resources: await resourceCount(m),
			}).toEqual({ errors: [], body: `${replaced}\n[top](#top) ${t}`, resources });
		}, 30 * minute);
	}

	test('ac7-flag an https image: refused on P (flag unset), accepted on R (MCP_ALLOW_REMOTE_LINKS=true) with no resource made; http: refused on R', async () => {
		const t = hex();
		const image = `![](https://img.example/m4s7-${t}.png)`;
		const off = (await live('P')).m;
		const offFolder = createdId(await tool(off, 'create_notebook', { title: `M4-S7 flag off ${t}` }), 'create_notebook (P)');
		const offAnswer = await tool(off, 'create_note', { title: `M4-S7 remote ${t}`, body: image, notebook_id: offFolder });
		const on = (await live('R')).m;
		const onFolder = createdId(await tool(on, 'create_notebook', { title: `M4-S7 flag on ${t}` }), 'create_notebook (R)');
		const resources = await resourceCount(on);
		const onAnswer = await tool(on, 'create_note', { title: `M4-S7 remote ${t}`, body: image, notebook_id: onFolder });
		const onId = String(json(onAnswer).id ?? '');
		const httpAnswer = await tool(on, 'create_note', { title: `M4-S7 http ${t}`, body: `![](http://img.example/m4s7-${t}.png)`, notebook_id: onFolder });
		expect({
			off: refusal(offAnswer, `img.example/m4s7-${t}.png`),
			offTitles: await noteTitlesIn(off.r, offFolder),
			on: { status: onAnswer.status, isError: onAnswer.result?.isError === true, body: /^[0-9a-f]{32}$/.test(onId) ? await bodyOf(on, onId) : null },
			onResources: await resourceCount(on),
			http: refusal(httpAnswer, `img.example/m4s7-${t}.png`),
			onTitles: (await noteTitlesIn(on.r, onFolder)).sort(),
		}).toEqual({
			off: { status: 200, isError: true, names: true },
			offTitles: [],
			on: { status: 200, isError: false, body: image },
			onResources: resources,
			http: { status: 200, isError: true, names: true },
			onTitles: [`M4-S7 remote ${t}`],
		});
	}, 30 * minute);

	test('ac8-fb every fallback create_note is POST /notes with metadata only, then PUT /notes/:id with the body (wire and CLI log); no POST /mcp', async () => {
		const { m } = await live('F');
		const t = hex();
		const folder = createdId(await tool(m, 'create_notebook', { title: `M4-S7 ac8 ${t}` }), 'create_notebook');
		const bodies = [`ac8 note ${t} [src](https://example.com/${t})`, `ac8 todo ${t}`];
		const mark = (await settledClipper(m.r)).length;
		const tap = tapDataApi(m.r.port);
		let answers: Answer[] = [];
		try {
			answers = [
				await tool(m, 'create_note', { title: `M4-S7 ac8 note ${t}`, body: bodies[0], notebook_id: folder }),
				await tool(m, 'create_note', { title: `M4-S7 ac8 todo ${t}`, body: bodies[1], notebook_id: folder, is_todo: true }),
			];
		} finally {
			tap.restore();
		}
		const writes = tap.seen.filter(s => s.method !== 'GET');
		const cli = writesIn((await settledClipper(m.r)).slice(mark));
		expect({
			errors: answers.filter(a => a.status !== 200 || a.result?.isError === true).map(a => a.raw.slice(0, 300)),
			control: tap.seen.some(s => s.method === 'GET'),
			wire: writes.map(s => (s.method === 'POST' && s.path === '/notes' ? { post: '/notes', metadataOnly: s.keys.every(k => metadataKeys.includes(k)), keys: s.keys.filter(k => !metadataKeys.includes(k)) } : { [s.method.toLowerCase()]: s.path, body: s.body })),
			cli,
		}).toEqual({
			errors: [],
			control: true,
			wire: [
				{ post: '/notes', metadataOnly: true, keys: [] }, { put: '/notes/:id', body: bodies[0] },
				{ post: '/notes', metadataOnly: true, keys: [] }, { put: '/notes/:id', body: bodies[1] },
			],
			cli: ['POST /notes', 'PUT /notes/:id', 'POST /notes', 'PUT /notes/:id'],
		});
	}, 30 * minute);

	test('ac8-pt every passthrough create_note is one POST /mcp: no POST /notes or PUT /notes on the wire or in the CLI log', async () => {
		const { m } = await live('P');
		const t = hex();
		const folder = createdId(await tool(m, 'create_notebook', { title: `M4-S7 ac8 pt ${t}` }), 'create_notebook');
		const mark = (await settledClipper(m.r)).length;
		const tap = tapDataApi(m.r.port);
		let answers: Answer[] = [];
		try {
			answers = [
				await tool(m, 'create_note', { title: `M4-S7 ac8 pt note ${t}`, body: `pt ${t} [src](https://example.com/${t})`, notebook_id: folder }),
				await tool(m, 'create_note', { title: `M4-S7 ac8 pt todo ${t}`, body: `pt todo ${t}`, notebook_id: folder, is_todo: true }),
			];
		} finally {
			tap.restore();
		}
		const writes = tap.seen.filter(s => s.method !== 'GET').map(s => `${s.method} ${s.path}`);
		expect({
			errors: answers.filter(a => a.status !== 200 || a.result?.isError === true).map(a => a.raw.slice(0, 300)),
			wire: writes,
			cli: writesIn((await settledClipper(m.r)).slice(mark)),
			titles: (await noteTitlesIn(m.r, folder)).sort(),
		}).toEqual({
			errors: [],
			wire: ['POST /mcp', 'POST /mcp'],
			cli: ['POST /mcp', 'POST /mcp'],
			titles: [`M4-S7 ac8 pt note ${t}`, `M4-S7 ac8 pt todo ${t}`].sort(),
		});
	}, 30 * minute);

	test('ac7-drift a combined passthrough update_note (prepend, append, replace_text) stores what computeUpdatedBody computes', async () => {
		const compute = await loadCompute();
		const { m } = await live('P');
		const t = hex();
		const folder = createdId(await tool(m, 'create_notebook', { title: `M4-S7 drift ${t}` }), 'create_notebook');
		const seeded = `mid ${t}`;
		const id = createdId(await tool(m, 'create_note', { title: `M4-S7 drift ${t}`, body: seeded, notebook_id: folder }), 'create_note (seed)');
		const args = { prepend: 'pre ', append: ' post', replace_text: { find: `${t} post`, replace: `${t} DONE [src](https://example.com/${t})` } };
		const mark = (await settledClipper(m.r)).length;
		const a = await tool(m, 'update_note', { id, ...args });
		expect({
			error: a.status !== 200 || a.result?.isError === true ? a.raw.slice(0, 300) : null,
			forwarded: writesIn((await settledClipper(m.r)).slice(mark)),
			stored: await bodyOf(m, id),
		}).toEqual({ error: null, forwarded: ['POST /mcp'], stored: compute(seeded, args) });
		expect(compute(seeded, args)).toBe(`pre mid ${t} DONE [src](https://example.com/${t})`);
	}, 30 * minute);
});
