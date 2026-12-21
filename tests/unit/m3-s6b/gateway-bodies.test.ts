// M3-S6b (docs/test-plans/M3-S6.md): the M3-AC17 handler half and the cap, at the gateway (ADR-0013, ADR-0003 A14 §6).
//   eh01 a raw UTF-8 JSON `POST /notes` and `PUT /notes/:id` reach the CLI as ASCII-only bytes whose JSON.parse equals the
//        client's; the forwarded Content-Length (when set) equals the forwarded length. Also when the client sends it chunked.
//   eh02 multipart bodies are forwarded byte for byte (a `POST /resources` whose file part is not valid UTF-8 and whose props are
//        non-ASCII), with the client's Content-Type (boundary) unchanged.
//   eh03 (I-S6-7) "multipart" is what the CLI treats as multipart (a Content-Type that starts with `multipart/form-data`, upstream
//        ClipperServer): a JSON body sent with `Multipart/Form-Data` or with no Content-Type is re-escaped.
//   cap01 (ADR-0003 A14 §6, S6b RED round) `gatewayMaxBodyBytes` is 10 MiB (10 485 760) and `gatewayMaxUploadBytes` 100 MiB
//        (104 857 600). JSON `PUT /notes/:id` of exactly 10 MiB is forwarded, also when it is 10 MiB of 2-byte characters (the cap
//        counts the client's bytes before escaping, so the forwarded body is longer); 10 MiB + 1 → 413 (Content-Length and chunked).
//        A multipart `PUT /notes/:id` over 10 MiB → 413 (the notes route always has the 10 MiB cap). Multipart `POST /resources`
//        of exactly 100 MiB is forwarded byte for byte; 100 MiB + 1 → 413 (Content-Length and chunked). Every 413 is
//        `{"error":"Request body too large: the gateway accepts at most N bytes"}` (JSON) with `Connection: close`; nothing over a
//        cap is forwarded.
import { afterEach, describe, expect, test } from '@jest/globals';
import { bootServing, call, expectGateway, loadGatewayModule, makeGatewayHarness, marker, send, settleReal } from '../m3-s6/support.ts';
import type { GatewayBoot, GwRequest, GwResponse, StubRequest } from '../m3-s6/support.ts';

const g = makeGatewayHarness('m3s6-bodies');

const bearer = (b: GatewayBoot): Record<string, string> => ({ Authorization: `Bearer ${b.token}` });
const isAscii = (buf: Buffer): boolean => buf.every(x => x < 0x80);
const MiB = 1024 * 1024;

describe('M3-S6b the gateway re-escapes bodies and caps them (M3-AC17)', () => {
	afterEach(async () => {
		await g.cleanup();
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

	test('cap01 A14 §6: 10 MiB for JSON and the notes route, 100 MiB for multipart /resources, counted before escaping; the 413', async () => {
		const mod = await loadGatewayModule();
		if (typeof mod.gatewayMaxBodyBytes !== 'number' || typeof mod.gatewayMaxUploadBytes !== 'number') {
			throw new Error('Missing seam (M3-S6 §Seams S6b, A14 §6): gateway.ts exports gatewayMaxBodyBytes and gatewayMaxUploadBytes (the caps in bytes)');
		}
		expect({ body: mod.gatewayMaxBodyBytes, upload: mod.gatewayMaxUploadBytes }).toEqual({ body: 10 * MiB, upload: 100 * MiB });
		const cap = 10 * MiB;
		const upload = 100 * MiB;
		const b = await bootServing(g);
		const m = marker('cap01');
		// Bounded by real time, not by a turn budget: up to 100 MiB travel over loopback (M3-S6a r1, tm02).
		const big = (req: GwRequest): Promise<GwResponse> => settleReal(send(b.ctx.sup.health, req), 120_000);
		const note = `/api/notes/0123456789abcdef0123456789abcdef?${m}=`;
		const json = { ...bearer(b), 'Content-Type': 'application/json' };
		const tooLarge = (n: number): string => JSON.stringify({ error: `Request body too large: the gateway accepts at most ${n} bytes` });
		const expect413 = (id: string, r: GwResponse, n: number): void => {
			expectGateway(r);
			expect({ id, status: r.status, type: String(r.headers['content-type'] ?? ''), connection: r.headers.connection, body: r.status === 413 ? JSON.parse(r.text) as unknown : r.text.slice(0, 120) })
				.toEqual({ id, status: 413, type: expect.stringMatching(/^application\/json\b/), connection: 'close', body: JSON.parse(tooLarge(n)) as unknown });
		};
		const sized = (n: number, filler: string): Buffer => {
			const head = Buffer.from('{"title":"cap","body":"', 'utf8');
			const tail = Buffer.from('"}', 'utf8');
			const unit = Buffer.from(filler, 'utf8');
			const room = n - head.length - tail.length;
			const fill = Buffer.alloc(room, 'a');
			const units = Math.floor(room / unit.length);
			for (let k = 0; k < units; k++) unit.copy(fill, k * unit.length);
			return Buffer.concat([head, fill, tail]);
		};
		const exact = sized(cap, 'a');
		const exactWide = sized(cap, 'é');
		const over = sized(cap + 1, 'a');
		expect([exact.length, exactWide.length, over.length]).toEqual([cap, cap, cap + 1]);
		for (const [id, body] of [['exact', exact], ['exact-wide', exactWide]] as [string, Buffer][]) {
			const r = await big({ method: 'PUT', path: `${note}${id}`, headers: json, body });
			expectGateway(r);
			expect({ id, status: r.status }).toEqual({ id, status: 200 });
		}
		for (const chunked of [false, true]) expect413(`over${chunked ? '-chunked' : ''}`, await big({ method: 'PUT', path: `${note}over${chunked ? 'c' : ''}`, headers: json, body: over, chunked }), cap);
		// The notes route keeps 10 MiB for multipart too.
		const boundary = '----nstm3s6cap01';
		const multipart = (n: number): Buffer => {
			const head = Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="props"\r\n\r\n{"title":"cap"}\r\n--${boundary}\r\nContent-Disposition: form-data; name="data"; filename="x.bin"\r\nContent-Type: application/octet-stream\r\n\r\n`, 'utf8');
			const tail = Buffer.from(`\r\n--${boundary}--\r\n`, 'utf8');
			return Buffer.concat([head, Buffer.alloc(n - head.length - tail.length, 7), tail]);
		};
		const mpType = { ...bearer(b), 'Content-Type': `multipart/form-data; boundary=${boundary}` };
		expect413('notes-multipart-over', await big({ method: 'PUT', path: `${note}mpnotes`, headers: mpType, body: multipart(cap + 1) }), cap);
		// Multipart /resources: 100 MiB.
		const up = multipart(upload);
		const ok = await big({ method: 'POST', path: `/api/resources?${m}=upload-exact`, headers: mpType, body: up });
		expectGateway(ok);
		expect({ id: 'upload-exact', status: ok.status }).toEqual({ id: 'upload-exact', status: 200 });
		const upOver = multipart(upload + 1);
		for (const chunked of [false, true]) expect413(`upload-over${chunked ? '-chunked' : ''}`, await big({ method: 'POST', path: `/api/resources?${m}=upover${chunked ? 'c' : ''}`, headers: mpType, body: upOver, chunked }), upload);
		const seen = b.stub.with(m);
		expect(seen.map(r => r.query.get(m))).toEqual(['exact', 'exact-wide', 'upload-exact']);
		expect(seen[0].body.length).toBe(cap);
		// Escaped after the cap: 2-byte characters become 6-byte `\u00e9`, so the forwarded body is longer than the cap.
		expect(seen[1].body.length).toBeGreaterThan(cap);
		expect(seen[2].body.equals(up)).toBe(true);
	}, 300_000);
});
