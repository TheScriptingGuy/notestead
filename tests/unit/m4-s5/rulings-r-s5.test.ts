// M4-S5 RED2: the rows ADR-0004 R-S5 adds (docs/test-plans/M4-S5.md §RED2; R-S5 §2, §3, §5). Both modes, the stub Data API (F1).
//   ms01 R-S5 §2 (I18): a `mime` that is not `type/subtype` of token characters, or longer than 255, is refused with I18's text before withApi
//        (no call, no request); a missing `mime` is refused too.
//   ms02 R-S5 §2: the shape is all that is checked: text/plain on a.png, a `+` subtype, a vendor tree, upper case and a 255-character type are
//        attached; the data part's Content-Type is the argument as given, and the result reports the type upstream stores (from the file
//        name: image/png for a.png), so a mismatch is visible and not refused.
//   rf01 R-S5 §5: restoring a note whose notebook is gone names the notebook in the result: restoredToFolderText(note, folder).
//   rf02 R-S5 §5 (getRestoreFolder): a top-level, non-trashed notebook titled exactly "Restored items" is reused (no POST /folders); one that is
//        trashed, nested, or titled in another case is not (one POST /folders, the new notebook top-level).
//   cq01 R-S5 §3: read_note on a conflict copy returns the losing body plus is_conflict true and conflict_original_id; nothing is forwarded.
//        Control (fallback): an ordinary note doesn't say is_conflict true.
//   cq02 R-S5 §3 routing costs no extra request: in the passthrough, read_note and delete_note on an ordinary note make exactly one
//        GET /notes/<id> before forwarding, and its `fields` hold is_conflict (and encryption_applied, M4-AC22's probe).
import { afterEach, describe, expect, test } from '@jest/globals';
import { mimeAccepted, mimeRefused, mimeText, restoreFolderTitle, restoredToFolderText } from '../../support/m4s5Tools.ts';
import { texts, tool } from '../m4-s2/support.ts';
import type { S2UnderTest } from '../m4-s2/support.ts';
import { c1, f1, fGone, firstJson, forwardedCalls, isError, losingText, modes, nA, nB, nGone, refusedWith, sent, start, writes } from './support.ts';

const restored = 'f5000000000000000000000000000077';

describe('M4-S5 RED2: ADR-0004 R-S5 rows (unit, stub Data API, both modes)', () => {
	let s: S2UnderTest | undefined;
	afterEach(async () => {
		await s?.close();
		s = undefined;
	});

	for (const mode of modes) {
		test(`ms01 (${mode}) R-S5 §2 a mime that is not type/subtype is refused before withApi; a missing mime too`, async () => {
			s = await start(mode);
			const out: Record<string, unknown>[] = [];
			for (const mime of [...mimeRefused, undefined]) {
				const calls = s.calls.length;
				const mark = s.stub.requests.length;
				const a = await tool(s, 'attach_file', { note_id: nA, filename: 'a.png', content_base64: 'YWJj', ...(mime === undefined ? {} : { mime }) });
				out.push({ mime: mime === undefined ? '(missing)' : mime, isError: isError(a), withApi: s.calls.length - calls, sent: sent(s, mark).length, ...(mime === undefined ? {} : { text: texts(a) }) });
			}
			expect(out).toEqual([
				...mimeRefused.map(mime => ({ mime, isError: true, withApi: 0, sent: 0, text: [mimeText] })),
				{ mime: '(missing)', isError: true, withApi: 0, sent: 0 },
			]);
		});

		test(`ms02 (${mode}) R-S5 §2 only the shape is checked: a mismatch is attached, sent as given, and the result reports the stored type`, async () => {
			s = await start(mode);
			const out: Record<string, unknown>[] = [];
			for (const mime of mimeAccepted) {
				const mark = s.stub.requests.length;
				const a = await tool(s, 'attach_file', { note_id: nA, filename: 'a.png', mime, content_base64: 'YWJj' });
				const part = s.stub.requests.slice(mark).find(r => r.method === 'POST' && r.path === '/resources')?.multipart?.find(p => p.name === 'data');
				out.push({ mime, isError: isError(a), sentAs: part?.contentType ?? null, reported: firstJson(a).mime ?? null });
			}
			expect(out).toEqual(mimeAccepted.map(mime => ({ mime, isError: false, sentAs: mime, reported: 'image/png' })));
		});

		test(`rf01 (${mode}) R-S5 §5 the restore into "${restoreFolderTitle}" names the notebook in the result`, async () => {
			s = await start(mode);
			const a = await tool(s, 'restore_from_trash', { id: nGone });
			const folder = [...s.stub.folders.values()].find(f => f.title === restoreFolderTitle);
			const folderId = String(folder?.id ?? '(none)');
			expect({ isError: isError(a), named: texts(a).some(t => t.includes(restoredToFolderText(nGone, folderId))), parent: s.stub.notes.get(nGone)?.parent_id, gone: fGone !== folderId })
				.toEqual({ isError: false, named: true, parent: folderId, gone: true });
		});

		test(`rf02 (${mode}) R-S5 §5 a top-level live "${restoreFolderTitle}" is reused; a trashed, nested or other-case one is not`, async () => {
			const run = async (folder: Record<string, unknown> | null): Promise<{ posts: number; parent: unknown; reused: boolean; topLevel: boolean }> => {
				s = await start(mode);
				if (folder) s.stub.folders.set(restored, { id: restored, title: restoreFolderTitle, parent_id: '', deleted_time: 0, encryption_applied: 0, ...folder });
				const mark = s.stub.requests.length;
				const a = await tool(s, 'restore_from_trash', { id: nGone });
				if (isError(a)) throw new Error(`restore_from_trash failed: ${texts(a).join(' ')}`);
				const parent = s.stub.notes.get(nGone)?.parent_id;
				const out = {
					posts: writes(s, mark).filter(r => r.method === 'POST' && r.path === '/folders').length,
					parent: parent === restored ? 'the existing one' : 'another',
					reused: parent === restored,
					topLevel: (s.stub.folders.get(String(parent))?.parent_id ?? '') === '',
				};
				await s.close();
				s = undefined;
				return out;
			};
			expect({
				live: await run({}),
				trashed: await run({ deleted_time: 1_700_000_100_000 }),
				nested: await run({ parent_id: f1 }),
				otherCase: await run({ title: 'restored items' }),
			}).toEqual({
				live: { posts: 0, parent: 'the existing one', reused: true, topLevel: true },
				trashed: { posts: 1, parent: 'another', reused: false, topLevel: true },
				nested: { posts: 1, parent: 'another', reused: false, topLevel: true },
				otherCase: { posts: 1, parent: 'another', reused: false, topLevel: true },
			});
		});

		test(`cq01 (${mode}) R-S5 §3 read_note on a conflict copy adds is_conflict and conflict_original_id; nothing forwarded`, async () => {
			s = await start(mode);
			const mark = s.stub.requests.length;
			const a = await tool(s, 'read_note', { id: c1 });
			const j = firstJson(a);
			const out: Record<string, unknown> = { isError: isError(a), id: j.id, body: j.body, is_conflict: j.is_conflict, conflict_original_id: j.conflict_original_id, forwarded: forwardedCalls(s, mark) };
			if (mode === 'fallback') out.ordinaryConflict = firstJson(await tool(s, 'read_note', { id: nA })).is_conflict === true;
			expect(out).toEqual({
				isError: false, id: c1, body: losingText, is_conflict: true, conflict_original_id: nA, forwarded: [],
				...(mode === 'fallback' ? { ordinaryConflict: false } : {}),
			});
		});
	}

	test('cq02 (passthrough) R-S5 §3 routing reads the note once: one GET /notes/<id> with is_conflict in its fields, then the forward', async () => {
		s = await start('passthrough');
		const probe = async (name: string, id: string): Promise<Record<string, unknown>> => {
			const mark = s!.stub.requests.length;
			await tool(s!, name, { id });
			const gets = s!.stub.requests.slice(mark).filter(r => r.method === 'GET' && r.path === `/notes/${id}`);
			const fields = String(gets[0]?.query.fields ?? '').split(',');
			return { gets: gets.length, isConflict: fields.includes('is_conflict'), encryption: fields.includes('encryption_applied'), forwarded: forwardedCalls(s!, mark) };
		};
		expect({ read: await probe('read_note', nA), del: await probe('delete_note', nB) }).toEqual({
			read: { gets: 1, isConflict: true, encryption: true, forwarded: ['read_note'] },
			del: { gets: 1, isConflict: true, encryption: true, forwarded: ['delete_note'] },
		});
		expect(refusedWith(await tool(s, 'read_note', { id: c1 })).isError).toBe(false);
	});
});
