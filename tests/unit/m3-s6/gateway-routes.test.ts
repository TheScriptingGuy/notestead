// M3-AC11 the documented routes only, and the headers that cross the gateway (docs/test-plans/M3-S6.md; ADR-0003 A14 §4, §5).
//   ro01 **NEG** after authentication, every request target whose route (leading `/`s trimmed, the text up to the next `/`, exact,
//        case-sensitive, not decoded) is not one of ping, notes, folders, tags, resources, search, events, revisions, or whose path
//        holds a `\`, gets the gateway's own 404 `{"error":"Not Found"}` (JSON) and is never forwarded: `/api`, `/api/`, `mcp`
//        (GET and a JSON-RPC POST), `MCP`, `%6dcp`, `auth`, `auth/check?auth_token=…`, `master_keys`, `services`, `\mcp`,
//        `notes\..\mcp`, `Notes`, `notes%2F..`, an unknown route.
//   ro02 **Control:** every allowed route is forwarded, its path unchanged; `/api/notes/../mcp` reaches the CLI as `/notes/../mcp`
//        and `/api//notes` as `//notes` (the route is decided on the forwarded string, never on a normalised one).
//   ro03 authentication comes before routing: a refused route without a token gets the 403, not the 404 (no route oracle).
//   hd01 the CLI receives only Host (127.0.0.1:<its port>), Content-Type and Content-Length (and Node's Connection): never
//        Authorization, Cookie, Origin, Referer, a Cf-* header or any other client header.
//   hd02 the client receives only Content-Type, Content-Disposition and Content-Length from the CLI's answer: every
//        Access-Control-* header, Set-Cookie, Cache-Control, X-Powered-By and any other upstream header is dropped.
//   hd03 an authenticated OPTIONS is forwarded like any request; its answer carries no Access-Control-* header.
import { afterEach, describe, expect, test } from '@jest/globals';
import {
	advance, bootServing, call, expect403, expectGateway, expectGateway404, forwardedHeaderAllowList, makeGatewayHarness, marker, relayedHeaderAllowList,
	unexpectedHeaders,
} from './support.ts';
import type { GatewayBoot } from './support.ts';

const g = makeGatewayHarness('m3s6-routes');

const bearer = (b: GatewayBoot): Record<string, string> => ({ Authorization: `Bearer ${b.token}` });
const allowed = ['ping', 'notes', 'folders', 'tags', 'resources', 'search', 'events', 'revisions'];

describe('M3-AC11 the gateway forwards the documented routes only, with allow-listed headers (ADR-0003 A14 §4, §5)', () => {
	afterEach(async () => {
		await g.cleanup();
	});

	test('ro01 NEG routes outside the allow-list, and paths with a backslash, get the gateway\'s own 404 and are never forwarded', async () => {
		const b = await bootServing(g);
		const m = marker('ro01');
		const internal = b.internal();
		const targets: { method?: string; path: string; body?: string }[] = [
			{ path: `/api?${m}=1` },
			{ path: `/api/?${m}=2` },
			{ path: `/api/mcp?${m}=3` },
			{ method: 'POST', path: `/api/mcp?${m}=4`, body: '{"jsonrpc":"2.0","id":1,"method":"tools/list"}' },
			{ path: `/api/MCP?${m}=5` },
			{ path: `/api/%6dcp?${m}=6` },
			{ method: 'POST', path: `/api/auth?${m}=7`, body: '{}' },
			{ path: `/api/auth/check?auth_token=${internal}&${m}=8` },
			{ path: `/api/master_keys?${m}=9` },
			{ method: 'DELETE', path: `/api/master_keys/0123456789abcdef0123456789abcdef?${m}=10` },
			{ path: `/api/services?${m}=11` },
			{ path: `/api/\\mcp?${m}=12` },
			{ path: `/api/notes\\..\\mcp?${m}=13` },
			{ path: `/api/notes/x\\y?${m}=14` },
			{ path: `/api/Notes?${m}=15` },
			{ path: `/api/notes%2F..?${m}=16` },
			{ path: `/api/nstnosuchroute?${m}=17` },
			{ path: `/api/ping.?${m}=18` },
		];
		for (const t of targets) {
			const r = await call(b.ctx, { method: t.method ?? 'GET', path: t.path, headers: { ...bearer(b), ...(t.body ? { 'Content-Type': 'application/json' } : {}) }, body: t.body });
			expectGateway(r);
			expectGateway404(r, `${t.method ?? 'GET'} ${t.path}`);
		}
		expect(b.stub.requests.filter(r => r.url.includes(m)).map(r => r.url)).toEqual([]);
	});

	test('ro02 control: every allowed route is forwarded with its path unchanged, dot segments and doubled slashes included', async () => {
		const b = await bootServing(g);
		// Past A9's 11 s search floor after the server start, so /search is not held here (the hold is qu03/qu04).
		await advance(20_000);
		const m = marker('ro02');
		const paths = [...allowed.map(r => `/${r}`), '/notes/../mcp', '//notes', '/notes/0123456789abcdef0123456789abcdef/tags', '/search'];
		for (const [i, p] of paths.entries()) {
			const r = await call(b.ctx, { path: `/api${p}?${m}=${i}`, headers: bearer(b) });
			expectGateway(r);
			expect({ p, status: r.status }).toEqual({ p, status: 200 });
		}
		const seen = b.stub.with(m);
		expect(seen.map(r => r.url.slice(0, r.url.indexOf('?')))).toEqual(paths);
	});

	test('ro03 authentication before routing: a refused route without a valid token gets the 403, not the 404', async () => {
		const b = await bootServing(g);
		const m = marker('ro03');
		for (const path of [`/api/mcp?${m}=1`, `/api/auth/check?${m}=2`, `/api/master_keys?${m}=3`, `/api/nstnosuchroute?${m}=4`, `/api?${m}=5`]) {
			const r = await call(b.ctx, { path });
			expectGateway(r);
			expect403(r, path);
		}
		expect(b.stub.with(m)).toEqual([]);
	});

	test('hd01 the CLI receives only Host, Content-Type and Content-Length: no Authorization, Cookie, Origin, Referer, Cf-* or other header', async () => {
		const b = await bootServing(g);
		const m = marker('hd01');
		const clientHeaders = {
			...bearer(b),
			'Content-Type': 'application/json',
			Cookie: 'session=nstcookie',
			Origin: 'https://evil.example.test',
			Referer: 'https://evil.example.test/page',
			'Cf-Connecting-Ip': '203.0.113.9',
			'Cf-Access-Jwt-Assertion': 'nstjwt',
			'X-Forwarded-For': '203.0.113.9',
			'X-Nst-Custom': 'nst',
			'User-Agent': 'nst-test',
			Accept: 'application/json',
		};
		for (const [method, body] of [['GET', undefined], ['PUT', '{"title":"hd01"}'], ['DELETE', undefined]] as const) {
			const r = await call(b.ctx, { method, path: `/api/notes/0123456789abcdef0123456789abcdef?${m}=${method}`, headers: clientHeaders, body });
			expectGateway(r);
			expect({ method, status: r.status }).toEqual({ method, status: 200 });
		}
		const seen = b.stub.with(m);
		expect(seen.map(s => s.method)).toEqual(['GET', 'PUT', 'DELETE']);
		for (const s of seen) {
			expect({ method: s.method, extra: unexpectedHeaders(s.headers, forwardedHeaderAllowList) }).toEqual({ method: s.method, extra: [] });
			expect(s.headers.host).toBe(`127.0.0.1:${b.stub.port}`);
		}
		const put = seen[1];
		expect(put.headers['content-type']).toBe('application/json');
		expect(Number(put.headers['content-length'])).toBe(put.body.length);
	});

	test('hd02 the client receives only Content-Type, Content-Disposition and Content-Length of the CLI\'s answer: no Access-Control-*, Set-Cookie, …', async () => {
		const b = await bootServing(g);
		const m = marker('hd02');
		const bytes = Buffer.from('nst file bytes');
		b.stub.respond(r => (r.url.includes(m)
			? {
				status: 200,
				headers: {
					'Content-Type': 'application/octet-stream',
					'Content-Disposition': 'attachment; filename=file',
					'Content-Length': bytes.length,
					'Access-Control-Allow-Origin': '*',
					'Access-Control-Allow-Credentials': 'true',
					'Access-Control-Allow-Methods': 'GET, POST, OPTIONS, PUT, PATCH, DELETE',
					'Access-Control-Allow-Headers': 'X-Requested-With,content-type',
					'Set-Cookie': 'nst=1',
					'Cache-Control': 'public, max-age=3600',
					'X-Powered-By': 'nst',
					'X-Nst-Upstream': '1',
				},
				body: bytes,
			}
			: undefined));
		const r = await call(b.ctx, { path: `/api/resources/0123456789abcdef0123456789abcdef/file?${m}=1`, headers: bearer(b) });
		expectGateway(r);
		expect(r.status).toBe(200);
		expect(r.body.equals(bytes)).toBe(true);
		expect(r.headers['content-type']).toBe('application/octet-stream');
		expect(r.headers['content-disposition']).toBe('attachment; filename=file');
		expect(unexpectedHeaders(r.headers, relayedHeaderAllowList)).toEqual([]);
	});

	test('hd03 an authenticated OPTIONS is forwarded like any request; its answer carries no Access-Control-* header', async () => {
		const b = await bootServing(g);
		const m = marker('hd03');
		b.stub.respond(r => (r.url.includes(m) ? { status: 200, headers: { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Methods': 'GET, POST, OPTIONS, PUT, PATCH, DELETE' }, body: '' } : undefined));
		const r = await call(b.ctx, { method: 'OPTIONS', path: `/api/notes?${m}=1`, headers: { ...bearer(b), Origin: 'https://evil.example.test', 'Access-Control-Request-Method': 'GET' } });
		expectGateway(r);
		expect(r.status).toBe(200);
		expect(Object.keys(r.headers).filter(k => k.startsWith('access-control-'))).toEqual([]);
		expect(b.stub.with(m).map(s => s.method)).toEqual(['OPTIONS']);
	});
});
