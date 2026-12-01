// DNS-2 static guards under ADR-0012 (docs/test-plans/DNS-2.md "Replan under ADR-0012", rows dns2-g1 to g3).
//   g1 holds today (the proxy's bounds are kept); its NEGs prove the guard can fail.
//   g2 is RED until ci-cd's CC-5 (the test matrix is still on 24.04).
//   g3 is RED until WO-14 (Playwright is still 1.59.1).
// Each NEG fixture is a valid snapshot with exactly one edit (tests/acceptance/support/dns2Guards.mts lists the edits, and the
// test below compares every committed fixture with its snapshot plus that edit).
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { repoRoot } from '../support/repo.mts';
import { applyGuardEdits, checkCaddyfileBounds, checkPlaywrightPin, checkTestMatrix, describeGuard, guardCases, guardFixtures } from '../support/dns2Guards.mts';
import type { GuardCase } from '../support/dns2Guards.mts';

const read = (...parts: string[]): string => readFileSync(join(repoRoot, ...parts), 'utf8');
const fixture = (guard: string, file: string): string => readFileSync(join(guardFixtures, guard, file), 'utf8');
const live = {
	caddyfile: (): string => read('deploy', 'web', 'Caddyfile'),
	e2e: (): string => read('.github', 'workflows', 'e2e.yml'),
	others: (): { name: string; text: string }[] => ['ci.yml', 'web-bundle.yml'].map(name => ({ name, text: read('.github', 'workflows', name) })),
	packageJson: (): string => read('package.json'),
	yarnLock: (): string => read('yarn.lock'),
};

const violationsOf = (c: GuardCase, text: string): ReturnType<typeof checkCaddyfileBounds> => {
	if (c.guard === 'g1') return checkCaddyfileBounds(text);
	if (c.guard === 'g2') return checkTestMatrix(text);
	return c.file.includes('package.json') ? checkPlaywrightPin(text, fixture('g3', 'yarn.lock.fixture')) : checkPlaywrightPin(fixture('g3', 'package.json.fixture'), text);
};

describe('DNS-2 guards (ADR-0012)', () => {
	it('dns2-g1 deploy/web/Caddyfile keeps dial_timeout 10s in the proxy snippet and has no lb_try_duration, lb_try_interval or lb_retries', () => {
		const violations = checkCaddyfileBounds(live.caddyfile());
		assert.deepEqual(violations, [], `deploy/web/Caddyfile:\n${describeGuard(violations)}`);
	});

	it('dns2-g1-pos the valid Caddyfile snapshot passes (positive control)', () => {
		assert.deepEqual(checkCaddyfileBounds(fixture('g1', 'Caddyfile.fixture')), []);
	});

	it('dns2-g2 e2e.yml: job test runs on exactly [ubuntu-26.04, ubuntu-26.04-arm] through the matrix, job bundle on ubuntu-24.04, and ci.yml and web-bundle.yml start no container', () => {
		const violations = checkTestMatrix(live.e2e(), live.others());
		assert.deepEqual(violations, [], `.github/workflows (ADR-0012 §1; ci-cd's CC-5 makes this green):\n${describeGuard(violations)}`);
	});

	it('dns2-g2-pos the valid e2e.yml snapshot passes (positive control)', () => {
		assert.deepEqual(checkTestMatrix(fixture('g2', 'e2e.yml.fixture'), live.others()), []);
	});

	it('dns2-g2-n04 NEG: a run step with podman in ci.yml is rejected', () => {
		const ci = live.others()[0].text.replace(/^(\s+)steps:\n/m, '$1steps:\n$1  - run: podman run --rm hello\n');
		assert.notEqual(ci, live.others()[0].text);
		assert.deepEqual(checkTestMatrix(fixture('g2', 'e2e.yml.fixture'), [{ name: 'ci.yml', text: ci }, live.others()[1]]).map(v => v.rule), ['container-outside-e2e']);
	});

	it('dns2-g3 package.json pins @playwright/test exactly to 1.61.1 and yarn.lock resolves @playwright/test, playwright and playwright-core to it', () => {
		const violations = checkPlaywrightPin(live.packageJson(), live.yarnLock());
		assert.deepEqual(violations, [], `package.json and yarn.lock (WO-14 makes this green):\n${describeGuard(violations)}`);
	});

	it('dns2-g3-pos the valid package.json and yarn.lock snapshots pass (positive control)', () => {
		assert.deepEqual(checkPlaywrightPin(fixture('g3', 'package.json.fixture'), fixture('g3', 'yarn.lock.fixture')), []);
	});

	it('dns2-gN every committed NEG fixture is its valid snapshot plus exactly its one edit', () => {
		for (const c of guardCases) {
			assert.equal(fixture(c.guard, c.file), applyGuardEdits(fixture(c.guard, c.base), c.edits), `${c.guard}/${c.file} differs from ${c.base} by more than its edit`);
		}
	});

	for (const c of guardCases) {
		it(`dns2-${c.guard}-${c.file.slice(0, 3)} NEG ${c.why}`, () => {
			const violations = violationsOf(c, fixture(c.guard, c.file));
			assert.equal(violations.length, 1, `expected exactly one violation, got:\n${describeGuard(violations)}`);
			assert.equal(violations[0].rule, c.rule);
			assert.ok(violations[0].text.includes(c.needle), `the violation names ${JSON.stringify(c.needle)}: ${JSON.stringify(violations[0].text)}`);
		});
	}
});
