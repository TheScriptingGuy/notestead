// M2-S12a / M2-AC26 in a worker-controlled context (docs/test-plans/M2-S12a.md §M2-AC26, R8, I6, F8). H01 characterises the
// browser: its update check of the registered worker script carries `Service-Worker: script`, and a page's own fetch of the same
// URL does not (so outsidePrefix.ts can tell them apart). 02: using the tool in a context the app already set up leaves the app's
// profile (OPFS, IndexedDB, localStorage) as it was, and outside the prefix only that update check may be requested. Both run on
// the test's own `web` container (PLUGIN_REPACKAGER=on), so its access log is this test's alone.
import { randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Page } from '@playwright/test';
import { requireUpstreamBundle } from '../support/bundle.ts';
import { expect, test } from '../support/fixtures.ts';
import { openUnlockedWebApp } from '../support/flows.ts';
import { outsidePrefixViolations, toolPrefix } from '../support/outsidePrefix.ts';
import { JoplinWebApp, appStartTimeoutMs } from '../support/pages/joplinWebApp.ts';
import { RepackTool } from '../support/pages/RepackTool.ts';
import { buildCanaryJpl } from '../support/pluginCanary.ts';
import { clearSiteDataResponses, downloadRepacked, observedFromAccessLog, observedFromNetwork, profileSnapshot, recordRequests, settledProfileSnapshot } from '../support/repackFlows.ts';
import { swRegistrationState } from '../support/swState.ts';
import { longSpecTimeoutMs } from '../support/timeouts.ts';
import { freePort } from '../../stack/stack.ts';

// The path of the registered worker's script, read in the page (F8: `/serviceWorker.bundle.js` at the pin).
const registeredScriptPath = async (page: Page): Promise<string> => page.evaluate(async () => {
	const g = globalThis as unknown as { navigator: { serviceWorker: { getRegistration: () => Promise<{ active: { scriptURL: string } | null } | undefined> } } };
	const url = (await g.navigator.serviceWorker.getRegistration())?.active?.scriptURL;
	if (!url) throw new Error('no active service worker');
	return new URL(url).pathname;
});

const waitControlled = async (page: Page): Promise<void> => {
	await expect.poll(async () => (await swRegistrationState(page)).active, { message: 'the worker is activated', timeout: appStartTimeoutMs, intervals: [1_000] }).toBe('activated');
	if (!(await swRegistrationState(page)).controlled) await page.reload();
	await expect.poll(async () => (await swRegistrationState(page)).controlled, { message: 'the worker controls the page', timeout: 60_000, intervals: [500] }).toBe(true);
};

test.describe('M2-S12a the tool in a worker-controlled context', () => {
	test.describe.configure({ timeout: longSpecTimeoutMs });

	test('M2-AC26-H01 the browser\'s update check of the registered worker script carries Service-Worker: script; a page fetch of the same URL does not and is rejected by the classifier', async ({ stack, extraWebs, appContexts }) => {
		await requireUpstreamBundle(stack, 'M2-S12a');
		const web = await extraWebs.start({ role: 'web-extra', port: await freePort(), repackager: 'on' });
		const origin = new URL(web.url).origin;
		const ctx = await appContexts.open(web.url, 'app');
		await ctx.page.goto(new URL('/', origin).href);
		await waitControlled(ctx.page);
		const scriptPath = await registeredScriptPath(ctx.page);
		test.info().annotations.push({ type: 'script-path', description: scriptPath });
		const log = recordRequests(ctx.context);

		await test.step('positive: registration.update() reaches web as a GET of the script path with updateCheck', async () => {
			const mark = (await extraWebs.accessLog(web)).length;
			await ctx.page.evaluate(async () => {
				const g = globalThis as unknown as { navigator: { serviceWorker: { getRegistration: () => Promise<{ update: () => Promise<unknown> } | undefined> } } };
				await (await g.navigator.serviceWorker.getRegistration())?.update();
			});
			await expect.poll(async () => (await extraWebs.accessLog(web)).slice(mark).filter(e => e.method === 'GET' && e.path === scriptPath).map(e => e.updateCheck === true), { message: 'the update check reached web', timeout: 60_000, intervals: [500] }).toEqual([true]);
			await log.settled();
			const seen = log.entries().filter(e => new URL(e.url).pathname === scriptPath);
			test.info().annotations.push({ type: 'playwright-update-check', description: seen.length > 0 ? `reported, Service-Worker: ${seen.map(e => e.serviceWorker ?? '(none)').join(', ')}` : 'not reported by Playwright' });
			for (const e of seen) if (e.serviceWorker !== undefined) expect(e.serviceWorker).toBe('script');
			expect(outsidePrefixViolations(observedFromAccessLog((await extraWebs.accessLog(web)).slice(mark).filter(e => e.path === scriptPath)), { mode: 'worker-controlled', scriptPath, origin })).toEqual([]);
		});

		await test.step('NEG: the page\'s own fetch of the same URL has no Service-Worker header, and the classifier rejects it', async () => {
			const mark = (await extraWebs.accessLog(web)).length;
			await ctx.page.evaluate(async path => {
				await fetch(path, { cache: 'no-store' } as unknown as Parameters<typeof fetch>[1]);
			}, scriptPath);
			await expect.poll(async () => (await extraWebs.accessLog(web)).slice(mark).filter(e => e.method === 'GET' && e.path === scriptPath).length, { message: 'the page fetch reached web', timeout: 30_000, intervals: [500] }).toBe(1);
			const entries = (await extraWebs.accessLog(web)).slice(mark).filter(e => e.path === scriptPath);
			expect(entries.map(e => e.updateCheck === true)).toEqual([false]);
			expect(outsidePrefixViolations(observedFromAccessLog(entries), { mode: 'worker-controlled', scriptPath, origin }).length).toBe(1);
		});
		expect(toolPrefix).toBe('/tools/plugin-repack/');
	});

	test('M2-AC26-02 using the tool in the app\'s context leaves OPFS, IndexedDB and localStorage unchanged; outside the prefix only the worker\'s update check (positive control: the snapshot sees the app\'s own writes)', async ({ stack, e2eeAccount, extraWebs, appContexts }) => {
		await requireUpstreamBundle(stack, 'M2-S12a');
		const dir = mkdtempSync(join(tmpdir(), 'nst-repack-'));
		try {
			const web = await extraWebs.start({ role: 'web-extra', port: await freePort(), repackager: 'on' });
			const origin = new URL(web.url).origin;
			const ctx = await appContexts.open(web.url, 'app');
			const canary = buildCanaryJpl({ variant: 'no-platforms', run: randomBytes(4).toString('hex'), dir });
			const empty = await profileSnapshot(ctx.context, origin);

			const app = new JoplinWebApp(ctx.page);
			await openUnlockedWebApp(app, web.url, `${web.url}/joplin-server`, e2eeAccount);
			await waitControlled(ctx.page);
			const scriptPath = await registeredScriptPath(ctx.page);
			// D-SE-2: snapshot A is the profile as the app left it, so it is taken once the profile is quiet (the app's SQLite worker
			// can finish a write after the page closed). The first snapshot right after the close is recorded, not compared.
			await ctx.page.close();
			const first = await profileSnapshot(ctx.context, origin);
			const settledA = await settledProfileSnapshot(ctx.context, origin);
			const a = settledA.snapshot;
			const late = [...first.opfs.filter(f => !a.opfs.includes(f)).map(f => `-${f}`), ...a.opfs.filter(f => !first.opfs.includes(f)).map(f => `+${f}`)];
			test.info().annotations.push({ type: 'snapshot-a', description: `quiet after ${settledA.probes} snapshots; ${a.opfs.length} OPFS files; changed after the close: ${late.length > 0 ? late.join(', ') : 'nothing'}` });
			expect(a, 'positive control: the snapshot sees what the app wrote').not.toEqual(empty);
			expect(a.opfs.length, 'positive control: the app wrote OPFS files').toBeGreaterThan(0);

			const accessMark = (await extraWebs.accessLog(web)).length;
			const log = recordRequests(ctx.context);
			const page = await ctx.context.newPage();
			const tool = new RepackTool(page);
			await tool.open(web.url);
			await tool.choose(canary.path);
			await downloadRepacked(tool, canary.id, dir);
			await log.settled();
			const window = log.entries();
			const clearSite = await clearSiteDataResponses(log);
			log.stop();
			await page.close();
			await expect.poll(async () => (await extraWebs.accessLog(web)).slice(accessMark).some(e => e.path === toolPrefix), { message: 'the access log holds the tool page', timeout: 30_000 }).toBe(true);
			const accessWindow = (await extraWebs.accessLog(web)).slice(accessMark);

			await test.step('outside the prefix: only the update check (R8)', async () => {
				expect(outsidePrefixViolations(observedFromNetwork(window), { mode: 'worker-controlled', scriptPath, origin })).toEqual([]);
				expect(outsidePrefixViolations(observedFromAccessLog(accessWindow), { mode: 'worker-controlled', scriptPath, origin })).toEqual([]);
				expect(clearSite, 'no response with Clear-Site-Data').toEqual([]);
			});

			await test.step('the profile is unchanged', async () => {
				// The first snapshot after the tool, and the settled one: both must equal A exactly.
				expect(await profileSnapshot(ctx.context, origin), 'right after the tool page closed').toEqual(a);
				expect((await settledProfileSnapshot(ctx.context, origin)).snapshot, 'once quiet').toEqual(a);
			});
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});
});
