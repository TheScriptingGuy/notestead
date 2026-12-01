// M2-AC18-03 (docs/test-plans/M2-S7.md D6): .github/workflows/e2e.yml installs Playwright's Firefox in its own step, on every
// runner of the `test` matrix, and the E2E step runs the Firefox smoke only when that install succeeded (or records why Firefox is
// off on a runner). Each rule is proven first on small inline workflows (positive and negative controls), then applied to the file.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { jobsOf } from '../support/browserGate.mts';
import { firefoxFindings } from '../support/firefoxGate.mts';
import { repoRoot } from '../support/repo.mts';

const e2e = (): string => readFileSync(join(repoRoot, '.github', 'workflows', 'e2e.yml'), 'utf8');

const wf = (steps: string): string => `on: push\njobs:\n  test:\n    runs-on: ubuntu-24.04\n    steps:\n${steps}`;
const guard = '      - id: apt-sources\n        run: sudo rm -f /etc/apt/sources.list.d/microsoft-prod.list\n';
const chromium = '      - id: browser\n        run: corepack yarn playwright install --with-deps chromium\n';
const firefox = (extra = '', run = 'corepack yarn playwright install --with-deps firefox', id = 'firefox'): string => `      - id: ${id}\n        run: ${run}\n${extra}`;
const ffOk = "${{ !cancelled() && steps.browser.outcome == 'success' && steps.firefox.outcome == 'success' }}";
const e2eStep = (env = "          NOTESTEAD_FIREFOX: '1'\n", cond = ffOk): string => `      - id: e2e\n        if: ${cond}\n        env:\n${env}        run: corepack yarn playwright test\n`;
const contract = (cond = "${{ !cancelled() && steps.browser.outcome == 'success' }}"): string => `      - id: contract\n        if: ${cond}\n        run: corepack yarn test:contract\n`;
const good = (): string => wf(guard + chromium + firefox() + contract() + e2eStep());

describe('M2-AC18-03 the checker on inline workflows', () => {
	it('M2-AC18-03-00 positive controls: a Firefox step after the guard and Chromium, an E2E step with NOTESTEAD_FIREFOX 1 gated on it', () => {
		assert.deepEqual(firefoxFindings(jobsOf(good())), []);
	});

	it('M2-AC18-03-01 positive control: an expression that yields 1 or 0 passes when it has a reason and the gate, and a literal 0 passes with a reason', () => {
		const expr = "          NOTESTEAD_FIREFOX: ${{ matrix.runner == 'ubuntu-26.04' && '1' || '0' }}\n          NOTESTEAD_FIREFOX_OFF_REASON: Playwright has no Firefox build for this runner\n";
		assert.deepEqual(firefoxFindings(jobsOf(wf(guard + chromium + firefox() + e2eStep(expr)))), []);
		const off = "          NOTESTEAD_FIREFOX: '0'\n          NOTESTEAD_FIREFOX_OFF_REASON: no Firefox build for linux arm64\n";
		assert.deepEqual(firefoxFindings(jobsOf(wf(guard + chromium + firefox() + e2eStep(off, '${{ !cancelled() && steps.browser.outcome == \'success\' }}')))), []);
	});

	it('M2-AC18-03-02 NEG: no Firefox step, or two, is flagged', () => {
		assert.ok(firefoxFindings(jobsOf(wf(guard + chromium + e2eStep()))).some(f => /exactly one/.test(f)));
		assert.ok(firefoxFindings(jobsOf(wf(guard + chromium + firefox() + firefox('', 'corepack yarn playwright install --with-deps firefox', 'firefox2') + e2eStep()))).some(f => /exactly one/.test(f)));
	});

	it('M2-AC18-03-03 NEG: a Firefox step without an id, with continue-on-error, with || true, without --with-deps, or with another browser is flagged', () => {
		assert.ok(firefoxFindings(jobsOf(wf(`${guard}${chromium}      - run: corepack yarn playwright install --with-deps firefox\n${e2eStep()}`))).some(f => /needs an id/.test(f)));
		assert.ok(firefoxFindings(jobsOf(wf(guard + chromium + firefox('        continue-on-error: true\n') + e2eStep()))).some(f => /fail visibly/.test(f)));
		assert.ok(firefoxFindings(jobsOf(wf(guard + chromium + firefox('', 'corepack yarn playwright install --with-deps firefox || true') + e2eStep()))).some(f => /fail visibly/.test(f)));
		assert.ok(firefoxFindings(jobsOf(wf(guard + chromium + firefox('', 'corepack yarn playwright install firefox') + e2eStep()))).some(f => /--with-deps/.test(f)));
		assert.ok(firefoxFindings(jobsOf(wf(guard + chromium + firefox('', 'corepack yarn playwright install --with-deps firefox chromium') + e2eStep()))).some(f => /Firefox only/.test(f)));
		assert.ok(firefoxFindings(jobsOf(wf(guard + chromium + firefox('', 'npx playwright install --with-deps firefox') + e2eStep()))).some(f => /pinned Playwright/.test(f)));
	});

	it('M2-AC18-03-04 NEG: a Firefox step before the Chromium step or before the apt-source step is flagged', () => {
		assert.ok(firefoxFindings(jobsOf(wf(guard + firefox() + chromium + e2eStep()))).some(f => /after the Chromium install/.test(f)));
		assert.ok(firefoxFindings(jobsOf(wf(chromium + firefox() + guard + e2eStep()))).some(f => /after the apt-source step/.test(f)));
	});

	it('M2-AC18-03-05 NEG: a Chromium step that also installs Firefox is flagged', () => {
		const both = '      - id: browser\n        run: corepack yarn playwright install --with-deps chromium firefox\n';
		assert.ok(firefoxFindings(jobsOf(wf(guard + both + firefox() + e2eStep()))).some(f => /Chromium only/.test(f)));
	});

	it('M2-AC18-03-06 NEG: an E2E step without NOTESTEAD_FIREFOX, with another value, or a 0 without a reason is flagged', () => {
		assert.ok(firefoxFindings(jobsOf(wf(guard + chromium + firefox() + e2eStep('          OTHER: x\n')))).some(f => /must set NOTESTEAD_FIREFOX/.test(f)));
		assert.ok(firefoxFindings(jobsOf(wf(guard + chromium + firefox() + e2eStep("          NOTESTEAD_FIREFOX: 'yes'\n")))).some(f => /not '1' or '0'/.test(f)));
		assert.ok(firefoxFindings(jobsOf(wf(guard + chromium + firefox() + e2eStep("          NOTESTEAD_FIREFOX: '0'\n", "${{ !cancelled() && steps.browser.outcome == 'success' }}")))).some(f => /OFF_REASON/.test(f)));
		const exprNoReason = "          NOTESTEAD_FIREFOX: ${{ matrix.x && '1' || '0' }}\n";
		assert.ok(firefoxFindings(jobsOf(wf(guard + chromium + firefox() + e2eStep(exprNoReason)))).some(f => /OFF_REASON/.test(f)));
	});

	it('M2-AC18-03-07 NEG: NOTESTEAD_FIREFOX 1 without the Firefox outcome as a top-level && term (absent, under ||, another step) is flagged', () => {
		assert.ok(firefoxFindings(jobsOf(wf(guard + chromium + firefox() + e2eStep(undefined, "${{ !cancelled() && steps.browser.outcome == 'success' }}")))).some(f => /does not require steps\.firefox\.outcome/.test(f)));
		assert.ok(firefoxFindings(jobsOf(wf(guard + chromium + firefox() + e2eStep(undefined, "${{ steps.firefox.outcome == 'success' || always() }}")))).some(f => /does not require steps\.firefox\.outcome/.test(f)));
		assert.ok(firefoxFindings(jobsOf(wf(guard + chromium + firefox() + e2eStep(undefined, "${{ steps.browser.outcome == 'success' }}")))).some(f => /does not require steps\.firefox\.outcome/.test(f)));
		assert.ok(firefoxFindings(jobsOf(wf(`${guard}${chromium}${firefox()}      - id: e2e\n        env:\n          NOTESTEAD_FIREFOX: '1'\n        run: corepack yarn playwright test\n`))).some(f => /does not require steps\.firefox\.outcome/.test(f)));
	});

	it('M2-AC18-03-08 NEG: a contract step that depends on the Firefox step is flagged', () => {
		assert.ok(firefoxFindings(jobsOf(wf(guard + chromium + firefox() + contract(ffOk) + e2eStep()))).some(f => /contract layer does not depend on Firefox/.test(f)));
	});

	it('M2-AC18-03-09 NEG: a step that sets NOTESTEAD_CHROMIUM is flagged', () => {
		assert.ok(firefoxFindings(jobsOf(wf(guard + chromium + firefox() + e2eStep("          NOTESTEAD_FIREFOX: '1'\n          NOTESTEAD_CHROMIUM: /usr/bin/chromium\n")))).some(f => /NOTESTEAD_CHROMIUM/.test(f)));
	});
});

describe('M2-AC18-03 .github/workflows/e2e.yml', () => {
	it('M2-AC18-03-10 the test job installs Playwright\'s Firefox in its own step and the E2E step runs the Firefox smoke only after it succeeded (D6)', () => {
		const jobs = jobsOf(e2e());
		assert.ok(jobs.some(j => j.steps.some(s => /\bplaywright\s+test\b/.test(s.run ?? ''))), 'e2e.yml has an E2E-layer step');
		assert.deepEqual(firefoxFindings(jobs), []);
	});
});
