// M2-AC18 (docs/test-plans/M2-S7.md D5): the Firefox smoke. Collected only by the `firefox-smoke` project, which exists only with
// NOTESTEAD_FIREFOX=1 (tests/e2e/support/projects.ts); never by the Chromium projects. M2-AC18-01: it is really Firefox, the app starts to the
// sync wizard, the page is cross-origin isolated and the OPFS-backed database opens. M2-AC18-02: login, E2EE unlock, the seeded note is
// listed (download sync) and opening it shows its body, which is the body the headless Data API holds. No Chromium-only API here.
// Needs the real upstream bundle in the web image: NOTESTEAD_WEB_ARTIFACT=<CI artifact dir> (or NOTESTEAD_WEB_IMAGE).
import { requireUpstreamBundle } from '../support/bundle.ts';
import { ok } from '../support/dataApi.ts';
import { expect, test } from '../support/fixtures.ts';
import { openUnlockedWebApp } from '../support/flows.ts';
import { opfsPaths } from '../support/localProfile.ts';
import { JoplinWebApp, NoteScreen } from '../support/pages/joplinWebApp.ts';
import { longSpecTimeoutMs } from '../support/timeouts.ts';

test.describe('M2-AC18 Firefox smoke', () => {
	test.describe.configure({ timeout: longSpecTimeoutMs });

	test('M2-AC18-01 Firefox loads the app: it is Firefox, the sync wizard shows, the page is cross-origin isolated and the OPFS-backed database opens', async ({ stack, webApp, browserName }) => {
		await requireUpstreamBundle(stack, 'M2-S7');
		const app = new JoplinWebApp(webApp.page);
		expect(browserName, 'the project runs Playwright\'s Firefox, not a Chromium under another name').toBe('firefox');
		await app.open(webApp.baseURL);
		const facts = await webApp.page.evaluate(() => {
			const g = globalThis as unknown as { navigator: { userAgent: string; serviceWorker?: { controller: unknown } }; crossOriginIsolated: boolean };
			return { userAgent: g.navigator.userAgent, isolated: g.crossOriginIsolated, controlled: !!g.navigator.serviceWorker?.controller };
		});
		expect(facts.userAgent, 'the browser identifies as Firefox').toContain('Firefox/');
		expect(facts.isolated, 'crossOriginIsolated').toBe(true);
		test.info().annotations.push({ type: 'service-worker-controls-page', description: String(facts.controlled) });
		const paths = await opfsPaths(webApp);
		expect(paths.filter(p => /\/joplin\.sqlite[^/]*$/.test(p)), 'the OPFS-backed database file').not.toEqual([]);
	});

	test.describe('with two seeded notes', () => {
		test.use({ e2eeSeed: { notes: 2 } });

		test('M2-AC18-02 Firefox syncs and opens a note: after login and unlock the seeded note is listed, and opening it shows the body the headless Data API holds', async ({ stack, joplinServer, e2eeAccount, dataApi, webApp }) => {
			await requireUpstreamBundle(stack, 'M2-S7');
			const app = new JoplinWebApp(webApp.page);
			const note = new NoteScreen(webApp.page);
			const [first, second] = e2eeAccount.notes ?? [];
			if (!first || !second) throw new Error('the account has no two seeded notes');
			const bodyOnHeadless = String(ok(dataApi.get(`/notes/${first.id}?fields=body`), 'GET the seeded note').body);
			expect(bodyOnHeadless, 'the headless Data API holds the seeded body').toBe(first.body);

			await openUnlockedWebApp(app, webApp.baseURL, joplinServer.proxiedUrl, e2eeAccount);
			await app.openNote(first.title);
			await note.waitOpen();
			await expect.poll(async () => (await app.frameText()).includes(bodyOnHeadless), { message: 'the opened note shows the body the Data API returns', timeout: 60_000, intervals: [500] }).toBe(true);
			expect((await app.frameText()).includes(second.body), 'the other seeded note\'s body is not shown').toBe(false);
		});
	});
});
