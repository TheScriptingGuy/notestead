// M2-AC18-03 (docs/test-plans/M2-S7.md D6' and §Firefox after ADR-0007 A6, rules F1 to F7): .github/workflows/e2e.yml installs
// Playwright's Firefox in its own step and runs the Firefox smoke as a NON-GATING characterisation: the gated E2E steps run Chromium
// only, one `firefox-characterisation` step (continue-on-error, its own results directory) runs the smoke, and a report step writes
// the record. Each rule is proven first on small inline workflows (positive and negative controls), then applied to the file.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { jobsOf } from '../support/browserGate.mts';
import { firefoxFindings } from '../support/firefoxGate.mts';
import { repoRoot } from '../support/repo.mts';

const e2e = (): string => readFileSync(join(repoRoot, '.github', 'workflows', 'e2e.yml'), 'utf8');

const wf = (steps: string, jobTimeout = 180): string => `on: push\njobs:\n  test:\n    runs-on: ubuntu-24.04\n    timeout-minutes: ${jobTimeout}\n    steps:\n${steps}`;
const guard = '      - id: apt-sources\n        run: sudo rm -f /etc/apt/sources.list.d/microsoft-prod.list\n';
const chromium = '      - id: browser\n        run: corepack yarn playwright install --with-deps chromium\n';
const firefox = (extra = '', run = 'corepack yarn playwright install --with-deps firefox', id = 'firefox'): string => `      - id: ${id}\n        run: ${run}\n${extra}`;
const setup = "!cancelled() && steps.setup.outcome == 'success' && steps.bundle-check.outcome == 'success' && steps.podman.outcome == 'success'";
const gatedIf = `\${{ ${setup} && steps.browser.outcome == 'success' }}`;
const gatedEnv = "          NOTESTEAD_FIREFOX: '0'\n          NOTESTEAD_FIREFOX_OFF_REASON: 'M2-AC18 Firefox is a non-gating characterisation (ADR-0007 A6)'\n";
const gated = (env = gatedEnv, cond = gatedIf, run = 'corepack yarn playwright test'): string => `      - id: e2e\n        if: ${cond}\n        timeout-minutes: 60\n        env:\n${env}        run: ${run}\n`;
const charIf = `\${{ ${setup} && steps.firefox.outcome == 'success' }}`;
const charStep = (o: { id?: string; run?: string; env?: string; coe?: boolean; timeout?: boolean; cond?: string } = {}): string => `${[
	`      - id: ${o.id ?? 'firefox-characterisation'}`,
	`        if: ${o.cond ?? charIf}`,
	...(o.coe === false ? [] : ['        continue-on-error: true']),
	...(o.timeout === false ? [] : ['        timeout-minutes: 25']),
	'        env:',
	(o.env ?? "          NOTESTEAD_FIREFOX: '1'\n          NOTESTEAD_E2E_OUT: test-results/e2e-firefox\n").replace(/\n$/, ''),
	`        run: ${o.run ?? 'corepack yarn playwright test --project firefox-smoke'}`,
].join('\n')}\n`;
const gate = '      - id: gate\n        if: always()\n        run: node tests/harness/upload-gate.ts\n';
const reportRun = 'node tests/harness/tools/firefox-characterisation.ts --runner "${{ matrix.runner }}" --install "${{ steps.firefox.outcome }}" --step "${{ steps.firefox-characterisation.outcome }}" --junit test-results/e2e-firefox/junit.xml --browsers test-results/e2e-firefox/browsers.json --out test-results/e2e/firefox-characterisation.json >> "$GITHUB_STEP_SUMMARY"';
const report = (o: { cond?: string; coe?: boolean; run?: string } = {}): string => `      - id: ff-record\n        if: ${o.cond ?? 'always()'}\n${o.coe === false ? '' : '        continue-on-error: true\n'}        run: ${o.run ?? reportRun}\n`;
const upload = '      - uses: actions/upload-artifact@v7\n        with:\n          name: x\n          path: test-results/\n';
const contract = (cond = `\${{ ${setup} && steps.browser.outcome == 'success' }}`, env = ''): string => `      - id: contract\n        if: ${cond}\n        timeout-minutes: 75\n${env ? `        env:\n${env}` : ''}        run: corepack yarn test:contract\n`;
const good = (): string => wf(guard + chromium + firefox() + contract() + gated() + charStep() + gate + report() + upload);
const isRunnerSource = (finding: string): boolean => finding.startsWith('F6:') && finding.includes('--runner takes its value from');
const findings = (yaml: string): string[] => firefoxFindings(jobsOf(yaml));
const has = (yaml: string, rule: string, pattern: RegExp): boolean => findings(yaml).some(f => f.startsWith(`${rule}:`) && pattern.test(f));

describe('M2-AC18-03 the checker on inline workflows', () => {
	it('M2-AC18-03-00 positive control: the characterisation layout passes every rule', () => {
		assert.deepEqual(findings(good()), []);
	});

	it('M2-AC18-03-01 F1 NEG: no Firefox step, two, no id, continue-on-error, || true, no --with-deps, another browser, npx, wrong order', () => {
		assert.ok(has(wf(guard + chromium + gated() + charStep() + gate + report() + upload), 'F1', /exactly one/));
		assert.ok(has(wf(guard + chromium + firefox() + firefox('', 'corepack yarn playwright install --with-deps firefox', 'f2') + gated() + charStep() + gate + report() + upload), 'F1', /exactly one/));
		const base = (ff: string): string => wf(guard + chromium + ff + gated() + charStep() + gate + report() + upload);
		assert.ok(has(base('      - run: corepack yarn playwright install --with-deps firefox\n'), 'F1', /needs an id/));
		assert.ok(has(base(firefox('        continue-on-error: true\n')), 'F1', /fail visibly/));
		assert.ok(has(base(firefox('', 'corepack yarn playwright install --with-deps firefox || true')), 'F1', /fail visibly/));
		assert.ok(has(base(firefox('', 'corepack yarn playwright install firefox')), 'F1', /--with-deps/));
		assert.ok(has(base(firefox('', 'corepack yarn playwright install --with-deps firefox chromium')), 'F1', /Firefox only/));
		assert.ok(has(base(firefox('', 'npx playwright install --with-deps firefox')), 'F1', /pinned Playwright/));
		assert.ok(has(wf(guard + firefox() + chromium + gated() + charStep() + gate + report() + upload), 'F1', /after the Chromium install/));
		assert.ok(has(wf(chromium + firefox() + guard + gated() + charStep() + gate + report() + upload), 'F1', /after the apt-source step/));
		assert.ok(has(wf(`${guard}      - id: browser\n        run: corepack yarn playwright install --with-deps chromium firefox\n${firefox()}${gated()}${charStep()}${gate}${report()}${upload}`), 'F1', /Chromium only/));
	});

	it('M2-AC18-03-02 F2 NEG: the gated E2E step with NOTESTEAD_FIREFOX 1, without the A6 reason, depending on the Firefox step, with continue-on-error or NOTESTEAD_E2E_OUT is flagged', () => {
		const withGated = (g: string): string => wf(guard + chromium + firefox() + contract() + g + charStep() + gate + report() + upload);
		assert.ok(has(withGated(gated("          NOTESTEAD_FIREFOX: '1'\n          NOTESTEAD_FIREFOX_OFF_REASON: 'ADR-0007 A6'\n")), 'F2', /must set NOTESTEAD_FIREFOX to '0'/));
		assert.ok(has(withGated(gated('          OTHER: x\n')), 'F2', /must set NOTESTEAD_FIREFOX to '0'/));
		assert.ok(has(withGated(gated("          NOTESTEAD_FIREFOX: '0'\n")), 'F2', /OFF_REASON/));
		assert.ok(has(withGated(gated("          NOTESTEAD_FIREFOX: '0'\n          NOTESTEAD_FIREFOX_OFF_REASON: 'no build'\n")), 'F2', /ADR-0007 A6/));
		assert.ok(has(withGated(gated(gatedEnv, `\${{ ${setup} && steps.firefox.outcome == 'success' }}`)), 'F2', /must not depend on the Firefox install step/));
		assert.ok(has(withGated(gated(gatedEnv).replace('        run:', '        continue-on-error: true\n        run:')), 'F2', /continue-on-error/));
		assert.ok(has(withGated(gated(`${gatedEnv}          NOTESTEAD_E2E_OUT: test-results/e2e-firefox\n`)), 'F2', /NOTESTEAD_E2E_OUT/));
	});

	it('M2-AC18-03-03 F2/F3 NEG: CC-1\'s layout (NOTESTEAD_FIREFOX 1 on the gated step, no characterisation step) is flagged by both', () => {
		const cc1 = wf(guard + chromium + firefox() + contract() + gated("          NOTESTEAD_FIREFOX: '1'\n", `\${{ ${setup} && steps.browser.outcome == 'success' && steps.firefox.outcome == 'success' }}`) + gate);
		assert.ok(has(cc1, 'F2', /must set NOTESTEAD_FIREFOX to '0'/));
		assert.ok(has(cc1, 'F3', /exactly one step with id firefox-characterisation, found 0/));
	});

	it('M2-AC18-03-04 F3 NEG: the characterisation step with the wrong project, env, continue-on-error, timeout or if: is flagged', () => {
		const withChar = (c: string): string => wf(guard + chromium + firefox() + gated() + c + gate + report() + upload);
		assert.ok(has(withChar(charStep({ run: 'corepack yarn playwright test' })), 'F3', /--project firefox-smoke/));
		assert.ok(has(withChar(charStep({ run: 'corepack yarn playwright test --project firefox-smoke --project chromium' })), 'F3', /no other project/));
		assert.ok(has(withChar(charStep({ env: "          NOTESTEAD_FIREFOX: '0'\n          NOTESTEAD_E2E_OUT: test-results/e2e-firefox\n" })), 'F3', /NOTESTEAD_FIREFOX must be '1'/));
		assert.ok(has(withChar(charStep({ env: "          NOTESTEAD_FIREFOX: '1'\n" })), 'F3', /NOTESTEAD_E2E_OUT must be/));
		assert.ok(has(withChar(charStep({ env: "          NOTESTEAD_FIREFOX: '1'\n          NOTESTEAD_E2E_OUT: test-results/e2e\n" })), 'F3', /NOTESTEAD_E2E_OUT must be/));
		assert.ok(has(withChar(charStep({ coe: false })), 'F3', /continue-on-error: true/));
		assert.ok(has(withChar(charStep({ timeout: false })), 'F3', /timeout-minutes/));
		assert.ok(has(withChar(charStep({ cond: `\${{ ${setup} }}` })), 'F3', /lacks the top-level && term for firefox/));
		assert.ok(has(withChar(charStep({ cond: "${{ !cancelled() && steps.setup.outcome == 'success' && steps.bundle-check.outcome == 'success' && steps.firefox.outcome == 'success' }}" })), 'F3', /podman/));
		assert.ok(has(withChar(charStep({ cond: `\${{ ${setup} && steps.firefox.outcome == 'success' || always() }}` })), 'F3', /top-level && terms/));
		assert.ok(has(wf(guard + chromium + firefox() + gated() + charStep({ id: 'other' }) + gate + report() + upload), 'F3', /found 0/));
	});

	it('M2-AC18-03-05 F4 NEG: the characterisation step before a gated E2E step or after the upload gate is flagged', () => {
		assert.ok(has(wf(guard + chromium + firefox() + charStep() + gated() + gate + report() + upload), 'F4', /after every gated E2E step/));
		assert.ok(has(wf(guard + chromium + firefox() + gated() + gate + charStep() + report() + upload), 'F4', /before the upload gate/));
	});

	it('M2-AC18-03-06 F5 NEG: another test step with continue-on-error is flagged (the contract step, a second E2E step)', () => {
		assert.ok(has(wf(guard + chromium + firefox() + contract().replace('        run:', '        continue-on-error: true\n        run:') + gated() + charStep() + gate + report() + upload), 'F5', /contract/));
		assert.ok(has(wf(guard + chromium + firefox() + gated(gatedEnv).replace('        run:', '        continue-on-error: true\n        run:') + charStep() + gate + report() + upload), 'F5', /e2e/));
	});

	it('M2-AC18-03-07 F6 NEG: a missing report step, a conditional one, one that blocks, one before the gate or after the upload, or one without the outcomes is flagged', () => {
		const withReport = (r: string, tail = upload): string => wf(guard + chromium + firefox() + gated() + charStep() + gate + r + tail);
		assert.ok(has(withReport(''), 'F6', /found 0/));
		assert.ok(has(withReport(report({ cond: "${{ steps.gate.outcome == 'success' }}" })), 'F6', /must be always/));
		assert.ok(has(withReport(report({ cond: '${{ always() && steps.gate.outcome == \'success\' }}' })), 'F6', /must be always/));
		assert.ok(has(withReport(report({ coe: false })), 'F6', /continue-on-error: true/));
		assert.ok(has(wf(guard + chromium + firefox() + gated() + charStep() + report() + gate + upload), 'F6', /after the upload gate/));
		assert.ok(has(wf(guard + chromium + firefox() + gated() + charStep() + gate + upload + report()), 'F6', /before the upload step/));
		assert.ok(has(withReport(report({ run: reportRun.replace('--install "${{ steps.firefox.outcome }}"', '') })), 'F6', /steps\.firefox\.outcome/));
		assert.ok(has(withReport(report({ run: reportRun.replace('--runner "${{ matrix.runner }}"', '') })), 'F6', /matrix\.runner/));
		assert.ok(has(withReport(report({ run: reportRun.replace(' >> "$GITHUB_STEP_SUMMARY"', '') })), 'F6', /GITHUB_STEP_SUMMARY/));
		assert.ok(has(withReport(report({ run: reportRun.replace('test-results/e2e/firefox-characterisation.json', 'x.json') })), 'F6', /--out/));
	});

	it('M2-AC18-03-08 F6 positive control: the outcomes may come through env: instead of the command line', () => {
		const viaEnv = '      - id: ff-record\n        if: always()\n        continue-on-error: true\n        env:\n          INSTALL: ${{ steps.firefox.outcome }}\n          STEP: ${{ steps.firefox-characterisation.outcome }}\n          RUNNER: ${{ matrix.runner }}\n        run: node tests/harness/tools/firefox-characterisation.ts --runner "$RUNNER" --install "$INSTALL" --step "$STEP" --out test-results/e2e/firefox-characterisation.json >> "$GITHUB_STEP_SUMMARY"\n';
		assert.deepEqual(findings(wf(guard + chromium + firefox() + contract() + gated() + charStep() + gate + viaEnv + upload)), []);
	});

	it('M2-AC18-03-09 F7 NEG: a contract step that depends on Firefox or sets NOTESTEAD_FIREFOX or NST_SELFTEST_OUT, and a step that sets NOTESTEAD_CHROMIUM, are flagged', () => {
		const withContract = (c: string): string => wf(guard + chromium + firefox() + c + gated() + charStep() + gate + report() + upload);
		assert.ok(has(withContract(contract(charIf)), 'F7', /does not depend on Firefox/));
		assert.ok(has(withContract(contract(undefined, "          NOTESTEAD_FIREFOX: '0'\n")), 'F7', /NOTESTEAD_FIREFOX/));
		assert.ok(has(withContract(contract(undefined, '          NST_SELFTEST_OUT: x\n')), 'F7', /NST_SELFTEST_OUT/));
		assert.ok(has(wf(guard + chromium + firefox() + gated(`${gatedEnv}          NOTESTEAD_CHROMIUM: /usr/bin/chromium\n`) + charStep() + gate + report() + upload), 'F7', /NOTESTEAD_CHROMIUM/));
	});
});

describe('M2-AC18-03 RU-19 and RU-20 on inline workflows', () => {
	const withReport = (run: string, env = ''): string => wf(`${guard + chromium + firefox() + contract() + gated() + charStep() + gate}      - id: ff-record\n        if: always()\n        continue-on-error: true\n${env ? `        env:\n${env}` : ''}        run: ${run}\n${upload}`);
	const tail = '--install "${{ steps.firefox.outcome }}" --step "${{ steps.firefox-characterisation.outcome }}" --out test-results/e2e/firefox-characterisation.json >> "$GITHUB_STEP_SUMMARY"';
	const tool = 'node tests/harness/tools/firefox-characterisation.ts';
	const matrixEnv = '          RUNNER_NAME: ${{ matrix.runner }}\n';

	it('M2-AC18-03-11 F6 runner source NEG: --runner from RUNNER_NAME (today\'s step), from a GITHUB_ variable or from env.RUNNER_NAME is flagged', () => {
		assert.ok(has(withReport(`${tool} --runner "$RUNNER_NAME" ${tail}`, matrixEnv), 'F6', /--runner takes its value from RUNNER_NAME/));
		assert.ok(has(withReport(`${tool} --runner "\${GITHUB_JOB}" ${tail}`, '          GITHUB_JOB: ${{ matrix.runner }}\n'), 'F6', /GITHUB_JOB/));
		assert.ok(has(withReport(`${tool} --runner "\${{ env.RUNNER_ARCH }}" ${tail}`, '          RUNNER_ARCH: ${{ matrix.runner }}\n'), 'F6', /RUNNER_ARCH/));
	});

	it('M2-AC18-03-12 F6 runner source positive controls: NOTESTEAD_RUNNER from the matrix, and the matrix expression inline, pass', () => {
		assert.deepEqual(findings(withReport(`${tool} --runner "$NOTESTEAD_RUNNER" ${tail}`, '          NOTESTEAD_RUNNER: ${{ matrix.runner }}\n')), []);
		assert.deepEqual(findings(withReport(`${tool} --runner "\${{ matrix.runner }}" ${tail}`)), []);
	});

	it('M2-AC18-03-13 F8 job timeout NEG: a job timeout below the ceilings plus 20 (75 + 60 + 25 + 20 = 180) is flagged, with the numbers', () => {
		const steps = guard + chromium + firefox() + contract() + gated() + charStep() + gate + report() + upload;
		assert.ok(has(wf(steps, 150), 'F8', /timeout-minutes 150 is below the step ceilings 75 \+ 60 \+ 25 = 160 plus 20 = 180/));
		assert.ok(has(wf(steps, 179), 'F8', /179/));
	});

	it('M2-AC18-03-14 F8 positive controls: exactly 180 and more pass; a missing step ceiling or a missing job timeout is flagged', () => {
		const steps = guard + chromium + firefox() + contract() + gated() + charStep() + gate + report() + upload;
		assert.deepEqual(findings(wf(steps, 180)), []);
		assert.deepEqual(findings(wf(steps, 240)), []);
		assert.ok(has(wf(guard + chromium + firefox() + contract().replace('        timeout-minutes: 75\n', '') + gated() + charStep() + gate + report() + upload), 'F8', /contract.*needs a numeric timeout-minutes/));
		assert.ok(has(wf(guard + chromium + firefox() + contract() + gated().replace('        timeout-minutes: 60\n', '') + charStep() + gate + report() + upload), 'F8', /e2e.*needs a numeric timeout-minutes/));
		assert.ok(has(wf(guard + chromium + firefox() + contract() + gated() + charStep({ timeout: false }) + gate + report() + upload), 'F8', /firefox-characterisation.*needs a numeric timeout-minutes/));
		assert.ok(has(wf(steps).replace('    timeout-minutes: 180\n', ''), 'F8', /needs a numeric job timeout-minutes/));
	});
});

describe('M2-AC18-03 .github/workflows/e2e.yml', () => {
	it('M2-AC18-03-10 the test job has the Firefox install step, a gated Chromium-only E2E step, the non-gating characterisation step and its report step (D6\')', () => {
		const jobs = jobsOf(e2e());
		assert.ok(jobs.some(j => j.steps.some(s => /\bplaywright\s+test\b/.test(s.run ?? ''))), 'e2e.yml has an E2E-layer step');
		// F6's runner source and F8 have their own cases below (RU-19, RU-20), so each can be told apart in a failing run
		assert.deepEqual(firefoxFindings(jobs).filter(f => !isRunnerSource(f) && !f.startsWith('F8:')), []);
	});

	it('M2-AC18-03-15 the report step passes the runner label, not a RUNNER_* or GITHUB_* variable (RU-19: the record said "GitHub Actions 1000001044")', () => {
		assert.deepEqual(firefoxFindings(jobsOf(e2e())).filter(isRunnerSource), []);
	});

	it('M2-AC18-03-16 the test job\'s timeout-minutes covers the contract, gated E2E and characterisation ceilings plus 20 (F8, RU-20)', () => {
		assert.deepEqual(firefoxFindings(jobsOf(e2e())).filter(f => f.startsWith('F8:')), []);
	});
});
