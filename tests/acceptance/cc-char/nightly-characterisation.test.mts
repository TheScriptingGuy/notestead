// CC-CHAR (docs/test-plans/CC-CHAR.md): the @characterisation specs run in the scheduled nightly, in their own `e2e-characterisation` step
// (D1, D2), and the SEARCH-1 Pi campaigns (S1-37-*, tag @pi-campaign) never run with CI set (D3). CC-01 and CC-02 prove rules C1 to C7
// (tests/acceptance/support/nightlyCharacterisation.mts) on small inline workflows, CC-03 applies them to e2e.yml, and CC-04 asks the real
// Playwright config which tests each environment selects.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { jobsOf } from '../support/browserGate.mts';
import { timeoutExemptions } from '../support/characterisationTimeouts.mts';
import { nightlyFindings, outerEnvFindings } from '../support/nightlyCharacterisation.mts';
import { repoRoot } from '../support/repo.mts';

const e2eYaml = (): string => readFileSync(join(repoRoot, '.github', 'workflows', 'e2e.yml'), 'utf8');

const setup = "!cancelled() && steps.setup.outcome == 'success' && steps.bundle-check.outcome == 'success' && steps.podman.outcome == 'success' && steps.browser.outcome == 'success'";
const artifact = '          NOTESTEAD_WEB_ARTIFACT: ${{ runner.temp }}/web-bundle\n';
const firefoxOff = "          NOTESTEAD_FIREFOX: '0'\n          NOTESTEAD_FIREFOX_OFF_REASON: 'M2-AC18 Firefox is a non-gating characterisation (ADR-0007 A6)'\n";
const gated = (extraEnv = ''): string => `      - id: e2e\n        if: \${{ ${setup} }}\n        timeout-minutes: 60\n        env:\n${artifact}${extraEnv}${firefoxOff}        run: corepack yarn playwright test\n`;
const charEnv = `${artifact}          NOTESTEAD_CHARACTERISATION_TESTS: '1'\n          NOTESTEAD_E2E_OUT: test-results/e2e-characterisation\n${firefoxOff}`;
const charStep = (o: { id?: string; cond?: string; env?: string; run?: string; coe?: boolean; timeout?: boolean } = {}): string => `${[
	`      - id: ${o.id ?? 'e2e-characterisation'}`,
	`        if: ${o.cond ?? `\${{ github.event_name == 'schedule' && ${setup} }}`}`,
	...(o.coe ? ['        continue-on-error: true'] : []),
	...(o.timeout === false ? [] : ['        timeout-minutes: 60']),
	'        env:',
	(o.env ?? charEnv).replace(/\n$/, ''),
	`        run: ${o.run ?? 'corepack yarn playwright test --grep @characterisation'}`,
].join('\n')}\n`;
const gate = '      - id: gate\n        if: always()\n        run: node tests/harness/upload-gate.ts\n';
const wf = (steps: string, outer = ''): string => `on:\n  schedule:\n    - cron: '17 3 * * *'\n${outer}jobs:\n  test:\n    runs-on: ubuntu-24.04\n    timeout-minutes: 240\n    steps:\n${steps}`;
const findings = (yaml: string): string[] => [...outerEnvFindings(yaml), ...nightlyFindings(jobsOf(yaml))];
const has = (yaml: string, rule: string, pattern: RegExp): boolean => findings(yaml).some(f => f.startsWith(`${rule}:`) && pattern.test(f));
const good = (): string => wf(gated() + charStep() + gate);

describe('CC-CHAR the nightly characterisation step, on inline workflows', () => {
	it('CC-01 positive controls: the separate schedule-only step passes C1 to C7; a job without the gated e2e step is not checked', () => {
		assert.deepEqual(findings(good()), []);
		assert.deepEqual(findings(wf(gated("          NOTESTEAD_CHARACTERISATION_TESTS: '0'\n") + charStep() + gate)), [], "the gated step may say '0' explicitly");
		assert.deepEqual(findings(wf(gated() + charStep({ run: '|\n          corepack yarn playwright test --grep @characterisation' }) + gate)), [], 'a block scalar with the one command passes');
		assert.deepEqual(findings('on: push\njobs:\n  lint:\n    runs-on: ubuntu-24.04\n    steps:\n      - run: corepack yarn lint\n'), []);
	});

	it('CC-02 negative controls: each rule names its own failure', () => {
		const cases: [string, string, string, RegExp][] = [
			['d40a8f8: the gated step enables the specs on schedule', wf(gated("          NOTESTEAD_CHARACTERISATION_TESTS: ${{ github.event_name == 'schedule' && '1' || '0' }}\n") + gate), 'C7', /step 1 \(e2e\) sets NOTESTEAD_CHARACTERISATION_TESTS/],
			['d40a8f8 has no separate step', wf(gated() + gate), 'C1', /exactly one step with id e2e-characterisation, found 0/],
			['two characterisation steps', wf(gated() + charStep() + charStep() + gate), 'C1', /found 2/],
			['the job env enables it', wf(gated() + charStep() + gate).replace('    timeout-minutes: 240\n', "    timeout-minutes: 240\n    env:\n      NOTESTEAD_CHARACTERISATION_TESTS: '1'\n"), 'C7', /job test env/],
			['the workflow env enables it', wf(gated() + charStep() + gate, "env:\n  NOTESTEAD_CHARACTERISATION_TESTS: '1'\n"), 'C7', /workflow env/],
			['no --grep: the whole suite again', wf(gated() + charStep({ run: 'corepack yarn playwright test' }) + gate), 'C1', /must run exactly/],
			['another selection', wf(gated() + charStep({ run: 'corepack yarn playwright test --grep @search-1' }) + gate), 'C1', /must run exactly/],
			['an extra argument', wf(gated() + charStep({ run: 'corepack yarn playwright test --grep @characterisation --grep-invert @network' }) + gate), 'C1', /must run exactly/],
			['a second command', wf(gated() + charStep({ run: '|\n          corepack yarn playwright test --grep @characterisation\n          corepack yarn playwright test --grep @pi-campaign' }) + gate), 'C1', /must run exactly/],
			['not schedule-only', wf(gated() + charStep({ cond: `\${{ ${setup} }}` }) + gate), 'C2', /github\.event_name == 'schedule'/],
			['schedule under ||', wf(gated() + charStep({ cond: `\${{ github.event_name == 'schedule' || ${setup} }}` }) + gate), 'C2', /top-level && terms/],
			['no browser precondition', wf(gated() + charStep({ cond: `\${{ github.event_name == 'schedule' && ${setup.replace(" && steps.browser.outcome == 'success'", '')} }}` }) + gate), 'C2', /browser/],
			['tied to the gated outcome', wf(gated() + charStep({ cond: `\${{ github.event_name == 'schedule' && ${setup} && steps.e2e.outcome == 'success' }}` }) + gate), 'C2', /must not depend on the gated e2e/],
			['the variable not set', wf(gated() + charStep({ env: charEnv.replace("          NOTESTEAD_CHARACTERISATION_TESTS: '1'\n", '') }) + gate), 'C3', /NOTESTEAD_CHARACTERISATION_TESTS must be '1'/],
			['the default results directory', wf(gated() + charStep({ env: charEnv.replace('          NOTESTEAD_E2E_OUT: test-results/e2e-characterisation\n', '') }) + gate), 'C3', /NOTESTEAD_E2E_OUT/],
			['another results directory', wf(gated() + charStep({ env: charEnv.replace('e2e-characterisation', 'e2e') }) + gate), 'C3', /NOTESTEAD_E2E_OUT/],
			['no web artifact', wf(gated() + charStep({ env: charEnv.replace(artifact, '') }) + gate), 'C3', /NOTESTEAD_WEB_ARTIFACT/],
			['continue-on-error', wf(gated() + charStep({ coe: true }) + gate), 'C4', /continue-on-error/],
			['before the gated step', wf(charStep() + gated() + gate), 'C5', /after the gated e2e step/],
			['after the upload gate', wf(gated() + gate + charStep()), 'C5', /before the upload gate/],
			['no timeout', wf(gated() + charStep({ timeout: false }) + gate), 'C6', /numeric timeout-minutes/],
		];
		for (const [name, yaml, rule, pattern] of cases) assert.ok(has(yaml, rule, pattern), `${name}: expected a ${rule} finding matching ${pattern}, got ${JSON.stringify(findings(yaml))}`);
	});
});

describe('CC-CHAR .github/workflows/e2e.yml', () => {
	it('CC-03 e2e.yml runs the @characterisation specs in the nightly only, in their own e2e-characterisation step, and nowhere else (C1 to C7)', () => {
		const yaml = e2eYaml();
		assert.deepEqual(findings(yaml), []);
		assert.ok(jobsOf(yaml).some(j => j.steps.some(s => s.id === 'e2e')), 'e2e.yml has the gated e2e step');
	});
});

// The real config, asked for its test list (no globalSetup, no browser): what the nightly step selects on a CI runner, and what the Pi selects.
const list = (env: Record<string, string>, unset: string[]): string[] => {
	const childEnv: NodeJS.ProcessEnv = { ...process.env, ...env };
	for (const name of unset) delete childEnv[name];
	const r = spawnSync('corepack', ['yarn', 'playwright', 'test', '--list', '--grep', '@characterisation'], { cwd: repoRoot, encoding: 'utf8', timeout: 5 * 60_000, killSignal: 'SIGKILL', env: childEnv });
	assert.equal(r.status, 0, `playwright test --list exited ${r.status}: ${r.stderr.slice(0, 500)}`);
	return r.stdout.split('\n').filter(l => /›/.test(l)).map(l => l.trim());
};
// The ID that starts each title (the last `›` part of a list line).
const ids = (lines: string[]): string[] => lines.map(l => (l.split('›').pop() ?? '').trim().split(' ')[0]).sort();

describe('CC-CHAR which tests each environment selects (real playwright.config.ts)', () => {
	it('CC-04 on CI with every opt-in variable at 1, --grep @characterisation selects exactly H-SWU-01 and FL1-C01 (no S1-37-*, no exempt spec); on the Pi it also selects the five S1-37 campaigns', () => {
		const optIn = { CI: '1', NOTESTEAD_CHARACTERISATION_TESTS: '1', NOTESTEAD_NETWORK_TESTS: '1', NOTESTEAD_PLUGIN_DRIFT: '1', NOTESTEAD_FIREFOX: '0' };
		const ci = list(optIn, []);
		assert.deepEqual(ids(ci), ['FL1-C01', 'H-SWU-01'], `the nightly's selection:\n${ci.join('\n')}`);
		for (const e of timeoutExemptions) {
			const file = e.file.replace(/^tests\/e2e\//, '');
			assert.ok(!ci.some(l => l.includes(file)), `${e.file} holds a CI-T-03 exemption, so CI must never select it`);
		}
		const pi = list({ NOTESTEAD_CHARACTERISATION_TESTS: '1', NOTESTEAD_FIREFOX: '0' }, ['CI']);
		assert.deepEqual(ids(pi), ['FL1-C01', 'H-SWU-01', 'S1-37-BULK', 'S1-37-BULKCTL', 'S1-37-CAL', 'S1-37-HELD', 'S1-37-NEG'], `the Pi's selection:\n${pi.join('\n')}`);
	});
});
