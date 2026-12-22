// M3-AC13 unit (docs/test-plans/M3-S6.md; ADR-0003 A14 §9; ADR-0008: the gateway token is never logged; CLAUDE.md: redact query
// strings in all logs). Every line the supervisor writes is captured (its `write` sink: `<ISO time> <line>`).
//   lg01 after gateway requests with the gateway token (Bearer and `?token=`), a wrong token (both forms), the internal api.token
//        (both forms), none, and a refused route, no log line contains any of those values, a `token=` with a value, or the value
//        of another query parameter. **Control (non-vacuous):** each request has exactly one access line, in the format
//        `gateway <METHOD> <path> <status> <ms> ms`, the path with its `/api` prefix and without the query, whatever the outcome
//        (200, 403, 404).
//   lg02 a path over 200 characters is cut at 200 characters with `…` in the line. (A14 §9 also percent-encodes bytes outside
//        printable ASCII. Node's HTTP parser answers 400 itself to a request target holding such a byte (DEL, é, any byte ≥ 0x80),
//        before any handler runs, so that rule cannot be reached through the endpoint; it is a code-review item.)
import { afterEach, describe, expect, test } from '@jest/globals';
import { bootServing, call, expectGateway, makeGatewayHarness, marker, sameLengthWrong } from './support.ts';

const g = makeGatewayHarness('m3s6-log');

const escapeRe = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
// The access line after the supervisor's timestamp.
const accessLine = (method: string, path: string, status: number): RegExp => new RegExp(`^\\S+ gateway ${method} ${escapeRe(path)} ${status} \\d+ ms$`);

describe('M3-AC13 gateway access lines carry no token (ADR-0003 A14 §9)', () => {
	afterEach(async () => {
		await g.cleanup();
	});

	test('lg01 no token value or query value in any line; exactly one line per request, `gateway <METHOD> <path> <status> <ms> ms`', async () => {
		const b = await bootServing(g);
		const m = marker('lg01');
		const secretQuery = marker('lgq');
		const wrong = sameLengthWrong(b.token);
		const internal = b.internal();
		const requests: { id: string; method?: string; route?: string; query?: string; headers?: Record<string, string>; status: number }[] = [
			{ id: 'a', query: `fields=id&q=${secretQuery}`, headers: { Authorization: `Bearer ${b.token}` }, status: 200 },
			{ id: 'b', query: `token=${b.token}&q=${secretQuery}`, status: 200 },
			{ id: 'c', query: `token=${wrong}`, status: 403 },
			{ id: 'd', headers: { Authorization: `Bearer ${wrong}` }, status: 403 },
			{ id: 'e', query: `token=${internal}`, status: 403 },
			{ id: 'f', headers: { Authorization: `Bearer ${internal}` }, status: 403 },
			{ id: 'g', query: `q=${secretQuery}`, status: 403 },
			{ id: 'h', route: 'mcp', query: `q=${secretQuery}`, headers: { Authorization: `Bearer ${b.token}` }, status: 404 },
			{ id: 'i', method: 'DELETE', headers: { Authorization: `Bearer ${b.token}` }, status: 200 },
		];
		const pathOf = (r: { id: string; route?: string }): string => `/api/${r.route ?? 'notes'}/${m}${r.id}`;
		for (const r of requests) {
			const res = await call(b.ctx, { method: r.method ?? 'GET', path: `${pathOf(r)}${r.query ? `?${r.query}` : ''}`, headers: r.headers });
			expectGateway(res);
			expect({ id: r.id, status: res.status }).toEqual({ id: r.id, status: r.status });
		}
		const text = b.ctx.lines.join('\n');
		for (const [label, value] of Object.entries({ gatewayToken: b.token, wrong, internal, query: secretQuery })) {
			expect({ label, found: text.includes(value) }).toEqual({ label, found: false });
		}
		expect(b.ctx.lines.filter(l => /token=(?!\[redacted\]|REDACTED)[^\s&"'<>]+/i.test(l))).toEqual([]);
		for (const r of requests) {
			const lines = b.ctx.lines.filter(l => l.includes(`${m}${r.id}`));
			expect({ id: r.id, lines }).toEqual({ id: r.id, lines: [expect.stringMatching(accessLine(r.method ?? 'GET', pathOf(r), r.status))] });
		}
	});

	test('lg02 the logged path is cut at 200 characters with …', async () => {
		const b = await bootServing(g);
		const m = marker('lg02');
		const long = `/api/notes/${m}l${'z'.repeat(300)}`;
		const r2 = await call(b.ctx, { path: long, headers: { Authorization: `Bearer ${b.token}` } });
		expectGateway(r2);
		const longLines = b.ctx.lines.filter(l => l.includes(`${m}l`));
		expect(longLines).toHaveLength(1);
		const logged = /^\S+ gateway GET (\S+) \d{3} \d+ ms$/.exec(longLines[0])?.[1] ?? '';
		expect(logged.endsWith('…')).toBe(true);
		expect(long.startsWith(logged.slice(0, -1))).toBe(true);
		expect([200, 201]).toContain([...logged].length);
	});
});
