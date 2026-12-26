// The timeline of upstream's service-worker self-reload and its classifier (docs/test-plans/M2-S5.md RU-12, RU-13; limitation L22).
// After an upgrade that changes serviceWorker.bundle.js, upstream's page script logs "Reloading page to make use of updated COOP/COEP
// Service Worker." and reloads the page on `updatefound`; the new worker `skipWaiting()`s and claims the page at once. Chromium either
// commits that navigation (C) or loses it (R, the L22 race). `classifySelfReload` tells them apart from the CDP events of the page and the
// container's access log, and is strict: anything but a commit or the whole signature is `unknown`. Value-free: kinds, times, ids, paths.
import type { Page } from '@playwright/test';
import { stepTrail } from '../../support/boundedSteps.ts';
import type { StepTrailOptions } from '../../support/boundedSteps.ts';
import { waitFor } from '../../support/poll.ts';

export interface SwEvent {
	// epoch milliseconds, when this process received the event
	t: number;
	kind: 'workerVersionUpdated' | 'frameRequestedNavigation' | 'frameStartedLoading' | 'frameNavigated' | 'frameStoppedLoading';
	versionId?: string;
	status?: string;
	runningStatus?: string;
	reason?: string;
	path?: string;
	main?: boolean;
}

export interface LogEntry { method: string; path: string; status: number; ts: number; updateCheck?: boolean; navigate?: boolean }

export const updatedWorkerLine = 'Reloading page to make use of updated COOP/COEP Service Worker.';

const pathOf = (url: string): string => {
	try {
		return new URL(url).pathname || url;
	} catch {
		return url;
	}
};

// A CDP session on the page: every worker version update and the page's navigation events from now on. `stop` detaches.
// M5-H2 (docs/test-plans/M5-H2.md): each CDP call is a bounded, logged step. `stop` runs in the spec's `finally`, so a detach that fails
// or does not answer within `cdpMs` is logged and returned, never thrown (the test's own error stays the one reported, as with the
// `.catch` before). In e2e 51851522763 and nightly 51306718797 (x64) M2-AC16-03 failed with the verdict `unknown` at about 62 s, and then
// `cdp.detach()` here never answered: the test sat in its `finally` for 22 and 21 minutes until the suite's 3300 s budget cut the retry off.
export const recordSwTimeline = async (page: Page, opts: StepTrailOptions & { cdpMs?: number } = {}): Promise<{ events: SwEvent[]; stop: () => Promise<string | undefined> }> => {
	const cdpMs = opts.cdpMs ?? 30_000;
	const steps = stepTrail('swTimeline recordSwTimeline', opts);
	const events: SwEvent[] = [];
	const cdp = await steps.run('open a CDP session on the page', cdpMs, () => page.context().newCDPSession(page));
	cdp.on('ServiceWorker.workerVersionUpdated', (e: { versions: { versionId: string; status: string; runningStatus: string }[] }) => {
		for (const v of e.versions) events.push({ t: Date.now(), kind: 'workerVersionUpdated', versionId: v.versionId, status: v.status, runningStatus: v.runningStatus });
	});
	cdp.on('Page.frameRequestedNavigation', (e: { reason: string; url: string }) => events.push({ t: Date.now(), kind: 'frameRequestedNavigation', reason: e.reason, path: pathOf(e.url) }));
	cdp.on('Page.frameStartedLoading', () => events.push({ t: Date.now(), kind: 'frameStartedLoading' }));
	cdp.on('Page.frameNavigated', (e: { frame: { url: string; parentId?: string } }) => events.push({ t: Date.now(), kind: 'frameNavigated', path: pathOf(e.frame.url), main: e.frame.parentId === undefined }));
	cdp.on('Page.frameStoppedLoading', () => events.push({ t: Date.now(), kind: 'frameStoppedLoading' }));
	await steps.run('CDP ServiceWorker.enable', cdpMs, () => cdp.send('ServiceWorker.enable'));
	await steps.run('CDP Page.enable', cdpMs, () => cdp.send('Page.enable'));
	return { events, stop: () => steps.settle('detach the CDP session', cdpMs, () => cdp.detach()) };
};

// Tolerance for the order of two events received within a few milliseconds of each other.
const slack = 100;

export type SelfReloadOutcome = 'committed' | 'race' | 'updated-at-navigation' | 'missed-at-load' | 'unknown';

// What happened to upstream's self-reload after one online load, from the page's CDP timeline and the container's access log
// (RU-12, RU-17, RU-24). Every `SwEvent.t` is a receipt time and the access log's `ts` is the container's clock, so the reload's `GET /` is also
// recognised inside the access log alone (R9, C'). `lineTime` is the time of the updated-worker reload line when it was seen; it is recorded evidence, not
// required: the timeline proves a committed reload by itself (a console message can reach the recorder after the commit). `load` is the
// load's start and the worker version active before it. Every outcome needs its full signature, anything else is `unknown`:
//   committed (C)          a page-requested reload with a new version installing at most 100 ms before it, a main-frame commit and a GET /
//   race (R, L22)          the reload requested, the old version redundant and the new one activating, no commit and no GET / for the window
//   updated-at-navigation (N)  a new version activated, no reload requested, the new worker script served with 200 (found at navigation)
//   missed-at-load (M)     no new version installing, no reload requested, the active version unchanged, the new worker script served 200
export const classifySelfReload = (events: SwEvent[], accessEntries: LogEntry[], lineTime: number | undefined, windowMs = 60_000, load?: { t: number; previousVersionId: string }): { outcome: SelfReloadOutcome; parts: string[] } => {
	const base = lineTime ?? load?.t;
	if (base === undefined) return { outcome: 'unknown', parts: ['neither a reload line nor a load to judge the self-reload against'] };
	const end = base + windowMs;
	const inWindow = events.filter(e => e.t >= base - slack && e.t <= end);
	const request = inWindow.find(e => e.kind === 'frameRequestedNavigation' && e.reason === 'reload');
	const reloads = inWindow.filter(e => e.kind === 'frameRequestedNavigation' && e.reason === 'reload');
	const lineNote = lineTime === undefined ? 'console line: not seen' : 'console line: seen';

	// (C): from the timeline, or (with the line) a main-frame commit and a GET / after it
	const navigations = inWindow.filter(e => e.kind === 'frameNavigated' && e.main === true && e.path !== 'blank' && e.t >= (request?.t ?? base));
	const rootRequests = accessEntries.filter(e => e.method === 'GET' && e.path === '/' && e.ts >= (request?.t ?? base) - slack && e.ts <= end);
	// R9 (C'): the request's stamp is a receipt time and can lag the container's clock by hundreds of ms, so a `GET /` can precede it. The reload's own
	// navigation `GET /` is anchored in the access log: a `navigate` `GET /` at or after the last update check that came at or before the request's stamp.
	const check = request ? [...accessEntries].filter(e => e.updateCheck === true && e.ts <= request.t).pop() : undefined;
	const navRoots = check ? accessEntries.filter(e => e.method === 'GET' && e.path === '/' && e.navigate === true && e.ts >= check.ts && e.ts <= end) : [];
	const rootEntries = new Set([...rootRequests, ...navRoots]);
	const installingBefore = request ? inWindow.some(e => e.kind === 'workerVersionUpdated' && e.status === 'installing' && e.t >= request.t - 100 && e.t <= request.t + slack) : false;
	if (request && installingBefore && navigations.length > 0 && (rootRequests.length > 0 || navRoots.length > 0)) {
		return { outcome: 'committed', parts: ['page-requested reload with a new version installing', 'main-frame navigation committed', rootRequests.length > 0 ? 'GET / after it' : 'a navigation GET / after the browser\'s update check (container clock)', lineNote] };
	}
	if (lineTime !== undefined && navigations.length > 0 && rootRequests.length > 0) return { outcome: 'committed', parts: ['main-frame navigation committed after the line', 'GET / after the line', lineNote] };

	// (R): the L22 race, relative to the line (or the load)
	const after = request ? inWindow.filter(e => e.t >= request.t) : [];
	const redundant = after.find(e => e.kind === 'workerVersionUpdated' && e.status === 'redundant');
	const taking = redundant ? after.find(e => e.kind === 'workerVersionUpdated' && (e.status === 'activating' || e.status === 'activated') && e.versionId !== redundant.versionId) : undefined;
	const raceParts = [
		`(i) a reload navigation was requested after the line: ${request ? 'seen' : 'missing'}`,
		`(ii) afterwards the old version went redundant and the new one activating or activated: ${redundant && taking ? 'seen' : 'missing'}`,
		`(iii) no main-frame navigation committed within ${windowMs} ms: ${navigations.length === 0 ? 'seen' : `missing (${navigations.length} committed)`}`,
		`(iv) no GET / reached the container after the line: ${rootEntries.size === 0 ? 'seen' : `missing (${rootEntries.size} requests)`}`,
	];
	if (request && redundant && taking && navigations.length === 0 && rootEntries.size === 0) return { outcome: 'race', parts: raceParts };

	if (load) {
		const sinceLoad = events.filter(e => e.t >= load.t - slack && e.t <= load.t + windowMs);
		const taken = sinceLoad.find(e => e.kind === 'workerVersionUpdated' && e.status === 'activated' && e.versionId !== undefined && e.versionId !== load.previousVersionId);
		const installing = sinceLoad.find(e => e.kind === 'workerVersionUpdated' && e.status === 'installing' && e.versionId !== undefined && e.versionId !== load.previousVersionId);
		const loadReloads = sinceLoad.filter(e => e.kind === 'frameRequestedNavigation' && e.reason === 'reload');
		const fetched = accessEntries.some(e => e.method === 'GET' && e.path === '/serviceWorker.bundle.js' && e.status === 200 && e.ts >= load.t && e.ts <= load.t + windowMs);
		if (taken && loadReloads.length === 0 && fetched) {
			return { outcome: 'updated-at-navigation', parts: ['(i) no reload requested after the load: seen', `(ii) a version other than ${load.previousVersionId} reached activated: seen (${load.previousVersionId} -> ${taken.versionId})`, '(iv) GET /serviceWorker.bundle.js answered 200: seen', lineNote] };
		}
		if (!installing && !taken && loadReloads.length === 0 && fetched) {
			return { outcome: 'missed-at-load', parts: [`no new version installed within ${windowMs} ms and the active version stayed ${load.previousVersionId}`, 'no reload requested', 'GET /serviceWorker.bundle.js answered 200 (the new script was fetched)', lineNote] };
		}
		return { outcome: 'unknown', parts: [...raceParts,
			`(N) a version other than ${load.previousVersionId} reached activated: ${taken ? 'seen' : 'missing'}`,
			`(N/M) no reload requested after the load: ${loadReloads.length === 0 ? 'seen' : `missing (${loadReloads.length})`}`,
			`(N/M) GET /serviceWorker.bundle.js answered 200 after the load: ${fetched ? 'seen' : 'missing'}`,
			`(M) no new version installing: ${installing ? `missing (${installing.versionId})` : 'seen'}`] };
	}
	return { outcome: 'unknown', parts: [...raceParts, reloads.length === 0 ? 'no reload requested' : `${reloads.length} reload requests`, lineNote] };
};

export type LateSelfReloadOutcome = 'none' | 'late-race' | 'late-committed' | 'late-twice' | 'late-unknown';

// FLAKE-1 F-b (docs/test-plans/FLAKE-1.md, FL1-U01): upstream's page script can fire `updatefound` a few seconds after the load, after
// `classifySelfReload` has judged the early self-reload (CI arm64, run 47067901271: the app synced by +4.2 s, the updated-worker line at +4.7 s,
// then nothing: the L22 stuck tab). `lines` are the page's console lines (each starts with an ISO time, as `ctx.console` holds them); the
// updated-worker lines after `classifiedAt` are the late ones. Strict, like the early classifier:
//   none            no updated-worker line after `classifiedAt`
//   late-twice      two or more (the test fails on it: the rule is at most one updated-worker reload line over the whole test)
//   late-committed  one, then a main-frame navigation committed and a GET / reached the container, both within the window
//   late-race       one, then no main-frame navigation committed and no GET / within the window (L22: the documented user reload applies)
//   late-unknown    one, and only one of the two (a navigation without a GET /, or a GET / without a navigation)
export const classifyLateSelfReload = (events: SwEvent[], accessEntries: LogEntry[], lines: string[], classifiedAt: number, windowMs = 60_000): { outcome: LateSelfReloadOutcome; parts: string[] } => {
	const late = lines.filter(l => l.endsWith(updatedWorkerLine)).map(l => Date.parse(l.split(' ')[0])).filter(t => Number.isFinite(t) && t > classifiedAt).sort((a, b) => a - b);
	if (late.length === 0) return { outcome: 'none', parts: ['no updated-worker line after the classification'] };
	if (late.length > 1) return { outcome: 'late-twice', parts: [`${late.length} updated-worker lines after the classification (at most one is allowed over the whole test)`] };
	const at = late[0];
	const end = at + windowMs;
	const navigations = events.filter(e => e.kind === 'frameNavigated' && e.main === true && e.path !== 'blank' && e.t >= at - slack && e.t <= end);
	// R9 (C'): the line's stamp is a receipt time. Its own reload's navigation `GET /` is anchored at the last update check at or before it, in the access log.
	const check = [...accessEntries].filter(e => e.updateCheck === true && e.ts <= at).pop();
	const rootRequests = [...new Set([
		...accessEntries.filter(e => e.method === 'GET' && e.path === '/' && e.ts >= at - slack && e.ts <= end),
		...(check ? accessEntries.filter(e => e.method === 'GET' && e.path === '/' && e.navigate === true && e.ts >= check.ts && e.ts <= end) : []),
	])];
	const parts = [`1 updated-worker line ${at - classifiedAt} ms after the classification`, `main-frame navigations committed within ${windowMs} ms: ${navigations.length}`, `GET / within ${windowMs} ms: ${rootRequests.length}`];
	if (navigations.length > 0 && rootRequests.length > 0) return { outcome: 'late-committed', parts };
	if (navigations.length === 0 && rootRequests.length === 0) return { outcome: 'late-race', parts };
	return { outcome: 'late-unknown', parts };
};

// FLAKE-1 F-f (docs/test-plans/FLAKE-1.md, D5 and D5', FL1-U03): when can the page no longer self-reload? Upstream's page script reloads on `updatefound`,
// which the browser fires when its own update check (seconds after the load) finds a new worker; F-f's reload line came 1.8 s after the app start,
// after the Sidebar showed. The page is safe once upstream's worker update is over. All four, from the CDP timeline and the page's console lines
// (each starts with an ISO time, `[level]`, then the text):
//   (i)   the current document registered: a "COOP/COEP Service Worker registered" line at or after the last main-frame commit
//   (ii)  no self-reload pending (D5', ruling R5): every line starting "Reloading page to" is followed, LATER IN THE ARRAY, by a later document's
//         "registered" line: one for the updated-worker and not-controlling lines, two for the degrade-COEP line. Console order only, no time
//         filter. A window around the commit lost on fast reloads: the line is logged before the reload it requests commits (repeat4: 53 ms
//         before), or is stamped a few ms after it (delivery lag), and the two streams have different clocks. Upstream (serviceWorker.ts:233-286
//         at v3.7.21) logs the updated-worker and not-controlling lines AFTER its own document's "registered" line, so any later "registered" line
//         is a later document's. It logs the degrade line BEFORE its own "registered" line, so the first one after it may be the same document's:
//         hence two. Known loud edge: a degrade document that unloads before its `register` resolves leaves one, (ii) stays missing and the step
//         times out with the parts (never a false pass).
//   (iii) a version new since the load (first reported `new`, `installing` or `installed`, at or after the load) has reached `activated`;
//         a version first reported `activated` (the old worker, reported by `ServiceWorker.enable` possibly after the load) never counts
//   (iv)  nothing else pending: every other version's latest status is `redundant`
export const selfReloadSettled = (input: { events: SwEvent[]; lines: string[]; loadT: number }): { settled: boolean; parts: string[] } => {
	const { events, loadT } = input;
	const commits = events.filter(e => e.kind === 'frameNavigated' && e.main === true && e.path !== 'blank' && e.t >= loadT - slack);
	const lastCommit = commits.length > 0 ? commits[commits.length - 1].t : loadT;
	const all = input.lines.map(l => ({ t: Date.parse(l.split(' ')[0]), text: l.replace(/^\S+ \[[^\]]*\] /, '') })).filter(l => Number.isFinite(l.t));
	const registered = all.some(l => l.t >= lastCommit - slack && l.text.includes('COOP/COEP Service Worker registered'));
	const pending = all.filter((l, i) => {
		if (!l.text.startsWith('Reloading page to')) return false;
		const need = l.text.startsWith('Reloading page to degrade COEP') ? 2 : 1;
		return all.slice(i + 1).filter(x => x.text.includes('COOP/COEP Service Worker registered')).length < need;
	});

	const versions = new Map<string, { first: string; latest: string; activated: boolean; firstT: number }>();
	for (const e of events) {
		if (e.kind !== 'workerVersionUpdated' || e.versionId === undefined || e.status === undefined) continue;
		const v = versions.get(e.versionId);
		if (v) {
			v.latest = e.status;
			if (e.status === 'activated') v.activated = true;
		} else versions.set(e.versionId, { first: e.status, latest: e.status, activated: e.status === 'activated', firstT: e.t });
	}
	const isNew = (v: { first: string; firstT: number }): boolean => v.firstT >= loadT - slack && ['new', 'installing', 'installed'].includes(v.first);
	const newOnes = [...versions.entries()].filter(([, v]) => isNew(v));
	const active = newOnes.filter(([, v]) => v.activated);
	const others = [...versions.entries()].filter(([id]) => !active.some(([a]) => a === id));
	const notRedundant = others.filter(([, v]) => v.latest !== 'redundant');

	const parts = [
		`(i) the current document registered (a "registered" line after the last commit): ${registered ? 'seen' : 'missing'}`,
		`(ii) no self-reload pending (every "Reloading page to" line is followed by a later document's "registered" line): ${pending.length === 0 ? 'seen' : `missing (${pending.length})`}`,
		`(iii) a version new since the load is active: ${active.length > 0 ? `seen (${active.map(([id]) => id).join(', ')})` : `missing (${newOnes.length === 0 ? 'no version new since the load' : `${newOnes.map(([id, v]) => `${id} ${v.latest}`).join(', ')}`})`}`,
		`(iv) every other version is redundant: ${notRedundant.length === 0 ? 'seen' : `missing (${notRedundant.map(([id, v]) => `${id} ${v.latest}`).join(', ')})`}`,
	];
	return { settled: registered && pending.length === 0 && active.length > 0 && notRedundant.length === 0, parts };
};

// FLAKE-1 F-g (docs/test-plans/FLAKE-1.md, R11, FL1-U09): has the self-reloaded document started the app? After upstream's self-reload commits, the new
// document can register its worker and then never start the app (CI x64 main e2e 47911660958; F-b and F-e had the same shape): the tab shows `Loading...`.
// Console order only, like D5' (no cross-stream time): `pending` is true when there is an updated-worker line, the LAST "registered" line comes after it
// and no "Starting application" line comes after that registered line. `registered` is that line (the key the watch times the stall from). Only the
// updated-worker line counts: the not-controlling and degrade lines were never seen in this shape.
export const newDocumentStart = (lines: string[]): { pending: boolean; registered: string | null; parts: string[] } => {
	const texts = lines.map(l => l.replace(/^\S+ \[[^\]]*\] /, ''));
	const lastUpdated = texts.map((t, i) => (t.endsWith(updatedWorkerLine) ? i : -1)).filter(i => i >= 0).pop() ?? -1;
	const lastRegistered = texts.map((t, i) => (t.includes('COOP/COEP Service Worker registered') ? i : -1)).filter(i => i >= 0).pop() ?? -1;
	const afterUpdated = lastUpdated >= 0 && lastRegistered > lastUpdated;
	const started = afterUpdated && texts.slice(lastRegistered + 1).some(t => t.includes('Starting application'));
	const parts = [
		`updated-worker line: ${lastUpdated >= 0 ? 'seen' : 'none'}`,
		`a registered line after it: ${afterUpdated ? 'seen' : 'missing'}`,
		`Starting application after it: ${started ? 'seen' : 'missing'}`,
	];
	return { pending: afterUpdated && !started, registered: afterUpdated ? lines[lastRegistered] : null, parts };
};

export type FirstVisitOutcome = 'first-visit-claim' | 'worker-served' | 'other';

export interface FirstVisitInput {
	// the main-frame documents of the online phase in order; `t` = when the navigation started (CDP frameRequestedNavigation / frameStartedLoading)
	documents: { fromServiceWorker: boolean; t: number }[];
	events: SwEvent[];
	// `navigator.serviceWorker.controller` was set
	controlled: boolean;
	// `/` is in Cache Storage `v1`
	rootCached: boolean;
}

// FLAKE-1 F-d (docs/test-plans/FLAKE-1.md, FL1-U02, hypothesis H-d). Says what a first visit's cache state was, strictly:
//   worker-served      the page is controlled, the last document came from the worker and `/` is cached (the normal state)
//   first-visit-claim  the page is controlled, the last document did NOT come from the worker, `/` is not cached, and a worker version became
//                      `activated` at or after the last navigation started (minus `slack`): the worker took the page without serving a navigation
//   other              anything else (no signature, no verdict; an activation earlier than that refutes H-d)
export const classifyFirstVisitCache = (input: FirstVisitInput): { outcome: FirstVisitOutcome; parts: string[] } => {
	const last = input.documents[input.documents.length - 1];
	const pattern = input.documents.map(d => (d.fromServiceWorker ? 'W' : 'N')).join(' ') || 'no documents';
	if (!last) return { outcome: 'other', parts: ['no main-frame document recorded'] };
	const head = `documents ${pattern}; controller ${input.controlled ? 'set' : 'not set'}; / ${input.rootCached ? 'cached' : 'not cached'}`;
	if (input.controlled && input.rootCached && last.fromServiceWorker) return { outcome: 'worker-served', parts: [head] };
	if (!input.controlled || input.rootCached || last.fromServiceWorker) return { outcome: 'other', parts: [head] };
	const activations = input.events.filter(e => e.kind === 'workerVersionUpdated' && e.status === 'activated' && e.t >= last.t - slack);
	if (activations.length === 0) {
		const earlier = input.events.filter(e => e.kind === 'workerVersionUpdated' && e.status === 'activated').map(e => `${e.t - last.t} ms`);
		return { outcome: 'other', parts: [head, earlier.length === 0 ? 'no version reached activated' : `activated before the last document's navigation started (${earlier.join(', ')} relative to it): H-d refuted`] };
	}
	const first = activations[0];
	return { outcome: 'first-visit-claim', parts: [head, `last document (the ${input.documents.length}. main-frame document) not served by the worker, navigation started at t=${last.t}`, `version ${first.versionId} activated ${first.t - last.t} ms after the last navigation started`] };
};

// The documents of the online phase for `classifyFirstVisitCache`: the page's main-frame document responses (in order, `fromServiceWorker`) with
// the time each navigation started: the earliest requested-navigation or started-loading event after the previous commit and up to its own commit.
// When the counts differ the documents are matched from the end.
export const firstVisitDocuments = (events: SwEvent[], responses: { fromServiceWorker: boolean }[]): { fromServiceWorker: boolean; t: number }[] => {
	const commits = events.filter(e => e.kind === 'frameNavigated' && e.main === true && e.path !== 'blank');
	const n = Math.min(commits.length, responses.length);
	const out: { fromServiceWorker: boolean; t: number }[] = [];
	for (let i = 0; i < n; i++) {
		const commit = commits[commits.length - n + i];
		const previous = commits[commits.length - n + i - 1];
		const starts = events.filter(e => (e.kind === 'frameRequestedNavigation' || e.kind === 'frameStartedLoading') && e.t <= commit.t && (previous === undefined || e.t > previous.t));
		out.push({ fromServiceWorker: responses[responses.length - n + i].fromServiceWorker, t: Math.min(commit.t, ...starts.map(e => e.t)) });
	}
	return out;
};

// The worker version that was active (last `activated`) at time `t`, or '' when none was seen.
export const activeVersionBefore = (events: SwEvent[], t: number): string => [...events].filter(e => e.kind === 'workerVersionUpdated' && e.status === 'activated' && e.t <= t).pop()?.versionId ?? '';

export type ReloadOutcome = { state: 'resolved' } | { state: 'rejected'; message: string };

// RU-15: the user's reload of a tab stuck by the L22 race. Playwright's promise is an unreliable witness there (the reload replaces the
// stuck self-reload navigation and can reject with `net::ERR_ABORTED`), so the commit is judged from the browser (a main-frame
// navigation to the app after `t0`) and the server (a GET / after `t0`). `net::ERR_ABORTED` is accepted, together with that evidence and
// recorded; any other rejection fails, named.
export const judgeUserReload = (outcome: ReloadOutcome, events: SwEvent[], accessEntries: LogEntry[], t0: number): { committed: boolean; parts: string[] } => {
	const navigated = events.some(e => e.kind === 'frameNavigated' && e.main === true && e.path !== 'blank' && e.t >= t0);
	const served = accessEntries.some(e => e.method === 'GET' && e.path === '/' && e.ts >= t0);
	const parts: string[] = [
		outcome.state === 'resolved' ? 'promise: resolved' : outcome.message.includes('net::ERR_ABORTED') ? 'promise: ERR_ABORTED (replaced the stuck self-reload)' : `promise: rejected with ${outcome.message.split('\n')[0]}`,
		`main-frame navigation to the app after the reload: ${navigated ? 'seen' : 'missing'}`,
		`GET / after the reload: ${served ? 'seen' : 'missing'}`,
	];
	const promiseOk = outcome.state === 'resolved' || outcome.message.includes('net::ERR_ABORTED');
	return { committed: promiseOk && navigated && served, parts };
};

// Starts one `page.reload()` and waits, by polling, for its commit evidence; returns once the promise has settled too, so nothing is
// still running in the tab. Nothing else is started in the tab meanwhile.
export const userReload = async (page: Page, events: SwEvent[], accessLog: () => Promise<LogEntry[]>, opts: { timeoutMs: number }): Promise<{ committed: boolean; parts: string[]; ms: number }> => {
	const t0 = Date.now();
	let settled: ReloadOutcome | undefined;
	const promise = page.reload({ timeout: opts.timeoutMs }).then((): ReloadOutcome => ({ state: 'resolved' }), (e: Error): ReloadOutcome => ({ state: 'rejected', message: e.message }));
	void promise.then(o => { settled = o; });
	try {
		await waitFor('the user reload to commit', async () => {
			if (settled?.state === 'rejected' && !settled.message.includes('net::ERR_ABORTED')) return true;
			return judgeUserReload(settled ?? { state: 'resolved' }, events, await accessLog(), t0).committed ? true : undefined;
		}, { timeoutMs: opts.timeoutMs, intervalMs: 500 });
	} catch {
		// the verdict below names what is missing
	}
	const final = await promise;
	return { ...judgeUserReload(final, events, await accessLog(), t0), ms: Date.now() - t0 };
};
