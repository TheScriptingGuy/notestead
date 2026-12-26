// Phase control of upstream's service worker, Chromium only (docs/test-plans/M2-S7.md D1, D9, H-COI-02). The effective COEP of a load
// depends on the worker's state (Finding F1): a worker that has just started serves `require-corp` (load C), one that already received
// the page's `coepCredentialless` message serves `credentialless` (load W). These helpers put the page in the state a test names, and
// read the document as the page received it. Values only: headers, statuses, never a body.
//
// M5-H2 (H-COI-HANG, docs/test-plans/M5-H2.md): every await of these helpers is a bounded, logged step (tests/support/boundedSteps.ts). A
// CDP call or a page evaluation that never answers fails within its limit and names the helper, the step and the steps before it, instead
// of holding the test until the suite's budget runs out (51709952150 and 51875811900: H-COI-02 hung 1143 s and 1123 s inside
// `restartWorkerCold`, after the warm reload and before its own reload).
import type { BrowserContext, Page } from '@playwright/test';
import { stepTrail } from '../../support/boundedSteps.ts';
import type { StepTrailOptions } from '../../support/boundedSteps.ts';
import { waitFor, withTimeout } from '../../support/poll.ts';
import { swController } from './swState.ts';
import { navigationTimeoutMs } from './timeouts.ts';

// The limit of each kind of step. A CDP call answers in milliseconds and a page evaluation in well under a second on every runner, so
// 30 s means it will not answer. A navigation step gets Playwright's own navigation timeout plus a margin, so Playwright's error (which
// names the URL) comes first when it is the one that fires. A step that is a `waitFor` gets that wait's own timeout plus the margin.
export interface SwPhaseLimits {
	cdpMs: number;
	evaluateMs: number;
	headersMs: number;
	navigationMs: number;
	marginMs: number;
}

export const swPhaseLimits: SwPhaseLimits = { cdpMs: 30_000, evaluateMs: 30_000, headersMs: 30_000, navigationMs: navigationTimeoutMs, marginMs: 15_000 };

export interface SwPhaseOptions extends StepTrailOptions {
	limits?: Partial<SwPhaseLimits>;
}

const limitsOf = (opts: SwPhaseOptions): SwPhaseLimits => ({ ...swPhaseLimits, ...opts.limits });

export interface DocumentPolicy {
	url: string;
	status: number;
	coep: string | null;
	corp: string | null;
	coop: string | null;
	// the response came from a service worker
	fromServiceWorker: boolean;
}

const logs = new WeakMap<BrowserContext, Map<Page, Promise<DocumentPolicy | undefined>[]>>();

// Starts recording the main-frame document responses of every page of the context, in order. Call it before the first navigation: a
// response that came earlier cannot be read afterwards.
export const watchDocuments = (context: BrowserContext): void => {
	if (logs.has(context)) return;
	const perPage = new Map<Page, Promise<DocumentPolicy | undefined>[]>();
	logs.set(context, perPage);
	context.on('response', response => {
		const request = response.request();
		if (request.resourceType() !== 'document') return;
		const frame = request.frame();
		const page = frame.page();
		if (frame !== page.mainFrame()) return;
		const entry = (async (): Promise<DocumentPolicy | undefined> => {
			try {
				const headers = await response.allHeaders();
				return {
					url: response.url(),
					status: response.status(),
					coep: headers['cross-origin-embedder-policy'] ?? null,
					corp: headers['cross-origin-resource-policy'] ?? null,
					coop: headers['cross-origin-opener-policy'] ?? null,
					fromServiceWorker: response.fromServiceWorker(),
				};
			} catch {
				// a page that closed before its headers were read
				return undefined;
			}
		})();
		perPage.set(page, [...(perPage.get(page) ?? []), entry]);
	});
};

// Every main-frame document response of the page so far, in order (`watchDocuments` first). The headers of each are read within
// `headersMs`: a read that does not answer fails naming the document, it is not dropped (dropping it would make an earlier document
// look like the one the page shows).
export const documentPolicies = async (page: Page, opts: SwPhaseOptions = {}): Promise<DocumentPolicy[]> => {
	const perPage = logs.get(page.context());
	if (!perPage) throw new Error('documentPolicies: watchDocuments(context) was not called before the first navigation');
	const { headersMs } = limitsOf(opts);
	const entries = perPage.get(page) ?? [];
	const all = await Promise.all(entries.map((entry, i) => withTimeout(`documentPolicies: the headers of main-frame document ${i + 1} of ${entries.length}`, entry, headersMs)));
	return all.filter((d): d is DocumentPolicy => d !== undefined);
};

// The last main-frame document response: the document the page is showing, as the page received it.
export const effectiveDocumentPolicy = async (page: Page, opts: SwPhaseOptions = {}): Promise<DocumentPolicy> => {
	const all = await documentPolicies(page, opts);
	if (all.length === 0) throw new Error('effectiveDocumentPolicy: no main-frame document response was recorded');
	return all[all.length - 1];
};

const controllerWaitMs = 120_000;

// After a load: the document is complete, a worker controls it, and one request has made the round trip through the worker (so the
// page's own `coepCredentialless` message, posted at its start, has reached it first).
const settled = async (page: Page, steps: ReturnType<typeof stepTrail>, limits: SwPhaseLimits, label: string): Promise<void> => {
	await steps.run(`${label}: wait for load state "load"`, limits.navigationMs + limits.marginMs, () => page.waitForLoadState('load'));
	await steps.run(`${label}: wait for the worker to control the page`, controllerWaitMs + limits.marginMs, () => waitFor('upstream\'s service worker to control the page', async () => ((await swController(page)) !== null ? true : undefined), { timeoutMs: controllerWaitMs, intervalMs: 250 }));
	await steps.run(`${label}: fetch /manifest.json through the worker`, limits.evaluateMs, () => page.evaluate(async () => (await (globalThis as unknown as { fetch: (u: string, o: object) => Promise<{ status: number }> }).fetch('/manifest.json', { cache: 'no-store' })).status));
};

// A reload while the worker runs and holds the page's `coepCredentialless` message: the second of two reloads in a row. (The first
// makes sure of a live worker that received the message of the page it served; a worker that the browser stopped while idle starts
// again with the flag false, so a single reload after a long flow may be a cold one.) The page controlled by the worker is required.
export const reloadWarm = async (page: Page, opts: SwPhaseOptions = {}): Promise<DocumentPolicy> => {
	const limits = limitsOf(opts);
	const steps = stepTrail('swPhase reloadWarm', opts);
	await steps.run('reload 1 of 2', limits.navigationMs + limits.marginMs, () => page.reload());
	await settled(page, steps, limits, 'reload 1');
	// The first reload's document, as evidence only (RU-4): a worker that was stopped serves it as a cold load. Never asserted here.
	const first = await steps.run('read the document policy of reload 1', limits.headersMs + limits.marginMs, () => effectiveDocumentPolicy(page, opts));
	await steps.run('reload 2 of 2', limits.navigationMs + limits.marginMs, () => page.reload());
	await settled(page, steps, limits, 'reload 2');
	return first;
};

export interface WorkerPhase {
	// runningStatus of every worker version of the page's origin, once all were stopped and before the reload
	beforeReload: string[];
	// the same after the reload, once a version runs
	afterReload: string[];
}

interface Version { versionId: string; runningStatus: string; scriptURL: string }

// A cold load (load C): stops every service worker of the context (CDP `ServiceWorker.stopAllWorkers`, which acts on the context's own
// storage partition), waits by event until each version of the page's origin reports `stopped`, reloads, and waits until the app is
// controlled again. Throws on another browser (CDP is Chromium only).
export const restartWorkerCold = async (page: Page, opts: SwPhaseOptions = {}): Promise<WorkerPhase> => {
	if (page.context().browser()?.browserType().name() !== 'chromium') throw new Error('restartWorkerCold needs Chromium (CDP ServiceWorker domain)');
	const limits = limitsOf(opts);
	const steps = stepTrail('swPhase restartWorkerCold', opts);
	const origin = new URL(page.url()).origin;
	const cdp = await steps.run('open a CDP session on the page', limits.cdpMs, () => page.context().newCDPSession(page));
	const versions = new Map<string, Version>();
	cdp.on('ServiceWorker.workerVersionUpdated', (event: { versions: Version[] }) => {
		for (const v of event.versions) versions.set(v.versionId, v);
	});
	const statuses = (): string[] => [...versions.values()].filter(v => v.scriptURL.startsWith(`${origin}/`)).map(v => v.runningStatus);
	try {
		await steps.run('CDP ServiceWorker.enable', limits.cdpMs, () => cdp.send('ServiceWorker.enable'));
		await steps.run('wait for the origin\'s worker versions to be reported', 30_000 + limits.marginMs, () => waitFor('the origin\'s worker versions to be reported', async () => (statuses().length > 0 ? true : undefined), { timeoutMs: 30_000, intervalMs: 100 }));
		// Stop the workers, and stop again when a reading shows one running: the page's own activity can wake a stopped worker before the reload.
		// Each CDP call inside the probe is bounded too: `waitFor` cannot interrupt a probe that never returns.
		let stopCalls = 0;
		const beforeReload = await steps.run('stop every worker version of the origin (CDP ServiceWorker.stopAllWorkers until all report stopped)', 60_000 + limits.marginMs, () => waitFor('every worker version of the origin to be stopped', async () => {
			const now = statuses();
			if (now.length > 0 && now.every(s => s === 'stopped')) return now;
			stopCalls++;
			await withTimeout(`swPhase restartWorkerCold: CDP ServiceWorker.stopAllWorkers (call ${stopCalls})`, cdp.send('ServiceWorker.stopAllWorkers'), limits.cdpMs);
			return undefined;
		}, { timeoutMs: 60_000, intervalMs: 200 }));
		await steps.run('the cold reload', limits.navigationMs + limits.marginMs, () => page.reload());
		await steps.run('the cold reload: wait for load state "load"', limits.navigationMs + limits.marginMs, () => page.waitForLoadState('load'));
		await steps.run('wait for a worker version to run again', 60_000 + limits.marginMs, () => waitFor('a worker version to run again', async () => (statuses().includes('running') ? true : undefined), { timeoutMs: 60_000, intervalMs: 100 }));
		await steps.run('wait for the worker to control the page', controllerWaitMs + limits.marginMs, () => waitFor('upstream\'s service worker to control the page', async () => ((await swController(page)) !== null ? true : undefined), { timeoutMs: controllerWaitMs, intervalMs: 250 }));
		return { beforeReload, afterReload: statuses() };
	} finally {
		// as before, a detach that fails does not replace the helper's result or error; it no longer waits forever either
		await steps.settle('detach the CDP session', limits.cdpMs, () => cdp.detach());
	}
};
