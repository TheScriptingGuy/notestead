// M4-AC4's REST fallback at the unit layer (docs/test-plans/M4-S2.md; ADR-0004 Decision 2, R-M4 §1, §6; CLAUDE.md security rules).
// The S2 registry with passthrough off (createMcpServer({ passthrough: false })), against the stub Data API.
//   fb01 SECURITY create_note never reaches POST /notes with a body: the POST's JSON keys are a subset of {title, parent_id,
//        is_todo} (no body, body_html, image_data_url, base_url), then ONE PUT /notes/:id carries the body; both ASCII-only
//        (M4-AC19); one withApi call. The body holds an image (a resource since M4-S7, which refuses file: targets) and is sent only by PUT.
//   fb02 every tool runs in ONE withApi call with { write }, { search } and { resource } (read_image, R-S2 §8) per the tool table,
//        and never calls /mcp.
//   fb03 results have upstream's shapes (the JSON object upstream's handler returns, as text): create_note {id, title,
//        notebook_id}; create_notebook {id, title, parent_id}; delete_note {id, trashed: true}; read_note's key set.
//   fb04 a missing note gives upstream's text exactly: `Note not found: <id>` (isError), for read_note, update_note, delete_note
//        and manage_tags.
//   fb05 update_note's `append` concatenates with no separator (the S4 quirk upstream has); `body` replaces.
//   fb06 delete_note moves to the trash: DELETE /notes/:id without `permanent`.
//   fb07 (R-S2 §9) the CLI's error body never reaches a tool result: every REST answer is a 500 whose JSON `error` carries a marker
//        (and, for read_note, a 404 whose body carries one): each tool's result is isError and holds no marker; the 404 still gives
//        the fallback's own `Note not found: <id>`.
import { afterEach, describe, expect, test } from '@jest/globals';
import { expectedOptions, seenOptions, toolTable } from '../../support/m4s2Tools.ts';
import { mcpRequests, startS2, texts, tool, writeRequests } from './support.ts';
import type { S2UnderTest } from './support.ts';

const isAscii = (s: string): boolean => [...Buffer.from(s, 'utf8')].every(b => b < 0x80);
const parse = (text: string | undefined): Record<string, unknown> => {
	try {
		return JSON.parse(text ?? '') as Record<string, unknown>;
	} catch {
		return { notJson: text };
	}
};

describe('M4-S2 REST fallback (unit, stub Data API, passthrough off)', () => {
	let s: S2UnderTest | undefined;
	afterEach(async () => {
		await s?.close();
		s = undefined;
	});

	const seedFolder = (u: S2UnderTest): string => {
		const id = 'f0000000000000000000000000000001';
		u.stub.folders.set(id, { id, title: 'Stub notebook', parent_id: '' });
		return id;
	};
	const seedNote = (u: S2UnderTest, body = 'old body'): string => {
		const id = 'a0000000000000000000000000000001';
		u.stub.notes.set(id, { id, title: 'Stub note', body, parent_id: 'f0000000000000000000000000000001', encryption_applied: 0 });
		return id;
	};

	test('fb01 SECURITY create_note: POST /notes holds metadata only, then one PUT /notes/:id carries the body; ASCII-only; one withApi call', async () => {
		s = await startS2({ passthrough: false });
		const folder = seedFolder(s);
		// M4-S7 (docs/test-plans/M4-S7.md, I1): the body was `![x](file:///…/database.sqlite)`, which the sanitizer now refuses before any
		// request; the rule checked here (POST metadata only, the body by PUT) is the same for every accepted body, so a resource image is used.
		const body = 'Grüße ![x](:/0123456789abcdef0123456789abcdef) 中文 😀';
		const callsBefore = s.calls.length;
		const a = await tool(s, 'create_note', { title: 'fb01 note', body, notebook_id: folder });
		const writes = writeRequests(s.stub);
		const post = writes.find(r => r.method === 'POST' && r.path === '/notes');
		const postKeys = Object.keys((post?.json ?? {}) as Record<string, unknown>).sort();
		const puts = writes.filter(r => r.method === 'PUT' && r.path.startsWith('/notes/'));
		expect({
			isError: a.result?.isError === true,
			postKeysAllowed: postKeys.every(k => ['title', 'parent_id', 'is_todo'].includes(k)),
			forbidden: postKeys.filter(k => ['body', 'body_html', 'image_data_url', 'base_url'].includes(k)),
			puts: puts.length,
			putBody: (puts[0]?.json as { body?: string } | undefined)?.body,
			ascii: writes.every(r => isAscii(r.body)),
			order: writes.map(r => `${r.method} ${r.path.startsWith('/notes/') ? '/notes/:id' : r.path}`),
			withApi: s.calls.length - callsBefore,
			mcp: mcpRequests(s.stub).length,
		}).toEqual({ isError: false, postKeysAllowed: true, forbidden: [], puts: 1, putBody: body, ascii: true, order: ['POST /notes', 'PUT /notes/:id'], withApi: 1, mcp: 0 });
	});

	test('fb02 every tool runs in one withApi call with the table\'s { write }, { search } and { resource }, and never calls /mcp', async () => {
		s = await startS2({ passthrough: false });
		const folder = seedFolder(s);
		const note = seedNote(s);
		const args: Record<string, Record<string, unknown>> = {
			search_notes: { query: 'stub' }, read_note: { id: note }, read_image: { id: 'b0000000000000000000000000000001' }, list_notebooks: {}, list_tags: {},
			create_note: { title: 'fb02', notebook_id: folder }, update_note: { id: note, append: 'x' }, delete_note: { id: note }, manage_tags: { note_id: note, add: ['t'] }, create_notebook: { title: 'fb02 nb' },
		};
		const rows: Record<string, unknown>[] = [];
		for (const row of toolTable) {
			const before = s.calls.length;
			await tool(s, row.name, args[row.name]);
			rows.push({ name: row.name, withApi: s.calls.slice(before).map(c => seenOptions(c.options)) });
		}
		expect(rows).toEqual(toolTable.map(row => ({ name: row.name, withApi: [expectedOptions(row, args[row.name])] })));
		expect(mcpRequests(s.stub)).toEqual([]);
	});

	test('fb03 results have upstream\'s shapes: create_note, create_notebook, delete_note, read_note', async () => {
		s = await startS2({ passthrough: false });
		const folder = seedFolder(s);
		const created = parse(texts(await tool(s, 'create_note', { title: 'fb03', notebook_id: folder }))[0]);
		const nb = parse(texts(await tool(s, 'create_notebook', { title: 'fb03 nb' }))[0]);
		const note = seedNote(s);
		const read = parse(texts(await tool(s, 'read_note', { id: note }))[0]);
		const deleted = parse(texts(await tool(s, 'delete_note', { id: note }))[0]);
		expect({
			created: Object.keys(created).sort(), createdTitle: created.title, createdNotebook: created.notebook_id,
			nb: Object.keys(nb).sort(), nbParent: nb.parent_id,
			read: Object.keys(read).sort(),
			deleted,
		}).toEqual({
			created: ['id', 'notebook_id', 'title'], createdTitle: 'fb03', createdNotebook: folder,
			nb: ['id', 'parent_id', 'title'], nbParent: null,
			read: ['body', 'body_length', 'body_offset', 'body_returned_chars', 'created_time', 'has_more', 'id', 'is_todo', 'notebook_id', 'notebook_title', 'tags', 'title', 'todo_completed', 'updated_time'],
			deleted: { id: note, trashed: true },
		});
	});

	test('fb04 a missing note gives upstream\'s exact text `Note not found: <id>` for read_note, update_note, delete_note and manage_tags', async () => {
		s = await startS2({ passthrough: false });
		const missing = 'c0000000000000000000000000000009';
		const out: Record<string, unknown>[] = [];
		for (const [name, args] of [['read_note', { id: missing }], ['update_note', { id: missing, title: 'x' }], ['delete_note', { id: missing }], ['manage_tags', { note_id: missing, add: ['t'] }]] as [string, Record<string, unknown>][]) {
			const a = await tool(s, name, args);
			out.push({ name, isError: a.result?.isError, text: texts(a) });
		}
		expect(out).toEqual(['read_note', 'update_note', 'delete_note', 'manage_tags'].map(name => ({ name, isError: true, text: [`Note not found: ${missing}`] })));
		expect(writeRequests(s.stub)).toEqual([]);
	});

	test('fb05 update_note: append concatenates without a separator; body replaces', async () => {
		s = await startS2({ passthrough: false });
		seedFolder(s);
		const note = seedNote(s, 'seedword1');
		await tool(s, 'update_note', { id: note, append: 'appended-by-mcp' });
		const afterAppend = s.stub.notes.get(note)?.body;
		await tool(s, 'update_note', { id: note, body: 'replaced' });
		expect({ afterAppend, afterBody: s.stub.notes.get(note)?.body }).toEqual({ afterAppend: 'seedword1appended-by-mcp', afterBody: 'replaced' });
	});

	test('fb06 delete_note moves the note to the trash: DELETE /notes/:id without permanent', async () => {
		s = await startS2({ passthrough: false });
		seedFolder(s);
		const note = seedNote(s);
		await tool(s, 'delete_note', { id: note });
		const deletes = writeRequests(s.stub).filter(r => r.method === 'DELETE');
		expect(deletes.map(r => ({ path: r.path, permanent: r.query.permanent ?? null }))).toEqual([{ path: `/notes/${note}`, permanent: null }]);
	});

	test('fb07 (R-S2 §9) a CLI 500 or 404 body with a marker never appears in a fallback result; the 404 gives the fallback\'s own text', async () => {
		s = await startS2({ passthrough: false });
		const note = 'a0000000000000000000000000000007';
		const args: Record<string, Record<string, unknown>> = {
			search_notes: { query: 'x' }, read_note: { id: note }, read_image: { id: 'b0000000000000000000000000000007' }, list_notebooks: {}, list_tags: {},
			create_note: { title: 'fb07', notebook_id: 'f0000000000000000000000000000007' }, update_note: { id: note, title: 'x' }, delete_note: { id: note }, manage_tags: { note_id: note, add: ['t'] }, create_notebook: { title: 'fb07' },
		};
		s.stub.set({ restAnswer: { status: 500, body: '{"error":"Error: SQLITE_ERROR at /data/profile/database.sqlite nstcli500marker"}' } });
		const out: Record<string, unknown>[] = [];
		for (const row of toolTable) {
			const a = await tool(s, row.name, args[row.name]);
			out.push({ name: row.name, isError: a.result?.isError === true, leaked: a.raw.includes('nstcli500marker') || a.raw.includes('SQLITE') });
		}
		s.stub.set({ restAnswer: { status: 404, body: '{"error":"Not Found nstcli404marker"}' } });
		const missing = await tool(s, 'read_note', { id: note });
		// Control: the stub really answered with the marker (the calls reached REST).
		expect(s.stub.requests.filter(r => r.path !== '/mcp').length).toBeGreaterThan(0);
		expect({ out, missing: { isError: missing.result?.isError, text: texts(missing), leaked: missing.raw.includes('nstcli404marker') } }).toEqual({
			out: toolTable.map(row => ({ name: row.name, isError: true, leaked: false })),
			missing: { isError: true, text: [`Note not found: ${note}`], leaked: false },
		});
	});
});
