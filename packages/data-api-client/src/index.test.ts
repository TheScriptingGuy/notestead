import { createDataApiClient, DataApiError, DataApiHttpError, DataApiUnreachableError, errorOf, toAsciiJson } from './index.ts';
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

		test('joins a base path prefix and the path as text, the query after and the token last', async () => {
			urls.length = 0;
			const client = createDataApiClient({ fetch: fetchMock });
			await client.get({ baseUrl: 'http://h:8080/api', token: 'tk' }, '/notes', { fields: 'id', limit: 1 });
			await client.get({ baseUrl: 'http://h:8080/api/', token: 'tk' }, '/notes');
			await client.get({ baseUrl: 'http://h:8080', token: 'tk' }, '/notes');
			expect(urls).toEqual(['http://h:8080/api/notes?fields=id&limit=1&token=tk', 'http://h:8080/api/notes?token=tk', 'http://h:8080/notes?token=tk']);
		});

		test('refuses dot segments in any spelling and escaped slashes, with and without a prefix, and sends nothing', async () => {
			urls.length = 0;
			const client = createDataApiClient({ fetch: fetchMock });
			const paths = ['/../mcp', '/%2e%2e/mcp', '/%2E%2E/mcp', '/.%2e/mcp', '/notes/../../mcp', '/./notes', '/notes/..%2fmcp', '/a%5cb'];
			for (const baseUrl of ['http://h:8080/api', 'http://h:8080']) {
				for (const path of paths) await expect(client.get({ baseUrl, token: 'tk' }, path)).rejects.toThrow(DataApiError);
			}
			expect(urls).toEqual([]);
		});

		test('refuses a base URL whose prefix is not plain', async () => {
			const client = createDataApiClient({ fetch: fetchMock });
			for (const baseUrl of ['http://h:8080/a/../b', 'http://h:8080/a%2fb', 'http://h:8080/api?x=1', 'http://h:8080//api']) await expect(client.get({ baseUrl, token: 'tk' }, '/notes')).rejects.toThrow(DataApiError);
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

		describe('errors and bytes', () => {
			const a: ApiAccess = { baseUrl: 'http://127.0.0.1:1111', token: 'secrettoken' };

			test('a request that gets no answer is a DataApiUnreachableError (a DataApiError) that names no URL', async () => {
				const failing: FetchLike = async url => {
					throw new Error(`connect failed ${url}`);
				};
				const error = await createDataApiClient({ fetch: failing }).get(a, '/notes').catch((e: Error) => e);
				expect(error).toBeInstanceOf(DataApiUnreachableError);
				expect(error).toBeInstanceOf(DataApiError);
				expect((error as Error).message).not.toContain('127.0.0.1');
			});

			test('an HTTP error holds the status and the error string of the body, and errorOf reads only a string', () => {
				expect(errorOf({ status: 503, json: { error: 'busy' }, text: '' })).toBe('busy');
				expect(errorOf({ status: 503, json: { error: 5 }, text: '' })).toBeUndefined();
				expect(errorOf({ status: 503, text: 'nope' })).toBeUndefined();
				const error = new DataApiHttpError('GET', '/notes', 503, 'busy');
				expect({ status: error.status, error: error.error, message: error.message }).toEqual({ status: 503, error: 'busy', message: 'Data API GET /notes -> 503' });
			});

			test('getBytes returns the body undecoded, with the token last in the query', async () => {
				const bytes = Uint8Array.from([0, 255, 128, 10]);
				const seen: string[] = [];
				const fetchBytes: FetchLike = async url => {
					seen.push(url);
					return new Response(bytes, { status: 200 });
				};
				const out = await createDataApiClient({ fetch: fetchBytes }).getBytes(a, '/resources/x/file');
				expect({ status: out.status, bytes: [...out.bytes], url: seen[0] }).toEqual({ status: 200, bytes: [...bytes], url: 'http://127.0.0.1:1111/resources/x/file?token=secrettoken' });
			});
		});
	});
});
