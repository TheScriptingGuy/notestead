// M3-AC12 and M3-AC17's last bullet at the handler (docs/test-plans/M3-S6.md; ADR-0008 "Guard against the POST /notes file://
// exfiltration path", CLAUDE.md security rules). Upstream's `POST /notes` copies every `file:` URL it extracts from the note
// (markdown or HTML images and PDF links, `body_html` after HTML parsing, relative URLs resolved against `base_url`) into a
// resource (`upstream:packages/lib/services/rest/routes/notes.ts` downloadMediaFile, cli-v3.7.1), and the route parses the
// multipart `props` field like a JSON body (ClipperServer). The guard checks the parsed value (ADR-0013 point 3).
//   fg01 each `file:` reference, in each of the four fields and in the forms upstream reads, is answered
//        with A14 §7's exact JSON 400 for the first offending field; nothing reaches the CLI.
//   fg02 the same notes without the reference are forwarded (the control that the guard rejects the reference, not the note).
//   fg03 the reference spelled with JSON escapes (`\u0066ile:`, `\u0046\u0049\u004c\u0045:`) is rejected exactly as the plain
//        form: same status, same body (M3-AC17's last bullet).
//   fg04 every path upstream routes to the notes POST handler is guarded: `/api/notes/`, `/api//notes`, `/api/notes/<anything>`,
//        with a query; and a JSON body sent as `text/plain` or with no Content-Type.
//   fg05 a multipart `POST /api/notes` whose `props` holds a `file:` reference is rejected (400); nothing reaches the CLI.
//   fg06 **NEG** GATEWAY_ALLOW_FILE_URLS=true: every fg01 body is forwarded (the guard is what blocks them), and so is the multipart
//        POST /notes, byte for byte (A14 §7).
// S6b RED round (ADR-0003 A14 §7, Q-S6-10), 2026-12-21:
//   - every refusal is A14's exact JSON 400 text for the first offending field, which names `PUT /notes/:id` (the way out);
//   - fg01 adds the spellings A14 lists: `%20file:` (WHATWG strips the leading space), a tab, LF or CR inside `file:`, the named
//     references `&colon;`, `&Tab;` and `&NewLine;`, numeric references without `;`, a non-string `body` (checked as its JSON
//     text), the later of two `body` keys (JSON.parse keeps the last), and prose ("Profile: x", accepted false positive);
//   - fg02 adds the controls: the earlier of two `body` keys is not checked (JSON.parse drops it), and a body that is not valid JSON
//     is forwarded (upstream's JSON.parse fails on it too);
//   - fg05: every multipart POST to the notes route is refused while the guard is on, the clean twin included, with A14's body;
//   - fg07 (QA, the M3-S6a r1 500-path note): a body the guard cannot check (a `body` array nested 200 000 deep: JSON.parse accepts
//     it, JSON.stringify throws RangeError) is a 4xx, never the 500 path and never forwarded; and no supervisor log line holds any
//     text of a refused body (413, the guard's 400s, the multipart 400, this one).
import { afterEach, describe, expect, test } from '@jest/globals';
import { bootServing, call, expectGateway, json, makeGatewayHarness, marker } from '../m3-s6/support.ts';
import type { GatewayBoot, GwResponse } from '../m3-s6/support.ts';

const g = makeGatewayHarness('m3s6-guard');

const bearer = (b: GatewayBoot): Record<string, string> => ({ Authorization: `Bearer ${b.token}` });
const fixture = 'file:///tmp/nst-m3s6-fixture.txt';

interface Variant {
	id: string;
	field: 'body' | 'body_html' | 'image_data_url' | 'base_url';
	note: Record<string, unknown>;
	// The same note without the reference.
	clean: Record<string, unknown>;
	// The request body as sent, when it is not JSON.stringify(note) (duplicate keys).
	raw?: string;
	rawClean?: string;
}

const variants: Variant[] = [
	{ id: 'md-image', field: 'body', note: { title: 'fg md', body: `before ![x](${fixture}) after` }, clean: { title: 'fg md', body: 'before ![x](:/0123456789abcdef0123456789abcdef) after' } },
	{ id: 'md-pdf-link', field: 'body', note: { title: 'fg pdf', body: '[doc](file:///tmp/nst-m3s6-fixture.pdf)' }, clean: { title: 'fg pdf', body: '[doc](#section)' } },
	{ id: 'md-upper', field: 'body', note: { title: 'fg upper', body: '![x](FILE:///tmp/nst-m3s6-fixture.txt)' }, clean: { title: 'fg upper', body: '![x](:/0123456789abcdef0123456789abcdef)' } },
	{ id: 'md-angle', field: 'body', note: { title: 'fg angle', body: `![x](<${fixture}>)` }, clean: { title: 'fg angle', body: '![x](<:/0123456789abcdef0123456789abcdef>)' } },
	{ id: 'body-img-tag', field: 'body', note: { title: 'fg img', body: `<img src="${fixture}">` }, clean: { title: 'fg img', body: '<img src=":/0123456789abcdef0123456789abcdef">' } },
	{ id: 'html-img', field: 'body_html', note: { title: 'fg html', body_html: `<p>x</p><img src="${fixture}">` }, clean: { title: 'fg html', body_html: '<p>x</p>' } },
	{ id: 'html-entity', field: 'body_html', note: { title: 'fg entity', body_html: '<img src="&#102;ile:///tmp/nst-m3s6-fixture.txt">' }, clean: { title: 'fg entity', body_html: '<p>&#102;</p>' } },
	{ id: 'html-hex-entity', field: 'body_html', note: { title: 'fg hex', body_html: '<img src="&#x46;ILE:///tmp/nst-m3s6-fixture.txt">' }, clean: { title: 'fg hex', body_html: '<p>&#x46;</p>' } },
	{ id: 'base-url', field: 'base_url', note: { title: 'fg base', base_url: 'file:///tmp/', body_html: '<img src="nst-m3s6-fixture.txt">' }, clean: { title: 'fg base', base_url: 'https://example.invalid/', body_html: '<p>no image</p>' } },
	{ id: 'base-url-upper', field: 'base_url', note: { title: 'fg base upper', base_url: 'File:///tmp/', body_html: '<img src="nst-m3s6-fixture.txt">' }, clean: { title: 'fg base upper', base_url: 'https://example.invalid/', body_html: '<p>no image</p>' } },
	{ id: 'image-data-url', field: 'image_data_url', note: { title: 'fg data', image_data_url: fixture }, clean: { title: 'fg data' } },
	// A14 §7 normalisation, step by step.
	{ id: 'pct20', field: 'body', note: { title: 'fg pct20', body: '![x](%20file:///tmp/nst-m3s6-fixture.txt)' }, clean: { title: 'fg pct20', body: '![x](%20:/0123456789abcdef0123456789abcdef)' } },
	{ id: 'tab-inside', field: 'body', note: { title: 'fg tab', body: '![x](fi\tle:///tmp/nst-m3s6-fixture.txt)' }, clean: { title: 'fg tab', body: '![x](fi\tl:///tmp/nst-m3s6-fixture.txt)' } },
	{ id: 'lf-inside', field: 'body_html', note: { title: 'fg lf', body_html: '<img src="fil\ne:///tmp/nst-m3s6-fixture.txt">' }, clean: { title: 'fg lf', body_html: '<img src="fil\nx:///tmp/nst-m3s6-fixture.txt">' } },
	{ id: 'cr-inside', field: 'image_data_url', note: { title: 'fg cr', image_data_url: 'file\r:///tmp/nst-m3s6-fixture.txt' }, clean: { title: 'fg cr', image_data_url: 'data:image/png;base64,iVBORw0KGgo=' } },
	{ id: 'named-colon', field: 'body_html', note: { title: 'fg colon', body_html: '<img src="file&colon;///tmp/nst-m3s6-fixture.txt">' }, clean: { title: 'fg colon', body_html: '<p>file&period; done</p>' } },
	{ id: 'named-tab', field: 'body', note: { title: 'fg Tab', body: '<img src="fi&Tab;le:///tmp/nst-m3s6-fixture.txt">' }, clean: { title: 'fg Tab', body: '<img src="fi&Tab;l:///tmp/nst-m3s6-fixture.txt">' } },
	{ id: 'named-newline', field: 'base_url', note: { title: 'fg NewLine', base_url: 'fil&NewLine;e:///tmp/', body_html: '<img src="nst-m3s6-fixture.txt">' }, clean: { title: 'fg NewLine', base_url: 'https://example.invalid/&NewLine;', body_html: '<p>no image</p>' } },
	{ id: 'numeric-no-semicolon', field: 'body_html', note: { title: 'fg nosemi', body_html: '<img src="&#102ile&#x3a///tmp/nst-m3s6-fixture.txt">' }, clean: { title: 'fg nosemi', body_html: '<p>&#102ix&#x3a</p>' } },
	{ id: 'non-string-body', field: 'body', note: { title: 'fg array', body: ['see', { src: 'file:///tmp/nst-m3s6-fixture.txt' }] }, clean: { title: 'fg array', body: ['see', { src: ':/0123456789abcdef0123456789abcdef' }] } },
	{ id: 'duplicate-last', field: 'body', note: { title: 'fg dup', body: '![x](file:///tmp/nst-m3s6-fixture.txt)' }, clean: { title: 'fg dup', body: 'clean' },
		raw: '{"title":"fg dup","body":"clean","body":"![x](file:///tmp/nst-m3s6-fixture.txt)"}',
		// Control: JSON.parse keeps the last `body`, so a `file:` in the earlier one is never read by upstream.
		rawClean: '{"title":"fg dup","body":"![x](file:///tmp/nst-m3s6-fixture.txt)","body":"clean"}' },
	{ id: 'prose', field: 'body', note: { title: 'fg prose', body: 'Profile: x' }, clean: { title: 'fg prose', body: 'Pro file x' } },
];

// ADR-0003 A14 §7: the one 400 text, for the first offending field.
const guardError = (field: string): { error: string } => ({ error: `POST /notes: ${field} contains "file:"; the gateway refuses it because POST /notes copies file: URLs into the note. Create the note without ${field}, then set it with PUT /notes/:id, which never downloads files (or set GATEWAY_ALLOW_FILE_URLS=true)` });
const multipartError = { error: 'POST /notes through the gateway takes a JSON body' };
const bodyOf = (v: Variant): string => v.raw ?? JSON.stringify(v.note);
const cleanOf = (v: Variant): string => v.rawClean ?? JSON.stringify(v.clean);
const multipartNote = (boundary: string, note: Record<string, unknown>): Buffer => Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="props"\r\n\r\n${JSON.stringify(note)}\r\n--${boundary}--\r\n`, 'utf8');

const post = (b: GatewayBoot, m: string, tag: string, body: string | Buffer, headers: Record<string, string> = { 'Content-Type': 'application/json' }, path = '/api/notes'): Promise<GwResponse> =>
	call(b.ctx, { method: 'POST', path: `${path}${path.includes('?') ? '&' : '?'}${m}=${tag}`, headers: { ...bearer(b), ...headers }, body });

const expectRejected = (r: GwResponse, field: string, id = field): void => {
	expectGateway(r);
	expect({ id, status: r.status, type: String(r.headers['content-type'] ?? ''), body: r.status === 400 ? json(r) : r.text.slice(0, 200) })
		.toEqual({ id, status: 400, type: expect.stringMatching(/^application\/json\b/), body: guardError(field) });
};

describe('M3-AC12 the gateway rejects POST /notes bodies that reference file:', () => {
	afterEach(async () => {
		await g.cleanup();
	});

	test('fg01 each reference, in each field and form, → 400 naming the field and file:; nothing forwarded', async () => {
		const b = await bootServing(g);
		const m = marker('fg01');
		for (const v of variants) expectRejected(await post(b, m, v.id, bodyOf(v)), v.field, v.id);
		expect(b.stub.with(m)).toEqual([]);
	});

	test('fg02 control: the same notes without the reference are forwarded', async () => {
		const b = await bootServing(g);
		const m = marker('fg02');
		for (const v of variants) {
			const r = await post(b, m, v.id, cleanOf(v));
			expectGateway(r);
			expect({ id: v.id, status: r.status }).toEqual({ id: v.id, status: 200 });
		}
		// A body that is not valid JSON is forwarded (A14 §7): upstream's JSON.parse of the same text fails, so nothing is downloaded.
		const invalid = await post(b, m, 'invalid-json', '{"title":"fg invalid","body":"![x](file:///tmp/nst-m3s6-fixture.txt)"');
		expectGateway(invalid);
		expect({ id: 'invalid-json', status: invalid.status }).toEqual({ id: 'invalid-json', status: 200 });
		expect(b.stub.with(m).map(s => s.query.get(m))).toEqual([...variants.map(v => v.id), 'invalid-json']);
	});

	test('fg03 the reference spelled with JSON escapes is rejected exactly as the plain form (status and body)', async () => {
		const b = await bootServing(g);
		const m = marker('fg03');
		const plain = await post(b, m, 'plain', '{"title":"fg esc","body":"![x](file:///tmp/nst-m3s6-fixture.txt)"}');
		const escaped = await post(b, m, 'escaped', '{"title":"fg esc","body":"![x](\\u0066ile:///tmp/nst-m3s6-fixture.txt)"}');
		const escapedUpper = await post(b, m, 'upper', '{"title":"fg esc","body":"![x](\\u0046\\u0049\\u004c\\u0045:///tmp/nst-m3s6-fixture.txt)"}');
		expectRejected(plain, 'body');
		for (const r of [escaped, escapedUpper]) {
			expect(r.status).toBe(plain.status);
			expect(r.text).toBe(plain.text);
		}
		expect(b.stub.with(m)).toEqual([]);
	});

	test('fg04 every path routed to the notes POST handler, and any Content-Type, is guarded', async () => {
		const b = await bootServing(g);
		const m = marker('fg04');
		const note = JSON.stringify(variants[0].note);
		for (const path of ['/api/notes/', '/api//notes', '/api/notes/0123456789abcdef0123456789abcdef', '/api/notes/x/y', '/api/notes?fields=id']) {
			expectRejected(await post(b, m, `p${path.length}`, note, undefined, path), 'body');
		}
		expectRejected(await post(b, m, 'textplain', note, { 'Content-Type': 'text/plain' }), 'body');
		expectRejected(await post(b, m, 'notype', note, {}), 'body');
		expect(b.stub.with(m)).toEqual([]);
	});

	test('fg05 every multipart POST to the notes route → A14\'s 400 while the guard is on, the clean twin included; nothing forwarded', async () => {
		const b = await bootServing(g);
		const m = marker('fg05');
		const boundary = '----nstm3s6fg05';
		const type = { 'Content-Type': `multipart/form-data; boundary=${boundary}` };
		const cases: [string, Buffer, string][] = [
			['with-file', multipartNote(boundary, variants[0].note), '/api/notes'],
			['clean-twin', multipartNote(boundary, variants[0].clean), '/api/notes'],
			['clean-with-id', multipartNote(boundary, variants[0].clean), '/api/notes/0123456789abcdef0123456789abcdef'],
		];
		for (const [id, body, path] of cases) {
			const r = await post(b, m, id, body, type, path);
			expectGateway(r);
			expect({ id, status: r.status, body: r.status === 400 ? json(r) : r.text.slice(0, 200) }).toEqual({ id, status: 400, body: multipartError });
		}
		expect(b.stub.with(m)).toEqual([]);
	});

	test('fg06 NEG GATEWAY_ALLOW_FILE_URLS=true: every fg01 body is forwarded unchanged in value', async () => {
		const b = await bootServing(g, { gatewayEnv: { GATEWAY_ALLOW_FILE_URLS: 'true' } });
		const m = marker('fg06');
		for (const v of variants) {
			const r = await post(b, m, v.id, bodyOf(v));
			expectGateway(r);
			expect({ id: v.id, status: r.status }).toEqual({ id: v.id, status: 200 });
		}
		const boundary = '----nstm3s6fg06';
		const multipart = multipartNote(boundary, variants[0].note);
		const mp = await post(b, m, 'multipart', multipart, { 'Content-Type': `multipart/form-data; boundary=${boundary}` });
		expectGateway(mp);
		expect({ id: 'multipart', status: mp.status }).toEqual({ id: 'multipart', status: 200 });
		const seen = b.stub.with(m);
		expect(seen.map(s => s.query.get(m))).toEqual([...variants.map(v => v.id), 'multipart']);
		for (const [i, v] of variants.entries()) expect({ id: v.id, value: JSON.parse(seen[i].body.toString('latin1')) as unknown }).toEqual({ id: v.id, value: JSON.parse(bodyOf(v)) as unknown });
		expect(seen[variants.length].body.equals(multipart)).toBe(true);
	});

	test('fg07 a body the guard cannot check is a 4xx, never the 500 path, never forwarded; no log line holds text of a refused body', async () => {
		// A14 §6's cap (cap01 checks the export).
		const gatewayMaxBodyBytes = 10 * 1024 * 1024;
		const b = await bootServing(g);
		const m = marker('fg07');
		// Every refused body carries this word; no supervisor line may hold it.
		const secret = marker('fg07body');
		const depth = 200_000;
		const deep = `{"title":"fg deep ${secret}","body":${'['.repeat(depth)}"file:///tmp/${secret}"${']'.repeat(depth)}}`;
		const deepAnswer = await post(b, m, 'deep', deep);
		expectGateway(deepAnswer);
		expect({ status: deepAnswer.status, forwarded: b.stub.with(m).length }).toEqual({ status: 400, forwarded: 0 });
		expect(typeof json(deepAnswer).error).toBe('string');
		expect(deepAnswer.text.includes(secret)).toBe(false);
		// The other refusals, each with the secret in its body.
		const boundary = '----nstm3s6fg07';
		await post(b, m, 'guard', JSON.stringify({ title: `fg ${secret}`, body: `![x](file:///tmp/${secret})` }));
		await post(b, m, 'multipart', multipartNote(boundary, { title: `fg ${secret}` }), { 'Content-Type': `multipart/form-data; boundary=${boundary}` });
		const big = Buffer.from(`{"title":"${secret}","body":"${'a'.repeat(gatewayMaxBodyBytes)}"}`, 'utf8');
		const over = await call(b.ctx, { method: 'PUT', path: `/api/notes/0123456789abcdef0123456789abcdef?${m}=over`, headers: { ...bearer(b), 'Content-Type': 'application/json' }, body: big, chunked: true });
		expect(over.status).toBe(413);
		expect(b.stub.with(m)).toEqual([]);
		expect({ linesWithBodyText: b.ctx.lines.filter(l => l.includes(secret)), unexpected: b.ctx.lines.filter(l => /unexpected error/i.test(l)) }).toEqual({ linesWithBodyText: [], unexpected: [] });
	});
});
