// M4-S4, ADR-0004 R-S4 §7 (docs/test-plans/M4-S4.md §RED3): upstream's built-in conflicts and trash folder ids are refused by every S4 notebook
// tool, on the arguments, before withApi (R-M4 §4): zero withApi calls, zero Data API requests. The S2 registry against the stub
// (tests/unit/m4-s2/support.ts), which answers GET /folders/<id> for both ids with a built-in record, as upstream's Folder.load does.
//   bf01 rename_notebook, delete_notebook (with and without permanent, the flag on) and move_notebook with the id as the notebook moved and as
//        parent_id, for each id → R-S4 §7's text; nothing sent; the ordinary notebooks unchanged.
//   bf02 control: the same calls with ordinary notebook ids succeed (one withApi call each).
//   bf03 reorder_note needs no new rule (R-S4 §7): a conflict copy and a trashed note stay `Note not found: <id>`; the built-in ids used as note
//        ids are `Note not found` too.
import { afterEach, describe, expect, test } from '@jest/globals';
import { builtinFolderText, builtinFolders, noteNotFound } from '../../support/m4s4FolderTagTools.ts';
import { startS2, texts, tool } from '../m4-s2/support.ts';
import type { RpcAnswer, S2UnderTest } from '../m4-s2/support.ts';

const f1 = 'f4000000000000000000000000000021';
const f2 = 'f4000000000000000000000000000022';
const f3 = 'f4000000000000000000000000000023';
const nA = 'a4000000000000000000000000000021';
const nConf = 'a4000000000000000000000000000022';
const nTrash = 'a4000000000000000000000000000023';

type Mode = 'passthrough' | 'fallback';
const modes: Mode[] = ['passthrough', 'fallback'];

const start = async (mode: Mode): Promise<S2UnderTest> => {
	const s = await startS2({ passthrough: mode === 'passthrough', allowPermanentDelete: true });
	for (const id of [f1, f2, f3]) s.stub.folders.set(id, { id, title: `bf ${id.slice(-2)}`, parent_id: '', encryption_applied: 0 });
	s.stub.notes.set(nA, { id: nA, title: 'bf a', body: 'b', parent_id: f1, encryption_applied: 0, order: 2000, user_created_time: 2, user_updated_time: 2 });
	s.stub.notes.set(nConf, { id: nConf, title: 'bf conflict', body: 'b', parent_id: f1, encryption_applied: 0, is_conflict: 1, order: 1500, user_created_time: 1, user_updated_time: 1 });
	s.stub.notes.set(nTrash, { id: nTrash, title: 'bf trashed', body: 'b', parent_id: f1, encryption_applied: 0, deleted_time: 1_700_000_000_000, order: 1000, user_created_time: 1, user_updated_time: 1 });
	if (mode === 'passthrough' && !await s.capture()) throw new Error('precondition: the passthrough did not capture upstream\'s tools/list');
	return s;
};

const calls = (id: string, other: string): [string, Record<string, unknown>][] => [
	['rename_notebook', { notebook_id: id, title: 'bf renamed' }],
	['delete_notebook', { notebook_id: id }],
	['delete_notebook', { notebook_id: id, permanent: true }],
	['move_notebook', { notebook_id: id, parent_id: other }],
	['move_notebook', { notebook_id: other, parent_id: id }],
];
const refusedWith = (a: RpcAnswer): { isError: boolean; text: string[] } => ({ isError: a.result?.isError === true, text: texts(a) });

describe('M4-S4 R-S4 §7 the built-in conflicts and trash folders (unit, stub Data API, both modes)', () => {
	let s: S2UnderTest | undefined;
	afterEach(async () => {
		await s?.close();
		s = undefined;
	});

	for (const mode of modes) {
		for (const folder of builtinFolders) {
			test(`bf01 (${mode}, ${folder.name}) rename, delete (trash and permanent) and move (as source and as parent) are refused before withApi`, async () => {
				s = await start(mode);
				const before = s.calls.length;
				const mark = s.stub.requests.length;
				const out = [];
				for (const [name, args] of calls(folder.id, f1)) out.push({ name, ...refusedWith(await tool(s, name, args)) });
				expect({ out, withApi: s.calls.length - before, sent: s.stub.requests.slice(mark).length, f1: s.stub.folders.get(f1) }).toEqual({
					out: calls(folder.id, f1).map(([name]) => ({ name, isError: true, text: [builtinFolderText(folder.id, folder.name)] })),
					withApi: 0, sent: 0, f1: { id: f1, title: 'bf 21', parent_id: '', encryption_applied: 0 },
				});
			});
		}

		test(`bf02 (${mode}) control: the same calls on ordinary notebooks succeed, one withApi call each`, async () => {
			s = await start(mode);
			const run: [string, Record<string, unknown>][] = [
				['rename_notebook', { notebook_id: f2, title: 'bf renamed' }],
				['move_notebook', { notebook_id: f2, parent_id: f1 }],
				['move_notebook', { notebook_id: f3, parent_id: f1 }],
				['delete_notebook', { notebook_id: f3 }],
				['delete_notebook', { notebook_id: f2, permanent: true }],
			];
			const out = [];
			for (const [name, args] of run) {
				const before = s.calls.length;
				const a = await tool(s, name, args);
				out.push({ name, isError: a.result?.isError === true, answered: a.error === undefined && Array.isArray(a.result?.content), withApi: s.calls.length - before });
			}
			expect(out).toEqual(run.map(([name]) => ({ name, isError: false, answered: true, withApi: 1 })));
		});

		test(`bf03 (${mode}) reorder_note: conflict copies, trashed notes and the built-in ids as note ids are "Note not found"`, async () => {
			s = await start(mode);
			const ids = [nConf, nTrash, ...builtinFolders.map(f => f.id)];
			const out = [];
			for (const id of ids) {
				out.push(refusedWith(await tool(s, 'reorder_note', { note_id: id, before_id: nA })));
				out.push(refusedWith(await tool(s, 'reorder_note', { note_id: nA, before_id: id })));
			}
			expect({ out, writes: s.stub.requests.filter(r => r.method !== 'GET' && r.path !== '/mcp').length })
				.toEqual({ out: ids.flatMap(id => [0, 1].map(() => ({ isError: true, text: [noteNotFound(id)] }))), writes: 0 });
		});
	}
});
