// The E2E projects (ADR-0007 A3, docs/test-plans/M2-S1.md §Disruptive tests): a spec that stops, restarts or
// reconfigures a shared service of the run's stack is named *.serial.spec.ts and runs in `chromium-serial`: one
// worker, after the parallel project has finished (`dependencies`), so nothing runs beside it.
//
// Firefox (docs/test-plans/M2-S7.md D5): the `firefox-smoke` project exists only with NOTESTEAD_FIREFOX=1, and collects only
// *.firefox.spec.ts. Without the variable those specs are not collected at all, so nothing is skipped and the not-run reporter has
// nothing to count: the run's browser set is configuration, like the @network tag filter. `browserGate` decides, per environment, whether
// the browser set is acceptable (globalSetup prints its line and fails the run on its `failure`).
export const serialSpecPattern = '**/*.serial.spec.ts';
export const firefoxSpecPattern = '**/*.firefox.spec.ts';

export interface E2eProject {
	name: string;
	use: Record<string, unknown>;
	testIgnore?: string | string[];
	testMatch?: string;
	workers?: number;
	fullyParallel?: boolean;
	dependencies?: string[];
}

export interface E2eProjectOptions {
	// the environment the project set is decided from (default: none, so no Firefox project)
	env?: NodeJS.ProcessEnv;
	// Playwright's `devices['Desktop Firefox']`
	desktopFirefox?: Record<string, unknown>;
	// the Chromium projects' launch options (the installed Chromium, the browser process's locale); never passed to Firefox
	chromiumLaunchOptions?: Record<string, unknown>;
}

export const e2eProjects = (desktopChrome: Record<string, unknown>, options: E2eProjectOptions = {}): E2eProject[] => {
	const chromiumUse = { ...desktopChrome, ...(options.chromiumLaunchOptions ? { launchOptions: options.chromiumLaunchOptions } : {}) };
	const projects: E2eProject[] = [
		{ name: 'chromium', use: { ...chromiumUse }, testIgnore: [serialSpecPattern, firefoxSpecPattern] },
		{ name: 'chromium-serial', use: { ...chromiumUse }, testMatch: serialSpecPattern, workers: 1, fullyParallel: false, dependencies: ['chromium'] },
	];
	if (options.env?.NOTESTEAD_FIREFOX === '1') projects.push({ name: 'firefox-smoke', use: { ...(options.desktopFirefox ?? {}) }, testMatch: firefoxSpecPattern });
	return projects;
};

export interface BrowserGate {
	// Playwright's Firefox runs in this run
	firefox: boolean;
	// one line for the log and browsers.json, without the version (globalSetup adds it): `Firefox: on` or `Firefox: off (<why>)`
	line: string;
	// why Firefox is off, when it was named in NOTESTEAD_FIREFOX_OFF_REASON
	reason?: string;
	// the run must not start: a message naming what to set
	failure?: string;
}

export const browserGate = (env: NodeJS.ProcessEnv, firefoxExecutableExists: boolean): BrowserGate => {
	const ci = !!env.CI;
	const value = env.NOTESTEAD_FIREFOX;
	const reason = (env.NOTESTEAD_FIREFOX_OFF_REASON ?? '').trim();
	if (value === '1') {
		if (firefoxExecutableExists) return { firefox: true, line: 'Firefox: on' };
		return {
			firefox: false,
			line: 'Firefox: off',
			failure: 'NOTESTEAD_FIREFOX=1 but Playwright\'s Firefox executable is not installed. The run never falls back to another Firefox and never downloads one: '
				+ 'install it with `corepack yarn playwright install firefox` (CI: `--with-deps firefox`), or leave NOTESTEAD_FIREFOX unset.',
		};
	}
	if (value === '0') {
		if (ci && reason === '') return { firefox: false, line: 'Firefox: off', failure: 'NOTESTEAD_FIREFOX=0 in CI needs NOTESTEAD_FIREFOX_OFF_REASON: an off browser needs a recorded reason.' };
		return { firefox: false, line: `Firefox: off (${reason === '' ? 'NOTESTEAD_FIREFOX=0' : reason})`, ...(reason === '' ? {} : { reason }) };
	}
	if (value !== undefined && value !== '') return { firefox: false, line: 'Firefox: off', failure: `NOTESTEAD_FIREFOX is ${JSON.stringify(value)}: it must be 1 (run the Firefox smoke) or 0 (with NOTESTEAD_FIREFOX_OFF_REASON in CI).` };
	if (ci) return { firefox: false, line: 'Firefox: off', failure: 'NOTESTEAD_FIREFOX is unset in CI: set it to 1, or to 0 together with NOTESTEAD_FIREFOX_OFF_REASON.' };
	return { firefox: false, line: 'Firefox: off (NOTESTEAD_FIREFOX unset)' };
};
