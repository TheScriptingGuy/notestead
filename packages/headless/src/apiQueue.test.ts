import { ApiGate, SyncingError, retryAfterSeconds } from './apiQueue.ts';

describe('the Data API gate', () => {
	test.each([
		[20_000, 1_500, 19],
		[40_000, 10_500, 30],
		[6_000, 60_500, 5],
		[200_000, 1_500, 60],
		[20_000, 20_000, 5],
	])('the Retry-After rule (A6 §4): p50 %i ms, elapsed %i ms → %i s', (p50, elapsed, expected) => {
		expect(retryAfterSeconds(p50, elapsed)).toBe(expected);
	});

	const gate = (timeoutMs = 1_000, onWrite?: () => void): ApiGate => new ApiGate({ baseUrl: 'http://127.0.0.1:1', queueTimeoutMs: timeoutMs, log: () => {}, outageStartedAt: () => undefined, onWrite });

	test('a call made while the gate is closed waits, then runs with the new token; a refused call never runs', async () => {
		jest.useFakeTimers();
		try {
			const g = gate();
			const seen: string[] = [];
			const waiting = g.withApi(async api => {
				seen.push(api.token);
				return 'ran';
			}).catch((error: unknown) => error);
			let ran = false;
			const refused = g.withApi(async () => {
				ran = true;
			});
			const refusal = refused.catch((error: unknown) => error);
			await jest.advanceTimersByTimeAsync(1_001);
			const error = await refusal as SyncingError;
			expect(error).toBeInstanceOf(SyncingError);
			expect({ status: error.status, ran }).toEqual({ status: 503, ran: false });
			expect(error.body.error).toContain(`retry in ${error.retryAfter} s`);
			// Both calls were queued together: the first one timed out as well.
			expect(await waiting).toBeInstanceOf(SyncingError);
			expect(seen).toEqual([]);
			const g2 = gate(10_000);
			const later = g2.withApi(async api => api.token);
			g2.open('tok');
			await expect(later).resolves.toBe('tok');
		} finally {
			jest.useRealTimers();
		}
	});

	test('drain waits for the calls in flight, and gives up on them after the timeout', async () => {
		jest.useFakeTimers();
		try {
			const lines: string[] = [];
			const g = new ApiGate({ baseUrl: 'x', queueTimeoutMs: 1_000, log: l => lines.push(l), outageStartedAt: () => undefined });
			g.open('t');
			let release: () => void = () => {};
			const inFlight = g.withApi(() => new Promise<void>(resolve => {
				release = resolve;
			}));
			g.close();
			let drained = false;
			const drain = g.drain(5_000).then(() => {
				drained = true;
			});
			await jest.advanceTimersByTimeAsync(4_000);
			expect(drained).toBe(false);
			release();
			await inFlight;
			await drain;
			expect(lines).toEqual([]);
			// A call that never ends: one warning, no path or query in it, and the next drain doesn't wait for it again.
			g.open('t');
			void g.withApi(() => new Promise<void>(() => {}));
			g.close();
			const second = g.drain(5_000);
			await jest.advanceTimersByTimeAsync(5_000);
			await second;
			expect(lines).toHaveLength(1);
			await g.drain(5_000);
		} finally {
			jest.useRealTimers();
		}
	});

	test('a write call arms the callback when it ends; a read does not', async () => {
		let writes = 0;
		const g = gate(1_000, () => writes++);
		g.open('t');
		await g.withApi(async () => 1);
		await g.withApi(async () => 1, { write: true });
		expect(writes).toBe(1);
	});

	describe('holds (ADR-0003 A9 §1 and §3)', () => {
		const holdGate = (extra: Partial<ConstructorParameters<typeof ApiGate>[0]> = {}): ApiGate => new ApiGate({
			baseUrl: 'http://127.0.0.1:1', queueTimeoutMs: 10_000, log: () => {}, outageStartedAt: () => undefined, ...extra,
		});

		beforeEach(() => {
			jest.useFakeTimers({ now: 1_000_000 });
		});
		afterEach(() => {
			jest.useRealTimers();
		});

		test('a search call waits for searchReadyChanged, one timer covers the queue and the wait, and the refusal says why', async () => {
			let ready = false;
			const g = holdGate({ searchReady: () => ready, searchPingAt: () => 1_000_000 - 2_000 });
			g.open('t');
			let ranAt: number | undefined;
			const held = g.withApi(async () => {
				ranAt = Date.now();
			}, { search: true });
			await jest.advanceTimersByTimeAsync(3_000);
			expect(ranAt).toBeUndefined();
			ready = true;
			g.searchReadyChanged();
			await held;
			expect(ranAt).toBe(1_003_000);

			ready = false;
			let ran = false;
			const refused = g.withApi(async () => {
				ran = true;
			}, { search: true }).then(() => null, (error: unknown) => error as SyncingError);
			await jest.advanceTimersByTimeAsync(10_001);
			const error = await refused as SyncingError;
			expect({ ran, status: error.status, text: error.body.error }).toEqual({ ran: false, status: 503, text: expect.stringContaining('search index') });
			expect(error.retryAfter).toBe(5); // pingAt + 15 s is long past
		});

		test('a search call made while the gate is closed runs after open() once ready, in the same 10 s', async () => {
			const g = holdGate({ searchReady: () => true });
			const call = g.withApi(async api => api.token, { search: true });
			await jest.advanceTimersByTimeAsync(5_000);
			g.open('new-token');
			await expect(call).resolves.toBe('new-token');
		});

		test('a resource call polls the probe every second, stops polling once started, and a failing probe counts as not yet', async () => {
			const states = [{ encryption_applied: 0, encryption_blob_encrypted: 1 }, 'fail', { encryption_applied: 0, encryption_blob_encrypted: 0 }] as const;
			let calls = 0;
			const g = holdGate({
				probeResource: async (_api, id) => {
					const next = states[Math.min(calls++, states.length - 1)];
					if (next === 'fail' || id === '') throw new Error('boom');
					return next;
				},
			});
			g.open('t');
			let ranAt: number | undefined;
			const call = g.withApi(async () => {
				ranAt = Date.now();
			}, { resource: 'a'.repeat(32) });
			await jest.advanceTimersByTimeAsync(1_900);
			expect(ranAt).toBeUndefined();
			await jest.advanceTimersByTimeAsync(300);
			await call;
			expect({ ranAt, calls }).toEqual({ ranAt: 1_002_000, calls: 3 });
			await jest.advanceTimersByTimeAsync(5_000);
			expect(calls).toBe(3);
		});

		test('stop() rejects a held call', async () => {
			const g = holdGate({ searchReady: () => false });
			g.open('t');
			const held = g.withApi(async () => 1, { search: true }).then(() => new Error('ran'), (error: unknown) => error as Error);
			g.stop();
			expect((await held).message).toBe('Notestead is shutting down');
		});
	});

	// ADR-0003 A13 §5: the percentiles over the last 25 outages, p95 by nearest rank.
	test('outageStats: null before the first outage; p50 rounded median; p95 the nearest rank; only the last 25 count', () => {
		const g = gate();
		expect(g.outageStats()).toBeNull();
		g.recordOutage(10_000);
		g.recordOutage(20_001);
		expect(g.outageStats()).toEqual({ p50: 15_001, p95: 20_001 });
		const h = gate();
		for (let i = 1; i <= 26; i++) h.recordOutage(i * 1_000);
		// 2…26 s remain: the median 14 s, the 24th of 25 (index ceil(23.75) - 1) 25 s.
		expect(h.outageStats()).toEqual({ p50: 14_000, p95: 25_000 });
	});

	test('queuedCount counts calls waiting for a closed gate, not running ones; a refused call leaves the count', async () => {
		jest.useFakeTimers();
		try {
			const g = gate(1_000);
			const first = g.withApi(async () => 1).catch(() => 'refused');
			expect(g.queuedCount()).toBe(1);
			await jest.advanceTimersByTimeAsync(1_001);
			expect(await first).toBe('refused');
			expect(g.queuedCount()).toBe(0);
			g.open('t');
			let release: () => void = () => undefined;
			const running = g.withApi(() => new Promise<void>(resolve => {
				release = resolve;
			}));
			expect(g.queuedCount()).toBe(0);
			release();
			await running;
		} finally {
			jest.useRealTimers();
		}
	});
});
