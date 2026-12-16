// Playwright for the E2E layer (ADR-0007/0009; docs/test-plans/M1-S6.md §Playwright harness). QA-owned.
// - Tests: tests/e2e/**/*.spec.ts, using the fixtures of tests/e2e/support/fixtures.ts.
// - globalSetup: the real-server guard (M1-AC19), then the compose test stack (tests/stack) up and healthy before any
//   test runs (M1-AC18); its teardown removes everything the run created.
// - Bounds: actions 60 s, navigations 120 s, the CI run 55 min inside the 60-minute E2E step (tests/e2e/support/timeouts.ts; CI-T-01…05).
// - Workers: 1 locally (the Pi's one-heavy-job rule); CI decides. Retries: 0 locally, 1 in CI (flake policy,
//   docs/testing/strategy.md §6).
// - @network tests (internet access) run only with NOTESTEAD_NETWORK_TESTS=1: nightly and on pin bumps in CI (docs/test-plans/M2-S4.md D8).
// - @characterisation tests (H-SWU-01, FL1-C01) run only with NOTESTEAD_CHARACTERISATION_TESTS=1: locally in a QA verify of a story that touches
//   the worker, the bundle or deploy/web (docs/test-plans/M2-S5.md RU-25), and in CI in the scheduled nightly's own `e2e-characterisation` step
//   (docs/test-plans/CC-CHAR.md D1, D2; CC-01 to CC-04).
// - @pi-campaign tests (SEARCH-1 M2-AC37, S1-37-*: campaigns of 25 attempts, 65 to 90 min each) never run with CI set, whatever the variables say;
//   on the Pi they run with NOTESTEAD_CHARACTERISATION_TESTS=1 (docs/test-plans/CC-CHAR.md D3; the CI-T-03 exemption's E3 checks it).
// - Reports: the redacting reporter first (it redacts every attachment, the trace included, before anything copies
//   it), then the not-run reporter, then list (console), HTML (playwright-report/) and JUnit (test-results/e2e/junit.xml) for CI.
// - Not run counts as failed (M2-S1 r1 C3, docs/test-plans/M2-S5.md D9): when a `chromium` test fails, Playwright leaves the dependent
//   `chromium-serial` project's tests unrun and reports them only as "did not run". The suite has no skips, so the not-run reporter
//   (tests/e2e/support/notRunReporter.ts) lists every one of them by name, writes test-results/e2e/not-run.json and fails the run.
// - Traces: recorded by the `webApp` fixture (no screenshots) and kept on failure; see `use.trace` below.
// - Projects: `chromium` (parallel) and `chromium-serial` (*.serial.spec.ts: specs that disrupt a shared service, one
//   worker, after `chromium`; tests/e2e/support/projects.ts, ADR-0007 A3), and `firefox-smoke` (*.firefox.spec.ts) only with
//   NOTESTEAD_FIREFOX=1 (docs/test-plans/M2-S7.md D5; globalSetup prints and records the run's browser set).
// - Browser: tests/e2e/support/chromium.ts (the installed Chromium locally when Playwright's revision is missing),
//   and the browser process's locale environment (en-GB, whatever the host's locale is).
import { defineConfig, devices } from '@playwright/test';
import { browserLocaleEnv, chooseChromium } from './tests/e2e/support/chromium.ts';
import { e2ePaths } from './tests/e2e/support/e2eOut.ts';
import { e2eProjects } from './tests/e2e/support/projects.ts';
import { actionTimeoutMs, ciGlobalTimeoutMs, navigationTimeoutMs } from './tests/e2e/support/timeouts.ts';

const ci = !!process.env.CI;
// @network tests need the internet (NOTESTEAD_NETWORK_TESTS=1); @characterisation tests characterise upstream's browser behaviour and are
// a scheduled run, not a per-commit gate (NOTESTEAD_CHARACTERISATION_TESTS=1; docs/test-plans/M2-S5.md RU-25).
// @plugin-drift (M2-AC32-NET04, ADR-0011 R14) compares the real-plugin pins with master and runs in the scheduled nightly only
// (NOTESTEAD_PLUGIN_DRIFT=1 as well as NOTESTEAD_NETWORK_TESTS=1), so a plugin release never blocks a Joplin bump PR.
// @pi-campaign (docs/test-plans/CC-CHAR.md D3) is excluded whenever CI is set: no CI budget fits those campaigns, so no variable enables them there.
const excludedTags = (env: NodeJS.ProcessEnv): RegExp | undefined => {
	const tags = [
		...(env.NOTESTEAD_NETWORK_TESTS === '1' ? [] : ['@network']),
		...(env.NOTESTEAD_CHARACTERISATION_TESTS === '1' ? [] : ['@characterisation']),
		...(env.NOTESTEAD_CHARACTERISATION_TESTS === '1' && !env.CI ? [] : ['@pi-campaign']),
		...(env.NOTESTEAD_PLUGIN_DRIFT === '1' ? [] : ['@plugin-drift']),
	];
	return tags.length > 0 ? new RegExp(tags.join('|')) : undefined;
};
const chromium = chooseChromium();
// NOTESTEAD_E2E_OUT moves the run's results (the Firefox characterisation, M2-S7 D10); unset keeps every path.
const paths = e2ePaths(process.env);

export default defineConfig({
	testDir: 'tests/e2e',
	testMatch: '**/*.spec.ts',
	outputDir: paths.outputDir,
	forbidOnly: true,
	grepInvert: excludedTags(process.env),
	workers: ci ? undefined : 1,
	retries: ci ? 1 : 0,
	// A test may start its own headless service (an initial E2EE sync: ~1 min on the Pi).
	timeout: 10 * 60_000,
	// The CI run ends itself 5 minutes before the 60-minute step, so the reporters finish and the upload gate keeps the
	// traces; locally there is no limit (tests/e2e/support/timeouts.ts, docs/test-plans/CI-M2-S2-x64-arm64.md Decisions B).
	globalTimeout: ci ? ciGlobalTimeoutMs : 0,
	globalSetup: './tests/e2e/support/globalSetup.ts',
	reporter: [
		['./tests/e2e/support/redactingReporter.ts'],
		['./tests/e2e/support/notRunReporter.ts', { outputFile: paths.notRun }],
		['list'],
		['html', { outputFolder: paths.htmlReport, open: 'never' }],
		['junit', { outputFile: paths.junit }],
	],
	use: {
		// Off on purpose: the `webApp` fixture records its context's trace itself and attaches it on failure, without
		// screenshots (docs/test-plans/M1-S7.md, Finding F2: Playwright's own trace merge hangs on Node 24 for the real
		// app's traces; screencast frames cannot be redacted).
		// No Playwright action or navigation waits forever: a stuck click fails in a minute and names its locator.
		actionTimeout: actionTimeoutMs,
		navigationTimeout: navigationTimeoutMs,
		trace: 'off',
		screenshot: 'off',
		video: 'off',
	},
	// The Chromium launch options are carried by the two Chromium projects, never by the top-level `use`, so Firefox never gets them
	// (docs/test-plans/M2-S7.md D5). The browser process runs in the contexts' locale (en-GB): Chromium lays out date fields by the process
	// locale, not by the context's (docs/test-plans/CI-M2-S2-x64-arm64.md Decisions A).
	projects: e2eProjects(devices['Desktop Chrome'], {
		env: process.env,
		desktopFirefox: devices['Desktop Firefox'],
		chromiumLaunchOptions: { ...(chromium.executablePath ? { executablePath: chromium.executablePath } : {}), env: browserLocaleEnv(process.env) },
	}),
});
