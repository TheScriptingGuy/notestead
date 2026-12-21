// M3-AC12 and M3-AC17's last bullet at the handler (docs/test-plans/M3-S6.md; ADR-0008 "Guard against the POST /notes file://
// exfiltration path", CLAUDE.md security rules). Upstream's `POST /notes` copies every `file:` URL it extracts from the note
// (markdown or HTML images and PDF links, `body_html` after HTML parsing, relative URLs resolved against `base_url`) into a
// resource (`upstream:packages/lib/services/rest/routes/notes.ts` downloadMediaFile, cli-v3.7.1), and the route parses the
// multipart `props` field like a JSON body (ClipperServer). The guard checks the parsed value (ADR-0013 point 3).
//   fg01 each `file:` reference, in each of the four fields and in the forms upstream reads, is answered 400 with a JSON
//        `{"error"}` that names the field and `file:`; nothing reaches the CLI.
//   fg02 the same notes without the reference are forwarded (the control that the guard rejects the reference, not the note).
//   fg03 the reference spelled with JSON escapes (`file:`, `FILE:`) is rejected exactly as the plain form: same status,
//        same body (M3-AC17's last bullet).
//   fg04 every path upstream routes to the notes POST handler is guarded: `/api/notes/`, `/api//notes`, `/api/notes/<anything>`,
//        with a query; and a JSON body sent as `text/plain` or with no Content-Type.
//   fg05 a multipart `POST /api/notes` whose `props` holds a `file:` reference is rejected (400); nothing reaches the CLI.
//   fg06 **NEG** GATEWAY_ALLOW_FILE_URLS=true: every fg01 body is forwarded (the guard is what blocks them).
import { afterEach, describe, expect, test } from '@jest/globals';
import { bootServing, call, expectGateway, json, makeGatewayHarness, marker } from '../m3-s6/support.ts';
import type { GatewayBoot, GwResponse } from '../m3-s6/support.ts';

const g = makeGatewayHarness('m3s6-guard');

const bearer = (b: GatewayBoot): Record<string, string> => ({ Authorization: `Bearer ${b.token}` });
const fixture = 'file:///tmp/nst-m3s6-fixture.txt';

interface Variant {
	id: string;
	field: 'body' | 'body_html' | 'image_data_url' | 'base_url';
	note: Record<string, string>;
	// The same note without the reference.
	clean: Record<string, string>;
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
];

const post = (b: GatewayBoot, m: string, tag: string, body: string | Buffer, headers: Record<string, string> = { 'Content-Type': 'application/json' }, path = '/api/notes'): Promise<GwResponse> =>
	call(b.ctx, { method: 'POST', path: `${path}${path.includes('?') ? '&' : '?'}${m}=${tag}`, headers: { ...bearer(b), ...headers }, body });

const expectRejected = (r: GwResponse, field: string): void => {
	expectGateway(r);
	expect({ status: r.status, type: String(r.headers['content-type'] ?? '') }).toEqual({ status: 400, type: expect.stringMatching(/^application\/json\b/) });
	const error = String(json(r).error ?? '');
	expect(error).toContain(field);
	expect(error.toLowerCase()).toContain('file:');
};

describe('M3-AC12 the gateway rejects POST /notes bodies that reference file:', () => {
	afterEach(async () => {
		await g.cleanup();
	});

	test('fg01 each reference, in each field and form, → 400 naming the field and file:; nothing forwarded', async () => {
		const b = await bootServing(g);
		const m = marker('fg01');
		for (const v of variants) {
			const r = await post(b, m, v.id, JSON.stringify(v.note));
			expectGateway(r);
			expect({ id: v.id, status: r.status }).toEqual({ id: v.id, status: 400 });
			expectRejected(r, v.field);
		}
		expect(b.stub.with(m)).toEqual([]);
	});

	test('fg02 control: the same notes without the reference are forwarded', async () => {
		const b = await bootServing(g);
		const m = marker('fg02');
		for (const v of variants) {
			const r = await post(b, m, v.id, JSON.stringify(v.clean));
			expectGateway(r);
			expect({ id: v.id, status: r.status }).toEqual({ id: v.id, status: 200 });
		}
		expect(b.stub.with(m).map(s => s.query.get(m))).toEqual(variants.map(v => v.id));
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

	test('fg05 a multipart POST /api/notes whose props reference file: → 400; nothing forwarded', async () => {
		const b = await bootServing(g);
		const m = marker('fg05');
		const boundary = '----nstm3s6fg05';
		const body = Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="props"\r\n\r\n${JSON.stringify(variants[0].note)}\r\n--${boundary}--\r\n`, 'utf8');
		const r = await post(b, m, 'multipart', body, { 'Content-Type': `multipart/form-data; boundary=${boundary}` });
		expectGateway(r);
		expect(r.status).toBe(400);
		expect(b.stub.with(m)).toEqual([]);
	});

	test('fg06 NEG GATEWAY_ALLOW_FILE_URLS=true: every fg01 body is forwarded unchanged in value', async () => {
		const b = await bootServing(g, { gatewayEnv: { GATEWAY_ALLOW_FILE_URLS: 'true' } });
		const m = marker('fg06');
		for (const v of variants) {
			const r = await post(b, m, v.id, JSON.stringify(v.note));
			expectGateway(r);
			expect({ id: v.id, status: r.status }).toEqual({ id: v.id, status: 200 });
		}
		const seen = b.stub.with(m);
		expect(seen.map(s => s.query.get(m))).toEqual(variants.map(v => v.id));
		for (const [i, s] of seen.entries()) expect(JSON.parse(s.body.toString('latin1'))).toEqual(variants[i].note);
	});
});
