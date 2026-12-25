// M4-S5 contract suite, plain accounts (docs/test-plans/M4-S5.md; M4.md §M4-S5: M4-AC12, M4-AC13; ADR-0004 Decision 3, R-M4 §6, R-S7 §1/§2).
// The REAL pinned CLI under the REAL supervisor in this process (tests/contract/m4-s2/support.ts bootMcp), a throwaway joplin/server behind
// `web`, one fresh server user per supervisor. SYNC_INTERVAL and WRITE_DEBOUNCE 3600 s (bootSupervisor's defaults): no cycle runs in this
// file, so no row counts cycles or awaits a sync. MCP over real HTTP on the health port. Two supervisors:
//   P  passthrough (upstream's tools/list captured: precondition), MCP_RATE_LIMIT_WRITES=1000
//   F  MCP_PASSTHROUGH=false (the REST fallback), MCP_RATE_LIMIT_WRITES=1000
// Upstream's /mcp has none of the S5 tools at cli-v3.7.1, so both serve our REST implementation; P proves the passthrough doesn't forward them.
// Every row that reads the CLI's request log takes its mark and its reading behind the H-S3-1 barrier (settledClipper).
// Rows:
//   s5-list-<P|F>      tools/list holds the five with the table's annotations; attach_file's schema has no `path`.
//   ac12-roundtrip-<P|F> M4-AC12: a PNG (valid, 64x48) through attach_file: REST GET /resources/:id/file has the same sha256, the resource's
//                    title is the file name and its mime image/png; the note's body is the old body + "\n\n" + ![name](:/id) exactly; the CLI
//                    log shows POST /resources then PUT /notes/:id, and no POST /notes and no /mcp.
//   ac12-cap-P         M4-AC12 the default cap: exactly 7 340 032 random bytes round-trip (sha256 through REST); 7 340 033 are refused with I4's
//                    text and the CLI log has no write after the mark (no POST /resources).
//   ac12-path-P        M4-AC12 NEG: {path: <the CLI profile's database.sqlite>} (with and without content_base64) is refused with I6's text; no
//                    write in the CLI log; no resource was created (GET /resources count unchanged).
//   ac12-sanitize-P    R-S7 / M4-AC24: attach_file on a note whose body holds a remote image keeps that body as it was (no download: the
//                    resource count rises by exactly the one attachment), and the write goes through PUT, never POST /notes.
//   ac13-trash-<P|F>   M4-AC13: delete_note on a note and delete_notebook on a notebook (with its own note): list_trash lists the note, the
//                    notebook and the notebook's note (type, title, deleted_time > 0); a live note is not listed (control).
//   ac13-restore-<P|F> M4-AC13: a note in a trashed notebook: restore_from_trash on the note restores the notebook too (REST deleted_time 0 on
//                    both; GET /folders/:id/notes lists the note again; list_notebooks lists the notebook); a sibling note trashed with the
//                    notebook stays in the trash (Q4's default); list_trash no longer lists the two.
//   ac13-restore-neg-P NEG restore_from_trash on a live note → I11's text; nothing written in the CLI log.
//   ac13-norev-P       M4-AC13 on a profile with no revision: list_note_revisions → items [] (the headless never creates revisions itself:
//                    edits through MCP make none).
import { afterAll, beforeAll, describe, expect, test } from '@jest/globals';
import { randomBytes } from 'node:crypto';
import { join } from 'node:path';
import { createBack, createUser, removeBack, startStack } from '../support/headless.ts';
import type { Back, HeadlessStack, Secret, User } from '../support/headless.ts';
import { createStack, teardownStack, waitFor } from '../support/podman.ts';
import type { Stack } from '../support/podman.ts';
import { apiBytes, items, sha256, stopSupervisor } from '../m3-s3/support.ts';
import type { Running } from '../m3-s3/support.ts';
import { loadSnapshot } from '../../support/m4s2Tools.ts';
import { attachTooLargeText, attachmentCap, b64, notInTrashText, pathArgumentText, pngBytes, s5Tools } from '../../support/m4s5Tools.ts';
import { bootMcp, json, listTools, mcpToken, restGet, restWrite, settledClipper, text, tool, writesIn } from '../m4-s2/support.ts';
import type { Answer, Mcp } from '../m4-s2/support.ts';

const minute = 60_000;
const hex = (): string => randomBytes(4).toString('hex');

describe('M4-S5 attachments, trash, revisions (contract, plain accounts, real CLI, in-process supervisor)', () => {
	let stack: Stack | undefined;
	let back: Back | undefined;
	let hs: HeadlessStack;
	const running: { r: Running; secrets: Secret[] }[] = [];
	const logsDir = (): string => join(stack?.logsDir ?? '/tmp', 'm4-s5');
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
			const want = loadSnapshot().tools.find(t => t.name === 'create_note')?.description;
			await waitFor(`${label}: the passthrough's capture of upstream's tools/list`, async () => ((await listTools(m)).find(t => t.name === 'create_note')?.description === want ? true : undefined), { timeoutMs: 3 * minute, intervalMs: 250 });
		}
		return { m, user };
	};
	const live = async (key: 'P' | 'F'): Promise<{ m: Mcp; user: User }> => {
		const env: Record<string, Record<string, string>> = { P: { MCP_RATE_LIMIT_WRITES: '1000' }, F: { MCP_PASSTHROUGH: 'false', MCP_RATE_LIMIT_WRITES: '1000' } };
		servers[key] ??= await boot(`m4s5-${key.toLowerCase()}`, env[key], key === 'P');
		return servers[key] as { m: Mcp; user: User };
	};
	const createdId = (a: Answer, what: string): string => {
		const id = String(json(a).id ?? '');
		if (a.status !== 200 || a.result?.isError === true || !/^[0-9a-f]{32}$/.test(id)) throw new Error(`precondition: ${what} gave no id: HTTP ${a.status} ${a.raw.slice(0, 300)}`);
		return id;
	};
	const succeeded = (a: Answer, what: string): Answer => {
		if (a.status !== 200 || a.result?.isError === true) throw new Error(`precondition: ${what} failed: HTTP ${a.status} ${a.raw.slice(0, 300)}`);
		return a;
	};
	const refused = (a: Answer): { status: number; isError: boolean; text: string } => ({ status: a.status, isError: a.result?.isError === true, text: text(a) });
	const makeNotebook = async (m: Mcp, title: string): Promise<string> => createdId(await tool(m, 'create_notebook', { title }), `create_notebook ${title}`);
	const note = async (m: Mcp, folder: string, title: string, body: string): Promise<string> => createdId(await tool(m, 'create_note', { title, body, notebook_id: folder }), `create_note ${title}`);
	const record = async (m: Mcp, path: string, fields: string): Promise<{ status: number } & Record<string, unknown>> => {
		const res = await restGet(m.r, `${path}${path.includes('?') ? '&' : '?'}fields=${fields}`);
		// Only the asked fields (D3): the Data API adds `type_` to every item.
		const picked = Object.fromEntries(fields.split(',').filter(f => f in res.body).map(f => [f, res.body[f]]));
		return { status: res.status, ...picked };
	};
	const fileSha = async (m: Mcp, rid: string): Promise<{ status: number; sha: string; size: number }> => m.r.withApi(async api => {
		const res = await apiBytes(api, `/resources/${rid}/file`);
		return { status: res.status, sha: sha256(res.bytes), size: res.bytes.length };
	});
	const resourceCount = async (m: Mcp): Promise<number> => {
		let n = 0;
		for (let page = 1; page <= 50; page++) {
			const body = (await restGet(m.r, `/resources?fields=id&limit=100&page=${page}`)).body;
			n += items(body).length;
			if (body.has_more !== true) return n;
		}
		throw new Error('more than 50 pages of resources');
	};
	const allTrash = async (m: Mcp): Promise<Record<string, unknown>[]> => {
		const out: Record<string, unknown>[] = [];
		let cursor: string | undefined;
		for (let i = 0; i < 50; i++) {
			const a = succeeded(await tool(m, 'list_trash', { limit: 100, ...(cursor ? { cursor } : {}) }), 'list_trash');
			const page = json(a);
			out.push(...((page.items ?? []) as Record<string, unknown>[]));
			if (typeof page.next_cursor !== 'string') return out;
			cursor = page.next_cursor;
		}
		throw new Error('list_trash: more than 50 pages');
	};
	const cliWritesSince = async (m: Mcp, mark: number): Promise<string[]> => writesIn((await settledClipper(m.r)).slice(mark));
	const mcpLines = (lines: string[]): string[] => lines.filter(l => / \/mcp\b/.test(l));

	beforeAll(async () => {
		stack = createStack('m4s5attach', 'm4-s5');
		back = createBack(stack);
		hs = await startStack(stack, back);
	}, 30 * minute);

	afterAll(async () => {
		for (const { r, secrets } of running) await stopSupervisor(r, logsDir(), secrets);
		teardownStack(stack);
		removeBack(back);
	}, 5 * minute);

	for (const key of ['P', 'F'] as const) {
		test(`s5-list-${key} tools/list holds the five with the table's annotations; attach_file takes no path`, async () => {
			const { m } = await live(key);
			const list = await listTools(m);
			const attach = list.find(t => t.name === 'attach_file') as { inputSchema?: { properties?: Record<string, unknown> } } | undefined;
			expect({
				annotations: s5Tools.map(row => ({ name: row.name, annotations: list.find(t => t.name === row.name)?.annotations ?? null })),
				path: Object.keys(attach?.inputSchema?.properties ?? {}).includes('path'),
			}).toEqual({ annotations: s5Tools.map(row => ({ name: row.name, annotations: row.annotations })), path: false });
		}, 30 * minute);

		test(`ac12-roundtrip-${key} M4-AC12 a PNG round-trips byte for byte; the body gains the link; the CLI saw POST /resources, PUT /notes/:id, no POST /notes, no /mcp`, async () => {
			const { m } = await live(key);
			const t = hex();
			const folder = await makeNotebook(m, `nst s5 attach ${t}`);
			const nid = await note(m, folder, `nst s5 attach note ${t}`, `body ${t}`);
			const png = pngBytes(64, 48, 7);
			const name = `nst-${t}.png`;
			const mark = (await settledClipper(m.r)).length;
			const a = await tool(m, 'attach_file', { note_id: nid, filename: name, mime: 'image/png', content_base64: b64(png) });
			const lines = (await settledClipper(m.r)).slice(mark);
			const rid = String(json(a).resource_id ?? '');
			expect({
				isError: a.result?.isError === true,
				result: { note_id: json(a).note_id, filename: json(a).filename, size: json(a).size, markdown: json(a).markdown, rid: /^[0-9a-f]{32}$/.test(rid) },
				file: await fileSha(m, rid),
				resource: await record(m, `/resources/${rid}`, 'id,title,mime,size'),
				body: (await record(m, `/notes/${nid}`, 'id,body')).body,
				writes: writesIn(lines),
				mcp: mcpLines(lines),
			}).toEqual({
				isError: false,
				result: { note_id: nid, filename: name, size: png.length, markdown: `![${name}](:/${rid})`, rid: true },
				file: { status: 200, sha: sha256(png), size: png.length },
				resource: { status: 200, id: rid, title: name, mime: 'image/png', size: png.length },
				body: `body ${t}\n\n![${name}](:/${rid})`,
				writes: ['POST /resources', 'PUT /notes/:id'],
				mcp: [],
			});
		}, 30 * minute);

		test(`ac13-trash-${key} M4-AC13 list_trash lists a trashed note, a trashed notebook and its note; a live note is not listed`, async () => {
			const { m } = await live(key);
			const t = hex();
			const keep = await makeNotebook(m, `nst s5 keep ${t}`);
			const liveNote = await note(m, keep, `nst s5 live ${t}`, 'live');
			const lone = await note(m, keep, `nst s5 lone ${t}`, 'lone');
			const gone = await makeNotebook(m, `nst s5 gone ${t}`);
			const inside = await note(m, gone, `nst s5 inside ${t}`, 'inside');
			succeeded(await tool(m, 'delete_note', { id: lone }), 'delete_note');
			succeeded(await tool(m, 'delete_notebook', { notebook_id: gone }), 'delete_notebook');
			const trash = await allTrash(m);
			const pick = (id: string): Record<string, unknown> | null => {
				const it = trash.find(i => i.id === id);
				return it ? { type: it.type, title: it.title, deleted: Number(it.deleted_time) > 0 } : null;
			};
			expect({ lone: pick(lone), gone: pick(gone), inside: pick(inside), live: pick(liveNote), keep: pick(keep) }).toEqual({
				lone: { type: 'note', title: `nst s5 lone ${t}`, deleted: true },
				gone: { type: 'notebook', title: `nst s5 gone ${t}`, deleted: true },
				inside: { type: 'note', title: `nst s5 inside ${t}`, deleted: true },
				live: null,
				keep: null,
			});
		}, 30 * minute);

		test(`ac13-restore-${key} M4-AC13 restoring a note in a trashed notebook restores the notebook too; a sibling stays in the trash`, async () => {
			const { m } = await live(key);
			const t = hex();
			const folder = await makeNotebook(m, `nst s5 restore ${t}`);
			const target = await note(m, folder, `nst s5 target ${t}`, 'target');
			const sibling = await note(m, folder, `nst s5 sibling ${t}`, 'sibling');
			succeeded(await tool(m, 'delete_notebook', { notebook_id: folder }), 'delete_notebook');
			const pre = Number((await record(m, `/folders/${folder}`, 'id,deleted_time')).deleted_time);
			if (!(pre > 0)) throw new Error(`precondition: the notebook is not in the trash (deleted_time ${pre})`);
			const a = await tool(m, 'restore_from_trash', { id: target });
			const inFolder = items((await restGet(m.r, `/folders/${folder}/notes?fields=id&limit=100`)).body).map(n => String(n.id));
			const notebookList = text(succeeded(await tool(m, 'list_notebooks'), 'list_notebooks'));
			const trashIds = (await allTrash(m)).map(i => String(i.id));
			expect({
				isError: a.result?.isError === true,
				deleted: {
					folder: Number((await record(m, `/folders/${folder}`, 'id,deleted_time')).deleted_time),
					target: Number((await record(m, `/notes/${target}`, 'id,deleted_time')).deleted_time),
					sibling: Number((await record(m, `/notes/${sibling}`, 'id,deleted_time')).deleted_time) > 0,
				},
				inFolder, listed: notebookList.includes(folder),
				trash: { folder: trashIds.includes(folder), target: trashIds.includes(target), sibling: trashIds.includes(sibling) },
			}).toEqual({
				isError: false,
				deleted: { folder: 0, target: 0, sibling: true },
				inFolder: [target], listed: true,
				trash: { folder: false, target: false, sibling: true },
			});
		}, 30 * minute);
	}

	test('ac12-cap-P M4-AC12 exactly 7 340 032 bytes round-trip; 7 340 033 are refused with the cap text and nothing reaches the CLI', async () => {
		const { m } = await live('P');
		const t = hex();
		const folder = await makeNotebook(m, `nst s5 cap ${t}`);
		const nid = await note(m, folder, `nst s5 cap note ${t}`, '');
		const bytes = randomBytes(attachmentCap.maxBytes);
		const a = await tool(m, 'attach_file', { note_id: nid, filename: `cap-${t}.bin`, mime: 'application/octet-stream', content_base64: b64(bytes) });
		const rid = String(json(a).resource_id ?? '');
		const atCap = { isError: a.result?.isError === true, file: await fileSha(m, rid) };
		const mark = (await settledClipper(m.r)).length;
		const over = await tool(m, 'attach_file', { note_id: nid, filename: `over-${t}.bin`, mime: 'application/octet-stream', content_base64: b64(Buffer.concat([bytes, Buffer.from([1])])) });
		expect({ atCap, over: refused(over), writes: await cliWritesSince(m, mark) }).toEqual({
			atCap: { isError: false, file: { status: 200, sha: sha256(bytes), size: attachmentCap.maxBytes } },
			over: { status: 200, isError: true, text: attachTooLargeText(attachmentCap.maxBytes + 1, attachmentCap.maxBytes) },
			writes: [],
		});
	}, 30 * minute);

	test('ac12-path-P M4-AC12 NEG an argument named path (the CLI database) is refused; no write, no resource', async () => {
		const { m } = await live('P');
		const t = hex();
		const folder = await makeNotebook(m, `nst s5 path ${t}`);
		const nid = await note(m, folder, `nst s5 path note ${t}`, 'p');
		const before = await resourceCount(m);
		const mark = (await settledClipper(m.r)).length;
		const path = join(m.r.profileDir, 'database.sqlite');
		const alone = await tool(m, 'attach_file', { note_id: nid, filename: 'db.sqlite', mime: 'application/octet-stream', path });
		const both = await tool(m, 'attach_file', { note_id: nid, filename: 'db.sqlite', mime: 'application/octet-stream', path, content_base64: b64(Buffer.from('x')) });
		expect({ alone: refused(alone), both: refused(both), writes: await cliWritesSince(m, mark), resources: await resourceCount(m), body: (await record(m, `/notes/${nid}`, 'id,body')).body })
			.toEqual({ alone: { status: 200, isError: true, text: pathArgumentText }, both: { status: 200, isError: true, text: pathArgumentText }, writes: [], resources: before, body: 'p' });
	}, 30 * minute);

	test('ac12-sanitize-P R-S7 a body with a remote image keeps it as it was; exactly one resource is added; PUT, never POST /notes', async () => {
		const { m } = await live('P');
		const t = hex();
		const folder = await makeNotebook(m, `nst s5 sanitize ${t}`);
		const remote = `![r](http://127.0.0.1:9/nst-${t}.png)`;
		// D2: MCP refuses to write an http: image (R-S7), so the user's own remote image is put there through REST, as another writer would.
		const nid = await note(m, folder, `nst s5 sanitize note ${t}`, 'seed');
		const put = await restWrite(m.r, 'PUT', `/notes/${nid}`, { body: remote });
		if (put.status !== 200) throw new Error(`precondition: PUT /notes/${nid} answered ${put.status}`);
		const stored = String((await record(m, `/notes/${nid}`, 'id,body')).body);
		if (stored !== remote) throw new Error('precondition: the seeded body is not the remote image as written');
		const before = await resourceCount(m);
		const mark = (await settledClipper(m.r)).length;
		const a = await tool(m, 'attach_file', { note_id: nid, filename: `s-${t}.png`, mime: 'image/png', content_base64: b64(pngBytes(4, 4, 1)) });
		const rid = String(json(a).resource_id ?? '');
		expect({ isError: a.result?.isError === true, body: (await record(m, `/notes/${nid}`, 'id,body')).body, resources: await resourceCount(m), writes: await cliWritesSince(m, mark) })
			.toEqual({ isError: false, body: `${stored}\n\n![s-${t}.png](:/${rid})`, resources: before + 1, writes: ['POST /resources', 'PUT /notes/:id'] });
	}, 30 * minute);

	test('ac13-restore-neg-P NEG restore_from_trash on a live note: the "not in the trash" text; nothing written', async () => {
		const { m } = await live('P');
		const t = hex();
		const folder = await makeNotebook(m, `nst s5 live ${t}`);
		const nid = await note(m, folder, `nst s5 live note ${t}`, 'x');
		const mark = (await settledClipper(m.r)).length;
		const a = await tool(m, 'restore_from_trash', { id: nid });
		expect({ a: refused(a), writes: await cliWritesSince(m, mark) }).toEqual({ a: { status: 200, isError: true, text: notInTrashText('Note', nid) }, writes: [] });
	}, 30 * minute);

	test('ac13-norev-P M4-AC13 a note edited through MCP has no revision on the headless: list_note_revisions → items []', async () => {
		const { m } = await live('P');
		const t = hex();
		const folder = await makeNotebook(m, `nst s5 norev ${t}`);
		const nid = await note(m, folder, `nst s5 norev note ${t}`, 'one');
		succeeded(await tool(m, 'update_note', { id: nid, body: 'two' }), 'update_note');
		const a = await tool(m, 'list_note_revisions', { note_id: nid });
		expect({ isError: a.result?.isError === true, page: { items: json(a).items, next: json(a).next_cursor } }).toEqual({ isError: false, page: { items: [], next: null } });
	}, 30 * minute);
});
