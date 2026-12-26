// M4-AC5, M4-AC6 in packages/mcp (docs/test-plans/M4-S3.md; ADR-0004 Decision 3 rows create_todo, set_todo_due, set_todo_completed;
// R-M4 §1, §4; ADR-0008; ADR-0003 A10 §3 / M4-AC22). The S2 registry under a real node:http server against the stub Data API
// (tests/unit/m4-s2/support.ts), in both modes: the passthrough (upstream's tools/list captured) and the REST fallback. Upstream's /mcp has
// no to-do tool at cli-v3.7.1, so both modes serve the same REST implementation and never forward these names to /mcp.
//   td01 tools/list holds the three with the tool table's annotations and an object inputSchema, in both modes and after the capture;
//        create_todo's description names the configured zone (QA's I2: the LLM must know what a time without an offset means);
//        MCP_READ_ONLY lists none of them, and calling one is refused with no Data API request.
//   td02 create_todo {title, notebook_id, due (no offset), tags} with timezone Europe/Amsterdam: one withApi { write: true }; the note is a
//        POST /notes whose JSON is metadata only (title, parent_id, is_todo, todo_due; no body: M4-AC8) with is_todo 1 and todo_due the
//        epoch ms of that wall-clock time in Amsterdam; an existing tag (other case) is attached, not duplicated; a missing one is created
//        once and attached; no request to /mcp; the result's first content item is JSON naming the new id; no warning item.
//   td03 a body is written with PUT /notes/:id after the POST, exactly as given.
//   td04 NEG (M4-AC5) a due date in the past is accepted (todo_due as given) and the result carries the item `warning: due date is in the
//        past; no alarm will fire` (Note.needAlarm). Control: a future due date carries no warning item.
//   td05 no due: a to-do without a due date (todo_due absent or 0), no warning.
//   td06 a due date parseDue refuses → isError naming the value; no withApi call, no Data API request (refused before withApi, R-M4 §4).
//        A wrong JSON type (`true`) is refused by R-S9 §5 first, naming the property, never the value (M4-S9 D1).
//   td07 an unknown notebook_id → isError `Notebook not found: <id>`; no POST /notes (REST would make a note in a notebook that doesn't exist).
//   td08 M4-AC22: create_todo into a still-encrypted notebook → A10 §3's Notebook text; set_todo_due and set_todo_completed on a
//        still-encrypted note → its Note text; no write request. NEG: a decrypted note with an empty title and body is changed.
//   td09 M4-AC6 set_todo_due sets todo_due (PUT /notes/:id with is_todo 1 and todo_due, ADR-0004's row) and clears it (null → todo_due 0,
//        the note stays a to-do); each one withApi { write: true }, nothing to /mcp.
//   td10 set_todo_due on a plain note makes it a to-do (is_todo 1), as ADR-0004's row sends.
//   td11 set_todo_due in the past carries the warning item; a future one and a clear (null) carry none.
//   td12 M4-AC6 set_todo_completed true → todo_completed within the call's window; false → 0 (reopened); true twice keeps the first
//        completion time (QA's I6, the table's idempotentHint).
//   td13 set_todo_due and set_todo_completed on a note that doesn't exist → `Note not found: <id>`; no PUT.
//   td14 set_todo_due with a refused due → isError naming it; no withApi call, no PUT.
//   td15 a configured zone is used: timezone Asia/Kolkata resolves 09:00 to 03:30 UTC (create_todo and set_todo_due).
//   td18 (R-S3 §4) create_todo and set_todo_due with a date without a time → isError with the hint text; no withApi call, no request.
//   td19 (R-S3 §5) set_todo_completed on a plain note → `Note <id> is not a to-do. Use set_todo_due to make it one. Nothing was changed.`
//        and no write request. Control: the same call on a to-do succeeds.
//   td20 (R-S3 §6) set_todo_due with a future date on a completed to-do → exactly one warning item, `warning: the to-do is completed; no
//        alarm will fire unless it is reopened`. Controls: an open to-do with a future date has no warning item; a completed one with a
//        past date has the past-date text only. Reopening (completed:false) never warns.
//   td16 M4-AC14's write-result item (R-S6 §5) on every to-do tool's successful result: exactly one, last, after the warning item.
//   td21 GUARD (lead M4-S3-r1 m1) a later upstream listing a tool named create_todo is not captured: our description and REST path stay;
//        no tools/call reaches /mcp.
//   td17 GUARD (R-S2 bump gates): no to-do tool name is one upstream serves or we never serve (the snapshot and neverServed lists).
import { afterEach, describe, expect, test } from '@jest/globals';
import { encryptedText } from '../../support/m4s2Tools.ts';
import { completedWarning, gapNameCollisions, notATodoText, noTimeHint, pastDueWarning, todoTools, todoToolNames } from '../../support/m4s3TodoTools.ts';
import { syncItems, syncItemShape } from '../../support/m4s6SyncTools.ts';
import type { ContentItem } from '../../support/m4s6SyncTools.ts';
import { call, defaultUpstreamTools, listNames, mcpRequests, startS2, texts, tool } from '../m4-s2/support.ts';
import type { RpcAnswer, S2Options, S2UnderTest, StubRequest } from '../m4-s2/support.ts';

const folder = 'f3000000000000000000000000000001';
const encFolder = 'f3000000000000000000000000000002';
const todo = 'a3000000000000000000000000000001';
const plain = 'a3000000000000000000000000000002';
const encNote = 'a3000000000000000000000000000003';
const emptyNote = 'a3000000000000000000000000000004';
const doneTodo = 'a3000000000000000000000000000005';
const doneAt = Date.UTC(2026, 11, 1, 12, 0);
const oldTag = 'b3000000000000000000000000000001';
const missing = 'ffffffffffffffffffffffffffff3333';
const ams = 'Europe/Amsterdam';
// Future and past times far from now, so no row depends on the clock.
const future = '2099-01-15T09:00';
const futureAms = Date.UTC(2099, 0, 15, 8, 0);
const past = '2020-01-15T09:00';
const pastAms = Date.UTC(2020, 0, 15, 8, 0);

type Mode = 'passthrough' | 'fallback';
const modes: Mode[] = ['passthrough', 'fallback'];

const start = async (mode: Mode, extra: S2Options = {}): Promise<S2UnderTest> => {
	const s = await startS2({ timezone: ams, ...extra, passthrough: mode === 'passthrough' });
	s.stub.folders.set(folder, { id: folder, title: 'td notebook', parent_id: '', encryption_applied: 0 });
	s.stub.folders.set(encFolder, { id: encFolder, title: '', parent_id: '', encryption_applied: 1 });
	s.stub.notes.set(todo, { id: todo, title: 'td todo', body: 'b', parent_id: folder, is_todo: 1, encryption_applied: 0 });
	s.stub.notes.set(plain, { id: plain, title: 'td plain', body: 'b', parent_id: folder, is_todo: 0, encryption_applied: 0 });
	s.stub.notes.set(encNote, { id: encNote, title: '', body: '', parent_id: folder, is_todo: 1, encryption_applied: 1 });
	s.stub.notes.set(emptyNote, { id: emptyNote, title: '', body: '', parent_id: folder, is_todo: 1, encryption_applied: 0 });
	s.stub.notes.set(doneTodo, { id: doneTodo, title: 'td done', body: 'b', parent_id: folder, is_todo: 1, todo_completed: doneAt, encryption_applied: 0 });
	s.stub.tags.set(oldTag, { id: oldTag, title: 'td02old' });
	if (mode === 'passthrough' && !await s.capture()) throw new Error('precondition: the passthrough did not capture upstream\'s tools/list');
	return s;
};

const writes = (s: S2UnderTest, mark = 0): StubRequest[] => s.stub.requests.slice(mark).filter(r => r.method !== 'GET' && r.path !== '/mcp');
const sent = (s: S2UnderTest, mark = 0): string[] => s.stub.requests.slice(mark).map(r => `${r.method} ${r.path.replace(/[0-9a-f]{32}/g, ':id')}`);
const firstJson = (a: RpcAnswer): Record<string, unknown> => {
	try {
		const v = JSON.parse(texts(a)[0] ?? '') as unknown;
		return typeof v === 'object' && v !== null ? v as Record<string, unknown> : {};
	} catch {
		return { notJson: (texts(a)[0] ?? a.raw).slice(0, 200) };
	}
};
const asNumber = (v: unknown): number => Number(v ?? 0);
const field = (s: S2UnderTest, id: string, key: 'is_todo' | 'todo_due' | 'todo_completed'): number => asNumber((s.stub.notes.get(id) as unknown as Record<string, unknown> | undefined)?.[key]);
const warned = (a: RpcAnswer): boolean => texts(a).includes(pastDueWarning);
const writeCalls = (s: S2UnderTest, mark: number): boolean[] => s.calls.slice(mark).map(c => c.options?.write === true);

describe('M4-AC5, M4-AC6 the to-do tools in packages/mcp (unit, stub Data API, both modes)', () => {
	let s: S2UnderTest | undefined;
	afterEach(async () => {
		await s?.close();
		s = undefined;
	});

	for (const mode of modes) {
		test(`td01 (${mode}) tools/list holds the three with the table's annotations; create_todo names the zone; MCP_READ_ONLY hides and refuses them`, async () => {
			s = await start(mode, { timezone: 'America/New_York' });
			const list = (await call(s, 'tools/list')).result?.tools ?? [];
			const listed = todoTools.map(row => {
				const t = list.find(x => x.name === row.name);
				return { name: row.name, annotations: t?.annotations ?? null, schemaType: (t?.inputSchema as { type?: unknown } | undefined)?.type ?? null };
			});
			const describesZone = JSON.stringify(list.find(x => x.name === 'create_todo') ?? {}).includes('America/New_York');
			await s.close();
			s = await start(mode, { readOnly: true });
			const roNames = await listNames(s);
			const mark = s.stub.requests.length;
			const refused = await tool(s, 'create_todo', { title: 'td01 ro', notebook_id: folder });
			expect({
				listed, describesZone,
				readOnly: { listed: roNames.filter(n => todoToolNames.includes(n as typeof todoToolNames[number])), refused: refused.result?.isError === true || refused.error !== undefined, sent: sent(s, mark) },
			}).toEqual({
				listed: todoTools.map(row => ({ name: row.name, annotations: row.annotations, schemaType: 'object' })), describesZone: true,
				readOnly: { listed: [], refused: true, sent: [] },
			});
		});

		test(`td02 (${mode}) create_todo: metadata-only POST with is_todo 1 and todo_due in Amsterdam; tags attached (existing reused, missing created once); no /mcp`, async () => {
			s = await start(mode);
			const calls = s.calls.length;
			const a = await tool(s, 'create_todo', { title: 'td02 todo', notebook_id: folder, due: future, tags: ['Td02Old', 'td02new'] });
			const id = String(firstJson(a).id ?? '');
			const posts = s.stub.requests.filter(r => r.method === 'POST' && r.path === '/notes');
			const post = (posts[0]?.json ?? {}) as Record<string, unknown>;
			const newTags = [...s.stub.tags.values()].filter(t => t.title.toLowerCase() === 'td02new');
			const oldTags = [...s.stub.tags.values()].filter(t => t.title.toLowerCase() === 'td02old');
			expect({
				isError: a.result?.isError === true, created: s.stub.notes.has(id), posts: posts.length,
				postKeys: Object.keys(post).filter(k => !['title', 'parent_id', 'is_todo', 'todo_due'].includes(k)),
				post: { title: post.title, parent_id: post.parent_id, is_todo: asNumber(post.is_todo), todo_due: asNumber(post.todo_due) },
				stored: { is_todo: field(s, id, 'is_todo'), todo_due: field(s, id, 'todo_due') },
				tags: { oldCopies: oldTags.length, oldAttached: s.stub.tagNotes.get(oldTag)?.has(id) === true, newCopies: newTags.length, newAttached: newTags.length === 1 && s.stub.tagNotes.get(newTags[0].id)?.has(id) === true },
				withApi: writeCalls(s, calls), mcp: mcpRequests(s.stub).filter(r => (r.json as { method?: string } | undefined)?.method === 'tools/call').length, warned: warned(a),
			}).toEqual({
				isError: false, created: true, posts: 1,
				postKeys: [],
				post: { title: 'td02 todo', parent_id: folder, is_todo: 1, todo_due: futureAms },
				stored: { is_todo: 1, todo_due: futureAms },
				tags: { oldCopies: 1, oldAttached: true, newCopies: 1, newAttached: true },
				withApi: [true], mcp: 0, warned: false,
			});
		});

		test(`td03 (${mode}) a body is written with PUT /notes/:id after the POST, exactly as given`, async () => {
			s = await start(mode);
			const body = 'td03 Grüße ![x](:/0123456789abcdef0123456789abcdef) [src](https://example.com/td03)';
			const a = await tool(s, 'create_todo', { title: 'td03', body, notebook_id: folder, due: future });
			const id = String(firstJson(a).id ?? '');
			const order = sent(s).filter(l => l === 'POST /notes' || l === 'PUT /notes/:id');
			expect({ isError: a.result?.isError === true, order, body: s.stub.notes.get(id)?.body }).toEqual({ isError: false, order: ['POST /notes', 'PUT /notes/:id'], body });
		});

		test(`td04 (${mode}) NEG a due date in the past is accepted and carries the warning item; a future one carries none`, async () => {
			s = await start(mode);
			const late = await tool(s, 'create_todo', { title: 'td04 past', notebook_id: folder, due: past });
			const soon = await tool(s, 'create_todo', { title: 'td04 future', notebook_id: folder, due: future });
			expect({
				late: { isError: late.result?.isError === true, todo_due: field(s, String(firstJson(late).id ?? ''), 'todo_due'), warned: warned(late) },
				soon: { isError: soon.result?.isError === true, warned: warned(soon), anyWarning: texts(soon).some(t => /^warning:/i.test(t)) },
			}).toEqual({ late: { isError: false, todo_due: pastAms, warned: true }, soon: { isError: false, warned: false, anyWarning: false } });
		});

		test(`td05 (${mode}) no due: a to-do without a due date, no warning`, async () => {
			s = await start(mode);
			const a = await tool(s, 'create_todo', { title: 'td05', notebook_id: folder });
			const id = String(firstJson(a).id ?? '');
			expect({ isError: a.result?.isError === true, is_todo: field(s, id, 'is_todo'), todo_due: field(s, id, 'todo_due'), warned: warned(a) })
				.toEqual({ isError: false, is_todo: 1, todo_due: 0, warned: false });
		});

		test(`td06 (${mode}) a refused due → isError naming it; no withApi call, no Data API request`, async () => {
			s = await start(mode);
			const out: Record<string, unknown>[] = [];
			for (const due of ['tomorrow at nine', '2027-02-30T09:00', -1, true]) {
				const calls = s.calls.length;
				const mark = s.stub.requests.length;
				const a = await tool(s, 'create_todo', { title: 'td06', notebook_id: folder, due });
				out.push({ due, isError: a.result?.isError === true, names: texts(a).join('\n').includes(String(due)), withApi: s.calls.length - calls, sent: sent(s, mark) });
			}
			// QA's ruling on M4-S9 D1 (ADR-0004 R-S9 §5): a wrong JSON type is refused first, naming the property, never the value.
			expect(out).toEqual(['tomorrow at nine', '2027-02-30T09:00', -1, true].map(due => ({ due, isError: true, names: due !== true, withApi: 0, sent: [] })));
		});

		test(`td07 (${mode}) an unknown notebook_id → "Notebook not found: <id>"; no POST /notes`, async () => {
			s = await start(mode);
			const a = await tool(s, 'create_todo', { title: 'td07', notebook_id: missing, due: future });
			expect({ isError: a.result?.isError === true, text: texts(a), writes: writes(s).length }).toEqual({ isError: true, text: [`Notebook not found: ${missing}`], writes: 0 });
		});

		test(`td08 (${mode}) M4-AC22: an encrypted notebook or note is refused with A10 §3's text and no write; NEG a decrypted empty note is changed`, async () => {
			s = await start(mode);
			const intoEnc = await tool(s, 'create_todo', { title: 'td08', notebook_id: encFolder, due: future });
			const dueEnc = await tool(s, 'set_todo_due', { note_id: encNote, due: future });
			const doneEnc = await tool(s, 'set_todo_completed', { note_id: encNote, completed: true });
			const refusedWrites = writes(s).length;
			const empty = await tool(s, 'set_todo_due', { note_id: emptyNote, due: future });
			expect({
				refused: [intoEnc, dueEnc, doneEnc].map(a => ({ isError: a.result?.isError === true, text: texts(a) })), refusedWrites,
				empty: { isError: empty.result?.isError === true, todo_due: field(s, emptyNote, 'todo_due') },
			}).toEqual({
				refused: [{ isError: true, text: [encryptedText('Notebook', encFolder)] }, { isError: true, text: [encryptedText('Note', encNote)] }, { isError: true, text: [encryptedText('Note', encNote)] }], refusedWrites: 0,
				empty: { isError: false, todo_due: futureAms },
			});
		});

		test(`td09 (${mode}) M4-AC6 set_todo_due sets (PUT is_todo 1 + todo_due) and clears (null → 0, still a to-do); one withApi write each; no /mcp`, async () => {
			s = await start(mode);
			const calls = s.calls.length;
			const set = await tool(s, 'set_todo_due', { note_id: todo, due: future });
			const afterSet = field(s, todo, 'todo_due');
			const put = (writes(s).find(r => r.method === 'PUT')?.json ?? {}) as Record<string, unknown>;
			const cleared = await tool(s, 'set_todo_due', { note_id: todo, due: null });
			expect({
				set: { isError: set.result?.isError === true, todo_due: afterSet, put: { is_todo: asNumber(put.is_todo), todo_due: asNumber(put.todo_due) } },
				cleared: { isError: cleared.result?.isError === true, todo_due: field(s, todo, 'todo_due'), is_todo: field(s, todo, 'is_todo') },
				withApi: writeCalls(s, calls), mcp: mcpRequests(s.stub).filter(r => (r.json as { method?: string } | undefined)?.method === 'tools/call').length,
			}).toEqual({
				set: { isError: false, todo_due: futureAms, put: { is_todo: 1, todo_due: futureAms } },
				cleared: { isError: false, todo_due: 0, is_todo: 1 },
				withApi: [true, true], mcp: 0,
			});
		});

		test(`td10 (${mode}) set_todo_due on a plain note makes it a to-do`, async () => {
			s = await start(mode);
			const a = await tool(s, 'set_todo_due', { note_id: plain, due: future });
			expect({ isError: a.result?.isError === true, is_todo: field(s, plain, 'is_todo'), todo_due: field(s, plain, 'todo_due') }).toEqual({ isError: false, is_todo: 1, todo_due: futureAms });
		});

		test(`td11 (${mode}) set_todo_due: past → the warning item; future and null → none`, async () => {
			s = await start(mode);
			const late = await tool(s, 'set_todo_due', { note_id: todo, due: past });
			const soon = await tool(s, 'set_todo_due', { note_id: todo, due: future });
			const none = await tool(s, 'set_todo_due', { note_id: todo, due: null });
			expect([late, soon, none].map(a => ({ isError: a.result?.isError === true, warned: warned(a) })))
				.toEqual([{ isError: false, warned: true }, { isError: false, warned: false }, { isError: false, warned: false }]);
		});

		test(`td12 (${mode}) M4-AC6 set_todo_completed: true → todo_completed in the call's window; false → 0; true twice keeps the first time`, async () => {
			s = await start(mode);
			const before = Date.now();
			const done = await tool(s, 'set_todo_completed', { note_id: todo, completed: true });
			const after = Date.now();
			const first = field(s, todo, 'todo_completed');
			const again = await tool(s, 'set_todo_completed', { note_id: todo, completed: true });
			const second = field(s, todo, 'todo_completed');
			const reopened = await tool(s, 'set_todo_completed', { note_id: todo, completed: false });
			expect({
				done: { isError: done.result?.isError === true, inWindow: first >= before && first <= after },
				again: { isError: again.result?.isError === true, kept: second === first },
				reopened: { isError: reopened.result?.isError === true, todo_completed: field(s, todo, 'todo_completed') },
			}).toEqual({ done: { isError: false, inWindow: true }, again: { isError: false, kept: true }, reopened: { isError: false, todo_completed: 0 } });
		});

		test(`td13 (${mode}) set_todo_due and set_todo_completed on a missing note → "Note not found: <id>"; no PUT`, async () => {
			s = await start(mode);
			const a = await tool(s, 'set_todo_due', { note_id: missing, due: future });
			const b = await tool(s, 'set_todo_completed', { note_id: missing, completed: true });
			expect({ out: [a, b].map(x => ({ isError: x.result?.isError === true, text: texts(x) })), writes: writes(s).length })
				.toEqual({ out: [0, 1].map(() => ({ isError: true, text: [`Note not found: ${missing}`] })), writes: 0 });
		});

		test(`td14 (${mode}) set_todo_due with a refused due → isError naming it; no withApi call, no PUT`, async () => {
			s = await start(mode);
			const calls = s.calls.length;
			const a = await tool(s, 'set_todo_due', { note_id: todo, due: '2027-13-01T09:00' });
			expect({ isError: a.result?.isError === true, names: texts(a).join('\n').includes('2027-13-01T09:00'), withApi: s.calls.length - calls, writes: writes(s).length, due: field(s, todo, 'todo_due') })
				.toEqual({ isError: true, names: true, withApi: 0, writes: 0, due: 0 });
		});

		test(`td18 (${mode}) R-S3 §4: a date without a time → the hint text; nothing sent`, async () => {
			s = await start(mode);
			const calls = s.calls.length;
			const mark = s.stub.requests.length;
			const a = await tool(s, 'create_todo', { title: 'td18', notebook_id: folder, due: '2027-01-15' });
			const b = await tool(s, 'set_todo_due', { note_id: todo, due: '2027-01-15' });
			expect({ out: [a, b].map(x => ({ isError: x.result?.isError === true, hint: texts(x).join('\n').includes(noTimeHint('2027-01-15')) })), withApi: s.calls.length - calls, sent: sent(s, mark) })
				.toEqual({ out: [0, 1].map(() => ({ isError: true, hint: true })), withApi: 0, sent: [] });
		});

		test(`td19 (${mode}) R-S3 §5: set_todo_completed on a plain note is refused with its text and no write; control: a to-do is completed`, async () => {
			s = await start(mode);
			const plainAnswer = await tool(s, 'set_todo_completed', { note_id: plain, completed: true });
			const plainWrites = writes(s).length;
			const todoAnswer = await tool(s, 'set_todo_completed', { note_id: todo, completed: true });
			expect({
				plain: { isError: plainAnswer.result?.isError === true, text: texts(plainAnswer), writes: plainWrites, todo_completed: field(s, plain, 'todo_completed') },
				todo: { isError: todoAnswer.result?.isError === true, completed: field(s, todo, 'todo_completed') > 0 },
			}).toEqual({ plain: { isError: true, text: [notATodoText(plain)], writes: 0, todo_completed: 0 }, todo: { isError: false, completed: true } });
		});

		test(`td20 (${mode}) R-S3 §6: a future due date on a completed to-do warns once; controls: an open to-do, and a past date on a completed one`, async () => {
			s = await start(mode);
			const warnings = (a: RpcAnswer): string[] => texts(a).filter(t => /^warning:/.test(t));
			const completedFuture = await tool(s, 'set_todo_due', { note_id: doneTodo, due: future });
			const storedDue = field(s, doneTodo, 'todo_due');
			const completedPast = await tool(s, 'set_todo_due', { note_id: doneTodo, due: past });
			const openFuture = await tool(s, 'set_todo_due', { note_id: todo, due: future });
			const reopen = await tool(s, 'set_todo_completed', { note_id: doneTodo, completed: false });
			expect({
				completedFuture: { isError: completedFuture.result?.isError === true, warnings: warnings(completedFuture), todo_due: storedDue },
				completedPast: { isError: completedPast.result?.isError === true, warnings: warnings(completedPast) },
				openFuture: { isError: openFuture.result?.isError === true, warnings: warnings(openFuture) },
				reopen: { isError: reopen.result?.isError === true, warnings: warnings(reopen) },
			}).toEqual({
				completedFuture: { isError: false, warnings: [completedWarning], todo_due: futureAms },
				completedPast: { isError: false, warnings: [pastDueWarning] },
				openFuture: { isError: false, warnings: [] },
				reopen: { isError: false, warnings: [] },
			});
		});

		test(`td15 (${mode}) the configured zone is used: Asia/Kolkata resolves 09:00 to 03:30 UTC`, async () => {
			s = await start(mode, { timezone: 'Asia/Kolkata' });
			const a = await tool(s, 'create_todo', { title: 'td15', notebook_id: folder, due: '2099-01-15T09:00' });
			const b = await tool(s, 'set_todo_due', { note_id: todo, due: '2099-01-15T09:00' });
			expect({ create: field(s, String(firstJson(a).id ?? ''), 'todo_due'), set: field(s, todo, 'todo_due'), errors: [a, b].filter(x => x.result?.isError === true).length })
				.toEqual({ create: Date.UTC(2099, 0, 15, 3, 30), set: Date.UTC(2099, 0, 15, 3, 30), errors: 0 });
		});
	}

	test('td16 the write-result item ends every to-do tool\'s successful result, once, after the warning item', async () => {
		const events: string[] = [];
		const eta = '2026-12-25T10:00:30.000Z';
		const sync = { status: () => ({}), syncNow: async () => ({ state: 'running', cycle: 1 }), nextSyncEta: () => eta, waits: [], statusReads: 0, events };
		s = await startS2({ timezone: ams, passthrough: false, sync, events });
		s.stub.folders.set(folder, { id: folder, title: 'td notebook', parent_id: '', encryption_applied: 0 });
		s.stub.notes.set(todo, { id: todo, title: 'td todo', body: 'b', parent_id: folder, is_todo: 1, encryption_applied: 0 });
		const answers = {
			create_todo: await tool(s, 'create_todo', { title: 'td16', notebook_id: folder, due: past }),
			set_todo_due: await tool(s, 'set_todo_due', { note_id: todo, due: past }),
			set_todo_completed: await tool(s, 'set_todo_completed', { note_id: todo, completed: true }),
		};
		const shape = (a: RpcAnswer): Record<string, unknown> => {
			const content = (a.result?.content ?? []) as ContentItem[];
			const w = content.findIndex(c => c.text === pastDueWarning);
			return { isError: a.result?.isError === true, item: syncItemShape(content), eta: syncItems(content)[0]?.next_sync_eta ?? null, warningBeforeItem: w < 0 ? 'none' : w < content.length - 1 };
		};
		expect(Object.fromEntries(Object.entries(answers).map(([k, a]) => [k, shape(a)]))).toEqual({
			create_todo: { isError: false, item: { count: 1, last: true, synced: false, etaIso: true }, eta, warningBeforeItem: true },
			set_todo_due: { isError: false, item: { count: 1, last: true, synced: false, etaIso: true }, eta, warningBeforeItem: true },
			set_todo_completed: { isError: false, item: { count: 1, last: true, synced: false, etaIso: true }, eta, warningBeforeItem: 'none' },
		});
	});

	test('td21 GUARD an upstream tool named create_todo is never captured or forwarded: ours stays', async () => {
		const upstreamTodo = { name: 'create_todo', description: 'UPSTREAM create_todo (nst marker)', inputSchema: { type: 'object', properties: {} } };
		s = await startS2({ timezone: ams, passthrough: true, stub: { upstreamTools: [...defaultUpstreamTools(), upstreamTodo] } });
		s.stub.folders.set(folder, { id: folder, title: 'td notebook', parent_id: '', encryption_applied: 0 });
		expect(await s.capture()).toBe(true);
		const listed = ((await call(s, 'tools/list')).result?.tools ?? []).find(t => t.name === 'create_todo');
		const a = await tool(s, 'create_todo', { title: 'td21', notebook_id: folder, due: future });
		expect({
			description: String(listed?.description ?? '').includes('nst marker'), isError: a.result?.isError === true,
			forwarded: mcpRequests(s.stub).filter(r => (r.json as { method?: string } | undefined)?.method === 'tools/call').length,
			posted: s.stub.requests.filter(r => r.method === 'POST' && r.path === '/notes').length,
		}).toEqual({ description: false, isError: false, forwarded: 0, posted: 1 });
	});

	test('td17 GUARD no to-do tool name collides with a name upstream serves or we never serve (the R-S2 bump gates\' lists)', () => {
		expect(gapNameCollisions()).toEqual([]);
	});
});
