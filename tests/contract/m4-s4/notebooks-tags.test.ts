// M4-S4 contract suite (docs/test-plans/M4-S4.md; M4.md §M4-S4: M4-AC9, M4-AC10, M4-AC11; ADR-0004 Decision 3; ADR-0008 "Destructive tools").
// The REAL pinned CLI under the REAL supervisor in this process (tests/contract/m4-s2/support.ts bootMcp), a throwaway joplin/server behind
// `web`; plain accounts, one fresh server user per supervisor. SYNC_INTERVAL and WRITE_DEBOUNCE 3600 s (bootSupervisor's defaults): no cycle
// runs in this file, so no row counts cycles or awaits a sync. MCP over real HTTP on the health port. Two supervisors:
//   P  passthrough (upstream's tools/list captured: precondition), MCP_ALLOW_PERMANENT_DELETE unset, MCP_RATE_LIMIT_WRITES=1000
//   F  MCP_PASSTHROUGH=false (the REST fallback) and MCP_ALLOW_PERMANENT_DELETE=true, MCP_RATE_LIMIT_WRITES=1000
// Upstream's /mcp has none of these tools at cli-v3.7.1, so both serve our REST implementation; P proves the passthrough doesn't forward them.
// F carries the flag so that the trash rows there also prove the default is still the trash when permanent delete is allowed.
// Every row that reads the CLI's request log takes its mark and its reading behind the H-S3-1 barrier (settledClipper).
// Rows:
//   s4-list-<P|F>  tools/list holds the seven with the table's annotations (delete_notebook and delete_tag: destructiveHint true).
//   ac9-rename-<P|F> rename_notebook: REST reads the new title; the CLI log shows PUT /folders/:id and no POST /mcp.
//   ac9-move-<P|F> move_notebook nests A under B (REST parent_id B), then un-nests it with parent_id "" (REST parent_id "").
//   ac9-cycle-<P|F> NEG A > B > C: moving A into C, and A into itself, is refused (isError, the cycle text); REST parent_id unchanged; no write
//                 in the CLI log after the mark.
//   ac9-trash-<P|F> delete_notebook on A (holding note n and sub-notebook S with note m): REST GET /folders/A deleted_time > 0, S and both notes
//                 deleted_time > 0 (upstream trashes the children); GET /folders no longer lists A or S, GET /folders?include_deleted=1 does.
//   ac9-perm-P    NEG {permanent: true} without MCP_ALLOW_PERMANENT_DELETE: isError, the flag text; REST A deleted_time 0; no write in the log.
//   ac9-conflicts-P (R-S4 §7) GUARD: at the pin, GET /folders/<id> returns the built-in record (status 200, the same id) for the conflicts and the
//                 trash folder ids; if a bump changes either id this fails. move_notebook of the conflicts folder, and into the trash folder, are
//                 refused with R-S4 §7's text; no write in the CLI log.
//   ac9-perm-F    with the flag, {permanent: true}: GET /folders/A and its note are 404 (gone, not in the trash).
//   ac10-list-<P|F> a tag with no note (REST POST /tags) and one with a note: list_all_tags lists both; list_tags (upstream's on P, the
//                 fallback's on F) omits the empty one (the negative control: the two listings differ exactly there).
//   ac10-page-F   105 tags: list_all_tags lists every one of them (REST pages of at most 100).
//   ac10-rename-<P|F> rename_tag: REST reads the new title, and the note's tags show it.
//   ac10-taken-P  NEG rename_tag to another tag's title in another case: isError, the taken text; both titles unchanged.
//   ac10-del-P    NEG delete_tag without the flag: isError, the flag text; the tag and its note link stay; no write in the log.
//   ac10-del-F    with the flag: GET /tags/:id 404, GET /tags lacks it, the note is still there (deleted_time 0, body unchanged) without the tag.
//   ac11-<P|F>    M4-AC11: notes N1, N2, N3 at orders o-3000, o-2000, o-1000 (set through REST): custom order N3, N2, N1 (precondition). reorder_note
//                 {N3, before_id N1} → N2, N3, N1; then {N1, before_id N2} → N1, N2, N3. Read through REST twice: sorted by upstream's custom
//                 order (`order` DESC, `user_created_time` DESC) and with the Data API's own `order_by=order&order_dir=DESC`. user_updated_time of
//                 the moved notes is unchanged (I10). The CLI log shows only PUT /notes/:id writes and no POST /mcp.
import { afterAll, beforeAll, describe, expect, test } from '@jest/globals';
import { randomBytes } from 'node:crypto';
import { join } from 'node:path';
import { createBack, createUser, removeBack, startStack } from '../support/headless.ts';
import type { Back, HeadlessStack, Secret, User } from '../support/headless.ts';
import { createStack, teardownStack, waitFor } from '../support/podman.ts';
import type { Stack } from '../support/podman.ts';
import { createRestNote, items, stopSupervisor } from '../m3-s3/support.ts';
import type { Running } from '../m3-s3/support.ts';
import { loadSnapshot } from '../../support/m4s2Tools.ts';
import { builtinFolderText, builtinFolders, conflictFolderId, customSequence, cycleText, folderTagTools, notebookPermanentOffText, tagDeleteOffText, tagTitleTakenText } from '../../support/m4s4FolderTagTools.ts';
import { bootMcp, json, listTools, mcpToken, restGet, restWrite, settledClipper, text, tool, writesIn } from '../m4-s2/support.ts';
import type { Answer, Mcp } from '../m4-s2/support.ts';

const minute = 60_000;
const hex = (): string => randomBytes(4).toString('hex');

describe('M4-S4 notebooks, tags, ordering (contract, real CLI, in-process supervisor)', () => {
	let stack: Stack | undefined;
	let back: Back | undefined;
	let hs: HeadlessStack;
	const running: { r: Running; secrets: Secret[] }[] = [];
	const logsDir = (): string => join(stack?.logsDir ?? '/tmp', 'm4-s4');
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
			// Precondition (named deadline): upstream's tools/list is captured, so the passthrough is live for upstream's names.
			const want = loadSnapshot().tools.find(t => t.name === 'create_note')?.description;
			await waitFor(`${label}: the passthrough's capture of upstream's tools/list`, async () => ((await listTools(m)).find(t => t.name === 'create_note')?.description === want ? true : undefined), { timeoutMs: 3 * minute, intervalMs: 250 });
		}
		return { m, user };
	};
	const live = async (key: 'P' | 'F'): Promise<{ m: Mcp; user: User }> => {
		const env: Record<string, Record<string, string>> = {
			P: { MCP_RATE_LIMIT_WRITES: '1000' },
			F: { MCP_PASSTHROUGH: 'false', MCP_ALLOW_PERMANENT_DELETE: 'true', MCP_RATE_LIMIT_WRITES: '1000' },
		};
		servers[key] ??= await boot(`m4s4-${key.toLowerCase()}`, env[key], key === 'P');
		return servers[key] as { m: Mcp; user: User };
	};
	// A setup write must succeed before any criterion is read.
	const createdId = (a: Answer, what: string): string => {
		const id = String(json(a).id ?? '');
		if (a.status !== 200 || a.result?.isError === true || !/^[0-9a-f]{32}$/.test(id)) throw new Error(`precondition: ${what} gave no id: HTTP ${a.status} ${a.raw.slice(0, 300)}`);
		return id;
	};
	const restId = (r: { status: number; body: Record<string, unknown> }, what: string): string => {
		const id = String(r.body.id ?? '');
		if (r.status !== 200 || !/^[0-9a-f]{32}$/.test(id)) throw new Error(`precondition: ${what}: HTTP ${r.status} ${JSON.stringify(r.body).slice(0, 300)}`);
		return id;
	};
	const ok = (a: Answer): { status: number; isError: boolean } => ({ status: a.status, isError: a.result?.isError === true });
	const refused = (a: Answer): { status: number; isError: boolean; text: string } => ({ ...ok(a), text: text(a) });
	const makeNotebook = async (m: Mcp, title: string, parent?: string): Promise<string> => createdId(await tool(m, 'create_notebook', { title, ...(parent ? { parent_id: parent } : {}) }), `create_notebook ${title}`);
	const folderField = async (m: Mcp, id: string): Promise<{ status: number; parent_id: unknown; deleted_time: number; title: unknown }> => {
		const res = await restGet(m.r, `/folders/${id}?fields=id,title,parent_id,deleted_time`);
		return { status: res.status, parent_id: res.body.parent_id, deleted_time: Number(res.body.deleted_time ?? 0), title: res.body.title };
	};
	const noteDeleted = async (m: Mcp, id: string): Promise<{ status: number; deleted_time: number }> => {
		const res = await restGet(m.r, `/notes/${id}?fields=id,deleted_time`);
		return { status: res.status, deleted_time: Number(res.body.deleted_time ?? 0) };
	};
	const allPages = async (m: Mcp, path: string): Promise<Record<string, unknown>[]> => {
		const out: Record<string, unknown>[] = [];
		for (let page = 1; page <= 50; page++) {
			const body = (await restGet(m.r, `${path}${path.includes('?') ? '&' : '?'}limit=100&page=${page}`)).body;
			out.push(...items(body));
			if (body.has_more !== true) return out;
		}
		throw new Error(`more than 50 pages at ${path}`);
	};
	const folderIds = async (m: Mcp, deleted: boolean): Promise<string[]> => (await allPages(m, `/folders?fields=id${deleted ? '&include_deleted=1' : ''}`)).map(f => String(f.id));
	const tagIds = (a: Answer): string[] => ((json(a).tags ?? []) as { id?: unknown }[]).map(t => String(t.id));
	const tagTitlesOf = async (m: Mcp, id: string): Promise<string[]> => items((await restGet(m.r, `/notes/${id}/tags?fields=id,title`)).body).map(t => String(t.title));
	const cliWritesSince = async (m: Mcp, mark: number): Promise<string[]> => writesIn((await settledClipper(m.r)).slice(mark));

	beforeAll(async () => {
		stack = createStack('m4s4nbtags', 'm4-s4');
		back = createBack(stack);
		hs = await startStack(stack, back);
	}, 30 * minute);

	afterAll(async () => {
		for (const { r, secrets } of running) await stopSupervisor(r, logsDir(), secrets);
		teardownStack(stack);
		removeBack(back);
	}, 5 * minute);

	for (const key of ['P', 'F'] as const) {
		test(`s4-list-${key} tools/list holds the seven with the table's annotations (destructiveHint on delete_notebook and delete_tag)`, async () => {
			const { m } = await live(key);
			const list = await listTools(m);
			expect(folderTagTools.map(row => ({ name: row.name, annotations: list.find(t => t.name === row.name)?.annotations ?? null })))
				.toEqual(folderTagTools.map(row => ({ name: row.name, annotations: row.annotations })));
		}, 30 * minute);

		test(`ac9-rename-${key} rename_notebook changes the title (REST); the CLI saw PUT /folders/:id and no /mcp`, async () => {
			const { m } = await live(key);
			const t = hex();
			const id = await makeNotebook(m, `M4-S4 rename ${t}`);
			const mark = (await settledClipper(m.r)).length;
			const title = `M4-S4 renamed ${t} Ünï 中文`;
			const a = await tool(m, 'rename_notebook', { notebook_id: id, title });
			const cli = await cliWritesSince(m, mark);
			expect({ answer: ok(a), title: (await folderField(m, id)).title, cli: { puts: cli.filter(l => l === 'PUT /folders/:id').length, mcp: cli.filter(l => l === 'POST /mcp').length } })
				.toEqual({ answer: { status: 200, isError: false }, title, cli: { puts: 1, mcp: 0 } });
		}, 30 * minute);

		test(`ac9-move-${key} move_notebook nests a notebook and un-nests it with parent_id ""`, async () => {
			const { m } = await live(key);
			const t = hex();
			const a = await makeNotebook(m, `M4-S4 move A ${t}`);
			const b = await makeNotebook(m, `M4-S4 move B ${t}`);
			const nest = await tool(m, 'move_notebook', { notebook_id: a, parent_id: b });
			const nested = (await folderField(m, a)).parent_id;
			const unNest = await tool(m, 'move_notebook', { notebook_id: a, parent_id: '' });
			expect({ answers: [nest, unNest].map(ok), nested, top: (await folderField(m, a)).parent_id })
				.toEqual({ answers: [0, 1].map(() => ({ status: 200, isError: false })), nested: b, top: '' });
		}, 30 * minute);

		test(`ac9-cycle-${key} NEG a move into its own descendant, or itself, is refused; nothing changes; no write reached the CLI`, async () => {
			const { m } = await live(key);
			const t = hex();
			const a = await makeNotebook(m, `M4-S4 cycle A ${t}`);
			const b = await makeNotebook(m, `M4-S4 cycle B ${t}`, a);
			const c = await makeNotebook(m, `M4-S4 cycle C ${t}`, b);
			const mark = (await settledClipper(m.r)).length;
			const intoGrandchild = await tool(m, 'move_notebook', { notebook_id: a, parent_id: c });
			const intoSelf = await tool(m, 'move_notebook', { notebook_id: a, parent_id: a });
			const cli = await cliWritesSince(m, mark);
			expect({ refused: [intoGrandchild, intoSelf].map(refused), parents: [(await folderField(m, a)).parent_id, (await folderField(m, b)).parent_id, (await folderField(m, c)).parent_id], cli })
				.toEqual({ refused: [{ status: 200, isError: true, text: cycleText(a, c) }, { status: 200, isError: true, text: cycleText(a, a) }], parents: ['', a, b], cli: [] });
		}, 30 * minute);

		test(`ac9-trash-${key} delete_notebook sends the notebook, its sub-notebook and their notes to the trash (deleted_time > 0)`, async () => {
			const { m } = await live(key);
			const t = hex();
			const a = await makeNotebook(m, `M4-S4 trash A ${t}`);
			const sub = await makeNotebook(m, `M4-S4 trash S ${t}`, a);
			const n = await createRestNote(m.r, a, `M4-S4 trash n ${t}`, 'n');
			const nm = await createRestNote(m.r, sub, `M4-S4 trash m ${t}`, 'm');
			const del = await tool(m, 'delete_notebook', { notebook_id: a });
			const [fa, fs] = [await folderField(m, a), await folderField(m, sub)];
			const [dn, dm] = [await noteDeleted(m, n), await noteDeleted(m, nm)];
			const listed = await folderIds(m, false);
			const withDeleted = await folderIds(m, true);
			expect({
				answer: ok(del), folders: [fa, fs].map(f => ({ status: f.status, trashed: f.deleted_time > 0 })), notes: [dn, dm].map(x => ({ status: x.status, trashed: x.deleted_time > 0 })),
				listed: [a, sub].filter(id => listed.includes(id)), inTrash: [a, sub].filter(id => withDeleted.includes(id)),
			}).toEqual({
				answer: { status: 200, isError: false }, folders: [0, 1].map(() => ({ status: 200, trashed: true })), notes: [0, 1].map(() => ({ status: 200, trashed: true })),
				listed: [], inTrash: [a, sub],
			});
		}, 30 * minute);

		test(`ac10-list-${key} list_all_tags includes a tag with no notes; control: list_tags omits exactly that one`, async () => {
			const { m } = await live(key);
			const t = hex();
			const folder = await makeNotebook(m, `M4-S4 tags ${t}`);
			const n = await createRestNote(m.r, folder, `M4-S4 tagged ${t}`, 'x');
			const used = restId(await restWrite(m.r, 'POST', '/tags', { title: `m4s4 used ${t}` }), 'POST /tags (used)');
			const linked = await restWrite(m.r, 'POST', `/tags/${used}/notes`, { id: n });
			if (linked.status !== 200) throw new Error(`precondition: POST /tags/:id/notes returned ${linked.status}`);
			const empty = restId(await restWrite(m.r, 'POST', '/tags', { title: `m4s4 empty ${t}` }), 'POST /tags (empty)');
			const all = await tool(m, 'list_all_tags');
			const some = await tool(m, 'list_tags');
			const rest = (await allPages(m, '/tags?fields=id')).map(x => String(x.id));
			expect({ answers: [all, some].map(ok), rest: [used, empty].filter(id => rest.includes(id)), all: [used, empty].filter(id => tagIds(all).includes(id)), some: [used, empty].filter(id => tagIds(some).includes(id)) })
				.toEqual({ answers: [0, 1].map(() => ({ status: 200, isError: false })), rest: [used, empty], all: [used, empty], some: [used] });
		}, 30 * minute);

		test(`ac10-rename-${key} rename_tag renames the tag; the note's tags show the new title`, async () => {
			const { m } = await live(key);
			const t = hex();
			const folder = await makeNotebook(m, `M4-S4 rename tag ${t}`);
			const n = await createRestNote(m.r, folder, `M4-S4 rename tag note ${t}`, 'x');
			const tag = restId(await restWrite(m.r, 'POST', '/tags', { title: `m4s4 old ${t}` }), 'POST /tags');
			await restWrite(m.r, 'POST', `/tags/${tag}/notes`, { id: n });
			const title = `m4s4 new ${t} Ünï`;
			const a = await tool(m, 'rename_tag', { tag_id: tag, title });
			expect({ answer: ok(a), title: (await restGet(m.r, `/tags/${tag}?fields=id,title`)).body.title, onNote: await tagTitlesOf(m, n) })
				.toEqual({ answer: { status: 200, isError: false }, title, onNote: [title] });
		}, 30 * minute);

		test(`ac11-${key} M4-AC11 reorder_note puts the note directly before before_id in upstream's custom order; user_updated_time kept`, async () => {
			const { m } = await live(key);
			const t = hex();
			const folder = await makeNotebook(m, `M4-S4 order ${t}`);
			const ids = [];
			for (const i of [1, 2, 3]) ids.push(await createRestNote(m.r, folder, `M4-S4 order N${i} ${t}`, `n${i}`));
			const [n1, n2, n3] = ids;
			// Distinct orders, so the precondition doesn't depend on two notes created in the same millisecond.
			const base = Date.now();
			for (const [id, order] of [[n1, base - 3000], [n2, base - 2000], [n3, base - 1000]] as [string, number][]) {
				const put = await restWrite(m.r, 'PUT', `/notes/${id}`, { order });
				if (put.status !== 200) throw new Error(`precondition: PUT /notes/:id {order} returned ${put.status}`);
			}
			const custom = async (): Promise<string[]> => customSequence(items((await restGet(m.r, `/folders/${folder}/notes?fields=id,order,user_created_time&limit=100`)).body)
				.map(x => ({ id: String(x.id), order: Number(x.order), user_created_time: Number(x.user_created_time) })));
			const apiOrder = async (): Promise<string[]> => items((await restGet(m.r, `/folders/${folder}/notes?fields=id&order_by=order&order_dir=DESC&limit=100`)).body).map(x => String(x.id));
			const updated = async (id: string): Promise<number> => Number((await restGet(m.r, `/notes/${id}?fields=id,user_updated_time`)).body.user_updated_time);
			const before = { custom: await custom(), api: await apiOrder() };
			if (JSON.stringify(before.custom) !== JSON.stringify([n3, n2, n1])) throw new Error(`precondition: the custom order is not N3, N2, N1: ${JSON.stringify(before)}`);
			const times = { n1: await updated(n1), n3: await updated(n3) };
			const mark = (await settledClipper(m.r)).length;
			const first = await tool(m, 'reorder_note', { note_id: n3, before_id: n1 });
			const afterFirst = { custom: await custom(), api: await apiOrder() };
			const second = await tool(m, 'reorder_note', { note_id: n1, before_id: n2 });
			const afterSecond = { custom: await custom(), api: await apiOrder() };
			const cli = await cliWritesSince(m, mark);
			expect({
				answers: [first, second].map(ok), before, afterFirst, afterSecond, kept: { n1: await updated(n1) === times.n1, n3: await updated(n3) === times.n3 },
				cli: { other: cli.filter(l => l !== 'PUT /notes/:id'), mcp: cli.filter(l => l === 'POST /mcp').length },
			}).toEqual({
				answers: [0, 1].map(() => ({ status: 200, isError: false })),
				before: { custom: [n3, n2, n1], api: [n3, n2, n1] },
				afterFirst: { custom: [n2, n3, n1], api: [n2, n3, n1] },
				afterSecond: { custom: [n1, n2, n3], api: [n1, n2, n3] },
				kept: { n1: true, n3: true },
				cli: { other: [], mcp: 0 },
			});
		}, 30 * minute);
	}

	test('ac9-perm-P NEG permanent delete without MCP_ALLOW_PERMANENT_DELETE is refused; the notebook stays; no write reached the CLI', async () => {
		const { m } = await live('P');
		const t = hex();
		const a = await makeNotebook(m, `M4-S4 perm P ${t}`);
		const mark = (await settledClipper(m.r)).length;
		const del = await tool(m, 'delete_notebook', { notebook_id: a, permanent: true });
		const cli = await cliWritesSince(m, mark);
		const f = await folderField(m, a);
		expect({ answer: refused(del), folder: { status: f.status, deleted_time: f.deleted_time }, cli })
			.toEqual({ answer: { status: 200, isError: true, text: notebookPermanentOffText }, folder: { status: 200, deleted_time: 0 }, cli: [] });
	}, 30 * minute);

	test('ac9-conflicts-P R-S4 §7 GUARD the built-in conflicts and trash ids answer 200 at the pin; the tools refuse both; no write reached the CLI', async () => {
		const { m } = await live('P');
		const a = await makeNotebook(m, `M4-S4 builtin ${hex()}`);
		const probes = [];
		for (const f of builtinFolders) {
			const res = await restGet(m.r, `/folders/${f.id}?fields=id,parent_id`);
			probes.push({ id: f.id, status: res.status, sameId: res.body.id === f.id });
		}
		const mark = (await settledClipper(m.r)).length;
		const moveIt = await tool(m, 'move_notebook', { notebook_id: conflictFolderId, parent_id: a });
		const moveInto = await tool(m, 'move_notebook', { notebook_id: a, parent_id: builtinFolders[1].id });
		const cli = await cliWritesSince(m, mark);
		expect({ probes, answers: [moveIt, moveInto].map(refused), parent: (await folderField(m, a)).parent_id, cli }).toEqual({
			probes: builtinFolders.map(f => ({ id: f.id, status: 200, sameId: true })),
			answers: [
				{ status: 200, isError: true, text: builtinFolderText(conflictFolderId, 'Conflicts') },
				{ status: 200, isError: true, text: builtinFolderText(builtinFolders[1].id, 'Trash') },
			],
			parent: '', cli: [],
		});
	}, 30 * minute);

	test('ac9-perm-F with MCP_ALLOW_PERMANENT_DELETE=true, permanent delete removes the notebook and its note for good (404, not in the trash)', async () => {
		const { m } = await live('F');
		const t = hex();
		const a = await makeNotebook(m, `M4-S4 perm F ${t}`);
		const n = await createRestNote(m.r, a, `M4-S4 perm F note ${t}`, 'x');
		const del = await tool(m, 'delete_notebook', { notebook_id: a, permanent: true });
		expect({ answer: ok(del), folder: (await folderField(m, a)).status, note: (await noteDeleted(m, n)).status, inTrash: (await folderIds(m, true)).includes(a) })
			.toEqual({ answer: { status: 200, isError: false }, folder: 404, note: 404, inTrash: false });
	}, 30 * minute);

	test('ac10-page-F list_all_tags lists every one of 105 tags (more than one REST page)', async () => {
		const { m } = await live('F');
		const t = hex();
		const made: string[] = [];
		for (let i = 0; i < 105; i++) made.push(restId(await restWrite(m.r, 'POST', '/tags', { title: `m4s4 page ${t} ${String(i).padStart(3, '0')}` }), `POST /tags #${i}`));
		const a = await tool(m, 'list_all_tags');
		expect({ answer: ok(a), missing: made.filter(id => !tagIds(a).includes(id)).length }).toEqual({ answer: { status: 200, isError: false }, missing: 0 });
	}, 30 * minute);

	test('ac10-taken-P NEG rename_tag to another tag\'s title (another case) is refused; both titles unchanged', async () => {
		const { m } = await live('P');
		const t = hex();
		const one = restId(await restWrite(m.r, 'POST', '/tags', { title: `m4s4 one ${t}` }), 'POST /tags (one)');
		const two = restId(await restWrite(m.r, 'POST', '/tags', { title: `m4s4 two ${t}` }), 'POST /tags (two)');
		const wanted = `M4S4 TWO ${t.toUpperCase()}`;
		const a = await tool(m, 'rename_tag', { tag_id: one, title: wanted });
		const title = async (id: string): Promise<unknown> => (await restGet(m.r, `/tags/${id}?fields=id,title`)).body.title;
		expect({ answer: refused(a), titles: [await title(one), await title(two)] })
			.toEqual({ answer: { status: 200, isError: true, text: tagTitleTakenText(wanted, two) }, titles: [`m4s4 one ${t}`, `m4s4 two ${t}`] });
	}, 30 * minute);

	test('ac10-del-P NEG delete_tag without MCP_ALLOW_PERMANENT_DELETE is refused; the tag and its link stay; no write reached the CLI', async () => {
		const { m } = await live('P');
		const t = hex();
		const folder = await makeNotebook(m, `M4-S4 del P ${t}`);
		const n = await createRestNote(m.r, folder, `M4-S4 del P note ${t}`, 'x');
		const tag = restId(await restWrite(m.r, 'POST', '/tags', { title: `m4s4 keep ${t}` }), 'POST /tags');
		await restWrite(m.r, 'POST', `/tags/${tag}/notes`, { id: n });
		const mark = (await settledClipper(m.r)).length;
		const a = await tool(m, 'delete_tag', { tag_id: tag });
		const cli = await cliWritesSince(m, mark);
		expect({ answer: refused(a), tag: (await restGet(m.r, `/tags/${tag}?fields=id`)).status, onNote: await tagTitlesOf(m, n), cli })
			.toEqual({ answer: { status: 200, isError: true, text: tagDeleteOffText }, tag: 200, onNote: [`m4s4 keep ${t}`], cli: [] });
	}, 30 * minute);

	test('ac10-del-F with MCP_ALLOW_PERMANENT_DELETE=true delete_tag deletes the tag; the note keeps existing, without it', async () => {
		const { m } = await live('F');
		const t = hex();
		const folder = await makeNotebook(m, `M4-S4 del F ${t}`);
		const body = `M4-S4 del F body ${t}`;
		const n = await createRestNote(m.r, folder, `M4-S4 del F note ${t}`, body);
		const tag = restId(await restWrite(m.r, 'POST', '/tags', { title: `m4s4 gone ${t}` }), 'POST /tags');
		await restWrite(m.r, 'POST', `/tags/${tag}/notes`, { id: n });
		const a = await tool(m, 'delete_tag', { tag_id: tag });
		const noteNow = (await restGet(m.r, `/notes/${n}?fields=id,body,deleted_time`)).body;
		const tags = (await allPages(m, '/tags?fields=id')).map(x => String(x.id));
		expect({ answer: ok(a), tag: (await restGet(m.r, `/tags/${tag}?fields=id`)).status, listed: tags.includes(tag), note: { body: noteNow.body, deleted_time: Number(noteNow.deleted_time ?? 0) }, onNote: await tagTitlesOf(m, n) })
			.toEqual({ answer: { status: 200, isError: false }, tag: 404, listed: false, note: { body, deleted_time: 0 }, onNote: [] });
	}, 30 * minute);
});
