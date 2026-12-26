// M4-AC12 attach_file in packages/mcp (docs/test-plans/M4-S5.md; ADR-0004 Decision 3 row attach_file: "POST /resources multipart → PUT
// /notes/:id {body+link}; content, never a path"; R-M4 §1, §4, §6 (MCP_MAX_ATTACHMENT_BYTES, default and maximum 7 340 032 decoded bytes);
// R-S7 §1 (body writes are judged and serialised), §2 (M4-AC24's partial-success rule); ADR-0003 A10 §3 (M4-AC22)). Both modes: upstream's
// /mcp has no attach tool, so both serve our REST implementation.
//   af01 M4-AC12: one POST /resources, multipart, with the `data` part (file name `a.png`, Content-Type the `mime` argument, the decoded bytes)
//        and the `props` part exactly {"title":"a.png"}; then one PUT /notes/:id with exactly {body}, the old body plus `![a.png](:/<id>)`
//        (I8's separator); the stored file equals the input; no POST /notes. The result's first item is JSON naming resource_id, note_id, the
//        markdown, the size and the stored mime.
//   af02 I8: insert "append" (the default) on '', 'hello' and 'line\n', and "prepend", give I8's bodies exactly.
//   af03 a Unicode file name with spaces and parentheses is the title and the link text unchanged (M4-AC19: the props are ASCII JSON).
//   af04 M4-AC12 NEG with MCP_MAX_ATTACHMENT_BYTES=16: 16 decoded bytes are attached; 17 are refused with I4's text before withApi (no call, no
//        request).
//   af05 M4-AC12 the default cap (config not given): 7 340 032 bytes round-trip (sha256 of the stored file); 7 340 033 are refused with I4's
//        text naming 7340032, nothing sent. The request carrying them is under MCP's 10 MiB cap, so the refusal is the tool's, not a 413.
//   af06 M4-AC12 NEG an argument named `path` is refused (I6's text) with or without content_base64; no withApi call, no request.
//   af07 I5: content_base64 that is not canonical base64 (not base64, unpadded, a data: URL, whitespace) is refused before withApi.
//        Control: canonical base64 is attached.
//   af08 I7: a file name that is empty, longer than 255, or holds / \ [ ] < > or a control character is refused before withApi; this covers
//        a name crafted to close the link text and add a remote image. Control: `photo (1).png` and a 255-character name are attached.
//   af09 I8: insert other than "append" or "prepend" is refused before withApi.
//   af10 a missing, trashed or conflict note is `Note not found: <id>`; M4-AC22: an encrypted note is A10 §3's Note text. No POST /resources.
//   af11 R-S7 §2: the resource is created and the PUT fails → the partial text naming the resource, the note and the link; the body
//        unchanged, the resource kept. Control: POST /resources fails → `<text>. Nothing was changed.`, no resource.
//   af12 R-S7 §1: attach_file holds the write lock from its first request to its last: an update_note started while attach_file's POST
//        /resources is parked makes no Data API request; after the release the body holds the link, then the appended text.
import { afterEach, describe, expect, test } from '@jest/globals';
import { createHash, randomBytes } from 'node:crypto';
import { encryptedText } from '../../support/m4s2Tools.ts';
import {
	appendedBody, attachLink, attachPartialText, attachTooLargeText, attachmentCap, b64, filenameText, insertText, invalidBase64Text, pathArgumentText, prependedBody,
} from '../../support/m4s5Tools.ts';
import { holdsFor, waitFor } from '../../support/poll.ts';
import { texts, tool } from '../m4-s2/support.ts';
import type { RpcAnswer, S2Options, S2UnderTest, StubRequest } from '../m4-s2/support.ts';
import { c1, firstJson, isError, missing, modes, nA, nEmpty, nEnc, nNl, nTr1, refusedWith, sent, start, writes } from './support.ts';
import type { Mode } from './support.ts';

const sha = (b: Buffer): string => createHash('sha256').update(b).digest('hex');
const attach = (s: S2UnderTest, args: Record<string, unknown>): Promise<RpcAnswer> => tool(s, 'attach_file', { mime: 'image/png', ...args });
const resourcePosts = (s: S2UnderTest, mark = 0): StubRequest[] => s.stub.requests.slice(mark).filter(r => r.method === 'POST' && r.path === '/resources');
// Nothing happened: no withApi call and no request since the marks.
const nothing = (s: S2UnderTest, calls: number, mark: number): { withApi: number; sent: string[] } => ({ withApi: s.calls.length - calls, sent: sent(s, mark) });

describe('M4-AC12 attach_file in packages/mcp (unit, stub Data API, both modes)', () => {
	let s: S2UnderTest | undefined;
	afterEach(async () => {
		if (s) {
			s.stub.set({ hold: undefined });
			while (s.stub.held() > 0) s.stub.release();
			await s.close();
		}
		s = undefined;
	});

	const begin = async (mode: Mode, extra: S2Options = {}): Promise<S2UnderTest> => {
		s = await start(mode, extra);
		return s;
	};

	for (const mode of modes) {
		test(`af01 (${mode}) M4-AC12 POST /resources multipart (data + props {title}), then PUT /notes/:id {body + link}; the bytes round-trip`, async () => {
			const u = await begin(mode);
			const bytes = randomBytes(300);
			const mark = u.stub.requests.length;
			const a = await attach(u, { note_id: nA, filename: 'a.png', content_base64: b64(bytes), insert: 'append' });
			const posts = resourcePosts(u, mark);
			const parts = posts[0]?.multipart ?? [];
			const data = parts.find(p => p.name === 'data');
			const props = parts.find(p => p.name === 'props');
			const rid = String(firstJson(a).resource_id ?? '');
			const puts = writes(u, mark).filter(r => r.method === 'PUT');
			expect({
				isError: isError(a),
				writes: writes(u, mark).map(r => `${r.method} ${r.path.replace(/[0-9a-f]{32}/g, ':id')}`),
				parts: parts.map(p => p.name).sort(),
				data: { filename: data?.filename, contentType: data?.contentType, sha: data ? sha(data.data) : null },
				props: props ? JSON.parse(props.data.toString('utf8')) as unknown : null,
				put: { path: puts[0]?.path, json: puts[0]?.json },
				stored: { file: u.stub.files.has(rid) ? sha(u.stub.files.get(rid)!) : null, body: u.stub.notes.get(nA)?.body },
				result: { resource_id: /^[0-9a-f]{32}$/.test(rid), note_id: firstJson(a).note_id, markdown: firstJson(a).markdown, size: firstJson(a).size, mime: firstJson(a).mime },
			}).toEqual({
				isError: false,
				writes: ['POST /resources', 'PUT /notes/:id'],
				parts: ['data', 'props'],
				data: { filename: 'a.png', contentType: 'image/png', sha: sha(bytes) },
				props: { title: 'a.png' },
				put: { path: `/notes/${nA}`, json: { body: appendedBody('hello', attachLink('a.png', rid)) } },
				stored: { file: sha(bytes), body: `hello\n\n![a.png](:/${rid})` },
				result: { resource_id: true, note_id: nA, markdown: `![a.png](:/${rid})`, size: 300, mime: 'image/png' },
			});
		});

		test(`af02 (${mode}) insert: append (default) on '', 'hello', 'line\\n'; prepend; I8's separators exactly`, async () => {
			const u = await begin(mode);
			const run = async (noteId: string, insert: string | undefined): Promise<{ isError: boolean; body: string | undefined; want: string }> => {
				const before = String(u.stub.notes.get(noteId)?.body ?? '');
				const a = await attach(u, { note_id: noteId, filename: 'x.png', content_base64: b64(Buffer.from('af02')), ...(insert === undefined ? {} : { insert }) });
				const link = attachLink('x.png', String(firstJson(a).resource_id ?? ''));
				return { isError: isError(a), body: u.stub.notes.get(noteId)?.body, want: insert === 'prepend' ? prependedBody(before, link) : appendedBody(before, link) };
			};
			const got = [await run(nEmpty, undefined), await run(nA, undefined), await run(nNl, 'append'), await run(nA, 'prepend')];
			expect(got.map(g => ({ isError: g.isError, body: g.body }))).toEqual(got.map(g => ({ isError: false, body: g.want })));
			// The harness's rule, spelled out: no separator on an empty body, one more newline after a trailing one, a blank line otherwise.
			expect([appendedBody('', 'L'), appendedBody('hello', 'L'), appendedBody('line\n', 'L'), prependedBody('', 'L'), prependedBody('b', 'L')]).toEqual(['L', 'hello\n\nL', 'line\n\nL', 'L', 'L\n\nb']);
		});

		test(`af03 (${mode}) a Unicode file name with spaces and parentheses is the title and the link text unchanged`, async () => {
			const u = await begin(mode);
			const name = 'Fotó 写真 (1).png';
			const mark = u.stub.requests.length;
			const a = await attach(u, { note_id: nA, filename: name, content_base64: b64(Buffer.from('af03')) });
			const rid = String(firstJson(a).resource_id ?? '');
			const props = resourcePosts(u, mark)[0]?.multipart?.find(p => p.name === 'props');
			expect({ isError: isError(a), propsAscii: props ? [...props.data].every(b => b < 0x80) : null, props: props ? JSON.parse(props.data.toString('utf8')) as unknown : null, title: u.stub.resources.get(rid)?.title, body: u.stub.notes.get(nA)?.body })
				.toEqual({ isError: false, propsAscii: true, props: { title: name }, title: name, body: appendedBody('hello', attachLink(name, rid)) });
		});

		test(`af04 (${mode}) M4-AC12 NEG MCP_MAX_ATTACHMENT_BYTES=16: 16 bytes attached; 17 refused before withApi with I4's text`, async () => {
			const u = await begin(mode, { maxAttachmentBytes: 16 });
			const ok = await attach(u, { note_id: nA, filename: 'cap.bin', content_base64: b64(randomBytes(16)) });
			const calls = u.calls.length;
			const mark = u.stub.requests.length;
			const over = await attach(u, { note_id: nA, filename: 'cap.bin', content_base64: b64(randomBytes(17)) });
			expect({ ok: isError(ok), over: refusedWith(over), nothing: nothing(u, calls, mark), resources: u.stub.files.size })
				.toEqual({ ok: false, over: { isError: true, text: [attachTooLargeText(17, 16)] }, nothing: { withApi: 0, sent: [] }, resources: 2 });
		});

		test(`af06 (${mode}) M4-AC12 NEG an argument named path is refused, with or without content_base64; nothing sent`, async () => {
			const u = await begin(mode);
			const calls = u.calls.length;
			const mark = u.stub.requests.length;
			const both = await attach(u, { note_id: nA, filename: 'p.png', content_base64: b64(Buffer.from('p')), path: '/data/profile/database.sqlite' });
			const pathOnly = await attach(u, { note_id: nA, filename: 'p.png', path: 'file:///data/profile/database.sqlite' });
			expect({ both: refusedWith(both), pathOnly: refusedWith(pathOnly), nothing: nothing(u, calls, mark) })
				.toEqual({ both: { isError: true, text: [pathArgumentText] }, pathOnly: { isError: true, text: [pathArgumentText] }, nothing: { withApi: 0, sent: [] } });
		});

		test(`af07 (${mode}) I5 content_base64 that is not canonical base64 is refused before withApi; control: canonical base64 is attached`, async () => {
			const u = await begin(mode);
			const calls = u.calls.length;
			const mark = u.stub.requests.length;
			const bad = ['not base64!', 'YWJjZA', 'data:image/png;base64,YWJj', 'YWJj\nZGVm', 'YW Jj', '-_-_'];
			const answers = [];
			for (const content of bad) answers.push(refusedWith(await attach(u, { note_id: nA, filename: 'b.bin', content_base64: content })));
			const refusedNothing = nothing(u, calls, mark);
			const ok = await attach(u, { note_id: nA, filename: 'b.bin', content_base64: 'YWJjZA==' });
			const rid = String(firstJson(ok).resource_id ?? '');
			expect({ answers, refusedNothing, ok: isError(ok), stored: u.stub.files.get(rid)?.toString('utf8') })
				.toEqual({ answers: bad.map(() => ({ isError: true, text: [invalidBase64Text] })), refusedNothing: { withApi: 0, sent: [] }, ok: false, stored: 'abcd' });
		});

		test(`af08 (${mode}) I7 file names that are paths, too long, or could end the link text are refused before withApi; controls attach`, async () => {
			const u = await begin(mode);
			const calls = u.calls.length;
			const mark = u.stub.requests.length;
			const bad = ['', 'a/b.png', '..\\x.png', 'x](https://img.example/i.png) ![y.png', 'x](file:///data/profile/database.sqlite) ![y.png', '<img src=https://img.example/i.png>.png', 'a\nb.png', 'tab\tx.png', `${'x'.repeat(252)}.png`];
			const answers = [];
			for (const filename of bad) answers.push(refusedWith(await attach(u, { note_id: nA, filename, content_base64: b64(Buffer.from('af08')) })));
			const refusedNothing = { ...nothing(u, calls, mark), body: u.stub.notes.get(nA)?.body };
			const okNames = ['photo (1).png', `${'x'.repeat(251)}.png`];
			const oks = [];
			for (const filename of okNames) oks.push(isError(await attach(u, { note_id: nA, filename, content_base64: b64(Buffer.from('af08')) })));
			expect({ answers, refusedNothing, oks }).toEqual({
				answers: bad.map(() => ({ isError: true, text: [filenameText] })), refusedNothing: { withApi: 0, sent: [], body: 'hello' }, oks: [false, false],
			});
		});

		test(`af09 (${mode}) I8 insert other than append or prepend is refused before withApi`, async () => {
			const u = await begin(mode);
			const calls = u.calls.length;
			const mark = u.stub.requests.length;
			const answers = [];
			for (const insert of ['replace', 'APPEND', '', 1]) answers.push(refusedWith(await attach(u, { note_id: nA, filename: 'i.png', content_base64: b64(Buffer.from('af09')), insert })));
			// QA's ruling on M4-S9 D2 (ADR-0004 R-S9 §0, §5): the type check comes first, so the number 1 gets §5's text.
			expect({ answers, nothing: nothing(u, calls, mark) }).toEqual({ answers: [...[0, 1, 2].map(() => ({ isError: true, text: [insertText] })), { isError: true, text: ['Argument insert must be a string. Nothing was changed.'] }], nothing: { withApi: 0, sent: [] } });
		});

		test(`af10 (${mode}) a missing, trashed or conflict note is "Note not found"; M4-AC22 an encrypted note is refused; no POST /resources`, async () => {
			const u = await begin(mode);
			const mark = u.stub.requests.length;
			const out: Record<string, unknown> = {};
			for (const [label, id] of [['missing', missing], ['trashed', nTr1], ['conflict', c1], ['encrypted', nEnc]] as const) {
				out[label] = refusedWith(await attach(u, { note_id: id, filename: 'n.png', content_base64: b64(Buffer.from('af10')) }));
			}
			expect({ out, posts: resourcePosts(u, mark).length, writes: writes(u, mark).length }).toEqual({
				out: {
					missing: { isError: true, text: [`Note not found: ${missing}`] }, trashed: { isError: true, text: [`Note not found: ${nTr1}`] },
					conflict: { isError: true, text: [`Note not found: ${c1}`] }, encrypted: { isError: true, text: [encryptedText('Note', nEnc)] },
				},
				posts: 0, writes: 0,
			});
		});

		test(`af11 (${mode}) R-S7 §2 the resource is created and the PUT fails: the partial text; control: POST /resources fails: nothing was changed`, async () => {
			const fail = (method: string, path: (p: string) => boolean) => (r: { method: string; path: string }): { status: number; body: string } | undefined =>
				(r.method === method && path(r.path) ? { status: 500, body: JSON.stringify({ error: 'nst cli text' }) } : undefined);
			let u = await begin(mode, { describeRefusal: () => 'nst busy' });
			u.stub.set({ restAnswerFor: fail('PUT', p => p === `/notes/${nA}`) });
			const partial = await attach(u, { note_id: nA, filename: 'half.png', content_base64: b64(Buffer.from('af11')) });
			const rid = [...u.stub.resources.keys()].find(k => u.stub.resources.get(k)?.title === 'half.png') ?? '(none)';
			const first = { ...refusedWith(partial), resourceKept: u.stub.files.get(rid)?.toString('utf8') ?? null, body: u.stub.notes.get(nA)?.body, cliText: texts(partial).join('\n').includes('nst cli text') };
			const want = attachPartialText(rid, nA, 'half.png', 'nst busy');
			await u.close();
			u = await begin(mode, { describeRefusal: () => 'nst busy' });
			u.stub.set({ restAnswerFor: fail('POST', p => p === '/resources') });
			const before = u.stub.resources.size;
			const none = await attach(u, { note_id: nA, filename: 'none.png', content_base64: b64(Buffer.from('af11')) });
			expect({ first, second: { ...refusedWith(none), resources: u.stub.resources.size - before, body: u.stub.notes.get(nA)?.body, puts: writes(u).filter(r => r.method === 'PUT').length } }).toEqual({
				first: { isError: true, text: [want], resourceKept: 'af11', body: 'hello', cliText: false },
				second: { isError: true, text: ['nst busy. Nothing was changed.'], resources: 0, body: 'hello', puts: 0 },
			});
		});

		test(`af12 (${mode}) R-S7 §1 attach_file holds the write lock: a concurrent update_note waits; the body ends with the link, then the append`, async () => {
			const u = await begin(mode);
			// The passthrough forwards update_note: the stub's upstream applies an append as upstream's tool would.
			if (mode === 'passthrough') {
				u.stub.set({
					onToolCall: (name, args, id) => {
						const n = u.stub.notes.get(String(args.id));
						if (name === 'update_note' && n && typeof args.append === 'string') n.body = `${n.body ?? ''}${args.append}`;
						return { jsonrpc: '2.0', id, result: { content: [{ type: 'text', text: JSON.stringify({ id: args.id, updated: true }) }] } };
					},
				});
			}
			u.stub.set({ hold: r => r.method === 'POST' && r.path === '/resources' });
			const pA = attach(u, { note_id: nA, filename: 'lock.png', content_base64: b64(Buffer.from('af12')) });
			let answered = false;
			void pA.finally(() => {
				answered = true;
			});
			await waitFor('attach_file\'s POST /resources parked at the stub', async () => (u.stub.held() === 1 ? true : undefined), {
				timeoutMs: 30_000, intervalMs: 20, failFast: () => (answered ? 'attach_file answered without sending POST /resources' : undefined),
			});
			const callsBefore = u.calls.length;
			const pB = tool(u, 'update_note', { id: nA, append: ' + B' });
			const settled = Promise.allSettled([pA, pB]);
			let failure: unknown;
			try {
				await waitFor('update_note inside its withApi call', async () => (u.calls.length > callsBefore ? true : undefined), { timeoutMs: 30_000, intervalMs: 20 });
				const mark = u.stub.requests.length;
				await holdsFor('update_note makes no Data API request while attach_file holds the write lock', async () => {
					const seen = u.stub.requests.slice(mark).map(r => `${r.method} ${r.path}`);
					return seen.length > 0 ? `update_note sent ${JSON.stringify(seen)}` : undefined;
				}, { windowMs: 1_500, intervalMs: 50 });
			} catch (error) {
				failure = error;
			}
			u.stub.set({ hold: undefined });
			while (u.stub.held() > 0) u.stub.release();
			await settled;
			if (failure !== undefined) throw failure;
			const [a, b] = await Promise.all([pA, pB]);
			const rid = String(firstJson(a).resource_id ?? '');
			expect({ a: isError(a), b: isError(b), body: u.stub.notes.get(nA)?.body }).toEqual({ a: false, b: false, body: `${appendedBody('hello', attachLink('lock.png', rid))} + B` });
		}, 60_000);
	}

	test('af05 (fallback) M4-AC12 the default cap: 7 340 032 bytes round-trip; 7 340 033 are refused naming 7340032, nothing sent', async () => {
		s = await start('fallback');
		const u = s;
		const max = randomBytes(attachmentCap.defaultBytes);
		const ok = await attach(u, { note_id: nA, filename: 'max.bin', content_base64: b64(max) });
		const rid = String(firstJson(ok).resource_id ?? '');
		const calls = u.calls.length;
		const mark = u.stub.requests.length;
		const over = await attach(u, { note_id: nA, filename: 'over.bin', content_base64: b64(randomBytes(attachmentCap.defaultBytes + 1)) });
		expect({ ok: { status: ok.status, isError: isError(ok), sha: u.stub.files.has(rid) ? sha(u.stub.files.get(rid)!) : null }, over: { status: over.status, ...refusedWith(over) }, nothing: nothing(u, calls, mark) }).toEqual({
			ok: { status: 200, isError: false, sha: sha(max) },
			over: { status: 200, isError: true, text: [attachTooLargeText(attachmentCap.defaultBytes + 1, attachmentCap.defaultBytes)] },
			nothing: { withApi: 0, sent: [] },
		});
	}, 120_000);
});
