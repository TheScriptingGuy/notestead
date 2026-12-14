// M2-S12b / M2-AC30 and M2-AC31-N02 (docs/test-plans/M2-S12b.md §M2-AC30, D-b2): the AGPL canary, repacked in the tool page of the
// shared stack's `web` with the menu option on (the default), installed with upstream's "Install from file", shows every command of
// its views.menus (the nested submenu included) and views.menuItems exactly once in the note's action menu, with the command's label;
// the shared command is not duplicated; the menu labels are not rendered (flattened); the undeclared submenu item does not break the
// menu (ADR-0011 R11). Running each appends its own marker, read through REST after one web and one headless sync. The canary's report,
// also through REST, shows the os stub (a string) and upstream's child_process error. After a reload every label is still there once
// (M2-AC30-02). M2-AC31-N02: no console line of any frame names a fail-safe reason (positive control: the canary's start line).
// One session (D-b2). Needs the real upstream bundle (NOTESTEAD_WEB_ARTIFACT).
import { randomBytes } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { requireUpstreamBundle } from '../support/bundle.ts';
import { ok } from '../support/dataApi.ts';
import { expect, test } from '../support/fixtures.ts';
import type { DataApi } from '../support/fixtures.ts';
import { openUnlockedWebApp, syncWebThenHeadless } from '../support/flows.ts';
import { localFilesNamed } from '../support/localProfile.ts';
import { JoplinWebApp, NoteScreen, appStartTimeoutMs } from '../support/pages/joplinWebApp.ts';
import { RepackTool } from '../support/pages/RepackTool.ts';
import { buildCanaryJpl, canaryMarkerWord, canaryMenuCommandLabels, canaryMenuLabels, canaryStartLine } from '../support/pluginCanary.ts';
import { attachPluginConsole, enablePluginSupport, installPluginFromFile, pluginRepositoryPrefixes } from '../support/plugins.ts';
import { clearSiteDataResponses, downloadRepacked, recordRequests, sha256 } from '../support/repackFlows.ts';
import { longSpecTimeoutMs } from '../support/timeouts.ts';
import { waitFor } from '../../support/poll.ts';
import { syncHeadlessOnce } from '../../stack/stack.ts';

// An upstream item of the note's action menu (the positive control of every count in that menu).
const upstreamMenuItem = 'Delete';
const failSafeReasons = ['window.joplin is not set', 'window.joplin cannot be replaced'];
const childProcessError = 'error: Unable to require module child_process on mobile.';

const seedNote = (dataApi: DataApi, siblingId: string, title: string, body: string): string => {
	const parentId = String(ok(dataApi.get(`/notes/${siblingId}?fields=parent_id`), 'GET the seeded note').parent_id);
	const id = String(ok(dataApi.request('POST', '/notes', { title, body, parent_id: parentId }), 'POST /notes').id);
	expect(String(ok(dataApi.get(`/notes/${id}?fields=body`), `GET ${title}`).body)).toBe(body);
	return id;
};
const bodyOf = (dataApi: DataApi, id: string): string => String(ok(dataApi.get(`/notes/${id}?fields=body`), `GET /notes/${id}`).body);

test.describe('M2-S12b plugin menu commands in the note action menu', () => {
	test.describe.configure({ timeout: longSpecTimeoutMs });

	test.afterEach(async ({ webApp }, testInfo) => {
		await attachPluginConsole(webApp, testInfo);
	});

	test('M2-AC30-01 the canary repacked with the menu script shows each menu command once in the note action menu, runs them (markers through REST), reports the os stub and child_process error through REST; M2-AC30-02 after a reload each label is still there once; M2-AC31-N02 no fail-safe line in any frame', async ({ stack, joplinServer, e2eeAccount, headlessService, dataApi, webApp, webNetwork }) => {
		await requireUpstreamBundle(stack, 'M2-S12b');
		for (const prefix of pluginRepositoryPrefixes) webNetwork.allow(prefix);
		const log = recordRequests(webApp.context);
		const dir = mkdtempSync(join(tmpdir(), 'nst-repack-menus-'));
		try {
			const run = randomBytes(4).toString('hex');
			const canary = buildCanaryJpl({ variant: 'no-platforms', run, dir });
			const allLabels = [...canary.toolbarLabels, ...canaryMenuCommandLabels];
			const folder = e2eeAccount.folder;
			const note1 = e2eeAccount.notes?.[0];
			if (!folder || !note1) throw new Error('the account has no seeded folder and note');
			const nTitle = `Notestead canary note ${run}`;
			const rTitle = `Notestead canary report ${run}`;
			const nId = seedNote(dataApi, note1.id, nTitle, canaryMarkerWord);
			const rId = seedNote(dataApi, note1.id, rTitle, `report ${run}`);
			let repacked: { path: string; bytes: Buffer } = { path: '', bytes: Buffer.alloc(0) };

			await test.step('1. repack the canary in the tool page with the menu option on (the default) and download it', async () => {
				const page = await webApp.context.newPage();
				const tool = new RepackTool(page);
				await tool.open(webApp.baseURL);
				await tool.choose(canary.path);
				await expect(tool.menuOption()).toBeChecked();
				const out = join(dir, 'out');
				mkdirSync(out);
				const d = await downloadRepacked(tool, canary.id, out);
				repacked = { path: d.path, bytes: d.bytes };
				await page.close();
			});

			await syncHeadlessOnce(stack, headlessService);
			let page = webApp.page;
			let app = new JoplinWebApp(page);
			let note = new NoteScreen(page);
			await test.step('2. unlock, enable plugin support, install the download: no "Incompatible"; OPFS stores the download', async () => {
				await openUnlockedWebApp(app, webApp.baseURL, joplinServer.proxiedUrl, e2eeAccount);
				const plugins = await enablePluginSupport(app);
				await installPluginFromFile(plugins, repacked.path);
				await expect(plugins.installedHeading(1)).toBeVisible();
				const chips = await plugins.chips(canary.name);
				for (const bad of ['Incompatible', 'Error', 'Disabled']) expect(chips, `the card shows no "${bad}" chip`).not.toContain(bad);
				await app.backToList();
			});

			// Each label of the canary's commands exactly once, the menu labels never (flattened, H5: the top frame only).
			const checkMenu = async (label: string): Promise<void> => {
				await app.openFolder(folder);
				await app.openNote(nTitle);
				await note.waitOpen();
				const names = await waitFor(`${label}: every canary label in the note's action menu`, async () => {
					const n = await note.menuItemNames();
					return allLabels.every(l => n.includes(l)) ? n : undefined;
				}, { timeoutMs: 120_000, intervalMs: 2_000 });
				expect(names, `${label}: positive control, an upstream item of the same menu`).toContain(upstreamMenuItem);
				for (const l of allLabels) expect({ label: l, count: names.filter(x => x === l).length }, `${label}: "${l}" exactly once`).toEqual({ label: l, count: 1 });
				await note.actionsButton().click();
				await page.getByTestId('menu-content-open').waitFor();
				const open = await app.renderedTopFrame();
				expect(open.text, `${label}: positive control, the open menu is rendered`).toContain(canaryMenuCommandLabels[0]);
				for (const l of canaryMenuLabels) {
					expect(open.text.includes(l), `${label}: menu label "${l}" not rendered (text)`).toBe(false);
					expect(open.aria.includes(l), `${label}: menu label "${l}" not rendered (aria)`).toBe(false);
				}
				await page.keyboard.press('Escape');
				await page.getByTestId('menu-content-open').waitFor({ state: 'hidden' });
			};

			await test.step('3. N\'s action menu: every command label exactly once, no menu label; the undeclared submenu item breaks nothing', async () => {
				await checkMenu('first run');
				await app.backToList();
			});

			// Each command reads the note and writes it back with its marker, so the next one runs only once the previous marker is in
			// the note (read from the reopened note's rendered text, so an in-place refresh of the viewer is not assumed).
			const runOn = async (title: string, label: string, marker: string): Promise<void> => {
				await app.openFolder(folder);
				await app.openNote(title);
				await note.waitOpen();
				await note.menuAction(label);
				await waitFor(`"${label}" to land in ${title}`, async () => {
					await app.backToList();
					await app.openFolder(folder);
					await app.openNote(title);
					await note.waitOpen();
					return (await app.frameText()).includes(marker) ? true : undefined;
				}, { timeoutMs: 90_000, intervalMs: 2_000 });
				await app.backToList();
			};

			await test.step('4. run "menu item", "nested item" and "shared" on N, each from a freshly opened menu; run "report" on R', async () => {
				await runOn(nTitle, 'Notestead canary: menu item', canary.markers.nstCanaryMenuItem);
				await runOn(nTitle, 'Notestead canary: nested item', canary.markers.nstCanaryNested);
				await runOn(nTitle, 'Notestead canary: shared', canary.markers.nstCanaryShared);
				await runOn(rTitle, 'Notestead canary: report', canary.markers.nstCanaryReport);
			});

			await test.step('5-6. after one web and one headless sync, REST: N holds the three markers in order; R holds the report with the os stub and upstream\'s child_process error', async () => {
				await syncWebThenHeadless(app, webNetwork, stack, headlessService);
				await expect.poll(() => bodyOf(dataApi, nId), { message: 'N\'s body: the word, then the menu item, nested and shared markers', timeout: 60_000, intervals: [1_000] })
					.toBe([canaryMarkerWord, canary.markers.nstCanaryMenuItem, canary.markers.nstCanaryNested, canary.markers.nstCanaryShared].join('\n'));
				const marker = `${canary.markers.nstCanaryReport} `;
				const reportLine = await waitFor('R\'s body to hold the report line', async () => bodyOf(dataApi, rId).split('\n').find(l => l.startsWith(marker)), { timeoutMs: 60_000, intervalMs: 1_000 });
				const report = JSON.parse(reportLine.slice(marker.length)) as Record<string, unknown>;
				expect({ os: report.os, childProcess: report.childProcess }).toEqual({ os: 'string', childProcess: childProcessError });
			});

			await test.step('M2-AC31-N02 the console holds the canary\'s start line (positive) and no line names a fail-safe reason', async () => {
				await waitFor('the canary\'s start line in the browser console', async () => (webApp.console.some(l => l.includes(canaryStartLine(run))) ? true : undefined), { timeoutMs: 30_000, intervalMs: 500 });
				for (const reason of failSafeReasons) expect(webApp.console.filter(l => l.includes(reason)), `no console line names "${reason}"`).toEqual([]);
			});

			await test.step('M2-AC30-02 reload: every label is still in the menu exactly once', async () => {
				const files = await localFilesNamed({ ...webApp, page }, `${canary.id}.jpl`);
				expect(files.map(f => f.sha256), 'OPFS stores the download').toEqual([sha256(repacked.bytes)]);
				page = await webApp.context.newPage();
				await page.goto(webApp.baseURL);
				app = new JoplinWebApp(page);
				note = new NoteScreen(page);
				await app.sidebarButton().waitFor({ timeout: appStartTimeoutMs });
				await checkMenu('after the reload');
				await app.backToList();
				for (const reason of failSafeReasons) expect(webApp.console.filter(l => l.includes(reason)), `no console line names "${reason}" after the reload`).toEqual([]);
			});
			expect(await clearSiteDataResponses(log), 'no response with Clear-Site-Data').toEqual([]);
		} finally {
			log.stop();
			rmSync(dir, { recursive: true, force: true });
		}
	});
});
