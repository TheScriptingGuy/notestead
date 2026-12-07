// M2-S9 U01: the pure evidence helpers of the single-tab tests (docs/test-plans/M2-S9.md, U01; D2, D3, D6).
import { describe, expect, test } from '@jest/globals';
import type { AccessEntry } from '../../e2e/support/accessLog.ts';
import type { NetEntry } from '../../e2e/support/network.ts';
import { dialogProblems, editRoute, redirectEvidence } from '../../e2e/support/singleTab.ts';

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
});
