// M4-AC8, the client half (docs/test-plans/M4-S7.md; ADR-0008 "Guard against the POST /notes file:// exfiltration path"; ADR-0004
// R-M4 §6; CLAUDE.md security rules). notestead-mcp/data-api-client with a mocked transport (its `fetch` option). fb01 (M4-S2) proves the
// fallback never ASKS the client for such a request; these rows prove the client itself can't send one, whoever asks.
//   pn01 post(access, '/notes', { title, <field> }) for each of body, body_html, image_data_url and base_url rejects with the typed
//        error PostNotesBodyError (seam Z3; a DataApiError), naming the field and holding none of its value; nothing is sent.
//   pn02 the same refusal for the spellings upstream's POST branch also reads: a trailing slash (`/notes/`), an id (`/notes/:id`:
//        upstream's POST branch ignores the id), a field whose value is null or '', all four fields at once, and a multipart POST
//        whose props hold a body.
//   pn03 NEG (the control that the guard is what blocks): POST /notes with metadata only (title, parent_id, is_todo, todo_due) is sent
//        once; PUT /notes/:id with a body is sent; POST /folders and POST /tags with a `body` key are sent (the guard is /notes only).
import { describe, expect, jest, test } from '@jest/globals';
import { access, loadClientModule, requireClientSeam } from '../m4-s1a/support.ts';
import type { DataApiClient, FetchLike } from '../m4-s1a/support.ts';

const forbidden = ['body', 'body_html', 'image_data_url', 'base_url'] as const;
const marker = 'nstvaluemarker';
const ok = (): Response => new Response('{"id":"0123456789abcdef0123456789abcdef"}', { status: 200, headers: { 'Content-Type': 'application/json' } });

interface ErrorModule {
	PostNotesBodyError?: new (...args: never[]) => Error;
	DataApiError?: new (...args: never[]) => Error;
}

const loadTyped = async (): Promise<{ PostNotesBodyError: new (...args: never[]) => Error; DataApiError: new (...args: never[]) => Error }> => {
	const mod = await import(requireClientSeam()) as ErrorModule;
	if (typeof mod.PostNotesBodyError !== 'function') throw new Error('Missing seam (docs/test-plans/M4-S7.md §Seams Z3): notestead-mcp/data-api-client exports no PostNotesBodyError (extends DataApiError, with `field`)');
	if (typeof mod.DataApiError !== 'function') throw new Error('notestead-mcp/data-api-client exports no DataApiError');
	return { PostNotesBodyError: mod.PostNotesBodyError, DataApiError: mod.DataApiError };
};

const caught = async (run: () => Promise<unknown>): Promise<unknown> => {
	try {
		await run();
		return 'sent';
	} catch (error) {
		return error;
	}
};

describe('M4-AC8 the Data API client refuses POST /notes with a body (unit)', () => {
	const setup = async (): Promise<{ c: DataApiClient; fetch: jest.Mock<FetchLike> }> => {
		const { createDataApiClient } = await loadClientModule();
		const fetch = jest.fn<FetchLike>(async () => ok());
		return { c: createDataApiClient({ fetch }), fetch };
	};

	test('pn01 each of body, body_html, image_data_url, base_url → PostNotesBodyError naming the field, without its value; nothing sent', async () => {
		const { PostNotesBodyError, DataApiError } = await loadTyped();
		const { c, fetch } = await setup();
		const out: Record<string, unknown>[] = [];
		for (const field of forbidden) {
			const error = await caught(() => c.post(access(1), '/notes', { title: 'pn01', parent_id: '', [field]: `![x](file:///data/profile/database.sqlite) ${marker}` }));
			const e = error as { message?: unknown; field?: unknown };
			out.push({ field, typed: error instanceof PostNotesBodyError, dataApi: error instanceof DataApiError, fieldProp: e.field, namesField: String(e.message ?? '').includes(field), leaks: String(e.message ?? '').includes(marker) || String(e.message ?? '').includes('database.sqlite') });
		}
		expect({ out, sent: fetch.mock.calls.length }).toEqual({ out: forbidden.map(field => ({ field, typed: true, dataApi: true, fieldProp: field, namesField: true, leaks: false })), sent: 0 });
	});

	test('pn02 /notes/, /notes/:id, null and empty values, all four fields, and a multipart props body are refused the same way', async () => {
		const { PostNotesBodyError } = await loadTyped();
		const { c, fetch } = await setup();
		const cases: [string, () => Promise<unknown>][] = [
			['/notes/ trailing slash', () => c.post(access(2), '/notes/', { title: 'pn02', body: 'x' })],
			['/notes/:id', () => c.post(access(2), '/notes/0123456789abcdef0123456789abcdef', { body: 'x' })],
			['body: null', () => c.post(access(2), '/notes', { title: 'pn02', body: null })],
			['body_html: empty', () => c.post(access(2), '/notes', { title: 'pn02', body_html: '' })],
			['all four', () => c.post(access(2), '/notes', { title: 'pn02', body: 'a', body_html: 'b', image_data_url: 'c', base_url: 'd' })],
			['multipart props body', () => c.postMultipart(access(2), '/notes', { props: { title: 'pn02', body: 'x' }, file: { name: 'a.png', mime: 'image/png', data: new Uint8Array([1, 2, 3]) } })],
		];
		const out: Record<string, unknown>[] = [];
		for (const [what, run] of cases) out.push({ what, typed: (await caught(run)) instanceof PostNotesBodyError });
		expect({ out, sent: fetch.mock.calls.length }).toEqual({ out: cases.map(([what]) => ({ what, typed: true })), sent: 0 });
	});

	test('pn03 NEG metadata-only POST /notes, PUT /notes/:id with a body, POST /folders and /tags with a body key are all sent', async () => {
		const { c, fetch } = await setup();
		const results = [
			await caught(() => c.post(access(3), '/notes', { title: 'pn03', parent_id: '', is_todo: 1, todo_due: 1767225600000 })),
			await caught(() => c.put(access(3), '/notes/0123456789abcdef0123456789abcdef', { body: '![x](:/0123456789abcdef0123456789abcdef)' })),
			await caught(() => c.post(access(3), '/folders', { title: 'pn03', body: 'not a note' })),
			await caught(() => c.post(access(3), '/tags', { title: 'pn03', body: 'not a note' })),
		];
		const sent = fetch.mock.calls.map(([url, init]) => `${init?.method ?? 'GET'} ${new URL(url).pathname.replace(/[0-9a-f]{32}/g, ':id')}`);
		expect({ errors: results.filter(r => r instanceof Error).map(r => (r as Error).name), sent }).toEqual({ errors: [], sent: ['POST /notes', 'PUT /notes/:id', 'POST /folders', 'POST /tags'] });
	});
});
