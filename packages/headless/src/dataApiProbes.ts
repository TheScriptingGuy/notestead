// Default probes against the CLI's REST Data API on 127.0.0.1 (ADR-0003 A9 §1 and §2). Both use documented routes only and
// read ids and flags, never titles or bodies. The token is the strategy's; it goes in the query string (the Data API's only
// way) and into nothing else: no URL is logged and no error text is kept.
import type { ApiAccess } from './syncStrategy.ts';

export interface ResourceState {
	encryption_applied: number;
	encryption_blob_encrypted: number;
}

export interface SearchProbeContext {
	// When `/ping` answered for this `server start` (ms since the epoch, or an ISO string).
	pingAt: number | string;
	// The event cursor of the last start whose readiness was confirmed (0 after a supervisor start).
	indexedCursor: number;
}

export type SearchProbe = (api: ApiAccess, ctx: SearchProbeContext) => Promise<{ ready: boolean; cursorAtPing?: number }>;
export type ResourceProbe = (api: ApiAccess, id: string) => Promise<ResourceState>;

export type FetchJson = (api: ApiAccess, path: string) => Promise<{ status: number; body: unknown }>;

export const fetchDataApi: FetchJson = async (api, path) => {
	const url = `${api.baseUrl}${path}${path.includes('?') ? '&' : '?'}token=${encodeURIComponent(api.token)}`;
	const res = await fetch(url, { signal: AbortSignal.timeout(10_000) });
	const text = await res.text();
	let body: unknown = null;
	try {
		body = JSON.parse(text);
	} catch {
		// not JSON: the caller looks at the status
	}
	return { status: res.status, body };
};

const isId = (value: unknown): value is string => typeof value === 'string' && /^[0-9a-f]{32}$/.test(value);

// A9 §1: GET /resources/:id?fields=encryption_applied,encryption_blob_encrypted. A resource that does not exist is not held
// (the call's own request then gets the Data API's 404).
export const createResourceProbe = (fetchJson: FetchJson = fetchDataApi): ResourceProbe => async (api, id) => {
	if (!isId(id)) return { encryption_applied: 0, encryption_blob_encrypted: 0 };
	const res = await fetchJson(api, `/resources/${id}?fields=encryption_applied,encryption_blob_encrypted`);
	if (res.status === 404) return { encryption_applied: 0, encryption_blob_encrypted: 0 };
	const body = res.body as Partial<ResourceState> | null;
	if (res.status !== 200 || !body || typeof body.encryption_applied !== 'number' || typeof body.encryption_blob_encrypted !== 'number') {
		throw new Error(`GET /resources answered ${res.status}`);
	}
	return { encryption_applied: body.encryption_applied, encryption_blob_encrypted: body.encryption_blob_encrypted };
};

// A held resource read waits while the metadata is decrypted and the blob is not (A9 §1).
export const blobPending = (state: ResourceState): boolean => state.encryption_applied === 0 && state.encryption_blob_encrypted === 1;

const noteItemType = 1;
const changeCreate = 1;
const maxPages = 500;
const maxCandidates = 10;

interface EventsPage {
	items?: { id?: unknown; item_type?: unknown; item_id?: unknown; type?: unknown }[];
	has_more?: unknown;
	cursor?: unknown;
}

interface StartState {
	pingAt: number;
	cursorAtPing: number;
	// The newest note creation of the window that still reads as indexable; null when there is none.
	candidate: string | null;
}

// A9 §2. The probe is called every 500 ms from the 11 s floor until it says ready; the first call of a start reads the
// window `(indexedCursor, cursorAtPing]` and picks the candidate X, the later ones only ask the search for `id:<X>`.
export const createSearchProbe = (fetchJson: FetchJson = fetchDataApi): SearchProbe => {
	let state: StartState | null = null;

	const readStart = async (api: ApiAccess, pingAt: number, indexedCursor: number): Promise<StartState> => {
		const head = await fetchJson(api, '/events');
		const cursorAtPing = Number((head.body as EventsPage | null)?.cursor);
		if (head.status !== 200 || !Number.isFinite(cursorAtPing)) throw new Error(`GET /events answered ${head.status}`);
		// Note creations in the window, oldest first as the route returns them.
		const created: string[] = [];
		let cursor = indexedCursor;
		for (let page = 0; page < maxPages && cursor < cursorAtPing; page++) {
			const res = await fetchJson(api, `/events?cursor=${cursor}&fields=id,item_type,item_id,type`);
			const body = res.body as EventsPage | null;
			if (res.status !== 200 || !body || !Array.isArray(body.items)) throw new Error(`GET /events answered ${res.status}`);
			for (const change of body.items) {
				const changeId = Number(change.id);
				if (Number.isFinite(changeId) && changeId > cursorAtPing) continue;
				if (change.item_type === noteItemType && change.type === changeCreate && isId(change.item_id)) created.push(change.item_id);
			}
			const next = Number(body.cursor);
			if (!Number.isFinite(next) || next <= cursor) break;
			cursor = next;
			if (body.has_more !== true) break;
		}
		// Newest first, at most 10 candidates; the first that is still indexable is X.
		let candidate: string | null = null;
		for (const id of [...new Set(created)].reverse().slice(0, maxCandidates)) {
			const note = await fetchJson(api, `/notes/${id}?fields=id,is_conflict,encryption_applied,is_locked,deleted_time`);
			const n = note.body as { is_conflict?: unknown; encryption_applied?: unknown; is_locked?: unknown; deleted_time?: unknown } | null;
			if (note.status === 200 && n && n.is_conflict === 0 && n.encryption_applied === 0 && n.is_locked === 0 && n.deleted_time === 0) {
				candidate = id;
				break;
			}
		}
		return { pingAt, cursorAtPing, candidate };
	};

	return async (api, ctx) => {
		const pingAt = typeof ctx.pingAt === 'number' ? ctx.pingAt : Date.parse(ctx.pingAt);
		if (!state || state.pingAt !== pingAt) state = await readStart(api, pingAt, ctx.indexedCursor);
		const { cursorAtPing, candidate } = state;
		// No candidate (an update-only cycle, or nothing new): the floor alone decides.
		if (candidate === null) return { ready: true, cursorAtPing };
		const found = await fetchJson(api, `/search?query=${encodeURIComponent(`id:${candidate}`)}&fields=id`);
		const items = (found.body as { items?: { id?: unknown }[] } | null)?.items;
		const ready = found.status === 200 && Array.isArray(items) && items.some(i => i.id === candidate);
		return { ready, cursorAtPing };
	};
};
