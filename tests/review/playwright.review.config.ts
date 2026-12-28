// Playwright for one-off review runs that a criterion asks QA to execute on the Pi (QA-owned), not a per-commit gate: M5-AC9's
// rollback runbook (tests/review/m5-s4/rollback-runbook.review.ts, ADR-0006 R-M5-S4 Q6). They need inputs CI does not have (two
// builds' image archives), so they live outside tests/e2e and tests/contract and no CI shard collects them.
// Run: corepack yarn playwright test -c tests/review/playwright.review.config.ts (the review file names its environment).
// One worker, no retries, no trace (the app's traces can't be redacted frame by frame; as playwright.config.ts). The redacting reporter
// is first, as in playwright.config.ts.
import { defineConfig, devices } from '@playwright/test';
import { browserLocaleEnv, chooseChromium } from '../e2e/support/chromium.ts';
import { actionTimeoutMs, navigationTimeoutMs } from '../e2e/support/timeouts.ts';

const chromium = chooseChromium();

export default defineConfig({
	testDir: '.',
	testMatch: '**/*.review.ts',
	outputDir: '../../test-results/review/out',
	forbidOnly: true,
	workers: 1,
	retries: 0,
	timeout: 120 * 60_000,
	globalSetup: './globalSetup.ts',
	reporter: [
		['../e2e/support/redactingReporter.ts'],
		['list'],
		['json', { outputFile: '../../test-results/review/results.json' }],
	],
	use: {
		actionTimeout: actionTimeoutMs,
		navigationTimeout: navigationTimeoutMs,
		trace: 'off',
		screenshot: 'off',
		video: 'off',
	},
	projects: [{
		name: 'chromium',
		use: { ...devices['Desktop Chrome'], locale: 'en-GB', launchOptions: { ...(chromium.executablePath ? { executablePath: chromium.executablePath } : {}), env: browserLocaleEnv(process.env) } },
	}],
});
