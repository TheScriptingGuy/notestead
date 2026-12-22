// M3-AC11 authentication and the token swap (docs/test-plans/M3-S6.md; ADR-0003 Decision 5 and A14 §3, ADR-0008). Real HTTP to the
// supervisor's endpoint and to a stub of the CLI's Data API.
//   au01 `Authorization: Bearer <gateway token>` → forwarded with exactly one `token` query parameter, the internal api.token of the
//        current `server start`; the gateway token is nowhere in the forwarded URL; the answer is relayed (200). The scheme is
//        matched case-insensitively and may be followed by several spaces.
//   au02 `?token=<gateway token>` → the same. The forwarded query is the client's with every `token` parameter removed, the other
//        parameters in their order and raw spelling (`%2B`, `+`, a parameter without `=`), and `token=<internal>` appended last.
//        `%74oken=` is a `token` parameter (decoded as Node's querystring decodes names) and is removed too.
//   au03 **NEG** no credential → 403 (the one body, JSON), for every method, `OPTIONS` (a browser preflight) and `GET /ping`
//        included; nothing reaches the CLI.
//   au04 **NEG** wrong credentials of any length or form → 403 (never 500); nothing reaches the CLI. `Basic` alone is no credential.
//   au05 **NEG** the internal api.token itself, as `?token=` and as Bearer → the same 403 body as a wrong token's; no 403 body echoes
//        a presented value; nothing reaches the CLI.
//   au06 after a cycle (a new api.token) the gateway forwards with the new token; the old internal token stays refused.
//   au07 **NEG** every presented credential must match: a Bearer and a `?token=` that disagree (either way round), two `token`
//        parameters that disagree, `%74oken=<wrong>` next to a valid `?token=`, an empty `token=` next to a valid one, and two
//        Authorization headers, a valid Bearer and a wrong or empty one → 403.
//        Control: a Bearer and a `?token=` that agree, and a `Basic` header next to a valid `?token=` → forwarded.
//   au08 the 403 is answered before the body is read: a POST whose Content-Length announces 1 MiB and that has sent 1 KiB gets
//        its 403 (with `Connection: close`); the stub saw nothing.
import { afterEach, describe, expect, test } from '@jest/globals';
import {
	bootServing, call, expect403, expectForwardedWithInternalToken, expectGateway, makeGatewayHarness, marker, rawQuery, sameLengthWrong,
} from './support.ts';
import { cycleUntilBack } from '../m3-s3/support.ts';

const g = makeGatewayHarness('m3s6-auth');

describe('M3-AC11 gateway authentication (ADR-0003 A14 §3)', () => {
	afterEach(async () => {
		await g.cleanup();
	});

	test('au01 Bearer gateway token → forwarded with the internal token only; answer relayed; scheme case-insensitive', async () => {
		const b = await bootServing(g);
		const m = marker('au01');
		for (const [i, scheme] of ['Bearer ', 'bearer ', 'BEARER   '].entries()) {
			const r = await call(b.ctx, { path: `/api/notes?fields=id,title&${m}=${i}`, headers: { Authorization: `${scheme}${b.token}` } });
			expectGateway(r);
			expect({ scheme, status: r.status }).toEqual({ scheme, status: 200 });
		}
		const seen = b.stub.with(m);
		expect(seen).toHaveLength(3);
		for (const s of seen) {
			expect(s.method).toBe('GET');
			expect(s.path).toBe('/notes');
			expectForwardedWithInternalToken(s, b.internal(), b.token);
		}
	});

	test('au02 ?token=<gateway token> → the same; the other parameters keep order and raw spelling; token=<internal> is last', async () => {
		const b = await bootServing(g);
		const m = marker('au02');
		const r = await call(b.ctx, { path: `/api/notes?fields=id,title&order_by=title&token=${b.token}&q=a%2Bb+c&flag&${m}=x` });
		expectGateway(r);
		expect(r.status).toBe(200);
		const seen = b.stub.with(m);
		expect(seen).toHaveLength(1);
		expect(rawQuery(seen[0])).toBe(`fields=id,title&order_by=title&q=a%2Bb+c&flag&${m}=x&token=${b.internal()}`);
		// `%74oken` names the parameter `token`: it is a credential, and it is removed from the forwarded query.
		const n = marker('au02b');
		const r2 = await call(b.ctx, { path: `/api/notes?%74oken=${b.token}&${n}=1` });
		expectGateway(r2);
		expect(r2.status).toBe(200);
		const seen2 = b.stub.with(n);
		expect(seen2).toHaveLength(1);
		expect(rawQuery(seen2[0])).toBe(`${n}=1&token=${b.internal()}`);
	});

	test('au03 NEG no credential → 403 for every method, OPTIONS (a preflight) and /ping included; nothing reaches the CLI', async () => {
		const b = await bootServing(g);
		const m = marker('au03');
		const cases: { method: string; path: string; headers?: Record<string, string>; body?: string }[] = [
			{ method: 'GET', path: `/api/notes?${m}=1` },
			{ method: 'GET', path: `/api/ping?${m}=2` },
			{ method: 'GET', path: `/api/folders?${m}=3` },
			{ method: 'HEAD', path: `/api/notes?${m}=4` },
			{ method: 'POST', path: `/api/notes?${m}=5`, headers: { 'Content-Type': 'application/json' }, body: '{"title":"x"}' },
			{ method: 'PUT', path: `/api/notes/0123456789abcdef0123456789abcdef?${m}=6`, headers: { 'Content-Type': 'application/json' }, body: '{"title":"x"}' },
			{ method: 'DELETE', path: `/api/notes/0123456789abcdef0123456789abcdef?${m}=7` },
			{ method: 'OPTIONS', path: `/api/notes?${m}=8`, headers: { Origin: 'https://evil.example.test', 'Access-Control-Request-Method': 'GET', 'Access-Control-Request-Headers': 'authorization' } },
		];
		for (const c of cases) {
			const r = await call(b.ctx, c);
			expectGateway(r);
			if (c.method === 'HEAD') expect({ method: c.method, status: r.status }).toEqual({ method: c.method, status: 403 });
			else expect403(r, `${c.method} ${c.path}`);
			expect(Object.keys(r.headers).filter(k => k.startsWith('access-control-'))).toEqual([]);
		}
		expect(b.stub.with(m)).toEqual([]);
	});

	test('au04 NEG wrong credentials of any length or form → 403 (never 500), nothing reaches the CLI', async () => {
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
			{ headers: { Authorization: `Bearer ${b.token} x` } },
			{ headers: { Authorization: `Bearer${b.token}` } },
			{ query: `token=${sameLengthWrong(b.token)}` },
			{ query: `token=${b.token.slice(1)}` },
			{ query: 'token=' },
			{ query: `token=${'x'.repeat(5000)}` },
		];
		for (const [i, w] of wrong.entries()) {
			const r = await call(b.ctx, { path: `/api/notes?${'query' in w ? `${w.query}&` : ''}${m}=${i}`, headers: 'headers' in w ? w.headers : {} });
			expectGateway(r);
			expect403(r, `case ${i}`);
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
		for (const [label, r] of Object.entries({ viaQuery, viaBearer, wrong, missing })) {
			expectGateway(r);
			expect403(r, label);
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
		expect403(old, 'the old internal token');
		expect(b.stub.with(m)).toHaveLength(1);
	});

	test('au07 NEG every presented credential must match; control: agreeing credentials, and Basic next to a valid ?token=, pass', async () => {
		const b = await bootServing(g);
		const m = marker('au07');
		const wrong = sameLengthWrong(b.token);
		const refused: { path: string; headers?: Record<string, string> }[] = [
			{ path: `/api/notes?token=${wrong}&${m}=1`, headers: { Authorization: `Bearer ${b.token}` } },
			{ path: `/api/notes?token=${b.token}&${m}=2`, headers: { Authorization: `Bearer ${wrong}` } },
			{ path: `/api/notes?token=${b.token}&token=${wrong}&${m}=3` },
			{ path: `/api/notes?token=${wrong}&token=${b.token}&${m}=4` },
			{ path: `/api/notes?token=${b.token}&%74oken=${wrong}&${m}=5` },
			{ path: `/api/notes?token=${b.token}&token=&${m}=6` },
		];
		for (const r of refused) {
			const res = await call(b.ctx, r);
			expectGateway(res);
			expect403(res, r.path);
		}
		// Two Authorization headers, a valid Bearer first (Node keeps only the first in `req.headers`; the gateway must read them all).
		for (const [i, pair] of [[`Bearer ${b.token}`, `Bearer ${wrong}`], [`Bearer ${b.token}`, 'Bearer ']].entries()) {
			const res = await call(b.ctx, { path: `/api/notes?${m}=dup${i}`, headers: { Authorization: pair } });
			expectGateway(res);
			expect403(res, `two Authorization headers ${i}`);
			expect(b.stub.with(`${m}=dup${i}`)).toEqual([]);
		}
		expect(b.stub.with(`${m}=1`).concat(...[2, 3, 4, 5, 6].map(i => b.stub.with(`${m}=${i}`)))).toEqual([]);
		// Controls.
		const agree = await call(b.ctx, { path: `/api/notes?token=${b.token}&${m}=8`, headers: { Authorization: `Bearer ${b.token}` } });
		const basic = await call(b.ctx, { path: `/api/notes?token=${b.token}&${m}=9`, headers: { Authorization: 'Basic dXNlcjpwYXNz' } });
		expect([agree.status, basic.status]).toEqual([200, 200]);
		expect(b.stub.with(`${m}=8`)).toHaveLength(1);
		expect(b.stub.with(`${m}=9`)).toHaveLength(1);
		for (const s of [...b.stub.with(`${m}=8`), ...b.stub.with(`${m}=9`)]) expectForwardedWithInternalToken(s, b.internal(), b.token);
	});

	test('au08 the 403 is answered before the body is read (Connection: close); nothing reaches the CLI', async () => {
		const b = await bootServing(g);
		const m = marker('au08');
		const body = Buffer.alloc(1024 * 1024, 0x61);
		for (const [i, headers] of ([{}, { Authorization: `Bearer ${sameLengthWrong(b.token)}` }] as Record<string, string>[]).entries()) {
			const r = await call(b.ctx, { method: 'POST', path: `/api/notes?${m}=${i}`, headers: { ...headers, 'Content-Type': 'application/json' }, body, partial: 1024 });
			expectGateway(r);
			expect403(r, `case ${i}`);
			expect(String(r.headers.connection ?? '').toLowerCase()).toBe('close');
		}
		expect(b.stub.with(m)).toEqual([]);
	});
});
