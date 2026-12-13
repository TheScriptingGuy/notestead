// The M2-S12a request recorder (tests/e2e/support/repackFlows.ts `recordRequests`), with a fake browser context. Root cause of the
// round-2 flake (docs/test-plans/M2-S12a.md, Results, "recorder"): Chromium sometimes never delivers the raw (extra-info) headers of
// the service worker's own update check of `/serviceWorker.bundle.js`, so `request.allHeaders()` never resolves while the worker is
// alive, and `settled()` timed out at the end of the test. The recorder must:
//   rr-01  not block on a read that never answers: each raw read is bounded, `settled()` returns, and the entry says what was unread;
//          the other half (the response headers) is still read, so a Clear-Site-Data on that response is still seen (positive)
//   rr-02  never pass a response it could not read: unreadable response headers are reported by `clearSiteDataResponses` as unproven
//   rr-03  NEG: readable, clean responses give no report
//   rr-04  positive: a Clear-Site-Data in the raw response headers is reported, with method and URL
//   rr-05  the Service-Worker request header is recorded when the raw request headers arrive (the update-check evidence)
//   rr-06  a `response()` that never answers (seen next on arm64 for the same update check) is bounded too: the response is unread
//   rr-07  an unread response is re-requested from the server (same method and URL, `Service-Worker: script` for a worker's script);
//          a clean answer clears it, a Clear-Site-Data in the answer is reported (positive), a failed re-request stays unproven
import { EventEmitter } from 'node:events';
import { describe, expect, test } from '@jest/globals';
import type { BrowserContext } from '@playwright/test';
import { clearSiteDataResponses, recordRequests } from '../../e2e/support/repackFlows.ts';

const never = <T>(): Promise<T> => new Promise<T>(() => undefined);

interface FakeOpts { url: string; requestHeaders?: Record<string, string> | 'never'; responseHeaders?: Record<string, string> | 'never'; response?: 'never'; fromWorker?: boolean }

const fakeRequest = (o: FakeOpts): unknown => {
	const response = {
		status: () => 200,
		allHeaders: () => (o.responseHeaders === 'never' ? never<Record<string, string>>() : Promise.resolve(o.responseHeaders ?? { 'content-type': 'text/plain' })),
	};
	return {
		method: () => 'GET',
		url: () => o.url,
		postDataBuffer: () => null,
		serviceWorker: () => (o.fromWorker ? {} : null),
		resourceType: () => (o.fromWorker ? 'script' : 'fetch'),
		allHeaders: () => (o.requestHeaders === 'never' ? never<Record<string, string>>() : Promise.resolve(o.requestHeaders ?? {})),
		response: () => (o.response === 'never' ? never<typeof response>() : Promise.resolve(response)),
	};
};

const harness = (): { context: BrowserContext; emit: (o: FakeOpts) => void } => {
	const emitter = new EventEmitter();
	return {
		context: emitter as unknown as BrowserContext,
		emit: o => {
			const r = fakeRequest(o);
			emitter.emit('request', r);
			emitter.emit('requestfinished', r);
		},
	};
};

const bound = { rawHeaderTimeoutMs: 100 };

describe('recordRequests (M2-S12a harness)', () => {
	test('rr-01 raw request headers that never arrive do not block settled(); the response headers are still read, a Clear-Site-Data on them is still seen', async () => {
		const { context, emit } = harness();
		const log = recordRequests(context, bound);
		emit({ url: 'http://x/serviceWorker.bundle.js', requestHeaders: 'never', responseHeaders: { 'clear-site-data': '"cache"' }, fromWorker: true });
		const started = Date.now();
		await log.settled();
		expect(Date.now() - started).toBeLessThan(5_000);
		const [entry] = log.entries();
		expect({ unread: entry.unread, serviceWorker: entry.serviceWorker, clearSiteData: entry.clearSiteData }).toEqual({ unread: ['request headers'], serviceWorker: undefined, clearSiteData: '"cache"' });
		expect(await clearSiteDataResponses(log)).toEqual(['GET http://x/serviceWorker.bundle.js -> Clear-Site-Data: "cache"']);
	}, 10_000);

	test('rr-02 a response whose raw headers never arrive is reported as unproven, never passed', async () => {
		const { context, emit } = harness();
		const log = recordRequests(context, bound);
		emit({ url: 'http://x/a', responseHeaders: 'never' });
		const report = await clearSiteDataResponses(log, async () => {
			throw new Error('connection refused');
		});
		expect(report).toEqual(['GET http://x/a -> response headers unreadable in the browser, and the re-request failed (connection refused): Clear-Site-Data not proven absent']);
	}, 10_000);

	test('rr-03 NEG readable, clean responses give no report', async () => {
		const { context, emit } = harness();
		const log = recordRequests(context, bound);
		emit({ url: 'http://x/a' });
		emit({ url: 'http://x/b', responseHeaders: { 'content-type': 'text/html' } });
		expect(await clearSiteDataResponses(log, async () => {
			throw new Error('no re-request expected');
		})).toEqual([]);
		expect(log.entries().map(e => e.unread)).toEqual([undefined, undefined]);
	}, 10_000);

	test('rr-04 positive: a Clear-Site-Data in the raw response headers is reported with method and URL', async () => {
		const { context, emit } = harness();
		const log = recordRequests(context, bound);
		emit({ url: 'http://x/a' });
		emit({ url: 'http://x/csd', responseHeaders: { 'clear-site-data': '"storage"' } });
		expect(await clearSiteDataResponses(log)).toEqual(['GET http://x/csd -> Clear-Site-Data: "storage"']);
	}, 10_000);

	test('rr-05 the Service-Worker request header is recorded when the raw request headers arrive', async () => {
		const { context, emit } = harness();
		const log = recordRequests(context, bound);
		emit({ url: 'http://x/serviceWorker.bundle.js', requestHeaders: { 'service-worker': 'script' }, fromWorker: true });
		await log.settled();
		expect(log.entries()[0].serviceWorker).toBe('script');
	}, 10_000);

	test('rr-06 a response() that never answers is bounded: settled() returns and the response is unread', async () => {
		const { context, emit } = harness();
		const log = recordRequests(context, bound);
		emit({ url: 'http://x/serviceWorker.bundle.js', requestHeaders: 'never', response: 'never', fromWorker: true });
		const started = Date.now();
		await log.settled();
		expect(Date.now() - started).toBeLessThan(5_000);
		expect(log.entries()[0].unread).toEqual(['request headers', 'response headers']);
	}, 10_000);

	test('rr-07 an unread response is re-requested: clean clears it, a Clear-Site-Data is reported, the worker script is asked for with Service-Worker: script', async () => {
		const { context, emit } = harness();
		const log = recordRequests(context, bound);
		emit({ url: 'http://x/serviceWorker.bundle.js', requestHeaders: 'never', response: 'never', fromWorker: true });
		emit({ url: 'http://x/other', responseHeaders: 'never' });
		const asked: string[] = [];
		const clean = await clearSiteDataResponses(log, async (method, url, headers) => {
			asked.push(`${method} ${url} ${JSON.stringify(headers)}`);
			return { 'content-type': 'text/javascript' };
		});
		expect(clean).toEqual([]);
		expect(asked).toEqual(['GET http://x/serviceWorker.bundle.js {"service-worker":"script"}', 'GET http://x/other {}']);
		const planted = await clearSiteDataResponses(log, async (_method, url): Promise<Record<string, string>> => (url.endsWith('/other') ? { 'clear-site-data': '"*"' } : {}));
		expect(planted).toEqual(['GET http://x/other -> response headers unreadable in the browser; the re-request carries Clear-Site-Data: "*"']);
	}, 10_000);
});
