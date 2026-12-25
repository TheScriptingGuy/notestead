// M4-S2 contract suite, tools (docs/test-plans/M4-S2.md; M4.md §M4-S2; ADR-0004 Decision 2, R-M4 §1, §2). The REAL pinned CLI under
// the REAL supervisor in this process (tests/contract/m3-s3/support.ts bootSupervisor + `mcp_token`), a throwaway joplin/server behind
// `web`; plain accounts (no E2EE), one fresh server user per supervisor. SYNC_INTERVAL and WRITE_DEBOUNCE 3600 s: cycles run only when
// a test asks. MCP over real HTTP on the health port. Supervisors:
//   P  passthrough, MCP_RATE_LIMIT_WRITES=1000  ac3-*, ac4-snap, func-pt, ac19-pt, rot-01, ac21-* (D4: P's rows share one sliding
//      writes minute, so the default 10 made ac21-01's setup depend on the rows before it; the limit itself is wl-01's, on W)
//   F  MCP_PASSTHROUGH=false (plan Q1)     ac4-off, func-fb, ac19-fb
//   RO MCP_READ_ONLY=true                  ro-01
//   E  CYCLE_QUEUE_TIMEOUT=1               rf-sync, rf-search
//   W  MCP_RATE_LIMIT_WRITES=2             wl-01 (its own supervisor: a sliding-minute count shared with other rows is not predictable)
// Rows:
//   ac3-settings upstream's own /mcp tools/list (direct, the Data API token): the ten allow-listed tools are enabled (their description is
//                not "(Disabled tool)…"), semantic_search_notes is listed disabled: the settings import enabled exactly the allow-list.
//   ac4-snap     those ten upstream entries equal the committed snapshot tests/contract/m4-s2/mcp-upstream/cli-<pin>.json exactly (name,
//                description, inputSchema). A pin bump that changes one fails here until the snapshot is reviewed (M4-AC4).
//   ac3-list     our tools/list: the ten names, each upstream's name, description and inputSchema plus the annotations of the
//                tool table (tests/support/m4s2Tools.ts); since M4-S6, besides them exactly sync_now and sync_status with their
//                annotations (tests/support/m4s6SyncTools.ts).
//   ac3-neg      NEG semantic_search_notes, editor_replaceSelection, editor_readNoteBody → "unknown tool"; the CLI logged no POST /mcp
//                for them (never forwarded).
//   func-pt      the functional scenario (support.ts functionalScenario: every tool once, each checked through REST); the CLI's request
//                log shows the writes as POST /mcp only: never POST /notes, PUT /notes/:id (CLAUDE.md: upstream's Note.save path).
//   ac19-pt      create_note with M2-AC21's 1 MiB multi-line non-ASCII body: the note read back through REST has the same sha256.
//   rot-01       the token-rotation check (S1a carry-forward): read_note works before and after a cycle; the Data API token changed
//                across the cycle (control); neither token nor the MCP token appears in any supervisor line or MCP answer.
//   ac21-01      M4-AC21: a note another device created before the cycle; search_notes sent during the cycle's outage and one sent the
//                moment the cycle ends both find it, with no retry; NEG read_note sent at that moment returns within 2 s of the end.
//   ac4-off      precondition of the fallback rows: with MCP_PASSTHROUGH=false upstream /mcp answers no tools/list (not 200 with
//                tools), yet our tools/list holds the ten names with the table's annotations (plus M4-S6's two sync tools).
//   func-fb      the same functional scenario through the REST fallback; the CLI's log shows create_note as POST /notes then
//                PUT /notes/:id, and no POST /mcp at all.
//   ac19-fb      the 1 MiB non-ASCII create_note through the fallback: sha256 equal.
//   ro-01        MCP_READ_ONLY (S1a rows moved here): tools/list holds the five read tools only (plus M4-S6's two sync tools, which are not
//                write tools, and M4-S4's list_all_tags, a read gap tool); create_note → isError with the
//                read-only text; no note created (REST) and no write in the CLI's log. Control: list_notebooks works.
//   wl-01        the writes limit (S1a row moved here): MCP_RATE_LIMIT_WRITES=2: three create_notebook → 200, 200, 429 with a whole-second
//                Retry-After; a read right after → 200; exactly two notebooks exist (REST).
//   rf-sync      R-M4 §2 with the real gate: CYCLE_QUEUE_TIMEOUT=1, read_note and create_note sent during the cycle's outage → HTTP 200,
//                isError, `Notestead is syncing with the Joplin Server; retry in N s. Nothing was changed.`; the note was not created.
//   rf-search    M4-AC21's refusal text: a note written through REST, then a cycle; right after it (precondition: /status.searchReady
//                false: the index is catching up with that note), search_notes → HTTP 200, isError,
//                exactly `The search index is still catching up after the sync; retry in N s. Nothing was changed.`
import { afterAll, beforeAll, describe, expect, test } from '@jest/globals';
import { createHash, randomBytes } from 'node:crypto';
import { join } from 'node:path';
import { createBack, createUser, removeBack, startStack } from '../support/headless.ts';
import type { Back, HeadlessStack, Secret, User } from '../support/headless.ts';
import { createStack, teardownStack, waitFor } from '../support/podman.ts';
import type { Stack } from '../support/podman.ts';
import { joinDevice, stopSupervisor } from '../m3-s3/support.ts';
import { largeBody } from '../../e2e/support/noteBodies.ts';
import type { Running } from '../m3-s3/support.ts';
import { allowList, expectedEntry, loadSnapshot, neverServed, readOnlyText, readTools, toolTable } from '../../support/m4s2Tools.ts';
import { gapReadNames, gapTools } from '../../support/m4s3TodoTools.ts';
import { bootMcp, settledClipper, mcpToken, restWrite, functionalScenario, json, leaks, listTools, noteTitlesIn, restGet, text, tool, unknownTool, upstreamMcp, writesIn } from './support.ts';
import type { Answer, Mcp } from './support.ts';
import { syncToolNames, syncTools } from '../../support/m4s6SyncTools.ts';

const minute = 60_000;
const hex = (): string => randomBytes(4).toString('hex');
const sha = (s: string): string => createHash('sha256').update(s, 'utf8').digest('hex');
const byName = (list: Record<string, unknown>[]): Record<string, unknown>[] => [...list].sort((a, b) => String(a.name).localeCompare(String(b.name)));
const syncingText = /^Notestead is syncing with the Joplin Server; retry in [1-9]\d* s\. Nothing was changed\.$/;
const searchHoldText = /^The search index is still catching up after the sync; retry in [1-9]\d* s\. Nothing was changed\.$/;
// M4-AC19: the 1 MiB multi-line non-ASCII body of M2-AC21 (tests/e2e/support/noteBodies.ts).
// D3: largeBody's run tag is 8 hex characters (tests/e2e/support/noteBodies.ts).
const big = (): string => largeBody(hex()).body;

describe('M4-S2 upstream /mcp passthrough and REST fallback, tools (contract, real CLI, in-process supervisor)', () => {
	let stack: Stack | undefined;
	let back: Back | undefined;
	let hs: HeadlessStack;
	const running: { r: Running; secrets: Secret[] }[] = [];
	const logsDir = (): string => join(stack?.logsDir ?? '/tmp', 'm4-s2');
	const servers: Record<string, { m: Mcp; user: User } | undefined> = {};

	const boot = async (label: string, env: Record<string, string>): Promise<{ m: Mcp; user: User }> => {
		const user = await createUser(hs.server);
		const list: Running[] = [];
		const token = mcpToken();
		const secrets = [user.password, token];
		const m = await bootMcp(hs, { label, user, master: null, secrets, logsDir: logsDir(), env, token }, list).finally(() => {
			for (const x of list) running.push({ r: x, secrets });
		});
		return { m, user };
	};
	const live = async (key: 'P' | 'F' | 'RO' | 'E' | 'W'): Promise<{ m: Mcp; user: User }> => {
		const env: Record<string, Record<string, string>> = {
			P: { MCP_RATE_LIMIT_WRITES: '1000' }, F: { MCP_PASSTHROUGH: 'false' }, RO: { MCP_READ_ONLY: 'true' }, E: { CYCLE_QUEUE_TIMEOUT: '1' }, W: { MCP_RATE_LIMIT_WRITES: '2' },
		};
		servers[key] ??= await boot(`m4s2-${key.toLowerCase()}`, env[key]);
		return servers[key] as { m: Mcp; user: User };
	};
	const cycle = (m: Mcp) => async (): Promise<void> => {
		await m.r.sup.strategy.requestSync('manual');
	};
	const untilApiDown = (m: Mcp): Promise<true> => waitFor('the Data API down in the cycle', async () => (m.r.sup.strategy.status().apiUp === false ? true : undefined), { timeoutMs: 2 * minute, intervalMs: 25 });
	// A setup write must succeed before any criterion is read: a refused one (429, isError) fails here, naming the row's step (D4).
	const createdId = (a: Answer, what: string): string => {
		const id = String(json(a).id ?? '');
		if (a.status !== 200 || a.result?.isError === true || !/^[0-9a-f]{32}$/.test(id)) throw new Error(`precondition: ${what} gave no id: HTTP ${a.status} ${a.raw.slice(0, 300)}`);
		return id;
	};
	const folderOf = async (m: Mcp): Promise<string> => {
		const r = await tool(m, 'create_notebook', { title: `M4-S2 nb ${hex()}` });
		const id = String(json(r).id ?? '');
		if (!/^[0-9a-f]{32}$/.test(id)) throw new Error(`create_notebook gave no id: ${r.status} ${r.raw.slice(0, 300)}`);
		return id;
	};

	beforeAll(async () => {
		stack = createStack('m4s2tools', 'm4-s2');
		back = createBack(stack);
		hs = await startStack(stack, back);
	}, 30 * minute);

	afterAll(async () => {
		for (const { r, secrets } of running) await stopSupervisor(r, logsDir(), secrets);
		teardownStack(stack);
		removeBack(back);
	}, 5 * minute);

	test('ac3-settings upstream /mcp lists the ten allow-listed tools enabled and semantic_search_notes disabled', async () => {
		const { m } = await live('P');
		const up = await upstreamMcp(m.r, 'tools/list');
		const tools = ((up.body.result as { tools?: { name: string; description: string }[] } | undefined)?.tools ?? []);
		const disabled = (n: string): boolean | null => {
			const t = tools.find(x => x.name === n);
			return t ? t.description.startsWith('(Disabled tool)') : null;
		};
		expect({ status: up.status, allowList: allowList.map(n => ({ n, disabled: disabled(n) })), semantic: disabled('semantic_search_notes') })
			.toEqual({ status: 200, allowList: allowList.map(n => ({ n, disabled: false })), semantic: true });
	}, 30 * minute);

	test('ac4-snap upstream\'s ten entries equal the committed mcp-upstream snapshot for the pinned CLI', async () => {
		const { m } = await live('P');
		const up = await upstreamMcp(m.r, 'tools/list');
		const tools = ((up.body.result as { tools?: Record<string, unknown>[] } | undefined)?.tools ?? []);
		const live10 = allowList.map(n => tools.find(t => t.name === n)).map(t => (t ? { name: t.name, description: t.description, inputSchema: t.inputSchema } : null));
		expect(live10).toEqual(loadSnapshot().tools);
	}, 30 * minute);

	test('ac3-list our tools/list: the ten names with upstream\'s name, description and inputSchema plus the table\'s annotations', async () => {
		const { m } = await live('P');
		const list = await listTools(m);
		const s2 = list.filter(t => allowList.includes(String(t.name)));
		expect(byName(s2.map(t => ({ name: t.name, description: t.description, inputSchema: t.inputSchema, annotations: t.annotations }))))
			.toEqual(byName(loadSnapshot().tools.map(expectedEntry)));
		// M4-S6 (docs/test-plans/M4-S6.md): besides the ten, the supervisor lists exactly the two sync tools, with their annotations;
		// M4-S3, M4-S4: and the gap tools.
		expect(byName(list.filter(t => !allowList.includes(String(t.name))).map(t => ({ name: t.name, annotations: t.annotations }))))
			.toEqual(byName([...gapTools, ...syncTools].map(t => ({ name: t.name, annotations: t.annotations }))));
	}, 30 * minute);

	test('ac3-neg NEG semantic_search_notes and the editor tools are "unknown tool" and never reach upstream /mcp', async () => {
		const { m } = await live('P');
		const mark = (await settledClipper(m.r)).length;
		const out: Record<string, unknown>[] = [];
		for (const name of neverServed) out.push({ name, unknown: unknownTool(await tool(m, name, { query: 'x' })) });
		expect({ out, forwarded: (await settledClipper(m.r)).slice(mark).filter(l => l === 'POST /mcp').length })
			.toEqual({ out: neverServed.map(name => ({ name, unknown: true })), forwarded: 0 });
	}, 30 * minute);

	test('func-pt the functional scenario through the passthrough; the CLI saw the writes as POST /mcp only', async () => {
		const { m } = await live('P');
		const f = await functionalScenario(m, cycle(m));
		expect(f.observed).toEqual(f.expected);
		expect({ restNoteWrites: f.clipperWrites.filter(l => /^(POST|PUT) \/notes/.test(l)), allMcp: f.clipperWrites.every(l => l === 'POST /mcp'), some: f.clipperWrites.length > 0 })
			.toEqual({ restNoteWrites: [], allMcp: true, some: true });
	}, 30 * minute);

	test('ac19-pt a 1 MiB non-ASCII create_note through the passthrough: sha256 equal through REST', async () => {
		const { m } = await live('P');
		const folder = await folderOf(m);
		const body = big();
		const a = await tool(m, 'create_note', { title: `M4-S2 big ${hex()}`, body, notebook_id: folder });
		const note = (await restGet(m.r, `/notes/${String(json(a).id ?? 'none')}?fields=body`)).body;
		expect({ status: a.status, isError: a.result?.isError === true, sha: typeof note.body === 'string' ? sha(note.body) : null }).toEqual({ status: 200, isError: false, sha: sha(body) });
	}, 30 * minute);

	test('rot-01 the token rotates across a cycle and MCP keeps working; no token in any supervisor line or MCP answer', async () => {
		const { m } = await live('P');
		const folder = await folderOf(m);
		const created = await tool(m, 'create_note', { title: `M4-S2 rot ${hex()}`, body: 'rotation', notebook_id: folder });
		const noteId = createdId(created, 'rot-01 setup create_note');
		const before = await m.r.withApi(async api => api.token);
		const readBefore = await tool(m, 'read_note', { id: noteId });
		await m.r.sup.strategy.requestSync('manual');
		const after = await m.r.withApi(async api => api.token);
		const readAfter = await tool(m, 'read_note', { id: noteId });
		const answers = [created, readBefore, readAfter].map(a => a.raw);
		expect({
			rotated: before !== after,
			before: { isError: readBefore.result?.isError === true, body: json(readBefore).body },
			after: { isError: readAfter.result?.isError === true, body: json(readAfter).body },
			leaks: leaks([...m.r.lines, ...answers], [before, after, m.token.value]),
		}).toEqual({ rotated: true, before: { isError: false, body: 'rotation' }, after: { isError: false, body: 'rotation' }, leaks: 0 });
	}, 30 * minute);

	test('ac21-01 search_notes during the cycle and at its end both find the other device\'s note without a retry; NEG read_note at the end is not held', async () => {
		const { m, user } = await live('P');
		const folder = await folderOf(m);
		const created = await tool(m, 'create_note', { title: `M4-S2 ac21 local ${hex()}`, body: 'local', notebook_id: folder });
		const localId = createdId(created, 'ac21-01 setup create_note');
		const word = `nstac21${hex()}`;
		const t = hex();
		const title = `M4-S2 ac21 device ${t}`;
		const joined = joinDevice(hs, user, null, `ac21-${t}`, { add: {
			folder: `M4-S2 ac21 folder ${t}`, notes: [{ title, body: `From the other device ${word}` }],
			tag: { title: `m4s2ac21${t}`, note: title }, attachment: { note: `M4-S2 ac21 attachment ${t}`, fileName: `m4s2-${t}.bin`, bytes: randomBytes(64) },
		} }, logsDir());
		const deviceId = joined.added?.notes[0]?.id;
		if (!deviceId) throw new Error(`the joining device reported no note: ${JSON.stringify(joined)}`);

		const ids = (a: Answer): string[] => ((json(a).results ?? []) as { id: string }[]).map(x => x.id);
		const running = m.r.sup.strategy.requestSync('manual');
		await untilApiDown(m);
		const during = tool(m, 'search_notes', { query: word });
		await running;
		const endedAt = Date.now();
		const [atEnd, readAtEnd] = await Promise.all([tool(m, 'search_notes', { query: word }), tool(m, 'read_note', { id: localId })]);
		const duringAnswer = await during;
		expect({
			during: { status: duringAnswer.status, isError: duringAnswer.result?.isError === true, ids: ids(duringAnswer) },
			atEnd: { status: atEnd.status, isError: atEnd.result?.isError === true, ids: ids(atEnd) },
			read: { isError: readAtEnd.result?.isError === true, body: json(readAtEnd).body, withinMs: readAtEnd.at - endedAt <= 2_000 },
		}).toEqual({
			during: { status: 200, isError: false, ids: [deviceId] },
			atEnd: { status: 200, isError: false, ids: [deviceId] },
			read: { isError: false, body: 'local', withinMs: true },
		});
	}, 30 * minute);

	test('ac4-off with MCP_PASSTHROUGH=false upstream /mcp lists no tools, and our tools/list still holds the ten names with the annotations', async () => {
		const { m } = await live('F');
		const up = await upstreamMcp(m.r, 'tools/list');
		const upTools = ((up.body.result as { tools?: unknown[] } | undefined)?.tools ?? []).length;
		const list = await listTools(m);
		expect({ upstreamServes: up.status === 200 && upTools > 0, ours: byName(list.map(t => ({ name: t.name, annotations: t.annotations }))) })
			.toEqual({ upstreamServes: false, ours: byName([...toolTable, ...gapTools, ...syncTools].map(t => ({ name: t.name, annotations: t.annotations }))) });
	}, 30 * minute);

	test('func-fb the functional scenario through the REST fallback; create_note is POST /notes then PUT /notes/:id; no POST /mcp', async () => {
		const { m } = await live('F');
		const f = await functionalScenario(m, cycle(m));
		expect(f.observed).toEqual(f.expected);
		const i = f.clipperWrites.indexOf('POST /notes');
		expect({ mcp: f.clipperWrites.filter(l => l === 'POST /mcp').length, postThenPut: i >= 0 && f.clipperWrites[i + 1] === 'PUT /notes/:id' })
			.toEqual({ mcp: 0, postThenPut: true });
	}, 30 * minute);

	test('ac19-fb a 1 MiB non-ASCII create_note through the fallback: sha256 equal through REST', async () => {
		const { m } = await live('F');
		const folder = await folderOf(m);
		const body = big();
		const a = await tool(m, 'create_note', { title: `M4-S2 big fb ${hex()}`, body, notebook_id: folder });
		const note = (await restGet(m.r, `/notes/${String(json(a).id ?? 'none')}?fields=body`)).body;
		expect({ status: a.status, isError: a.result?.isError === true, sha: typeof note.body === 'string' ? sha(note.body) : null }).toEqual({ status: 200, isError: false, sha: sha(body) });
	}, 30 * minute);

	test('ro-01 MCP_READ_ONLY: the read tools only; create_note → the read-only isError; nothing written; control: list_notebooks works', async () => {
		const { m } = await live('RO');
		const folder = String(((await restGet(m.r, '/folders?fields=id&limit=1')).body.items as { id: string }[] | undefined)?.[0]?.id ?? '');
		const names = (await listTools(m)).map(t => String(t.name)).sort();
		const mark = (await settledClipper(m.r)).length;
		const title = `M4-S2 ro ${hex()}`;
		const refused = await tool(m, 'create_note', { title, body: 'x', ...(folder ? { notebook_id: folder } : {}) });
		const writes = writesIn((await settledClipper(m.r)).slice(mark));
		const control = await tool(m, 'list_notebooks');
		const titles = folder ? await noteTitlesIn(m.r, folder) : [];
		expect({ names, refused: { status: refused.status, isError: refused.result?.isError, text: text(refused) }, writes, created: titles.includes(title), control: control.result?.isError === true })
			.toEqual({ names: [...readTools, ...gapReadNames, ...syncToolNames].sort(), refused: { status: 200, isError: true, text: readOnlyText }, writes: [], created: false, control: false });
	}, 30 * minute);

	test('wl-01 MCP_RATE_LIMIT_WRITES=2: create_notebook 200, 200, 429 (whole-second Retry-After); a read is 200; two notebooks exist', async () => {
		const { m } = await live('W');
		const t = hex();
		const answers: Answer[] = [];
		for (const n of [1, 2, 3]) answers.push(await tool(m, 'create_notebook', { title: `M4-S2 wl ${t} ${n}` }));
		const read = await tool(m, 'list_notebooks');
		const titles = ((await restGet(m.r, '/folders?fields=title&limit=100')).body.items as { title: string }[]).map(f => f.title).filter(x => x.startsWith(`M4-S2 wl ${t}`)).sort();
		expect({ statuses: answers.map(a => a.status), retryAfter: /^[1-9]\d*$/.test(answers[2].retryAfter ?? ''), read: read.status, titles })
			.toEqual({ statuses: [200, 200, 429], retryAfter: true, read: 200, titles: [`M4-S2 wl ${t} 1`, `M4-S2 wl ${t} 2`] });
	}, 30 * minute);

	test('rf-sync CYCLE_QUEUE_TIMEOUT=1: read_note and create_note during the outage → 200, isError, the syncing text plus "Nothing was changed."; nothing created', async () => {
		const { m } = await live('E');
		const folder = await folderOf(m);
		const existing = createdId(await tool(m, 'create_note', { title: `M4-S2 rf existing ${hex()}`, body: 'x', notebook_id: folder }), 'rf-sync setup create_note');
		const title = `M4-S2 rf ${hex()}`;
		const running = m.r.sup.strategy.requestSync('manual');
		await untilApiDown(m);
		const [read, create] = await Promise.all([tool(m, 'read_note', { id: existing }), tool(m, 'create_note', { title, body: 'x', notebook_id: folder })]);
		await running;
		const titles = await noteTitlesIn(m.r, folder);
		const shape = (a: Answer): Record<string, unknown> => ({ status: a.status, rpcError: a.error ?? null, isError: a.result?.isError, text: syncingText.test(text(a)) ? 'syncing text' : text(a) });
		expect({ read: shape(read), create: shape(create), created: titles.includes(title) }).toEqual({
			read: { status: 200, rpcError: null, isError: true, text: 'syncing text' },
			create: { status: 200, rpcError: null, isError: true, text: 'syncing text' },
			created: false,
		});
	}, 30 * minute);

	test('rf-search right after a cycle (searchReady false), CYCLE_QUEUE_TIMEOUT=1: search_notes → 200, isError, the exact search-hold text', async () => {
		const { m } = await live('E');
		// A change for the cycle to index (REST, as M3's ac6 rows): with nothing new, searchReady is true at once and there is no hold.
		const folder = String((await restWrite(m.r, 'POST', '/folders', { title: `M4-S2 rf-search nb ${hex()}` })).body.id);
		await restWrite(m.r, 'POST', '/notes', { title: `M4-S2 rf-search ${hex()}`, parent_id: folder });
		await m.r.sup.strategy.requestSync('manual');
		const ready = await m.r.searchReady();
		const a = await tool(m, 'search_notes', { query: 'anything' });
		const readyAfter = await m.r.searchReady();
		// Precondition (not the criterion): the index was still catching up when the call arrived.
		expect({ readyBefore: ready }).toEqual({ readyBefore: false });
		expect({ status: a.status, rpcError: a.error ?? null, isError: a.result?.isError, text: searchHoldText.test(text(a)) ? 'search-hold text' : text(a), readyAfterIsBoolean: typeof readyAfter })
			.toEqual({ status: 200, rpcError: null, isError: true, text: 'search-hold text', readyAfterIsBoolean: 'boolean' });
	}, 30 * minute);
});
