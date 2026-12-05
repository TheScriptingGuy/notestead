// Where a Playwright run of the E2E layer writes (docs/test-plans/M2-S7.md D10, M2-AC18-08). The Firefox characterisation is a second
// Playwright run in the same job; with its own directory (NOTESTEAD_E2E_OUT=test-results/e2e-firefox) it cannot overwrite the gated run's
// junit.xml, HTML report, not-run.json, browsers.json, output folder or stack logs. Unset, every path is what it always was. The
// value must be a relative path inside test-results/ without `..`; anything else is refused. Shared by Playwright and Jest (CommonJS):
// no import.meta.
export interface E2ePaths {
	// the directory the run's own files live in
	root: string;
	outputDir: string;
	junit: string;
	htmlReport: string;
	notRun: string;
	browsers: string;
	stack: string;
}

export const e2eOutVariable = 'NOTESTEAD_E2E_OUT';

export const e2ePaths = (env: NodeJS.ProcessEnv): E2ePaths => {
	const raw = env[e2eOutVariable];
	if (raw === undefined || raw === '') {
		return { root: 'test-results/e2e', outputDir: 'test-results/e2e/output', junit: 'test-results/e2e/junit.xml', htmlReport: 'playwright-report', notRun: 'test-results/e2e/not-run.json', browsers: 'test-results/e2e/browsers.json', stack: 'test-results/e2e/stack' };
	}
	const root = raw.replace(/\/+$/, '');
	const segments = root.split('/');
	if (root.startsWith('/') || segments.includes('..') || segments.includes('.') || segments[0] !== 'test-results' || segments.length < 2 || segments.some(s => s === '')) {
		throw new Error(`${e2eOutVariable} must be a relative path inside test-results/ without "..", for example test-results/e2e-firefox (got ${JSON.stringify(raw)})`);
	}
	return { root, outputDir: `${root}/output`, junit: `${root}/junit.xml`, htmlReport: `${root}/playwright-report`, notRun: `${root}/not-run.json`, browsers: `${root}/browsers.json`, stack: `${root}/stack` };
};
