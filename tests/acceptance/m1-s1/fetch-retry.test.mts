// C-Q10 (docs/test-plans/M4-closeout.md): the bounded retry that M1-AC4 uses to fetch its upstream fixture, proved
// against a local stub HTTP server. The waits are recorded by an injected sleep, so the rows take no wall time.
// Test plan: docs/test-plans/M1-S1.md, "M1-AC4 fixture fetch: bounded retry (C-Q10)".
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { after, before, describe, it } from 'node:test';
import { defaultDelaysMs, fetchBytesWithRetry, UpstreamOutageError } from '../support/fetchRetry.mts';

// The stub answers each request with the next status of the script for its path; the last status repeats.
const scripts = new Map<string, number[]>();
const hits = new Map<string, number>();
const server = createServer((req, res) => {
	const path = req.url ?? '/';
	const n = hits.get(path) ?? 0;
	hits.set(path, n + 1);
	const script = scripts.get(path) ?? [404];
	const status = script[Math.min(n, script.length - 1)];
	res.writeHead(status, { 'content-type': 'text/plain' });
	res.end(status === 200 ? `body of ${path}` : `status ${status}`);
});
let base = '';

const recorder = () => {
	const waits: number[] = [];
	return { waits, sleep: async (ms: number): Promise<void> => { waits.push(ms); } };
};

const stub = (path: string, statuses: number[]): string => {
	scripts.set(path, statuses);
	hits.set(path, 0);
	return `${base}${path}`;
};

describe('C-Q10 the M1-AC4 fixture fetch retries a bounded number of times', () => {
	before(async () => {
		await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
		base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
	});
	after(async () => {
		await new Promise<void>(resolve => server.close(() => resolve()));
	});

	it('FR-00 the default waits are 1, 2, 4 and 8 s (5 attempts)', () => {
		assert.deepEqual([...defaultDelaysMs], [1000, 2000, 4000, 8000]);
	});

	it('FR-01 503, 503, then 200: returns the body after 3 requests, having waited 1 s and 2 s', async () => {
		const r = recorder();
		const body = await fetchBytesWithRetry(stub('/fr01', [503, 503, 200]), { sleep: r.sleep });
		assert.equal(body.toString(), 'body of /fr01');
		assert.equal(hits.get('/fr01'), 3);
		assert.deepEqual(r.waits, [1000, 2000]);
	});

	it('FR-02 a 429 is retried like a 5xx', async () => {
		const r = recorder();
		const body = await fetchBytesWithRetry(stub('/fr02', [429, 200]), { sleep: r.sleep });
		assert.equal(body.toString(), 'body of /fr02');
		assert.equal(hits.get('/fr02'), 2);
		assert.deepEqual(r.waits, [1000]);
	});

	it('FR-03 503 every time: fails after 5 requests with "upstream outage", having waited 1, 2, 4 and 8 s', async () => {
		const r = recorder();
		const url = stub('/fr03', [503]);
		await assert.rejects(fetchBytesWithRetry(url, { sleep: r.sleep }), (error: unknown) => {
			assert.ok(error instanceof UpstreamOutageError, `expected UpstreamOutageError, got ${String(error)}`);
			assert.equal(error.message, `upstream outage: ${url} answered 503 after 5 attempts`);
			return true;
		});
		assert.equal(hits.get('/fr03'), 5);
		assert.deepEqual(r.waits, [1000, 2000, 4000, 8000]);
	});

	it('FR-04 control: a 404 is not retried and is not an outage (1 request, no wait)', async () => {
		const r = recorder();
		const url = stub('/fr04', [404, 200]);
		await assert.rejects(fetchBytesWithRetry(url, { sleep: r.sleep }), (error: unknown) => {
			assert.ok(error instanceof Error && !(error instanceof UpstreamOutageError), `a 404 must not be an outage: ${String(error)}`);
			assert.equal(error.message, `fetching ${url} answered 404 (not retried)`);
			return true;
		});
		assert.equal(hits.get('/fr04'), 1);
		assert.deepEqual(r.waits, []);
	});

	it('FR-05 control: another 4xx (403) is not retried either', async () => {
		const r = recorder();
		await assert.rejects(fetchBytesWithRetry(stub('/fr05', [403, 200]), { sleep: r.sleep }), /answered 403 \(not retried\)/);
		assert.equal(hits.get('/fr05'), 1);
		assert.deepEqual(r.waits, []);
	});

	it('FR-06 a network error (connection refused) is retried, then reported as an upstream outage', async () => {
		const closed = createServer();
		await new Promise<void>(resolve => closed.listen(0, '127.0.0.1', resolve));
		const port = (closed.address() as AddressInfo).port;
		await new Promise<void>(resolve => closed.close(() => resolve()));
		const r = recorder();
		const url = `http://127.0.0.1:${port}/fr06`;
		await assert.rejects(fetchBytesWithRetry(url, { sleep: r.sleep }), (error: unknown) => {
			assert.ok(error instanceof UpstreamOutageError, `expected UpstreamOutageError, got ${String(error)}`);
			assert.match(error.message, new RegExp(`^upstream outage: ${url.replace(/[.]/g, '\\.')} failed: .+ after 5 attempts$`));
			return true;
		});
		assert.deepEqual(r.waits, [1000, 2000, 4000, 8000]);
	});

	it('FR-07 a network error then a 200 returns the body (the error is not final)', async () => {
		const r = recorder();
		const url = stub('/fr07', [200]);
		let calls = 0;
		const flaky: typeof fetch = async (input, init) => {
			calls++;
			if (calls === 1) throw new TypeError('fetch failed');
			return fetch(input, init);
		};
		const body = await fetchBytesWithRetry(url, { sleep: r.sleep, fetchImpl: flaky });
		assert.equal(body.toString(), 'body of /fr07');
		assert.equal(calls, 2);
		assert.deepEqual(r.waits, [1000]);
	});
});
