// M2-AC19 (docs/backlog/M2.md §M2-S9; docs/test-plans/M2-S9.md): the app runs in one tab at a time (limitation L3). Opening it in a second tab of the
// same browser context redirects that tab to the branded `just-one-client.html`; "close all other Joplin web client tabs" navigates tab 1 to
// `closed.html`, and "refresh" lets tab 2 take over on the same profile, with no data lost.
//   E01  the redirect (from the browser and from the `web` container's access log), the overlaid branding of both pages, the take-over,
//        and an edit made in tab 1 (stored locally, then travelling by the profile and by the server) present in tab 2, in REST and on the server
//   E02  the same for an edit whose upload tab 1 tried and could not make (refused by a scoped route), so the server lacked it at the switch
//        and tab 2 can only have it from the profile
//   N01  NEG: another browser context on the same origin is not redirected
//   N02  NEG: "refresh" without "close all other ... tabs" keeps tab 2 waiting, and tab 1 keeps the app and its edit
// The redirect is upstream's service worker (upstream:packages/app-mobile/web/serviceWorker.ts:89-120 at v3.7.21), not the web container.
// Needs the real upstream bundle in the web image: NOTESTEAD_WEB_ARTIFACT=<CI artifact dir> (or NOTESTEAD_WEB_IMAGE); the branding step also
// needs NOTESTEAD_WEB_ARTIFACT (servedBundleCommit).
import { serverItemDigest } from '../../stack/stack.ts';
import { htmlBrandingProblems } from '../../support/branding.ts';
import { requireUpstreamBundle } from '../support/bundle.ts';
import { expect, test } from '../support/fixtures.ts';
import { expectStoredLocally } from '../support/localProfile.ts';
import { connectionCheckUrl, endOfTestViolations } from '../support/network.ts';
import { JoplinWebApp, NoteScreen, appStartTimeoutMs } from '../support/pages/joplinWebApp.ts';
import { WaitingPage } from '../support/pages/staticPages.ts';
import { blockNoteUpload, editRoute, recordTab, uploadAttempts } from '../support/singleTab.ts';
import { longSpecTimeoutMs } from '../support/timeouts.ts';
import { consoleMarkerLines, startsIn } from '../support/welcome.ts';
import type { Edit, Fx } from './support.ts';
import { accessEntries, attachTabsOnFailure, baseline, closeOthers, dataAfter, edit, expectNoMainPageRequest, expectOurIcons, firstLogin, noDialogs, openSecondTab, originOf, refreshTakeOver, waitingUrl } from './support.ts';

// eslint-disable-next-line no-empty-pattern -- Playwright fixtures take their dependencies as a destructured object
test.afterEach(async ({}, testInfo) => attachTabsOnFailure(testInfo));

test.describe('M2-S9 single-tab behaviour', () => {
	test.describe.configure({ timeout: longSpecTimeoutMs });

	test('M2-AC19-E01 a second tab of the same context is redirected to the branded just-one-client.html; "close all other … tabs" then "refresh" lets it take over, and the edit made in tab 1 before the switch is present in tab 2 and in REST', async ({ stack, joplinServer, e2eeAccount, headlessService, dataApi, webApp, webNetwork, appContexts }) => {
		await requireUpstreamBundle(stack, 'M2-S9');
		const fx: Fx = { stack, joplinServer, e2eeAccount, headlessService, dataApi, webApp, webNetwork, appContexts };
		const b = await baseline(fx);
		const { app, tab1, s1 } = await firstLogin(fx, b);

		let e!: Edit;
		await test.step('2. the edit in tab 1 is stored in the web app\'s own database', async () => {
			e = await edit(fx, b.seed);
			await expectStoredLocally(webApp, e.marker, 'the edit made in tab 1');
		});

		const second = await openSecondTab(fx);
		await test.step('3. tab 1 stays on "/" with the app; the web container saw no GET / from tab 2', async () => {
			expect(new URL(tab1.page.url()).pathname, 'tab 1 path').toBe('/');
			await expect(app.sidebarButton().or(new NoteScreen(tab1.page).titleField()), 'tab 1 still shows the app').toBeVisible();
			await expectNoMainPageRequest(fx, second.t0, second.t1, 'tab 2\'s window');
			test.info().annotations.push({ type: 'tab2-documents', description: JSON.stringify(second.tab2.documents) });
		});

		await test.step('4. branding of the live waiting page', async () => {
			const page = second.page;
			const html = await page.content();
			expect(htmlBrandingProblems('just-one-client', html), 'just-one-client.html branding problems').toEqual([]);
			await expect(page).toHaveTitle('Error - Notestead for Joplin (unofficial)');
			const source = page.getByRole('link', { name: /^Source\b/ });
			await expect(source, 'the Source link').toBeVisible();
			await expect(source).toHaveJSProperty('href', `${originOf(fx)}/source.html`);
			await expect(page.locator('link[rel~=license]')).toHaveJSProperty('href', `${originOf(fx)}/source.html`);
			await expectOurIcons(fx, html, page.url());
		});

		const { tClose } = await closeOthers(fx, tab1, second);
		await test.step('5. branding of closed.html in tab 1', async () => {
			const html = await tab1.page.content();
			expect(htmlBrandingProblems('closed', html), 'closed.html branding problems').toEqual([]);
			await expect(tab1.page).toHaveTitle('Closed - Notestead for Joplin (unofficial)');
			const source = tab1.page.getByRole('link', { name: /^Source\b/ });
			await expect(source, 'the Source link').toBeVisible();
			await expect(source).toHaveJSProperty('href', `${originOf(fx)}/source.html`);
			await expectOurIcons(fx, html, tab1.page.url());
		});
		await refreshTakeOver(fx, second);

		await test.step('6. how the edit travelled (recorded)', async () => {
			test.info().annotations.push({ type: 'edit-route', description: editRoute(webNetwork.entries(), b.seed.id, e.tEdit, tClose) });
		});
		await dataAfter(fx, b, s1, e, second.page, 'REST has the edited body');
		await test.step('9. no dialog in either tab; tab 1 never showed the app again', async () => {
			expect(noDialogs(tab1, second.tab2), 'dialogs').toEqual([]);
			expect(tab1.documents.filter(d => d.path === '/' && d.t > tClose), 'tab 1 loaded no main page after the close').toEqual([]);
			test.info().annotations.push({ type: 'console-markers-tab2', description: consoleMarkerLines(second.tab2.console).join('\n') });
		});
	});

	test('M2-AC19-E02 an edit whose upload failed before the switch (tab 1 tried and was refused) is present in tab 2, in REST and on the server', async ({ stack, joplinServer, e2eeAccount, headlessService, dataApi, webApp, webNetwork, appContexts }) => {
		await requireUpstreamBundle(stack, 'M2-S9');
		const fx: Fx = { stack, joplinServer, e2eeAccount, headlessService, dataApi, webApp, webNetwork, appContexts };
		const b = await baseline(fx);
		const { tab1, s1 } = await firstLogin(fx, b);
		const second = await openSecondTab(fx);

		let block!: Awaited<ReturnType<typeof blockNoteUpload>>;
		await test.step('fault injection: tab 1\'s upload of this note is refused', async () => {
			block = await blockNoteUpload(webApp.context, b.seed.id);
		});

		const e = await edit(fx, b.seed);
		await expectStoredLocally(webApp, e.marker, 'the edit made in tab 1');

		await test.step('tab 1 tried to upload the edit and could not', async () => {
			await expect.poll(() => block.hits().length, { timeout: 30_000, intervals: [250], message: 'tab 1 attempted the PUT of the note (sync-as-you-type) and the block refused it' }).toBeGreaterThanOrEqual(1);
			await expect.poll(() => uploadAttempts(webNetwork.entries(), b.seed.id, e.tEdit, Date.now()).filter(a => a !== 'pending').length, { timeout: 30_000, intervals: [250], message: 'the attempt has settled in the network record' }).toBeGreaterThanOrEqual(1);
			const attempts = uploadAttempts(webNetwork.entries(), b.seed.id, e.tEdit, Date.now());
			expect(attempts, 'no upload of the edit went through').not.toContain('ok');
			expect(attempts, 'at least one upload attempt failed').toContain('failed');
			expect(editRoute(webNetwork.entries(), b.seed.id, e.tEdit, Date.now()), 'the edit route before the switch').toBe('attempted-not-uploaded');
		});

		await test.step('the server copy is unchanged at the switch', async () => {
			const d = await serverItemDigest(stack, e2eeAccount, `${b.seed.id}.md`);
			expect(d.sha256, 'the server copy is unchanged at the switch').toBe(b.d0);
		});

		const { tClose } = await closeOthers(fx, tab1, second);

		await test.step('tab 1 is gone and the block removed: the server copy is unchanged at the switch', async () => {
			await block.remove();
			const d = await serverItemDigest(stack, e2eeAccount, `${b.seed.id}.md`);
			expect(d.sha256, 'the server copy is unchanged at the switch').toBe(b.d0);
			test.info().annotations.push({ type: 'blocked-puts', description: String(block.hits().length) });
		});

		await refreshTakeOver(fx, second);
		test.info().annotations.push({ type: 'edit-route', description: editRoute(webNetwork.entries(), b.seed.id, e.tEdit, tClose) });
		await dataAfter(fx, b, s1, e, second.page, 'REST has the edited body');
		await test.step('no dialog in either tab', () => {
			expect(noDialogs(tab1, second.tab2), 'dialogs').toEqual([]);
		});
	});

	test('M2-AC19-N01 NEG: another browser context on the same origin is not redirected', async ({ stack, joplinServer, e2eeAccount, headlessService, dataApi, webApp, webNetwork, appContexts }) => {
		await requireUpstreamBundle(stack, 'M2-S9');
		const fx: Fx = { stack, joplinServer, e2eeAccount, headlessService, dataApi, webApp, webNetwork, appContexts };
		const b = await baseline(fx);
		const { app, tab1 } = await firstLogin(fx, b);
		const other = await appContexts.open(stack.webUrl as string, 'm2s9-other');
		const otherTab = recordTab(other.page, 'other');
		const t0 = Date.now();
		await other.page.goto('/');
		await test.step('the other context stays on "/" and shows its own sync wizard', async () => {
			await expect(other.page, 'the other context is not redirected').toHaveURL(`${originOf(fx)}/`);
			await expect(new JoplinWebApp(other.page).syncWizard(), 'its own fresh profile').toBeVisible({ timeout: appStartTimeoutMs });
			expect(new URL(tab1.page.url()).pathname, 'tab 1 path').toBe('/');
			await expect(app.sidebarButton(), 'tab 1 keeps its main screen').toBeVisible();
		});
		await test.step('the other context\'s GET / reached the container (the access check can see a GET /)', async () => {
			await expect.poll(() => accessEntries(stack, t0).filter(a => a.method === 'GET' && (a.path === '/' || a.path === '/index.html') && a.status === 200 && a.ts >= t0).length, { timeout: 30_000, intervals: [500], message: 'a 200 GET / in the container\'s access log' }).toBeGreaterThanOrEqual(1);
		});
		await test.step('no dialog; the other context\'s network policy', async () => {
			expect(noDialogs(tab1, otherTab), 'dialogs').toEqual([]);
			expect(endOfTestViolations(other.network.entries(), originOf(fx), [connectionCheckUrl]), 'network policy of the other context').toEqual([]);
		});
		await appContexts.close(other);
	});

	test('M2-AC19-N02 NEG: without "close all other … tabs", "refresh" keeps tab 2 waiting and tab 1 keeps the app and the edit', async ({ stack, joplinServer, e2eeAccount, headlessService, dataApi, webApp, webNetwork, appContexts }) => {
		await requireUpstreamBundle(stack, 'M2-S9');
		const fx: Fx = { stack, joplinServer, e2eeAccount, headlessService, dataApi, webApp, webNetwork, appContexts };
		const b = await baseline(fx);
		const { tab1 } = await firstLogin(fx, b);
		const e = await edit(fx, b.seed);
		await expectStoredLocally(webApp, e.marker, 'the edit made in tab 1');
		const second = await openSecondTab(fx);
		const k = startsIn(webApp.console).length;
		const n = second.tab2.documents.length;
		const t2 = Date.now();
		await test.step('refresh only: tab 2 is still on the waiting page', async () => {
			await second.page.bringToFront();
			await new WaitingPage(second.page).refreshButton().click();
			await expect.poll(() => second.tab2.documents.length, { timeout: 30_000, intervals: [250], message: 'tab 2 loaded one more document after "refresh"' }).toBeGreaterThan(n);
			await expect(second.page).toHaveURL(waitingUrl(fx));
			await expect(new WaitingPage(second.page).heading()).toBeVisible();
			await expectNoMainPageRequest(fx, t2, Date.now(), 'the refresh window');
		});
		await test.step('tab 1 keeps the app and the edit, and never loaded closed.html', async () => {
			await tab1.page.bringToFront();
			expect(new URL(tab1.page.url()).pathname, 'tab 1 path').toBe('/');
			await expect.poll(() => new NoteScreen(tab1.page).editorText(), { timeout: 30_000, intervals: [250], message: 'tab 1 still shows the edited body' }).toBe(e.expected);
			expect(tab1.documents.filter(d => d.path === '/closed.html'), 'tab 1 never loaded closed.html').toEqual([]);
			expect(startsIn(webApp.console).length, 'no new app start').toBe(k);
			await expectStoredLocally(webApp, e.marker, 'the edit, still stored');
		});
		await test.step('no dialog', () => {
			expect(noDialogs(tab1, second.tab2), 'dialogs').toEqual([]);
		});
	});
});

