// M4-AC22 at the unit layer (docs/test-plans/M4-S2.md; ADR-0003 A10 §3, O17 = A; ADR-0004 R-M4 §1). Both modes: the passthrough
// (after a capture) and the REST fallback. The stub Data API answers the pre-check GET /notes/:id?fields=id,encryption_applied.
//   eg01 read_note, update_note, delete_note and manage_tags on a note reading encryption_applied: 1 → isError with A10 §3's text
//        exactly; the tool is not run: no request to /mcp and no write request; the pre-check ran inside the call's one withApi.
//   eg02 a 404 at the pre-check runs the tool unchanged (passthrough: forwarded; fallback: upstream's `Note not found: <id>`).
//   eg03 NEG a decrypted note with an empty title and body (encryption_applied: 0) is read normally and the tool runs (the guard
//        keys on the flag, not on emptiness). Each tool has its own such note (D2: delete_note trashes its note).
//   eg04 list_notebooks with one notebook reading encryption_applied: 1 → upstream's result plus ONE more text item
//        `1 of the listed notebooks are still encrypted on this Notestead server; their titles show as empty.`; list_tags the same
//        with tags. Control: with none encrypted, no extra item.
import { afterEach, describe, expect, test } from '@jest/globals';
import { encryptedListText, encryptedText } from '../../support/m4s2Tools.ts';
import { mcpRequests, startS2, texts, tool, writeRequests } from './support.ts';
import type { S2UnderTest } from './support.ts';

const encryptedId = 'e0000000000000000000000000000001';
const plainId = 'e0000000000000000000000000000002';
const missingId = 'e0000000000000000000000000000009';

const modes: [string, boolean][] = [['passthrough', true], ['fallback', false]];

describe('M4-S2 M4-AC22 encrypted-item guard (unit, stub Data API)', () => {
	let s: S2UnderTest | undefined;
	afterEach(async () => {
		await s?.close();
		s = undefined;
	});

	const start = async (passthrough: boolean): Promise<S2UnderTest> => {
		const u = await startS2({ passthrough });
		if (passthrough) expect(await u.capture()).toBe(true);
		u.stub.folders.set('f0000000000000000000000000000001', { id: 'f0000000000000000000000000000001', title: 'Plain notebook', parent_id: '', encryption_applied: 0 });
		u.stub.notes.set(encryptedId, { id: encryptedId, title: '', body: '', parent_id: 'f0000000000000000000000000000001', encryption_applied: 1 });
		u.stub.notes.set(plainId, { id: plainId, title: '', body: '', parent_id: 'f0000000000000000000000000000001', encryption_applied: 0 });
		return u;
	};
	const byId: [string, Record<string, unknown>][] = [
		['read_note', { id: encryptedId }], ['update_note', { id: encryptedId, title: 'x' }], ['delete_note', { id: encryptedId }], ['manage_tags', { note_id: encryptedId, add: ['t'] }],
	];
	const withId = (args: Record<string, unknown>, id: string): Record<string, unknown> => Object.fromEntries(Object.entries(args).map(([k, v]) => [k, v === encryptedId ? id : v]));

	for (const [mode, passthrough] of modes) {
		test(`eg01 (${mode}) the four id tools on an encrypted note → A10 §3's isError text; no /mcp call, no write; the pre-check inside the one withApi call`, async () => {
			s = await start(passthrough);
			const out: Record<string, unknown>[] = [];
			for (const [name, args] of byId) {
				const before = { calls: s.calls.length, mcp: mcpRequests(s.stub).length, writes: writeRequests(s.stub).length, all: s.stub.requests.length };
				const a = await tool(s, name, args);
				const sent = s.stub.requests.slice(before.all);
				out.push({
					name, isError: a.result?.isError, text: texts(a),
					mcp: mcpRequests(s.stub).length - before.mcp, writes: writeRequests(s.stub).length - before.writes, withApi: s.calls.length - before.calls,
					precheck: sent.some(r => r.method === 'GET' && r.path === `/notes/${encryptedId}` && (r.query.fields ?? '').split(',').includes('encryption_applied')),
				});
			}
			expect(out).toEqual(byId.map(([name]) => ({ name, isError: true, text: [encryptedText('Note', encryptedId)], mcp: 0, writes: 0, withApi: 1, precheck: true })));
		});

		test(`eg02 (${mode}) a 404 at the pre-check runs the tool unchanged`, async () => {
			s = await start(passthrough);
			const before = mcpRequests(s.stub).length;
			const a = await tool(s, 'read_note', { id: missingId });
			if (passthrough) expect({ forwarded: mcpRequests(s.stub).length - before, isError: a.result?.isError === true }).toEqual({ forwarded: 1, isError: false });
			else expect({ isError: a.result?.isError, text: texts(a) }).toEqual({ isError: true, text: [`Note not found: ${missingId}`] });
		});

		test(`eg03 (${mode}) NEG a decrypted note with an empty title and body runs the tool (the guard keys on the flag)`, async () => {
			s = await start(passthrough);
			const out: Record<string, unknown>[] = [];
			// D2: each tool gets its own decrypted, empty note, so delete_note's trashing never reaches the next tool.
			for (const [i, [name, args]] of byId.entries()) {
				const own = `e00000000000000000000000000001${String(i).padStart(2, '0')}`;
				s.stub.notes.set(own, { id: own, title: '', body: '', parent_id: 'f0000000000000000000000000000001', encryption_applied: 0 });
				const before = { mcp: mcpRequests(s.stub).length, writes: writeRequests(s.stub).length };
				const a = await tool(s, name, withId(args, own));
				const ran = passthrough ? mcpRequests(s.stub).length - before.mcp === 1 : name === 'read_note' ? a.result?.isError !== true : writeRequests(s.stub).length - before.writes >= 1;
				out.push({ name, ran, encryptedText: texts(a).some(t => t.includes('is still encrypted')) });
			}
			expect(out).toEqual(byId.map(([name]) => ({ name, ran: true, encryptedText: false })));
		});

		test(`eg04 (${mode}) lists carry one extra text item per N >= 1 encrypted items; control: none, no extra item`, async () => {
			s = await start(passthrough);
			const plainNotebooks = texts(await tool(s, 'list_notebooks'));
			s.stub.folders.set('f0000000000000000000000000000002', { id: 'f0000000000000000000000000000002', title: '', parent_id: '', encryption_applied: 1 });
			const withEncrypted = texts(await tool(s, 'list_notebooks'));
			s.stub.tags.set('a1000000000000000000000000000001', { id: 'a1000000000000000000000000000001', title: 'plain', encryption_applied: 0 });
			// Both tags have a note: upstream lists only tags with notes (allWithNotes).
			s.stub.tagNotes.set('a1000000000000000000000000000001', new Set([plainId]));
			s.stub.tagNotes.set('a1000000000000000000000000000002', new Set([plainId]));
			const plainTags = texts(await tool(s, 'list_tags'));
			s.stub.tags.set('a1000000000000000000000000000002', { id: 'a1000000000000000000000000000002', title: '', encryption_applied: 1 });
			const tagsWithEncrypted = texts(await tool(s, 'list_tags'));
			expect({
				plainNotebooks: plainNotebooks.length, notebooksExtra: withEncrypted.slice(plainNotebooks.length),
				plainTags: plainTags.length, tagsExtra: tagsWithEncrypted.slice(plainTags.length),
				noExtraWhenPlain: [...plainNotebooks, ...plainTags].some(t => t.includes('are still encrypted')),
			}).toEqual({ plainNotebooks: 1, notebooksExtra: [encryptedListText(1, 'notebooks')], plainTags: 1, tagsExtra: [encryptedListText(1, 'tags')], noExtraWhenPlain: false });
		});
	}
});
