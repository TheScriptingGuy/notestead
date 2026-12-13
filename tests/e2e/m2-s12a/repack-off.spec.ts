// M2-S12a / M2-AC22-01 (docs/test-plans/M2-S12a.md §M2-AC22, the service-worker cache NEG; ADR-0011 Context): upstream's worker
// caches every same-origin page and script it fetches, the tool's included, and answers from that cache when the network answers
// not-OK (upstream:packages/app-mobile/web/serviceWorker.ts, `fetch` handler). Turning the tool off must still take effect at the
// next online visit: the off page answers 200, so the worker serves it and overwrites the cached tool page. Hazard control H
// proves the cache would otherwise serve the tool. Runs on the test's own `web` container (on, then redeployed off on the same
// port, so the same origin), never on the shared stack's `web`; so it needs no serial project (plan deviation, ## Results (RED)).
import { createHash } from 'node:crypto';
import type { Page } from '@playwright/test';
import { requireUpstreamBundle } from '../support/bundle.ts';
import { expect, test } from '../support/fixtures.ts';
import { appStartTimeoutMs } from '../support/pages/joplinWebApp.ts';
import { RepackTool, toolPath, toolReadyTimeoutMs } from '../support/pages/RepackTool.ts';
import { clearSiteDataResponses, recordRequests } from '../support/repackFlows.ts';
import { swCacheKeys, swCachedDigest, swRegistrationState } from '../support/swState.ts';
import { longSpecTimeoutMs } from '../support/timeouts.ts';
import { freePort } from '../../stack/stack.ts';

const scriptPaths = async (page: Page): Promise<string[]> =>
	page.locator('script[src]').evaluateAll(els => els.map(e => new URL((e as unknown as { src: string }).src).pathname).sort());

test.describe('M2-S12a turning the tool off reaches a browser that cached it', () => {
	test.describe.configure({ timeout: longSpecTimeoutMs });

	test('M2-AC22-01 after the tool was cached by the worker, a redeploy with PLUGIN_REPACKAGER=off shows the off page at the next online reload and overwrites the cached tool page (hazard control: with the network answering 404, the cache serves the tool)', async ({ stack, extraWebs, appContexts }) => {
		await requireUpstreamBundle(stack, 'M2-S12a');
		let web = await extraWebs.start({ role: 'web-extra', port: await freePort(), repackager: 'on' });
		const origin = new URL(web.url).origin;
		const toolUrl = new URL(toolPath, origin).href;
		const ctx = await appContexts.open(web.url, 'sw');
		const page = ctx.page;
		const tool = new RepackTool(page);
		const whole = recordRequests(ctx.context);
		let scripts: string[] = [];

		await test.step('1. the worker controls /', async () => {
			await page.goto(new URL('/', origin).href);
			await expect.poll(async () => (await swRegistrationState(page)).active, { message: 'the worker is activated', timeout: appStartTimeoutMs, intervals: [1_000] }).toBe('activated');
			if (!(await swRegistrationState(page)).controlled) await page.reload();
			await expect.poll(async () => (await swRegistrationState(page)).controlled, { message: 'the worker controls the page', timeout: 60_000, intervals: [500] }).toBe(true);
		});

		await test.step('2. the tool loads and the worker cached the tool page and each of its scripts', async () => {
			await tool.open(origin);
			scripts = await scriptPaths(page);
			expect(scripts.length, 'the tool page loads at least one script').toBeGreaterThan(0);
			for (const s of scripts) expect(s.startsWith(toolPath), `${s} lies under the prefix`).toBe(true);
			await expect.poll(async () => {
				const keys = await swCacheKeys(page);
				return [toolPath, ...scripts].filter(p => !keys.includes(p));
			}, { message: 'the tool page and its scripts are in the worker\'s cache', timeout: 30_000, intervals: [500] }).toEqual([]);
		});

		await test.step('3. hazard control H: the network answers 404 for the tool page; one reload shows the tool from the cache', async () => {
			await ctx.context.route(url => url.href === toolUrl, route => route.fulfill({ status: 404, contentType: 'text/plain', body: 'not found (hazard control)' }));
			await page.reload();
			try {
				await tool.ready().waitFor({ state: 'attached', timeout: toolReadyTimeoutMs });
			} catch {
				throw new Error('service-worker cache hazard changed: with a 404 from the network the worker no longer served the cached tool page (drift to triage, ADR-0011 Context)');
			}
		});

		await test.step('4. redeploy web with PLUGIN_REPACKAGER=off on the same port', async () => {
			await ctx.context.unrouteAll();
			web = await extraWebs.redeploy(web, { repackager: 'off' });
			expect(new URL(web.url).origin).toBe(origin);
		});

		await test.step('5. one online reload: the off page, no tool, no tool script answered, and the cached tool page is now the off page', async () => {
			const offPage = Buffer.from(await (await fetch(toolUrl)).arrayBuffer());
			expect(offPage.toString('utf8'), 'the off page names the variable').toContain('PLUGIN_REPACKAGER');
			const log = recordRequests(ctx.context);
			await page.reload();
			await expect(page.getByText(/turned off/i).first()).toBeVisible({ timeout: 60_000 });
			await expect(tool.ready()).toHaveCount(0);
			await log.settled();
			const js = log.entries().filter(e => scripts.includes(new URL(e.url).pathname) && /javascript/.test(e.contentType ?? ''));
			expect(js.map(e => new URL(e.url).pathname), 'no tool script answered with JavaScript').toEqual([]);
			const sha = createHash('sha256').update(offPage).digest('hex');
			await expect.poll(async () => (await swCachedDigest(page, toolPath))?.sha256, { message: 'the cached tool page was overwritten by the off page', timeout: 30_000, intervals: [500] }).toBe(sha);
			log.stop();
		});
		expect(await clearSiteDataResponses(whole), 'no response with Clear-Site-Data, on or off').toEqual([]);
		whole.stop();
	});
});
