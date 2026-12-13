// M2-S12a, the repackager page (docs/backlog/M2.md §M2-S12a; docs/test-plans/M2-S12a.md §M2-AC24…M2-AC28): the tool at
// /tools/plugin-repack/ in the shared stack's `web` (PLUGIN_REPACKAGER=on, tests/stack/compose.yaml) shows the plugin, its verdict
// and changes, asks for a per-plugin acknowledgment, and downloads a repacked .jpl equal to the CLI's output. Plugin code is data:
// it is never evaluated and its text is never markup; the file's size is checked before it is read; an exception is a fixed verdict.
// AC26-01 runs on the test's own `web` container, so its access log is this test's alone. Every fixture is ours (the AGPL canary
// and in-memory fixtures), written under the OS temp dir and removed at the end.
// M2-S12b (docs/test-plans/M2-S12b.md, "Changes to M2-S12a tests"): the page pre-selects the menu option for the canary, so AC25-01
// checks the three phase 1a changes with the option unticked, and its download (the option ticked again, the default) is compared
// with CLI --menus (M2-AC23-X01). The five-key state is M2-AC29-E01.
import { randomBytes } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, truncateSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { requireUpstreamBundle } from '../support/bundle.ts';
import { expect, test } from '../support/fixtures.ts';
import { outsidePrefixViolations, toolPrefix } from '../support/outsidePrefix.ts';
import { buildCanaryJpl } from '../support/pluginCanary.ts';
import type { CanaryPlugin } from '../support/pluginCanary.ts';
import { RepackTool, capText, noBlockerText, phoneNote, processingFailedText, riskStatement } from '../support/pages/RepackTool.ts';
import { clearSiteDataResponses, cliRepack, downloadElements, downloadRepacked, installCounters, observedFromAccessLog, observedFromNetwork, pageCounters, recordRequests, sha256 } from '../support/repackFlows.ts';
import type { RequestLog } from '../support/repackFlows.ts';
import { fixtureManifest, fixturePlugin, spdx } from '../../unit/plugin-repack/fixtures.ts';
import { notAffiliated, productName } from '../../support/branding.ts';
import { holdsFor } from '../../support/poll.ts';
import { tarRecords } from '../../support/tarRecords.ts';
import { ustar } from '../../support/ustar.ts';
import { freePort } from '../../stack/stack.ts';

// MAX_INPUT_BYTES (D6): the spec, not read from the library.
const maxInputBytes = 134_217_728;
const trapIndex = 'globalThis.__nstEvaluated = \'index\'; throw new Error(\'plugin code ran\');\n';
const xssName = '<img src=x onerror="window.__nstXss=\'name\'">';
const xssDescription = '<script>window.__nstXss=\'description\'</script>';

const manifestOf = (jpl: Buffer): Record<string, unknown> => {
	const entry = tarRecords(jpl).entries.find(e => e.name === 'manifest.json');
	if (!entry) throw new Error('the downloaded .jpl has no manifest.json');
	return JSON.parse(entry.content.toString('utf8')) as Record<string, unknown>;
};

// No response of the context carried Clear-Site-Data (M2-AC22, in the browser) and no page error happened.
const expectCleanEnd = async (log: RequestLog, pageErrors: string[]): Promise<void> => {
	expect(await clearSiteDataResponses(log), 'no response with Clear-Site-Data').toEqual([]);
	expect(pageErrors, 'no uncaught page error').toEqual([]);
};

test.describe('M2-S12a the plugin repackager page', () => {
	let dir = '';
	let run = '';

	test.beforeEach(() => {
		dir = mkdtempSync(join(tmpdir(), 'nst-repack-'));
		mkdirSync(join(dir, 'out'));
		run = randomBytes(4).toString('hex');
	});

	test.afterEach(() => {
		rmSync(dir, { recursive: true, force: true });
	});

	const write = (name: string, bytes: Buffer): string => {
		const path = join(dir, name);
		writeFileSync(path, bytes);
		return path;
	};

	test('M2-AC25-01 choosing the canary shows its id, name, version, verdict, changes and the risk statement; the download is disabled until the tick, then is a blob: .jpl whose manifest is repacked and whose bytes equal the CLI\'s (M2-AC23-X01)', async ({ stack, webApp }) => {
		await requireUpstreamBundle(stack, 'M2-S12a');
		const log = recordRequests(webApp.context);
		const pageErrors: string[] = [];
		webApp.page.on('pageerror', e => pageErrors.push(e.message));
		const tool = new RepackTool(webApp.page);
		const canary: CanaryPlugin = buildCanaryJpl({ variant: 'no-platforms', run, dir });

		await tool.open(webApp.baseURL);
		await test.step('the page states the cap and the phone note (R6)', async () => {
			const text = await tool.bodyText();
			expect(text).toContain(capText);
			expect(text).toContain(phoneNote);
			await expect(tool.fileInput()).not.toHaveAttribute('multiple');
		});

		await tool.choose(canary.path);
		await test.step('the plugin, the verdict, the exact changes and the risk statement verbatim', async () => {
			const region = tool.pluginRegion();
			await expect(region).toContainText(canary.id);
			await expect(region).toContainText(canary.name);
			await expect(region).toContainText(canary.version);
			await expect(webApp.page.getByText(noBlockerText)).toBeVisible();
			// M2-S12b: the canary uses views.menus, so the menu option is offered and checked; unticked, the changes are phase 1a's
			await expect(tool.menuOption()).toBeChecked();
			await tool.menuOption().uncheck();
			await expect.poll(async () => tool.changeKeys(), { timeout: 10_000 }).toEqual(['platforms', 'name', 'notestead_repack']);
			await tool.menuOption().check();
			await expect(tool.riskParagraph()).toHaveCount(1);
			expect((await tool.riskParagraph().innerText()).trim()).toBe(riskStatement);
		});

		await test.step('the download stays disabled until the acknowledgment that names this plugin is ticked', async () => {
			await expect(tool.acknowledgement(canary.id)).not.toBeChecked();
			await expect(tool.downloadButton()).toBeDisabled();
		});

		const download = await downloadRepacked(tool, canary.id, join(dir, 'out'));
		await test.step('the download is a blob: URL; its manifest is repacked (M2-AC23-U01/U05); its name is <id>-<version>-web-repack.jpl', async () => {
			expect(download.url.startsWith('blob:'), `the download URL is a blob: URL (${download.url.slice(0, 5)})`).toBe(true);
			expect(download.suggested).toBe(`${canary.id}-${canary.version}-web-repack.jpl`);
			const m = manifestOf(download.bytes);
			expect(m.platforms).toEqual(['desktop', 'mobile']);
			expect(m.name).toBe(`${canary.name} (web repack)`);
			expect(m.id).toBe(canary.id);
			expect(m.version).toBe(canary.version);
			expect((m.notestead_repack as { input_sha256?: unknown } | undefined)?.input_sha256).toBe(canary.sha256);
		});

		await test.step('M2-AC23-X01 the page and the CLI produce the same bytes for the same input (the default: the menu option on, CLI --menus)', async () => {
			const out = join(dir, 'cli.jpl');
			const r = cliRepack(canary.path, out, ['--menus']);
			expect(r.status, r.stderr).toBe(0);
			expect(sha256(download.bytes)).toBe(sha256(readFileSync(out)));
		});
		await expectCleanEnd(log, pageErrors);
	});

	test('M2-AC25-02 NEGs: no download without the tick; another file clears the acknowledgment; a refused plugin offers no download; no batch mode', async ({ stack, webApp }) => {
		await requireUpstreamBundle(stack, 'M2-S12a');
		const log = recordRequests(webApp.context);
		const pageErrors: string[] = [];
		webApp.page.on('pageerror', e => pageErrors.push(e.message));
		const tool = new RepackTool(webApp.page);
		const a = buildCanaryJpl({ variant: 'no-platforms', run, dir });
		const b = buildCanaryJpl({ variant: 'desktop', run, dir });
		const blocked = write('blocked.jpl', fixturePlugin('e2e-child-process', { 'index.js': 'require("child_process");\njoplin.plugins.register({ onStart: async () => {} });\n' }));
		let downloads = 0;
		webApp.page.on('download', () => {
			downloads++;
		});

		await tool.open(webApp.baseURL);
		await test.step('no batch: the file input takes one file', async () => {
			await expect(tool.fileInput()).not.toHaveAttribute('multiple');
		});

		await test.step('no tick: a forced click and Enter on the control start no download for 5 s; no download element exists', async () => {
			await tool.choose(a.path);
			await expect(tool.acknowledgement(a.id)).toBeVisible();
			await expect(tool.downloadButton()).toBeDisabled();
			await tool.downloadButton().click({ force: true });
			await tool.downloadButton().focus();
			await webApp.page.keyboard.press('Enter');
			await holdsFor('no download without the tick', async () => (downloads > 0 ? `${downloads} download event(s)` : undefined), { windowMs: 5_000, intervalMs: 250 });
			expect(await downloadElements(webApp.page), 'no element with download or a blob: href').toBe(0);
		});

		await test.step('second file: after the tick for A, choosing B unchecks, disables, names B only', async () => {
			await tool.acknowledgement(a.id).check();
			await expect(tool.downloadButton()).toBeEnabled();
			await tool.choose(b.path);
			await expect(tool.acknowledgement(b.id)).toBeVisible();
			await expect(tool.acknowledgement(b.id)).not.toBeChecked();
			await expect(tool.downloadButton()).toBeDisabled();
			await expect(tool.acknowledgement(a.id)).toHaveCount(0);
			await expect(tool.anyAcknowledgement()).toHaveCount(1);
			// B's id starts with A's id: A's id must not appear except as the prefix of B's.
			expect((await tool.bodyText()).split(b.id).join(''), 'no element names A\'s id').not.toContain(a.id);
		});

		await test.step('refused: the reason names child_process and the entry; no download control at all', async () => {
			await tool.choose(blocked);
			await expect(tool.pluginRegion()).toContainText('child_process');
			await expect(tool.pluginRegion()).toContainText('index.js');
			await expect(tool.downloadButton()).toHaveCount(0);
			await expect(tool.anyAcknowledgement()).toHaveCount(0);
			expect(await downloadElements(webApp.page)).toBe(0);
		});
		expect(downloads, 'no download event in the whole test').toBe(0);
		await expectCleanEnd(log, pageErrors);
	});

	test('M2-AC25-03 the manifest\'s text is shown as literal text, never markup; M2-AC24-E01 plugin code is never evaluated (positive control: a planted inline script is a CSP violation the listener sees)', async ({ stack, webApp }) => {
		await requireUpstreamBundle(stack, 'M2-S12a');
		const log = recordRequests(webApp.context);
		const pageErrors: string[] = [];
		await installCounters(webApp.context);
		const textOnly = write('text-only.jpl', fixturePlugin('e2e-text-only', undefined, { name: xssName, description: xssDescription }));
		// The trap fixture of the plan (as in M2-AC24-U20): code that sets a global and throws, HTML that sets a global, and a manifest
		// with a "__proto__" key that would pollute Object.prototype if the page merged it into an object.
		const trap = write('trap.jpl', ustar([
			{ name: 'index.js', data: Buffer.from(`${spdx}${trapIndex}`) },
			{ name: 'ui/page.html', data: Buffer.from('<script>window.__nstEvaluated = \'html\'</script>\n') },
			{ name: 'manifest.json', data: Buffer.from(`{"__proto__": {"nstPolluted": true}, ${JSON.stringify(fixtureManifest('e2e-trap')).slice(1)}`) },
		]));

		await test.step('positive control: in a scratch page of the tool, an inserted inline script is blocked and the listener records the violation', async () => {
			const scratch = await webApp.context.newPage();
			const scratchTool = new RepackTool(scratch);
			await scratchTool.open(webApp.baseURL);
			await scratch.evaluate(() => {
				const d = (globalThis as unknown as { document: { createElement: (t: string) => { textContent: string }; head: { appendChild: (n: unknown) => void } } }).document;
				const s = d.createElement('script');
				s.textContent = 'window.__nstXss = "planted"';
				d.head.appendChild(s);
			});
			await expect.poll(async () => (await pageCounters(scratch)).violations.filter(v => v.startsWith('script-src')).length, { message: 'the planted inline script is a script-src violation', timeout: 10_000 }).toBeGreaterThan(0);
			expect((await pageCounters(scratch)).xss, 'the planted script did not run').toBeUndefined();
			await scratch.close();
		});

		const tool = new RepackTool(webApp.page);
		webApp.page.on('pageerror', e => pageErrors.push(e.message));
		await tool.open(webApp.baseURL);
		const scriptsBefore = await webApp.page.locator('script').evaluateAll(els => els.map(e => (e as unknown as { src: string }).src).sort());

		await test.step('the text-only fixture: name and description are literal text', async () => {
			await tool.choose(textOnly);
			await expect(tool.pluginRegion()).toContainText(xssName);
			await expect(tool.pluginRegion()).toContainText(xssDescription);
			await expect(webApp.page.locator('img[src="x"]')).toHaveCount(0);
			expect(await webApp.page.locator('script').evaluateAll(els => els.map(e => (e as unknown as { src: string }).src).sort())).toEqual(scriptsBefore);
		});

		await test.step('M2-AC24-E01 the trap fixture is processed and never evaluated', async () => {
			await tool.choose(trap);
			await expect(tool.pluginRegion()).toContainText('org.notestead.test.scan-e2e-trap');
			await expect(tool.acknowledgement('org.notestead.test.scan-e2e-trap')).toBeVisible();
		});

		const c = await pageCounters(webApp.page);
		expect(c.xss, 'window.__nstXss is undefined').toBeUndefined();
		expect(c.evaluated, 'window.__nstEvaluated is undefined').toBeUndefined();
		expect(await webApp.page.evaluate(() => (({}) as { nstPolluted?: unknown }).nstPolluted), 'Object.prototype is not polluted').toBeUndefined();
		expect(c.violations, 'no securitypolicyviolation in the tool page').toEqual([]);
		await expectCleanEnd(log, pageErrors);
	});

	test('M2-AC24-E02 a file over the cap is refused before it is read (positive control: the canary afterwards is read)', async ({ stack, webApp }) => {
		await requireUpstreamBundle(stack, 'M2-S12a');
		const log = recordRequests(webApp.context);
		const pageErrors: string[] = [];
		webApp.page.on('pageerror', e => pageErrors.push(e.message));
		await installCounters(webApp.context);
		const big = join(dir, 'too-big.jpl');
		writeFileSync(big, '');
		truncateSync(big, maxInputBytes + 1);
		const canary = buildCanaryJpl({ variant: 'no-platforms', run, dir });
		const tool = new RepackTool(webApp.page);
		await tool.open(webApp.baseURL);

		await test.step('the big file: the too-large refusal naming 128 MiB; nothing read; no download control; no blob: URL', async () => {
			await tool.choose(big);
			await expect(tool.pluginRegion()).toContainText(capText);
			const c = await pageCounters(webApp.page);
			expect(c.readKinds, 'no read of the file').toEqual([]);
			expect(c.blobUrls).toBe(0);
			await expect(tool.downloadButton()).toHaveCount(0);
			expect(await downloadElements(webApp.page)).toBe(0);
		});

		await test.step('positive control: the canary is read through an instrumented API', async () => {
			await tool.choose(canary.path);
			await expect(tool.acknowledgement(canary.id)).toBeVisible();
			expect((await pageCounters(webApp.page)).reads, 'read path not instrumented').toBeGreaterThan(0);
		});
		await expectCleanEnd(log, pageErrors);
	});

	test('M2-AC24-E03 an exception while processing shows the fixed verdict, no download and no blob: URL (positive control: M2-AC25-01)', async ({ stack, webApp }) => {
		await requireUpstreamBundle(stack, 'M2-S12a');
		const log = recordRequests(webApp.context);
		const pageErrors: string[] = [];
		webApp.page.on('pageerror', e => pageErrors.push(e.message));
		await installCounters(webApp.context, { rejectDigest: true });
		const canary = buildCanaryJpl({ variant: 'no-platforms', run, dir });
		const tool = new RepackTool(webApp.page);
		await tool.open(webApp.baseURL);
		await tool.choose(canary.path);
		await expect(tool.text(processingFailedText)).toBeVisible();
		await expect(tool.downloadButton()).toHaveCount(0);
		expect(await downloadElements(webApp.page)).toBe(0);
		expect((await pageCounters(webApp.page)).blobUrls, 'no blob: URL created').toBe(0);
		await expectCleanEnd(log, pageErrors);
	});

	test('M2-AC26-01 from load to download, a context the worker never controlled requests only GETs under the prefix, without a body; the web access log agrees; connect-src blocks the page\'s own fetch (positive control: the same fetch from a page outside the tool)', async ({ stack, extraWebs, appContexts }) => {
		await requireUpstreamBundle(stack, 'M2-S12a');
		const web = await extraWebs.start({ role: 'web-extra', port: await freePort(), repackager: 'on' });
		const origin = new URL(web.url).origin;
		const ctx = await appContexts.open(web.url, 'tool');
		await installCounters(ctx.context);
		const pageErrors: string[] = [];
		ctx.page.on('pageerror', e => pageErrors.push(e.message));
		const canary = buildCanaryJpl({ variant: 'no-platforms', run, dir });
		const accessMark = (await extraWebs.accessLog(web)).length;
		const log = recordRequests(ctx.context);
		const tool = new RepackTool(ctx.page);

		await tool.open(web.url);
		await tool.choose(canary.path);
		await downloadRepacked(tool, canary.id, join(dir, 'out'));
		await log.settled();
		const windowRequests = log.entries();
		await expect.poll(async () => (await extraWebs.accessLog(web)).slice(accessMark).some(e => e.path === toolPrefix), { message: 'the access log holds the tool page', timeout: 30_000 }).toBe(true);
		const accessWindow = (await extraWebs.accessLog(web)).slice(accessMark);

		await test.step('the network log and the access log: GETs under the prefix only, none with a body, no update check (R8)', async () => {
			expect(windowRequests.length, 'positive: the window has requests').toBeGreaterThan(0);
			expect(outsidePrefixViolations(observedFromNetwork(windowRequests), { mode: 'never-controlled', scriptPath: '/serviceWorker.bundle.js', origin })).toEqual([]);
			expect(windowRequests.filter(e => e.method !== 'GET' || e.hasBody).map(e => `${e.method} ${e.url}`)).toEqual([]);
			expect(outsidePrefixViolations(observedFromAccessLog(accessWindow), { mode: 'never-controlled', scriptPath: '/serviceWorker.bundle.js', origin })).toEqual([]);
		});

		await test.step('NEG connect-src: fetch from the tool page rejects with a connect-src violation; it never reaches the access log', async () => {
			const before = (await extraWebs.accessLog(web)).length;
			const outcome = await ctx.page.evaluate(async () => {
				try {
					await fetch('/tools/plugin-repack/?nst-csp-probe');
					return 'resolved';
				} catch {
					return 'rejected';
				}
			});
			expect(outcome).toBe('rejected');
			await expect.poll(async () => (await pageCounters(ctx.page)).violations.filter(v => v.startsWith('connect-src')).length, { timeout: 10_000 }).toBeGreaterThan(0);
			expect((await extraWebs.accessLog(web)).slice(before).filter(e => e.path === toolPrefix && e.method === 'GET').length, 'the blocked fetch never reached web').toBe(0);
		});

		await test.step('positive control: the same fetch from a page outside the tool succeeds', async () => {
			const other = await ctx.context.newPage();
			await other.goto(new URL('/manifest.json', origin).href);
			const status = await other.evaluate(async () => (await fetch('/tools/plugin-repack/')).status);
			expect(status).toBe(200);
			await other.close();
		});
		await expectCleanEnd(log, pageErrors);
	});

	test('M2-AC28-02 the page states own use, the plugin\'s own licence, no sharing and the risk statement, and shows Notestead branding and the not-affiliated notice', async ({ stack, webApp }) => {
		await requireUpstreamBundle(stack, 'M2-S12a');
		const log = recordRequests(webApp.context);
		const tool = new RepackTool(webApp.page);
		await tool.open(webApp.baseURL);
		const text = await tool.bodyText();
		expect(text).toMatch(/your own use/i);
		expect(text).toMatch(/plugin's own licen[cs]e/i);
		expect(text).toMatch(/not be shared|do not share/i);
		expect(text).toContain(riskStatement);
		expect(text).toContain(productName);
		for (const re of notAffiliated) expect(text).toMatch(re);
		expect(await clearSiteDataResponses(log), 'no response with Clear-Site-Data').toEqual([]);
	});
});
