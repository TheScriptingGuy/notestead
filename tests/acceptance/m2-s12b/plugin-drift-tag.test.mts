// M2-AC32-NET04 runs in the scheduled nightly only (ADR-0011 R14; docs/test-plans/M2-S12b.md §M2-AC32): it carries `@plugin-drift`,
// which playwright.config.ts leaves out unless NOTESTEAD_PLUGIN_DRIFT=1, on top of `@network`. PD-01 proves the exclusion in every
// direction; PD-02 is the CI half (ci-cd-specialist): e2e.yml sets NOTESTEAD_PLUGIN_DRIFT from the schedule event only.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { parse } from 'yaml';
import { repoRoot } from '../support/repo.mts';

const listTests = (env: Record<string, string>): { status: number | null; stdout: string; stderr: string } => {
	const r = spawnSync('corepack', ['yarn', 'playwright', 'test', '--list', 'tests/e2e/m2-s12b'], {
		cwd: repoRoot, encoding: 'utf8', timeout: 5 * 60_000, killSignal: 'SIGKILL',
		env: { ...process.env, NOTESTEAD_NETWORK_TESTS: '', NOTESTEAD_PLUGIN_DRIFT: '', NOTESTEAD_CHARACTERISATION_TESTS: '', ...env },
	});
	return { status: r.status, stdout: r.stdout, stderr: r.stderr };
};

describe('M2-AC32 @plugin-drift stays out of every run but the scheduled nightly', () => {
	it('PD-01 the default list has no M2-AC32 test; NOTESTEAD_NETWORK_TESTS=1 adds NET01, NET02 and NET03 but not NET04; with NOTESTEAD_PLUGIN_DRIFT=1 too, NET04 is listed', () => {
		const none = listTests({});
		assert.equal(none.status, 0, `playwright test --list exited ${none.status}: ${none.stderr.slice(0, 500)}`);
		assert.ok(none.stdout.includes('M2-AC30-01'), 'positive control: the per-commit M2-S12b tests are listed');
		assert.ok(!none.stdout.includes('M2-AC32'), 'no M2-AC32 test by default');
		const network = listTests({ NOTESTEAD_NETWORK_TESTS: '1' });
		assert.equal(network.status, 0, `playwright test --list exited ${network.status}: ${network.stderr.slice(0, 500)}`);
		for (const id of ['M2-AC32-NET01', 'M2-AC32-NET02', 'M2-AC32-NET03']) assert.ok(network.stdout.includes(id), `${id} is listed with NOTESTEAD_NETWORK_TESTS=1`);
		assert.ok(!network.stdout.includes('M2-AC32-NET04'), 'NET04 stays out with NOTESTEAD_NETWORK_TESTS=1 alone (bump PRs)');
		const driftOnly = listTests({ NOTESTEAD_PLUGIN_DRIFT: '1' });
		assert.ok(!driftOnly.stdout.includes('M2-AC32-NET04'), 'NET04 needs the network too');
		const nightly = listTests({ NOTESTEAD_NETWORK_TESTS: '1', NOTESTEAD_PLUGIN_DRIFT: '1' });
		assert.equal(nightly.status, 0, `playwright test --list exited ${nightly.status}: ${nightly.stderr.slice(0, 500)}`);
		assert.ok(nightly.stdout.includes('M2-AC32-NET04'), 'NET04 is listed in the nightly configuration');
	});

	// The CI half (ci-cd-specialist; brief CC-DRIFT in the test plan): red until e2e.yml sets the variable.
	it('PD-02 e2e.yml sets NOTESTEAD_PLUGIN_DRIFT on the gated Playwright step from the schedule event only', () => {
		const path = join(repoRoot, '.github', 'workflows', 'e2e.yml');
		assert.ok(existsSync(path), '.github/workflows/e2e.yml does not exist');
		const doc = parse(readFileSync(path, 'utf8')) as { jobs?: Record<string, { steps?: { run?: string; env?: Record<string, unknown> }[] }> };
		const steps = Object.values(doc.jobs ?? {}).flatMap(j => j.steps ?? []).filter(s => /\bplaywright\s+test\b/.test(s.run ?? '') && !/--project\s+firefox-smoke/.test(s.run ?? ''));
		assert.ok(steps.length > 0, 'a step runs the gated `playwright test`');
		for (const s of steps) {
			const value = String(s.env?.NOTESTEAD_PLUGIN_DRIFT ?? '');
			assert.match(value, /\$\{\{[^}]*github\.event_name\s*==\s*'schedule'[^}]*\}\}/, `the gated Playwright step sets NOTESTEAD_PLUGIN_DRIFT from github.event_name == 'schedule' (got "${value}")`);
		}
	});
});
