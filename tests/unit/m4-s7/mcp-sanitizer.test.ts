// M4-AC7 through the MCP server (docs/test-plans/M4-S7.md; ADR-0008; ADR-0004 R-M4 §4, §6, §7). The S2 registry under a real node:http
// server against the stub Data API (tests/unit/m4-s2/support.ts), in both modes: the passthrough (upstream's tools/list captured, so
// create_note and update_note are forwarded to the stub's /mcp) and the REST fallback (passthrough: false).
//   ms01 every body-carrying argument (create_note body; create_todo body (M4-S3); update_note body, append, prepend, replace_text.replace) with a refused body
//        (a sample of the table's `never` and `remote` rows, flag unset) → isError, the text names the target; NOTHING reached the
//        Data API: zero withApi calls (R-M4 §4: a refusal before withApi arms no debounce), zero REST requests, zero /mcp forwards.
//   ms02 NEG of ms01: the same arguments with accepted bodies (a resource image, an anchor, an https link: O20 = B) succeed in one
//        withApi call { write: true }; the body reached the Data API as given (fallback: the PUT /notes/:id body; passthrough: the
//        forwarded arguments).
//   ms03 MCP_ALLOW_REMOTE_LINKS (config.allowRemoteLinks): with it true an https image is accepted and reaches the Data API, while
//        http:, file: and javascript: are still refused; with it unset or false (explicitly), the https image is refused.
//   ms04 (Q1, QA default) update_note's partial operations are checked on the body they produce, not only on their arguments: a target
//        split across the existing body and `append`, `prepend` or `replace_text` is refused and the note is unchanged (no PUT, no
//        forward). Control ms04-c: a note whose existing body already holds an https image (written in the user's own apps) can still
//        take an `append` of plain text: only targets the call adds are judged.
//   ms05 the other write tools are not affected: create_notebook and manage_tags with titles holding `file:` text are served (titles are
//        not Markdown).
import { afterEach, describe, expect, test } from '@jest/globals';
import { rid, rowsOf, sanitizerRows } from '../../support/bodySanitizerRows.ts';
import type { SanitizerRow } from '../../support/bodySanitizerRows.ts';
import { mcpRequests, startS2, texts, tool } from '../m4-s2/support.ts';
import type { S2Options, S2UnderTest } from '../m4-s2/support.ts';

const folder = 'f0000000000000000000000000000071';
const note = 'a0000000000000000000000000000071';
const pick = (...ids: string[]): SanitizerRow[] => ids.map(id => sanitizerRows.find(r => r.id === id) as SanitizerRow);
// One refused row of each family: Markdown image and link, reference-style, autolink, HTML img/a/embed/iframe/srcset, A16's classes.
const refused = pick('n01', 'n07', 'n11', 'n19', 'n12', 'n13', 'n21', 'n27', 'v16', 'a01', 'a06', 'a13', 'r01', 'r08');
const accepted = pick('s03', 's05', 'l01', 'l05', 'l07');

type Mode = 'passthrough' | 'fallback';
const modes: Mode[] = ['passthrough', 'fallback'];

// The ways a body reaches a note (the update_note partial operations need an existing note).
const bodyArgs = (text: string): [string, string, Record<string, unknown>][] => [
	['create_note body', 'create_note', { title: 'ms note', body: text, notebook_id: folder }],
	// M4-S3 (docs/test-plans/M4-S3.md): create_todo's body is checked before withApi like create_note's (bodyPrecheck).
	['create_todo body', 'create_todo', { title: 'ms todo', body: text, notebook_id: folder }],
	['update_note body', 'update_note', { id: note, body: text }],
	['update_note append', 'update_note', { id: note, append: text }],
	['update_note prepend', 'update_note', { id: note, prepend: text }],
	['update_note replace_text', 'update_note', { id: note, replace_text: { find: 'ms-seed', replace: text } }],
];

const start = async (mode: Mode, extra: S2Options = {}, seedBody = 'ms-seed'): Promise<S2UnderTest> => {
	const s = await startS2({ ...extra, passthrough: mode === 'passthrough' });
	s.stub.folders.set(folder, { id: folder, title: 'ms notebook', parent_id: '', encryption_applied: 0 });
	s.stub.notes.set(note, { id: note, title: 'ms note', body: seedBody, parent_id: folder, encryption_applied: 0 });
	if (mode === 'passthrough') {
		const captured = await s.capture();
		if (!captured) throw new Error('precondition: the passthrough did not capture upstream\'s tools/list');
	}
	return s;
};

// Everything the call sent to the Data API since `mark` (REST and /mcp).
const sentSince = (s: S2UnderTest, mark: number): string[] => s.stub.requests.slice(mark).map(r => `${r.method} ${r.path.replace(/[0-9a-f]{32}/g, ':id')}`);

describe('M4-AC7 the sanitizer in the MCP server (unit, stub Data API, both modes)', () => {
	let s: S2UnderTest | undefined;
	afterEach(async () => {
		await s?.close();
		s = undefined;
	});

	for (const mode of modes) {
		test(`ms01 (${mode}) a refused body in any body argument → isError naming the target; nothing reaches the Data API, no withApi call`, async () => {
			s = await start(mode);
			const out: Record<string, unknown>[] = [];
			const want: Record<string, unknown>[] = [];
			for (const r of refused) {
				for (const [what, name, args] of bodyArgs(r.text)) {
					const calls = s.calls.length;
					const mark = s.stub.requests.length;
					const a = await tool(s, name, args);
					const text = texts(a).join('\n');
					out.push({ row: r.id, what, isError: a.result?.isError === true, names: text.includes(String(r.names)), internal: text === 'Internal error', withApi: s.calls.length - calls, sent: sentSince(s, mark) });
					want.push({ row: r.id, what, isError: true, names: true, internal: false, withApi: 0, sent: [] });
				}
			}
			expect(out).toEqual(want);
			expect(s.stub.notes.get(note)?.body).toBe('ms-seed');
		});

		test(`ms02 (${mode}) NEG accepted bodies (resource image, anchor, https links) succeed in one withApi { write: true } and reach the Data API as given`, async () => {
			const out: Record<string, unknown>[] = [];
			const want: Record<string, unknown>[] = [];
			for (const r of accepted) {
				for (const [what, name, args] of bodyArgs(r.text)) {
					s = await start(mode);
					const calls = s.calls.length;
					const a = await tool(s, name, args);
					// create_todo is a gap tool: REST in both modes (never forwarded to /mcp).
					const reached = mode === 'fallback' || name === 'create_todo'
						? s.stub.requests.filter(q => q.method === 'PUT' && q.path.startsWith('/notes/')).map(q => String((q.json as { body?: unknown } | undefined)?.body ?? '')).some(b => b.includes(r.text))
						: mcpRequests(s.stub).some(q => JSON.stringify((q.json as { params?: { arguments?: unknown } } | undefined)?.params?.arguments ?? {}).includes(JSON.stringify(r.text).slice(1, -1)));
					out.push({ row: r.id, what, isError: a.result?.isError === true, withApi: s.calls.slice(calls).map(c => c.options?.write === true), reached });
					want.push({ row: r.id, what, isError: false, withApi: [true], reached: true });
					await s.close();
					s = undefined;
				}
			}
			expect(out).toEqual(want);
		});

		test(`ms03 (${mode}) MCP_ALLOW_REMOTE_LINKS: true accepts an https image; http:, file:, javascript: stay refused; unset or false refuses the https image`, async () => {
			const image = { title: 'ms03', body: '![](https://img.example/ms03.png)', notebook_id: folder };
			const out: Record<string, unknown> = {};
			for (const [key, opts] of [['unset', {}], ['false', { allowRemoteLinks: false }], ['true', { allowRemoteLinks: true }]] as [string, S2Options][]) {
				s = await start(mode, opts);
				const a = await tool(s, 'create_note', image);
				const reached = mode === 'fallback'
					? s.stub.requests.some(q => q.method === 'PUT' && String((q.json as { body?: unknown } | undefined)?.body ?? '') === image.body)
					: mcpRequests(s.stub).some(q => (q.json as { params?: { arguments?: { body?: unknown } } } | undefined)?.params?.arguments?.body === image.body);
				out[key] = a.result?.isError === true ? { isError: true, names: texts(a).join('\n').includes('img.example/ms03.png'), reached } : { isError: false, reached };
				if (key === 'true') {
					const stillRefused: Record<string, unknown>[] = [];
					for (const r of pick('n05', 'n01', 'n07', 'n30', 'a13')) {
						const mark = s.stub.requests.length;
						const b = await tool(s, 'create_note', { title: 'ms03 never', body: r.text, notebook_id: folder });
						stillRefused.push({ row: r.id, isError: b.result?.isError === true, names: texts(b).join('\n').includes(String(r.names)), sent: sentSince(s, mark) });
					}
					out.stillRefused = stillRefused;
				}
				await s.close();
				s = undefined;
			}
			expect(out).toEqual({
				unset: { isError: true, names: true, reached: false },
				false: { isError: true, names: true, reached: false },
				true: { isError: false, reached: true },
				stillRefused: ['n05', 'n01', 'n07', 'n30', 'a13'].map(row => ({ row, isError: true, names: true, sent: [] })),
			});
		});

		test(`ms04 (${mode}, Q1) a target split across the existing body and append, prepend or replace_text is refused; the note is unchanged`, async () => {
			const cases: [string, string, Record<string, unknown>, string][] = [
				['append', '![x](', { append: 'file:///etc/ms04a)' }, '/etc/ms04a'],
				['prepend', 'le:///etc/ms04b)', { prepend: '![x](fi' }, '/etc/ms04b'],
				['replace_text', '![x](fiXle:///etc/ms04c)', { replace_text: { find: 'X', replace: '' } }, '/etc/ms04c'],
				['append (javascript)', '[x](java', { append: 'script:alert(4))' }, 'alert(4)'],
			];
			const out: Record<string, unknown>[] = [];
			for (const [what, seed, args, names] of cases) {
				s = await start(mode, {}, seed);
				const mark = s.stub.requests.length;
				const a = await tool(s, 'update_note', { id: note, ...args });
				const writes = sentSince(s, mark).filter(l => !l.startsWith('GET '));
				out.push({ what, isError: a.result?.isError === true, names: texts(a).join('\n').includes(names), writes, body: s.stub.notes.get(note)?.body === seed });
				await s.close();
				s = undefined;
			}
			expect(out).toEqual(cases.map(([what]) => ({ what, isError: true, names: true, writes: [], body: true })));
		});

		test(`ms04-c (${mode}, Q1 control) an existing https image in the user's note does not block an append of plain text`, async () => {
			s = await start(mode, {}, 'From my phone: ![](https://img.example/ms04c.png)');
			const a = await tool(s, 'update_note', { id: note, append: '\n\nAdded by the assistant.' });
			const forwarded = mode === 'passthrough' ? mcpRequests(s.stub).filter(q => (q.json as { method?: string } | undefined)?.method === 'tools/call').length : s.stub.requests.filter(q => q.method === 'PUT').length;
			expect({ isError: a.result?.isError === true, text: a.result?.isError === true ? texts(a) : [], forwarded }).toEqual({ isError: false, text: [], forwarded: 1 });
		});
	}

	test('ms05 titles are not bodies: create_notebook and manage_tags with "file:" in a title are served (fallback)', async () => {
		s = await start('fallback');
		const nb = await tool(s, 'create_notebook', { title: 'Profile: file:///etc/ms05 notes' });
		const tags = await tool(s, 'manage_tags', { note_id: note, add: ['file:ms05'] });
		expect({ nb: nb.result?.isError === true, tags: tags.result?.isError === true }).toEqual({ nb: false, tags: false });
	});

	test('ms-rows GUARD the samples are of the kinds they claim', () => {
		expect({ refused: refused.every(r => r.expect === 'never' || r.expect === 'remote'), accepted: accepted.every(r => r.expect === 'safe' || r.expect === 'link'), rid: accepted[0].text.includes(rid), remote: rowsOf('remote').length > 0 })
			.toEqual({ refused: true, accepted: true, rid: true, remote: true });
	});
});
