// M4-S7 over stdio (docs/test-plans/M4-S7.md): the bin of packages/mcp, spawned against the stub Data API (tests/unit/m4-s2/support.ts),
// which stands for desktop Joplin or the Notestead gateway (R-S1b §6).
//   st01 the sanitizer applies on stdio too (ADR-0008: "every body written through MCP"): create_note with a file: image → isError naming
//        the target; the stub saw no request at all. st01-neg: a safe body (resource image + https link) is created, its body by PUT.
//   fs01 F-S2-1 (STATUS M4-S2 carry-forward; lead M4-S2-r1 m4): the gateway answers the fallback create_note's PUT /notes/:id with its
//        503 (`{"error":"The gateway is busy …; retry in 5 s"}`) after POST /notes made the note. The result must not say
//        "Nothing was changed" (something was), and it names the created note's id, so the client can finish or remove it (Q2 for the
//        exact wording and whether the note is trashed; the row holds under either of the lead's two fixes).
//   fs02 control of fs01: the same 503 on the POST itself (nothing made) is still the R-S2 §5 text, exactly, with " Nothing was changed.";
//        no note exists.
//   fs03 F-S2-1's sibling (lead m4): manage_tags adds an existing tag, then the gateway answers 503 when the next tag is created: one tag
//        is attached (precondition), so the result must not say "Nothing was changed".
import { afterEach, describe, expect, jest, test } from '@jest/globals';
import { refusalText } from '../../support/m4s2Tools.ts';
import { startStub } from '../m4-s2/support.ts';
import type { Stub } from '../m4-s2/support.ts';
import { stdioCall, stdioSession, stdioTexts } from './support.ts';

jest.setTimeout(120_000);

const folder = 'f0000000000000000000000000000077';
const note = 'a0000000000000000000000000000077';
const busy = 'The gateway is busy with other large requests; retry in 5 s';
const busyAnswer = { status: 503, body: JSON.stringify({ error: busy }), headers: { 'Retry-After': '5' } };

describe('M4-S7 over stdio: the sanitizer and F-S2-1 (unit, the bin against the stub)', () => {
	let stub: Stub | undefined;
	afterEach(async () => {
		await stub?.close();
		stub = undefined;
	});
	const seed = (s: Stub): void => {
		s.folders.set(folder, { id: folder, title: 'st notebook', parent_id: '', encryption_applied: 0 });
		s.notes.set(note, { id: note, title: 'st note', body: 'st body', parent_id: folder, encryption_applied: 0 });
	};

	test('st01 a file: image body → isError naming the target; the stub saw no request', async () => {
		stub = await startStub({ upstream: 'up' });
		seed(stub);
		const [a] = await stdioSession(stub, [stdioCall('create_note', { title: 'st01', body: '![](file:///etc/st01)', notebook_id: folder })]);
		expect({ isError: a?.result?.isError === true, names: stdioTexts(a).includes('/etc/st01'), requests: stub.requests.map(r => `${r.method} ${r.path}`) })
			.toEqual({ isError: true, names: true, requests: [] });
	});

	test('st01-neg a safe body (resource image, https link) is created; its body goes by PUT', async () => {
		stub = await startStub({ upstream: 'up' });
		seed(stub);
		const body = '![x](:/0123456789abcdef0123456789abcdef) from [the site](https://example.com/st01)';
		const [a] = await stdioSession(stub, [stdioCall('create_note', { title: 'st01 neg', body, notebook_id: folder })]);
		const put = stub.requests.find(r => r.method === 'PUT' && r.path.startsWith('/notes/'));
		expect({ isError: a?.result?.isError === true, putBody: (put?.json as { body?: unknown } | undefined)?.body }).toEqual({ isError: false, putBody: body });
	});

	test('fs01 F-S2-1 a 503 on the PUT after POST /notes made the note: the result does not say "Nothing was changed" and names the note id', async () => {
		stub = await startStub({ upstream: 'up', restAnswerFor: r => (r.method === 'PUT' && r.path.startsWith('/notes/') ? busyAnswer : undefined) });
		seed(stub);
		const [a] = await stdioSession(stub, [stdioCall('create_note', { title: 'fs01 half-made', body: 'fs01 body', notebook_id: folder })]);
		const made = [...stub.notes.values()].filter(n => n.title === 'fs01 half-made');
		const text = stdioTexts(a);
		// Precondition: the POST made exactly one note (the case F-S2-1 is about), and the PUT was answered 503.
		expect({ made: made.length, put: stub.requests.some(r => r.method === 'PUT' && r.path === `/notes/${made[0]?.id ?? 'none'}`) }).toEqual({ made: 1, put: true });
		expect({ isError: a?.result?.isError === true, saysNothingChanged: /nothing was changed/i.test(text), namesId: text.includes(String(made[0]?.id)) })
			.toEqual({ isError: true, saysNothingChanged: false, namesId: true });
	});

	test('fs02 control: a 503 on the POST itself (nothing made) is exactly the gateway text plus " Nothing was changed."; no note exists', async () => {
		stub = await startStub({ upstream: 'up', restAnswerFor: r => (r.method === 'POST' && r.path === '/notes' ? busyAnswer : undefined) });
		seed(stub);
		const [a] = await stdioSession(stub, [stdioCall('create_note', { title: 'fs02 never made', body: 'fs02 body', notebook_id: folder })]);
		expect({ isError: a?.result?.isError === true, text: stdioTexts(a), made: [...stub.notes.values()].filter(n => n.title === 'fs02 never made').length })
			.toEqual({ isError: true, text: refusalText(busy), made: 0 });
	});

	test('fs03 manage_tags: one tag attached, then a 503 creating the next: the result does not say "Nothing was changed"', async () => {
		const tagA = 'b0000000000000000000000000000077';
		stub = await startStub({ upstream: 'up', restAnswerFor: r => (r.method === 'POST' && r.path === '/tags' ? busyAnswer : undefined) });
		seed(stub);
		stub.tags.set(tagA, { id: tagA, title: 'fs03a' });
		const [a] = await stdioSession(stub, [stdioCall('manage_tags', { note_id: note, add: ['fs03a', 'fs03b'] })]);
		// Precondition: the first tag really was attached before the 503.
		expect(stub.tagNotes.get(tagA)?.has(note)).toBe(true);
		expect({ isError: a?.result?.isError === true, saysNothingChanged: /nothing was changed/i.test(stdioTexts(a)) }).toEqual({ isError: true, saysNothingChanged: false });
	});
});
