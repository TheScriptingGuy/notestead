// M4-AC9, M4-AC10, M4-AC11 in packages/mcp (docs/test-plans/M4-S4.md; ADR-0004 Decision 3 rows rename_notebook, move_notebook, delete_notebook,
// list_all_tags, rename_tag, delete_tag, reorder_note; R-M4 §1, §4; R-S2 §2, §9; ADR-0008 "Destructive tools"; ADR-0003 A10 §3 / M4-AC22). The S2
// registry under a real node:http server against the stub Data API (tests/unit/m4-s2/support.ts), in both modes: the passthrough (upstream's
// tools/list captured) and the REST fallback. Upstream's /mcp has none of these tools at cli-v3.7.1, so both modes serve the same REST
// implementation and never forward them (QA's I1).
//   ft01 tools/list holds the seven with the table's annotations, an object inputSchema and the argument names of ADR-0004's rows; the same with
//        MCP_ALLOW_PERMANENT_DELETE on (I3: the descriptors don't depend on the flag); list_all_tags' description says it lists tags without
//        notes (ADR-0004 Consequences). MCP_READ_ONLY lists only list_all_tags of them, and a write one is refused with no Data API request.
//   ft02 no S4 tool is ever forwarded to /mcp, and each runs in exactly one withApi call (write: true for the six writes, not for list_all_tags).
//   nb01 rename_notebook: PUT /folders/:id with exactly {title}; REST's stored title.
//   nb02 rename_notebook with a blank title → isError; no write.
//   nb03 rename_notebook, move_notebook, delete_notebook on a missing or trashed notebook → `Notebook not found: <id>`; no write.
//   nb04 M4-AC9 move_notebook nests (PUT exactly {parent_id: B}) and un-nests (parent_id "" and null → {parent_id: ""}).
//   nb05 M4-AC9 NEG a move into a child or a grandchild → the cycle text (I5), no write, parent unchanged; a move into itself → the same text
//        before withApi. Controls: the grandchild moves to the top level, and the notebook moves into an unrelated one.
//   nb06 move_notebook into a missing or trashed parent → `Parent notebook not found: <id>`; no write.
//   nb07 M4-AC9 delete_notebook: DELETE /folders/:id with no `permanent` query (the trash), one withApi write; REST's deleted_time > 0.
//   nb08 M4-AC9 NEG {permanent: true} without the flag → the flag text (I4), before withApi, nothing sent, the notebook kept. Control:
//        {permanent: false} trashes. A non-boolean permanent is refused, nothing sent.
//   nb09 with MCP_ALLOW_PERMANENT_DELETE: {permanent: true} → DELETE /folders/:id?permanent=1; without `permanent` it still trashes.
//   nb10 M4-AC22: an encrypted notebook (renamed, moved, deleted, or the target of a move) → A10 §3's Notebook text; no write. NEG: a decrypted
//        notebook with an empty title is renamed.
//   tg01 M4-AC10 list_all_tags lists every tag, the one with no note included; no /mcp. Control (fallback): list_tags omits the empty tag.
//   tg02 list_all_tags' extra item counts the encrypted tags, with or without notes (encryptedListText); none when none is.
//   tg03 M4-AC10 rename_tag: PUT /tags/:id with exactly {title}; REST's stored title.
//   tg04 rename_tag to a title another tag has (any case) → the taken text (I7), no write. Control: its own title in another case is renamed.
//   tg05 rename_tag on a missing tag → `Tag not found: <id>`; a blank title → isError; no write.
//   tg06 M4-AC10 NEG delete_tag without the flag → the flag text (I4), before withApi, nothing sent, the tag and its note kept.
//   tg07 M4-AC10 delete_tag with the flag: the tag is gone (its last write is DELETE /tags/:id, Q3 decides whether the note links go first), no
//        write to any note, the note unchanged.
//   tg08 M4-AC22: rename_tag and delete_tag (flag on) on an encrypted tag → A10 §3's Tag text; no write.
//   ro01 M4-AC11 reorder_note {note_id, before_id}: in upstream's custom order (`order` DESC, then `user_created_time` DESC) the note sits directly
//        before before_id: to the top, upward, downward. One write: PUT /notes/:id with exactly {order, user_updated_time}, the stored
//        user_updated_time kept (I10, as upstream's updateNoteOrder_).
//   ro02 ties: neighbours with equal `order` still give the requested sequence; the others keep their relative order; every write is a PUT of
//        {order, user_updated_time} on a note of that notebook, user_updated_time kept (Q2 decides how many).
//   ro03 every note at order 0 (older clients): the same.
//   ro04 a note already directly before before_id is not written (idempotentHint, I9).
//   ro05 after_id: the note sits directly after it.
//   ro06 NEG neither or both of before_id and after_id, or the note itself → isError with I8's text; no withApi call.
//   ro07 NEG notes in different notebooks → I8's text; no write.
//   ro08 a missing, trashed or conflict note (as note_id or before_id) → `Note not found: <id>`; no write.
//   ro09 M4-AC22: an encrypted note as note_id or before_id → A10 §3's Note text; no write.
//   ro10 trashed notes and conflict copies in the notebook are not neighbours, and are never written.
// RED2 (ADR-0004 R-S4, fd48145):
//   nb11 (R-S4 §6) a root shared notebook (share_id set, parent_id "") can't be moved: rootShareText, no PUT. Control: a shared sub-notebook
//        (share_id set, parent_id set) moves.
//   nb12 (R-S4 §6, §7) upstream's conflicts folder is neither moved, renamed, deleted nor a move target: R-S4 §7's built-in text, before withApi
//        (tests/unit/m4-s4/builtin-folders.test.ts has the full matrix, both ids). The stub answers GET /folders/<conflicts id> with 200 and a built-in record, as upstream's Folder.load does (QA's
//        reading at cli-v3.7.1, which differs from R-S4 §6's "REST has no such folder"): the probe alone doesn't give the text.
//   ro11 (R-S4 §2) a tie is renumbered, then the final PUT of the moved note fails: isError with the partial text naming the renumbered notes;
//        the moved note keeps its order. Control: the same tie with no failure gives the requested sequence.
//   tg09 (R-S4 §3) delete_tag lists the tag's notes, unlinks each one (DELETE /tags/:id/notes/:note_id), then deletes the tag, in that order.
//   tg10 (R-S4 §3) the second unlink fails: the count text, the tag kept. Control: the first unlink fails: `<text>. Nothing was changed.`
//   wr01 M4-AC14's write-result item (R-S6 §5) ends every S4 write tool's successful result, once; none on list_all_tags, none on a refusal.
//   gd01 GUARD (R-S2 bump gates) no S4 tool name is one upstream serves or we never serve.
//   gd02 GUARD an upstream listing tools with the S4 names is not captured for them: our descriptors stay, and no tools/call reaches /mcp.
import { afterEach, describe, expect, test } from '@jest/globals';
import { encryptedListText, encryptedText } from '../../support/m4s2Tools.ts';
import {
	customSequence, cycleText, folderTagNameCollisions, folderTagToolNames, folderTagTools, folderTagWriteNames, noteNotFound, notebookNotFound,
	notebookPermanentOffText, parentNotFound, placed, reorderOneOfText, reorderOtherNotebookText, reorderSameNoteText, tagDeleteOffText, tagNotFound,
	tagTitleTakenText, builtinFolderText, conflictFolderId, reorderPartialText, rootShareText, tagPartialText,
} from '../../support/m4s4FolderTagTools.ts';
import { syncItemShape } from '../../support/m4s6SyncTools.ts';
import type { ContentItem } from '../../support/m4s6SyncTools.ts';
import { call, defaultUpstreamTools, listNames, mcpRequests, startS2, texts, tool } from '../m4-s2/support.ts';
import type { RpcAnswer, S2Options, S2UnderTest, StoreItem, StubRequest } from '../m4-s2/support.ts';

// Notebooks: F1 > F2 > F3 (a chain), F4 a root sibling; encrypted, trashed, and a decrypted one with an empty title.
const f1 = 'f4000000000000000000000000000001';
const f2 = 'f4000000000000000000000000000002';
const f3 = 'f4000000000000000000000000000003';
const f4 = 'f4000000000000000000000000000004';
const fEnc = 'f4000000000000000000000000000005';
const fTrash = 'f4000000000000000000000000000006';
const fEmpty = 'f4000000000000000000000000000007';
// Tags: one with a note, one with none, an encrypted one with none, an encrypted one with a note.
const t1 = 'b4000000000000000000000000000001';
const tEmpty = 'b4000000000000000000000000000002';
const tEnc = 'b4000000000000000000000000000003';
const tEnc2 = 'b4000000000000000000000000000004';
// Notes in F1 (A, B, C at orders 3000, 2000, 1000), D in F4, a trashed one, a conflict copy and an encrypted one in F1.
const nA = 'a4000000000000000000000000000001';
const nB = 'a4000000000000000000000000000002';
const nC = 'a4000000000000000000000000000003';
const nD = 'a4000000000000000000000000000004';
const nTrash = 'a4000000000000000000000000000005';
const nConf = 'a4000000000000000000000000000006';
const nEnc = 'a4000000000000000000000000000007';
const nE = 'a4000000000000000000000000000008';
const missing = 'ffffffffffffffffffffffffffff4444';
// A user_updated_time a reorder must keep, per note.
const uut = (id: string): number => 1_700_000_000_000 + Number.parseInt(id.slice(-2), 16);

type Mode = 'passthrough' | 'fallback';
const modes: Mode[] = ['passthrough', 'fallback'];

const note = (id: string, parent: string, order: number, created: number, extra: Partial<StoreItem> = {}): StoreItem =>
	({ id, title: `n ${id.slice(-2)}`, body: 'b', parent_id: parent, is_todo: 0, encryption_applied: 0, order, user_created_time: created, user_updated_time: uut(id), ...extra });

const seed = (s: S2UnderTest): void => {
	s.stub.folders.set(f1, { id: f1, title: 'nb one', parent_id: '', encryption_applied: 0 });
	s.stub.folders.set(f2, { id: f2, title: 'nb two', parent_id: f1, encryption_applied: 0 });
	s.stub.folders.set(f3, { id: f3, title: 'nb three', parent_id: f2, encryption_applied: 0 });
	s.stub.folders.set(f4, { id: f4, title: 'nb four', parent_id: '', encryption_applied: 0 });
	s.stub.folders.set(fEnc, { id: fEnc, title: '', parent_id: '', encryption_applied: 1 });
	s.stub.folders.set(fTrash, { id: fTrash, title: 'nb trashed', parent_id: '', encryption_applied: 0, deleted_time: 1_700_000_000_000 });
	s.stub.folders.set(fEmpty, { id: fEmpty, title: '', parent_id: '', encryption_applied: 0 });
	s.stub.notes.set(nA, note(nA, f1, 3000, 30));
	s.stub.notes.set(nB, note(nB, f1, 2000, 20));
	s.stub.notes.set(nC, note(nC, f1, 1000, 10));
	s.stub.notes.set(nD, note(nD, f4, 5000, 50));
	s.stub.tags.set(t1, { id: t1, title: 'Tag One', encryption_applied: 0 });
	s.stub.tags.set(tEmpty, { id: tEmpty, title: 'Empty Tag', encryption_applied: 0 });
	s.stub.tags.set(tEnc, { id: tEnc, title: '', encryption_applied: 1 });
	s.stub.tags.set(tEnc2, { id: tEnc2, title: '', encryption_applied: 1 });
	s.stub.tagNotes.set(t1, new Set([nA]));
	s.stub.tagNotes.set(tEnc2, new Set([nB]));
};

const start = async (mode: Mode, extra: S2Options = {}): Promise<S2UnderTest> => {
	const s = await startS2({ ...extra, passthrough: mode === 'passthrough' });
	seed(s);
	if (mode === 'passthrough' && !await s.capture()) throw new Error('precondition: the passthrough did not capture upstream\'s tools/list');
	return s;
};

const writes = (s: S2UnderTest, mark = 0): StubRequest[] => s.stub.requests.slice(mark).filter(r => r.method !== 'GET' && r.path !== '/mcp');
const sent = (s: S2UnderTest, mark = 0): string[] => s.stub.requests.slice(mark).map(r => `${r.method} ${r.path.replace(/[0-9a-f]{32}/g, ':id')}`);
const shape = (r: StubRequest): string => `${r.method} ${r.path.replace(/[0-9a-f]{32}/g, ':id')}`;
const forwarded = (s: S2UnderTest): number => mcpRequests(s.stub).filter(r => (r.json as { method?: string } | undefined)?.method === 'tools/call').length;
const isError = (a: RpcAnswer): boolean => a.result?.isError === true;
const refusedWith = (a: RpcAnswer): { isError: boolean; text: string[] } => ({ isError: isError(a), text: texts(a) });
const firstJson = (a: RpcAnswer): Record<string, unknown> => {
	try {
		const v = JSON.parse(texts(a)[0] ?? '') as unknown;
		return typeof v === 'object' && v !== null ? v as Record<string, unknown> : {};
	} catch {
		return { notJson: (texts(a)[0] ?? a.raw).slice(0, 200) };
	}
};
const keysOf = (r: StubRequest | undefined): string[] => Object.keys((r?.json ?? {}) as Record<string, unknown>).sort();
// The visible sequence of a notebook in upstream's custom order (no trashed notes, no conflict copies).
const sequence = (s: S2UnderTest, folder: string): string[] => customSequence([...s.stub.notes.values()]
	.filter(n => n.parent_id === folder && !(Number(n.deleted_time ?? 0) > 0) && n.is_conflict !== 1)
	.map(n => ({ id: n.id, order: Number(n.order ?? 0), user_created_time: Number(n.user_created_time ?? 0) })));

describe('M4-AC9, M4-AC10, M4-AC11 the notebook, tag and ordering tools in packages/mcp (unit, stub Data API, both modes)', () => {
	let s: S2UnderTest | undefined;
	afterEach(async () => {
		await s?.close();
		s = undefined;
	});

	for (const mode of modes) {
		test(`ft01 (${mode}) tools/list: the seven with the table's annotations and argument names, flag on or off; MCP_READ_ONLY keeps only list_all_tags`, async () => {
			const view = async (u: S2UnderTest): Promise<unknown[]> => {
				const list = (await call(u, 'tools/list')).result?.tools ?? [];
				return folderTagTools.map(row => {
					const t = list.find(x => x.name === row.name);
					const schema = (t?.inputSchema ?? {}) as { type?: unknown; properties?: Record<string, unknown>; required?: string[] };
					return { name: row.name, annotations: t?.annotations ?? null, type: schema.type ?? null, properties: Object.keys(schema.properties ?? {}).sort(), required: [...(schema.required ?? [])].sort() };
				});
			};
			s = await start(mode);
			const off = await view(s);
			const describesEmpty = /without (any )?notes|no notes/i.test(String(((await call(s, 'tools/list')).result?.tools ?? []).find(t => t.name === 'list_all_tags')?.description ?? ''));
			await s.close();
			s = await start(mode, { allowPermanentDelete: true });
			const on = await view(s);
			await s.close();
			s = await start(mode, { readOnly: true });
			const roNames = (await listNames(s)).filter(n => folderTagToolNames.includes(n as typeof folderTagToolNames[number]));
			const mark = s.stub.requests.length;
			const refused = await tool(s, 'rename_notebook', { notebook_id: f1, title: 'ft01 ro' });
			const want = [
				{ name: 'rename_notebook', properties: ['notebook_id', 'title'], required: ['notebook_id', 'title'] },
				{ name: 'move_notebook', properties: ['notebook_id', 'parent_id'], required: ['notebook_id', 'parent_id'] },
				{ name: 'delete_notebook', properties: ['notebook_id', 'permanent'], required: ['notebook_id'] },
				{ name: 'list_all_tags', properties: [], required: [] },
				{ name: 'rename_tag', properties: ['tag_id', 'title'], required: ['tag_id', 'title'] },
				{ name: 'delete_tag', properties: ['tag_id'], required: ['tag_id'] },
				{ name: 'reorder_note', properties: ['after_id', 'before_id', 'note_id'], required: ['note_id'] },
			].map(w => ({ ...w, annotations: folderTagTools.find(r => r.name === w.name)?.annotations, type: 'object' }))
				.map(w => ({ name: w.name, annotations: w.annotations, type: w.type, properties: w.properties, required: w.required }));
			expect({ off, on, describesEmpty, readOnly: { listed: roNames, refused: isError(refused) || refused.error !== undefined, sent: sent(s, mark) } })
				.toEqual({ off: want, on: want, describesEmpty: true, readOnly: { listed: ['list_all_tags'], refused: true, sent: [] } });
		});

		test(`ft02 (${mode}) no S4 tool is forwarded to /mcp; each is one withApi call, write: true for the six writes`, async () => {
			s = await start(mode, { allowPermanentDelete: true });
			const calls: Record<string, unknown>[] = [];
			const run = async (name: string, args: Record<string, unknown>): Promise<void> => {
				const mark = s!.calls.length;
				const a = await tool(s!, name, args);
				calls.push({ name, isError: isError(a), withApi: s!.calls.slice(mark).map(c => c.options?.write === true) });
			};
			await run('rename_notebook', { notebook_id: f4, title: 'ft02 renamed' });
			await run('move_notebook', { notebook_id: f4, parent_id: f1 });
			await run('list_all_tags', {});
			await run('rename_tag', { tag_id: t1, title: 'ft02 tag' });
			await run('reorder_note', { note_id: nC, before_id: nA });
			await run('delete_tag', { tag_id: tEmpty });
			await run('delete_notebook', { notebook_id: f4 });
			expect({ calls, forwarded: forwarded(s) }).toEqual({
				calls: ['rename_notebook', 'move_notebook', 'list_all_tags', 'rename_tag', 'reorder_note', 'delete_tag', 'delete_notebook']
					.map(name => ({ name, isError: false, withApi: [folderTagWriteNames.includes(name as typeof folderTagWriteNames[number])] })),
				forwarded: 0,
			});
		});

		// ---- notebooks (M4-AC9) ----

		test(`nb01 (${mode}) rename_notebook: PUT /folders/:id with exactly {title}; the stored title`, async () => {
			s = await start(mode);
			const title = 'nb01 Grüße 中文';
			const a = await tool(s, 'rename_notebook', { notebook_id: f1, title });
			const w = writes(s);
			expect({ isError: isError(a), writes: w.map(shape), keys: keysOf(w[0]), title: s.stub.folders.get(f1)?.title, parent: s.stub.folders.get(f1)?.parent_id })
				.toEqual({ isError: false, writes: ['PUT /folders/:id'], keys: ['title'], title, parent: '' });
		});

		test(`nb02 (${mode}) rename_notebook with a blank title is refused; no write`, async () => {
			s = await start(mode);
			const out = [];
			for (const title of ['', '   ']) out.push(isError(await tool(s, 'rename_notebook', { notebook_id: f1, title })));
			expect({ out, writes: writes(s).length, title: s.stub.folders.get(f1)?.title }).toEqual({ out: [true, true], writes: 0, title: 'nb one' });
		});

		test(`nb03 (${mode}) a missing or trashed notebook → "Notebook not found: <id>" for rename, move and delete; no write`, async () => {
			s = await start(mode, { allowPermanentDelete: true });
			const out: Record<string, unknown>[] = [];
			for (const id of [missing, fTrash]) {
				out.push(refusedWith(await tool(s, 'rename_notebook', { notebook_id: id, title: 'nb03' })));
				out.push(refusedWith(await tool(s, 'move_notebook', { notebook_id: id, parent_id: f4 })));
				out.push(refusedWith(await tool(s, 'delete_notebook', { notebook_id: id })));
			}
			expect({ out, writes: writes(s).length }).toEqual({
				out: [missing, fTrash].flatMap(id => [0, 1, 2].map(() => ({ isError: true, text: [notebookNotFound(id)] }))), writes: 0,
			});
		});

		test(`nb04 (${mode}) M4-AC9 move_notebook nests (exactly {parent_id}) and un-nests with "" and with null`, async () => {
			s = await start(mode);
			const nest = await tool(s, 'move_notebook', { notebook_id: f4, parent_id: f1 });
			const nested = s.stub.folders.get(f4)?.parent_id;
			const unEmpty = await tool(s, 'move_notebook', { notebook_id: f4, parent_id: '' });
			const afterEmpty = s.stub.folders.get(f4)?.parent_id;
			const unNull = await tool(s, 'move_notebook', { notebook_id: f3, parent_id: null });
			const w = writes(s);
			expect({
				answers: [nest, unEmpty, unNull].map(isError), nested, afterEmpty, afterNull: s.stub.folders.get(f3)?.parent_id,
				writes: w.map(r => ({ at: shape(r), json: r.json })),
			}).toEqual({
				answers: [false, false, false], nested: f1, afterEmpty: '', afterNull: '',
				writes: [{ at: 'PUT /folders/:id', json: { parent_id: f1 } }, { at: 'PUT /folders/:id', json: { parent_id: '' } }, { at: 'PUT /folders/:id', json: { parent_id: '' } }],
			});
		});

		test(`nb05 (${mode}) M4-AC9 NEG a move into its own child or grandchild, or itself, is refused; controls: other moves work`, async () => {
			s = await start(mode);
			const child = await tool(s, 'move_notebook', { notebook_id: f1, parent_id: f2 });
			const grandchild = await tool(s, 'move_notebook', { notebook_id: f1, parent_id: f3 });
			const middle = await tool(s, 'move_notebook', { notebook_id: f2, parent_id: f3 });
			const refusedWrites = writes(s).length;
			const calls = s.calls.length;
			const mark = s.stub.requests.length;
			const self = await tool(s, 'move_notebook', { notebook_id: f1, parent_id: f1 });
			const selfWithApi = s.calls.length - calls;
			const selfSent = sent(s, mark);
			const parents = { f1: s.stub.folders.get(f1)?.parent_id, f2: s.stub.folders.get(f2)?.parent_id };
			const up = await tool(s, 'move_notebook', { notebook_id: f3, parent_id: '' });
			const across = await tool(s, 'move_notebook', { notebook_id: f1, parent_id: f4 });
			expect({
				refused: [child, grandchild, middle].map(refusedWith), refusedWrites, self: { ...refusedWith(self), withApi: selfWithApi, sent: selfSent }, parents,
				controls: { up: isError(up), across: isError(across), f3: s.stub.folders.get(f3)?.parent_id, f1: s.stub.folders.get(f1)?.parent_id },
			}).toEqual({
				refused: [
					{ isError: true, text: [cycleText(f1, f2)] }, { isError: true, text: [cycleText(f1, f3)] }, { isError: true, text: [cycleText(f2, f3)] },
				],
				refusedWrites: 0, self: { isError: true, text: [cycleText(f1, f1)], withApi: 0, sent: [] }, parents: { f1: '', f2: f1 },
				controls: { up: false, across: false, f3: '', f1: f4 },
			});
		});

		test(`nb06 (${mode}) move_notebook into a missing or trashed parent → "Parent notebook not found: <id>"; no write`, async () => {
			s = await start(mode);
			const a = await tool(s, 'move_notebook', { notebook_id: f4, parent_id: missing });
			const b = await tool(s, 'move_notebook', { notebook_id: f4, parent_id: fTrash });
			expect({ out: [a, b].map(refusedWith), writes: writes(s).length, parent: s.stub.folders.get(f4)?.parent_id })
				.toEqual({ out: [{ isError: true, text: [parentNotFound(missing)] }, { isError: true, text: [parentNotFound(fTrash)] }], writes: 0, parent: '' });
		});

		test(`nb07 (${mode}) M4-AC9 delete_notebook sends the notebook to the trash: DELETE /folders/:id without permanent; one withApi write`, async () => {
			s = await start(mode);
			const calls = s.calls.length;
			const a = await tool(s, 'delete_notebook', { notebook_id: f4 });
			const w = writes(s);
			expect({ isError: isError(a), writes: w.map(shape), permanent: w[0]?.query.permanent ?? null, trashed: Number(s.stub.folders.get(f4)?.deleted_time ?? 0) > 0, withApi: s.calls.slice(calls).map(c => c.options?.write === true) })
				.toEqual({ isError: false, writes: ['DELETE /folders/:id'], permanent: null, trashed: true, withApi: [true] });
		});

		test(`nb08 (${mode}) M4-AC9 NEG permanent delete without MCP_ALLOW_PERMANENT_DELETE is refused before withApi; control: permanent:false trashes`, async () => {
			s = await start(mode);
			const calls = s.calls.length;
			const mark = s.stub.requests.length;
			const refused = await tool(s, 'delete_notebook', { notebook_id: f4, permanent: true });
			const bad = await tool(s, 'delete_notebook', { notebook_id: f4, permanent: 'yes' });
			const before = { withApi: s.calls.length - calls, sent: sent(s, mark), kept: s.stub.folders.get(f4)?.deleted_time ?? 0 };
			const control = await tool(s, 'delete_notebook', { notebook_id: f4, permanent: false });
			const w = writes(s);
			expect({ refused: refusedWith(refused), bad: isError(bad), before, control: { isError: isError(control), writes: w.map(shape), permanent: w[0]?.query.permanent ?? null, trashed: Number(s.stub.folders.get(f4)?.deleted_time ?? 0) > 0 } })
				.toEqual({ refused: { isError: true, text: [notebookPermanentOffText] }, bad: true, before: { withApi: 0, sent: [], kept: 0 }, control: { isError: false, writes: ['DELETE /folders/:id'], permanent: null, trashed: true } });
		});

		test(`nb09 (${mode}) with MCP_ALLOW_PERMANENT_DELETE: permanent:true → DELETE ?permanent=1 (gone); without permanent it still trashes`, async () => {
			s = await start(mode, { allowPermanentDelete: true });
			const gone = await tool(s, 'delete_notebook', { notebook_id: f4, permanent: true });
			const trash = await tool(s, 'delete_notebook', { notebook_id: f1 });
			const w = writes(s);
			expect({
				answers: [gone, trash].map(isError), writes: w.map(r => ({ at: shape(r), permanent: r.query.permanent ?? null })),
				f4: s.stub.folders.has(f4), f1Trashed: Number(s.stub.folders.get(f1)?.deleted_time ?? 0) > 0,
			}).toEqual({
				answers: [false, false], writes: [{ at: 'DELETE /folders/:id', permanent: '1' }, { at: 'DELETE /folders/:id', permanent: null }], f4: false, f1Trashed: true,
			});
		});

		test(`nb10 (${mode}) M4-AC22: an encrypted notebook is refused with A10 §3's text and no write; NEG a decrypted empty-titled one is renamed`, async () => {
			s = await start(mode, { allowPermanentDelete: true });
			const out = [
				await tool(s, 'rename_notebook', { notebook_id: fEnc, title: 'nb10' }),
				await tool(s, 'move_notebook', { notebook_id: fEnc, parent_id: f4 }),
				await tool(s, 'move_notebook', { notebook_id: f4, parent_id: fEnc }),
				await tool(s, 'delete_notebook', { notebook_id: fEnc }),
			].map(refusedWith);
			const refusedWrites = writes(s).length;
			const empty = await tool(s, 'rename_notebook', { notebook_id: fEmpty, title: 'nb10 named' });
			expect({ out, refusedWrites, empty: { isError: isError(empty), title: s.stub.folders.get(fEmpty)?.title } }).toEqual({
				out: [0, 1, 2, 3].map(() => ({ isError: true, text: [encryptedText('Notebook', fEnc)] })), refusedWrites: 0, empty: { isError: false, title: 'nb10 named' },
			});
		});

		// ---- tags (M4-AC10) ----

		test(`tg01 (${mode}) M4-AC10 list_all_tags lists every tag, the empty one included; no /mcp; control (fallback): list_tags omits it`, async () => {
			s = await start(mode);
			const all = await tool(s, 'list_all_tags');
			const listed = ((firstJson(all).tags ?? []) as { id?: unknown; title?: unknown }[]).map(t => ({ id: t.id, title: t.title })).sort((a, b) => String(a.id).localeCompare(String(b.id)));
			const control = mode === 'fallback' ? ((firstJson(await tool(s, 'list_tags')).tags ?? []) as { id?: unknown }[]).map(t => t.id).includes(tEmpty) : false;
			expect({ isError: isError(all), listed, forwarded: forwarded(s), controlListsEmpty: control }).toEqual({
				isError: false,
				listed: [{ id: t1, title: 'Tag One' }, { id: tEmpty, title: 'Empty Tag' }, { id: tEnc, title: '' }, { id: tEnc2, title: '' }],
				forwarded: 0, controlListsEmpty: false,
			});
		});

		test(`tg02 (${mode}) list_all_tags counts the encrypted tags, with or without notes; no item when none is`, async () => {
			s = await start(mode);
			const withEnc = texts(await tool(s, 'list_all_tags')).slice(1);
			s.stub.tags.delete(tEnc);
			s.stub.tags.delete(tEnc2);
			const without = texts(await tool(s, 'list_all_tags')).slice(1);
			expect({ withEnc, without }).toEqual({ withEnc: [encryptedListText(2, 'tags')], without: [] });
		});

		test(`tg03 (${mode}) M4-AC10 rename_tag: PUT /tags/:id with exactly {title}; the stored title`, async () => {
			s = await start(mode);
			const a = await tool(s, 'rename_tag', { tag_id: t1, title: 'tg03 Ünï' });
			const w = writes(s);
			expect({ isError: isError(a), writes: w.map(shape), keys: keysOf(w[0]), title: s.stub.tags.get(t1)?.title, stillTagged: s.stub.tagNotes.get(t1)?.has(nA) === true })
				.toEqual({ isError: false, writes: ['PUT /tags/:id'], keys: ['title'], title: 'tg03 Ünï', stillTagged: true });
		});

		test(`tg04 (${mode}) rename_tag to another tag's title (any case) is refused with no write; control: its own title in another case`, async () => {
			s = await start(mode);
			const taken = await tool(s, 'rename_tag', { tag_id: t1, title: 'EMPTY TAG' });
			const refusedWrites = writes(s).length;
			const own = await tool(s, 'rename_tag', { tag_id: t1, title: 'TAG ONE' });
			expect({ taken: refusedWith(taken), refusedWrites, own: { isError: isError(own), title: s.stub.tags.get(t1)?.title } })
				.toEqual({ taken: { isError: true, text: [tagTitleTakenText('EMPTY TAG', tEmpty)] }, refusedWrites: 0, own: { isError: false, title: 'TAG ONE' } });
		});

		test(`tg05 (${mode}) rename_tag on a missing tag → "Tag not found: <id>"; a blank title is refused; no write`, async () => {
			s = await start(mode);
			const gone = await tool(s, 'rename_tag', { tag_id: missing, title: 'tg05' });
			const blank = await tool(s, 'rename_tag', { tag_id: t1, title: '  ' });
			expect({ gone: refusedWith(gone), blank: isError(blank), writes: writes(s).length }).toEqual({ gone: { isError: true, text: [tagNotFound(missing)] }, blank: true, writes: 0 });
		});

		test(`tg06 (${mode}) M4-AC10 NEG delete_tag without MCP_ALLOW_PERMANENT_DELETE is refused before withApi; the tag and its note stay`, async () => {
			s = await start(mode);
			const calls = s.calls.length;
			const mark = s.stub.requests.length;
			const a = await tool(s, 'delete_tag', { tag_id: t1 });
			expect({ ...refusedWith(a), withApi: s.calls.length - calls, sent: sent(s, mark), tag: s.stub.tags.has(t1), tagged: s.stub.tagNotes.get(t1)?.has(nA) === true })
				.toEqual({ isError: true, text: [tagDeleteOffText], withApi: 0, sent: [], tag: true, tagged: true });
		});

		test(`tg07 (${mode}) M4-AC10 delete_tag with the flag deletes the tag; no note is written, and the note stays`, async () => {
			s = await start(mode, { allowPermanentDelete: true });
			const before = JSON.stringify(s.stub.notes.get(nA));
			const a = await tool(s, 'delete_tag', { tag_id: t1 });
			const w = writes(s).map(shape);
			expect({
				isError: isError(a), last: w[w.length - 1], others: w.slice(0, -1).filter(x => x !== 'DELETE /tags/:id/notes/:id'),
				noteWrites: w.filter(x => x.includes('/notes') && !x.startsWith('DELETE /tags/')), tag: s.stub.tags.has(t1), note: JSON.stringify(s.stub.notes.get(nA)) === before,
			}).toEqual({ isError: false, last: 'DELETE /tags/:id', others: [], noteWrites: [], tag: false, note: true });
		});

		test(`tg08 (${mode}) M4-AC22: rename_tag and delete_tag on an encrypted tag → A10 §3's Tag text; no write`, async () => {
			s = await start(mode, { allowPermanentDelete: true });
			const out = [await tool(s, 'rename_tag', { tag_id: tEnc, title: 'tg08' }), await tool(s, 'delete_tag', { tag_id: tEnc })].map(refusedWith);
			expect({ out, writes: writes(s).length, tag: s.stub.tags.has(tEnc) }).toEqual({ out: [0, 1].map(() => ({ isError: true, text: [encryptedText('Tag', tEnc)] })), writes: 0, tag: true });
		});

		// ---- ordering (M4-AC11) ----

		test(`ro01 (${mode}) M4-AC11 reorder_note puts the note directly before before_id in custom order; one PUT of {order, user_updated_time}`, async () => {
			const cases: [string, string][] = [[nC, nA], [nA, nC], [nB, nA]];
			const out: Record<string, unknown>[] = [];
			for (const [moved, anchor] of cases) {
				s = await start(mode);
				const start0 = sequence(s, f1);
				const a = await tool(s, 'reorder_note', { note_id: moved, before_id: anchor });
				const w = writes(s);
				out.push({ isError: isError(a), sequence: sequence(s, f1), writes: w.map(r => ({ at: r.path, keys: keysOf(r) })), kept: s.stub.notes.get(moved)?.user_updated_time, parent: s.stub.notes.get(moved)?.parent_id, start0 });
				await s.close();
				s = undefined;
			}
			expect(out).toEqual(cases.map(([moved, anchor]) => ({
				isError: false, sequence: placed([nA, nB, nC], moved, anchor, 'before'), writes: [{ at: `/notes/${moved}`, keys: ['order', 'user_updated_time'] }], kept: uut(moved), parent: f1, start0: [nA, nB, nC],
			})));
		});

		test(`ro02 (${mode}) ties: equal orders still give the requested sequence; others keep their order; writes are {order, user_updated_time} only`, async () => {
			const out: Record<string, unknown>[] = [];
			const cases: [string, string][] = [[nE, nC], [nA, nC]];
			for (const [moved, anchor] of cases) {
				s = await start(mode);
				// A 3000, B 2000 (created 20), C 2000 (created 10), E 1000: the sequence is A, B, C, E.
				s.stub.notes.set(nC, note(nC, f1, 2000, 10));
				s.stub.notes.set(nE, note(nE, f1, 1000, 5));
				const start0 = sequence(s, f1);
				const a = await tool(s, 'reorder_note', { note_id: moved, before_id: anchor });
				const w = writes(s);
				out.push({
					isError: isError(a), start0, sequence: sequence(s, f1),
					badWrites: w.filter(r => r.method !== 'PUT' || !/^\/notes\/[0-9a-f]{32}$/.test(r.path) || keysOf(r).some(k => !['order', 'user_updated_time'].includes(k))).map(shape),
					keptTimes: w.every(r => s!.stub.notes.get(r.path.slice(7))?.user_updated_time === uut(r.path.slice(7))),
					parents: [...s.stub.notes.values()].filter(n => n.parent_id === f1).length,
				});
				await s.close();
				s = undefined;
			}
			expect(out).toEqual(cases.map(([moved, anchor]) => ({
				isError: false, start0: [nA, nB, nC, nE], sequence: placed([nA, nB, nC, nE], moved, anchor, 'before'), badWrites: [], keptTimes: true, parents: 4,
			})));
		});

		test(`ro03 (${mode}) every note at order 0 (older clients): reorder_note still gives the requested sequence`, async () => {
			s = await start(mode);
			for (const [id, created] of [[nA, 30], [nB, 20], [nC, 10]] as [string, number][]) s.stub.notes.set(id, note(id, f1, 0, created));
			const start0 = sequence(s, f1);
			const a = await tool(s, 'reorder_note', { note_id: nC, before_id: nA });
			expect({ isError: isError(a), start0, sequence: sequence(s, f1) }).toEqual({ isError: false, start0: [nA, nB, nC], sequence: [nC, nA, nB] });
		});

		test(`ro04 (${mode}) a note already directly before before_id is not written`, async () => {
			s = await start(mode);
			const a = await tool(s, 'reorder_note', { note_id: nA, before_id: nB });
			// A tool result, not a JSON-RPC error (an unknown tool would otherwise pass this row without writing anything).
			expect({ answered: a.error === undefined && Array.isArray(a.result?.content), isError: isError(a), writes: writes(s).length, sequence: sequence(s, f1) })
				.toEqual({ answered: true, isError: false, writes: 0, sequence: [nA, nB, nC] });
		});

		test(`ro05 (${mode}) after_id: the note sits directly after it`, async () => {
			const out: Record<string, unknown>[] = [];
			for (const [moved, anchor] of [[nA, nC], [nC, nA]] as [string, string][]) {
				s = await start(mode);
				const a = await tool(s, 'reorder_note', { note_id: moved, after_id: anchor });
				out.push({ isError: isError(a), sequence: sequence(s, f1) });
				await s.close();
				s = undefined;
			}
			expect(out).toEqual([{ isError: false, sequence: [nB, nC, nA] }, { isError: false, sequence: [nA, nC, nB] }]);
		});

		test(`ro06 (${mode}) NEG neither, both, or the note itself → isError with its text; no withApi call`, async () => {
			s = await start(mode);
			const calls = s.calls.length;
			const mark = s.stub.requests.length;
			const out = [
				await tool(s, 'reorder_note', { note_id: nA }),
				await tool(s, 'reorder_note', { note_id: nA, before_id: nB, after_id: nC }),
				await tool(s, 'reorder_note', { note_id: nA, before_id: nA }),
				await tool(s, 'reorder_note', { note_id: nA, after_id: nA }),
			].map(refusedWith);
			expect({ out, withApi: s.calls.length - calls, sent: sent(s, mark) }).toEqual({
				out: [reorderOneOfText, reorderOneOfText, reorderSameNoteText('before_id'), reorderSameNoteText('after_id')].map(t => ({ isError: true, text: [t] })), withApi: 0, sent: [],
			});
		});

		test(`ro07 (${mode}) NEG notes in different notebooks are refused; no write`, async () => {
			s = await start(mode);
			const a = await tool(s, 'reorder_note', { note_id: nD, before_id: nA });
			expect({ ...refusedWith(a), writes: writes(s).length, parent: s.stub.notes.get(nD)?.parent_id }).toEqual({ isError: true, text: [reorderOtherNotebookText(nD, nA)], writes: 0, parent: f4 });
		});

		test(`ro08 (${mode}) a missing, trashed or conflict note → "Note not found: <id>"; no write`, async () => {
			s = await start(mode);
			s.stub.notes.set(nTrash, note(nTrash, f1, 2500, 25, { deleted_time: 1_700_000_000_000 }));
			s.stub.notes.set(nConf, note(nConf, f1, 1500, 15, { is_conflict: 1 }));
			const out = [
				await tool(s, 'reorder_note', { note_id: missing, before_id: nA }),
				await tool(s, 'reorder_note', { note_id: nA, before_id: missing }),
				await tool(s, 'reorder_note', { note_id: nTrash, before_id: nA }),
				await tool(s, 'reorder_note', { note_id: nC, before_id: nTrash }),
				await tool(s, 'reorder_note', { note_id: nConf, before_id: nA }),
				await tool(s, 'reorder_note', { note_id: nC, before_id: nConf }),
			].map(refusedWith);
			expect({ out, writes: writes(s).length }).toEqual({ out: [missing, missing, nTrash, nTrash, nConf, nConf].map(id => ({ isError: true, text: [noteNotFound(id)] })), writes: 0 });
		});

		test(`ro09 (${mode}) M4-AC22: an encrypted note as note_id or before_id → A10 §3's Note text; no write`, async () => {
			s = await start(mode);
			s.stub.notes.set(nEnc, note(nEnc, f1, 2500, 25, { title: '', body: '', encryption_applied: 1 }));
			const out = [await tool(s, 'reorder_note', { note_id: nEnc, before_id: nA }), await tool(s, 'reorder_note', { note_id: nC, before_id: nEnc })].map(refusedWith);
			expect({ out, writes: writes(s).length }).toEqual({ out: [0, 1].map(() => ({ isError: true, text: [encryptedText('Note', nEnc)] })), writes: 0 });
		});

		test(`ro10 (${mode}) trashed notes and conflict copies are not neighbours and are never written`, async () => {
			s = await start(mode);
			// Between A (3000) and B (2000) sit a trashed note (2500) and a conflict copy (2400); neither is in the visible sequence.
			s.stub.notes.set(nTrash, note(nTrash, f1, 2500, 25, { deleted_time: 1_700_000_000_000 }));
			s.stub.notes.set(nConf, note(nConf, f1, 2400, 24, { is_conflict: 1 }));
			const a = await tool(s, 'reorder_note', { note_id: nC, before_id: nB });
			const written = writes(s).map(r => r.path.slice(7));
			expect({ isError: isError(a), sequence: sequence(s, f1), hidden: written.filter(id => id === nTrash || id === nConf) }).toEqual({ isError: false, sequence: [nA, nC, nB], hidden: [] });
		});

		// ---- RED2: ADR-0004 R-S4 ----

		test(`nb11 (${mode}) R-S4 §6 a root shared notebook can't be moved; control: a shared sub-notebook moves`, async () => {
			s = await start(mode);
			const root = 'f4000000000000000000000000000011';
			const sub = 'f4000000000000000000000000000012';
			s.stub.folders.set(root, { id: root, title: 'nb11 shared root', parent_id: '', share_id: 'nst-share-1', encryption_applied: 0 });
			s.stub.folders.set(sub, { id: sub, title: 'nb11 shared sub', parent_id: root, share_id: 'nst-share-1', encryption_applied: 0 });
			const refused = await tool(s, 'move_notebook', { notebook_id: root, parent_id: f4 });
			const refusedWrites = writes(s).length;
			const moved = await tool(s, 'move_notebook', { notebook_id: sub, parent_id: f4 });
			expect({ refused: refusedWith(refused), refusedWrites, root: s.stub.folders.get(root)?.parent_id, moved: isError(moved), sub: s.stub.folders.get(sub)?.parent_id })
				.toEqual({ refused: { isError: true, text: [rootShareText(root)] }, refusedWrites: 0, root: '', moved: false, sub: f4 });
		});

		test(`nb12 (${mode}) R-S4 §7 the conflicts folder (which REST answers with 200) is not moved, renamed, deleted or used as a target`, async () => {
			s = await start(mode, { allowPermanentDelete: true });
			const probe = await fetch(`${s.stub.url}/folders/${conflictFolderId}?token=x`);
			const calls = s.calls.length;
			const mark = s.stub.requests.length;
			const out = [
				await tool(s, 'move_notebook', { notebook_id: conflictFolderId, parent_id: f4 }),
				await tool(s, 'rename_notebook', { notebook_id: conflictFolderId, title: 'nb12' }),
				await tool(s, 'delete_notebook', { notebook_id: conflictFolderId }),
				await tool(s, 'move_notebook', { notebook_id: f4, parent_id: conflictFolderId }),
			].map(refusedWith);
			expect({ stubAnswers: probe.status, out, withApi: s.calls.length - calls, sent: sent(s, mark), f4: s.stub.folders.get(f4)?.parent_id }).toEqual({
				stubAnswers: 200, out: [0, 1, 2, 3].map(() => ({ isError: true, text: [builtinFolderText(conflictFolderId, 'Conflicts')] })), withApi: 0, sent: [], f4: '',
			});
		});

		test(`ro11 (${mode}) R-S4 §2 a tie is renumbered, then placing the note fails: the partial text; control: no failure gives the sequence`, async () => {
			const tie = (u: S2UnderTest): void => {
				// A 3000, B 2000 (created 20), C 2000 (created 10), E 1000: placing E before C needs a value between two equal orders.
				u.stub.notes.set(nC, note(nC, f1, 2000, 10));
				u.stub.notes.set(nE, note(nE, f1, 1000, 5));
			};
			s = await start(mode, { describeRefusal: () => 'nst busy' });
			tie(s);
			s.stub.set({ restAnswerFor: r => (r.method === 'PUT' && r.path === `/notes/${nE}` ? { status: 500, body: JSON.stringify({ error: 'nst cli text' }) } : undefined) });
			const a = await tool(s, 'reorder_note', { note_id: nE, before_id: nC });
			const renumbered = [...new Set(writes(s).filter(r => r.method === 'PUT' && r.path !== `/notes/${nE}`).map(r => r.path.slice(7)))];
			const failed = { ...refusedWith(a), renumbered: renumbered.length > 0, order: s.stub.notes.get(nE)?.order, cliText: texts(a).join('\n').includes('nst cli text') };
			const want = reorderPartialText(renumbered, nE, 'nst busy');
			await s.close();
			s = await start(mode, { describeRefusal: () => 'nst busy' });
			tie(s);
			const ok = await tool(s, 'reorder_note', { note_id: nE, before_id: nC });
			expect({ failed, control: { isError: isError(ok), sequence: sequence(s, f1) } }).toEqual({
				failed: { isError: true, text: [want], renumbered: true, order: 1000, cliText: false },
				control: { isError: false, sequence: [nA, nB, nE, nC] },
			});
		});

		test(`tg09 (${mode}) R-S4 §3 delete_tag lists the tag's notes, unlinks each, then deletes the tag`, async () => {
			s = await start(mode, { allowPermanentDelete: true });
			s.stub.tagNotes.set(t1, new Set([nA, nB]));
			const mark = s.stub.requests.length;
			const a = await tool(s, 'delete_tag', { tag_id: t1 });
			const after = s.stub.requests.slice(mark).filter(r => r.path !== '/mcp');
			const firstUnlink = after.findIndex(r => r.method === 'DELETE' && r.path.startsWith(`/tags/${t1}/notes/`));
			expect({
				isError: isError(a),
				listedFirst: after.slice(0, Math.max(firstUnlink, 0)).some(r => r.method === 'GET' && r.path === `/tags/${t1}/notes`),
				writes: after.filter(r => r.method !== 'GET').map(shape),
				unlinked: after.filter(r => r.method === 'DELETE' && r.path.startsWith(`/tags/${t1}/notes/`)).map(r => r.path.split('/')[4]).sort(),
				tag: s.stub.tags.has(t1), notesKept: [nA, nB].every(id => s!.stub.notes.has(id) && !(Number(s!.stub.notes.get(id)?.deleted_time ?? 0) > 0)),
			}).toEqual({
				isError: false, listedFirst: true, writes: ['DELETE /tags/:id/notes/:id', 'DELETE /tags/:id/notes/:id', 'DELETE /tags/:id'], unlinked: [nA, nB].sort(), tag: false, notesKept: true,
			});
		});

		test(`tg10 (${mode}) R-S4 §3 the second unlink fails: the count text, the tag kept; control: the first fails: "<text>. Nothing was changed."`, async () => {
			const run = async (failAt: number): Promise<Record<string, unknown>> => {
				s = await start(mode, { allowPermanentDelete: true, describeRefusal: () => 'nst busy' });
				s.stub.tagNotes.set(t1, new Set([nA, nB]));
				let unlinks = 0;
				s.stub.set({ restAnswerFor: r => (r.method === 'DELETE' && r.path.startsWith(`/tags/${t1}/notes/`) && ++unlinks === failAt ? { status: 500, body: JSON.stringify({ error: 'nst cli text' }) } : undefined) });
				const a = await tool(s, 'delete_tag', { tag_id: t1 });
				const out = { ...refusedWith(a), tag: s.stub.tags.has(t1), links: s.stub.tagNotes.get(t1)?.size ?? 0, tagDeletes: writes(s).filter(r => r.method === 'DELETE' && r.path === `/tags/${t1}`).length };
				await s.close();
				s = undefined;
				return out;
			};
			expect({ second: await run(2), first: await run(1) }).toEqual({
				second: { isError: true, text: [tagPartialText('Tag One', 1, 'nst busy')], tag: true, links: 1, tagDeletes: 0 },
				first: { isError: true, text: ['nst busy. Nothing was changed.'], tag: true, links: 2, tagDeletes: 0 },
			});
		});
	}

	test('wr01 the write-result item ends every S4 write tool\'s successful result, once; none on list_all_tags or a refusal', async () => {
		const events: string[] = [];
		const eta = '2026-12-25T10:00:30.000Z';
		const sync = { status: () => ({}), syncNow: async () => ({ state: 'running', cycle: 1 }), nextSyncEta: () => eta, waits: [], statusReads: 0, events };
		s = await startS2({ passthrough: false, sync, events, allowPermanentDelete: true });
		seed(s);
		const okShape = { isError: false, item: { count: 1, last: true, synced: false, etaIso: true } };
		const of = (a: RpcAnswer): Record<string, unknown> => ({ isError: isError(a), item: syncItemShape((a.result?.content ?? []) as ContentItem[]) });
		const answers = {
			rename_notebook: of(await tool(s, 'rename_notebook', { notebook_id: f4, title: 'wr01' })),
			move_notebook: of(await tool(s, 'move_notebook', { notebook_id: f4, parent_id: f1 })),
			rename_tag: of(await tool(s, 'rename_tag', { tag_id: t1, title: 'wr01 tag' })),
			reorder_note: of(await tool(s, 'reorder_note', { note_id: nC, before_id: nA })),
			delete_tag: of(await tool(s, 'delete_tag', { tag_id: tEmpty })),
			delete_notebook: of(await tool(s, 'delete_notebook', { notebook_id: f4 })),
			list_all_tags: syncItemShape(((await tool(s, 'list_all_tags')).result?.content ?? []) as ContentItem[]).count,
			refused: syncItemShape(((await tool(s, 'move_notebook', { notebook_id: f1, parent_id: f3 })).result?.content ?? []) as ContentItem[]).count,
		};
		expect(answers).toEqual({
			rename_notebook: okShape, move_notebook: okShape, rename_tag: okShape, reorder_note: okShape, delete_tag: okShape, delete_notebook: okShape,
			list_all_tags: 0, refused: 0,
		});
	});

	test('gd01 GUARD no S4 tool name collides with a name upstream serves or we never serve (the R-S2 bump gates\' lists)', () => {
		expect(folderTagNameCollisions()).toEqual([]);
	});

	test('gd02 GUARD an upstream listing tools with the S4 names is not captured for them: ours stay, nothing is forwarded', async () => {
		const marked = folderTagToolNames.map(name => ({ name, description: `UPSTREAM ${name} (nst marker)`, inputSchema: { type: 'object', properties: {} } }));
		s = await startS2({ passthrough: true, allowPermanentDelete: true, stub: { upstreamTools: [...defaultUpstreamTools(), ...marked] } });
		seed(s);
		expect(await s.capture()).toBe(true);
		const list = (await call(s, 'tools/list')).result?.tools ?? [];
		const a = await tool(s, 'rename_notebook', { notebook_id: f4, title: 'gd02' });
		const b = await tool(s, 'list_all_tags');
		expect({
			markers: list.filter(t => folderTagToolNames.includes(t.name as typeof folderTagToolNames[number]) && String(t.description ?? '').includes('nst marker')).map(t => t.name),
			listed: folderTagToolNames.filter(n => list.some(t => t.name === n)).length,
			answers: [a, b].map(isError), forwarded: forwarded(s), title: s.stub.folders.get(f4)?.title,
		}).toEqual({ markers: [], listed: folderTagToolNames.length, answers: [false, false], forwarded: 0, title: 'gd02' });
	});
});
