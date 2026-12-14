// M2-S12a / M2-AC27 (docs/test-plans/M2-S12a.md §M2-AC27, D3): the AGPL canary, repacked in the tool page of the shared stack's
// `web` (PLUGIN_REPACKAGER=on) and installed with upstream's "Install from file", runs on web: its noteToolbar commands are in the
// note's action menu, running one appends its marker to the note (asserted through REST after one web and one headless sync), its
// CodeMirror 5-style content script decorates the marker word, and all of it survives a reload. Its views.menus items are never
// rendered (L2). Installing the original over it makes it "Incompatible" again (reversible). M2-AC27-02 is the NEG: the original,
// unrepacked, never runs. One session for run, reload and reverse (D3). Needs the real upstream bundle (NOTESTEAD_WEB_ARTIFACT).
// M2-S12b (docs/test-plans/M2-S12b.md, "Changes to M2-S12a tests"): the page now pre-selects the menu option for the canary, so step 1
// unticks it and checks at the data level that the download is the phase 1a repack (index.js unchanged, changes ["platforms"]). NEG 1b
// is M2-AC30-N01, and the canary's report on a second note R is M2-AC31-E01: upstream's global was set before the plugin ran and is
// replaceable, read through REST (the contract the menu script relies on), and without the menu script require('os') still throws.
import { randomBytes } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Page } from '@playwright/test';
import { requireUpstreamBundle } from '../support/bundle.ts';
import { ok, restGet } from '../support/dataApi.ts';
import { expect, test } from '../support/fixtures.ts';
import type { DataApi, WebApp } from '../support/fixtures.ts';
import { openUnlockedWebApp, syncWebThenHeadless } from '../support/flows.ts';
import { localFilesNamed } from '../support/localProfile.ts';
import { JoplinWebApp, NoteScreen, appStartTimeoutMs } from '../support/pages/joplinWebApp.ts';
import type { PluginsScreen } from '../support/pages/joplinWebApp.ts';
import { RepackTool } from '../support/pages/RepackTool.ts';
import { buildCanaryJpl, canaryMarkerWord } from '../support/pluginCanary.ts';
import { tarRecords } from '../../support/tarRecords.ts';
import type { CanaryPlugin } from '../support/pluginCanary.ts';
import { attachPluginConsole, enablePluginSupport, installPluginFromFile, pluginRepositoryPrefixes } from '../support/plugins.ts';
import { clearSiteDataResponses, downloadRepacked, recordRequests, sha256 } from '../support/repackFlows.ts';
import { allItems } from '../support/restQueries.ts';
import { longSpecTimeoutMs } from '../support/timeouts.ts';
import { waitFor } from '../../support/poll.ts';
import { syncHeadlessOnce } from '../../stack/stack.ts';

const incompatibleText = 'This plugin doesn\'t support Joplin Mobile.';
// An upstream item of the note's action menu (the positive control of every absence in that menu).
const upstreamMenuItem = 'Delete';

// Note N, seeded through REST in the account's seeded notebook, with the marker word as its whole body.
const seedNote = (dataApi: DataApi, folderOf: string, run: string): { id: string; title: string } => {
	const parentId = String(ok(dataApi.get(`/notes/${folderOf}?fields=parent_id`), 'GET the seeded note').parent_id);
	const title = `Notestead canary note ${run}`;
	const id = String(ok(dataApi.request('POST', '/notes', { title, body: canaryMarkerWord, parent_id: parentId }), 'POST /notes').id);
	expect(String(ok(dataApi.get(`/notes/${id}?fields=body`), 'GET N').body)).toBe(canaryMarkerWord);
	return { id, title };
};

const bodyOf = (dataApi: DataApi, id: string): string => String(ok(dataApi.get(`/notes/${id}?fields=body`), `GET /notes/${id}`).body);

// A second note R for the canary's report (M2-AC31-E01).
const seedReportNote = (dataApi: DataApi, siblingId: string, run: string): { id: string; title: string } => {
	const parentId = String(ok(dataApi.get(`/notes/${siblingId}?fields=parent_id`), 'GET the seeded note').parent_id);
	const title = `Notestead canary report ${run}`;
	const id = String(ok(dataApi.request('POST', '/notes', { title, body: `report ${run}`, parent_id: parentId }), 'POST /notes (R)').id);
	return { id, title };
};

// ADR-0011's two assumptions about upstream's global, as the canary reports them (M2-AC31-E01); a false one is upstream drift.
const assumptionDrift = (report: Record<string, unknown>): string[] =>
	(['joplinSet', 'replaceable'] as const).filter(f => report[f] !== true).map(f => `ADR-0011 prelude assumption changed upstream: ${f} (${JSON.stringify(report[f])})`);

const entryOf = (jpl: Buffer, name: string): Buffer => {
	const e = tarRecords(jpl).entries.find(x => x.name === name);
	if (!e) throw new Error(`no ${name} in the archive`);
	return e.content;
};

// Every note (trash included) whose body holds a marker of this run.
const notesWithMarker = (dataApi: DataApi, canary: CanaryPlugin): string[] =>
	allItems(restGet(dataApi), '/notes?include_deleted=1', 'id,body').filter(n => Object.values(canary.markers).some(m => String(n.body).includes(m))).map(n => String(n.id));

// The app in a new page of the test's context (the old one is closed: localFilesNamed closes it). Waits until the app has started.
const openApp = async (webApp: WebApp): Promise<{ page: Page; app: JoplinWebApp; note: NoteScreen }> => {
	const page = await webApp.context.newPage();
	await page.goto(webApp.baseURL);
	const app = new JoplinWebApp(page);
	await app.sidebarButton().waitFor({ timeout: appStartTimeoutMs });
	return { page, app, note: new NoteScreen(page) };
};

const toolbarLabelsShown = async (note: NoteScreen, canary: CanaryPlugin, timeoutMs: number): Promise<string[]> =>
	waitFor('the canary\'s toolbar labels in the note\'s action menu', async () => {
		const names = await note.menuItemNames();
		return canary.toolbarLabels.every(l => names.includes(l)) ? names : undefined;
	}, { timeoutMs, intervalMs: 2_000 });

const expectCard = async (plugins: PluginsScreen, name: string, incompatible: boolean): Promise<void> => {
	await expect(plugins.installedHeading(1)).toBeVisible();
	const chips = await plugins.chips(name);
	if (incompatible) {
		expect(chips).toContain('Incompatible');
		expect(await plugins.incompatibleMessage(name)).toBe(incompatibleText);
	} else {
		for (const bad of ['Incompatible', 'Error', 'Disabled']) expect(chips, `the card shows no "${bad}" chip`).not.toContain(bad);
	}
};

test.describe('M2-S12a a repacked plugin runs on web', () => {
	test.describe.configure({ timeout: longSpecTimeoutMs });

	test.afterEach(async ({ webApp }, testInfo) => {
		await attachPluginConsole(webApp, testInfo);
	});

	test('M2-AC27-01 the canary repacked in the page installs without "Incompatible", runs (marker through REST, decorated word), survives a reload, renders no views.menus item, and installing the original over it reverses it', async ({ stack, joplinServer, e2eeAccount, headlessService, dataApi, webApp, webNetwork }) => {
		await requireUpstreamBundle(stack, 'M2-S12a');
		for (const prefix of pluginRepositoryPrefixes) webNetwork.allow(prefix);
		const log = recordRequests(webApp.context);
		const dir = mkdtempSync(join(tmpdir(), 'nst-repack-'));
		try {
			const run = randomBytes(4).toString('hex');
			const canary = buildCanaryJpl({ variant: 'no-platforms', run, dir });
			const folder = e2eeAccount.folder;
			const note1 = e2eeAccount.notes?.[0];
			if (!folder || !note1) throw new Error('the account has no seeded folder and note');
			const n = seedNote(dataApi, note1.id, run);
			const r = seedReportNote(dataApi, note1.id, run);
			let repacked: { path: string; bytes: Buffer } = { path: '', bytes: Buffer.alloc(0) };

			await test.step('1. repack the canary in the tool page with the menu option off (phase 1a) and download it', async () => {
				const page = await webApp.context.newPage();
				const tool = new RepackTool(page);
				await tool.open(webApp.baseURL);
				await tool.choose(canary.path);
				await expect(tool.acknowledgement(canary.id)).toBeVisible();
				// M2-AC29 shows the option for the canary (M2-AC29-E01 asserts that); here only its off state matters, proven below
				if (await tool.menuOption().count() > 0) await tool.menuOption().uncheck();
				const out = join(dir, 'out');
				mkdirSync(out);
				const d = await downloadRepacked(tool, canary.id, out);
				repacked = { path: d.path, bytes: d.bytes };
				expect(entryOf(repacked.bytes, 'index.js').equals(entryOf(canary.bytes, 'index.js')), 'the download is a phase 1a repack: index.js unchanged').toBe(true);
				expect((JSON.parse(entryOf(repacked.bytes, 'manifest.json').toString('utf8')) as { notestead_repack?: { changes?: unknown } }).notestead_repack?.changes).toEqual(['platforms']);
				await page.close();
			});

			await syncHeadlessOnce(stack, headlessService);
			let app = new JoplinWebApp(webApp.page);
			let note = new NoteScreen(webApp.page);
			let page: Page = webApp.page;
			await test.step('2-3. unlock, enable plugin support, install the download: no "Incompatible"', async () => {
				await openUnlockedWebApp(app, webApp.baseURL, joplinServer.proxiedUrl, e2eeAccount);
				const plugins = await enablePluginSupport(app);
				await installPluginFromFile(plugins, repacked.path);
				await expectCard(plugins, canary.name, false);
				await app.backToList();
			});

			const runAndCheck = async (label: string): Promise<void> => {
				await app.openFolder(folder);
				await app.openNote(n.title);
				await note.waitOpen();
				const names = await toolbarLabelsShown(note, canary, 120_000);
				expect(names, 'positive control: an upstream item of the same menu').toContain(upstreamMenuItem);
				expect(names.filter(x => x === 'Notestead canary: shared'), `${label}: the shared command appears once`).toHaveLength(1);
				for (const l of canary.menuOnlyLabels) expect(names, `${label}: "${l}" is not in the action menu`).not.toContain(l);
			};

			await test.step('4-5. run "append marker" on N and "report" on R; after one web and one headless sync, REST has exactly one marker on N; M2-AC31-E01 the report holds both assumptions true and upstream\'s os error', async () => {
				await runAndCheck('first run');
				await note.menuAction('Notestead canary: append marker');
				await app.backToList();
				await app.openFolder(folder);
				await app.openNote(r.title);
				await note.waitOpen();
				await note.menuAction('Notestead canary: report');
				await app.backToList();
				await syncWebThenHeadless(app, webNetwork, stack, headlessService);
				await expect.poll(() => bodyOf(dataApi, n.id), { message: 'N\'s body holds exactly the marker word and one marker', timeout: 60_000, intervals: [1_000] }).toBe(`${canaryMarkerWord}\n${canary.markers.nstCanaryAppend}`);
				const marker = `${canary.markers.nstCanaryReport} `;
				const line = await waitFor('R\'s body to hold the report line', async () => bodyOf(dataApi, r.id).split('\n').find(l => l.startsWith(marker)), { timeoutMs: 60_000, intervalMs: 1_000 });
				const report = JSON.parse(line.slice(marker.length)) as Record<string, unknown>;
				expect(assumptionDrift(report), 'M2-AC31-E01: ADR-0011\'s assumptions hold at this pin').toEqual([]);
				expect(report.os, 'NEG: without the menu script require(\'os\') throws upstream\'s error (the stub of M2-AC30-01 is the prelude\'s work)').toBe('error: Unable to require module os on mobile.');
			});

			const decorated = async (): Promise<void> => {
				await app.openFolder(folder);
				await app.openNote(n.title);
				await note.waitOpen();
				await note.startEditing();
				const frame = await note.editorFrame();
				await expect(frame.locator('.cm-nst-canary').first()).toHaveText(canaryMarkerWord, { timeout: 60_000 });
				await app.backToList();
			};

			await test.step('6. the content script decorates the marker word in the editor', decorated);

			await test.step('M2-AC30-N01 (NEG 1b) phase 1a only: no views.menus item is rendered in the top frame, menu open or closed', async () => {
				await app.openFolder(folder);
				await app.openNote(n.title);
				await note.waitOpen();
				const closed = await app.renderedTopFrame();
				await note.actionsButton().click();
				await page.getByTestId('menu-content-open').waitFor();
				const open = await app.renderedTopFrame();
				expect(open.text, 'positive control: the open menu is rendered').toContain(canary.toolbarLabels[0]);
				for (const l of canary.menuOnlyLabels) {
					for (const [what, frame] of [['closed', closed], ['open', open]] as const) {
						expect(frame.text.includes(l), `"${l}" rendered in text (menu ${what})`).toBe(false);
						expect(frame.aria.includes(l), `"${l}" rendered in aria (menu ${what})`).toBe(false);
					}
				}
				await page.keyboard.press('Escape');
				await page.getByTestId('menu-content-open').waitFor({ state: 'hidden' });
				await app.backToList();
			});

			await test.step('7. OPFS stores the download; after a reload the plugin is compatible, its labels are back and the word is decorated', async () => {
				const files = await localFilesNamed({ ...webApp, page }, `${canary.id}.jpl`);
				expect(files.map(f => f.sha256), 'OPFS stores the download').toEqual([sha256(repacked.bytes)]);
				({ page, app, note } = await openApp(webApp));
				const plugins = await (await app.openConfiguration()).openSection('Plugins');
				await expectCard(plugins, canary.name, false);
				await app.backToList();
				await runAndCheck('after the reload');
				await app.backToList();
				await decorated();
			});

			await test.step('8. reversible: install the original over it; once OPFS holds the original, reload; only then: it is "Incompatible", the labels are gone, OPFS holds the original', async () => {
				let plugins = await (await app.openConfiguration()).openSection('Plugins');
				// The same id replaces the installed plugin (the count stays 1): done when the card shows "Incompatible".
				if (!(await plugins.installFromFileButton().isVisible())) await plugins.advancedSettings().click();
				const chooser = page.waitForEvent('filechooser', { timeout: 30_000 });
				await plugins.installFromFileButton().click();
				await (await chooser).setFiles(canary.path);
				// ADR-0011 R9: upstream never replaces a loaded plugin in memory, so nothing about the plugin is asserted before the
				// reload. The install is done when OPFS holds the original's bytes under the id (a data condition, read from a page
				// that runs no app code; a file the app still has open is retried), then the app is reloaded.
				const probe = await webApp.context.newPage();
				try {
					await probe.goto(new URL('/manifest.json', webApp.baseURL).href);
					await expect.poll(async () => probe.evaluate(async wanted => {
						interface Handle { kind: string; entries?: () => AsyncIterable<[string, Handle]>; getFile?: () => Promise<{ arrayBuffer: () => Promise<ArrayBuffer> }> }
						const g = globalThis as unknown as { navigator: { storage: { getDirectory: () => Promise<Handle> } }; crypto: { subtle: { digest: (a: string, d: ArrayBuffer) => Promise<ArrayBuffer> } } };
						const sums: string[] = [];
						const walk = async (dir: Handle): Promise<void> => {
							for await (const [name, handle] of dir.entries?.() ?? []) {
								if (handle.kind === 'directory') await walk(handle);
								else if (name === wanted) {
									try {
										const digest = new Uint8Array(await g.crypto.subtle.digest('SHA-256', await (await handle.getFile?.())!.arrayBuffer()));
										sums.push(Array.from(digest, b => b.toString(16).padStart(2, '0')).join(''));
									} catch (error) {
										sums.push(`unreadable: ${(error as { name?: string }).name ?? 'error'}`);
									}
								}
							}
						};
						await walk(await g.navigator.storage.getDirectory());
						return sums;
					}, `${canary.id}.jpl`), { message: 'OPFS holds the original under the id (the install finished)', timeout: 120_000, intervals: [1_000] }).toEqual([canary.sha256]);
				} finally {
					await probe.close();
				}
				await page.reload();
				app = new JoplinWebApp(page);
				note = new NoteScreen(page);
				await app.sidebarButton().waitFor({ timeout: appStartTimeoutMs });
				plugins = await (await app.openConfiguration()).openSection('Plugins');
				await expectCard(plugins, canary.name, true);
				await app.backToList();
				await app.openFolder(folder);
				await app.openNote(n.title);
				await note.waitOpen();
				const names = await note.menuItemNames();
				expect(names, 'positive control').toContain(upstreamMenuItem);
				for (const l of canary.toolbarLabels) expect(names).not.toContain(l);
				await app.backToList();
				const files = await localFilesNamed({ ...webApp, page }, `${canary.id}.jpl`);
				expect(files.map(f => f.sha256)).toEqual([canary.sha256]);
			});
			expect(await clearSiteDataResponses(log), 'no response with Clear-Site-Data').toEqual([]);
		} finally {
			log.stop();
			rmSync(dir, { recursive: true, force: true });
		}
	});

	test('M2-AC27-02 NEG the original canary, unrepacked, is "Incompatible", adds no toolbar command, and writes no marker after a cycle; OPFS stores it', async ({ stack, joplinServer, e2eeAccount, headlessService, dataApi, webApp, webNetwork }) => {
		await requireUpstreamBundle(stack, 'M2-S12a');
		for (const prefix of pluginRepositoryPrefixes) webNetwork.allow(prefix);
		const log = recordRequests(webApp.context);
		const dir = mkdtempSync(join(tmpdir(), 'nst-repack-'));
		try {
			const run = randomBytes(4).toString('hex');
			const canary = buildCanaryJpl({ variant: 'no-platforms', run, dir });
			const folder = e2eeAccount.folder;
			const note1 = e2eeAccount.notes?.[0];
			if (!folder || !note1) throw new Error('the account has no seeded folder and note');
			const n = seedNote(dataApi, note1.id, run);
			await syncHeadlessOnce(stack, headlessService);
			const app = new JoplinWebApp(webApp.page);
			const note = new NoteScreen(webApp.page);

			await openUnlockedWebApp(app, webApp.baseURL, joplinServer.proxiedUrl, e2eeAccount);
			const plugins = await enablePluginSupport(app);
			await installPluginFromFile(plugins, canary.path);
			await expectCard(plugins, canary.name, true);
			await app.backToList();

			await app.openFolder(folder);
			await app.openNote(n.title);
			await note.waitOpen();
			const names = await note.menuItemNames();
			expect(names, 'positive control: an upstream item of the same menu').toContain(upstreamMenuItem);
			for (const l of canary.toolbarLabels) expect(names, `"${l}" is not in the action menu`).not.toContain(l);
			await app.backToList();

			await syncWebThenHeadless(app, webNetwork, stack, headlessService);
			expect(bodyOf(dataApi, n.id), 'N\'s body is unchanged').toBe(canaryMarkerWord);
			expect(notesWithMarker(dataApi, canary), 'no note holds a marker of this run').toEqual([]);
			const files = await localFilesNamed(webApp, `${canary.id}.jpl`);
			expect(files.map(f => f.sha256), 'OPFS stores the original (installed, not run)').toEqual([canary.sha256]);
			expect(await clearSiteDataResponses(log), 'no response with Clear-Site-Data').toEqual([]);
		} finally {
			log.stop();
			rmSync(dir, { recursive: true, force: true });
		}
	});
});
