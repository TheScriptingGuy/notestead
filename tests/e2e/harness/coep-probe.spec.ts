// H-COI-01 to H-COI-04 (docs/test-plans/M2-S7.md harness table): the `coepProbe` fixture and the service-worker phase helpers, proven on
// their own before the M2-AC17 specs rely on them.
//   H-COI-01  a cross-origin image of the probe server loads in a plain page of the test `web` and is in the hit log (positive control);
//             a page on the probe origin is not cross-origin isolated (negative control for the isolation reading)
//   H-COI-02  `effectiveDocumentPolicy` reads the document a worker served, `restartWorkerCold` stops the worker (CDP status `stopped`
//             before the reload) and the worker runs again after it
//   H-COI-03  `extraWebs.start({ coep })` and `appContexts.open(..., { serviceWorkers, ignoreHTTPSErrors })`, used by both tests
//   H-COI-04  `NoteScreen.viewerExternalImages`, covered by the M2-AC17 specs' controls (the positive control there is corp-cross)
// Needs the real upstream bundle in the web image: NOTESTEAD_WEB_ARTIFACT=<CI artifact dir> (or NOTESTEAD_WEB_IMAGE).
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { requireUpstreamBundle } from '../support/bundle.ts';
import { coepTest as test, expect } from '../support/coepProbe.ts';
import { reloadWarm, restartWorkerCold, watchDocuments, effectiveDocumentPolicy } from '../support/swPhase.ts';
import { swController } from '../support/swState.ts';
import { longSpecTimeoutMs } from '../support/timeouts.ts';
import { waitFor } from '../../support/poll.ts';
import { findRepoRoot } from '../../support/repoRoot.ts';

test.describe('H-COI the COEP probe harness', () => {
	test.describe.configure({ timeout: longSpecTimeoutMs });

	test('H-COI-01a a cross-origin image of the probe server loads in a plain page of the test web, and its request is in the hit log', async ({ stack, browser, extraWebs, appContexts, coepProbe }) => {
		// RU-3: which browser the probe ran on, and the globalSetup's browser set, so a later run on a fallback revision shows it
		let browsersJson = '(test-results/e2e/browsers.json not found)';
		try {
			browsersJson = readFileSync(join(findRepoRoot(), 'test-results', 'e2e', 'browsers.json'), 'utf8');
		} catch {
			// recorded as not found
		}
		const probeBrowserPath = test.info().outputPath('probe-browser.json');
		writeFileSync(probeBrowserPath, `${JSON.stringify({ browserVersion: browser.version(), browsers: JSON.parse(browsersJson.startsWith('(') ? 'null' : browsersJson) as unknown }, null, 2)}\n`);
		await test.info().attach('probe-browser.json', { path: probeBrowserPath, contentType: 'application/json' });
		await requireUpstreamBundle(stack, 'M2-S7');
		const web = await extraWebs.start({ role: 'web-extra' });
		const ctx = await appContexts.open(web.url, 'coi-plain', { serviceWorkers: 'block', ignoreHTTPSErrors: true });
		ctx.network.allow(`${coepProbe.origin}/`);
		await ctx.page.goto(`${web.url}/manifest.json`);
		const token = coepProbe.newToken();
		const loaded = await ctx.page.evaluate(async url => {
			const g = globalThis as unknown as { document: { createElement: (t: string) => { onload: () => void; onerror: () => void; src: string; naturalWidth: number; naturalHeight: number }; body: { appendChild: (e: unknown) => void } } };
			return new Promise<{ ok: boolean; width: number; height: number }>(resolve => {
				const img = g.document.createElement('img');
				img.onload = () => resolve({ ok: true, width: img.naturalWidth, height: img.naturalHeight });
				img.onerror = () => resolve({ ok: false, width: 0, height: 0 });
				img.src = url;
				g.document.body.appendChild(img);
			});
		}, coepProbe.imageUrl(token, 'corp-cross'));
		expect(loaded, 'the CORP cross-origin image renders: the host map, the certificate and the page agree').toEqual({ ok: true, width: 7, height: 5 });
		const hits = coepProbe.hits(token);
		expect(hits.map(h => h.variant), 'the request is in the hit log').toEqual(['corp-cross']);
		expect(hits[0].secFetchMode, 'an image request is no-cors').toBe('no-cors');
		expect(hits[0].hasCookie, 'no cookie goes to the probe origin').toBe(false);
	});

	test('H-COI-01b NEG: a page on the probe origin (no COOP, no COEP) is not cross-origin isolated', async ({ stack, extraWebs, appContexts, coepProbe }) => {
		await requireUpstreamBundle(stack, 'M2-S7');
		const web = await extraWebs.start({ role: 'web-extra' });
		const ctx = await appContexts.open(web.url, 'coi-probe-origin', { serviceWorkers: 'block', ignoreHTTPSErrors: true });
		ctx.network.allow(`${coepProbe.origin}/`);
		const response = await ctx.page.goto(coepProbe.plainUrl);
		expect(response?.status(), 'the probe origin answers').toBe(200);
		const isolated = await ctx.page.evaluate(() => (globalThis as unknown as { crossOriginIsolated: boolean }).crossOriginIsolated);
		expect(isolated, 'the isolation reading can tell a page without COOP/COEP from the app').toBe(false);
	});

	test('H-COI-02 a warm reload is served by the worker; restartWorkerCold stops the worker (CDP: stopped) before the reload and it runs again after', async ({ stack, extraWebs, appContexts }) => {
		await requireUpstreamBundle(stack, 'M2-S7');
		const web = await extraWebs.start({ role: 'web-extra' });
		const ctx = await appContexts.open(web.url, 'coi-phase', { ignoreHTTPSErrors: true });
		watchDocuments(ctx.context);
		await ctx.page.goto(web.url);
		await expect.poll(() => swController(ctx.page), { message: 'the worker controls the page', timeout: 120_000, intervals: [500] }).not.toBeNull();
		await reloadWarm(ctx.page);
		const warm = await effectiveDocumentPolicy(ctx.page);
		expect(warm.fromServiceWorker, 'after a warm reload the document is from the worker').toBe(true);
		const phase = await restartWorkerCold(ctx.page);
		expect(phase.beforeReload.length, 'the worker has at least one version').toBeGreaterThan(0);
		expect(phase.beforeReload.every(s => s === 'stopped'), `every version of the origin was stopped before the reload (saw ${phase.beforeReload.join(', ')})`).toBe(true);
		await waitFor('the worker to run again', async () => ((await swController(ctx.page)) !== null ? true : undefined), { timeoutMs: 60_000, intervalMs: 500 });
		expect(phase.afterReload, 'a worker version runs after the reload').toContain('running');
		const cold = await effectiveDocumentPolicy(ctx.page);
		expect(cold.fromServiceWorker, 'the cold document is from the worker too').toBe(true);
	});
});
