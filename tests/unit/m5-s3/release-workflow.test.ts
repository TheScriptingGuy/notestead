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
//   rw-npm  (VERIFY, ci-cd's NOTESTEAD_NPM; O22) NEG: on the rc push with NOTESTEAD_NPM unset, the npm publish step does not run, or
//           its script exits 0 before npm publish unless the variable is on; the control is rw-dr2 (both switches on).
//   rw-dr2  positive control: a push to main with a created release runs the release job, release-please, cosign sign, npm publish
//           and the un-draft step. (AC6, AC7, AC21)
//   rw-dr3  a dry run exercises the pipeline: yarn pack, npm publish/pack --dry-run, check:prepublish, release:tags, release:assets,
//           release:npm-sbom, release:notes, the images.yml build, and (R-M5-S3 §2) `release-please@X.Y.Z release-pr --dry-run` with the
//           job's GITHUB_TOKEN, contents and pull-requests read only, its output in $GITHUB_STEP_SUMMARY. (AC6)
//   rw-conc concurrency group `release`, never cancel-in-progress. (AC6)
//   rw-sec  (R-M5-S3 §3) no secret but GITHUB_TOKEN, except secrets.NPM_BOOTSTRAP_TOKEN: exactly once, in the env of the npm publish
//           step of the release job, used only if set (the bootstrap publish, A13, goes through the workflow with provenance). (AC7)
//           Review r1 C2: the env value is evaluated; it holds the secret only when vars.NOTESTEAD_NPM == 'on' (unset, 'off' and ''
//           give ''), e.g. `${{ vars.NOTESTEAD_NPM == 'on' && secrets.NPM_BOOTSTRAP_TOKEN || '' }}`. rw-npm: no step that runs on the
//           rc push (NOTESTEAD_NPM unset) has the token in its step or job env. NEG: the unconditional form.
//   rw-ftag (review r1 C3) per image, in the release job: a push of the exact version tag ($VERSION, env.VERSION, a job output named
//           version, or a literal X.Y.Z[-rc.N]) comes before cosign sign, and every other push (latest, X.Y, joplinX.Y, X, or a loop
//           over the computed tags) comes after the image is signed; control: the floating tags are pushed. NEG: a floating push
//           before cosign. (AC21)
//   rw-vfy  (review r1 C4) per image, after its cosign sign and attestation and before the un-draft step, and run on the positive
//           push: `cosign verify` of the index digest with --certificate-identity(-regexp) naming this repository's
//           .github/workflows/release.yml and --certificate-oidc-issuer https://token.actions.githubusercontent.com, and
//           `gh attestation verify oci://ghcr.io/...@<index digest> -R <this repository>`. Each fails the run on error (a plain command
//           line, no continue-on-error, no set +e, pipefail if piped). NEG: un-draft before verify. (AC21)
//   rw-gate (R-M5-S3 §0) NEG: a push to main with NOTESTEAD_RELEASES unset (or off) runs no release-please step, no environment job
//           and no publishing step, and each writing job's own if: needs the variable; the control is rw-dr2 (the same push, variable on).
//   sg01-05 keyless cosign sign --yes by digest; both images, each on its index digest (R-M5-S3 §7, seam R10); actions/attest-build-provenance with subject-digest and push-to-registry;
//           skopeo push keeps every manifest (--all, --preserve-digests); cosign pinned. (AC21)
//   np01-04 npm publish <tgz> --provenance --access public --tag <computed>; npm >= 11.5.1 pinned; the gate and the release job use
//           the pack job's artifact. (AC7)
//   rw-ver  (M1) images.yml takes `version` and passes build-image.ts --version; release.yml passes it; every check:prepublish kind
//           runs with --release-version before the release job. rw-tags, rw-sbom, rw-assets, rw-notes: the helpers run before or in
//           the release job; assets uploaded to the draft, one un-draft step, last. (AC6, AC12)
//   rw-dr4  (M5-S3a, run 52718516105) a dispatched dry run (dry_run true or the defaults, on main and a branch, with
//           NOTESTEAD_RELEASES on and unset) runs plan, release-pr-dry-run, build-images, pack-mcp and prepublish-gate, and skips
//           release-please and publish; a push to main that only updates the release PR runs none of plan, the builds or the gate.
//   rw-fail (M5-S3a) on the positive push, any job above the release job failing (outputs kept) stops the release job.
//   All rows run under GitHub's job-status rules: an if: without a status function is `success() && …`, and success() needs every
//   job above, transitively, to have succeeded (tests/support/releaseWorkflow.ts, self-test hx-rs03).
//   wf08    (M5-S2, unchanged) images.yml holds no publishing permission or step: tests/unit/m5-s2/images-workflow.test.ts.
import { describe, expect, test } from '@jest/globals';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
	concurrencyFindings, dryRunCoverageFindings, dryRunJobFindings, failureFindings, dryRunFindings, environmentFindings, loadRelease, loadWorkflow, npmFindings, permissionFindings,
	floatingTagFindings, npmSwitchFindings, pipelineFindings, verifyFindings, positiveFindings, releaseGateFindings, root, secretFindings, signingFindings, triggerFindings, workflowsDir,
} from '../../support/releaseWorkflow.ts';

const pinnedTools = (): Record<string, unknown> => JSON.parse(readFileSync(join(root, '.github', 'scripts', 'pinned-tools.json'), 'utf8')) as Record<string, unknown>;
const images = () => loadWorkflow(join(workflowsDir, 'images.yml'));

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
	test('rw-dr4 (M5-S3a) a dispatched dry run runs plan, the release-PR dry run, both builds, the pack and the gate; never release-please or publish', () => {
		expect(dryRunJobFindings(loadRelease())).toEqual([]);
	});
	test('rw-fail (M5-S3a) a failed job above the release job stops the release', () => {
		expect(failureFindings(loadRelease())).toEqual([]);
	});
	test('rw-conc one release at a time, never cancelled half-way', () => {
		expect(concurrencyFindings(loadRelease())).toEqual([]);
	});
	test('rw-sec no secret but GITHUB_TOKEN, and NPM_BOOTSTRAP_TOKEN exactly once, in the npm publish step, only when NOTESTEAD_NPM is on, used only if set', () => {
		expect(secretFindings(loadRelease())).toEqual([]);
	});
	test('rw-npm NEG the rc with NOTESTEAD_NPM unset publishes nothing to npm (control: rw-dr2 with it on)', () => {
		expect(npmSwitchFindings(loadRelease())).toEqual([]);
	});
	test('rw-gate NEG a push to main with NOTESTEAD_RELEASES unset runs neither release-please nor the release job (control: rw-dr2)', () => {
		expect(releaseGateFindings(loadRelease())).toEqual([]);
	});
	test('sg01-sg05 (M5-AC21) keyless signatures and attestations on the pushed digests of both images, cosign pinned', () => {
		expect(signingFindings(loadRelease(), pinnedTools())).toEqual([]);
	});
	test('rw-ftag (review r1 C3) floating tags are pushed only after the exact tag is pushed and the image is signed', () => {
		expect(floatingTagFindings(loadRelease())).toEqual([]);
	});
	test('rw-vfy (review r1 C4) cosign verify (this repository\'s release.yml identity) and gh attestation verify on both index digests, before the un-draft', () => {
		expect(verifyFindings(loadRelease())).toEqual([]);
	});
	test('np01-np04 (M5-AC7) npm trusted publishing with provenance of the gated tarball', () => {
		expect(npmFindings(loadRelease())).toEqual([]);
	});
	test('rw-ver, rw-tags, rw-sbom, rw-assets, rw-notes the release version, the helpers and the draft order', () => {
		expect(pipelineFindings(loadRelease(), images())).toEqual([]);
	});
});
