import { jest } from '@jest/globals';
import { createSyncSeam } from './syncNow.ts';
import type { AttemptRecord, SyncStatus } from './syncStrategy.ts';

const record = (cycle: number, result: 'ok' | 'failed' = 'ok'): AttemptRecord => ({ startedAt: 's', finishedAt: 'f', result, cycle });
const base: SyncStatus = { state: 'serving', lastSync: 'x', apiUp: true, searchReady: true, queuedRequests: 0, outageMsP50: null, outageMsP95: null, cycle: 1, lastAttempt: record(1) };

describe('createSyncSeam', () => {
	afterEach(() => {
		jest.useRealTimers();
	});

	const make = (status: () => SyncStatus, waitMaxMs = 1000) => {
		const requests: string[] = [];
		const seam = createSyncSeam({ triggers: { request: async reason => void requests.push(reason), nextDueAt: () => 0 }, status, body: () => ({}), waitMaxMs });
		return { ...seam, requests };
	};

	test('the cycle asked for is the running one, else the next; wait false answers at once', async () => {
		const idle = make(() => base);
		expect(await idle.seam.syncNow(false)).toEqual({ state: 'running', cycle: 2 });
		const running = make(() => ({ ...base, cycle: 2 }));
		expect(await running.seam.syncNow(false)).toEqual({ state: 'running', cycle: 2 });
		expect(running.requests).toEqual(['manual']);
	});

	test('wait true answers with the record of that attempt, a failed one included, and not before', async () => {
		const m = make(() => base);
		let answer: Record<string, unknown> | undefined;
		void m.seam.syncNow(true).then(a => {
			answer = a;
		});
		await Promise.resolve();
		expect(answer).toBeUndefined();
		m.onAttempt(record(2, 'failed'));
		await Promise.resolve();
		expect(answer).toEqual({ state: 'done', ...record(2, 'failed') });
	});

	test('at the cap it answers running and leaves the cycle; the eta is the scheduler\'s due time', async () => {
		jest.useFakeTimers();
		const m = make(() => base, 2000);
		const answer = m.seam.syncNow(true);
		await jest.advanceTimersByTimeAsync(2000);
		expect(await answer).toEqual({ state: 'running', cycle: 2 });
		expect(m.requests).toEqual(['manual']);
		expect(m.seam.nextSyncEta()).toBe('1970-01-01T00:00:00.000Z');
	});

	test('before the first success no cycle is requested', async () => {
		const m = make(() => ({ ...base, lastSync: undefined, cycle: 0 }));
		expect(await m.seam.syncNow(true)).toEqual({ state: 'running', cycle: 0 });
		expect(m.requests).toEqual([]);
	});
});
