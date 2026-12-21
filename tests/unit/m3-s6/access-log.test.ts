// M3-AC13 unit (docs/test-plans/M3-S6.md; ADR-0008: the gateway token is never logged; CLAUDE.md: redact query strings in all
// logs). Every line the supervisor writes is captured (its `write` sink).
//   lg01 after gateway requests with the gateway token (Bearer and `?token=`), a wrong token (both forms), the internal api.token
//        (both forms) and none, no log line contains any of those values, a `token=` with a value, or the value of another
//        query parameter (the query string is not logged, I-S6-5). **Control (non-vacuous):** each request has its own access
//        line with the method, its path and its status code (I-S6-5).
import { afterEach, describe, expect, test } from '@jest/globals';
import { bootServing, call, expectGateway, makeGatewayHarness, marker, sameLengthWrong } from './support.ts';

const g = makeGatewayHarness('m3s6-log');

describe('M3-AC13 gateway access logs carry no token', () => {
	afterEach(async () => {
		await g.cleanup();
	});

	test('lg01 no token value or query value in any line; one access line per request with method, path and status', async () => {
		const b = await bootServing(g);
		const m = marker('lg01');
		const secretQuery = marker('lgq');
		const wrong = sameLengthWrong(b.token);
		const internal = b.internal();
		const requests: { id: string; path: string; headers?: Record<string, string>; status: number }[] = [
			{ id: 'a', path: `/api/notes/${m}a?fields=id&q=${secretQuery}`, headers: { Authorization: `Bearer ${b.token}` }, status: 200 },
			{ id: 'b', path: `/api/notes/${m}b?token=${b.token}&q=${secretQuery}`, status: 200 },
			{ id: 'c', path: `/api/notes/${m}c?token=${wrong}`, status: 403 },
			{ id: 'd', path: `/api/notes/${m}d`, headers: { Authorization: `Bearer ${wrong}` }, status: 403 },
			{ id: 'e', path: `/api/notes/${m}e?token=${internal}`, status: 403 },
			{ id: 'f', path: `/api/notes/${m}f`, headers: { Authorization: `Bearer ${internal}` }, status: 403 },
			{ id: 'g', path: `/api/notes/${m}g?q=${secretQuery}`, status: 403 },
		];
		for (const r of requests) {
			const res = await call(b.ctx, { path: r.path, headers: r.headers });
			expectGateway(res);
			expect({ id: r.id, status: res.status }).toEqual({ id: r.id, status: r.status });
		}
		const text = b.ctx.lines.join('\n');
		for (const [label, value] of Object.entries({ gatewayToken: b.token, wrong, internal, query: secretQuery })) {
			expect({ label, found: text.includes(value) }).toEqual({ label, found: false });
		}
		expect(b.ctx.lines.filter(l => /token=(?!\[redacted\]|REDACTED)[^\s&"'<>]+/i.test(l))).toEqual([]);
		for (const r of requests) {
			const lines = b.ctx.lines.filter(l => l.includes(`/notes/${m}${r.id}`));
			expect({ id: r.id, lines: lines.length }).toEqual({ id: r.id, lines: 1 });
			expect(lines[0]).toContain('GET');
			expect(lines[0]).toMatch(new RegExp(`\\b${r.status}\\b`));
		}
	});
});
