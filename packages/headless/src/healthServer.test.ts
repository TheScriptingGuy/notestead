import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { startHealthServer } from './healthServer.ts';
import type { SyncStatus } from './syncStrategy.ts';

const info = { cliVersion: '3.7.1', syncVersion: 3 };
// The three fields every snapshot carries (ADR-0003 A13 §2: nothing measured yet).
const idle = { queuedRequests: 0, outageMsP50: null, outageMsP95: null, cycle: 0 };

describe('health server', () => {
	let server: Server;
	let base: string;
	let status: SyncStatus;

	beforeEach(async () => {
		status = { state: 'starting', apiUp: false, searchReady: false, ...idle };
		server = await startHealthServer({ host: '127.0.0.1', port: 0, status: () => status, info });
		base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
	});

	afterEach(async () => {
		await new Promise(resolve => server.close(resolve));
	});

	const get = async (path: string, method = 'GET'): Promise<{ status: number; type: string | null; body: string }> => {
		const res = await fetch(`${base}${path}`, { method });
		return { status: res.status, type: res.headers.get('content-type'), body: await res.text() };
	};

	test('answers GET /healthz with 503 {"state":"starting"} until ready, then 200 with lastSync', async () => {
		expect(await get('/healthz')).toEqual({ status: 503, type: 'application/json; charset=utf-8', body: '{"state":"starting"}' });
		status = { state: 'serving', lastSync: '2026-10-05T18:15:00.000Z', apiUp: true, searchReady: true, ...idle };
		expect(await get('/healthz')).toEqual({ status: 200, type: 'application/json; charset=utf-8', body: '{"state":"ready","lastSync":"2026-10-05T18:15:00.000Z"}' });
		expect((await get('/healthz?x=1')).status).toBe(200);
		status = { state: 'stopping', lastSync: '2026-10-05T18:15:00.000Z', apiUp: true, searchReady: true, ...idle };
		expect(await get('/healthz')).toEqual({ status: 503, type: 'application/json; charset=utf-8', body: '{"state":"stopping"}' });
		status = { state: 'degraded', apiUp: false, searchReady: false, ...idle };
		expect(await get('/healthz')).toEqual({ status: 503, type: 'application/json; charset=utf-8', body: '{"state":"degraded"}' });
		// A9 §4: the configuration failures carry their reason.
		status = { state: 'degraded', apiUp: false, searchReady: false, degradedReason: 'e2ee-password', ...idle };
		expect(await get('/healthz')).toEqual({ status: 503, type: 'application/json; charset=utf-8', body: '{"state":"degraded","reason":"e2ee-password"}' });
		// Before the first success an outage still reads starting (M1-AC15); after it, 200 syncing (A6).
		status = { state: 'cycling', apiUp: false, searchReady: false, ...idle };
		expect(await get('/healthz')).toEqual({ status: 503, type: 'application/json; charset=utf-8', body: '{"state":"starting"}' });
		const since = new Date(Date.now() - 5_000).toISOString();
		status = { state: 'cycling', lastSync: '2026-10-05T18:15:00.000Z', apiUp: false, searchReady: false, outageSince: since, ...idle };
		expect(await get('/healthz')).toEqual({ status: 200, type: 'application/json; charset=utf-8', body: `{"state":"syncing","lastSync":"2026-10-05T18:15:00.000Z","since":"${since}"}` });
	});

	test('answers GET /status with the full fact: state, nulls until known, our own labels (A13)', async () => {
		// Nothing known yet: every key without `?` is present (null), `reason` and `outageSince` are absent.
		expect(JSON.parse((await get('/status')).body)).toEqual({
			state: 'starting', apiUp: false, cliVersion: '3.7.1', syncVersion: 3, searchReady: false, cycle: 0,
			lastSync: null, lastSuccessAt: null, nextSyncAt: null, queuedRequests: 0, outageMsP50: null, outageMsP95: null,
		});
		const attempt = { startedAt: '2026-10-05T18:15:00.000Z', finishedAt: '2026-10-05T18:15:02.000Z', result: 'failed' as const, error: 'target:auth:403', cycle: 1 };
		const outageSince = new Date(Date.now() - 1_000).toISOString();
		status = {
			state: 'cycling', lastSync: '2026-10-05T18:00:00.000Z', apiUp: false, searchReady: false, outageSince, lastAttempt: attempt,
			nextSyncAt: '2026-10-05T18:15:03.000Z', queuedRequests: 2, cycle: 1, outageMsP50: 15_000, outageMsP95: 20_001,
		};
		expect(JSON.parse((await get('/status')).body)).toEqual({
			state: 'syncing', apiUp: false, cliVersion: '3.7.1', syncVersion: 3, searchReady: false, outageSince, cycle: 1,
			lastSync: attempt, lastSuccessAt: '2026-10-05T18:00:00.000Z', nextSyncAt: '2026-10-05T18:15:03.000Z', queuedRequests: 2, outageMsP50: 15_000, outageMsP95: 20_001,
		});
		// `reason` exactly while degraded, the same as /healthz's.
		status = { state: 'degraded', apiUp: false, searchReady: false, degradedReason: 'crash-loop', ...idle };
		expect(JSON.parse((await get('/status')).body)).toMatchObject({ state: 'degraded', reason: 'crash-loop' });
		expect(JSON.parse((await get('/healthz')).body)).toEqual({ state: 'degraded', reason: 'crash-loop' });
	});

	test('answers HEAD /healthz with the status and no body; other methods get 405', async () => {
		expect(await get('/healthz', 'HEAD')).toEqual({ status: 503, type: 'application/json; charset=utf-8', body: '' });
		expect((await get('/healthz', 'POST')).status).toBe(405);
	});

	test('relays nothing of the Data API: every other path is 404', async () => {
		status = { state: 'serving', lastSync: '2026-10-05T18:15:00.000Z', apiUp: true, searchReady: true, ...idle };
		for (const path of ['/', '/ping', '/notes', '/api/ping', '/api/notes/abc', '/healthz/x']) {
			expect({ path, ...(await get(path)) }).toEqual({ path, status: 404, type: 'application/json; charset=utf-8', body: '{"error":"not found"}' });
		}
	});
});
