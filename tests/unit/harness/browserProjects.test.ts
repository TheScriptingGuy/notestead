// M2-AC18-04 (docs/test-plans/M2-S7.md D5): the Firefox project is configuration, not a skip. `e2eProjects` has `firefox-smoke` only with
// NOTESTEAD_FIREFOX=1; the Chromium projects ignore the Firefox specs and carry the Chromium launch options, Firefox's project carries
// none of them; `browserGate` decides, per environment, whether the run's browser set is acceptable and says so in one line.
import { describe, expect, test } from '@jest/globals';
import { browserGate, e2eProjects, firefoxSpecPattern, serialSpecPattern } from '../../e2e/support/projects.ts';

const chrome = { browserName: 'chromium', viewport: { width: 1280, height: 720 } };
const firefox = { browserName: 'firefox', viewport: { width: 1280, height: 720 } };
const chromiumLaunchOptions = { executablePath: '/cache/chromium-1228/chrome-linux/chrome', env: { LC_ALL: 'en_GB.UTF-8' } };
const projects = (env: NodeJS.ProcessEnv): ReturnType<typeof e2eProjects> => e2eProjects(chrome, { env, desktopFirefox: firefox, chromiumLaunchOptions });
const named = (list: ReturnType<typeof e2eProjects>, name: string): ReturnType<typeof e2eProjects>[number] => {
	const p = list.find(x => x.name === name);
	if (!p) throw new Error(`no project ${name} in ${list.map(x => x.name).join(', ')}`);
	return p;
};

describe('browser projects and gate (M2-AC18-04)', () => {
	describe('e2eProjects', () => {
		test('bp-01 without NOTESTEAD_FIREFOX the projects are chromium and chromium-serial: the Firefox specs are not collected at all', () => {
			expect(projects({}).map(p => p.name)).toEqual(['chromium', 'chromium-serial']);
			expect(projects({ NOTESTEAD_FIREFOX: '0' }).map(p => p.name)).toEqual(['chromium', 'chromium-serial']);
		});

		test('bp-02 with NOTESTEAD_FIREFOX=1 there is a firefox-smoke project that matches only *.firefox.spec.ts and depends on nothing', () => {
			const list = projects({ NOTESTEAD_FIREFOX: '1' });
			expect(list.map(p => p.name)).toEqual(['chromium', 'chromium-serial', 'firefox-smoke']);
			const ff = named(list, 'firefox-smoke');
			expect(firefoxSpecPattern).toBe('**/*.firefox.spec.ts');
			expect(ff.testMatch).toBe(firefoxSpecPattern);
			expect(ff.dependencies ?? []).toEqual([]);
			expect(ff.use).toMatchObject({ browserName: 'firefox' });
		});

		test('bp-03 NEG: the Chromium projects do not collect the Firefox specs', () => {
			const list = projects({ NOTESTEAD_FIREFOX: '1' });
			expect([named(list, 'chromium').testIgnore].flat()).toEqual(expect.arrayContaining([serialSpecPattern, firefoxSpecPattern]));
			expect(named(list, 'chromium-serial').testMatch).toBe(serialSpecPattern);
			expect(named(list, 'chromium-serial').dependencies).toEqual(['chromium']);
		});

		test('bp-04 both Chromium projects carry the Chromium launch options, and Firefox\'s project carries no executablePath and none of them', () => {
			const list = projects({ NOTESTEAD_FIREFOX: '1' });
			for (const name of ['chromium', 'chromium-serial']) expect(named(list, name).use).toMatchObject({ browserName: 'chromium', launchOptions: chromiumLaunchOptions });
			const ff = named(list, 'firefox-smoke').use as { launchOptions?: Record<string, unknown> };
			expect(ff.launchOptions?.executablePath).toBeUndefined();
			expect(JSON.stringify(ff)).not.toContain('chromium-1228');
		});

		test('bp-05 the call without options is unchanged for Chromium: two projects, no launch options of their own', () => {
			expect(e2eProjects(chrome).map(p => p.name)).toEqual(['chromium', 'chromium-serial']);
		});
	});

	describe('browserGate', () => {
		test('bg-01 locally with the variable unset: Firefox off, the run goes on, and the line says why', () => {
			const g = browserGate({}, false);
			expect(g.failure).toBeUndefined();
			expect(g.firefox).toBe(false);
			expect(g.line).toBe('Firefox: off (NOTESTEAD_FIREFOX unset)');
		});

		test('bg-02 NEG: in CI with the variable unset the run fails', () => {
			const g = browserGate({ CI: 'true' }, true);
			expect(g.failure).toMatch(/NOTESTEAD_FIREFOX/);
			expect(g.failure).toMatch(/unset|not set/);
		});

		test('bg-03 NEG: in CI with 0 and no reason (or an empty one) the run fails', () => {
			expect(browserGate({ CI: 'true', NOTESTEAD_FIREFOX: '0' }, false).failure).toMatch(/NOTESTEAD_FIREFOX_OFF_REASON/);
			expect(browserGate({ CI: 'true', NOTESTEAD_FIREFOX: '0', NOTESTEAD_FIREFOX_OFF_REASON: '  ' }, false).failure).toMatch(/NOTESTEAD_FIREFOX_OFF_REASON/);
		});

		test('bg-04 in CI with 0 and a reason Firefox is off, and the reason is printed and returned', () => {
			const g = browserGate({ CI: 'true', NOTESTEAD_FIREFOX: '0', NOTESTEAD_FIREFOX_OFF_REASON: 'no Firefox build for this runner' }, false);
			expect(g.failure).toBeUndefined();
			expect(g.firefox).toBe(false);
			expect(g.reason).toBe('no Firefox build for this runner');
			expect(g.line).toBe('Firefox: off (no Firefox build for this runner)');
		});

		test('bg-05 NEG: NOTESTEAD_FIREFOX=1 with Playwright\'s Firefox not installed fails, naming the missing executable, locally and in CI', () => {
			for (const env of [{ NOTESTEAD_FIREFOX: '1' }, { CI: 'true', NOTESTEAD_FIREFOX: '1' }]) {
				const g = browserGate(env, false);
				expect(g.failure).toMatch(/Firefox executable/);
				expect(g.failure).toMatch(/never falls back|no fallback|not downloaded/);
				expect(g.firefox).toBe(false);
			}
		});

		test('bg-06 NOTESTEAD_FIREFOX=1 with Firefox present: on', () => {
			for (const env of [{ NOTESTEAD_FIREFOX: '1' }, { CI: 'true', NOTESTEAD_FIREFOX: '1' }]) {
				const g = browserGate(env, true);
				expect(g.failure).toBeUndefined();
				expect(g.firefox).toBe(true);
				expect(g.line).toBe('Firefox: on');
			}
		});

		test('bg-07 locally with NOTESTEAD_FIREFOX=0 Firefox is off, with no failure and no reason needed', () => {
			const g = browserGate({ NOTESTEAD_FIREFOX: '0' }, false);
			expect(g.failure).toBeUndefined();
			expect(g.firefox).toBe(false);
			expect(g.line).toBe('Firefox: off (NOTESTEAD_FIREFOX=0)');
		});
	});
});
