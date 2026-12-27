// M5-S2 harness self-tests (docs/test-plans/M5-S2.md §Harness): the fixtures are what the plan says they are, so a RED row fails
// because of the product, not the fixture.
//   hx-oci  a two-arch attested archive (tests/support/ociImages.ts) is a consistent OCI layout: every blob's name is its sha256,
//           each image entry has its platform and a config of the same architecture, each attestation manifest names an image
//           manifest of the index in vnd.docker.reference.digest, and its in-toto statements (SPDX, SLSA provenance) have that
//           manifest as their subject.
//   hx-cfg  an image's config carries the User, Env, Labels and history the spec gives (the inspect rows rely on them).
import { afterAll, describe, expect, test } from '@jest/globals';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { makeOciArchive, platforms, provenancePredicateType, spdxDocument, spdxPredicateType } from '../../support/ociImages.ts';
import { attested, headlessImage, headlessRef } from '../../support/m5s2.ts';
import { scratch } from '../../support/prepublish.ts';

const s = scratch('m5s2-harness');

interface Desc { digest: string; size: number; mediaType: string; platform?: { architecture: string; os: string }; annotations?: Record<string, string> }

const unpack = (archive: string): string => {
	const dir = s.dir('unpack');
	const r = spawnSync('tar', ['-xf', archive, '-C', dir], { timeout: 60_000, killSignal: 'SIGKILL' });
	if (r.status !== 0) throw new Error(`tar -x: ${String(r.stderr)}`);
	return dir;
};
const blobOf = (dir: string, digest: string): Buffer => readFileSync(join(dir, 'blobs', 'sha256', digest.replace(/^sha256:/, '')));

describe('M5-S2 harness self-tests (integration)', () => {
	afterAll(() => s.cleanup());

	test('hx-oci the two-arch attested archive is a consistent OCI layout with matching attestation subjects', () => {
		const dir = unpack(makeOciArchive(s, { ref: headlessRef, images: [
			headlessImage({ platform: platforms.amd64, attestations: attested(spdxDocument([{ name: 'ajv', version: '8.20.0' }])) }),
			headlessImage({ platform: platforms.arm64, attestations: attested() }),
		] }));
		const badBlobs = readdirSync(join(dir, 'blobs', 'sha256')).filter(n => createHash('sha256').update(readFileSync(join(dir, 'blobs', 'sha256', n))).digest('hex') !== n);
		const index = JSON.parse(readFileSync(join(dir, 'index.json'), 'utf8')) as { manifests: Desc[] };
		const imgs = index.manifests.filter(m => m.annotations?.['vnd.docker.reference.type'] !== 'attestation-manifest');
		const atts = index.manifests.filter(m => m.annotations?.['vnd.docker.reference.type'] === 'attestation-manifest');
		const archOk = imgs.map(m => {
			const manifest = JSON.parse(blobOf(dir, m.digest).toString()) as { config: Desc; layers: Desc[] };
			const config = JSON.parse(blobOf(dir, manifest.config.digest).toString()) as { architecture: string; rootfs: { diff_ids: string[] } };
			const diffOk = manifest.layers.every((l, n) => `sha256:${createHash('sha256').update(gunzipSync(blobOf(dir, l.digest))).digest('hex')}` === config.rootfs.diff_ids[n]);
			return config.architecture === m.platform?.architecture && diffOk;
		});
		const subjects = atts.map(a => {
			const manifest = JSON.parse(blobOf(dir, a.digest).toString()) as { layers: Desc[] };
			const statements = manifest.layers.map(l => JSON.parse(blobOf(dir, l.digest).toString()) as { predicateType: string; subject: { digest: { sha256: string } }[] });
			return {
				refersToImage: imgs.some(m => m.digest === a.annotations?.['vnd.docker.reference.digest']),
				types: statements.map(st => st.predicateType).sort(),
				subjectIsRef: statements.every(st => `sha256:${st.subject[0].digest.sha256}` === a.annotations?.['vnd.docker.reference.digest']),
			};
		});
		expect({ badBlobs, platforms: imgs.map(m => m.platform?.architecture), archOk, subjects }).toEqual({
			badBlobs: [],
			platforms: ['amd64', 'arm64'],
			archOk: [true, true],
			subjects: [0, 1].map(() => ({ refersToImage: true, types: [provenancePredicateType, spdxPredicateType].sort(), subjectIsRef: true })),
		});
	});

	test('hx-cfg the image config carries the spec\'s User, Env, Labels and history', () => {
		const dir = unpack(makeOciArchive(s, { ref: headlessRef, images: [headlessImage({ config: { user: '0:0', env: ['A=1'], history: ['RUN x'] } })] }));
		const index = JSON.parse(readFileSync(join(dir, 'index.json'), 'utf8')) as { manifests: Desc[] };
		const manifest = JSON.parse(blobOf(dir, index.manifests[0].digest).toString()) as { config: Desc };
		const config = JSON.parse(blobOf(dir, manifest.config.digest).toString()) as { config: { User?: string; Env: string[]; Labels: Record<string, string> }; history: { created_by: string }[] };
		expect({ user: config.config.User, env: config.config.Env, revision: /^[0-9a-f]{40}$/.test(config.config.Labels['org.opencontainers.image.revision'] ?? ''), history: config.history.map(h => h.created_by), ref: index.manifests[0].annotations?.['org.opencontainers.image.ref.name'] })
			.toEqual({ user: '0:0', env: ['A=1'], revision: true, history: ['RUN x'], ref: headlessRef });
	});
});
