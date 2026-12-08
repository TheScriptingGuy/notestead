// The raw access-request parser of the contract layer (FLAKE-2 F2-4, docs/test-plans/M2-S4.md): C02 compares each variant's
// exact request line, so the query stays; only a `token` value is replaced (defence in depth, Caddy already redacts it).
import { describe, expect, test } from '@jest/globals';
import { parseAccessRequests } from '../../contract/support/accessRequests.ts';

const access = (over: { uri?: string; method?: string; ts?: number; logger?: string } = {}): string => JSON.stringify({
	level: 'info',
	ts: over.ts ?? 1763700000.5,
	logger: over.logger ?? 'http.log.access.log0',
	msg: 'handled request',
	request: { remote_ip: '10.0.2.100', method: over.method ?? 'GET', host: '127.0.0.1:8080', uri: over.uri ?? '/', headers: { 'User-Agent': ['x'] } },
	status: 404,
	size: 10,
});

describe('raw access requests', () => {
	test('ar-01 an access line gives its method, raw uri and time in milliseconds', () => {
		expect(parseAccessRequests(access({ uri: '/joplin-server/shares/abc', ts: 1763700000.5 }))).toEqual([{ method: 'GET', uri: '/joplin-server/shares/abc', ts: 1763700000500 }]);
	});

	test('ar-02 a HEAD request keeps its method', () => {
		expect(parseAccessRequests(access({ method: 'HEAD', uri: '/x' }))).toEqual([{ method: 'HEAD', uri: '/x', ts: 1763700000500 }]);
	});

	test('ar-03 a percent-encoded path and a // path are kept verbatim', () => {
		const text = [access({ uri: '/joplin-server/%73hares/abc' }), access({ uri: '/joplin-server//shares/abc' }), access({ uri: '/joplin-server/api/%2e%2e/shares/abc' })].join('\n');
		expect(parseAccessRequests(text).map(e => e.uri)).toEqual(['/joplin-server/%73hares/abc', '/joplin-server//shares/abc', '/joplin-server/api/%2e%2e/shares/abc']);
	});

	test('ar-04 the query is kept: ?note_id= verbatim', () => {
		expect(parseAccessRequests(access({ uri: '/joplin-server/shares/abc?note_id=0123456789abcdef0123456789abcdef' }))[0].uri).toBe('/joplin-server/shares/abc?note_id=0123456789abcdef0123456789abcdef');
	});

	test('ar-05 the value of a token query parameter is replaced with ***, other parameters stay', () => {
		const [a, b, c] = parseAccessRequests([
			access({ uri: '/api/ping?token=secretvalue' }),
			access({ uri: '/api/ping?x=1&token=secretvalue&y=2' }),
			access({ uri: '/api/ping?note_id=7' }),
		].join('\n'));
		expect(a.uri).toBe('/api/ping?token=***');
		expect(b.uri).toBe('/api/ping?x=1&token=***&y=2');
		expect(c.uri).toBe('/api/ping?note_id=7');
		expect(JSON.stringify([a, b, c])).not.toContain('secretvalue');
	});

	test('ar-06 lines that are not JSON or not access entries are skipped, the others keep their order', () => {
		const text = ['starting up', '', '{"level":"info","logger":"tls","msg":"x"}', access({ uri: '/a' }), '{not json', access({ logger: 'http.log.error', uri: '/err' }), access({ uri: '/b', method: 'POST' })].join('\n');
		expect(parseAccessRequests(text).map(e => `${e.method} ${e.uri}`)).toEqual(['GET /a', 'POST /b']);
		expect(parseAccessRequests('')).toEqual([]);
		expect(parseAccessRequests(JSON.stringify({ logger: 'http.log.access.log0' }))).toEqual([]);
	});

	// FLAKE-2 minor (FL1-U05): a query key is matched after percent-decoding and without case, the way a server reads it; the key is kept as written.
	test('ar-07 a token key in any case or percent-encoding has its value replaced, the key stays as written', () => {
		const cases: [string, string][] = [
			['/api/ping?TOKEN=secretvalue', '/api/ping?TOKEN=***'],
			['/api/ping?Token=secretvalue&y=2', '/api/ping?Token=***&y=2'],
			['/api/ping?%74oken=secretvalue', '/api/ping?%74oken=***'],
			['/api/ping?x=1&to%6Ben=secretvalue', '/api/ping?x=1&to%6Ben=***'],
			['/api/ping?%54%4F%4B%45%4E=secretvalue', '/api/ping?%54%4F%4B%45%4E=***'],
		];
		const parsed = parseAccessRequests(cases.map(([uri]) => access({ uri })).join('\n'));
		expect(parsed.map(e => e.uri)).toEqual(cases.map(([, expected]) => expected));
		expect(JSON.stringify(parsed)).not.toContain('secretvalue');
	});

	test('ar-08 NEG: keys that only look like token stay verbatim, and a malformed key neither throws nor is decoded', () => {
		const uris = ['/api/ping?tokens=a', '/api/ping?x_token=b', '/api/ping?notatoken=c', '/api/ping?%74okens=d', '/api/ping?token', '/api/ping?%E0%A4%A=e'];
		expect(parseAccessRequests(uris.map(uri => access({ uri })).join('\n')).map(e => e.uri)).toEqual(uris);
	});
});
