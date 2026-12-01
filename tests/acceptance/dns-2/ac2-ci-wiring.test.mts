// DNS2-AC2 wiring (docs/test-plans/DNS-2.md dns2-a2-01 to 03): the `dns-timeline` and `aardvark-journal` steps of job
// `test` in .github/workflows/e2e.yml, before the upload step. RED until the ci-cd-specialist's CC-2. The same rules run
// on the valid fixture (positive control) and on small edits of it (NEG).
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { repoRoot } from '../support/repo.mts';
import { checkDnsTimelineStep, checkDnsWiring, checkJournalStep, describeViolations } from '../support/runnerEvidence.mts';
import { applyEdits, validDns2Fixture } from '../support/runnerEvidenceCases.mts';

const live = readFileSync(join(repoRoot, '.github', 'workflows', 'e2e.yml'), 'utf8');
const valid = readFileSync(validDns2Fixture, 'utf8');

describe('DNS2-AC2 CI wiring', () => {
	it('dns2-a2-01 e2e.yml has the step dns-timeline after gate: if always(), continue-on-error, report into the summary and test-results/dns-timeline.json', () => {
		const violations = checkDnsTimelineStep(live);
		assert.deepEqual(violations, [], `.github/workflows/e2e.yml (id: dns-timeline):\n${describeViolations(violations)}`);
	});

	it('dns2-a2-02 e2e.yml has the step aardvark-journal: if always(), read-only, journalctl of aardvark-dns and netavark with a fallback', () => {
		const violations = checkJournalStep(live);
		assert.deepEqual(violations, [], `.github/workflows/e2e.yml (id: aardvark-journal):\n${describeViolations(violations)}`);
	});

	it('dns2-a2-03 both steps run before the upload step, so their output is in the artifact or the summary', () => {
		const violations = checkDnsWiring(live).filter(v => v.rule === 'before-upload' || v.rule === 'step-count');
		assert.deepEqual(violations, [], `.github/workflows/e2e.yml:\n${describeViolations(violations)}`);
	});

	it('dns2-a2-pos the same rules accept the valid fixture (positive control)', () => {
		const violations = checkDnsWiring(valid);
		assert.deepEqual(violations, [], describeViolations(violations));
	});

	it('dns2-a2-neg-journal-sudo NEG: a journal step that uses sudo is rejected by the read-only rules', () => {
		const text = applyEdits(valid, [['          journalctl -t aardvark-dns', '          sudo journalctl -t aardvark-dns']]);
		assert.deepEqual(checkDnsWiring(text).map(v => v.rule), ['forbidden-command']);
	});

	it('dns2-a2-neg-journal-fallback NEG: a journal step without its || fallback is rejected', () => {
		const text = applyEdits(valid, [[' || echo "journalctl exit $?"', '']]);
		assert.deepEqual(checkDnsWiring(text).map(v => v.rule), ['missing-fallback']);
	});

	it('dns2-a2-neg-timeline-if NEG: a timeline step without if: always() is rejected', () => {
		const text = applyEdits(valid, [['        id: dns-timeline\n        if: always()\n', '        id: dns-timeline\n']]);
		assert.deepEqual(checkDnsWiring(text).map(v => v.rule), ['timeline-if']);
	});

	it('dns2-a2-neg-timeline-blocking NEG: a timeline step that can fail the job is rejected', () => {
		const text = applyEdits(valid, [['        continue-on-error: true\n', '']]);
		assert.deepEqual(checkDnsWiring(text).map(v => v.rule), ['timeline-continue-on-error']);
	});
});
