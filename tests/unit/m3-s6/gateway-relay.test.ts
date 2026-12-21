// M3-AC11 "response bodies and status codes equal a direct call", and the M3-AC17 handler half (docs/test-plans/M3-S6.md).
// The stub stands in for the CLI's Data API: what it answers is the direct call's answer, byte for byte.
//   rl01 status, body bytes and Content-Type are relayed unchanged for a JSON 200, a JSON 404, a JSON 500 (upstream's error shape),
//        the text/plain `/ping` answer and an empty 200; the path after `/api` reaches the CLI unchanged (also below a resource id).
//   rl02 a binary file answer (`GET /resources/:id/file`): every byte, Content-Type and Content-Disposition relayed.
//   rl03 GET, POST, PUT and DELETE are forwarded with their method; a DELETE's answer is relayed.
//   rl04 the CLI resets the connection mid-request (it died): 502, and the gateway keeps serving (ADR-0003 A7 §2).
//   eh01 (M3-AC17) a raw UTF-8 JSON `POST /notes` and `PUT /notes/:id` reach the CLI as ASCII-only bytes whose JSON.parse equals the
//        client's; the forwarded Content-Length (when set) equals the forwarded length. Also when the client sends it chunked.
//   eh02 (M3-AC17) multipart bodies are forwarded byte for byte (a `POST /resources` whose file part is not valid UTF-8 and whose
//        props are non-ASCII), with the client's Content-Type (boundary) unchanged.
//   eh03 (M3-AC17, I-S6-7) "multipart" is what the CLI treats as multipart (a Content-Type that starts with `multipart/form-data`,
//        upstream ClipperServer): a JSON body sent with `Multipart/Form-Data` or with no Content-Type is re-escaped.
//   cap01 (M3-AC17 "under the size cap", Q-S6-4) a body one byte over `gatewayMaxBodyBytes` is answered 413 and never forwarded
//        (Content-Length and chunked); a body of exactly the cap is forwarded; the cap admits the M2-AC21 1 MiB note.
import { afterEach, describe, expect, test } from '@jest/globals';
import { bootServing, call, expectGateway, json, loadGatewayModule, makeGatewayHarness, marker } from './support.ts';
import type { GatewayBoot, StubRequest } from './support.ts';

const g = makeGatewayHarness('m3s6-relay');

const bearer = (b: GatewayBoot): Record<string, string> => ({ Authorization: `Bearer ${b.token}` });
const isAscii = (buf: Buffer): boolean => buf.every(x => x < 0x80);
const MiB = 1024 * 1024;

describe('M3-S6 the gateway relays the CLI\'s answers unchanged and handles bodies (M3-AC11, M3-AC17)', () => {
	afterEach(async () => {
		await g.cleanup();
	});

	test('rl01 status, body bytes and Content-Type of JSON 200/404/500, text /ping and an empty 200 are relayed; the path is kept', async () => {
		const b = await bootServing(g);
		const m = marker('rl01');
		const answers: Record<string, { status: number; type: string; body: string }> = {
			'/notes/0123456789abcdef0123456789abcdef': { status: 200, type: 'application/json', body: '{"id":"0123456789abcdef0123456789abcdef","title":"Grüße ✓","body":"x"}' },
			'/notes/ffffffffffffffffffffffffffffffff': { status: 404, type: 'application/json', body: '{"error":"Not Found"}' },
			'/folders/broken': { status: 500, type: 'application/json', body: '{"error":"Internal Server Error: boom\\n\\nError: boom\\n    at x (y.js:1:1)"}' },
			'/ping': { status: 200, type: 'text/plain', body: 'JoplinClipperServer' },
			'/tags/abc/notes': { status: 200, type: 'text/plain', body: '' },
		};
		b.stub.respond(r => {
			const a = answers[r.path];
			return a && r.url.includes(m) ? { status: a.status, headers: { 'Content-Type': a.type, 'Access-Control-Allow-Origin': '*' }, body: a.body } : undefined;
		});
		for (const [path, a] of Object.entries(answers)) {
			const r = await call(b.ctx, { path: `/api${path}?${m}=1`, headers: bearer(b) });
			expectGateway(r);
			expect({ path, status: r.status, type: String(r.headers['content-type']), body: r.text }).toEqual({ path, status: a.status, type: a.type, body: a.body });
		}
		expect(b.stub.with(m).map(r => r.path)).toEqual(Object.keys(answers));
	});

	test('rl02 a binary file answer: every byte, Content-Type and Content-Disposition relayed', async () => {
		const b = await bootServing(g);
		const m = marker('rl02');
		const bytes = Buffer.from(Array.from({ length: 4096 }, (_, i) => (i * 37 + 11) % 256));
		b.stub.respond(r => (r.url.includes(m)
			? { status: 200, headers: { 'Content-Type': 'application/octet-stream', 'Content-disposition': 'attachment; filename=file', 'Content-Length': bytes.length }, body: bytes }
			: undefined));
		const r = await call(b.ctx, { path: `/api/resources/0123456789abcdef0123456789abcdef/file?${m}=1`, headers: bearer(b) });
		expectGateway(r);
		expect(r.status).toBe(200);
		expect(r.body.equals(bytes)).toBe(true);
		expect(r.headers['content-type']).toBe('application/octet-stream');
		expect(r.headers['content-disposition']).toBe('attachment; filename=file');
	});

	test('rl03 GET, POST, PUT and DELETE are forwarded with their method; the answers are relayed', async () => {
		const b = await bootServing(g);
		const m = marker('rl03');
		for (const method of ['GET', 'POST', 'PUT', 'DELETE']) {
			const r = await call(b.ctx, { method, path: `/api/tags?${m}=${method}`, headers: { ...bearer(b), 'Content-Type': 'application/json' }, body: method === 'POST' || method === 'PUT' ? '{"title":"t"}' : undefined });
			expectGateway(r);
			expect(r.status).toBe(200);
			expect(json(r)).toMatchObject({ stub: true, method, path: '/tags' });
		}
		expect(b.stub.with(m).map(r => r.method)).toEqual(['GET', 'POST', 'PUT', 'DELETE']);
	});

	test('rl04 the CLI resets the connection: 502; the next request is served', async () => {
		const b = await bootServing(g);
		const m = marker('rl04');
		b.stub.respond(r => (r.url.includes(`${m}=reset`) ? 'reset' : undefined));
		const r = await call(b.ctx, { path: `/api/notes?${m}=reset`, headers: bearer(b) });
		expectGateway(r);
		expect(r.status).toBe(502);
		const next = await call(b.ctx, { path: `/api/notes?${m}=next`, headers: bearer(b) });
		expect(next.status).toBe(200);
	});
	const noteJson = '{"title":"Grüße 日本語","body":"Привет 😀\\n\u2028 שלום","parent_id":""}';

	const expectEscapedForward = (seen: StubRequest, clientBody: Buffer): void => {
		expect(isAscii(seen.body)).toBe(true);
		expect(JSON.parse(seen.body.toString('latin1'))).toEqual(JSON.parse(clientBody.toString('utf8')));
		const length = seen.headers['content-length'];
		if (length !== undefined) expect(Number(length)).toBe(seen.body.length);
	};

	test('eh01 raw UTF-8 JSON POST /notes and PUT /notes/:id reach the CLI ASCII-only with the same parsed value (also chunked)', async () => {
		const b = await bootServing(g);
		const m = marker('eh01');
		const body = Buffer.from(noteJson, 'utf8');
		const cases: [string, string, boolean][] = [['POST', `/api/notes?${m}=post`, false], ['PUT', `/api/notes/0123456789abcdef0123456789abcdef?${m}=put`, false], ['POST', `/api/notes?${m}=chunked`, true]];
		for (const [method, path, chunked] of cases) {
			const r = await call(b.ctx, { method, path, headers: { ...bearer(b), 'Content-Type': 'application/json' }, body, chunked });
			expectGateway(r);
			expect(r.status).toBe(200);
		}
		const seen = b.stub.with(m);
		expect(seen.map(r => r.method)).toEqual(['POST', 'PUT', 'POST']);
		for (const s of seen) expectEscapedForward(s, body);
	});

	test('eh02 multipart bodies are forwarded byte for byte with their Content-Type', async () => {
		const b = await bootServing(g);
		const m = marker('eh02');
		const boundary = '----nstm3s6boundary7MA4YWxkTrZu0gW';
		const file = Buffer.concat([Buffer.from([0xff, 0xfe, 0x00, 0xc3, 0x28, 0xe2, 0x82]), Buffer.from('Grüße', 'utf8'), Buffer.from(Array.from({ length: 300 }, (_, i) => i % 256))]);
		const body = Buffer.concat([
			Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="props"\r\n\r\n{"title":"Pièce jointe ✓"}\r\n`, 'utf8'),
			Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="data"; filename="x.bin"\r\nContent-Type: application/octet-stream\r\n\r\n`, 'utf8'),
			file,
			Buffer.from(`\r\n--${boundary}--\r\n`, 'utf8'),
		]);
		const type = `multipart/form-data; boundary=${boundary}`;
		const r = await call(b.ctx, { method: 'POST', path: `/api/resources?${m}=1`, headers: { ...bearer(b), 'Content-Type': type }, body });
		expectGateway(r);
		expect(r.status).toBe(200);
		const seen = b.stub.with(m);
		expect(seen).toHaveLength(1);
		expect(seen[0].body.equals(body)).toBe(true);
		expect(seen[0].headers['content-type']).toBe(type);
	});

	test('eh03 a JSON body with `Multipart/Form-Data` (not upstream\'s multipart) or without Content-Type is re-escaped', async () => {
		const b = await bootServing(g);
		const m = marker('eh03');
		const body = Buffer.from(noteJson, 'utf8');
		for (const [i, headers] of ([{ 'Content-Type': 'Multipart/Form-Data; boundary=x' }, {}] as Record<string, string>[]).entries()) {
			const r = await call(b.ctx, { method: 'PUT', path: `/api/notes/0123456789abcdef0123456789abcdef?${m}=${i}`, headers: { ...bearer(b), ...headers }, body });
			expectGateway(r);
			expect(r.status).toBe(200);
		}
		const seen = b.stub.with(m);
		expect(seen).toHaveLength(2);
		for (const s of seen) expectEscapedForward(s, body);
	});

	test('cap01 a body over the cap is answered 413 and never forwarded; exactly the cap is forwarded; the cap admits a 1 MiB note', async () => {
		const { gatewayMaxBodyBytes } = await loadGatewayModule();
		if (typeof gatewayMaxBodyBytes !== 'number') throw new Error('Missing seam (M3-S6 §Seams 6, Q-S6-4): gateway.ts exports no gatewayMaxBodyBytes (the request body cap in bytes)');
		const cap = gatewayMaxBodyBytes;
		// The M2-AC21 note: 1 MiB of body text plus its JSON envelope, sent raw (the client's bytes count, ADR-0013 Consequences).
		expect(cap).toBeGreaterThanOrEqual(MiB + 4096);
		const b = await bootServing(g);
		const m = marker('cap01');
		const sized = (n: number): Buffer => {
			const head = '{"title":"cap","body":"';
			const tail = '"}';
			return Buffer.from(head + 'a'.repeat(n - head.length - tail.length) + tail, 'utf8');
		};
		const exact = sized(cap);
		const over = sized(cap + 1);
		expect([exact.length, over.length]).toEqual([cap, cap + 1]);
		const ok = await call(b.ctx, { method: 'PUT', path: `/api/notes/0123456789abcdef0123456789abcdef?${m}=exact`, headers: { ...bearer(b), 'Content-Type': 'application/json' }, body: exact });
		expectGateway(ok);
		expect(ok.status).toBe(200);
		for (const chunked of [false, true]) {
			const r = await call(b.ctx, { method: 'PUT', path: `/api/notes/0123456789abcdef0123456789abcdef?${m}=over${chunked ? 'c' : ''}`, headers: { ...bearer(b), 'Content-Type': 'application/json' }, body: over, chunked });
			expect({ chunked, status: r.status }).toEqual({ chunked, status: 413 });
		}
		expect(b.stub.with(m).map(r => r.query.get(m))).toEqual(['exact']);
		expect(b.stub.with(m)[0].body.length).toBe(cap);
	});
});
