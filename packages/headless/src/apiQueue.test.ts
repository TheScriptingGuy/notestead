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
});
