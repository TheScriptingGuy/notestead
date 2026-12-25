// Harness self-test for M4-S5's additions to the stub Data API (tests/unit/m4-s2/support.ts; docs/test-plans/M4-S5.md §Fixtures F1). These pass
// before the feature exists: they prove that a RED row fails because the tool is missing, not because the stub mishandles multipart or filters.
//   hs01 POST /resources through data-api-client's postMultipart (fetch's FormData, as the product sends it): the stub splits the parts, keeps the
//        bytes exactly (binary, every byte value), stores the props title and the mime from the file name's extension (upstream's rule, not the
//        part's Content-Type), and answers the resource; GET /resources/:id/file returns the same bytes.
//   hs02 StubOptions.upstreamFilters: GET /notes hides trashed notes and conflict copies unless include_deleted=1 / include_conflicts=1;
//        GET /folders hides trashed notebooks unless include_deleted=1. Off (the default), nothing is hidden, as before M4-S5.
import { afterEach, describe, expect, test } from '@jest/globals';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { repo } from '../m4-s7/support.ts';
import { startStub } from '../m4-s2/support.ts';
import type { Stub } from '../m4-s2/support.ts';

interface Client {
	postMultipart: (a: { baseUrl: string; token: string }, path: string, parts: { props: Record<string, unknown>; file: { name: string; mime: string; data: Uint8Array } }) => Promise<{ status: number; json?: unknown }>;
	get: (a: { baseUrl: string; token: string }, path: string, query?: Record<string, string>) => Promise<{ status: number; json?: unknown }>;
	getBytes: (a: { baseUrl: string; token: string }, path: string) => Promise<{ status: number; bytes: Uint8Array }>;
}
const client = async (): Promise<Client> => ((await import(join(repo, 'packages', 'data-api-client', 'src', 'index.ts'))) as { createDataApiClient: () => Client }).createDataApiClient();
const sha = (b: Uint8Array): string => createHash('sha256').update(b).digest('hex');

describe('M4-S5 stub Data API harness (multipart, upstream filters)', () => {
	let stub: Stub | undefined;
	afterEach(async () => {
		await stub?.close();
		stub = undefined;
	});

	test('hs01 multipart POST /resources: parts split, bytes exact, title from props, mime from the file name; the file reads back', async () => {
		stub = await startStub({});
		const c = await client();
		const access = { baseUrl: stub.url, token: 'nsths01' };
		const bytes = Buffer.concat([Buffer.from(Array.from({ length: 256 }, (_, i) => i)), Buffer.from('\r\n--not-a-boundary\r\n')]);
		const r = await c.postMultipart(access, '/resources', { props: { title: 'Fotó 写真 (1).png' }, file: { name: 'Fotó 写真 (1).png', mime: 'application/x-nst', data: bytes } });
		const item = (r.json ?? {}) as { id?: string; title?: string; mime?: string; size?: number };
		const req = stub.requests[stub.requests.length - 1];
		const file = await c.getBytes(access, `/resources/${item.id}/file`);
		expect({
			status: r.status, title: item.title, mime: item.mime, size: item.size,
			parts: (req.multipart ?? []).map(p => ({ name: p.name, filename: p.filename ?? null, contentType: p.contentType ?? null })).sort((a, b) => a.name.localeCompare(b.name)),
			stored: sha(stub.files.get(String(item.id)) ?? Buffer.alloc(0)), readBack: { status: file.status, sha: sha(file.bytes) },
		}).toEqual({
			status: 200, title: 'Fotó 写真 (1).png', mime: 'image/png', size: bytes.length,
			parts: [{ name: 'data', filename: 'Fotó 写真 (1).png', contentType: 'application/x-nst' }, { name: 'props', filename: null, contentType: null }],
			stored: sha(bytes), readBack: { status: 200, sha: sha(bytes) },
		});
	});

	test('hs02 upstreamFilters: trashed notes and conflict copies only on request; trashed notebooks only with include_deleted; off: nothing hidden', async () => {
		const c = await client();
		const run = async (on: boolean): Promise<Record<string, string>> => {
			stub = await startStub({ upstreamFilters: on });
			const access = { baseUrl: stub.url, token: 'nsths02' };
			stub.notes.set('a'.repeat(32), { id: 'a'.repeat(32), title: 'trashed', deleted_time: 5 });
			stub.notes.set('b'.repeat(32), { id: 'b'.repeat(32), title: 'conflict', is_conflict: 1 });
			stub.notes.set('c'.repeat(32), { id: 'c'.repeat(32), title: 'live' });
			stub.folders.set('d'.repeat(32), { id: 'd'.repeat(32), title: 'trashed nb', deleted_time: 5 });
			stub.folders.set('e'.repeat(32), { id: 'e'.repeat(32), title: 'live nb' });
			const list = async (path: string, q: Record<string, string>): Promise<string> => (((await c.get(access, path, q)).json as { items: { id: string }[] }).items.map(i => i.id[0]).sort().join(''));
			const out = {
				plain: await list('/notes', {}), deleted: await list('/notes', { include_deleted: '1' }), conflicts: await list('/notes', { include_conflicts: '1' }),
				both: await list('/notes', { include_deleted: '1', include_conflicts: '1' }), folders: await list('/folders', {}), foldersDeleted: await list('/folders', { include_deleted: '1' }),
			};
			await stub.close();
			stub = undefined;
			return out;
		};
		expect({ on: await run(true), off: await run(false) }).toEqual({
			on: { plain: 'c', deleted: 'ac', conflicts: 'bc', both: 'abc', folders: 'e', foldersDeleted: 'de' },
			off: { plain: 'abc', deleted: 'abc', conflicts: 'abc', both: 'abc', folders: 'de', foldersDeleted: 'de' },
		});
	});
});
