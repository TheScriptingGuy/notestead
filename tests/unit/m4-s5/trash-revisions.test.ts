// M4-AC13 trash and revisions in packages/mcp (docs/test-plans/M4-S5.md; ADR-0004 Decision 3 rows list_trash ("GET /notes?include_deleted=1,
// GET /folders?include_deleted=1, filter deleted_time>0"), restore_from_trash ("PUT /notes/:id {deleted_time:0} (+ parent folders if
// deleted)"), list_note_revisions ("GET /revisions (filter item_id), metadata only; restore deferred to upstream"); R-S7 §2; ADR-0003 A10 §3).
// The stub filters lists as upstream's routes do (StubOptions.upstreamFilters), so the tools must ask for trashed items and conflict copies.
//   tr01 list_trash lists every trashed note (conflict copies and notes inside trashed notebooks included, as upstream's allItemsInTrash) and
//        every trashed notebook, each once, with exactly I9's keys and `type` note|notebook; no live item. It asks REST with include_deleted=1
//        (and include_conflicts=1 for notes).
//   tr02 I16 paging: limit 4 pages the same set with no item twice; next_cursor is null on the last page; a bad cursor is I16's text.
//   tr03 M4-AC22 for lists (I10): an encrypted trashed item adds trashEncryptedText(n) after the list. Control: with none, no extra item.
//   rs01 M4-AC13 a note whose notebook and that notebook's parent are trashed: restore_from_trash restores both notebooks, outermost first,
//        then the note; the note's PUT carries deleted_time 0 and keeps its user_updated_time (upstream's restoreItems saves with autoTimestamp
//        false); a note trashed with the notebook but not named stays in the trash (QA's I11, Q4's default).
//   rs02 a trashed note in a live notebook: one PUT /notes/:id, no folder write.
//   rs03 restoring a notebook restores it and, as upstream's restoreItems, its trashed sub-notebooks and notes; parents before children.
//   rs04 NEG a live note or notebook → I11's "is not in the trash" text; an unknown id → `Note or notebook not found: <id>`; no write.
//   rs05 Q5's default (upstream CLI `restore`, useRestoreFolder): a trashed note whose notebook no longer exists goes to the top-level
//        notebook "Restored items", created once (POST /folders) and reused for the next one.
//   rs06 M4-AC22: an encrypted trashed note or notebook → A10 §3's text; no write.
//   rs07 R-S7 §2: the ancestors are restored and the note's PUT fails → I11's partial text naming them. Control: the first PUT fails →
//        `<text>. Nothing was changed.`
//   rv01 M4-AC13 list_note_revisions {note_id} returns exactly that note's revisions (not another note's, not an item_type 2 row naming its id),
//        each with exactly I13's keys; no diff and no cipher text reaches the result, and the GET /revisions request asks for none of them.
//   rv02 a note with no revisions → items []; a missing note → `Note not found: <id>`; an encrypted note → A10 §3's text, no GET /revisions.
//   rv03 I16 paging: limit 2 gives A's three revisions on two pages (2, 1), next_cursor null on the second.
//   rv04 B lists only its own revision: none of A's, and not the item_type 2 row.
import { afterEach, describe, expect, test } from '@jest/globals';
import { encryptedText } from '../../support/m4s2Tools.ts';
import {
	invalidCursorText, notInTrashText, restoreFolderTitle, restoreNotFoundText, restorePartialText, revisionDiffKeys, revisionItemKeys, trashEncryptedText, trashItemKeys,
} from '../../support/m4s5Tools.ts';
import { texts, tool } from '../m4-s2/support.ts';
import type { S2UnderTest } from '../m4-s2/support.ts';
import {
	cT, f1, fEnc, fGone, fT, fT2, ids, isError, keysOf, missing, modes, nA, nB, nEmpty, nEnc, nEncT, nGone, nInT, nInT2, nTr1, page, r1, r2, r3, r5, refusedWith, start, uut, writes,
} from './support.ts';

const trashedNow = (s: S2UnderTest, id: string): boolean => Number((s.stub.notes.get(id) ?? s.stub.folders.get(id))?.deleted_time ?? 0) > 0;
const writeShapes = (s: S2UnderTest, mark: number): string[] => writes(s, mark).map(r => `${r.method} ${r.path}`);

describe('M4-AC13 list_trash, restore_from_trash, list_note_revisions in packages/mcp (unit, stub Data API, both modes)', () => {
	let s: S2UnderTest | undefined;
	afterEach(async () => {
		await s?.close();
		s = undefined;
	});

	for (const mode of modes) {
		// The trashed items of the seed (support.ts): notes TR1, INT, INT2, GONE, ENCT and the trashed conflict copy CT; notebooks FT, FT2, FENC.
		const trashedNotes = [nTr1, nInT, nInT2, nGone, nEncT, cT];
		const trashedFolders = [fT, fT2, fEnc];

		test(`tr01 (${mode}) list_trash lists every trashed note and notebook once, with I9's keys; no live item; REST asked with include_deleted`, async () => {
			s = await start(mode);
			const mark = s.stub.requests.length;
			const a = await tool(s, 'list_trash', { limit: 100 });
			const { items, next } = page(a);
			const asked = s.stub.requests.slice(mark).filter(r => r.method === 'GET');
			expect({
				isError: isError(a),
				ids: ids(items),
				types: Object.fromEntries(items.map(i => [String(i.id), i.type])),
				keys: [...new Set(items.map(i => keysOf(i).join(',')))],
				deleted: items.every(i => Number(i.deleted_time) > 0),
				next,
				notesAsked: asked.some(r => r.path === '/notes' && r.query.include_deleted === '1' && r.query.include_conflicts === '1'),
				foldersAsked: asked.some(r => r.path === '/folders' && r.query.include_deleted === '1'),
			}).toEqual({
				isError: false,
				ids: [...trashedNotes, ...trashedFolders].sort(),
				types: Object.fromEntries([...trashedNotes.map(id => [id, 'note']), ...trashedFolders.map(id => [id, 'notebook'])]),
				keys: [trashItemKeys.join(',')],
				deleted: true,
				next: null,
				notesAsked: true,
				foldersAsked: true,
			});
		});

		test(`tr02 (${mode}) I16 paging: limit 4 pages the same set, none twice; next_cursor null at the end; a bad cursor is refused`, async () => {
			s = await start(mode);
			const seen: string[] = [];
			const sizes: number[] = [];
			let cursor: unknown;
			for (let i = 0; i < 10; i++) {
				const p = page(await tool(s, 'list_trash', { limit: 4, ...(typeof cursor === 'string' ? { cursor } : {}) }));
				sizes.push(p.items.length);
				seen.push(...p.items.map(x => String(x.id)));
				cursor = p.next;
				if (cursor === null || typeof cursor !== 'string') break;
			}
			const bad = await tool(s, 'list_trash', { cursor: 'nst-not-a-cursor' });
			expect({ seen: [...seen].sort(), unique: new Set(seen).size === seen.length, sizes, last: cursor, bad: refusedWith(bad) }).toEqual({
				seen: [...trashedNotes, ...trashedFolders].sort(), unique: true, sizes: [4, 4, 1], last: null, bad: { isError: true, text: [invalidCursorText('list_trash')] },
			});
		});

		test(`tr03 (${mode}) M4-AC22 an encrypted trashed note and notebook add the count item; control: none, no item`, async () => {
			s = await start(mode);
			const withEnc = texts(await tool(s, 'list_trash', { limit: 100 }));
			s.stub.notes.delete(nEncT);
			s.stub.folders.delete(fEnc);
			const without = texts(await tool(s, 'list_trash', { limit: 100 }));
			expect({ withEnc: withEnc.slice(1), without: without.slice(1) }).toEqual({ withEnc: [trashEncryptedText(2)], without: [] });
		});

		test(`rs01 (${mode}) M4-AC13 restoring a note whose notebooks are trashed restores them (outermost first), then the note; a sibling stays`, async () => {
			s = await start(mode);
			const mark = s.stub.requests.length;
			const a = await tool(s, 'restore_from_trash', { id: nInT2 });
			const notePut = writes(s, mark).find(r => r.path === `/notes/${nInT2}`)?.json as Record<string, unknown> | undefined;
			expect({
				isError: isError(a),
				writes: writeShapes(s, mark),
				notePut: { deleted_time: notePut?.deleted_time, user_updated_time: notePut?.user_updated_time },
				trashed: { note: trashedNow(s, nInT2), fT: trashedNow(s, fT), fT2: trashedNow(s, fT2), sibling: trashedNow(s, nInT) },
			}).toEqual({
				isError: false,
				writes: [`PUT /folders/${fT}`, `PUT /folders/${fT2}`, `PUT /notes/${nInT2}`],
				notePut: { deleted_time: 0, user_updated_time: uut(nInT2) },
				trashed: { note: false, fT: false, fT2: false, sibling: true },
			});
		});

		test(`rs02 (${mode}) a trashed note in a live notebook: one PUT /notes/:id, no folder write`, async () => {
			s = await start(mode);
			const mark = s.stub.requests.length;
			const a = await tool(s, 'restore_from_trash', { id: nTr1 });
			expect({ isError: isError(a), writes: writeShapes(s, mark), trashed: trashedNow(s, nTr1), parent: s.stub.notes.get(nTr1)?.parent_id })
				.toEqual({ isError: false, writes: [`PUT /notes/${nTr1}`], trashed: false, parent: f1 });
		});

		test(`rs03 (${mode}) restoring a notebook restores its trashed sub-notebooks and notes, parents before children`, async () => {
			s = await start(mode);
			const mark = s.stub.requests.length;
			const a = await tool(s, 'restore_from_trash', { id: fT });
			const order = writeShapes(s, mark);
			expect({
				isError: isError(a),
				written: [...order].sort(),
				parentsFirst: order.indexOf(`PUT /folders/${fT}`) < order.indexOf(`PUT /folders/${fT2}`) && order.indexOf(`PUT /folders/${fT2}`) < order.indexOf(`PUT /notes/${nInT2}`),
				trashed: [fT, fT2, nInT, nInT2].map(id => trashedNow(s!, id)),
				untouched: trashedNow(s, nTr1),
			}).toEqual({
				isError: false,
				written: [`PUT /folders/${fT}`, `PUT /folders/${fT2}`, `PUT /notes/${nInT}`, `PUT /notes/${nInT2}`].sort(),
				parentsFirst: true,
				trashed: [false, false, false, false],
				untouched: true,
			});
		});

		test(`rs04 (${mode}) NEG a live note or notebook is "not in the trash"; an unknown id is not found; nothing written`, async () => {
			s = await start(mode);
			const mark = s.stub.requests.length;
			expect({
				note: refusedWith(await tool(s, 'restore_from_trash', { id: nA })),
				folder: refusedWith(await tool(s, 'restore_from_trash', { id: f1 })),
				unknown: refusedWith(await tool(s, 'restore_from_trash', { id: missing })),
				writes: writeShapes(s, mark),
			}).toEqual({
				note: { isError: true, text: [notInTrashText('Note', nA)] },
				folder: { isError: true, text: [notInTrashText('Notebook', f1)] },
				unknown: { isError: true, text: [restoreNotFoundText(missing)] },
				writes: [],
			});
		});

		test(`rs05 (${mode}) a note whose notebook is gone goes to the top-level "${restoreFolderTitle}" notebook, created once and reused`, async () => {
			s = await start(mode);
			const second = 'a50000000000000000000000000000ee';
			s.stub.notes.set(second, { ...s.stub.notes.get(nGone)!, id: second });
			const mark = s.stub.requests.length;
			const a = await tool(s, 'restore_from_trash', { id: nGone });
			const b = await tool(s, 'restore_from_trash', { id: second });
			const restored = [...s.stub.folders.values()].filter(f => f.title === restoreFolderTitle && !(Number(f.deleted_time ?? 0) > 0));
			const folderId = restored[0]?.id ?? '(none)';
			expect({
				a: isError(a), b: isError(b), folders: restored.map(f => ({ parent_id: f.parent_id ?? '' })),
				posts: writes(s, mark).filter(r => r.method === 'POST' && r.path === '/folders').length,
				parents: [s.stub.notes.get(nGone)?.parent_id, s.stub.notes.get(second)?.parent_id],
				trashed: [trashedNow(s, nGone), trashedNow(s, second)],
			}).toEqual({ a: false, b: false, folders: [{ parent_id: '' }], posts: 1, parents: [folderId, folderId], trashed: [false, false] });
			expect(fGone).not.toEqual(folderId);
		});

		test(`rs06 (${mode}) M4-AC22 an encrypted trashed note or notebook is refused with A10 §3's text; nothing written`, async () => {
			s = await start(mode);
			const mark = s.stub.requests.length;
			expect({
				note: refusedWith(await tool(s, 'restore_from_trash', { id: nEncT })),
				folder: refusedWith(await tool(s, 'restore_from_trash', { id: fEnc })),
				writes: writeShapes(s, mark),
			}).toEqual({ note: { isError: true, text: [encryptedText('Note', nEncT)] }, folder: { isError: true, text: [encryptedText('Notebook', fEnc)] }, writes: [] });
		});

		test(`rs07 (${mode}) R-S7 §2 the notebooks are restored and the note's PUT fails: the partial text; control: the first PUT fails`, async () => {
			const fail = (path: string) => (r: { method: string; path: string }): { status: number; body: string } | undefined =>
				(r.method === 'PUT' && r.path === path ? { status: 500, body: JSON.stringify({ error: 'nst cli text' }) } : undefined);
			s = await start(mode, { describeRefusal: () => 'nst busy' });
			s.stub.set({ restAnswerFor: fail(`/notes/${nInT2}`) });
			const partial = refusedWith(await tool(s, 'restore_from_trash', { id: nInT2 }));
			const after = { note: trashedNow(s, nInT2), fT: trashedNow(s, fT), fT2: trashedNow(s, fT2) };
			await s.close();
			s = await start(mode, { describeRefusal: () => 'nst busy' });
			s.stub.set({ restAnswerFor: fail(`/folders/${fT}`) });
			const none = refusedWith(await tool(s, 'restore_from_trash', { id: nInT2 }));
			expect({ partial, after, none, noneAfter: { note: trashedNow(s, nInT2), fT: trashedNow(s, fT), fT2: trashedNow(s, fT2) } }).toEqual({
				partial: { isError: true, text: [restorePartialText([fT, fT2], 'note', nInT2, 'nst busy')] },
				after: { note: true, fT: false, fT2: false },
				none: { isError: true, text: ['nst busy. Nothing was changed.'] },
				noneAfter: { note: true, fT: true, fT2: true },
			});
		});

		test(`rv01 (${mode}) M4-AC13 list_note_revisions returns exactly the note's revisions, metadata only; the request asks for no diff`, async () => {
			s = await start(mode);
			const mark = s.stub.requests.length;
			const a = await tool(s, 'list_note_revisions', { note_id: nA, limit: 100 });
			const { items, next } = page(a);
			const asked = s.stub.requests.slice(mark).filter(r => r.method === 'GET' && r.path === '/revisions');
			const fields = asked.map(r => String(r.query.fields ?? '(none)'));
			expect({
				isError: isError(a), ids: ids(items), keys: [...new Set(items.map(i => keysOf(i).join(',')))], next,
				noDiffInResult: revisionDiffKeys.every(k => !texts(a).join('\n').includes(k)) && !texts(a).join('\n').includes('nstdiff01'),
				asked: asked.length > 0, fieldsWithoutDiffs: fields.every(f => f !== '(none)' && revisionDiffKeys.every(k => !f.split(',').includes(k))),
			}).toEqual({ isError: false, ids: [r1, r2, r5].sort(), keys: [revisionItemKeys.join(',')], next: null, noDiffInResult: true, asked: true, fieldsWithoutDiffs: true });
		});

		test(`rv02 (${mode}) no revisions → []; a missing note → not found; M4-AC22 an encrypted note → A10 §3's text, no GET /revisions`, async () => {
			s = await start(mode);
			const none = page(await tool(s, 'list_note_revisions', { note_id: nEmpty }));
			const mark = s.stub.requests.length;
			expect({
				none,
				missing: refusedWith(await tool(s, 'list_note_revisions', { note_id: missing })),
				encrypted: refusedWith(await tool(s, 'list_note_revisions', { note_id: nEnc })),
				revisionsAsked: s.stub.requests.slice(mark).filter(r => r.path === '/revisions').length,
			}).toEqual({
				none: { items: [], next: null },
				missing: { isError: true, text: [`Note not found: ${missing}`] },
				encrypted: { isError: true, text: [encryptedText('Note', nEnc)] },
				revisionsAsked: 0,
			});
		});

		test(`rv03 (${mode}) I16 paging: limit 2 gives A's three revisions on two pages, next_cursor null on the second`, async () => {
			s = await start(mode);
			const first = page(await tool(s, 'list_note_revisions', { note_id: nA, limit: 2 }));
			const second = typeof first.next === 'string' ? page(await tool(s, 'list_note_revisions', { note_id: nA, limit: 2, cursor: first.next })) : { items: [], next: '(no cursor)' };
			expect({ sizes: [first.items.length, second.items.length], ids: ids([...first.items, ...second.items]), last: second.next, cursorIsString: typeof first.next === 'string' })
				.toEqual({ sizes: [2, 1], ids: [r1, r2, r5].sort(), last: null, cursorIsString: true });
		});
	}

	test('rv04 B lists only its own revision: none of A\'s, and not the item_type 2 row', async () => {
		s = await start('fallback');
		const b = page(await tool(s, 'list_note_revisions', { note_id: nB, limit: 100 }));
		expect(ids(b.items)).toEqual([r3]);
	});
});
