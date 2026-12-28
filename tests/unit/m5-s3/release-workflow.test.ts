// M5-S3 static rows on .github/workflows/release.yml (docs/test-plans/M5-S3.md; M5.md M5-AC6, M5-AC7, M5-AC21, M5-AC12, M5-S1 lead
// follow-up M1; channels.md §8 job graph; ADR-0006 R-M5-S2 §7). The rules are tests/support/releaseWorkflow.ts, proven by the
// self-test tests/unit/harness/release-sim.test.ts on QA's fixture (hx-rs00 control, one NEG per rule). The story's constraint is a
// dry run only: nothing publishes, tags, signs or changes a setting. These rows prove it by evaluating the real `if:` conditions of
// release.yml for every dry-run and never-publish scenario (rw-dr1), with a positive control that the release job does run when
// release-please created a release (rw-dr2). The contract the rows assume (seams R1-R6 of the plan) is open to dispute there.
//   rw-on   push (to main) and workflow_dispatch only; dispatch input dry_run: boolean, default true. (AC6)
//   rw-perm top-level permissions {}; each job its own; id-token/packages/attestations: write only in the release environment,
//           contents: write only there or in the release-please job, pull-requests: write only in the release-please job. (AC6, AC21)
//   rw-env  every publishing step (push, login, sign, attest, npm publish, gh release writes, mcp-publisher, git push/tag) is in a job
//           whose environment is literally `release`; a called workflow never publishes. (AC6, AC21)
//   rw-dr1  dry runs (dispatch dry_run true, default inputs, on main and a branch) run no publishing step, no environment job, no
//           write-permission job and not release-please; never-publish scenarios (dispatch dry_run false on a branch, push to a branch,
//           tag push, pull request, release-PR-only push) run no publishing step and no environment job. (AC6 "no publish")
//   rw-dr2  positive control: a push to main with a created release runs the release job, release-please, cosign sign, npm publish
//           and the un-draft step. (AC6, AC7, AC21)
//   rw-dr3  a dry run exercises the pipeline: yarn pack, npm publish/pack --dry-run, check:prepublish, release:tags, release:assets,
//           release:npm-sbom, release:notes, and the images.yml build. (AC6)
//   rw-conc concurrency group `release`, never cancel-in-progress. (AC6)
//   rw-sec  no secret but GITHUB_TOKEN; no npm token (trusted publishing). (AC7, AC21)
//   sg01-05 keyless cosign sign --yes by digest; both images; actions/attest-build-provenance with subject-digest and push-to-registry;
//           skopeo push keeps every manifest (--all, --preserve-digests); cosign pinned. (AC21)
//   np01-04 npm publish <tgz> --provenance --access public --tag <computed>; npm >= 11.5.1 pinned; the gate and the release job use
//           the pack job's artifact. (AC7)
//   rw-ver  (M1) images.yml takes `version` and passes build-image.ts --version; release.yml passes it; every check:prepublish kind
//           runs with --release-version before the release job. rw-tags, rw-sbom, rw-assets, rw-notes: the helpers run before or in
//           the release job; assets uploaded to the draft, one un-draft step, last. (AC6, AC12)
//   wf08    (M5-S2, unchanged) images.yml holds no publishing permission or step: tests/unit/m5-s2/images-workflow.test.ts.
import { describe, expect, test } from '@jest/globals';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
	concurrencyFindings, dryRunCoverageFindings, dryRunFindings, environmentFindings, loadRelease, loadWorkflow, npmFindings, permissionFindings,
	pipelineFindings, positiveFindings, releasePath, root, secretFindings, signingFindings, triggerFindings, workflowsDir,
} from '../../support/releaseWorkflow.ts';

const pinnedTools = (): Record<string, unknown> => JSON.parse(readFileSync(join(root, '.github', 'scripts', 'pinned-tools.json'), 'utf8')) as Record<string, unknown>;
const images = () => loadWorkflow(join(workflowsDir, 'images.yml'));
const releaseText = (): string => {
	loadRelease();
	return readFileSync(releasePath, 'utf8');
};

describe('M5-S3 release.yml', () => {
	test('rw-on triggers: push to main and workflow_dispatch with dry_run (boolean, default true)', () => {
		expect(triggerFindings(loadRelease())).toEqual([]);
	});
	test('rw-perm permissions: {} at the top; publishing permissions only in the release environment', () => {
		expect(permissionFindings(loadRelease())).toEqual([]);
	});
	test('rw-env every publishing step is in the release environment; no called workflow publishes', () => {
		expect(environmentFindings(loadRelease())).toEqual([]);
	});
	test('rw-dr1 no dry run and no never-publish scenario runs a publishing step, an environment job or release-please', () => {
		expect(dryRunFindings(loadRelease())).toEqual([]);
	});
	test('rw-dr2 control: a push to main with a created release runs the release job and its sign, npm publish and un-draft steps', () => {
		expect(positiveFindings(loadRelease())).toEqual([]);
	});
	test('rw-dr3 a dry run packs, gates, computes tags, assets, SBOM and notes, and builds the images', () => {
		expect(dryRunCoverageFindings(loadRelease())).toEqual([]);
	});
	test('rw-conc one release at a time, never cancelled half-way', () => {
		expect(concurrencyFindings(loadRelease())).toEqual([]);
	});
	test('rw-sec no stored secret but GITHUB_TOKEN, no npm token', () => {
		expect(secretFindings(releaseText())).toEqual([]);
	});
	test('sg01-sg05 (M5-AC21) keyless signatures and attestations on the pushed digests of both images, cosign pinned', () => {
		expect(signingFindings(loadRelease(), pinnedTools())).toEqual([]);
	});
	test('np01-np04 (M5-AC7) npm trusted publishing with provenance of the gated tarball', () => {
		expect(npmFindings(loadRelease())).toEqual([]);
	});
	test('rw-ver, rw-tags, rw-sbom, rw-assets, rw-notes the release version, the helpers and the draft order', () => {
		expect(pipelineFindings(loadRelease(), images())).toEqual([]);
	});
});
