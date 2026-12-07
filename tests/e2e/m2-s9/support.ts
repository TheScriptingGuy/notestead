// Shared flow of the M2-S9 single-tab specs (docs/test-plans/M2-S9.md D1-D6): the E2E spec and the H01 characterisation use the same steps.
import { createHash, randomBytes } from 'node:crypto';
import { containerLog, serverItemContent, serverItemDigest, syncHeadlessOnce } from '../../stack/stack.ts';
import type { Account, StackState } from '../../stack/stack.ts';
import { iconRefs } from '../../support/branding.ts';
import { waitFor } from '../../support/poll.ts';
import { redactText } from '../../support/redact.ts';
import { parseAccessLog } from '../support/accessLog.ts';
import type { AccessEntry } from '../support/accessLog.ts';
import { fetchServed, overlayIconsAt, servedBundleCommit } from '../support/branding.ts';
import { attachText, expect, test } from '../support/fixtures.ts';
import type { AppContext, DataApi, WebApp } from '../support/fixtures.ts';
import { openUnlockedWebApp, syncWebOnce } from '../support/flows.ts';
import type { NetworkRecorder } from '../support/network.ts';
import { JoplinWebApp, NoteScreen, appStartTimeoutMs } from '../support/pages/joplinWebApp.ts';
import { ClosedPage, WaitingPage } from '../support/pages/staticPages.ts';
import { compareSnapshots, restSnapshot, snapshotProblems } from '../support/snapshot.ts';
import type { Snapshot } from '../support/snapshot.ts';
import { dialogProblems, recordTab, redirectEvidence, withoutHealthchecks } from '../support/singleTab.ts';
import type { TabRecord } from '../support/singleTab.ts';
import { swController } from '../support/swState.ts';
import { knownSecretsNow } from '../support/typeLikeUser.ts';
import { encryptedItemProblems, restInventory, startsIn } from '../support/welcome.ts';
import type { Inventory } from '../support/welcome.ts';
import { upstreamIconHashes } from '../support/upstreamBranding.ts';
import type { TestInfo } from '@playwright/test';

export interface Fx {
	stack: StackState;
	joplinServer: { proxiedUrl: string };
	e2eeAccount: Account;
	headlessService: Parameters<typeof syncHeadlessOnce>[1];
	dataApi: DataApi;
	webApp: WebApp;
	webNetwork: NetworkRecorder;
	appContexts: { open: (url: string, label: string) => Promise<AppContext>; close: (app: AppContext) => Promise<void> };
}

export interface Seed { id: string; title: string; body: string }

export const sha256 = (data: Buffer | string): string => createHash('sha256').update(data).digest('hex');
export const originOf = (fx: Fx): string => new URL(fx.webApp.baseURL).origin;
export const waitingUrl = (fx: Fx): string => `${originOf(fx)}/just-one-client.html?no-retry=1`;
export const closeTimeoutMs = 30_000;

// The tab records of the running test, attached on failure (redacted like every attachment).
let tracked: TabRecord[] = [];
export const track = (tab: TabRecord): TabRecord => {
	tracked.push(tab);
	return tab;
};
export const attachTabsOnFailure = async (testInfo: TestInfo): Promise<void> => {
	if (testInfo.status !== testInfo.expectedStatus) {
		for (const tab of tracked) {
			const { page: _page, ...data } = tab;
			void _page;
			await attachText(testInfo, `tab-${tab.label}.json`, redactText(JSON.stringify(data, null, 2), knownSecretsNow()));
		}
	}
	tracked = [];
};

export const seedOf = (fx: Fx): Seed => {
	const seed = fx.e2eeAccount.notes?.[0];
	if (!seed) throw new Error('the account has no seeded note');
	return seed;
};

export interface Baseline { seed: Seed; d0: string; s0: Inventory }

// The account before the web app opens: the seed note through REST and its server copy's digest.
export const baseline = async (fx: Fx): Promise<Baseline> => {
	const seed = seedOf(fx);
	const d = await serverItemDigest(fx.stack, fx.e2eeAccount, `${seed.id}.md`);
	expect(d.status, 'GET the seed note from the server').toBe(200);
	const rest = fx.dataApi.get(`/notes/${seed.id}?fields=id,title,body`);
	expect(rest.status, 'GET the seed note through the headless Data API').toBe(200);
	expect((rest.body as { body: string }).body, 'the seed body through REST is the seed').toBe(seed.body);
	return { seed, d0: d.sha256, s0: restInventory(fx.dataApi) };
};

export interface Session { app: JoplinWebApp; tab1: TabRecord; s1: Snapshot }

// Tab 1: the first login, one web sync, one headless sync, decryption; then S1 (the account at rest) and the preconditions.
export const firstLogin = async (fx: Fx, b: Baseline): Promise<Session> => {
	const { webApp, stack, e2eeAccount, headlessService, dataApi, webNetwork } = fx;
	const tab1 = track(recordTab(webApp.page, 'tab1'));
	const app = new JoplinWebApp(webApp.page);
	let s1!: Snapshot;
	await test.step('first login in tab 1, one web sync, one headless sync, decryption; S1 is the account at rest', async () => {
		await openUnlockedWebApp(app, webApp.baseURL, fx.joplinServer.proxiedUrl, e2eeAccount);
		await syncWebOnce(app, webNetwork);
		await syncHeadlessOnce(stack, headlessService);
		await waitFor('no added item left encrypted in the headless profile', async () => {
			const inv = restInventory(dataApi, b.s0);
			const had = new Set([...b.s0.notes, ...b.s0.folders, ...b.s0.resources].map(i => i.id));
			return [...inv.notes, ...inv.folders, ...inv.resources].some(i => !had.has(i.id) && i.encryption_applied === 1) ? undefined : inv;
		}, { timeoutMs: 180_000, intervalMs: 2_000 });
		s1 = restSnapshot(dataApi);
	});
	await test.step('preconditions: tab 1 is on "/", controlled by the service worker, and shows the main screen', async () => {
		expect(new URL(webApp.page.url()).pathname, 'tab 1 path').toBe('/');
		expect(await swController(webApp.page), 'tab 1 is controlled by the service worker (the close message reaches only controlled clients)').not.toBeNull();
		await expect(app.sidebarButton(), 'tab 1 shows the main screen').toBeVisible();
	});
	return { app, tab1, s1 };
};

export interface Edit { marker: string; typed: string; expected: string; tEdit: number }

// The seed note's body gets a unique marker appended, typed like a user in tab 1 (plan D3).
export const edit = async (fx: Fx, seed: Seed): Promise<Edit> => {
	const page = fx.webApp.page;
	await page.bringToFront();
	const app = new JoplinWebApp(page);
	const note = new NoteScreen(page);
	const marker = `nst-m2s9-${randomBytes(4).toString('hex')}`;
	const typed = ` ${marker}`;
	await app.openNote(seed.title);
	await note.waitOpen();
	await note.startEditing();
	await expect.poll(() => note.editorText(), { timeout: 60_000, intervals: [250], message: 'the note opens with its seed body' }).toBe(seed.body);
	const tEdit = Date.now();
	await note.typeBody(typed);
	return { marker, typed, expected: seed.body + typed, tEdit };
};

export interface Second { tab2: TabRecord; page: WebApp['page']; t0: number; t1: number }

// Plan D1/D2: the user opens the app's URL in a new tab of the same context; the worker redirects it to the waiting page.
export const openSecondTab = async (fx: Fx): Promise<Second> => {
	const t0 = Date.now();
	const page = await fx.webApp.context.newPage();
	const tab2 = track(recordTab(page, 'tab2'));
	await page.bringToFront();
	await page.goto('/');
	const waiting = new WaitingPage(page);
	await test.step('tab 2 is redirected to just-one-client.html', async () => {
		await expect(page, 'tab 2 lands on the waiting page').toHaveURL(waitingUrl(fx));
		await expect(waiting.heading(), 'upstream\'s heading').toBeVisible();
		await expect(waiting.closeOtherTabsButton()).toBeVisible();
		await expect(waiting.refreshButton()).toBeVisible();
	});
	return { tab2, page, t0, t1: Date.now() };
};

export const accessEntries = (stack: StackState, from: number): AccessEntry[] => {
	if (!stack.containers.web) throw new Error('the stack has no web container');
	return parseAccessLog(withoutHealthchecks(containerLog(stack, stack.containers.web, new Date(from - 5_000).toISOString())));
};

// Positive entry first, then the absence (plan D2): the waiting page was requested, and no main page was.
export const expectNoMainPageRequest = async (fx: Fx, from: number, to: number, what: string): Promise<void> => {
	await expect.poll(() => redirectEvidence(accessEntries(fx.stack, from), from, to).justOneClient, { timeout: 30_000, intervals: [500], message: `${what}: the web container logged a GET /just-one-client.html` }).toBeGreaterThanOrEqual(1);
	const seen = redirectEvidence(accessEntries(fx.stack, from), from, to);
	expect(seen.root + seen.index, `${what}: no GET / or /index.html reached the container (the redirect is the service worker's)`).toBe(0);
};

// "close all other Joplin web client tabs" in tab 2: tab 1 is navigated to closed.html (served by the worker).
export const closeOthers = async (fx: Fx, tab1: TabRecord, second: Second): Promise<{ tClose: number }> => {
	let tClose = 0;
	await test.step('tab 1 loads closed.html after "close all other Joplin web client tabs"', async () => {
		await second.page.bringToFront();
		await new WaitingPage(second.page).closeOtherTabsButton().click();
		tClose = Date.now();
		await expect(tab1.page, 'tab 1 is navigated to closed.html').toHaveURL(`${originOf(fx)}/closed.html`, { timeout: closeTimeoutMs });
		await expect(new ClosedPage(tab1.page).heading()).toBeVisible({ timeout: closeTimeoutMs });
		test.info().annotations.push({ type: 'close-ms', description: String(Date.now() - tClose) });
	});
	return { tClose };
};

// "refresh" in tab 2: no locking client is left, so the worker sends it to "/", and the app starts on the same profile.
export const refreshTakeOver = async (fx: Fx, second: Second): Promise<void> => {
	const tab2 = second.tab2;
	await test.step('tab 2 runs the app after "refresh": one new start, no wizard, no worker reload', async () => {
		await second.page.bringToFront();
		const k1 = startsIn(tab2.console).length;
		expect(k1, 'tab 2 has not started the app before the refresh').toBe(0);
		const before = tab2.console.length;
		await new WaitingPage(second.page).refreshButton().click();
		await expect(second.page, 'tab 2 is on the app').toHaveURL(`${originOf(fx)}/`, { timeout: appStartTimeoutMs });
		const app2 = new JoplinWebApp(second.page);
		await expect(app2.sidebarButton(), 'the main screen shows in tab 2').toBeVisible({ timeout: appStartTimeoutMs });
		await expect(app2.syncWizard(), 'the first-start wizard is not shown: tab 2 runs on the same profile').toBeHidden();
		await expect.poll(() => startsIn(tab2.console).length, { timeout: 60_000, intervals: [500], message: 'exactly one new start marker, in tab 2' }).toBe(k1 + 1);
		expect(tab2.console.slice(before).filter(l => l.includes('Reloading page to make use of')), 'no "Reloading page..." line in tab 2 after the refresh (L22)').toEqual([]);
	});
};

// Plan D3 (i) and (ii): one web sync from tab 2, one headless sync, then the data.
export const dataAfter = async (fx: Fx, b: Baseline, s1: Snapshot, e: Edit, tab2Page: WebApp['page'], restStep: string): Promise<void> => {
	const { stack, e2eeAccount, dataApi, headlessService, webNetwork } = fx;
	await test.step('tab 2: the edit is in the editor, exactly', async () => {
		const app2 = new JoplinWebApp(tab2Page);
		const note = new NoteScreen(tab2Page);
		await app2.openNote(b.seed.title);
		await note.waitOpen();
		await note.startEditing();
		await expect.poll(() => note.editorText(), { timeout: 60_000, intervals: [500], message: 'tab 2\'s editor shows the body edited in tab 1' }).toBe(e.expected);
		await app2.backToList();
	});
	await test.step('one web sync from tab 2 and one headless sync', async () => {
		await syncWebOnce(new JoplinWebApp(tab2Page), webNetwork);
		await syncHeadlessOnce(stack, headlessService);
	});
	await test.step(restStep, async () => {
		await expect.poll(() => {
			const r = dataApi.get(`/notes/${b.seed.id}?fields=body,encryption_applied`);
			const n = r.body as { body?: string; encryption_applied?: number } | undefined;
			return r.status === 200 && n?.encryption_applied === 0 ? n.body : undefined;
		}, { timeout: 60_000, intervals: [1_000], message: `${restStep}: the note's body through REST` }).toBe(e.expected);
		expect(snapshotProblems(compareSnapshots(s1, restSnapshot(dataApi)), { changed: [{ id: b.seed.id, fields: ['body', 'updated_time'] }] }), 'the account against S1: only the edited note changed, nothing missing, no conflict, nothing added').toEqual([]);
	});
	await test.step('server: the note\'s .md changed and is encrypted, with no marker in clear', async () => {
		const d = await serverItemDigest(stack, e2eeAccount, `${b.seed.id}.md`);
		expect(d.status).toBe(200);
		expect(d.sha256, 'the server copy differs from before the edit').not.toBe(b.d0);
		const item = await serverItemContent(stack, e2eeAccount, `${b.seed.id}.md`);
		expect(item.status).toBe(200);
		expect(encryptedItemProblems(`${b.seed.id}.md`, item.text, [e.marker])).toEqual([]);
	});
};

export const noDialogs = (...tabs: TabRecord[]): string[] => dialogProblems(tabs.flatMap(t => t.dialogs));

// Every icon reference of the page and every <img> src, resolved against the page URL, fetched, and compared with our overlay icon of the
// same name at the commit the bundle was built from; none may be an upstream icon (plan, branding row). At least one is checked.
export async function expectOurIcons(fx: Fx, html: string, pageUrl: string): Promise<void> {
	const port = Number(new URL(fx.stack.webUrl as string).port);
	const ours = overlayIconsAt(servedBundleCommit());
	const upstream = new Set(upstreamIconHashes().values());
	const refs = [...iconRefs(html).map(r => r.href), ...[...html.matchAll(/<img\b[^>]*\bsrc\s*=\s*["']([^"']+)["']/gi)].map(m => m[1])];
	expect(refs.length, 'the page declares at least one icon (the favicon), so the loop below is not vacuous').toBeGreaterThanOrEqual(1);
	const problems: string[] = [];
	for (const href of refs) {
		const url = new URL(href, pageUrl);
		const res = await fetchServed(port, url.pathname);
		const name = url.pathname.startsWith('/icons/') ? url.pathname.slice('/icons/'.length) : undefined;
		const mine = name === undefined ? undefined : ours.get(name);
		if (res.status !== 200) problems.push(`${url.pathname}: HTTP ${res.status}`);
		else if (!mine) problems.push(`${url.pathname}: not one of our overlay icons`);
		else if (sha256(mine) !== res.sha256) problems.push(`${url.pathname}: sha256 differs from our overlay icon`);
		if (upstream.has(res.sha256)) problems.push(`${url.pathname}: is an upstream icon`);
	}
	expect(problems, 'icons of the page that are not ours').toEqual([]);
}
