// M4-AC24 in process (docs/test-plans/M4-S7.md, RED2; ADR-0004 R-S7 §2): the rule holds on every path where a tool makes several write
// requests, the in-process REST fallback included. There one tool call is one withApi call, so the case comes from a CLI 500; `<text>`
// is then `Internal error` (R-M4 §2: the CLI's own text is never relayed). The S2 registry, passthrough off, against the stub.
//   hm01 create_note: POST /notes made the note, the PUT answers 500 → exactly `Note <id> was created with its title, but its body was not
//        saved: Internal error. Call update_note with id <id> to set the body.`; the note is kept (no DELETE); no CLI text relayed.
//   hm02 NEG: a 500 on the POST itself (nothing made) is `Internal error`, as before; no note exists.
//   hm03 manage_tags: one tag attached, then a 500 creating the next → exactly `Tags hm03a were changed on note <id>; hm03b were not:
//        Internal error. Call manage_tags again for the rest.`
//   hm04 (VERIFY, follow-up (a)) manage_tags with one new tag: POST /tags created it, then attaching it answers 500. A write succeeded (the
//        tag exists), so by M4-AC24 the result must not say "Nothing was changed"; it is isError and names the tag. The exact text is the
//        architect's (Q5 in the plan); the row checks the rule only.
import { afterEach, describe, expect, test } from '@jest/globals';
import { startS2, texts, tool } from '../m4-s2/support.ts';
import type { S2UnderTest } from '../m4-s2/support.ts';

const folder = 'f0000000000000000000000000000091';
const note = 'a0000000000000000000000000000091';
const cli500 = { status: 500, body: '{"error":"SQLITE_BUSY nstcli500marker"}' };

describe('M4-AC24 a partial success is never "Nothing was changed" (unit, in-process fallback)', () => {
	let s: S2UnderTest | undefined;
	afterEach(async () => {
		await s?.close();
		s = undefined;
	});
	const start = async (answer: (r: { method: string; path: string }) => boolean): Promise<S2UnderTest> => {
		const u = await startS2({ passthrough: false, stub: { restAnswerFor: r => (answer(r) ? cli500 : undefined) } });
		u.stub.folders.set(folder, { id: folder, title: 'hm notebook', parent_id: '', encryption_applied: 0 });
		u.stub.notes.set(note, { id: note, title: 'hm note', body: 'hm body', parent_id: folder, encryption_applied: 0 });
		return u;
	};

	test('hm01 create_note: a 500 on the PUT after the note was made → R-S7 §2\'s text with Internal error; the note is kept', async () => {
		s = await start(r => r.method === 'PUT' && r.path.startsWith('/notes/'));
		const a = await tool(s, 'create_note', { title: 'hm01 half-made', body: 'hm01 body', notebook_id: folder });
		const made = [...s.stub.notes.values()].filter(n => n.title === 'hm01 half-made');
		const id = String(made[0]?.id);
		expect({ made: made.length, isError: a.result?.isError === true, text: texts(a), leaked: a.raw.includes('nstcli500marker'), deletes: s.stub.requests.filter(r => r.method === 'DELETE').length })
			.toEqual({ made: 1, isError: true, text: [`Note ${id} was created with its title, but its body was not saved: Internal error. Call update_note with id ${id} to set the body.`], leaked: false, deletes: 0 });
	});

	test('hm02 NEG a 500 on the POST itself (nothing made) is "Internal error"; no note exists', async () => {
		s = await start(r => r.method === 'POST' && r.path === '/notes');
		const a = await tool(s, 'create_note', { title: 'hm02 never made', body: 'hm02 body', notebook_id: folder });
		expect({ isError: a.result?.isError === true, text: texts(a), made: [...s.stub.notes.values()].filter(n => n.title === 'hm02 never made').length })
			.toEqual({ isError: true, text: ['Internal error'], made: 0 });
	});

	test('hm03 manage_tags: one tag attached, then a 500 creating the next → R-S7 §2\'s text naming both sides', async () => {
		const tagA = 'b0000000000000000000000000000091';
		s = await start(r => r.method === 'POST' && r.path === '/tags');
		s.stub.tags.set(tagA, { id: tagA, title: 'hm03a' });
		const a = await tool(s, 'manage_tags', { note_id: note, add: ['hm03a', 'hm03b'] });
		expect(s.stub.tagNotes.get(tagA)?.has(note)).toBe(true);
		expect({ isError: a.result?.isError === true, text: texts(a) })
			.toEqual({ isError: true, text: [`Tags hm03a were changed on note ${note}; hm03b were not: Internal error. Call manage_tags again for the rest.`] });
	});

	test('hm04 manage_tags: the new tag was created, then attaching it fails → not "Nothing was changed"; the tag is named', async () => {
		s = await start(r => r.method === 'POST' && /^\/tags\/[0-9a-f]{32}\/notes$/.test(r.path));
		const a = await tool(s, 'manage_tags', { note_id: note, add: ['hm04new'] });
		const created = [...s.stub.tags.values()].filter(t => t.title === 'hm04new');
		const text = texts(a).join('\n');
		expect(created.length).toBe(1);
		expect({ isError: a.result?.isError === true, nothingChanged: /nothing was changed/i.test(text), namesTag: text.includes('hm04new'), leaked: a.raw.includes('nstcli500marker') })
			.toEqual({ isError: true, nothingChanged: false, namesTag: true, leaked: false });
	});
});
