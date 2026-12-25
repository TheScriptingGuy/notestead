// M4-AC24 for create_todo (docs/test-plans/M4-S3.md; ADR-0004 R-S7 §2: "create_todo (M4-S3), when the note exists but a later step
// failed: the same text, naming what didn't happen (`its due date`, `its tags`)"; R-S7 §6 for a tag created but not attached). The S2
// registry against the stub with a CLI 500 on one route (in-process), and the stdio bin against the stub with the gateway's 503 (stdio).
// The due date travels in the POST's metadata (ADR-0008), so the steps that can fail after the note exists are the body's PUT and the tags.
//   ht01 the PUT of the body answers 500 after the POST made the note → exactly create_note's text (QA's I7) with `Internal error`; the
//        note is kept (no DELETE) as a to-do with its due date.
//   ht02 attaching a tag answers 500 after the note (and its body) were saved → isError; not "Nothing was changed"; the text names the note
//        id, the tag and manage_tags; the note is kept with its body. The exact text is Q2's (the architect's).
//   ht03 NEG a 500 on the POST itself (nothing made) → `Internal error`; no note exists.
//   fs-t1 (stdio) the gateway's 503 on the body's PUT → create_note's text with the gateway's own text; the note is kept.
//   st-t1 (stdio) create_todo is served over stdio; NOTESTEAD_TIMEZONE=Asia/Kolkata resolves 09:00 to 03:30 UTC. NEG: MCP_TIMEZONE alone is
//        not read (09:00 then resolves to something else).
import { afterEach, describe, expect, jest, test } from '@jest/globals';
import { bodyNotSavedText } from '../../support/m4s3TodoTools.ts';
import { startS2, startStub, texts, tool } from '../m4-s2/support.ts';
import type { S2UnderTest, Stub } from '../m4-s2/support.ts';
import { stdioCall, stdioSession, stdioTexts } from '../m4-s7/support.ts';

jest.setTimeout(120_000);

const folder = 'f3000000000000000000000000000011';
const cli500 = { status: 500, body: JSON.stringify({ error: 'nstcli500marker SQLITE_BUSY' }) };
const busy = 'The gateway is busy with other large requests; retry in 5 s';
const busyAnswer = { status: 503, body: JSON.stringify({ error: busy }), headers: { 'Retry-After': '5' } };
const future = '2099-01-15T09:00';
const futureAms = Date.UTC(2099, 0, 15, 8, 0);

describe('M4-AC24 create_todo\'s partial success (unit, in-process fallback and stdio)', () => {
	let s: S2UnderTest | undefined;
	let stub: Stub | undefined;
	afterEach(async () => {
		await s?.close();
		s = undefined;
		await stub?.close();
		stub = undefined;
	});
	const start = async (fails: (r: { method: string; path: string }) => boolean): Promise<S2UnderTest> => {
		const u = await startS2({ passthrough: false, timezone: 'Europe/Amsterdam', stub: { restAnswerFor: r => (fails(r) ? cli500 : undefined) } });
		u.stub.folders.set(folder, { id: folder, title: 'ht notebook', parent_id: '', encryption_applied: 0 });
		return u;
	};
	const made = (st: Stub, title: string): Record<string, unknown>[] => [...st.notes.values()].filter(n => n.title === title) as unknown as Record<string, unknown>[];

	test('ht01 a 500 on the body\'s PUT after the note was made → create_note\'s text with Internal error; the to-do is kept with its due date', async () => {
		s = await start(r => r.method === 'PUT' && r.path.startsWith('/notes/'));
		const a = await tool(s, 'create_todo', { title: 'ht01 half-made', body: 'ht01 body', notebook_id: folder, due: future });
		const notes = made(s.stub, 'ht01 half-made');
		const id = String(notes[0]?.id);
		expect({
			made: notes.length, is_todo: Number(notes[0]?.is_todo ?? 0), todo_due: Number(notes[0]?.todo_due ?? 0),
			isError: a.result?.isError === true, text: texts(a), leaked: a.raw.includes('nstcli500marker'), deletes: s.stub.requests.filter(r => r.method === 'DELETE').length,
		}).toEqual({ made: 1, is_todo: 1, todo_due: futureAms, isError: true, text: [bodyNotSavedText(id, 'Internal error')], leaked: false, deletes: 0 });
	});

	test('ht02 a 500 attaching a tag after the note was saved → isError naming the note, the tag and manage_tags; not "Nothing was changed"; kept', async () => {
		s = await start(r => r.method === 'POST' && /^\/tags\/[0-9a-f]{32}\/notes$/.test(r.path));
		const a = await tool(s, 'create_todo', { title: 'ht02 half-made', body: 'ht02 body', notebook_id: folder, due: future, tags: ['ht02tag'] });
		const notes = made(s.stub, 'ht02 half-made');
		const id = String(notes[0]?.id);
		const text = texts(a).join('\n');
		expect({
			made: notes.length, body: notes[0]?.body, isError: a.result?.isError === true,
			nothingChanged: /nothing was changed/i.test(text), namesNote: text.includes(id), namesTag: text.includes('ht02tag'), namesTool: text.includes('manage_tags'),
			leaked: a.raw.includes('nstcli500marker'), deletes: s.stub.requests.filter(r => r.method === 'DELETE').length,
		}).toEqual({ made: 1, body: 'ht02 body', isError: true, nothingChanged: false, namesNote: true, namesTag: true, namesTool: true, leaked: false, deletes: 0 });
	});

	test('ht03 NEG a 500 on the POST itself (nothing made) → "Internal error"; no note exists', async () => {
		s = await start(r => r.method === 'POST' && r.path === '/notes');
		const a = await tool(s, 'create_todo', { title: 'ht03 never made', body: 'x', notebook_id: folder, due: future });
		expect({ isError: a.result?.isError === true, text: texts(a), made: made(s.stub, 'ht03 never made').length }).toEqual({ isError: true, text: ['Internal error'], made: 0 });
	});

	test('fs-t1 (stdio) the gateway\'s 503 on the body\'s PUT → create_note\'s text with the gateway\'s text; the to-do is kept', async () => {
		stub = await startStub({ upstream: 'up', restAnswerFor: r => (r.method === 'PUT' && r.path.startsWith('/notes/') ? busyAnswer : undefined) });
		stub.folders.set(folder, { id: folder, title: 'fs notebook', parent_id: '', encryption_applied: 0 });
		const [a] = await stdioSession(stub, [stdioCall('create_todo', { title: 'fs-t1 half-made', body: 'fs body', notebook_id: folder, due: future })], { NOTESTEAD_TIMEZONE: 'Europe/Amsterdam' });
		const notes = made(stub, 'fs-t1 half-made');
		const id = String(notes[0]?.id);
		expect({ made: notes.length, isError: a?.result?.isError === true, text: stdioTexts(a) }).toEqual({ made: 1, isError: true, text: bodyNotSavedText(id, busy) });
	});

	test('st-t1 (stdio) create_todo is served; NOTESTEAD_TIMEZONE=Asia/Kolkata is used; NEG MCP_TIMEZONE alone is not', async () => {
		const due = '2099-01-15T09:00';
		const kolkata = Date.UTC(2099, 0, 15, 3, 30);
		const run = async (env: Record<string, string>, title: string): Promise<{ isError: boolean; todo_due: number }> => {
			stub = await startStub({ upstream: 'up' });
			stub.folders.set(folder, { id: folder, title: 'st notebook', parent_id: '', encryption_applied: 0 });
			const [a] = await stdioSession(stub, [stdioCall('create_todo', { title, notebook_id: folder, due })], env);
			const n = made(stub, title)[0];
			const out = { isError: a?.result?.isError === true, todo_due: Number(n?.todo_due ?? 0) };
			await stub.close();
			stub = undefined;
			return out;
		};
		const own = await run({ NOTESTEAD_TIMEZONE: 'Asia/Kolkata' }, 'st-t1 own');
		const other = await run({ MCP_TIMEZONE: 'Asia/Kolkata' }, 'st-t1 other');
		expect({ own, otherServed: !other.isError && other.todo_due > 0, otherIsKolkata: other.todo_due === kolkata })
			.toEqual({ own: { isError: false, todo_due: kolkata }, otherServed: true, otherIsKolkata: false });
	});
});
