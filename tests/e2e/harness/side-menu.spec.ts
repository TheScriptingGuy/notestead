// M5-H2, SIDEBAR-1 (a) (docs/test-plans/M5-H2.md; M4 close-out §3.4): upstream leaves the side menu open after some actions (Empty trash,
// a deleted notebook), and then the `Sidebar` button is not in the accessibility tree, so the old `openSidebar` (a click on it) waited 60 s
// and failed (M2-AC20-E03 in 6 CI runs, always in `syncWebOnce` → `openSidebar`). The page objects are checked on the real web app:
//   SIDEBAR-H01  `openSidebar` opens a closed menu, and a second `openSidebar` with the menu already open returns with it open
//   SIDEBAR-N01  cause control: with the menu open the `Sidebar` button cannot be clicked, which is what the old `openSidebar` did
//   SIDEBAR-H02  `closeSidebar` ends with the menu closed (overlay gone, `Sidebar` back), so an `openSidebar` straight after it opens it again
//   SIDEBAR-H03  (M5-H2 r2, e2e 51989923891) a side-menu entry closes the menu with an animation; an `openSidebar` straight after
//                `openTrash` must not take the closing menu (overlay still shown) for an open one. The first M5-H2 version skipped the click
//                there and waited 60 s for `Synchronise` (WSQ-01/02, M2-AC8, M2-AC9-01/02, M2-AC20-E02/E03, M2-AC27-01 on both runners)
//   SIDEBAR-H04  the same with a raw click on the overlay (no wait for the close) followed at once by `openSidebar`
//   SIDEBAR-N02  cause control for r2: upstream's SideMenu (SideMenu.tsx at the pin) renders the overlay while `open || animating` and marks
//                the menu `inert` as soon as `open` is false. So while the menu closes, the overlay is shown AND the `Sidebar` button is
//                back, and the menu's `Synchronise` is not in the tree: the overlay is no sign of an open menu. The closing state is held
//                with Playwright's clock (the animation runs on requestAnimationFrame), so the row does not depend on the host's speed
//   SIDEBAR-H05  the CI race, deterministic: `openSidebar` is called in that held closing state, and the clock is then advanced 16 ms per
//                probe (the animation takes 200 ms at the pin), so `openSidebar` decides while the menu is still closing on every host. It
//                must end with the menu open
// No account, no sync: a fresh profile with the sync wizard closed. The state is read from the accessibility tree (roles and names).
import { requireUpstreamBundle } from '../support/bundle.ts';
import { expect, test } from '../support/fixtures.ts';
import { JoplinWebApp } from '../support/pages/joplinWebApp.ts';
import { waitFor, withTimeout } from '../../support/poll.ts';

const menuOpen = async (app: JoplinWebApp): Promise<void> => {
	await expect(app.sideMenuOverlay(), 'the side menu is open: its overlay is shown').toBeVisible();
	await expect(app.syncIdle(), 'the side menu is open: its sync button is shown').toBeVisible();
	await expect(app.sidebarButton(), 'while the menu is open the Sidebar button is not in the accessibility tree').toHaveCount(0);
};

const menuClosed = async (app: JoplinWebApp): Promise<void> => {
	await expect(app.sidebarButton(), 'the side menu is closed: the Sidebar button is shown').toBeVisible();
	await expect(app.sideMenuOverlay(), 'the side menu is closed: no overlay').toHaveCount(0);
	await expect(app.syncIdle(), 'the side menu is closed: no sync button').toHaveCount(0);
};

test.describe('M5-H2 SIDEBAR-1 the side menu page objects', () => {
	test('SIDEBAR-H01 openSidebar opens a closed side menu, and called again while it is open it returns with the menu open', async ({ stack, webApp }) => {
		await requireUpstreamBundle(stack, 'M5-H2');
		const app = new JoplinWebApp(webApp.page);
		await app.open(webApp.baseURL);
		await app.closeSyncWizard();
		await menuClosed(app);
		await app.openSidebar();
		await menuOpen(app);
		await app.openSidebar();
		await menuOpen(app);
	});

	test('SIDEBAR-N01 cause control: with the side menu open, a click on the Sidebar button (the old openSidebar) cannot happen', async ({ stack, webApp }) => {
		await requireUpstreamBundle(stack, 'M5-H2');
		const app = new JoplinWebApp(webApp.page);
		await app.open(webApp.baseURL);
		await app.closeSyncWizard();
		await app.openSidebar();
		await menuOpen(app);
		// the old openSidebar's first action, with a short bound: it times out because the button is not there
		await expect(app.sidebarButton().click({ timeout: 5_000 })).rejects.toThrow(/Timeout 5000ms exceeded/);
		await menuOpen(app);
	});

	test('SIDEBAR-H02 closeSidebar ends with the side menu closed, and openSidebar straight after it opens the menu again', async ({ stack, webApp }) => {
		await requireUpstreamBundle(stack, 'M5-H2');
		const app = new JoplinWebApp(webApp.page);
		await app.open(webApp.baseURL);
		await app.closeSyncWizard();
		for (let round = 1; round <= 3; round++) {
			await app.openSidebar();
			await menuOpen(app);
			await app.closeSidebar();
			await menuClosed(app);
		}
		await app.closeSidebarIfOpen();
		await menuClosed(app);
	});

	test('SIDEBAR-H03 openSidebar straight after a side-menu entry closed the menu (openTrash) opens the menu again', async ({ stack, webApp }) => {
		await requireUpstreamBundle(stack, 'M5-H2');
		const app = new JoplinWebApp(webApp.page);
		await app.open(webApp.baseURL);
		await app.closeSyncWizard();
		// The CI trace of M2-AC8 (51989923891 x64): `openSidebar` ran 170 ms after the Trash click, while the closing menu's overlay was still
		// shown. The page's CPU is slowed (CDP, Chromium only) so that the closing animation lasts long enough on every host.
		const cdp = await webApp.context.newCDPSession(webApp.page);
		await cdp.send('Emulation.setCPUThrottlingRate', { rate: 6 });
		try {
			for (let round = 1; round <= 3; round++) {
				await app.openTrash();
				await app.openSidebar();
				await menuOpen(app);
				await app.closeSidebar();
			}
		} finally {
			await withTimeout('the CPU throttling to be reset', cdp.send('Emulation.setCPUThrottlingRate', { rate: 1 }), 30_000);
			await withTimeout('the CDP session to detach', cdp.detach(), 30_000);
		}
	});

	test('SIDEBAR-H04 openSidebar straight after a click on the overlay (the menu still closing) opens the menu again', async ({ stack, webApp }) => {
		await requireUpstreamBundle(stack, 'M5-H2');
		const app = new JoplinWebApp(webApp.page);
		await app.open(webApp.baseURL);
		await app.closeSyncWizard();
		for (let round = 1; round <= 3; round++) {
			await app.openSidebar();
			await menuOpen(app);
			await app.sideMenuOverlay().click();
			await app.openSidebar();
			await menuOpen(app);
			await app.closeSidebar();
		}
	});

	test('SIDEBAR-N02 cause control: while the side menu closes, the overlay is still shown, the Sidebar button is back and Synchronise is gone; openSidebar then opens it', async ({ stack, webApp }) => {
		await requireUpstreamBundle(stack, 'M5-H2');
		const app = new JoplinWebApp(webApp.page);
		await app.open(webApp.baseURL);
		await app.closeSyncWizard();
		await app.openSidebar();
		await menuOpen(app);
		// hold the closing animation: the fake clock is paused, so requestAnimationFrame never fires
		await webApp.page.clock.install();
		await webApp.page.clock.pauseAt(Date.now() + 1_000);
		await app.sideMenuOverlay().click();
		await expect(app.sideMenuOverlay(), 'the closing menu still shows its overlay').toBeVisible();
		await expect(app.sidebarButton(), 'the Sidebar button is back while the menu closes').toBeVisible();
		await expect(app.syncIdle(), 'the closing menu is inert: no Synchronise in the tree').toHaveCount(0);
		await webApp.page.clock.resume();
		await expect(app.sideMenuOverlay(), 'the overlay goes once the animation ran').toHaveCount(0);
		await app.openSidebar();
		await menuOpen(app);
	});

	test('SIDEBAR-H05 openSidebar called while the side menu is still closing (clock held, then advanced a frame at a time) opens the menu', async ({ stack, webApp }) => {
		await requireUpstreamBundle(stack, 'M5-H2');
		const app = new JoplinWebApp(webApp.page);
		await app.open(webApp.baseURL);
		await app.closeSyncWizard();
		await app.openSidebar();
		await menuOpen(app);
		await webApp.page.clock.install();
		await webApp.page.clock.pauseAt(Date.now() + 1_000);
		await app.sideMenuOverlay().click();
		await expect(app.sidebarButton(), 'the menu is closing (held)').toBeVisible();
		await expect(app.sideMenuOverlay(), 'the menu is closing (held)').toBeVisible();
		let settled: 'opened' | Error | undefined;
		const opening = app.openSidebar().then(() => { settled = 'opened'; }, (e: unknown) => { settled = e instanceof Error ? e : new Error(String(e)); });
		// one frame of fake time per probe, until openSidebar has returned or failed
		await waitFor('openSidebar to settle while the clock advances a frame at a time', async () => {
			if (settled !== undefined) return true;
			await webApp.page.clock.runFor(16);
			return undefined;
		}, { timeoutMs: 120_000, intervalMs: 250 });
		await opening;
		await webApp.page.clock.resume();
		expect(settled instanceof Error ? `openSidebar failed: ${settled.message.split('\n')[0]}` : settled).toBe('opened');
		await menuOpen(app);
	});
});
