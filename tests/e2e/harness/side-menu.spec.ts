// M5-H2, SIDEBAR-1 (a) (docs/test-plans/M5-H2.md; M4 close-out §3.4): upstream leaves the side menu open after some actions (Empty trash,
// a deleted notebook), and then the `Sidebar` button is not in the accessibility tree, so the old `openSidebar` (a click on it) waited 60 s
// and failed (M2-AC20-E03 in 6 CI runs, always in `syncWebOnce` → `openSidebar`). The page objects are checked on the real web app:
//   SIDEBAR-H01  `openSidebar` opens a closed menu, and a second `openSidebar` with the menu already open returns with it open
//   SIDEBAR-N01  cause control: with the menu open the `Sidebar` button cannot be clicked, which is what the old `openSidebar` did
//   SIDEBAR-H02  `closeSidebar` ends with the menu closed (overlay gone, `Sidebar` back), so an `openSidebar` straight after it opens it again
// No account, no sync: a fresh profile with the sync wizard closed. The state is read from the accessibility tree (roles and names).
import { requireUpstreamBundle } from '../support/bundle.ts';
import { expect, test } from '../support/fixtures.ts';
import { JoplinWebApp } from '../support/pages/joplinWebApp.ts';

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
});
