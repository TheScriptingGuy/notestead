// M5-S2 the merged multi-arch image (docs/test-plans/M5-S2.md; M5.md M5-AC4 "builds web and headless natively on x64 and arm64
// runners and merges a multi-arch manifest"; M5-AC5 "each image carries an SBOM and a provenance attestation").
//   `corepack yarn check:image index <oci-archive>` (seam I1): the archive holds one OCI index, the merged result of the per-arch
//   builds (Q6: merged without a registry). Tags: M5-AC4 (platforms), M5-AC4 (arch), M5-AC4 (same-build), M5-AC5 (sbom-attestation),
//   M5-AC5 (provenance).
//   ix00  control: linux/amd64 and linux/arm64 images, each with BuildKit's SBOM and provenance attestations for its own manifest, and
//         the same labels, pass. Run for both kinds.
//   ix-p1 NEG only linux/amd64: (platforms), naming linux/arm64. ix-p2 NEG two linux/amd64 entries and no arm64: (platforms).
//   ix-a1 NEG the arm64 entry's image config says amd64 (a mislabelled or emulated build): (arch), naming both values.
//   ix-l1 NEG the two images' revision labels differ (not one build of one commit): (same-build), naming the label.
//   ix-s1 NEG the arm64 image has no SBOM attestation: (sbom-attestation), naming linux/arm64.
//   ix-s2 NEG the amd64 image has no provenance attestation: (provenance), naming linux/amd64.
//   ix-s3 NEG the arm64 attestations name another manifest as their subject: (sbom-attestation) and (provenance), naming linux/arm64.
//   ix-64 usage: a path that does not exist exits 64.
//   ix-pp `--platforms <list>` (seam I1, for a per-arch archive before the merge; sr02 on the real archive): a lone attested amd64
//         image passes with `--platforms linux/amd64`; without its SBOM it fails (sbom-attestation); with `--platforms linux/arm64`
//         it fails (platforms), naming linux/arm64.
import { afterAll, describe, expect, jest, test } from '@jest/globals';
import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { findings, makeOciArchive, platforms, runCheck, verdict } from '../../support/ociImages.ts';
import type { ArchiveSpec, CheckRun, PlatformImage } from '../../support/ociImages.ts';
import { attested, headlessImage, headlessLabels, headlessRef, webImage, webRef } from '../../support/m5s2.ts';
import { fakeCommit, scratch } from '../../support/prepublish.ts';

jest.setTimeout(10 * 60_000);

const s = scratch('m5s2-index');

const pair = (make: (f: Parameters<typeof webImage>[0]) => PlatformImage): PlatformImage[] => [
	make({ platform: platforms.amd64, attestations: attested() }),
	make({ platform: platforms.arm64, attestations: attested() }),
];
const check = (images: PlatformImage[], ref = webRef): CheckRun => runCheck(['index', makeOciArchive(s, { ref, images } satisfies ArchiveSpec)]);

// An index whose arm64 entry points at an image whose config says amd64: both images are written as amd64, then the second
// entry's platform in index.json is rewritten to linux/arm64/v8 and the archive is rebuilt from the layout.
const makeMislabelled = (amd: PlatformImage, arm: PlatformImage): string => {
	const archive = makeOciArchive(s, { ref: webRef, images: [amd, { ...arm, platform: platforms.amd64 }] });
	const dir = s.dir('retag');
	const x = spawnSync('tar', ['-xf', archive, '-C', dir], { timeout: 60_000, killSignal: 'SIGKILL' });
	if (x.status !== 0) throw new Error(`tar -x failed: ${String(x.stderr)}`);
	const indexPath = join(dir, 'index.json');
	const index = JSON.parse(readFileSync(indexPath, 'utf8')) as { manifests: { platform?: unknown; annotations?: Record<string, string> }[] };
	const images = index.manifests.filter(m => m.annotations?.['vnd.docker.reference.type'] !== 'attestation-manifest');
	images[1].platform = platforms.arm64;
	writeFileSync(indexPath, JSON.stringify(index));
	const out = join(s.dir('retagged'), 'image.oci.tar');
	const c = spawnSync('tar', ['--create', `--file=${out}`, `--directory=${dir}`, '--format=posix', 'blobs', 'index.json', 'oci-layout'], { timeout: 60_000, killSignal: 'SIGKILL' });
	if (c.status !== 0) throw new Error(`tar -c failed: ${String(c.stderr)}`);
	return out;
};

const expectRules = (c: CheckRun, rules: string[], names: string[] = []): void => {
	expect({ ...verdict(c), output: JSON.stringify(c.rules) === JSON.stringify(rules) ? '' : c.output }).toEqual({ status: 1, rules, output: '' });
	const lines = rules.flatMap(r => findings(c, r)).join('\n');
	for (const n of names) expect({ names: n, found: lines.includes(n) }).toEqual({ names: n, found: true });
};

describe('M5-AC4, M5-AC5 check:image index on the merged multi-arch image (integration, OCI archives)', () => {
	afterAll(() => s.cleanup());

	test.each([
		['web', webImage],
		['headless', headlessImage],
	])('ix00 control: the %s index with amd64 and arm64, both attested, passes', (_kind, make) => {
		const c = check(pair(make));
		expect({ ...verdict(c), output: c.status === 0 ? '' : c.output }).toEqual({ status: 0, rules: [], output: '' });
	});

	test('ix-p1 NEG only linux/amd64: (platforms), naming linux/arm64', () => {
		expectRules(check([webImage({ platform: platforms.amd64, attestations: attested() })]), ['M5-AC4 (platforms)'], ['linux/arm64']);
	});

	test('ix-p2 NEG two linux/amd64 entries and no arm64: (platforms)', () => {
		expectRules(check([webImage({ platform: platforms.amd64, attestations: attested() }), webImage({ platform: platforms.amd64, attestations: attested(), extraLayers: [{ files: { 'x.txt': 'x\n' } }] })]), ['M5-AC4 (platforms)'], ['linux/arm64']);
	});

	test('ix-a1 NEG the arm64 entry\'s config says amd64: (arch), naming both', () => {
		const [amd, arm] = pair(webImage);
		const c = runCheck(['index', makeMislabelled(amd, arm)]);
		expectRules(c, ['M5-AC4 (arch)'], ['arm64', 'amd64']);
	});

	test('ix-l1 NEG the two images\' revision labels differ: (same-build), naming the label', () => {
		const [amd, arm] = pair(headlessImage);
		const other = { ...arm, config: { ...arm.config, labels: headlessLabels(fakeCommit('m5s2-other')) } };
		expectRules(check([amd, other]), ['M5-AC4 (same-build)'], ['org.opencontainers.image.revision']);
	});

	test('ix-s1 NEG the arm64 image has no SBOM attestation: (sbom-attestation), naming linux/arm64', () => {
		const [amd, arm] = pair(headlessImage);
		expectRules(check([amd, { ...arm, attestations: { ...attested(), sbom: null } }]), ['M5-AC5 (sbom-attestation)'], ['linux/arm64']);
	});

	test('ix-s2 NEG the amd64 image has no provenance attestation: (provenance), naming linux/amd64', () => {
		const [amd, arm] = pair(headlessImage);
		expectRules(check([{ ...amd, attestations: { ...attested(), provenance: null } }, arm]), ['M5-AC5 (provenance)'], ['linux/amd64']);
	});

	test('ix-s3 NEG the arm64 attestations name another manifest: (sbom-attestation) and (provenance), naming linux/arm64', () => {
		const [amd, arm] = pair(headlessImage);
		expectRules(check([amd, { ...arm, attestations: { ...attested(), subjectDigest: `sha256:${'1'.repeat(64)}` } }]), ['M5-AC5 (provenance)', 'M5-AC5 (sbom-attestation)'], ['linux/arm64']);
	});

	test('ix-64 usage: a path that does not exist exits 64', () => {
		expect(runCheck(['index', join(s.root, 'no-such.oci.tar')]).status).toBe(64);
	});

	test('ix-pp --platforms checks a per-arch archive: control passes, missing SBOM and wrong platform fail', () => {
		const lone = (sbom: boolean): string => makeOciArchive(s, { ref: headlessRef, images: [headlessImage({ platform: platforms.amd64, attestations: sbom ? attested() : { ...attested(), sbom: null } })] });
		const ok = runCheck(['index', lone(true), '--platforms', 'linux/amd64']);
		expect({ ...verdict(ok), output: ok.status === 0 ? '' : ok.output }).toEqual({ status: 0, rules: [], output: '' });
		expectRules(runCheck(['index', lone(false), '--platforms', 'linux/amd64']), ['M5-AC5 (sbom-attestation)'], ['linux/amd64']);
		expectRules(runCheck(['index', lone(true), '--platforms', 'linux/arm64']), ['M5-AC4 (platforms)'], ['linux/arm64']);
	});
});
