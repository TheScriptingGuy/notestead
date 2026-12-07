// M2-S9 U01: the pure evidence helpers of the single-tab tests (docs/test-plans/M2-S9.md, U01; D2, D3, D6).
import { describe, expect, test } from '@jest/globals';
import { parseAccessLog } from '../../e2e/support/accessLog.ts';
import type { AccessEntry } from '../../e2e/support/accessLog.ts';
import type { NetEntry } from '../../e2e/support/network.ts';
import { dialogProblems, editRoute, isNoteContentPut, redirectEvidence, uploadAttempts, withoutHealthchecks } from '../../e2e/support/singleTab.ts';

const acc = (method: string, path: string, ts: number, status = 200): AccessEntry => ({ method, path, status, ts });

const id = '0123456789abcdef0123456789abcdef';
const net = (over: Omit<Partial<NetEntry>, 'at'> & { at?: number }): NetEntry => ({
	at: new Date(over.at ?? 1500).toISOString(),
	method: over.method ?? 'PUT',
	url: over.url ?? `http://127.0.0.1:1/joplin-server/api/items/root:/${id}.md:/content`,
	resourceType: 'fetch',
	fromServiceWorker: false,
	...(over.status !== undefined ? { status: over.status } : {}),
	...(over.failure !== undefined ? { failure: over.failure } : {}),
});

describe('single-tab evidence helpers', () => {
	describe('redirectEvidence', () => {
		test('st-01 a window with the waiting page twice and no main page counts only the waiting page', () => {
			const entries = [acc('GET', '/just-one-client.html', 1100), acc('GET', '/just-one-client.html', 1200)];
			expect(redirectEvidence(entries, 1000, 2000)).toEqual({ root: 0, index: 0, justOneClient: 2 });
		});

		test('st-02 a GET / inside the window counts; the bounds are inclusive; entries just outside are not counted', () => {
			const entries = [acc('GET', '/', 999), acc('GET', '/', 1000), acc('GET', '/', 1500), acc('GET', '/', 2000), acc('GET', '/', 2001)];
			expect(redirectEvidence(entries, 1000, 2000)).toEqual({ root: 3, index: 0, justOneClient: 0 });
		});

		test('st-03 GET /index.html counts as index', () => {
			expect(redirectEvidence([acc('GET', '/index.html', 1500)], 1000, 2000)).toEqual({ root: 0, index: 1, justOneClient: 0 });
		});

		test('st-04 other methods are not counted', () => {
			const entries = [acc('HEAD', '/', 1500), acc('POST', '/index.html', 1500), acc('HEAD', '/just-one-client.html', 1500)];
			expect(redirectEvidence(entries, 1000, 2000)).toEqual({ root: 0, index: 0, justOneClient: 0 });
		});

		test('st-05 other paths are ignored', () => {
			const entries = [acc('GET', '/manifest.json', 1500), acc('GET', '/joplin-server/api/items/root:/x.md:/content', 1500), acc('GET', '/closed.html', 1500)];
			expect(redirectEvidence(entries, 1000, 2000)).toEqual({ root: 0, index: 0, justOneClient: 0 });
		});
	});

	describe('editRoute', () => {
		test('st-06 a 2xx PUT of the note inside the window is uploaded-before-switch', () => {
			expect(editRoute([net({ status: 200 })], id, 1000, 2000)).toBe('uploaded-before-switch');
			expect(editRoute([net({ status: 204 })], id, 1000, 2000)).toBe('uploaded-before-switch');
		});

		test('st-07 the percent-encoded path counts too', () => {
			const url = `http://127.0.0.1:1/joplin-server/api/items/root%3A%2F${id}.md%3A%2Fcontent`;
			expect(editRoute([net({ url, status: 200 })], id, 1000, 2000)).toBe('uploaded-before-switch');
		});

		test('st-08 a failed PUT without a status is attempted-not-uploaded', () => {
			expect(editRoute([net({ failure: 'net::ERR_INTERNET_DISCONNECTED' })], id, 1000, 2000)).toBe('attempted-not-uploaded');
			expect(editRoute([net({ status: 500 })], id, 1000, 2000)).toBe('attempted-not-uploaded');
		});

		test('st-09 another id, a GET, or a PUT outside the window is local-only', () => {
			const other = '00000000000000000000000000000000';
			expect(editRoute([net({ url: `http://127.0.0.1:1/joplin-server/api/items/root:/${other}.md:/content`, status: 200 })], id, 1000, 2000)).toBe('local-only');
			expect(editRoute([net({ method: 'GET', status: 200 })], id, 1000, 2000)).toBe('local-only');
			expect(editRoute([net({ status: 200, at: 999 })], id, 1000, 2000)).toBe('local-only');
			expect(editRoute([net({ status: 200, at: 2001 })], id, 1000, 2000)).toBe('local-only');
		});

		test('st-10 an empty list is local-only', () => {
			expect(editRoute([], id, 1000, 2000)).toBe('local-only');
		});

		test('st-11 an upload wins over an earlier failed attempt', () => {
			expect(editRoute([net({ failure: 'x', at: 1100 }), net({ status: 200, at: 1200 })], id, 1000, 2000)).toBe('uploaded-before-switch');
		});
	});

	describe('dialogProblems', () => {
		test('st-12 no dialogs, no problems', () => {
			expect(dialogProblems([])).toEqual([]);
		});

		test('st-13 the fence 2 alert is named', () => {
			const message = 'At present, Joplin Web can only be open in one tab at a time. Please close the other instance of Joplin.';
			const problems = dialogProblems([{ message, ts: 1 }]);
			expect(problems).toHaveLength(1);
			expect(problems[0]).toContain('lockToSingleInstance');
		});

		test('st-14 any other dialog is quoted, at most 80 characters', () => {
			const message = `unexpected ${'x'.repeat(200)}`;
			const problems = dialogProblems([{ message, ts: 1 }]);
			expect(problems).toHaveLength(1);
			expect(problems[0]).toContain(message.slice(0, 80));
			expect(problems[0]).not.toContain(message.slice(0, 81));
		});
	});
	// The stack's own web container is probed by its healthcheck (`wget http://127.0.0.1:8080/` every ~2.5 s, busybox UA "Wget"), which is a GET / in
	// the same access log as the browser's. Found by the second WO-5 run of E01: a window of about a second caught one.
	describe('withoutHealthchecks', () => {
		const line = (over: { ip?: string; ua?: string; uri?: string; ts?: number } = {}): string => JSON.stringify({
			level: 'info', ts: over.ts ?? 1763700000.5, logger: 'http.log.access.log0', msg: 'handled request',
			request: { remote_ip: over.ip ?? '127.0.0.1', method: 'GET', host: '127.0.0.1:8080', uri: over.uri ?? '/', headers: { 'User-Agent': [over.ua ?? 'Wget'] } },
			status: 200, size: 10,
		});

		test('st-15 the container\'s own wget healthcheck is dropped, a browser GET / is kept', () => {
			const text = [line({ ts: 1763700001 }), line({ ip: '10.89.2.2', ua: 'Mozilla/5.0 Chrome/149', ts: 1763700002 }), line({ ts: 1763700003 })].join('\n');
			expect(parseAccessLog(withoutHealthchecks(text)).map(e => e.ts)).toEqual([1763700002000]);
		});

		test('st-16 only the pair (127.0.0.1, Wget) is a healthcheck: a browser on loopback and Wget from elsewhere stay', () => {
			const text = [line({ ip: '127.0.0.1', ua: 'Mozilla/5.0 Chrome/149' }), line({ ip: '10.89.2.2', ua: 'Wget' }), line({ ip: '127.0.0.1', ua: 'Wget/1.21', uri: '/index.html' })].join('\n');
			expect(parseAccessLog(withoutHealthchecks(text)).map(e => e.path)).toEqual(['/', '/']);
		});

		test('st-17 lines that are not JSON access lines pass through unchanged, in order', () => {
			const text = ['starting up', '{not json', line({ ip: '10.89.2.2', ua: 'x' })].join('\n');
			expect(withoutHealthchecks(text)).toBe(text);
		});

		test('st-18 a window that holds only healthchecks has no GET / after the filter', () => {
			const text = [line({ ts: 1000 }), line({ ts: 1002.5 })].join('\n');
			expect(redirectEvidence(parseAccessLog(withoutHealthchecks(text)), 0, 5_000_000)).toEqual({ root: 0, index: 0, justOneClient: 0 });
			expect(redirectEvidence(parseAccessLog(text), 0, 5_000_000).root).toBe(2);
		});
	});

	// D4' (docs/test-plans/M2-S9.md): E02 refuses tab 1's PUT of the note's content and proves the attempt from the network record.
	describe('isNoteContentPut', () => {
		const path = `/joplin-server/api/items/root:/${id}.md:/content`;

		test('st-19 a PUT on the note\'s content path is true, raw or percent-encoded, with or without a query', () => {
			expect(isNoteContentPut('PUT', `http://127.0.0.1:1${path}`, id)).toBe(true);
			expect(isNoteContentPut('PUT', `http://127.0.0.1:1/joplin-server/api/items/root%3A%2F${id}.md%3A%2Fcontent`, id)).toBe(true);
			expect(isNoteContentPut('PUT', `http://127.0.0.1:1${path}?x=1`, id)).toBe(true);
		});

		test('st-20 a GET on the path, or a PUT for another id, is false', () => {
			expect(isNoteContentPut('GET', `http://127.0.0.1:1${path}`, id)).toBe(false);
			expect(isNoteContentPut('PUT', `http://127.0.0.1:1/joplin-server/api/items/root:/00000000000000000000000000000000.md:/content`, id)).toBe(false);
		});

		test('st-21 PUT /batch_items is false', () => {
			expect(isNoteContentPut('PUT', 'http://127.0.0.1:1/joplin-server/api/batch_items', id)).toBe(false);
		});

		test('st-22 a longer path is false: a suffix match, not a substring', () => {
			expect(isNoteContentPut('PUT', `http://127.0.0.1:1${path}/extra`, id)).toBe(false);
		});

		test('st-23 a string that is not a URL is false', () => {
			expect(isNoteContentPut('PUT', 'not a url', id)).toBe(false);
		});
	});

	describe('uploadAttempts', () => {
		test('st-24 a 200 or 204 PUT is ok', () => {
			expect(uploadAttempts([net({ status: 200, at: 1100 }), net({ status: 204, at: 1200 })], id, 1000, 2000)).toEqual(['ok', 'ok']);
		});

		test('st-25 a 409 or 500 PUT, and a failed PUT without a status, are failed', () => {
			expect(uploadAttempts([net({ status: 409, at: 1100 }), net({ status: 500, at: 1200 }), net({ failure: 'net::ERR_CONNECTION_FAILED', at: 1300 })], id, 1000, 2000)).toEqual(['failed', 'failed', 'failed']);
		});

		test('st-26 a PUT with neither a status nor a failure is pending', () => {
			expect(uploadAttempts([net({ at: 1100 })], id, 1000, 2000)).toEqual(['pending']);
		});

		test('st-27 other ids, GETs and entries outside the window are ignored; the bounds are inclusive', () => {
			const other = '00000000000000000000000000000000';
			const entries = [
				net({ url: `http://127.0.0.1:1/joplin-server/api/items/root:/${other}.md:/content`, status: 200, at: 1500 }),
				net({ method: 'GET', status: 200, at: 1500 }),
				net({ status: 200, at: 999 }),
				net({ status: 200, at: 2001 }),
				net({ status: 200, at: 1000 }),
				net({ status: 500, at: 2000 }),
			];
			expect(uploadAttempts(entries, id, 1000, 2000)).toEqual(['ok', 'failed']);
		});

		test('st-28 two entries come back in the order of "at"', () => {
			expect(uploadAttempts([net({ status: 200, at: 1800 }), net({ failure: 'x', at: 1200 })], id, 1000, 2000)).toEqual(['failed', 'ok']);
		});

		test('st-29 an empty list is []', () => {
			expect(uploadAttempts([], id, 1000, 2000)).toEqual([]);
		});
	});
});
