// FLAKE-2 (docs/test-plans/M2-S4.md, "FLAKE-2 work order"): upstream saves an autoSave setting 100 ms after the click
// (`scheduleSaveSettings`, config-shared.ts at v3.7.21), and "Back" while the setting is still unsaved opens "There are unsaved changes."
// "No plugins are installed." is rendered from the pending state, so `enablePluginSupport` used to return before the save. Playwright's
// clock holds that 100 ms timer, so the window cannot close between two clicks: the cause control is deterministic, with no sleep.
import { requireUpstreamBundle } from '../support/bundle.ts';
import { expect, test } from '../support/fixtures.ts';
import type { JoplinServerHandle, WebApp } from '../support/fixtures.ts';
import type { Account, StackState } from '../../stack/stack.ts';
import type { NetworkRecorder } from '../support/network.ts';
import { openUnlockedWebApp } from '../support/flows.ts';
import { JoplinWebApp } from '../support/pages/joplinWebApp.ts';
import type { PluginsScreen } from '../support/pages/joplinWebApp.ts';
import { enablePluginSupport, enablePluginSupportOn, openPluginsSection, pluginRepositoryPrefixes } from '../support/plugins.ts';
import { longSpecTimeoutMs } from '../support/timeouts.ts';

const unsavedPrompt = 'There are unsaved changes.';

test.describe('FLAKE-2 upstream saves "Enable plugin support" after 100 ms', () => {
	test.describe.configure({ timeout: longSpecTimeoutMs });

	// The clock is installed before the first navigation and flows with real time until a test pauses it.
	const mainScreen = async (stack: StackState, joplinServer: JoplinServerHandle, e2eeAccount: Account, webApp: WebApp, webNetwork: NetworkRecorder): Promise<JoplinWebApp> => {
		await requireUpstreamBundle(stack, 'FLAKE-2');
		for (const prefix of pluginRepositoryPrefixes) webNetwork.allow(prefix);
		await webApp.page.clock.install();
		const app = new JoplinWebApp(webApp.page);
		await openUnlockedWebApp(app, webApp.baseURL, joplinServer.proxiedUrl, e2eeAccount);
		return app;
	};

	const hold = async (app: JoplinWebApp): Promise<void> => {
		const now = await app.page.evaluate(() => Date.now());
		await app.page.clock.pauseAt(now + 1_000);
	};

	test('FLAKE2-H01 cause control: "Back" while upstream\'s delayed save is pending opens "There are unsaved changes."', async ({ stack, joplinServer, e2eeAccount, headlessService, webApp, webNetwork }) => {
		void headlessService;
		const app = await mainScreen(stack, joplinServer, e2eeAccount, webApp, webNetwork);
		const plugins: PluginsScreen = await (await app.openConfiguration()).openSection('Plugins');
		await hold(app);
		await plugins.enableButton().click();
		await plugins.noneInstalled().waitFor();
		await app.page.getByRole('button', { name: 'Back', exact: true }).click();
		await app.page.clock.resume();
		const dialog = app.page.getByRole('dialog').filter({ hasText: unsavedPrompt });
		await expect(dialog).toBeVisible();
		await expect(dialog.getByRole('button', { name: 'Discard changes' })).toBeVisible();
		await expect(dialog.getByRole('button', { name: 'Save changes' })).toBeVisible();
	});

	test('FLAKE2-N01 NEG: while upstream\'s save is held, enablePluginSupport does not return', async ({ stack, joplinServer, e2eeAccount, headlessService, webApp, webNetwork }) => {
		void headlessService;
		const app = await mainScreen(stack, joplinServer, e2eeAccount, webApp, webNetwork);
		const plugins = await openPluginsSection(app);
		await hold(app);
		await expect(enablePluginSupportOn(plugins, { saveTimeoutMs: 5_000 })).rejects.toThrow(/Save changes/);
		await app.page.clock.resume();
	});

	test('FLAKE2-E01 after enablePluginSupport returns, "Back" opens no prompt and the note list returns', async ({ stack, joplinServer, e2eeAccount, headlessService, webApp, webNetwork }) => {
		void headlessService;
		const app = await mainScreen(stack, joplinServer, e2eeAccount, webApp, webNetwork);
		await enablePluginSupport(app);
		await app.page.getByRole('button', { name: 'Back', exact: true }).click();
		await expect(app.sidebarButton()).toBeVisible();
		await expect(app.page.getByText(unsavedPrompt)).toHaveCount(0);
	});
});
