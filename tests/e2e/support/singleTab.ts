// Harness of the M2-S9 single-tab tests (docs/test-plans/M2-S9.md D1, D2, D3, D6).
//
// The one-client lock is upstream's service worker, not the web container (upstream:packages/app-mobile/web/serviceWorker.ts:89-120 at v3.7.21,
// `handleRedirects`): a main page request ("/" or "/index.html") made while another window client sits on a main page path gets a 302 to
// "/just-one-client.html" built in the worker, so the container never sees that GET. `redirectEvidence` reads that from the container's access
// log. "close all other Joplin web client tabs" makes the worker navigate every controlled main page client to "/closed.html" (:70-75).
// The app's own backstop is a BroadcastChannel check that ends in an alert (upstream:packages/app-mobile/utils/lockToSingleInstance.ts); in every
// flow of these tests a dialog is a finding, `dialogProblems` names it.
import type { BrowserContext, Page, Route } from '@playwright/test';
import type { AccessEntry } from './accessLog.ts';
import type { NetEntry } from './network.ts';

// ---- Pure evidence helpers (unit-tested: tests/unit/harness/singleTab.test.ts) ----

export interface RedirectEvidence { root: number; index: number; justOneClient: number }

// GET requests the container logged in [fromTs, toTs] (epoch ms, bounds inclusive) for the two main page paths and the waiting page.
export const redirectEvidence = (entries: AccessEntry[], fromTs: number, toTs: number): RedirectEvidence => {
	const found: RedirectEvidence = { root: 0, index: 0, justOneClient: 0 };
	for (const e of entries) {
		if (e.method !== 'GET' || e.ts < fromTs || e.ts > toTs) continue;
		if (e.path === '/') found.root++;
		else if (e.path === '/index.html') found.index++;
		else if (e.path === '/just-one-client.html') found.justOneClient++;
	}
	return found;
};

// The stack's `web` container is probed by its own healthcheck, `wget -q -O /dev/null http://127.0.0.1:8080/` every ~2.5 s (tests/stack/compose.yaml),
// which is a GET / in the same access log as the browser's. It comes from 127.0.0.1 with busybox's "Wget" user agent; the browser's requests
// arrive from the podman network's gateway. A window of about a second caught one in the second WO-5 run of E01. This drops exactly those
// lines (both conditions); every other line, JSON or not, is kept in order. It filters the text, so `parseAccessLog` is untouched.
export const withoutHealthchecks = (text: string): string => text.split('\n').filter(line => {
	if (!line.startsWith('{')) return true;
	try {
		const request = (JSON.parse(line) as { request?: { remote_ip?: unknown; headers?: { 'User-Agent'?: unknown } } }).request;
		const agent = request?.headers?.['User-Agent'];
		return !(request?.remote_ip === '127.0.0.1' && Array.isArray(agent) && typeof agent[0] === 'string' && agent[0].startsWith('Wget'));
	} catch {
		return true;
	}
}).join('\n');

export type EditRoute = 'uploaded-before-switch' | 'attempted-not-uploaded' | 'local-only';

const decoded = (url: string): string => {
	let path: string;
	try {
		path = new URL(url).pathname;
	} catch {
		return url;
	}
	try {
		return decodeURIComponent(path);
	} catch {
		return path;
	}
};

// A PUT of the note's item content: the per-item upload upstream makes for a note that was already synced (ItemUploader.preUploadItems batches
// only never-synced items, upstream:packages/lib/services/synchronizer/ItemUploader.ts, and Synchronizer.ts:624 at v3.7.21). The decoded path
// decides (raw or percent-encoded, query ignored), and it must end with the item path: a suffix match, not a substring.
export const isNoteContentPut = (method: string, url: string, noteId: string): boolean => method === 'PUT' && decoded(url).endsWith(`/items/root:/${noteId}.md:/content`);

export type UploadAttempt = 'ok' | 'failed' | 'pending';

// The PUTs of the note's content in [fromMs, toMs] (epoch ms, inclusive), in the order of `at`: 2xx is `ok`; another status, or a failure
// without a status, is `failed`; neither yet (in flight) is `pending`.
export const uploadAttempts = (entries: NetEntry[], noteId: string, fromMs: number, toMs: number): UploadAttempt[] => {
	const found: { at: number; attempt: UploadAttempt }[] = [];
	for (const e of entries) {
		if (!isNoteContentPut(e.method, e.url, noteId)) continue;
		const at = Date.parse(e.at);
		if (Number.isNaN(at) || at < fromMs || at > toMs) continue;
		let attempt: UploadAttempt = 'pending';
		if (e.status !== undefined) attempt = e.status >= 200 && e.status < 300 ? 'ok' : 'failed';
		else if (e.failure !== undefined) attempt = 'failed';
		found.push({ at, attempt });
	}
	return found.sort((a, b) => a.at - b.at).map(f => f.attempt);
};

// How the edit of note `noteId` travelled before the switch: a 2xx PUT of the note's item content in [fromMs, toMs] (epoch ms, inclusive)
// is an upload; a PUT that failed or was refused is an attempt; anything else, the edit stayed in the browser's database.
export const editRoute = (entries: NetEntry[], noteId: string, fromMs: number, toMs: number): EditRoute => {
	let attempted = false;
	for (const e of entries) {
		if (!isNoteContentPut(e.method, e.url, noteId)) continue;
		const at = Date.parse(e.at);
		if (Number.isNaN(at) || at < fromMs || at > toMs) continue;
		if (e.status !== undefined && e.status >= 200 && e.status < 300) return 'uploaded-before-switch';
		attempted = true;
	}
	return attempted ? 'attempted-not-uploaded' : 'local-only';
};

// The alert of fence 2 (upstream:packages/app-mobile/utils/lockToSingleInstance.ts).
const fence2Message = 'At present, Joplin Web can only be open in one tab at a time. Please close the other instance of Joplin.';

export const dialogProblems = (dialogs: { message: string; ts: number }[]): string[] => dialogs.map(d => (d.message === fence2Message
	? `a dialog opened: the app's own single-instance check (lockToSingleInstance, fence 2) fired, so the worker's redirect (fence 1) did not stop a second app start (at ${new Date(d.ts).toISOString()})`
	: `a dialog opened: ${JSON.stringify(d.message.slice(0, 80))} (at ${new Date(d.ts).toISOString()})`));

// ---- The tab recorder (plan D1) ----

export interface TabDocument { path: string; noRetry: boolean; status: number; fromServiceWorker: boolean; t: number }

export interface TabRecord {
	label: string;
	page: Page;
	// main-frame navigation responses: the path and whether `no-retry` was in the query; no other part of the query is kept
	documents: TabDocument[];
	// dialogs, each accepted at once so the page does not block
	dialogs: { message: string; ts: number }[];
	// this page's console, in the format of `AppContext.console` (ISO time, [type], text)
	console: string[];
}

// Observes one page. It adds listeners only; it routes and aborts nothing and does not touch the context's own recorder.
export const recordTab = (page: Page, label: string): TabRecord => {
	const record: TabRecord = { label, page, documents: [], dialogs: [], console: [] };
	page.on('response', response => {
		const request = response.request();
		if (!request.isNavigationRequest() || response.frame() !== page.mainFrame()) return;
		let url: URL;
		try {
			url = new URL(response.url());
		} catch {
			return;
		}
		record.documents.push({ path: url.pathname, noRetry: url.searchParams.has('no-retry'), status: response.status(), fromServiceWorker: response.fromServiceWorker(), t: Date.now() });
	});
	page.on('dialog', dialog => {
		record.dialogs.push({ message: dialog.message(), ts: Date.now() });
		dialog.accept().catch(() => undefined);
	});
	page.on('console', m => record.console.push(`${new Date().toISOString()} [${m.type()}] ${m.text()}`));
	page.on('pageerror', e => record.console.push(`${new Date().toISOString()} [pageerror] ${e.message}`));
	return record;
};

// ---- Fault injection (plan D4') ----

export interface NoteUploadBlock {
	// the PUTs the block refused: when, and the path without its query
	hits: () => { at: number; path: string }[];
	// removes the route; idempotent
	remove: () => Promise<void>;
}

// The one deliberate exception to "the network recorders observe and never route" (docs/testing/strategy.md section 4): refuses ("connection
// failed") every PUT of note `noteId`'s item content in this context, passes every other request and method on, counts what it refused, and
// is removed by `remove()` before the next phase of the test. Upstream's sync uploads an already-synced note with exactly that per-item PUT
// (ItemUploader.preUploadItems batches only never-synced items; Synchronizer.ts:624, upstream:packages/lib at v3.7.21), so the rest of the sync
// (session, lock, info) runs as usual and the attempt shows on the exact path. While a route is active Playwright disables the HTTP cache of the
// context.
export const blockNoteUpload = async (context: BrowserContext, noteId: string): Promise<NoteUploadBlock> => {
	const hits: { at: number; path: string }[] = [];
	const matcher = (url: URL): boolean => isNoteContentPut('PUT', url.href, noteId);
	const handler = async (route: Route): Promise<void> => {
		const request = route.request();
		if (request.method() !== 'PUT') {
			await route.fallback();
			return;
		}
		hits.push({ at: Date.now(), path: new URL(request.url()).pathname });
		await route.abort('connectionfailed');
	};
	await context.route(matcher, handler);
	let removed = false;
	return {
		hits: () => [...hits],
		remove: async () => {
			if (removed) return;
			removed = true;
			await context.unroute(matcher, handler);
		},
	};
};
