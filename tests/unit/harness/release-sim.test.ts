// Self-test of tests/support/releaseWorkflow.ts (docs/test-plans/M5-S3.md §Harness, hx-rs): the scenario simulation and the release
// rules that judge .github/workflows/release.yml. hx-rs00 is the control: QA's fixture release workflow
// (tests/fixtures/m5-s3/release-good.yml, with a fixture images.yml that takes a version) has no finding under any rule. Every NEG
// changes one thing in it and must give the named rule's finding, so a rule that never fires, or a simulation that runs nothing,
// fails here and not silently on the real file.
//   hx-rs01 sim: the positive scenario runs the release job; the dry run runs the gate but not release-please or the release job.
//   hx-rs02 the publishing scanner: each publishing shape is found; a skopeo pull (docker:// source), npm publish --dry-run, npm pack and
//           a local build are not.
//   hx-rs-n1 the release job without an environment (rw-env, rw-perm).
//   hx-rs-n2 publish gated on release_created alone, release-please unconditional (rw-dr1: the forged outputs of a dry run publish).
//   hx-rs-n3 the string-input pitfall `github.event.inputs.dry_run != true` ('true' != true holds) (rw-dr1).
//   hx-rs-n4 step-level gating only: the release job itself runs in a dry run (rw-dr1).
//           Both carry `always() && needs.prepublish-gate.result == 'success'` since M5-S3a: without it GitHub skips publish under a
//           skipped release-please, so the pitfall shows only once a fix lifts the implicit success().
//   hx-rs-n5 id-token: write in a build job (rw-perm).   hx-rs-n6 cosign signs a tag (sg01).   hx-rs-n7 secrets.NPM_TOKEN (rw-sec).
//   hx-rs-n8 npm publish without --provenance (np01).  hx-rs-n9 un-draft before npm publish (rw-assets).
//   hx-rs-n10 skopeo copy without --all (sg04).       hx-rs-n11 dry_run defaults to false (rw-on).
//   hx-rs-n12 the release job never runs: `if: false` (rw-dr2).  hx-rs-n13 cancel-in-progress: true (rw-conc).
//   hx-rs-n14 check:prepublish without --release-version (rw-ver).  hx-rs-n15 the images call without with.version (rw-ver).
//   hx-rs-n16 a pull_request trigger (rw-on).          hx-rs-n17 the gate does not download the packed tarball (np04).
//   hx-rs-n18 release:tags without the previous release (rw-tags).  hx-rs-n19 a dry run that skips the gate (rw-dr3).
//   R-M5-S3: hx-rs-n20 NPM_BOOTSTRAP_TOKEN in the job env; hx-rs-n21 the token twice; hx-rs-n22 the token used without testing it is
//   set; hx-rs-n23 release-please without the NOTESTEAD_RELEASES gate (rw-gate, the merge would open a PR); hx-rs-n24 the release job
//   without its own gate; hx-rs-n25 cosign signs per-arch digests only (sg02); hx-rs-n26 the release-please CLI without --dry-run
//   (rw-dr1); hx-rs-n27 the CLI dry run with pull-requests: write (rw-dr3, rw-dr1).
//   NOTESTEAD_NPM (VERIFY): hx-rs-n28 no npm switch; hx-rs-n29 the guard after npm publish; hx-rs-n30 the guard on another variable;
//   hx-rs-c1 control: the switch as the step's own if: passes every rule.
//   Review M5-S3-r1, C2 (rw-sec, rw-npm): hx-rs-n31 the unconditional token; hx-rs-n32 the token gated on NOTESTEAD_RELEASES; hx-rs-n33
//   the gate inverted. C3 (rw-ftag): hx-rs-n34 every tag pushed before signing (release.yml's shape at 0aacf3a); hx-rs-n35 :latest
//   before signing; hx-rs-n36 no floating push; hx-rs-c2 control: the exact tag through $VERSION. C4 (rw-vfy): hx-rs-n37 un-draft
//   before verify; hx-rs-n38 `|| true`; hx-rs-n39 continue-on-error; hx-rs-n40 no identity, or a catch-all one; hx-rs-n41 no issuer;
//   hx-rs-n42 no gh attestation verify; hx-rs-n43 verify before signing; hx-rs-n44 verify of a tag; hx-rs-n45 gh attestation
//   verify not bound to the repository; hx-rs-n46 the verify step never runs; hx-rs-n47 set +e.
//   M5-S3a (GitHub's job-status rules; run 52718516105): hx-rs03 sim: success() and failure() look at every job above, not only
//   the direct needs; a status function in the job's own if: lifts the implicit success(); a failed job keeps its outputs.
//   hx-rs-n48 the jobs under plan without always() (release.yml's shape at 0e35da5: the dry run builds nothing; rw-dr4, rw-dr3);
//   hx-rs-n49 bare always() on publish (rw-dr1, rw-fail); hx-rs-n50 always() on publish with the event, variable and output gate
//   kept (rw-fail: it publishes after a failed build); hx-rs-n51 bare always() on build-images (rw-dr4: a build on a release-PR
//   push); hx-rs-n52 always() on the gate without the build results (rw-fail).
import { describe, expect, test } from '@jest/globals';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
	concurrencyFindings, dryRunCoverageFindings, dryRunJobFindings, failureFindings, simulate, dryRunFindings, dryRuns, environmentFindings, npmFindings, outcome, parseWorkflow,
	floatingTagFindings, npmSwitchFindings, permissionFindings, verifyFindings, pipelineFindings, publishingReasons, releaseGateFindings, positive, positiveFindings, root, secretFindings, signingFindings, triggerFindings,
} from '../../support/releaseWorkflow.ts';
import type { Job, Step, Workflow } from '../../support/releaseWorkflow.ts';

const goodText = readFileSync(join(root, 'tests', 'fixtures', 'm5-s3', 'release-good.yml'), 'utf8');
const good = (): Workflow => parseWorkflow(goodText);
const imagesFixture: Workflow = parseWorkflow(`
on:
  workflow_call:
    inputs:
      version: { type: string, required: false }
jobs:
  build:
    runs-on: ubuntu-24.04
    permissions: { contents: read }
    steps:
      - run: node packaging/images/build-image.ts web --tag localhost/notestead-web:ci --version "\${{ inputs.version }}" --oci-out web.oci.tar
`);

const all = (w: Workflow): string[] => [
	...triggerFindings(w), ...permissionFindings(w), ...environmentFindings(w), ...dryRunFindings(w), ...positiveFindings(w),
	...dryRunCoverageFindings(w), ...concurrencyFindings(w), ...secretFindings(w), ...releaseGateFindings(w), ...npmSwitchFindings(w), ...signingFindings(w, {}),
	...npmFindings(w), ...pipelineFindings(w, imagesFixture), ...floatingTagFindings(w), ...verifyFindings(w),
	...dryRunJobFindings(w), ...failureFindings(w),
];
const job = (w: Workflow, id: string): Job => (w.jobs ?? {})[id];
const step = (w: Workflow, id: string, re: RegExp): Step => {
	const st = (job(w, id).steps ?? []).find(s => re.test(`${s.run ?? ''}${s.uses ?? ''}`));
	if (!st) throw new Error(`fixture: no step matching ${re} in ${id}`);
	return st;
};
const mutated = (f: (w: Workflow) => void): string[] => {
	const w = good();
	f(w);
	return all(w);
};
const expectRule = (findings: string[], rule: string, includes: string): void => {
	const hits = findings.filter(x => x.startsWith(`${rule}:`) || x.startsWith(`${rule} `));
	expect({ rule, includes, hit: hits.some(h => h.includes(includes)), findings }).toMatchObject({ rule, includes, hit: true });
};

describe('hx-rs the release workflow simulation and rules', () => {
	test('hx-rs00 control: the fixture release workflow has no finding', () => {
		expect(all(good())).toEqual([]);
	});

	test('hx-rs01 sim: the positive scenario runs the release job; a dry run runs the gate, not release-please or the release job', () => {
		const w = good();
		const pos = outcome(w, positive);
		const dry = outcome(w, dryRuns[0]);
		expect({
			posRan: pos.ranJobs.sort(), posRelease: pos.releaseJobs, posRp: pos.releasePleaseSteps.length,
			dryRan: dry.ranJobs.sort(), dryRelease: dry.releaseJobs, dryRp: dry.releasePleaseSteps.length, dryPub: dry.publishingSteps,
		}).toEqual({
			posRan: ['build-images', 'pack-mcp', 'plan', 'prepublish-gate', 'publish', 'release-please'], posRelease: ['publish'], posRp: 1,
			dryRan: ['build-images', 'pack-mcp', 'plan', 'prepublish-gate', 'release-pr-dry-run'], dryRelease: [], dryRp: 0, dryPub: [],
		});
	});

	test.each([
		['npm publish x.tgz --provenance', ['npm publish']],
		['npm publish --dry-run x.tgz', []],
		['npm pack --dry-run', []],
		['corepack yarn npm publish', ['npm publish', 'yarn npm publish']],
		['gh release upload v1 a.tgz', ['gh release']],
		['gh release edit v1 --draft=false', ['gh release']],
		['gh release view v1', []],
		['gh api -X PATCH repos/o/r/releases/1', ['gh api write']],
		['gh api repos/o/r/releases', []],
		['mcp-publisher publish', ['mcp-publisher']],
		['cosign sign --yes r@sha256:0', ['cosign sign/attest']],
		['cosign verify r@sha256:0', []],
		['skopeo copy --all oci-archive:a.tar docker://ghcr.io/o/i:1', ['image push']],
		['skopeo copy --all \\\n  oci-archive:a.tar \\\n  "docker://ghcr.io/o/i:1"', ['image push']],
		['skopeo copy "docker://docker.io/library/node@sha256:0" "oci-archive:/tmp/b.tar"', []],
		['skopeo copy --all oci-archive:a.tar "docker://ghcr.io/o/i:${{ needs.plan.outputs.version }}"', ['image push']],
		['podman push localhost/x', ['image push']],
		['docker buildx build --push .', ['image push']],
		['docker buildx build --output type=oci,dest=x.tar .', []],
		['docker login ghcr.io', ['registry login']],
		['git push origin v1', ['git push']],
		['git tag v1', ['git tag']],
		['npx --yes release-please@17.1.3 release-pr --dry-run --token "$T"', []],
		['npx --yes release-please@17.1.3 release-pr --token "$T"', ['release-please CLI (opens PRs, creates releases)']],
		['release-please github-release --token "$T"', ['release-please CLI (opens PRs, creates releases)']],
	] as [string, string[]][])('hx-rs02 scanner: %s', (run, reasons) => {
		expect(publishingReasons({ run: run.replace(/\\n/g, '\n') })).toEqual(reasons);
	});

	test.each([
		['googleapis/release-please-action@0000000000000000000000000000000000000001', ['release-please (opens PRs, creates releases and tags)']],
		['actions/attest-build-provenance@0000000000000000000000000000000000000001', ['attestation']],
		['actions/github-script@0000000000000000000000000000000000000001', ['github-script (API writes)']],
		['actions/upload-artifact@0000000000000000000000000000000000000001', []],
	] as [string, string[]][])('hx-rs02 scanner (uses): %s', (uses, reasons) => {
		expect(publishingReasons({ uses })).toEqual(reasons);
	});

	test('hx-rs-n1 the release job without an environment', () => {
		const f = mutated(w => { delete job(w, 'publish').environment; });
		expectRule(f, 'rw-env', 'publish step');
		expectRule(f, 'rw-perm', 'id-token: write outside the release environment');
	});

	test('hx-rs-n2 publish gated on release_created alone, release-please unconditional', () => {
		const f = mutated(w => {
			delete job(w, 'release-please').if;
			job(w, 'publish').if = "needs.release-please.outputs.release_created == 'true'";
		});
		expectRule(f, 'rw-dr1', '[dispatch on main, dry_run: true] runs publish');
		expectRule(f, 'rw-dr1', 'runs release-please');
	});

	test('hx-rs-n3 the string-input pitfall: github.event.inputs.dry_run != true', () => {
		const f = mutated(w => {
			job(w, 'publish').needs = ['plan', 'prepublish-gate'];
			// always() and the gate's result (M5-S3a): without them a skipped release-please skips publish under GitHub's rules anyway.
			job(w, 'publish').if = "always() && needs.prepublish-gate.result == 'success' && github.ref == 'refs/heads/main' && github.event.inputs.dry_run != true";
		});
		expectRule(f, 'rw-dr1', '[dispatch on main, dry_run: true] runs publish');
	});

	test('hx-rs-n4 step-level gating only: the release job runs in a dry run', () => {
		const f = mutated(w => {
			const p = job(w, 'publish');
			p.needs = ['plan', 'prepublish-gate'];
			p.if = "always() && needs.prepublish-gate.result == 'success'";
			for (const st of p.steps ?? []) st.if = "github.event_name == 'push'";
		});
		expectRule(f, 'rw-dr1', 'runs publish, a job in an environment');
	});

	test('hx-rs-n5 id-token: write in a build job', () => {
		expectRule(mutated(w => { job(w, 'pack-mcp').permissions = { contents: 'read', 'id-token': 'write' }; }), 'rw-perm', 'pack-mcp has id-token: write');
	});

	test('hx-rs-n6 cosign signs a tag, not a digest', () => {
		const f = mutated(w => { step(w, 'publish', /cosign sign/).run = 'cosign sign --yes ghcr.io/thescriptingguy/notestead-web:0.3.1\ncosign sign --yes "ghcr.io/thescriptingguy/notestead-headless@${HEADLESS_DIGEST}"\n'; });
		expectRule(f, 'sg01', 'notestead-web:0.3.1, not a digest reference');
	});

	test('hx-rs-n7 an npm token secret', () => {
		const f = mutated(w => { step(w, 'publish', /npm publish/).env = { NODE_AUTH_TOKEN: '${{ secrets.NPM_TOKEN }}' }; });
		expectRule(f, 'rw-sec', 'references secrets.NPM_TOKEN');
		expectRule(f, 'rw-sec', 'appears 0 times');
	});

	test('hx-rs-n8 npm publish without provenance', () => {
		const f = mutated(w => { const st = step(w, 'publish', /npm publish/); st.run = (st.run ?? '').replace(' --provenance', ''); });
		expectRule(f, 'np01', 'without provenance');
	});

	test('hx-rs-n9 un-draft before npm publish', () => {
		const f = mutated(w => {
			const steps = job(w, 'publish').steps ?? [];
			const und = steps.pop() as Step;
			steps.splice(steps.length - 1, 0, und);
		});
		expectRule(f, 'rw-assets', 'publishes after the release is un-drafted');
	});

	test('hx-rs-n10 skopeo copy without --all', () => {
		const f = mutated(w => { const st = step(w, 'publish', /skopeo copy/); st.run = (st.run ?? '').replace('copy --all ', 'copy '); });
		expectRule(f, 'sg04', 'copies only one platform');
	});

	test('hx-rs-n11 dry_run defaults to false', () => {
		const f = mutated(w => { ((w.on as Record<string, { inputs: Record<string, { default: unknown }> }>).workflow_dispatch.inputs.dry_run).default = false; });
		expectRule(f, 'rw-on', 'dry_run defaults to false');
	});

	test('hx-rs-n12 the release job never runs', () => {
		expectRule(mutated(w => { job(w, 'publish').if = false; }), 'rw-dr2', 'the release job publish does not run');
	});

	test('hx-rs-n13 cancel-in-progress: true', () => {
		expectRule(mutated(w => { w.concurrency = { group: 'release', 'cancel-in-progress': true }; }), 'rw-conc', 'never be cancelled');
	});

	test('hx-rs-n14 check:prepublish without --release-version', () => {
		const f = mutated(w => { const st = step(w, 'prepublish-gate', /check:prepublish/); st.run = (st.run ?? '').replace('npm notestead-mcp.tgz --release-version "$v"', 'npm notestead-mcp.tgz'); });
		expectRule(f, 'rw-ver', 'without --release-version');
	});

	test('hx-rs-n15 the images call without with.version', () => {
		expectRule(mutated(w => { delete job(w, 'build-images').with; }), 'rw-ver', 'build-images calls images.yml without with.version');
	});

	test('hx-rs-n16 a pull_request trigger', () => {
		expectRule(mutated(w => { (w.on as Record<string, unknown>).pull_request = null; }), 'rw-on', 'trigger pull_request');
	});

	test('hx-rs-n17 the gate does not download the packed tarball', () => {
		const f = mutated(w => { step(w, 'prepublish-gate', /download-artifact/).with = { name: 'something-else' }; });
		expectRule(f, 'np04', 'the gate job prepublish-gate does not download the packed artifact npm-tarball');
	});

	test('hx-rs-n18 release:tags without the previous release', () => {
		const f = mutated(w => { const st = step(w, 'plan', /release:tags/); st.run = 'corepack yarn release:tags --version "${{ steps.v.outputs.version }}" > tags.json'; });
		expectRule(f, 'rw-tags', 'never runs with --previous-version and --previous-minor');
	});

	test('hx-rs-n19 a dry run that skips the gate', () => {
		const f = mutated(w => { job(w, 'prepublish-gate').if = "github.event_name == 'push'"; });
		expectRule(f, 'rw-dr3', 'no step runs check:prepublish');
	});

	test('hx-rs-n20 the bootstrap token in the job env', () => {
		const f = mutated(w => {
			const st = step(w, 'publish', /npm publish/);
			delete st.env;
			job(w, 'publish').env = { NODE_AUTH_TOKEN: '${{ secrets.NPM_BOOTSTRAP_TOKEN }}' };
		});
		expectRule(f, 'rw-sec', 'in the job env');
	});

	test('hx-rs-n21 the bootstrap token twice', () => {
		const f = mutated(w => { step(w, 'publish', /gh release upload/).env = { T: '${{ secrets.NPM_BOOTSTRAP_TOKEN }}' }; });
		expectRule(f, 'rw-sec', 'appears 2 times');
		expectRule(f, 'rw-sec', 'is not the npm publish step');
	});

	test('hx-rs-n22 the bootstrap token used without testing it is set', () => {
		const f = mutated(w => { const st = step(w, 'publish', /npm publish/); st.run = (st.run ?? '').replace('if [ -z "$NODE_AUTH_TOKEN" ]; then unset NODE_AUTH_TOKEN; fi\n', ''); });
		expectRule(f, 'rw-sec', 'never tests whether it is set');
	});

	test('hx-rs-n23 release-please without the NOTESTEAD_RELEASES gate', () => {
		const f = mutated(w => { job(w, 'release-please').if = "github.event_name == 'push' && github.ref == 'refs/heads/main'"; });
		expectRule(f, 'rw-gate', '[push to main, NOTESTEAD_RELEASES unset (release-please outputs forged)] runs release-please');
		expectRule(f, 'rw-gate', 'release-please writes but its own if: holds without');
	});

	test('hx-rs-n24 the release job without its own gate', () => {
		const f = mutated(w => { job(w, 'publish').if = "github.event_name == 'push' && github.ref == 'refs/heads/main' && needs.release-please.outputs.release_created == 'true'"; });
		expectRule(f, 'rw-gate', 'publish writes but its own if: holds without');
	});

	test('hx-rs-n25 cosign signs per-arch digests only', () => {
		const f = mutated(w => { step(w, 'publish', /cosign sign/).run = 'cosign sign --yes "ghcr.io/thescriptingguy/notestead-web@${WEB_AMD64_DIGEST}"\ncosign sign --yes "ghcr.io/thescriptingguy/notestead-headless@${HEADLESS_INDEX_DIGEST}"\n'; });
		expectRule(f, 'sg02', "no cosign sign on notestead-web's index digest");
	});

	test('hx-rs-n26 the release-please CLI without --dry-run', () => {
		const f = mutated(w => { const st = step(w, 'release-pr-dry-run', /release-please@/); st.run = (st.run ?? '').replace(' --dry-run', ''); });
		expectRule(f, 'rw-dr1', 'release-please CLI');
	});

	test('hx-rs-n27 the CLI dry run with pull-requests: write', () => {
		const f = mutated(w => { job(w, 'release-pr-dry-run').permissions = { contents: 'read', 'pull-requests': 'write' }; });
		expectRule(f, 'rw-dr3', 'without exactly contents: read and pull-requests: read');
		expectRule(f, 'rw-dr1', 'runs release-pr-dry-run with write permissions');
	});

	const npmStep = (w: Workflow): Step => step(w, 'publish', /npm publish/);
	test('hx-rs-n28 no npm switch', () => {
		const f = mutated(w => { const st = npmStep(w); st.run = (st.run ?? '').replace('if [ "$NPM_ENABLED" != on ]; then echo "npm is off"; exit 0; fi\n', ''); });
		expectRule(f, 'rw-npm', 'does not exit before npm publish unless NPM_ENABLED is on');
	});

	test('hx-rs-n29 the guard after npm publish', () => {
		const f = mutated(w => {
			const st = npmStep(w);
			st.run = `${(st.run ?? '').replace('if [ "$NPM_ENABLED" != on ]; then echo "npm is off"; exit 0; fi\n', '')}if [ "$NPM_ENABLED" != on ]; then exit 0; fi\n`;
		});
		expectRule(f, 'rw-npm', 'does not exit before npm publish');
	});

	test('hx-rs-n30 the guard on another variable', () => {
		const f = mutated(w => { const st = npmStep(w); st.env = { ...(st.env ?? {}), NPM_ENABLED: '${{ vars.NOTESTEAD_RELEASES }}' }; });
		expectRule(f, 'rw-npm', 'does not read vars.NOTESTEAD_NPM');
	});

	test('hx-rs-c1 control: the npm switch as the step\'s own if: passes every rule', () => {
		const f = mutated(w => {
			const st = npmStep(w);
			st.run = (st.run ?? '').replace('if [ "$NPM_ENABLED" != on ]; then echo "npm is off"; exit 0; fi\n', '');
			delete (st.env ?? {}).NPM_ENABLED;
			st.if = "vars.NOTESTEAD_NPM == 'on'";
		});
		expect(f).toEqual([]);
	});
	const tokenEnv = (w: Workflow, v: string): void => { const st = npmStep(w); st.env = { ...(st.env ?? {}), NODE_AUTH_TOKEN: v }; };
	test('hx-rs-n31 C2: the unconditional bootstrap token', () => {
		const f = mutated(w => tokenEnv(w, '${{ secrets.NPM_BOOTSTRAP_TOKEN }}'));
		expectRule(f, 'rw-sec', 'gives NODE_AUTH_TOKEN the token while vars.NOTESTEAD_NPM is unset');
		expectRule(f, 'rw-sec', "gives NODE_AUTH_TOKEN the token while vars.NOTESTEAD_NPM is 'off'");
		expectRule(f, 'rw-npm', 'runs with secrets.NPM_BOOTSTRAP_TOKEN in NODE_AUTH_TOKEN');
	});

	test('hx-rs-n32 C2: the token gated on NOTESTEAD_RELEASES', () => {
		const f = mutated(w => tokenEnv(w, "${{ vars.NOTESTEAD_RELEASES == 'on' && secrets.NPM_BOOTSTRAP_TOKEN || '' }}"));
		expectRule(f, 'rw-sec', 'while vars.NOTESTEAD_NPM is unset');
		expectRule(f, 'rw-npm', 'runs with secrets.NPM_BOOTSTRAP_TOKEN');
	});

	test('hx-rs-n33 C2: the gate inverted', () => {
		const f = mutated(w => tokenEnv(w, "${{ vars.NOTESTEAD_NPM != 'on' && secrets.NPM_BOOTSTRAP_TOKEN || '' }}"));
		expectRule(f, 'rw-sec', 'while vars.NOTESTEAD_NPM is unset');
		expectRule(f, 'rw-sec', 'control: publish step');
	});

	const pushStep = (w: Workflow): Step => step(w, 'publish', /oci-archive:web/);
	const allTagsFirst = 'for kind in web headless; do\n  for tag in $(jq -r \'.[]\' <<<"$IMAGE_TAGS"); do\n    skopeo copy --all --preserve-digests "oci-archive:${kind}.oci.tar" "docker://ghcr.io/thescriptingguy/notestead-${kind}:${tag}"\n  done\ndone\n';
	test('hx-rs-n34 C3: every tag pushed before signing', () => {
		const f = mutated(w => { pushStep(w).run = allTagsFirst; });
		expectRule(f, 'rw-ftag', 'pushes notestead-web under a floating tag');
		expectRule(f, 'rw-ftag', 'pushes notestead-headless under a floating tag');
		expectRule(f, 'rw-ftag', "no push of notestead-web's exact version tag before it is signed");
	});

	test('hx-rs-n35 C3: latest pushed before signing', () => {
		const f = mutated(w => { const st = pushStep(w); st.run = `${st.run ?? ''}skopeo copy --all --preserve-digests oci-archive:web.oci.tar docker://ghcr.io/thescriptingguy/notestead-web:latest\n`; });
		expectRule(f, 'rw-ftag', 'pushes notestead-web under a floating tag (or one not provably the exact version) before notestead-web is signed');
		expect(f.filter(x => x.includes('notestead-headless'))).toEqual([]);
	});

	test('hx-rs-n36 C3: the floating tags are never pushed', () => {
		const f = mutated(w => { const j = job(w, 'publish'); j.steps = (j.steps ?? []).filter(st => !/for tag in/.test(st.run ?? '')); });
		expectRule(f, 'rw-ftag', "control: publish never pushes notestead-web's floating tags after signing");
	});

	test('hx-rs-c2 control: the exact tag through $VERSION and ${{ needs.plan.outputs.version }} passes every rule', () => {
		const f = mutated(w => {
			job(w, 'publish').env = { VERSION: '${{ needs.plan.outputs.version }}' };
			pushStep(w).run = 'skopeo copy --all --preserve-digests oci-archive:web.oci.tar "docker://ghcr.io/thescriptingguy/notestead-web:${VERSION}"\nskopeo copy --all --preserve-digests oci-archive:headless.oci.tar "docker://ghcr.io/thescriptingguy/notestead-headless:${{ needs.plan.outputs.version }}"\n';
		});
		expect(f).toEqual([]);
	});

	const verifyStep = (w: Workflow): Step => step(w, 'publish', /cosign verify/);
	const moveBefore = (w: Workflow, move: RegExp, before: RegExp): void => {
		const j = job(w, 'publish');
		const steps = j.steps ?? [];
		const st = steps.find(x => move.test(`${x.run ?? ''}${x.uses ?? ''}`));
		if (!st) throw new Error(`fixture: no step matching ${move}`);
		const rest = steps.filter(x => x !== st);
		rest.splice(rest.findIndex(x => before.test(`${x.run ?? ''}${x.uses ?? ''}`)), 0, st);
		j.steps = rest;
	};
	test('hx-rs-n37 C4: un-draft before verify', () => {
		const f = mutated(w => moveBefore(w, /--draft=false/, /cosign verify/));
		expectRule(f, 'rw-vfy', 'cosign verify of notestead-web runs at or after the un-draft step');
		expectRule(f, 'rw-vfy', 'gh attestation verify of notestead-headless runs at or after the un-draft step');
	});

	test('hx-rs-n38 C4: a verify that cannot fail the run (|| true)', () => {
		const f = mutated(w => { const st = verifyStep(w); st.run = (st.run ?? '').replace(/(notestead-web@\$\{WEB_INDEX_DIGEST\}")\n/, '$1 || true\n'); });
		expectRule(f, 'rw-vfy', 'cosign verify of notestead-web is joined with ||');
	});

	test('hx-rs-n39 C4: the verify step continues on error', () => {
		const f = mutated(w => { (verifyStep(w) as Step & { 'continue-on-error'?: boolean })['continue-on-error'] = true; });
		expectRule(f, 'rw-vfy', 'is in a step with continue-on-error');
	});

	test.each([
		['no identity', (r: string) => r.replace(/--certificate-identity "[^"]*" /g, '')],
		['a catch-all identity regexp', (r: string) => r.replace(/--certificate-identity "[^"]*"/g, "--certificate-identity-regexp '.*'")],
		['another repository', (r: string) => r.replace(/\$\{GITHUB_REPOSITORY\}/g, 'someone/else')],
		['another workflow', (r: string) => r.replace(/release\.yml@/g, 'ci.yml@')],
	] as [string, (r: string) => string][])('hx-rs-n40 C4: cosign verify with %s', (_what, edit) => {
		const f = mutated(w => { const st = verifyStep(w); st.run = edit(st.run ?? ''); });
		expectRule(f, 'rw-vfy', "cosign verify of notestead-web has no --certificate-identity(-regexp) naming this repository's .github/workflows/release.yml");
	});

	test('hx-rs-n41 C4: cosign verify without the issuer', () => {
		const f = mutated(w => { const st = verifyStep(w); st.run = (st.run ?? '').replace(/--certificate-oidc-issuer \S+ /g, ''); });
		expectRule(f, 'rw-vfy', 'cosign verify of notestead-headless has no --certificate-oidc-issuer https://token.actions.githubusercontent.com');
	});

	test('hx-rs-n42 C4: no gh attestation verify', () => {
		const f = mutated(w => { const st = verifyStep(w); st.run = (st.run ?? '').split('\n').filter(l => !/gh attestation/.test(l)).join('\n'); });
		expectRule(f, 'rw-vfy', "publish: no gh attestation verify of notestead-web's index digest");
		expectRule(f, 'rw-vfy', "publish: no gh attestation verify of notestead-headless's index digest");
	});

	test('hx-rs-n43 C4: verify before signing', () => {
		const f = mutated(w => moveBefore(w, /cosign verify/, /cosign sign/));
		expectRule(f, 'rw-vfy', 'cosign verify of notestead-web runs before notestead-web is signed and attested');
	});

	test('hx-rs-n44 C4: verify of a tag, not the index digest', () => {
		const f = mutated(w => { const st = verifyStep(w); st.run = (st.run ?? '').replace('"ghcr.io/thescriptingguy/notestead-web@${WEB_INDEX_DIGEST}"', 'ghcr.io/thescriptingguy/notestead-web:0.3.1'); });
		expectRule(f, 'rw-vfy', "no cosign verify of notestead-web's index digest");
	});

	test('hx-rs-n45 C4: gh attestation verify not bound to the repository', () => {
		const f = mutated(w => { const st = verifyStep(w); st.run = (st.run ?? '').replace(/ -R "\$GITHUB_REPOSITORY"/g, ''); });
		expectRule(f, 'rw-vfy', 'gh attestation verify of notestead-web is not bound to this repository');
	});

	test('hx-rs-n46 C4: the verify step never runs', () => {
		const f = mutated(w => { verifyStep(w).if = "vars.NOTESTEAD_VERIFY == 'on'"; });
		expectRule(f, 'rw-vfy', 'cosign verify of notestead-web does not run in [push to main');
	});

	test('hx-rs-n47 C4: set +e before the verify', () => {
		const f = mutated(w => { const st = verifyStep(w); st.run = (st.run ?? '').replace('set -euo pipefail\n', 'set -euo pipefail\nset +e\n'); });
		expectRule(f, 'rw-vfy', 'follows set +e');
	});
	const graph = (jobsYaml: string): Workflow => parseWorkflow(`on:\n  push:\n    branches: [main]\n  workflow_dispatch:\njobs:\n${jobsYaml}`);
	const ran = (w: Workflow, fail: string[] = []): Record<string, string> => {
		const sim = simulate(w, { ...dryRuns[0], fail });
		return Object.fromEntries([...sim.jobs].map(([id, jr]) => [id, jr.result]));
	};
	const steps = '    runs-on: ubuntu-24.04\n    steps: [{ run: "true" }]\n';
	test.each([
		['a skipped grandparent skips a job without a status function', `  a:\n    if: github.event_name == 'push'\n${steps}  b:\n    needs: a\n    if: always()\n${steps}  c:\n    needs: b\n${steps}`, [], { a: 'skipped', b: 'success', c: 'skipped' }],
		['always() && needs.b.result == success lifts it', `  a:\n    if: github.event_name == 'push'\n${steps}  b:\n    needs: a\n    if: always()\n${steps}  c:\n    needs: b\n    if: always() && needs.b.result == 'success'\n${steps}`, [], { a: 'skipped', b: 'success', c: 'success' }],
		['a failed grandparent: success() false, failure() true', `  a:\n${steps}  b:\n    needs: a\n    if: always()\n${steps}  c:\n    needs: b\n${steps}  d:\n    needs: b\n    if: failure()\n${steps}`, ['a'], { a: 'failure', b: 'success', c: 'skipped', d: 'success' }],
		['no failure: failure() false', `  a:\n${steps}  d:\n    needs: a\n    if: failure()\n${steps}`, [], { a: 'success', d: 'skipped' }],
	] as [string, string, string[], Record<string, string>][])('hx-rs03 sim job status: %s', (_what, yaml, fail, want) => {
		expect(ran(graph(yaml), fail)).toEqual(want);
	});

	test('hx-rs-n48 the jobs under plan without always() (release.yml at 0e35da5)', () => {
		const f = mutated(w => { for (const id of ['build-images', 'pack-mcp', 'prepublish-gate']) delete job(w, id).if; });
		expectRule(f, 'rw-dr4', '[dispatch on main, dry_run: true] build-images is skipped');
		expectRule(f, 'rw-dr4', '[dispatch on main, dry_run: true, NOTESTEAD_RELEASES unset] pack-mcp is skipped');
		expectRule(f, 'rw-dr4', 'prepublish-gate is skipped');
		expectRule(f, 'rw-dr3', 'no step runs check:prepublish');
	});

	test('hx-rs-n49 bare always() on publish', () => {
		const f = mutated(w => { job(w, 'publish').if = 'always()'; });
		expectRule(f, 'rw-dr1', 'dispatch on main, dry_run: true');
		expectRule(f, 'rw-dr4', 'publish runs');
		expectRule(f, 'rw-fail', 'publish still runs when prepublish-gate fails');
	});

	test('hx-rs-n50 always() on publish, the event, variable and output gate kept', () => {
		const f = mutated(w => { job(w, 'publish').if = `always() && ${String(job(w, 'publish').if)}`; });
		expectRule(f, 'rw-fail', 'publish still runs when build-images fails');
		expectRule(f, 'rw-fail', 'publish still runs when prepublish-gate fails');
		expect(f.filter(x => !x.startsWith('rw-fail:'))).toEqual([]);
	});

	test('hx-rs-n51 bare always() on build-images', () => {
		const f = mutated(w => { job(w, 'build-images').if = 'always()'; });
		expectRule(f, 'rw-dr4', '[push to main, NOTESTEAD_RELEASES=on, release-please updated the release PR only] build-images runs');
	});

	test('hx-rs-n52 always() on the gate without the build results', () => {
		const f = mutated(w => { job(w, 'prepublish-gate').if = "always() && needs.plan.result == 'success'"; job(w, 'publish').if = `always() && needs.prepublish-gate.result == 'success' && ${String(job(w, 'publish').if)}`; });
		expectRule(f, 'rw-fail', 'publish still runs when build-images fails');
	});
});
