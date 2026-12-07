// Page objects of upstream's two static pages, as the single-tab tests meet them (docs/test-plans/M2-S9.md; role-based locators).
//   just-one-client.html  upstream:packages/app-mobile/web/public/just-one-client.html at v3.7.21: two buttons, "close all other Joplin web
//                         client tabs" (posts closeAllJoplinWebTabs to the service worker) and "refresh" (location.reload()).
//   closed.html           upstream:packages/app-mobile/web/public/closed.html: "Closed externally".
// The service worker redirects /just-one-client.html to "/" unless another tab holds the app (serviceWorker.ts:89-120).
import type { Locator, Page } from '@playwright/test';
import { staticPages } from '../branding.ts';

export class WaitingPage {
	public readonly page: Page;

	public constructor(page: Page) {
		this.page = page;
	}

	public heading(): Locator {
		return this.page.getByRole('heading', { level: 1, name: staticPages.justOneClient.heading });
	}

	public closeOtherTabsButton(): Locator {
		return this.page.getByRole('button', { name: 'close all other Joplin web client tabs' });
	}

	public refreshButton(): Locator {
		return this.page.getByRole('button', { name: 'refresh', exact: true });
	}
}

export class ClosedPage {
	public readonly page: Page;

	public constructor(page: Page) {
		this.page = page;
	}

	public heading(): Locator {
		return this.page.getByRole('heading', { level: 1, name: 'Closed externally' });
	}
}
