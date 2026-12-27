// M4-AC19 send path and R-M4 §1's "no stored token" (docs/test-plans/M4-S1a.md; ADR-0013, ADR-0004 R-M4 §1, A14 §9). The client
// of notestead-mcp/data-api-client with a mocked transport (its `fetch` option): what it would put on the wire is recorded and checked.
//   cs01 every POST and PUT with a JSON body, on every route the client offers (REST: notes, folders, tags, tags/:id/notes,
//        resources/:id; and the JSON-RPC envelope to upstream `/mcp`), is sent with Content-Type application/json and a body
//        whose bytes are all below 0x80 and which JSON.parse turns back into the value given.
//   cs02 the request goes to `<baseUrl><path>` with the call's query and exactly one `token` parameter, the call's token.
//   cs03 a multipart POST /resources is sent unchanged: multipart/form-data, the file's bytes (non-ASCII bytes included) verbatim.
//   cs04 GET and DELETE carry no body.
//   cs05 no stored token: one client object called with two ApiAccess values, interleaved, sends each call's own base URL and
//        token. NEG: the same check on a client that caches the first ApiAccess (a test-local wrapper) reports the mismatch.
//   cs06 the client's own log lines (if it logs) hold no query, no `token=` and no token value (A14 §9).
import { describe, expect, jest, test } from '@jest/globals';
import { access, bodyBytes, isAscii, loadClientModule } from './support.ts';
import type { ApiAccess, DataApiClient, FetchLike } from './support.ts';

interface Sent {
	url: URL;
	method: string;
	contentType: string;
	body: Buffer;
}

const ok = (): Response => new Response('{"id":"0123456789abcdef0123456789abcdef"}', { status: 200, headers: { 'Content-Type': 'application/json' } });

const recorder = (): { fetch: jest.Mock<FetchLike>; sent: () => Promise<Sent[]> } => {
	const fetchMock = jest.fn<FetchLike>(async () => ok());
	const sent = async (): Promise<Sent[]> => Promise.all(fetchMock.mock.calls.map(async ([url, init]) => {
		const headers = new Headers((init?.headers ?? {}) as ConstructorParameters<typeof Headers>[0]);
		let contentType = headers.get('content-type') ?? '';
		const body = await bodyBytes(init?.body);
		// A FormData body: fetch sets the multipart Content-Type itself.
		if (contentType === '' && init?.body instanceof FormData) contentType = new Response(init.body).headers.get('content-type') ?? '';
		return { url: new URL(url), method: (init?.method ?? 'GET').toUpperCase(), contentType, body };
	}));
	return { fetch: fetchMock, sent };
};

const nonAscii = { title: 'Grüße 中文 😀', body: 'Zeile Δ\n\u2028x\ud800 "q" \\', tags: ['ключ'] };
const jsonContentType = /^application\/json(;\s*charset=utf-8)?$/i;

const jsonCalls = (c: DataApiClient, a: ApiAccess): [string, () => Promise<unknown>, unknown][] => [
	['POST /notes', () => c.post(a, '/notes', { title: nonAscii.title, parent_id: '' }), { title: nonAscii.title, parent_id: '' }],
	['PUT /notes/:id', () => c.put(a, '/notes/0123456789abcdef0123456789abcdef', { body: nonAscii.body }), { body: nonAscii.body }],
	['POST /folders', () => c.post(a, '/folders', { title: nonAscii.title }), { title: nonAscii.title }],
	['PUT /folders/:id', () => c.put(a, '/folders/0123456789abcdef0123456789abcdef', { title: nonAscii.title, parent_id: '' }), { title: nonAscii.title, parent_id: '' }],
	['POST /tags', () => c.post(a, '/tags', { title: nonAscii.tags[0] }), { title: nonAscii.tags[0] }],
	['POST /tags/:id/notes', () => c.post(a, '/tags/0123456789abcdef0123456789abcdef/notes', { id: '0123456789abcdef0123456789abcdee' }), { id: '0123456789abcdef0123456789abcdee' }],
	['PUT /resources/:id', () => c.put(a, '/resources/0123456789abcdef0123456789abcdef', { title: nonAscii.title }), { title: nonAscii.title }],
	['JSON-RPC to /mcp', () => c.mcp(a, { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'create_note', arguments: nonAscii } }), { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'create_note', arguments: nonAscii } }],
];

describe('M4-AC19 the notestead-mcp/data-api-client send path (ADR-0013, R-M4 §1)', () => {
	test('cs01 every JSON POST/PUT, REST and the /mcp envelope: application/json, ASCII-only bytes, JSON.parse equals the value', async () => {
		const { createDataApiClient } = await loadClientModule();
		const rec = recorder();
		const c = createDataApiClient({ fetch: rec.fetch });
		const a = access(1);
		const calls = jsonCalls(c, a);
		for (const [, run] of calls) await run();
		const sent = await rec.sent();
		expect(sent).toHaveLength(calls.length);
		const report = sent.map((s, i) => {
			let parsed: unknown;
			try {
				parsed = JSON.parse(s.body.toString('utf8'));
			} catch {
				parsed = '(not JSON)';
			}
			return { route: calls[i][0], method: s.method, contentType: jsonContentType.test(s.contentType), ascii: isAscii(s.body), equal: JSON.stringify(parsed) === JSON.stringify(calls[i][2]) };
		});
		expect(report).toEqual(calls.map(([route]) => ({ route, method: route.startsWith('PUT') ? 'PUT' : 'POST', contentType: true, ascii: true, equal: true })));
	});

	test('cs02 each request goes to <baseUrl><path> with its query and exactly one token parameter, the call\'s token; /mcp is <baseUrl>/mcp', async () => {
		const { createDataApiClient } = await loadClientModule();
		const rec = recorder();
		const c = createDataApiClient({ fetch: rec.fetch });
		const a = access(2);
		await c.get(a, '/notes', { fields: 'id,title', limit: 5 });
		await c.mcp(a, { jsonrpc: '2.0', id: 2, method: 'tools/list' });
		const [g, m] = await rec.sent();
		const base = new URL(a.baseUrl);
		expect({ origin: g.url.origin, path: g.url.pathname, fields: g.url.searchParams.get('fields'), limit: g.url.searchParams.get('limit'), tokens: g.url.searchParams.getAll('token') })
			.toEqual({ origin: base.origin, path: '/notes', fields: 'id,title', limit: '5', tokens: [a.token] });
		expect({ origin: m.url.origin, path: m.url.pathname, tokens: m.url.searchParams.getAll('token') }).toEqual({ origin: base.origin, path: '/mcp', tokens: [a.token] });
	});

	test('cs03 a multipart POST /resources is sent unchanged: multipart/form-data, the file bytes verbatim', async () => {
		const { createDataApiClient } = await loadClientModule();
		const rec = recorder();
		const c = createDataApiClient({ fetch: rec.fetch });
		const data = Buffer.concat([Buffer.from('\x89PNG\r\n\x1a\n', 'latin1'), Buffer.from(Array.from({ length: 256 }, (_, i) => i)), Buffer.from('Grüße', 'utf8')]);
		await c.postMultipart(access(3), '/resources', { props: { title: 'a.png' }, file: { name: 'a.png', mime: 'image/png', data } });
		const [s] = await rec.sent();
		expect({ method: s.method, path: s.url.pathname, multipart: /^multipart\/form-data;\s*boundary=/i.test(s.contentType), fileBytesVerbatim: s.body.includes(data) })
			.toEqual({ method: 'POST', path: '/resources', multipart: true, fileBytesVerbatim: true });
	});

	test('cs04 GET and DELETE carry no body', async () => {
		const { createDataApiClient } = await loadClientModule();
		const rec = recorder();
		const c = createDataApiClient({ fetch: rec.fetch });
		await c.get(access(4), '/folders');
		await c.delete(access(4), '/notes/0123456789abcdef0123456789abcdef');
		expect((await rec.sent()).map(s => [s.method, s.body.length])).toEqual([['GET', 0], ['DELETE', 0]]);
	});

	// The row's check: for calls made with the given accesses in order, the base URL and token each request was sent with.
	const tokenRow = async (c: DataApiClient, rec: ReturnType<typeof recorder>, accesses: ApiAccess[]): Promise<{ wanted: string; sent: string }[]> => {
		for (const [i, a] of accesses.entries()) {
			if (i % 2 === 0) await c.get(a, '/notes', { limit: 1 });
			else await c.put(a, '/notes/0123456789abcdef0123456789abcdef', { title: 'x' });
		}
		const sent = await rec.sent();
		return accesses.map((a, i) => ({ wanted: `${new URL(a.baseUrl).origin} ${a.token}`, sent: `${sent[i].url.origin} ${sent[i].url.searchParams.getAll('token').join(',')}` }));
	};

	test('cs05 no stored token: one client, two ApiAccess values interleaved, each request carries its own call\'s base URL and token; NEG a caching client fails the row', async () => {
		const { createDataApiClient } = await loadClientModule();
		const a1 = access(5);
		const a2 = access(6);
		const order = [a1, a2, a1, a2, a2, a1];
		const rec = recorder();
		const rows = await tokenRow(createDataApiClient({ fetch: rec.fetch }), rec, order);
		expect(rows.filter(r => r.wanted !== r.sent)).toEqual([]);
		// NEG: a client that keeps the first ApiAccess it saw.
		const recNeg = recorder();
		const real = createDataApiClient({ fetch: recNeg.fetch });
		let first: ApiAccess | undefined;
		const pin = (a: ApiAccess): ApiAccess => {
			first ??= a;
			return first;
		};
		const caching: DataApiClient = {
			get: (a, p, q) => real.get(pin(a), p, q),
			post: (a, p, j, q) => real.post(pin(a), p, j, q),
			put: (a, p, j, q) => real.put(pin(a), p, j, q),
			delete: (a, p, q) => real.delete(pin(a), p, q),
			postMultipart: (a, p, parts) => real.postMultipart(pin(a), p, parts),
			mcp: (a, m) => real.mcp(pin(a), m),
		};
		const negRows = await tokenRow(caching, recNeg, order);
		expect(negRows.filter(r => r.wanted !== r.sent).length).toBe(3);
	});

	test('cs06 the client\'s own log lines hold no query, no token= and no token value', async () => {
		const { createDataApiClient } = await loadClientModule();
		const lines: string[] = [];
		const rec = recorder();
		const c = createDataApiClient({ fetch: rec.fetch, log: line => lines.push(line) });
		const a = access(7);
		await c.get(a, '/search', { query: 'nstsecretsearchterm' });
		await c.put(a, '/notes/0123456789abcdef0123456789abcdef', { body: 'x' });
		rec.fetch.mockImplementationOnce(async () => new Response('{"error":"Internal"}', { status: 500, headers: { 'Content-Type': 'application/json' } }));
		await c.get(a, '/notes', { fields: 'id' }).catch(() => undefined);
		expect(lines.filter(l => l.includes('?') || /token=/i.test(l) || l.includes(a.token) || l.includes('nstsecretsearchterm'))).toEqual([]);
	});
});
