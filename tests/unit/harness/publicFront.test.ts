// M2-S8-U02 (docs/test-plans/M2-S8.md D2): `frontRequestFor` decides what the public-front stand-in sends to the stack server for an
// incoming request: the same method, path and query, `Host` kept as the browser sent it, hop-by-hop headers dropped; and `null`
// (the front answers 421) for any other host.
import { frontRequestFor } from '../../e2e/support/publicFront.ts';

const incoming = (headers: Record<string, string | string[] | undefined>, url = '/shares/abc?note_id=x', method = 'GET') => ({ method, url, headers });

describe('M2-S8-U02 frontRequestFor', () => {
	it('keeps method, path, query and Host, and targets the stack server', () => {
		const out = frontRequestFor(incoming({ host: 'joplin.example.test', accept: 'text/html' }), 41234);
		expect(out).toEqual({
			host: '127.0.0.1', port: 41234, method: 'GET', path: '/shares/abc?note_id=x',
			headers: { host: 'joplin.example.test', accept: 'text/html' },
		});
	});

	it('keeps another method and a path with encoded characters verbatim', () => {
		const out = frontRequestFor(incoming({ host: 'joplin.example.test' }, '/api/items/root:/a%2Fb.md:/content', 'PUT'), 1);
		expect(out?.method).toBe('PUT');
		expect(out?.path).toBe('/api/items/root:/a%2Fb.md:/content');
	});

	it('drops the hop-by-hop headers', () => {
		const out = frontRequestFor(incoming({
			host: 'joplin.example.test', connection: 'keep-alive', 'keep-alive': 'timeout=5', 'proxy-connection': 'keep-alive',
			'transfer-encoding': 'chunked', upgrade: 'websocket', cookie: 'a=b',
		}), 1);
		expect(Object.keys(out?.headers ?? {}).sort()).toEqual(['cookie', 'host']);
	});

	it('accepts Host with the port 443 and keeps it as sent', () => {
		const out = frontRequestFor(incoming({ host: 'joplin.example.test:443' }), 1);
		expect(out?.headers.host).toBe('joplin.example.test:443');
	});

	it('returns null for another host', () => {
		expect(frontRequestFor(incoming({ host: 'other.example.test' }), 1)).toBeNull();
		expect(frontRequestFor(incoming({ host: 'joplin.example.test.evil.test' }), 1)).toBeNull();
		expect(frontRequestFor(incoming({ host: '127.0.0.1:8080' }), 1)).toBeNull();
	});

	it('returns null without a Host', () => {
		expect(frontRequestFor(incoming({}), 1)).toBeNull();
		expect(frontRequestFor(incoming({ host: undefined }), 1)).toBeNull();
	});
});
