// Phase control of upstream's service worker, Chromium only (docs/test-plans/M2-S7.md D1, D9, H-COI-02). The effective COEP of a load
// depends on the worker's state (Finding F1): a worker that has just started serves `require-corp` (load C), one that already received
// the page's `coepCredentialless` message serves `credentialless` (load W). These helpers put the page in the state a test names, and
// read the document as the page received it. Values only: headers, statuses, never a body.
import type { BrowserContext, Page } from '@playwright/test';
import { waitFor } from '../../support/poll.ts';
import { swController } from './swState.ts';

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

// Every main-frame document response of the page so far, in order (`watchDocuments` first).
export const documentPolicies = async (page: Page): Promise<DocumentPolicy[]> => {
	const perPage = logs.get(page.context());
	if (!perPage) throw new Error('documentPolicies: watchDocuments(context) was not called before the first navigation');
	return (await Promise.all(perPage.get(page) ?? [])).filter((d): d is DocumentPolicy => d !== undefined);
};

// The last main-frame document response: the document the page is showing, as the page received it.
export const effectiveDocumentPolicy = async (page: Page): Promise<DocumentPolicy> => {
	const all = await documentPolicies(page);
	if (all.length === 0) throw new Error('effectiveDocumentPolicy: no main-frame document response was recorded');
	return all[all.length - 1];
};

// After a load: the document is complete, a worker controls it, and one request has made the round trip through the worker (so the
// page's own `coepCredentialless` message, posted at its start, has reached it first).
const settled = async (page: Page): Promise<void> => {
	await page.waitForLoadState('load');
	await waitFor('upstream\'s service worker to control the page', async () => ((await swController(page)) !== null ? true : undefined), { timeoutMs: 120_000, intervalMs: 250 });
	await page.evaluate(async () => (await (globalThis as unknown as { fetch: (u: string, o: object) => Promise<{ status: number }> }).fetch('/manifest.json', { cache: 'no-store' })).status);
};

// A reload while the worker runs and holds the page's `coepCredentialless` message: the second of two reloads in a row. (The first
// makes sure of a live worker that received the message of the page it served; a worker that the browser stopped while idle starts
// again with the flag false, so a single reload after a long flow may be a cold one.) The page controlled by the worker is required.
export const reloadWarm = async (page: Page): Promise<DocumentPolicy> => {
	await page.reload();
	await settled(page);
	// The first reload's document, as evidence only (RU-4): a worker that was stopped serves it as a cold load. Never asserted here.
	const first = await effectiveDocumentPolicy(page);
	await page.reload();
	await settled(page);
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
export const restartWorkerCold = async (page: Page): Promise<WorkerPhase> => {
	if (page.context().browser()?.browserType().name() !== 'chromium') throw new Error('restartWorkerCold needs Chromium (CDP ServiceWorker domain)');
	const origin = new URL(page.url()).origin;
	const cdp = await page.context().newCDPSession(page);
	const versions = new Map<string, Version>();
	cdp.on('ServiceWorker.workerVersionUpdated', (event: { versions: Version[] }) => {
		for (const v of event.versions) versions.set(v.versionId, v);
	});
	const statuses = (): string[] => [...versions.values()].filter(v => v.scriptURL.startsWith(`${origin}/`)).map(v => v.runningStatus);
	try {
		await cdp.send('ServiceWorker.enable');
		await waitFor('the origin\'s worker versions to be reported', async () => (statuses().length > 0 ? true : undefined), { timeoutMs: 30_000, intervalMs: 100 });
		// Stop the workers, and stop again when a reading shows one running: the page's own activity can wake a stopped worker before the reload.
		const beforeReload = await waitFor('every worker version of the origin to be stopped', async () => {
			const now = statuses();
			if (now.length > 0 && now.every(s => s === 'stopped')) return now;
			await cdp.send('ServiceWorker.stopAllWorkers');
			return undefined;
		}, { timeoutMs: 60_000, intervalMs: 200 });
		await page.reload();
		await page.waitForLoadState('load');
		await waitFor('a worker version to run again', async () => (statuses().includes('running') ? true : undefined), { timeoutMs: 60_000, intervalMs: 100 });
		await waitFor('upstream\'s service worker to control the page', async () => ((await swController(page)) !== null ? true : undefined), { timeoutMs: 120_000, intervalMs: 250 });
		return { beforeReload, afterReload: statuses() };
	} finally {
		await cdp.detach().catch(() => undefined);
	}
};
