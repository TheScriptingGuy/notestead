// M4-AC23 list_conflicts, and read_note / delete_note on a conflict copy, in packages/mcp (docs/test-plans/M4-S5.md; ADR-0004 R-M4 §3 (L34);
// QA's I15-I17 and Q3). Plus F-S2-3 (docs/backlog/STATUS.md, M4-S2's carry-forward): read_image on a still-encrypted resource (M4-AC22).
// The stub filters GET /notes as upstream does (conflict copies only with include_conflicts=1, trashed notes only with include_deleted=1).
//   cf01 M4-AC23 list_conflicts lists exactly the live conflict copies (not the trashed one, not ordinary notes), each with exactly
//        id, title, conflict_original_id, parent_id, updated_time; no body reaches the result, and REST is asked with include_conflicts=1 and
//        fields that do not include body.
//   cf02 I16 paging: limit 2 gives the three copies on two pages (2, 1), next_cursor null on the second; a bad cursor is I16's text.
//   cf03 NEG/control: with no conflict copy the list is empty ({items: [], next_cursor: null}).
//   cf04 M4-AC23 read_note on a conflict copy returns the losing text (Q3's default: served by our REST implementation in both modes, because
//        upstream's read_note answers `Note not found` for a copy). Control: read_note on an ordinary note is still forwarded in the passthrough.
//   cf05 M4-AC23 delete_note on a conflict copy moves it to the trash (DELETE /notes/:id, no `permanent`); list_conflicts no longer lists it
//        and list_trash does. Control: delete_note on an ordinary note is still forwarded in the passthrough.
//   ri01 F-S2-3 / M4-AC22: read_image on a resource that reads encryption_applied 1 → A10 §3's Attachment text; no GET /resources/:id/file and
//        nothing forwarded. Control: a decrypted PNG is read (fallback: the bytes; passthrough: forwarded).
import { afterEach, describe, expect, test } from '@jest/globals';
import { encryptedText } from '../../support/m4s2Tools.ts';
import { conflictItemKeys, invalidCursorText } from '../../support/m4s5Tools.ts';
import { texts, tool } from '../m4-s2/support.ts';
import type { S2UnderTest } from '../m4-s2/support.ts';
import { c1, c2, c3, cT, firstJson, forwardedCalls, ids, isError, keysOf, losingText, modes, nA, nB, page, refusedWith, resEnc, resPng, start, tinyPng } from './support.ts';

describe('M4-AC23 list_conflicts and the conflict copy; F-S2-3 read_image on an encrypted resource (unit, stub Data API, both modes)', () => {
	let s: S2UnderTest | undefined;
	afterEach(async () => {
		await s?.close();
		s = undefined;
	});

	for (const mode of modes) {
		test(`cf01 (${mode}) M4-AC23 list_conflicts lists exactly the live copies with the five keys; no body; REST asked with include_conflicts=1`, async () => {
			s = await start(mode);
			const mark = s.stub.requests.length;
			const a = await tool(s, 'list_conflicts', { limit: 100 });
			const { items, next } = page(a);
			const asked = s.stub.requests.slice(mark).filter(r => r.method === 'GET' && r.path === '/notes');
			const all = texts(a).join('\n');
			expect({
				isError: isError(a), ids: ids(items), keys: [...new Set(items.map(i => keysOf(i).join(',')))], next,
				originals: Object.fromEntries(items.map(i => [String(i.id), i.conflict_original_id])),
				noBody: !all.includes('nst losing text'),
				asked: asked.length > 0 && asked.every(r => r.query.include_conflicts === '1' && !String(r.query.fields ?? '').split(',').includes('body') && String(r.query.fields ?? '') !== ''),
			}).toEqual({
				isError: false, ids: [c1, c2, c3].sort(), keys: [conflictItemKeys.join(',')], next: null,
				originals: { [c1]: nA, [c2]: nB, [c3]: nB }, noBody: true, asked: true,
			});
		});

		test(`cf02 (${mode}) I16 paging: limit 2 gives the three copies on two pages; a bad cursor is refused`, async () => {
			s = await start(mode);
			const first = page(await tool(s, 'list_conflicts', { limit: 2 }));
			const second = typeof first.next === 'string' ? page(await tool(s, 'list_conflicts', { limit: 2, cursor: first.next })) : { items: [], next: '(no cursor)' };
			const bad = refusedWith(await tool(s, 'list_conflicts', { cursor: 'nst-not-a-cursor' }));
			expect({ sizes: [first.items.length, second.items.length], ids: ids([...first.items, ...second.items]), last: second.next, bad })
				.toEqual({ sizes: [2, 1], ids: [c1, c2, c3].sort(), last: null, bad: { isError: true, text: [invalidCursorText('list_conflicts')] } });
		});

		test(`cf03 (${mode}) NEG with no conflict copy the list is empty`, async () => {
			s = await start(mode);
			for (const id of [c1, c2, c3, cT]) s.stub.notes.delete(id);
			const a = await tool(s, 'list_conflicts');
			expect({ isError: isError(a), page: page(a) }).toEqual({ isError: false, page: { items: [], next: null } });
		});

		test(`cf04 (${mode}) M4-AC23 read_note on a conflict copy returns the losing text; control: an ordinary note is unchanged`, async () => {
			s = await start(mode);
			const mark = s.stub.requests.length;
			const copy = await tool(s, 'read_note', { id: c1 });
			const copyForwards = forwardedCalls(s, mark);
			const mark2 = s.stub.requests.length;
			const ordinary = await tool(s, 'read_note', { id: nA });
			expect({
				copy: { isError: isError(copy), id: firstJson(copy).id, body: firstJson(copy).body, forwarded: copyForwards },
				ordinaryForwarded: forwardedCalls(s, mark2),
			}).toEqual({
				copy: { isError: false, id: c1, body: losingText, forwarded: [] },
				ordinaryForwarded: mode === 'passthrough' ? ['read_note'] : [],
			});
			if (mode === 'fallback') expect(firstJson(ordinary).body).toBe('hello');
		});

		test(`cf05 (${mode}) M4-AC23 delete_note on a conflict copy trashes it; list_conflicts drops it, list_trash shows it; control unchanged`, async () => {
			s = await start(mode);
			const mark = s.stub.requests.length;
			const del = await tool(s, 'delete_note', { id: c1 });
			const deletes = s.stub.requests.slice(mark).filter(r => r.method === 'DELETE').map(r => ({ path: r.path, permanent: r.query.permanent ?? null }));
			const forwarded = forwardedCalls(s, mark);
			const conflicts = ids(page(await tool(s, 'list_conflicts', { limit: 100 })).items);
			const trash = ids(page(await tool(s, 'list_trash', { limit: 100 })).items);
			const mark2 = s.stub.requests.length;
			await tool(s, 'delete_note', { id: nB });
			expect({
				isError: isError(del), deletes, forwarded, trashed: Number(s.stub.notes.get(c1)?.deleted_time ?? 0) > 0, kept: s.stub.notes.has(c1),
				listedAsConflict: conflicts.includes(c1), inTrash: trash.includes(c1), ordinaryForwarded: forwardedCalls(s, mark2),
			}).toEqual({
				isError: false, deletes: [{ path: `/notes/${c1}`, permanent: null }], forwarded: [], trashed: true, kept: true,
				listedAsConflict: false, inTrash: true, ordinaryForwarded: mode === 'passthrough' ? ['delete_note'] : [],
			});
		});

		test(`ri01 (${mode}) F-S2-3 M4-AC22 read_image on an encrypted resource: A10 §3's Attachment text, no file read; control: a PNG is read`, async () => {
			s = await start(mode);
			const mark = s.stub.requests.length;
			const enc = await tool(s, 'read_image', { id: resEnc });
			const after = {
				...refusedWith(enc),
				fileReads: s.stub.requests.slice(mark).filter(r => r.path.endsWith('/file')).length,
				forwarded: forwardedCalls(s, mark),
			};
			const mark2 = s.stub.requests.length;
			const ok = await tool(s, 'read_image', { id: resPng });
			const image = (ok.result?.content ?? []).find(c => c.type === 'image');
			expect({ after, control: mode === 'fallback' ? { isError: isError(ok), data: image?.data } : { forwarded: forwardedCalls(s, mark2) } }).toEqual({
				after: { isError: true, text: [encryptedText('Attachment', resEnc)], fileReads: 0, forwarded: [] },
				control: mode === 'fallback' ? { isError: false, data: tinyPng.toString('base64') } : { forwarded: ['read_image'] },
			});
		});
	}
});
