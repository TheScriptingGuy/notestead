// M2-S12b, the menu option on the repackager page (docs/test-plans/M2-S12b.md §M2-AC29, I-b2 to I-b4): for a plugin whose root
// index.js uses views.menus or views.menuItems, a checkbox "Add the menu script" is shown and checked; with it the Changes list has
// five keys (platforms, name, notestead_repack, menus-prelude, os-stub), without it three. Toggling it clears the acknowledgement.
// The download with the option on equals CLI --menus, with it off the CLI without the flag (M2-AC29-X02). NEG: a plugin without
// menu APIs shows no option and three changes. Every fixture is ours, written under the OS temp dir.
import { randomBytes } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { requireUpstreamBundle } from '../support/bundle.ts';
import { expect, test } from '../support/fixtures.ts';
import { RepackTool } from '../support/pages/RepackTool.ts';
import { buildCanaryJpl } from '../support/pluginCanary.ts';
import { clearSiteDataResponses, cliRepack, downloadRepacked, recordRequests, sha256 } from '../support/repackFlows.ts';
import { fixturePlugin } from '../../unit/plugin-repack/fixtures.ts';

const threeKeys = ['platforms', 'name', 'notestead_repack'];
const fiveKeys = [...threeKeys, 'menus-prelude', 'os-stub'];

test.describe('M2-S12b the menu option on the repackager page', () => {
	let dir = '';
	let run = '';

	test.beforeEach(() => {
		dir = mkdtempSync(join(tmpdir(), 'nst-repack-menus-'));
		mkdirSync(join(dir, 'out-on'));
		mkdirSync(join(dir, 'out-off'));
		run = randomBytes(4).toString('hex');
	});

	test.afterEach(() => {
		rmSync(dir, { recursive: true, force: true });
	});

	test('M2-AC29-E01 the canary gets "Add the menu script", checked, and five changes; unticking gives three; toggling clears the acknowledgement (NEG: a plugin without menu APIs shows no option and three changes)', async ({ stack, webApp }) => {
		await requireUpstreamBundle(stack, 'M2-S12b');
		const log = recordRequests(webApp.context);
		const pageErrors: string[] = [];
		webApp.page.on('pageerror', e => pageErrors.push(e.message));
		const tool = new RepackTool(webApp.page);
		const canary = buildCanaryJpl({ variant: 'no-platforms', run, dir });
		const clean = join(dir, 'clean.jpl');
		writeFileSync(clean, fixturePlugin('e2e-menus-clean'));
		await tool.open(webApp.baseURL);

		await test.step('the canary: the option is visible and checked; the Changes list has five keys', async () => {
			await tool.choose(canary.path);
			await expect(tool.acknowledgement(canary.id)).toBeVisible();
			await expect(tool.menuOption()).toBeVisible();
			await expect(tool.menuOption()).toBeChecked();
			expect(await tool.changeKeys()).toEqual(fiveKeys);
		});

		await test.step('unticking leaves three keys; ticking again restores five', async () => {
			await tool.menuOption().uncheck();
			await expect.poll(async () => tool.changeKeys(), { timeout: 10_000 }).toEqual(threeKeys);
			await tool.menuOption().check();
			await expect.poll(async () => tool.changeKeys(), { timeout: 10_000 }).toEqual(fiveKeys);
		});

		await test.step('I-b4: after the acknowledgement, toggling the option unticks it and disables the download (both directions)', async () => {
			for (const toggle of ['uncheck', 'check'] as const) {
				await tool.acknowledgement(canary.id).check();
				await expect(tool.downloadButton()).toBeEnabled();
				await tool.menuOption()[toggle]();
				await expect(tool.acknowledgement(canary.id)).not.toBeChecked();
				await expect(tool.downloadButton()).toBeDisabled();
			}
		});

		await test.step('NEG: a plugin without menu APIs: no option, three changes (positive: its acknowledgement is shown)', async () => {
			await tool.choose(clean);
			await expect(tool.acknowledgement('org.notestead.test.scan-e2e-menus-clean')).toBeVisible();
			await expect(tool.menuOption()).toHaveCount(0);
			expect(await tool.changeKeys()).toEqual(threeKeys);
		});
		expect(await clearSiteDataResponses(log), 'no response with Clear-Site-Data').toEqual([]);
		expect(pageErrors, 'no uncaught page error').toEqual([]);
	});

	test('M2-AC29-X02 the page and the CLI agree in both states: the default download equals CLI --menus, the download with the option off equals the CLI without the flag', async ({ stack, webApp }) => {
		await requireUpstreamBundle(stack, 'M2-S12b');
		const log = recordRequests(webApp.context);
		const tool = new RepackTool(webApp.page);
		const canary = buildCanaryJpl({ variant: 'no-platforms', run, dir });
		await tool.open(webApp.baseURL);
		await tool.choose(canary.path);
		await expect(tool.menuOption()).toBeChecked();
		const on = await downloadRepacked(tool, canary.id, join(dir, 'out-on'));
		await tool.menuOption().uncheck();
		const off = await downloadRepacked(tool, canary.id, join(dir, 'out-off'));

		const cliOn = join(dir, 'cli-on.jpl');
		const cliOff = join(dir, 'cli-off.jpl');
		const r1 = cliRepack(canary.path, cliOn, ['--menus']);
		expect(r1.status, r1.stderr).toBe(0);
		const r2 = cliRepack(canary.path, cliOff);
		expect(r2.status, r2.stderr).toBe(0);
		expect(sha256(on.bytes), 'the default download equals CLI --menus').toBe(sha256(readFileSync(cliOn)));
		expect(sha256(off.bytes), 'the download with the option off equals the CLI without the flag').toBe(sha256(readFileSync(cliOff)));
		expect(sha256(on.bytes)).not.toBe(sha256(off.bytes));
		expect(await clearSiteDataResponses(log), 'no response with Clear-Site-Data').toEqual([]);
	});
});
