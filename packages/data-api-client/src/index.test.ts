import { createDataApiClient, toAsciiJson } from './index.ts';
import type { ApiAccess, FetchLike } from './index.ts';

const ok = (): Response => new Response('{"id":"x"}', { status: 200 });

describe('data-api-client', () => {
	describe('toAsciiJson', () => {
		test('writes ASCII only and parses back to the input', () => {
			const value = { title: 'Grüße 中文 😀', lone: '\ud800', nested: { 'clé': ['ключ'] } };
			const out = toAsciiJson(value);
			expect(/^[\x00-\x7f]*$/.test(out)).toBe(true); // eslint-disable-line no-control-regex
			expect(JSON.parse(out)).toEqual(value);
		});

		test('plain ASCII is left as JSON.stringify writes it', () => {
			expect(toAsciiJson({ a: 'b', n: 1 })).toBe('{"a":"b","n":1}');
		});

		test('a value without a JSON form is refused', () => {
			expect(() => toAsciiJson(undefined)).toThrow(TypeError);
		});
	});

	describe('createDataApiClient', () => {
		const urls: string[] = [];
		const fetchMock: FetchLike = async url => {
			urls.push(url);
			return ok();
		};

		test('keeps no token between calls: each request carries its own access', async () => {
			urls.length = 0;
			const client = createDataApiClient({ fetch: fetchMock });
			const a: ApiAccess = { baseUrl: 'http://127.0.0.1:1111', token: 'tokenA' };
			const b: ApiAccess = { baseUrl: 'http://127.0.0.1:2222', token: 'tokenB' };
			await client.get(a, '/notes', { limit: 1 });
			await client.get(b, '/notes');
			await client.get(a, '/folders');
			expect(urls.map(u => [new URL(u).origin, new URL(u).searchParams.getAll('token')])).toEqual([
				['http://127.0.0.1:1111', ['tokenA']], ['http://127.0.0.1:2222', ['tokenB']], ['http://127.0.0.1:1111', ['tokenA']],
			]);
		});

		test('refuses a path that leaves the base URL, carries a query, or a query that sets the token', async () => {
			const client = createDataApiClient({ fetch: fetchMock });
			const a: ApiAccess = { baseUrl: 'http://127.0.0.1:1111', token: 'tokenA' };
			for (const path of ['//evil.example/x', '/notes?x=1', 'notes']) await expect(client.get(a, path)).rejects.toThrow();
			await expect(client.get(a, '/notes', { token: 'other' })).rejects.toThrow();
		});

		test('log lines and errors hold no query and no token', async () => {
			const lines: string[] = [];
			const failing: FetchLike = async url => {
				throw new Error(`connect failed ${url}`);
			};
			const a: ApiAccess = { baseUrl: 'http://127.0.0.1:1111', token: 'secrettoken' };
			await createDataApiClient({ fetch: fetchMock, log: l => lines.push(l) }).get(a, '/notes', { q: 'term' });
			const error = await createDataApiClient({ fetch: failing, log: l => lines.push(l) }).get(a, '/notes').catch((e: Error) => e);
			expect((error as Error).message).not.toContain('secrettoken');
			expect(lines.filter(l => l.includes('secrettoken') || l.includes('?') || l.includes('term'))).toEqual([]);
		});
	});
});
