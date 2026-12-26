// M4-S9 the audit log at the unit layer (docs/test-plans/M4-S9.md §Seams A1; M4-AC17 "The audit log records each write without content"; ADR-0008
// "Audit log: one line per write call with the tool, ids and result. No note content or arguments are logged."). The S2 registry under a real
// node:http server against the stub Data API (tests/unit/m4-s5/support.ts start, its seeded store), in both modes. The server's `log` is what the
// supervisor writes (its logger adds the ISO time; here the line is judged with a time prefixed, as the supervisor writes it).
//   au01-<mode>  every write tool called once with good arguments: one audit line each, the tool's name, result=ok, the 32-hex id arguments (and
//                the created id where the fallback returns one); no content (the call's marker) in any line.
//   au02-<mode>  refused and failed writes (delete_tag without MCP_ALLOW_PERMANENT_DELETE; a file: image body (create and update); delete_notebook permanent
//                without the flag; a notebook id that does not exist; a non-id note id): one line each, result refused or error, no content.
//   au03-<mode>  NEG read tools and the sync tools write no audit line; the access line of each call is written (the log is captured).
//   au04-<mode>  (RED2, R-S9 §4) a precheck refusal (a wrong type, a NUL, a 4097-character title, 51 tags, a built-in parent) writes one line
//                with result=refused, the id arguments in order, no content.
//   au05-fallback (RED2, R-S9 §4) an M4-AC24 partial success: create_note's PUT answers 500 after POST /notes made the note → result=partial,
//                ids = notebook_id then the created note; manage_tags with one tag attached, then a 500 → result=partial, ids = note_id.
//   au06-fallback (RED2, R-S9 §4) `Internal error` (a 500 on POST /notes, nothing made) → result=error.
//   au07-<mode>  (RED2, R-S9 §4) NEG not audited: a write refused 401 (a wrong bearer token), 429 (MCP_RATE_LIMIT_WRITES=1, the second
//                write), a malformed JSON-RPC request, an unknown tool name; only the one admitted write has a line.
//   au08-<mode>  (RED4, R-S9 addendum 3, F2) an undeclared 32-hex `id`/`*_id` argument is never in the audit line: update_note (lax: dropped,
//                result=ok, ids=the note), attach_file (strict: refused at step 0, ids=its declared note_id; without note_id ids=-),
//                update_note with a 4097-character title (refused at a later stage, ids=the note). The undeclared value appears in no line.
//   au09-<mode>  (RED4) control for au08: the same 32-hex value under a declared `*_id` (create_note.notebook_id, rename_notebook.notebook_id)
//                is in the line, in argument order, before the created id.
import { afterEach, describe, expect, test } from '@jest/globals';
import { call, startS2, texts, tool } from '../m4-s2/support.ts';
import type { S2UnderTest } from '../m4-s2/support.ts';
import { f1, firstJson, isError, modes, nA, nB, nTr1, resPng, start } from '../m4-s5/support.ts';
import { auditLines, auditProblems, builtIns, createdIdOf, marker, tinyPngBase64 } from '../../support/m4s9Hostile.ts';

const sync = { status: () => ({ state: 'serving' }), syncNow: async () => ({ state: 'done' }), nextSyncEta: () => null };
const timed = (lines: string[]): string[] => lines.map(l => `2026-12-26T00:00:00.000Z ${l}`);

interface Planned {
	name: string;
	args: Record<string, unknown>;
	write: boolean;
	want?: 'refused' | 'error';
}

type ListedTool = { name: string; inputSchema?: { properties?: Record<string, unknown>; additionalProperties?: unknown } };
const listed = async (s: S2UnderTest): Promise<ListedTool[]> => ((await call(s, 'tools/list')).result as { tools?: ListedTool[] } | undefined)?.tools ?? [];
// The served tools' declared top-level argument names (R-S9 addendum 3: the audit counts only these).
const declaredOf = async (s: S2UnderTest): Promise<Record<string, string[]>> => Object.fromEntries((await listed(s)).map(t => [t.name, Object.keys(t.inputSchema?.properties ?? {})]));
// The served tools whose schema refuses undeclared arguments (R-S9 addendum 2 step 0).
const strictOf = async (s: S2UnderTest): Promise<string[]> => (await listed(s)).filter(t => t.inputSchema?.additionalProperties === false).map(t => t.name);

const run = async (s: S2UnderTest, planned: Planned[], label: string, declared?: Record<string, string[]>): Promise<{ problems: string[]; errors: string[] }> => {
	const problems: string[] = [];
	const errors: string[] = [];
	for (const p of planned) {
		const mark = s.lines.length;
		const a = await tool(s, p.name, p.args);
		const ok = a.result !== undefined && !isError(a);
		const created = createdIdOf(p.name, firstJson(a));
		problems.push(...auditProblems(`${label} ${p.name}`, { tool: p.name, write: p.write, ok, args: p.args, ...(declared?.[p.name] ? { declared: declared[p.name] } : {}), ...(p.want ? { want: p.want } : {}), ...(created ? { createdId: created } : {}), content: [String(p.args.title ?? p.args.marker ?? '')].filter(x => x.startsWith('nstinj')) }, timed(s.lines.slice(mark))));
		errors.push(`${p.name}:${ok ? 'ok' : 'not-ok'}`);
	}
	return { problems, errors };
};

describe('M4-S9 the audit log (unit, stub Data API, both modes)', () => {
	let s: S2UnderTest | undefined;
	afterEach(async () => {
		await s?.close();
		s = undefined;
	});

	for (const mode of modes) {
		test(`au01-${mode} every write tool's successful call writes one audit line: tool, result=ok, ids; no content`, async () => {
			s = await start(mode, { sync });
			const m = marker('au01');
			const planned: Planned[] = [
				{ name: 'create_note', args: { title: m, notebook_id: f1 }, write: true },
				{ name: 'update_note', args: { id: nA, title: m }, write: true },
				{ name: 'create_notebook', args: { title: m, parent_id: f1 }, write: true },
				{ name: 'create_todo', args: { title: m, notebook_id: f1 }, write: true },
				{ name: 'rename_notebook', args: { notebook_id: f1, title: m }, write: true },
				{ name: 'attach_file', args: { note_id: nA, filename: 'a.png', mime: 'image/png', content_base64: tinyPngBase64 }, write: true },
				{ name: 'restore_from_trash', args: { id: nTr1 }, write: true },
				{ name: 'delete_note', args: { id: nB }, write: true },
			];
			const { problems, errors } = await run(s, planned, mode);
			expect({ errors, problems }).toEqual({ errors: planned.map(p => `${p.name}:ok`), problems: [] });
		});

		test(`au02-${mode} refused and failed writes each write one audit line with result refused or error, without content`, async () => {
			s = await start(mode, { sync });
			const m = marker('au02');
			const planned: Planned[] = [
				{ name: 'delete_tag', args: { tag_id: 'ab'.repeat(16), marker: m }, write: true },
				{ name: 'create_note', args: { title: m, body: '![](file:///data/profile/database.sqlite)', notebook_id: f1 }, write: true },
				{ name: 'delete_notebook', args: { notebook_id: f1, permanent: true, marker: m }, write: true },
				{ name: 'update_note', args: { id: nA, title: m, body: '<img src="file:///data/profile/database.sqlite">' }, write: true },
				{ name: 'rename_notebook', args: { notebook_id: 'ffffffffffffffffffffffffffff9999', title: m }, write: true },
				{ name: 'set_todo_completed', args: { note_id: `${m} not an id`, completed: true }, write: true },
			];
			const { problems, errors } = await run(s, planned, mode);
			expect({ errors, problems }).toEqual({ errors: planned.map(p => `${p.name}:not-ok`), problems: [] });
		});

		test(`au03-${mode} NEG read tools and the sync tools write no audit line; each call's access line is there`, async () => {
			s = await start(mode, { sync });
			const planned: Planned[] = [
				{ name: 'read_note', args: { id: nA }, write: false },
				{ name: 'list_notebooks', args: {}, write: false },
				{ name: 'read_image', args: { id: resPng }, write: false },
				{ name: 'list_trash', args: {}, write: false },
				{ name: 'list_all_tags', args: {}, write: false },
				{ name: 'sync_status', args: {}, write: false },
				{ name: 'sync_now', args: { wait: false }, write: false },
			];
			const mark = s.lines.length;
			const { problems } = await run(s, planned, mode);
			const access = s.lines.slice(mark).filter(l => l === 'MCP POST tools/call -> 200').length;
			expect({ problems, access }).toEqual({ problems: [], access: planned.length });
		});

		test(`au04-${mode} precheck refusals each write one audit line with result=refused, the ids in order, no content`, async () => {
			s = await start(mode, { sync });
			const m = marker('au04');
			const planned: Planned[] = [
				{ name: 'create_note', args: { title: { m }, notebook_id: f1 }, write: true, want: 'refused' },
				{ name: 'update_note', args: { id: nA, body: `${m}\u0000` }, write: true, want: 'refused' },
				{ name: 'rename_notebook', args: { notebook_id: f1, title: `${m}${'x'.repeat(4097)}` }, write: true, want: 'refused' },
				{ name: 'manage_tags', args: { note_id: nA, add: Array.from({ length: 51 }, (_, i) => `${m}${i}`) }, write: true, want: 'refused' },
				{ name: 'create_todo', args: { title: m, notebook_id: builtIns[1].id }, write: true, want: 'refused' },
				{ name: 'move_notebook', args: { notebook_id: f1, parent_id: builtIns[0].id, marker: m }, write: true, want: 'refused' },
			];
			const { problems, errors } = await run(s, planned, mode);
			expect({ errors, problems }).toEqual({ errors: planned.map(p => `${p.name}:not-ok`), problems: [] });
		});

		test(`au08-${mode} R-S9 addendum 3 (F2): an undeclared 32-hex id or *_id argument is never in the audit line, whatever the result`, async () => {
			s = await start(mode, { sync });
			const declared = await declaredOf(s);
			const strict = await strictOf(s);
			const m = marker('au08');
			// Preconditions: the undeclared names really are undeclared, and attach_file is a strict schema (update_note may be either: a strict one
			// refuses the call at step 0, a lax one drops the argument; the line has the note's id either way).
			expect({ update: declared.update_note?.includes('nst_other_id'), attachId: declared.attach_file?.includes('id'), attachFolder: declared.attach_file?.includes('folder_id'), attachStrict: strict.includes('attach_file') }).toEqual({ update: false, attachId: false, attachFolder: false, attachStrict: true });
			const updateStrict = strict.includes('update_note');
			const png = { filename: 'a.png', mime: 'image/png', content_base64: tinyPngBase64 };
			const planned: Planned[] = [
				{ name: 'update_note', args: { id: nA, title: m, nst_other_id: f1 }, write: true, ...(updateStrict ? { want: 'refused' as const } : {}) },
				{ name: 'attach_file', args: { note_id: nA, ...png, id: f1 }, write: true, want: 'refused' },
				{ name: 'attach_file', args: { ...png, folder_id: f1 }, write: true, want: 'refused' },
				{ name: 'update_note', args: { id: nA, title: `${m}${'x'.repeat(4097)}`, nst_other_id: f1 }, write: true, want: 'refused' },
			];
			const mark = s.lines.length;
			const { problems, errors } = await run(s, planned, `au08 ${mode}`, declared);
			const leaked = s.lines.slice(mark).filter(l => l.includes(f1));
			expect({ errors, problems, leaked }).toEqual({ errors: [`update_note:${updateStrict ? 'not-ok' : 'ok'}`, 'attach_file:not-ok', 'attach_file:not-ok', 'update_note:not-ok'], problems: [], leaked: [] });
		});

		test(`au09-${mode} control for au08: the same 32-hex value under a declared *_id is in the audit line`, async () => {
			s = await start(mode, { sync });
			const declared = await declaredOf(s);
			const m = marker('au09');
			expect({ create: declared.create_note?.includes('notebook_id'), rename: declared.rename_notebook?.includes('notebook_id') }).toEqual({ create: true, rename: true });
			const planned: Planned[] = [
				{ name: 'create_note', args: { title: m, notebook_id: f1 }, write: true },
				{ name: 'rename_notebook', args: { notebook_id: f1, title: m }, write: true },
			];
			const mark = s.lines.length;
			const { problems, errors } = await run(s, planned, `au09 ${mode}`, declared);
			const logged = auditLines(timed(s.lines.slice(mark))).lines.map(l => l.ids[0]);
			expect({ errors, problems, logged }).toEqual({ errors: ['create_note:ok', 'rename_notebook:ok'], problems: [], logged: [f1, f1] });
		});

		test(`au07-${mode} NEG not audited: 401, 429, a malformed JSON-RPC request, an unknown tool; the one admitted write has its line`, async () => {
			s = await start(mode, { sync, writesPerMinute: 1 });
			const m = marker('au07');
			const post = async (body: string, token = s?.token ?? ''): Promise<number> => (await fetch(s?.url ?? '', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', 'MCP-Protocol-Version': '2025-06-18', Authorization: `Bearer ${token}` },
				body,
			})).status;
			const rpc = (name: string, args: Record<string, unknown>): string => JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } });
			const statuses = {
				unauthorised: await post(rpc('create_note', { title: m, notebook_id: f1 }), 'a'.repeat(64)),
				admitted: await post(rpc('create_note', { title: m, notebook_id: f1 })),
				limited: await post(rpc('create_note', { title: m, notebook_id: f1 })),
				malformed: await post('{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":'),
				unknown: await post(rpc('create_notes', { title: m, notebook_id: f1 })),
			};
			const lines = auditLines(timed(s.lines));
			expect({ statuses: { unauthorised: statuses.unauthorised, admitted: statuses.admitted, limited: statuses.limited }, audit: lines.lines.map(l => `${l.tool} ${l.result}`), malformed: lines.malformed, content: s.lines.some(l => l.includes(m)) })
				.toEqual({ statuses: { unauthorised: 401, admitted: 200, limited: 429 }, audit: ['create_note ok'], malformed: 0, content: false });
		});
	}

	const startFallback500 = async (when: (r: { method: string; path: string }) => boolean): Promise<S2UnderTest> => {
		const u = await startS2({ passthrough: false, sync, stub: { restAnswerFor: r => (when(r) ? { status: 500, body: '{"error":"SQLITE_BUSY nstcli500marker"}' } : undefined) } });
		u.stub.folders.set(f1, { id: f1, title: 'au notebook', parent_id: '', encryption_applied: 0 });
		u.stub.notes.set(nA, { id: nA, title: 'au note', body: 'au body', parent_id: f1, encryption_applied: 0 });
		return u;
	};

	test('au05-fallback an M4-AC24 partial success writes result=partial with the ids in order, the created note last', async () => {
		const m = marker('au05');
		const problems: string[] = [];
		s = await startFallback500(r => r.method === 'PUT' && r.path.startsWith('/notes/'));
		let mark = s.lines.length;
		const a = await tool(s, 'create_note', { title: m, body: `${m} body`, notebook_id: f1 });
		const made = [...s.stub.notes.values()].find(n => n.title === m);
		// Precondition: the note was made and the answer is R-S7 §2's partial text.
		expect({ made: typeof made?.id, partial: texts(a).join('').includes('was created with its title, but its body was not saved') }).toEqual({ made: 'string', partial: true });
		problems.push(...auditProblems('au05 create_note', { tool: 'create_note', write: true, ok: false, partial: true, args: { notebook_id: f1 }, createdId: String(made?.id), content: [m] }, timed(s.lines.slice(mark))));
		await s.close();
		const tagA = 'b0000000000000000000000000000095';
		s = await startFallback500(r => r.method === 'POST' && r.path === '/tags');
		s.stub.tags.set(tagA, { id: tagA, title: `${m}a` });
		mark = s.lines.length;
		const b = await tool(s, 'manage_tags', { note_id: nA, add: [`${m}a`, `${m}b`] });
		expect({ attached: s.stub.tagNotes.get(tagA)?.has(nA), partial: /were changed on note/.test(texts(b).join('')) }).toEqual({ attached: true, partial: true });
		problems.push(...auditProblems('au05 manage_tags', { tool: 'manage_tags', write: true, ok: false, partial: true, args: { note_id: nA }, content: [m] }, timed(s.lines.slice(mark))));
		expect(problems).toEqual([]);
	});

	test('au06-fallback Internal error (a 500 on POST /notes, nothing made) writes result=error', async () => {
		const m = marker('au06');
		s = await startFallback500(r => r.method === 'POST' && r.path === '/notes');
		const mark = s.lines.length;
		const a = await tool(s, 'create_note', { title: m, body: `${m} body`, notebook_id: f1 });
		expect(texts(a)).toEqual(['Internal error']);
		expect(auditProblems('au06 create_note', { tool: 'create_note', write: true, ok: false, want: 'error', args: { notebook_id: f1 }, content: [m] }, timed(s.lines.slice(mark)))).toEqual([]);
	});
});
