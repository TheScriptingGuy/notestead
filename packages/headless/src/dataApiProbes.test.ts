import { blobPending, createResourceProbe, createSearchProbe } from './dataApiProbes.ts';
import type { FetchJson } from './dataApiProbes.ts';

const api = { baseUrl: 'http://127.0.0.1:1', token: 'tok' };
const id = (n: number): string => n.toString(16).padStart(32, '0');

// A scripted Data API: `routes` maps a path (query included) to a status and body; every request is recorded.
const fake = (routes: Record<string, { status: number; body: unknown }>): { fetchJson: FetchJson; paths: string[] } => {
	const paths: string[] = [];
	return {
		paths,
		fetchJson: async (_api, path) => {
			paths.push(path);
			const hit = routes[path];
			if (!hit) throw new Error(`unscripted ${path}`);
			return hit;
		},
	};
};

const indexable = { id: '', is_conflict: 0, encryption_applied: 0, is_locked: 0, deleted_time: 0 };

describe('the default Data API probes (A9 §1, §2)', () => {
	describe('search probe', () => {
		test('picks the newest indexable note creation in the window and asks the search for id:<X>; the window is read once per start', async () => {
			const found = [true];
			const { fetchJson, paths } = fake({
				'/events': { status: 200, body: { items: [], has_more: false, cursor: '9' } },
				'/events?cursor=4&fields=id,item_type,item_id,type': { status: 200, body: { items: [
					{ id: 5, item_type: 1, item_id: id(1), type: 1 },
					{ id: 6, item_type: 1, item_id: id(2), type: 1 },
					{ id: 7, item_type: 1, item_id: id(2), type: 2 },
					{ id: 8, item_type: 2, item_id: id(3), type: 1 },
					{ id: 9, item_type: 1, item_id: id(4), type: 1 },
					{ id: 10, item_type: 1, item_id: id(5), type: 1 },
				], has_more: false, cursor: '10' } },
				[`/notes/${id(4)}?fields=id,is_conflict,encryption_applied,is_locked,deleted_time`]: { status: 200, body: { ...indexable, deleted_time: 5 } },
				[`/notes/${id(2)}?fields=id,is_conflict,encryption_applied,is_locked,deleted_time`]: { status: 200, body: indexable },
				[`/search?query=${encodeURIComponent(`id:${id(2)}`)}&fields=id`]: { status: 200, body: { items: [] } },
			});
			const probe = createSearchProbe(async (a, p) => {
				if (p.startsWith('/search') && found[0]) return { status: 200, body: { items: [{ id: id(2) }] } };
				return fetchJson(a, p);
			});
			found[0] = false;
			const first = await probe(api, { pingAt: 100, indexedCursor: 4 });
			found[0] = true;
			const second = await probe(api, { pingAt: 100, indexedCursor: 4 });
			// The change after cursorAtPing (id 10) is not part of the window, so id(5) is no candidate; id(4) is trashed.
			expect({ first, second }).toEqual({ first: { ready: false, cursorAtPing: 9 }, second: { ready: true, cursorAtPing: 9 } });
			expect(paths.filter(p => p === '/events')).toHaveLength(1);
			expect(paths.some(p => p.includes(id(5)))).toBe(false);
		});

		test('no candidate (an update-only window): ready at once, with the cursor', async () => {
			const { fetchJson } = fake({
				'/events': { status: 200, body: { items: [], cursor: '3' } },
				'/events?cursor=0&fields=id,item_type,item_id,type': { status: 200, body: { items: [{ id: 3, item_type: 1, item_id: id(1), type: 2 }], has_more: false, cursor: '3' } },
			});
			expect(await createSearchProbe(fetchJson)(api, { pingAt: 1, indexedCursor: 0 })).toEqual({ ready: true, cursorAtPing: 3 });
		});

		test('a failing Data API throws (the caller counts it as not ready) and the next call tries again', async () => {
			let down = true;
			const probe = createSearchProbe(async (_api, path) => {
				if (down) throw new Error('ECONNREFUSED');
				return path === '/events' ? { status: 200, body: { items: [], cursor: '0' } } : { status: 200, body: { items: [], cursor: '0' } };
			});
			await expect(probe(api, { pingAt: 1, indexedCursor: 0 })).rejects.toThrow();
			down = false;
			expect(await probe(api, { pingAt: 1, indexedCursor: 0 })).toEqual({ ready: true, cursorAtPing: 0 });
		});
	});

	describe('resource probe', () => {
		test('reads the two flags; a resource that does not exist is not held; other answers throw', async () => {
			const rid = id(7);
			const path = `/resources/${rid}?fields=encryption_applied,encryption_blob_encrypted`;
			const flags = { encryption_applied: 0, encryption_blob_encrypted: 1 };
			expect(await createResourceProbe(fake({ [path]: { status: 200, body: flags } }).fetchJson)(api, rid)).toEqual(flags);
			expect(blobPending(flags)).toBe(true);
			expect(blobPending({ encryption_applied: 0, encryption_blob_encrypted: 0 })).toBe(false);
			expect(blobPending({ encryption_applied: 1, encryption_blob_encrypted: 1 })).toBe(false);
			expect(blobPending(await createResourceProbe(fake({ [path]: { status: 404, body: {} } }).fetchJson)(api, rid))).toBe(false);
			await expect(createResourceProbe(fake({ [path]: { status: 500, body: {} } }).fetchJson)(api, rid)).rejects.toThrow('500');
			// An id that is not 32 hex digits never reaches the Data API.
			const none = fake({});
			expect(blobPending(await createResourceProbe(none.fetchJson)(api, '../x'))).toBe(false);
			expect(none.paths).toEqual([]);
		});
	});
});
