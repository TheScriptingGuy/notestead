// DNS2-AC1 (docs/test-plans/DNS-2.md): the CI evidence of the runner's podman, netavark and aardvark-dns, taken by a
// read-only step `runner-dns-evidence` of job `test` in .github/workflows/e2e.yml. These are static checks of the
// workflow text (the values themselves are dns2-a1-ci, read from run E1). dns2-a1-01 is RED until the ci-cd-specialist's
// CC-1; dns2-a1-02 (the checker accepts a step written to the rules) and the seven NEGs are green from the start.
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { repoRoot } from '../support/repo.mts';
import { checkRunnerEvidenceStep, describeViolations } from '../support/runnerEvidence.mts';
import { applyEdits, dns2Cases, dns2Fixtures, validDns2Fixture } from '../support/runnerEvidenceCases.mts';

const e2eWorkflow = join(repoRoot, '.github', 'workflows', 'e2e.yml');
const valid = readFileSync(validDns2Fixture, 'utf8');
const invalidDir = join(dns2Fixtures, 'invalid');

describe('DNS2-AC1 runner evidence step', () => {
	it('dns2-a1-01 e2e.yml has the read-only step runner-dns-evidence after podman and before its first test step (contract or e2e; M4-CI1 A7), written to the rule', () => {
		const violations = checkRunnerEvidenceStep(readFileSync(e2eWorkflow, 'utf8'));
		assert.deepEqual(violations, [], `.github/workflows/e2e.yml (docs/test-plans/DNS-2.md dns2-a1-01):\n${describeViolations(violations)}`);
	});

	it('dns2-a1-02 the checker accepts the valid fixture (positive control for the NEGs)', () => {
		const violations = checkRunnerEvidenceStep(valid);
		assert.deepEqual(violations, [], describeViolations(violations));
	});

	it('dns2-a1-n00 the committed invalid fixtures are exactly the cases listed, each the valid fixture plus its one edit', () => {
		const cases = dns2Cases(valid);
		assert.deepEqual(readdirSync(invalidDir).sort(), cases.map(c => `${c.file}.fixture`).sort());
		for (const c of cases) {
			assert.equal(readFileSync(join(invalidDir, `${c.file}.fixture`), 'utf8'), applyEdits(valid, c.edits), `${c.file} differs from the valid fixture by more than its edit`);
		}
	});

	for (const c of dns2Cases(valid)) {
		it(`dns2-a1-${c.file.slice(0, 3)} NEG ${c.why}`, () => {
			const violations = checkRunnerEvidenceStep(readFileSync(join(invalidDir, `${c.file}.fixture`), 'utf8'));
			assert.equal(violations.length, 1, `expected exactly one violation, got:\n${describeViolations(violations)}`);
			assert.equal(violations[0].rule, c.rule);
			assert.ok(violations[0].text.includes(c.needle), `the violation quotes ${JSON.stringify(c.needle)}: ${JSON.stringify(violations[0].text)}`);
			if (violations[0].line === 0) assert.ok(['missing-command', 'step-order'].includes(c.rule), 'only whole-step rules have no line');
			else assert.ok(violations[0].line > 0);
		});
	}
});
