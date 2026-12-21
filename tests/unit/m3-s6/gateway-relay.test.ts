// M3-AC11 "response bodies and status codes equal a direct call" (docs/test-plans/M3-S6.md).
// The stub stands in for the CLI's Data API: what it answers is the direct call's answer, byte for byte.
//   rl01 status, body bytes and Content-Type are relayed unchanged for a JSON 200, a JSON 404, a JSON 500 (upstream's error shape),
//        the text/plain `/ping` answer and an empty 200; the path after `/api` reaches the CLI unchanged (also below a resource id);
//        the CLI's `Access-Control-Allow-Origin: *` is dropped (ADR-0003 A14 §5). Every route here is on the allow-list (A14 §4).
//   rl02 a binary file answer (`GET /resources/:id/file`): every byte, Content-Type and Content-Disposition relayed.
//   rl03 GET, POST, PUT and DELETE are forwarded with their method; a DELETE's answer is relayed.
//   rl04 the CLI resets the connection mid-request (it died): 502, and the gateway keeps serving (ADR-0003 A7 §2).
//   (eh01–eh03 and cap01 moved to tests/unit/m3-s6b/gateway-bodies.test.ts: M3-S6b.)
import { afterEach, describe, expect, test } from '@jest/globals';
import { bootServing, call, expectGateway, json, makeGatewayHarness, marker } from './support.ts';
import type { GatewayBoot } from './support.ts';

const g = makeGatewayHarness('m3s6-relay');

const bearer = (b: GatewayBoot): Record<string, string> => ({ Authorization: `Bearer ${b.token}` });

describe('M3-AC11 the gateway relays the CLI\'s answers unchanged', () => {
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
			expect({ path, cors: Object.keys(r.headers).filter(k => k.startsWith('access-control-')) }).toEqual({ path, cors: [] });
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
});
