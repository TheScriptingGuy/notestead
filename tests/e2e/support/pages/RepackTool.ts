// The plugin repackager page at /tools/plugin-repack/ (docs/test-plans/M2-S12a.md D4, the page's DOM contract; ADR-0011 decision 1).
// Role-based locators only; the one non-text readiness signal is `<html data-tool-ready="1">`, set once the tool's script has
// initialised. The engineer may propose other names under the plan's `## Disputes`; QA decides.
import type { Locator, Page } from '@playwright/test';

export const toolPath = '/tools/plugin-repack/';
export const toolReadyTimeoutMs = 60_000;

// D6 (docs/backlog/M2.md §M2-S12), verbatim on the page.
export const riskStatement = 'A repacked plugin was never tested by its author on this platform. It has the same access to your decrypted notes as any plugin. Bug reports about repacked plugins go to Notestead, not to the plugin author or to Joplin.';
// R6: the exception path's exact verdict, the cap and the phone note.
export const processingFailedText = 'This file could not be processed in this browser';
export const phoneNote = 'Large plugins may fail on phones; a desktop browser works best';
export const capText = '128 MiB';
export const noBlockerText = 'no blocker found';

export class RepackTool {
	public readonly page: Page;

	public constructor(page: Page) {
		this.page = page;
	}

	// Navigates to the tool and waits for its readiness signal (never for DOM text).
	public async open(origin: string): Promise<void> {
		await this.page.goto(new URL(toolPath, origin).href);
		await this.ready().waitFor({ state: 'attached', timeout: toolReadyTimeoutMs });
	}

	public ready(): Locator {
		return this.page.locator('html[data-tool-ready="1"]');
	}

	public fileInput(): Locator {
		return this.page.getByLabel('Plugin file (.jpl)', { exact: true });
	}

	public async choose(path: string): Promise<void> {
		await this.fileInput().setInputFiles(path);
	}

	public pluginRegion(): Locator {
		return this.page.getByRole('region', { name: 'Plugin', exact: true });
	}

	public changesList(): Locator {
		return this.page.getByRole('list', { name: 'Changes', exact: true });
	}

	public async changeKeys(): Promise<string[]> {
		return (await this.changesList().getByRole('listitem').allInnerTexts()).map(t => t.trim().split(/[\s:]/)[0]);
	}

	public riskParagraph(): Locator {
		return this.page.getByRole('paragraph').filter({ hasText: riskStatement });
	}

	public acknowledgement(id: string): Locator {
		return this.page.getByRole('checkbox', { name: `I understand the risk for ${id}`, exact: true });
	}

	// Every risk acknowledgement on the page, whatever plugin it names (M2-S12b: the menu option is a checkbox too, and is not one).
	public anyAcknowledgement(): Locator {
		return this.page.getByRole('checkbox', { name: /^I understand the risk for / });
	}

	// The phase 1b menu option (docs/test-plans/M2-S12b.md M2-AC29-E01): shown only when the plugin's root index.js uses views.menus
	// or views.menuItems, and checked by default.
	public menuOption(): Locator {
		return this.page.getByRole('checkbox', { name: 'Add the menu script', exact: true });
	}

	public downloadButton(): Locator {
		return this.page.getByRole('button', { name: 'Download repacked plugin', exact: true });
	}

	public text(value: string): Locator {
		return this.page.getByText(value, { exact: true });
	}

	// The page's whole visible text.
	public async bodyText(): Promise<string> {
		return this.page.locator('body').innerText();
	}
}
