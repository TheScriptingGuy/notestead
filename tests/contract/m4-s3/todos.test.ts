// M4-S3 contract suite (docs/test-plans/M4-S3.md; M4.md §M4-S3: M4-AC5, M4-AC6; the S7 carry-forward of M4-AC7 to create_todo; ADR-0004
// Decision 3; ADR-0008). The REAL pinned CLI under the REAL supervisor in this process (tests/contract/m4-s2/support.ts bootMcp), a throwaway
// joplin/server behind `web`; plain accounts, one fresh server user per supervisor. SYNC_INTERVAL and WRITE_DEBOUNCE 3600 s (bootSupervisor's
// defaults): no cycle runs in this file, so no row counts cycles or awaits a sync. MCP over real HTTP on the health port. Two supervisors:
//   P  passthrough (upstream's tools/list captured: precondition), MCP_TIMEZONE=Europe/Amsterdam, MCP_RATE_LIMIT_WRITES=1000
//   F  MCP_PASSTHROUGH=false (the REST fallback), MCP_TIMEZONE=Europe/Amsterdam, MCP_RATE_LIMIT_WRITES=1000
// Upstream's /mcp has no to-do tool at cli-v3.7.1, so both serve our REST implementation; P proves the passthrough doesn't forward them.
// Rows:
//   ac5-<P|F>     M4-AC5: create_todo {title, notebook_id X, due "<tomorrow in Amsterdam>T09:00", tags [Y]} → REST reads is_todo 1, todo_due
//                 the epoch ms of 09:00 Amsterdam (computed by the harness, tests/support/m4s3TodoTools.ts zonedEpoch), parent_id X,
//                 todo_completed 0, tag Y attached and created once; a second create_todo with Y in another case reuses it (one tag of
//                 that title). The CLI's request log shows POST /notes (metadata, M4-AC8) and no POST /mcp for these calls. No warning item.
//   ac5-offset    M4-AC5: "…T09:00+02:00" is honoured as given (07:00 UTC that day), on P.
//   ac5-past      M4-AC5 NEG: "<yesterday>T09:00" is accepted (REST reads that epoch) and the result carries `warning: due date is in the
//                 past; no alarm will fire`, on P. Control: ac5-* (tomorrow) carry none.
//   ac6-<P|F>     M4-AC6: set_todo_due sets (REST todo_due, is_todo 1) and clears (null → 0); set_todo_completed true → todo_completed > 0
//                 and not after the call returned, false → 0; each read through REST.
//   ac7-todo-<P|F> M4-AC7 for create_todo (the S7 carry-forward): a body with `![](file:///data/profile/database.sqlite)` → HTTP 200, isError
//                 naming the target; nothing reached the CLI (no write in its request log after the mark); `GET /resources` count and the
//                 notebook's notes unchanged. NEG: a safe body (an https link, an anchor) succeeds and REST reads it back exactly.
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
import { dateIn, pastDueWarning, zonedEpoch } from '../../support/m4s3TodoTools.ts';
import { bootMcp, settledClipper, json, listTools, mcpToken, noteTitlesIn, restGet, text, tool, writesIn } from '../m4-s2/support.ts';
import type { Answer, Mcp } from '../m4-s2/support.ts';

const minute = 60_000;
const ams = 'Europe/Amsterdam';
const hex = (): string => randomBytes(4).toString('hex');
const exfil = '![](file:///data/profile/database.sqlite)';

describe('M4-S3 to-dos and alarms (contract, real CLI, in-process supervisor)', () => {
	let stack: Stack | undefined;
	let back: Back | undefined;
	let hs: HeadlessStack;
	const running: { r: Running; secrets: Secret[] }[] = [];
	const logsDir = (): string => join(stack?.logsDir ?? '/tmp', 'm4-s3');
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
			P: { MCP_TIMEZONE: ams, MCP_RATE_LIMIT_WRITES: '1000' }, F: { MCP_PASSTHROUGH: 'false', MCP_TIMEZONE: ams, MCP_RATE_LIMIT_WRITES: '1000' },
		};
		servers[key] ??= await boot(`m4s3-${key.toLowerCase()}`, env[key], key === 'P');
		return servers[key] as { m: Mcp; user: User };
	};
	// A setup write must succeed before any criterion is read.
	const createdId = (a: Answer, what: string): string => {
		const id = String(json(a).id ?? '');
		if (a.status !== 200 || a.result?.isError === true || !/^[0-9a-f]{32}$/.test(id)) throw new Error(`precondition: ${what} gave no id: HTTP ${a.status} ${a.raw.slice(0, 300)}`);
		return id;
	};
	const todoFields = async (m: Mcp, id: string): Promise<Record<string, number | string>> => {
		const b = (await restGet(m.r, `/notes/${id}?fields=id,is_todo,todo_due,todo_completed,parent_id`)).body;
		return { is_todo: Number(b.is_todo), todo_due: Number(b.todo_due), todo_completed: Number(b.todo_completed), parent_id: String(b.parent_id) };
	};
	const tagTitlesOf = async (m: Mcp, id: string): Promise<string[]> => items((await restGet(m.r, `/notes/${id}/tags?fields=id,title`)).body).map(t => String(t.title).toLowerCase());
	const tagsTitled = async (m: Mcp, title: string): Promise<number> => items((await restGet(m.r, '/tags?fields=id,title&limit=100')).body).filter(t => String(t.title).toLowerCase() === title.toLowerCase()).length;
	const resourceCount = async (m: Mcp): Promise<number> => items((await restGet(m.r, '/resources?fields=id&limit=100')).body).length;
	const warned = (a: Answer): boolean => (a.result?.content ?? []).some(c => c.text === pastDueWarning);
	const ok = (a: Answer): { status: number; isError: boolean } => ({ status: a.status, isError: a.result?.isError === true });

	beforeAll(async () => {
		stack = createStack('m4s3todos', 'm4-s3');
		back = createBack(stack);
		hs = await startStack(stack, back);
	}, 30 * minute);

	afterAll(async () => {
		for (const { r, secrets } of running) await stopSupervisor(r, logsDir(), secrets);
		teardownStack(stack);
		removeBack(back);
	}, 5 * minute);

	for (const key of ['P', 'F'] as const) {
		test(`ac5-${key} create_todo: is_todo 1, todo_due = 09:00 Amsterdam tomorrow, parent_id, tag attached and created once; no /mcp`, async () => {
			const { m } = await live(key);
			const t = hex();
			const folder = createdId(await tool(m, 'create_notebook', { title: `M4-S3 ac5 ${t}` }), 'create_notebook');
			const tomorrow = dateIn(ams, 1);
			const tag = `m4s3 y ${t}`;
			const mark = (await settledClipper(m.r)).length;
			const first = await tool(m, 'create_todo', { title: `M4-S3 todo ${t}`, notebook_id: folder, due: `${tomorrow.iso}T09:00`, tags: [tag] });
			const id = createdId(first, 'create_todo');
			const second = await tool(m, 'create_todo', { title: `M4-S3 todo again ${t}`, notebook_id: folder, due: `${tomorrow.iso}T09:00`, tags: [tag.toUpperCase()] });
			const id2 = createdId(second, 'create_todo (second)');
			const cli = writesIn((await settledClipper(m.r)).slice(mark));
			expect({
				answers: [first, second].map(a => ({ ...ok(a), warned: warned(a) })),
				fields: await todoFields(m, id),
				tags: { first: await tagTitlesOf(m, id), second: await tagTitlesOf(m, id2), copies: await tagsTitled(m, tag) },
				cli: { notePosts: cli.filter(l => l === 'POST /notes').length, mcp: cli.filter(l => l === 'POST /mcp').length },
			}).toEqual({
				answers: [0, 1].map(() => ({ status: 200, isError: false, warned: false })),
				fields: { is_todo: 1, todo_due: zonedEpoch(tomorrow.y, tomorrow.mo, tomorrow.d, 9, 0, ams), todo_completed: 0, parent_id: folder },
				tags: { first: [tag], second: [tag], copies: 1 },
				cli: { notePosts: 2, mcp: 0 },
			});
		}, 30 * minute);

		test(`ac6-${key} set_todo_due sets and clears; set_todo_completed completes and reopens; each read through REST`, async () => {
			const { m } = await live(key);
			const t = hex();
			const folder = createdId(await tool(m, 'create_notebook', { title: `M4-S3 ac6 ${t}` }), 'create_notebook');
			const id = createdId(await tool(m, 'create_todo', { title: `M4-S3 ac6 ${t}`, notebook_id: folder }), 'create_todo');
			const due = Date.UTC(2099, 0, 15, 8, 0);
			const set = await tool(m, 'set_todo_due', { note_id: id, due: '2099-01-15T09:00' });
			const afterSet = await todoFields(m, id);
			const cleared = await tool(m, 'set_todo_due', { note_id: id, due: null });
			const afterClear = await todoFields(m, id);
			const done = await tool(m, 'set_todo_completed', { note_id: id, completed: true });
			const doneAt = Date.now();
			const afterDone = await todoFields(m, id);
			const reopened = await tool(m, 'set_todo_completed', { note_id: id, completed: false });
			const afterReopen = await todoFields(m, id);
			expect({
				answers: [set, cleared, done, reopened].map(ok),
				set: { is_todo: afterSet.is_todo, todo_due: afterSet.todo_due },
				cleared: { is_todo: afterClear.is_todo, todo_due: afterClear.todo_due },
				done: { completed: Number(afterDone.todo_completed) > 0 && Number(afterDone.todo_completed) <= doneAt },
				reopened: afterReopen.todo_completed,
			}).toEqual({
				answers: [0, 1, 2, 3].map(() => ({ status: 200, isError: false })),
				set: { is_todo: 1, todo_due: due },
				cleared: { is_todo: 1, todo_due: 0 },
				done: { completed: true },
				reopened: 0,
			});
		}, 30 * minute);

		test(`ac7-todo-${key} a file: image body in create_todo is refused naming the target; nothing reaches the CLI; NEG a safe body is stored`, async () => {
			const { m } = await live(key);
			const t = hex();
			const folder = createdId(await tool(m, 'create_notebook', { title: `M4-S3 ac7 ${t}` }), 'create_notebook');
			const resources = await resourceCount(m);
			const mark = (await settledClipper(m.r)).length;
			const refused = await tool(m, 'create_todo', { title: `M4-S3 exfil ${t}`, body: `Look: ${exfil}`, notebook_id: folder, due: '2099-01-15T09:00' });
			const cliWrites = writesIn((await settledClipper(m.r)).slice(mark));
			const titles = await noteTitlesIn(m.r, folder);
			const body = `From [the source](https://example.com/m4s3/${t}); see [below](#notes).`;
			const safe = await tool(m, 'create_todo', { title: `M4-S3 safe ${t}`, body, notebook_id: folder, due: '2099-01-15T09:00' });
			const safeId = createdId(safe, 'create_todo (safe)');
			expect({
				refused: { ...ok(refused), names: text(refused).includes('database.sqlite') }, cliWrites, titles, resources: await resourceCount(m),
				safe: (await restGet(m.r, `/notes/${safeId}?fields=body`)).body.body,
			}).toEqual({ refused: { status: 200, isError: true, names: true }, cliWrites: [], titles: [], resources, safe: body });
		}, 30 * minute);
	}

	test('ac5-offset an explicit offset is honoured as given: "…T09:00+02:00" is 07:00 UTC that day', async () => {
		const { m } = await live('P');
		const t = hex();
		const folder = createdId(await tool(m, 'create_notebook', { title: `M4-S3 offset ${t}` }), 'create_notebook');
		const day = dateIn(ams, 1);
		const id = createdId(await tool(m, 'create_todo', { title: `M4-S3 offset ${t}`, notebook_id: folder, due: `${day.iso}T09:00+02:00` }), 'create_todo');
		expect((await todoFields(m, id)).todo_due).toBe(Date.UTC(day.y, day.mo - 1, day.d, 7, 0));
	}, 30 * minute);

	test('ac5-past NEG a due date in the past is accepted and flagged: REST reads it, the result carries the warning item', async () => {
		const { m } = await live('P');
		const t = hex();
		const folder = createdId(await tool(m, 'create_notebook', { title: `M4-S3 past ${t}` }), 'create_notebook');
		const yesterday = dateIn(ams, -1);
		const a = await tool(m, 'create_todo', { title: `M4-S3 past ${t}`, notebook_id: folder, due: `${yesterday.iso}T09:00` });
		const id = createdId(a, 'create_todo');
		expect({ ...ok(a), warned: warned(a), todo_due: (await todoFields(m, id)).todo_due })
			.toEqual({ status: 200, isError: false, warned: true, todo_due: zonedEpoch(yesterday.y, yesterday.mo, yesterday.d, 9, 0, ams) });
	}, 30 * minute);
});
