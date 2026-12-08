// SEARCH-1 M2-AC37 (docs/test-plans/SEARCH-1.md D5, S1-37-U02): `holdRequest(context, matcher)` holds the first request that matches, lets
// everything else through at once, and lets the held one through unchanged only after `release()`. A fake context and a fake Route record the
// calls and their order, so "continue() only after release()" is checked on the order of the calls, not on a clock.
import { describe, expect, test } from '@jest/globals';
import { holdRequest } from '../../e2e/support/holdRequest.ts';

type Handler = (route: FakeRoute) => Promise<void>;

interface FakeRoute {
	request: () => { serviceWorker: () => unknown; method: () => string };
	continue: () => Promise<void>;
}

const harness = () => {
	const calls: string[] = [];
	let handler: Handler | undefined;
	let matcher: unknown;
	const context = {
		route: (m: unknown, h: Handler): Promise<void> => {
			matcher = m;
			handler = h;
			calls.push('route');
			return Promise.resolve();
		},
		unroute: (m: unknown, h: Handler): Promise<void> => {
			calls.push(m === matcher && h === handler ? 'unroute' : 'unroute-other');
			return Promise.resolve();
		},
	};
	let clock = 1_000;
	const now = (): number => (clock += 10);
	const route = (name: string, source: 'page' | 'sw' = 'page'): FakeRoute => ({
		request: () => ({ serviceWorker: () => (source === 'sw' ? {} : null), method: () => 'GET' }),
		continue: () => {
			calls.push(`continue ${name}`);
			return Promise.resolve();
		},
	});
	// the handler is what Playwright calls for a matching request; the returned promise settles when the handler is done
	const arrive = (r: FakeRoute): Promise<void> => {
		calls.push(`arrive ${r.request().serviceWorker() ? 'sw' : 'page'}`);
		if (!handler) throw new Error('the hold did not register a route');
		return handler(r);
	};
	return { calls, context, route, arrive, now };
};

// Lets queued microtasks run, so a handler that wrongly continues at once has done so before the assertion.
const settle = async (): Promise<void> => {
	for (let i = 0; i < 5; i++) await Promise.resolve();
};

describe('holdRequest (M2-AC37)', () => {
	test('s1-37-u02 a request that arrives before release() is not continued until release() is called; the order of the calls proves it', async () => {
		const h = harness();
		const hold = await holdRequest(h.context, '**/content', { now: h.now });
		const done = h.arrive(h.route('A'));
		await settle();
		expect(h.calls).toEqual(['route', 'arrive page']);
		await hold.release();
		await done;
		expect(h.calls).toEqual(['route', 'arrive page', 'continue A']);
	});

	test('s1-37-u02 release() before the request arrives lets it through at once', async () => {
		const h = harness();
		const hold = await holdRequest(h.context, '**/content', { now: h.now });
		await hold.release();
		await h.arrive(h.route('A'));
		expect(h.calls).toEqual(['route', 'arrive page', 'continue A']);
		expect(hold.records()).toHaveLength(1);
		expect(hold.records()[0].held).toBe(false);
	});

	test('s1-37-u02 one match only: the second request passes at once while the first is still held', async () => {
		const h = harness();
		const hold = await holdRequest(h.context, '**/content', { now: h.now });
		const first = h.arrive(h.route('A', 'page'));
		await settle();
		await h.arrive(h.route('B', 'sw'));
		expect(h.calls).toEqual(['route', 'arrive page', 'arrive sw', 'continue B']);
		await hold.release();
		await first;
		expect(h.calls).toEqual(['route', 'arrive page', 'arrive sw', 'continue B', 'continue A']);
		expect(hold.records().map(r => [r.source, r.held])).toEqual([['page', true], ['sw', false]]);
	});

	test('s1-37-u02 the records carry the arrival, the release and the continue times in that order for the held request, and release() is idempotent', async () => {
		const h = harness();
		const hold = await holdRequest(h.context, '**/content', { now: h.now });
		const done = h.arrive(h.route('A'));
		await settle();
		expect(hold.releasedAt()).toBeNull();
		await hold.release();
		await hold.release();
		await done;
		const [record] = hold.records();
		expect(h.calls.filter(c => c.startsWith('continue'))).toEqual(['continue A']);
		expect(record.arrivedAt).toBeLessThan(hold.releasedAt() ?? 0);
		expect(record.continuedAt ?? 0).toBeGreaterThanOrEqual(hold.releasedAt() ?? Number.POSITIVE_INFINITY);
	});

	test('s1-37-u02 dispose() lets a held request through and removes the route, so a failing test cannot leave the app stuck', async () => {
		const h = harness();
		const hold = await holdRequest(h.context, '**/content', { now: h.now });
		const done = h.arrive(h.route('A'));
		await settle();
		await hold.dispose();
		await done;
		expect(h.calls).toEqual(['route', 'arrive page', 'unroute', 'continue A']);
	});
});
