// SEARCH-1 M2-AC37 (docs/test-plans/SEARCH-1.md D5, H3): holds ONE request of a browser context and lets it through unchanged on `release()`.
// Only the delivery time of that response is shaped: the app, the proxy, the server and the data stay real (a slow network does the same). The
// first request that matches is held; every other match is continued at once, so a retry or the service worker's own fetch of the same path is not
// held a second time. `dispose()` lets a held request through and removes the route, so a failing test cannot leave the app stuck.
// No Playwright import: the unit layer tests it with a fake context (tests/unit/harness/holdRequest.test.ts).

export interface HeldRoute {
	request: () => { serviceWorker: () => unknown };
	continue: () => Promise<void>;
}

type Handler = (route: HeldRoute) => Promise<void>;
type Matcher = string | RegExp | ((url: URL) => boolean);

export interface HoldContext {
	route: (matcher: Matcher, handler: Handler) => Promise<unknown>;
	unroute: (matcher: Matcher, handler: Handler) => Promise<unknown>;
}

export interface HoldRecord {
	source: 'page' | 'sw';
	arrivedAt: number;
	continuedAt: number | null;
	// true for the one request that waited for release()
	held: boolean;
}

export interface Hold {
	release: () => Promise<void>;
	releasedAt: () => number | null;
	records: () => HoldRecord[];
	dispose: () => Promise<void>;
}

export const holdRequest = async (context: HoldContext, matcher: Matcher, opts: { now?: () => number } = {}): Promise<Hold> => {
	const now = opts.now ?? ((): number => Date.now());
	const records: HoldRecord[] = [];
	let released: number | null = null;
	let heldOne = false;
	let open: (() => void) | null = null;
	const gate = new Promise<void>(resolve => {
		open = resolve;
	});
	const pending: Promise<void>[] = [];
	const handler: Handler = route => {
		const record: HoldRecord = { source: route.request().serviceWorker() ? 'sw' : 'page', arrivedAt: now(), continuedAt: null, held: false };
		records.push(record);
		const work = (async (): Promise<void> => {
			if (!heldOne && released === null) {
				heldOne = true;
				record.held = true;
				await gate;
			} else if (!heldOne) {
				// the release came first: this is the only match, and it passes at once
				heldOne = true;
			}
			await route.continue();
			record.continuedAt = now();
		})();
		pending.push(work);
		return work;
	};
	await context.route(matcher, handler);
	const release = async (): Promise<void> => {
		if (released !== null) return;
		released = now();
		open?.();
		await Promise.all(pending);
	};
	return {
		release,
		releasedAt: () => released,
		records: () => records.map(r => ({ ...r })),
		dispose: async () => {
			await context.unroute(matcher, handler);
			open?.();
			await Promise.all(pending);
		},
	};
};
