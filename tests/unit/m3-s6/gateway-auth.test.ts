// M3-AC11 authentication and the token swap (docs/test-plans/M3-S6.md; ADR-0003 Decision 5, ADR-0008: constant-time compare,
// never logged, separate from api.token). Real HTTP to the supervisor's endpoint and to a stub of the CLI's Data API.
//   au01 `Authorization: Bearer <gateway token>` → forwarded with exactly one `token` query parameter, the internal api.token of the
//        current `server start`; the gateway token is nowhere in the forwarded URL; the answer is relayed (200).
//   au02 `?token=<gateway token>` (drop-in form) → the same; every other query parameter arrives unchanged and in order.
//   au03 **NEG** no token at all → 403; nothing reaches the CLI.
//   au04 **NEG** a wrong token of the gateway token's length, a shorter and a longer one, an empty `?token=`, `Bearer` with nothing,
//        `Basic <gateway token>`, a lower/upper-case-changed token → 403 each (never 500: a length mismatch must not throw);
//        nothing reaches the CLI.
//   au05 **NEG** the internal api.token itself, as `?token=` and as Bearer → 403; nothing reaches the CLI. Its 403 body is the
//        same as a wrong token's (no oracle telling the internal token apart), and no 403 body contains any presented value.
//   au06 after a cycle (a new `server start`, a new api.token, ADR-0008 rotation) the gateway forwards with the new token, and the
//        old internal token stays refused.
import { afterEach, describe, expect, test } from '@jest/globals';
import { bootServing, call, expectForwardedWithInternalToken, expectGateway, makeGatewayHarness, marker, sameLengthWrong } from './support.ts';
import { cycleUntilBack } from '../m3-s3/support.ts';

const g = makeGatewayHarness('m3s6-auth');

describe('M3-AC11 gateway authentication', () => {
	afterEach(async () => {
		await g.cleanup();
	});

	test('au01 Bearer gateway token → forwarded with the internal token only; answer relayed', async () => {
		const b = await bootServing(g);
		const m = marker('au01');
		const r = await call(b.ctx, { path: `/api/notes?fields=id,title&${m}=1`, headers: { Authorization: `Bearer ${b.token}` } });
		expectGateway(r);
		expect(r.status).toBe(200);
		const seen = b.stub.with(m);
		expect(seen).toHaveLength(1);
		expect(seen[0].method).toBe('GET');
		expect(seen[0].path).toBe('/notes');
		expectForwardedWithInternalToken(seen[0], b.internal(), b.token);
	});

	test('au02 ?token=<gateway token> → the same; other query parameters unchanged and in order', async () => {
		const b = await bootServing(g);
		const m = marker('au02');
		const r = await call(b.ctx, { path: `/api/notes?fields=id,title&order_by=title&token=${b.token}&order_dir=ASC&limit=2&page=1&${m}=x` });
		expectGateway(r);
		expect(r.status).toBe(200);
		const seen = b.stub.with(m);
		expect(seen).toHaveLength(1);
		expectForwardedWithInternalToken(seen[0], b.internal(), b.token);
		const others = [...seen[0].query.entries()].filter(([k]) => k !== 'token');
		expect(others).toEqual([['fields', 'id,title'], ['order_by', 'title'], ['order_dir', 'ASC'], ['limit', '2'], ['page', '1'], [m, 'x']]);
	});

	test('au03 NEG no token → 403, nothing reaches the CLI', async () => {
		const b = await bootServing(g);
		const m = marker('au03');
		for (const path of [`/api/notes?${m}=1`, `/api/ping?${m}=2`, `/api/folders?${m}=3`]) {
			const r = await call(b.ctx, { path });
			expectGateway(r);
			expect({ path, status: r.status }).toEqual({ path, status: 403 });
		}
		expect(b.stub.with(m)).toEqual([]);
	});

	test('au04 NEG wrong tokens of any length or form → 403 (never 500), nothing reaches the CLI', async () => {
		const b = await bootServing(g);
		const m = marker('au04');
		const wrong = [
			{ headers: { Authorization: `Bearer ${sameLengthWrong(b.token)}` } },
			{ headers: { Authorization: `Bearer ${b.token.slice(0, 40)}` } },
			{ headers: { Authorization: `Bearer ${b.token}00` } },
			{ headers: { Authorization: 'Bearer ' } },
			{ headers: { Authorization: 'Bearer' } },
			{ headers: { Authorization: `Basic ${b.token}` } },
			{ headers: { Authorization: `Bearer ${b.token.toUpperCase()}` } },
			{ query: `token=${sameLengthWrong(b.token)}` },
			{ query: `token=${b.token.slice(1)}` },
			{ query: 'token=' },
		];
		for (const [i, w] of wrong.entries()) {
			const r = await call(b.ctx, { path: `/api/notes?${'query' in w ? `${w.query}&` : ''}${m}=${i}`, headers: 'headers' in w ? w.headers : {} });
			expectGateway(r);
			expect({ i, status: r.status }).toEqual({ i, status: 403 });
		}
		expect(b.stub.with(m)).toEqual([]);
	});

	test('au05 NEG the internal api.token is refused (query and Bearer); its 403 body equals a wrong token\'s and echoes nothing', async () => {
		const b = await bootServing(g);
		const m = marker('au05');
		const internal = b.internal();
		const viaQuery = await call(b.ctx, { path: `/api/notes?token=${internal}&${m}=1` });
		const viaBearer = await call(b.ctx, { path: `/api/notes?${m}=2`, headers: { Authorization: `Bearer ${internal}` } });
		const wrong = await call(b.ctx, { path: `/api/notes?token=${sameLengthWrong(b.token)}&${m}=3` });
		const missing = await call(b.ctx, { path: `/api/notes?${m}=4` });
		for (const r of [viaQuery, viaBearer, wrong, missing]) expectGateway(r);
		expect([viaQuery.status, viaBearer.status, wrong.status, missing.status]).toEqual([403, 403, 403, 403]);
		expect(viaQuery.text).toBe(wrong.text);
		expect(viaBearer.text).toBe(wrong.text);
		for (const r of [viaQuery, viaBearer, wrong, missing]) {
			expect(r.text).not.toContain(internal);
			expect(r.text).not.toContain(b.token);
			expect(r.text).not.toContain(sameLengthWrong(b.token));
		}
		expect(b.stub.with(m)).toEqual([]);
	});

	test('au06 after a cycle (new api.token) the gateway forwards with the new token; the old internal token stays refused', async () => {
		const b = await bootServing(g);
		const before = b.internal();
		await cycleUntilBack(b.ctx);
		const after = b.internal();
		expect(after).not.toBe(before);
		const m = marker('au06');
		const ok = await call(b.ctx, { path: `/api/notes?${m}=1`, headers: { Authorization: `Bearer ${b.token}` } });
		expectGateway(ok);
		expect(ok.status).toBe(200);
		const seen = b.stub.with(m);
		expect(seen).toHaveLength(1);
		expectForwardedWithInternalToken(seen[0], after, b.token);
		const old = await call(b.ctx, { path: `/api/notes?token=${before}&${m}=2` });
		expect(old.status).toBe(403);
		expect(b.stub.with(m)).toHaveLength(1);
	});
});
