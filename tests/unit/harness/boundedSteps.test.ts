// M5-H2 (docs/test-plans/M5-H2.md): the bounded, logged steps of tests/support/boundedSteps.ts and their use in swPhase.ts and
// swTimeline.ts. Fake pages and CDP sessions whose calls never answer stand in for the hung CDP calls of H-COI-HANG (51709952150,
// 51875811900) and for the `sw.stop()` detach that held M2-AC16-03 for 22 minutes (51851522763) and 21 minutes (51306718797). The
// limits are tens of milliseconds here, so a row that fails to time out fails Jest's own timeout instead of hanging.
import { describe, expect, test } from '@jest/globals';
import { stepTrail } from '../../support/boundedSteps.ts';
import { documentPolicies, reloadWarm, restartWorkerCold, watchDocuments } from '../../e2e/support/swPhase.ts';
import type { SwPhaseLimits } from '../../e2e/support/swPhase.ts';
import { recordSwTimeline } from '../../e2e/support/swTimeline.ts';
import type { BrowserContext, Page } from '@playwright/test';

const never = <T>(): Promise<T> => new Promise<T>(() => undefined);
const fast: Partial<SwPhaseLimits> = { cdpMs: 60, evaluateMs: 60, headersMs: 60, navigationMs: 60, marginMs: 20 };

type Handler = (event: unknown) => void;

// A CDP session: `send` answers per method (a value, or never), `detach` answers or never; events are emitted by the test.
const fakeCdp = (answers: Record<string, 'never' | (() => void)>, detach: 'ok' | 'never' = 'ok') => {
	const handlers = new Map<string, Handler[]>();
	const sent: string[] = [];
	const cdp = {
		on: (event: string, h: Handler) => { handlers.set(event, [...(handlers.get(event) ?? []), h]); },
		send: (method: string) => {
			sent.push(method);
			const a = answers[method];
			if (a === 'never') return never();
			a?.();
			return Promise.resolve({});
		},
		detach: () => (detach === 'never' ? never() : Promise.resolve()),
		emit: (event: string, payload: unknown) => { for (const h of handlers.get(event) ?? []) h(payload); },
	};
	return { cdp, sent };
};

// A page of origin http://app.test controlled by a worker; `reload`, `waitForLoadState` and `evaluate` answer unless told not to.
const fakePage = (cdp: unknown, opts: { evaluate?: 'never'; newCDPSession?: 'never' } = {}) => {
	const page = {
		url: () => 'http://app.test/',
		reload: () => Promise.resolve(null),
		waitForLoadState: () => Promise.resolve(),
		evaluate: (fn: unknown) => (opts.evaluate === 'never' && String(fn).includes('manifest.json') ? never() : Promise.resolve(String(fn).includes('manifest.json') ? 200 : 'http://app.test/serviceWorker.bundle.js')),
		context: () => context,
	};
	const context = {
		browser: () => ({ browserType: () => ({ name: () => 'chromium' }) }),
		newCDPSession: () => (opts.newCDPSession === 'never' ? never() : Promise.resolve(cdp)),
		on: () => undefined,
	};
	return page as unknown as Page;
};

const version = (runningStatus: string) => ({ versions: [{ versionId: '0', runningStatus, scriptURL: 'http://app.test/serviceWorker.bundle.js' }] });

describe('M5-H2 bounded harness steps', () => {
	describe('bounded steps (M5-H2)', () => {
		test('bs-01 a step that answers keeps its value and logs started and done', async () => {
			const lines: string[] = [];
			const steps = stepTrail('scope', { log: l => lines.push(l) });
			await expect(steps.run('one', 1_000, () => Promise.resolve(7))).resolves.toBe(7);
			expect(lines).toEqual([expect.stringMatching(/^scope: one started \(limit 1000 ms\)$/), expect.stringMatching(/^scope: one done in \d+ ms$/)]);
		});

		test('bs-02 NEG: a step that never answers fails within its limit, naming the scope, the step and the steps done before it', async () => {
			const lines: string[] = [];
			const steps = stepTrail('scope', { log: l => lines.push(l) });
			await steps.run('first', 1_000, () => Promise.resolve());
			await expect(steps.run('the stuck one', 50, never)).rejects.toThrow(/^scope: step "the stuck one" did not answer within 50 ms; steps done before it: first \(\d+ ms\)$/);
			expect(lines[lines.length - 1]).toMatch(/^scope: the stuck one FAILED after \d+ ms: scope: step "the stuck one" did not answer within 50 ms$/);
		});

		test('bs-03 a step that throws is named, with the original message', async () => {
			const steps = stepTrail('scope', { log: () => undefined });
			await expect(steps.run('boom', 1_000, () => Promise.reject(new Error('page.reload: net::ERR_FAILED')))).rejects.toThrow('scope: step "boom" failed: page.reload: net::ERR_FAILED; steps done before it: none');
		});

		test('bs-04 settle (cleanup): a step that never answers returns its failure within the limit instead of throwing', async () => {
			const steps = stepTrail('scope', { log: () => undefined });
			await expect(steps.settle('detach', 50, never)).resolves.toMatch(/^scope: step "detach" did not answer within 50 ms/);
			await expect(steps.settle('detach', 1_000, () => Promise.resolve())).resolves.toBeUndefined();
		});
	});

	describe('swPhase helpers are bounded (M5-H2, H-COI-HANG)', () => {
		test('sp-01 control: restartWorkerCold with answering CDP calls stops the worker, reloads and returns the phases', async () => {
			const { cdp, sent } = fakeCdp({});
			cdp.send = ((method: string) => {
				sent.push(method);
				if (method === 'ServiceWorker.enable') queueMicrotask(() => cdp.emit('ServiceWorker.workerVersionUpdated', version('running')));
				if (method === 'ServiceWorker.stopAllWorkers') queueMicrotask(() => cdp.emit('ServiceWorker.workerVersionUpdated', version('stopped')));
				return Promise.resolve({});
			}) as typeof cdp.send;
			const page = fakePage(cdp);
			(page as unknown as { reload: () => Promise<null> }).reload = () => {
				queueMicrotask(() => cdp.emit('ServiceWorker.workerVersionUpdated', version('running')));
				return Promise.resolve(null);
			};
			const lines: string[] = [];
			await expect(restartWorkerCold(page, { limits: fast, log: l => lines.push(l) })).resolves.toEqual({ beforeReload: ['stopped'], afterReload: ['running'] });
			expect(sent).toEqual(['ServiceWorker.enable', 'ServiceWorker.stopAllWorkers']);
			expect(lines.filter(l => / done in /.test(l)).map(l => l.replace(/^swPhase restartWorkerCold: | done in \d+ ms$/g, ''))).toEqual([
				'open a CDP session on the page',
				'CDP ServiceWorker.enable',
				'wait for the origin\'s worker versions to be reported',
				'stop every worker version of the origin (CDP ServiceWorker.stopAllWorkers until all report stopped)',
				'the cold reload',
				'the cold reload: wait for load state "load"',
				'wait for a worker version to run again',
				'wait for the worker to control the page',
				'detach the CDP session',
			]);
		});

		test('sp-02 NEG: restartWorkerCold whose ServiceWorker.enable never answers fails within the limit and names that step', async () => {
			const { cdp } = fakeCdp({ 'ServiceWorker.enable': 'never' });
			await expect(restartWorkerCold(fakePage(cdp), { limits: fast, log: () => undefined })).rejects.toThrow(/^swPhase restartWorkerCold: step "CDP ServiceWorker\.enable" did not answer within 60 ms; steps done before it: open a CDP session on the page \(\d+ ms\)$/);
		});

		test('sp-03 NEG: restartWorkerCold whose newCDPSession never answers names that step', async () => {
			const { cdp } = fakeCdp({});
			await expect(restartWorkerCold(fakePage(cdp, { newCDPSession: 'never' }), { limits: fast, log: () => undefined })).rejects.toThrow('swPhase restartWorkerCold: step "open a CDP session on the page" did not answer within 60 ms');
		});

		test('sp-04 NEG: a detach that never answers after a failed step does not hide the step\'s error, and is logged', async () => {
			const { cdp } = fakeCdp({ 'ServiceWorker.enable': 'never' }, 'never');
			const lines: string[] = [];
			await expect(restartWorkerCold(fakePage(cdp), { limits: fast, log: l => lines.push(l) })).rejects.toThrow('step "CDP ServiceWorker.enable" did not answer');
			expect(lines[lines.length - 1]).toMatch(/^swPhase restartWorkerCold: detach the CDP session FAILED after \d+ ms: .*did not answer within 60 ms$/);
		});

		test('sp-05 NEG: reloadWarm whose fetch through the worker never answers names the reload and the step', async () => {
			await expect(reloadWarm(fakePage(fakeCdp({}).cdp, { evaluate: 'never' }), { limits: fast, log: () => undefined })).rejects.toThrow(/^swPhase reloadWarm: step "reload 1: fetch \/manifest\.json through the worker" did not answer within 60 ms; steps done before it: reload 1 of 2 \(\d+ ms\), reload 1: wait for load state "load" \(\d+ ms\), reload 1: wait for the worker to control the page \(\d+ ms\)$/);
		});

		test('sp-06 NEG: documentPolicies fails naming the document whose headers never arrive (it is not dropped)', async () => {
			let emit: (r: unknown) => void = () => undefined;
			const context = { on: (_: string, h: (r: unknown) => void) => { emit = h; } } as unknown as BrowserContext;
			const page = { context: () => context } as unknown as Page;
			const frame = { page: () => page };
			(page as unknown as { mainFrame: () => unknown }).mainFrame = () => frame;
			watchDocuments(context);
			const response = (headers: Promise<Record<string, string>>) => ({ request: () => ({ resourceType: () => 'document', frame: () => frame }), allHeaders: () => headers, url: () => 'http://app.test/', status: () => 200, fromServiceWorker: () => true });
			emit(response(Promise.resolve({ 'cross-origin-embedder-policy': 'credentialless' })));
			await expect(documentPolicies(page, { limits: fast })).resolves.toEqual([expect.objectContaining({ coep: 'credentialless', fromServiceWorker: true })]);
			emit(response(never()));
			await expect(documentPolicies(page, { limits: fast })).rejects.toThrow('documentPolicies: the headers of main-frame document 2 of 2 did not answer within 60 ms');
		});
	});

	describe('swTimeline recordSwTimeline is bounded (M5-H2, the M2-AC16-03 `sw.stop()` hang)', () => {
		test('st-01 NEG: stop() with a detach that never answers returns within the limit, naming the step, and does not throw', async () => {
			const { cdp } = fakeCdp({}, 'never');
			const lines: string[] = [];
			const sw = await recordSwTimeline(fakePage(cdp), { cdpMs: 60, log: l => lines.push(l) });
			await expect(sw.stop()).resolves.toMatch(/^swTimeline recordSwTimeline: step "detach the CDP session" did not answer within 60 ms/);
			expect(lines[lines.length - 1]).toMatch(/detach the CDP session FAILED after \d+ ms/);
		});

		test('st-02 control: stop() with a detach that answers returns nothing', async () => {
			const sw = await recordSwTimeline(fakePage(fakeCdp({}).cdp), { cdpMs: 1_000, log: () => undefined });
			await expect(sw.stop()).resolves.toBeUndefined();
		});

		test('st-03 NEG: a start whose Page.enable never answers fails naming the step', async () => {
			await expect(recordSwTimeline(fakePage(fakeCdp({ 'Page.enable': 'never' }).cdp), { cdpMs: 60, log: () => undefined })).rejects.toThrow(/^swTimeline recordSwTimeline: step "CDP Page\.enable" did not answer within 60 ms; steps done before it: open a CDP session on the page \(\d+ ms\), CDP ServiceWorker\.enable \(\d+ ms\)$/);
		});
	});
});
