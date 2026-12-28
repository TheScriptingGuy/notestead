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
import { describe, expect, test } from '@jest/globals';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
	concurrencyFindings, dryRunCoverageFindings, dryRunFindings, dryRuns, environmentFindings, npmFindings, outcome, parseWorkflow,
	npmSwitchFindings, permissionFindings, pipelineFindings, publishingReasons, releaseGateFindings, positive, positiveFindings, root, secretFindings, signingFindings, triggerFindings,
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
	...npmFindings(w), ...pipelineFindings(w, imagesFixture),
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
			job(w, 'publish').if = "github.ref == 'refs/heads/main' && github.event.inputs.dry_run != true";
		});
		expectRule(f, 'rw-dr1', '[dispatch on main, dry_run: true] runs publish');
	});

	test('hx-rs-n4 step-level gating only: the release job runs in a dry run', () => {
		const f = mutated(w => {
			const p = job(w, 'publish');
			p.needs = ['plan', 'prepublish-gate'];
			delete p.if;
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
});
