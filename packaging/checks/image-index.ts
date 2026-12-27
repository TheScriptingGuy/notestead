// `check:image index <oci-archive> [--platforms <list>]` (M5-S2 seam I1; ADR-0006 R-M5-S2 §4; M5.md M5-AC4, M5-AC5): the merged
// multi-arch image, or one per-arch archive when --platforms names its platform.
//   M5-AC4 (platforms)         each wanted platform (default linux/amd64,linux/arm64) has exactly one image.
//   M5-AC4 (arch)              each image's own config says the platform its index entry claims (a mislabelled or emulated build fails).
//   M5-AC4 (same-build)        the images carry the same labels (one commit, one version, one pin).
//   M5-AC5 (sbom-attestation)  each image has an SPDX attestation whose subject is that image's manifest.
//   M5-AC5 (provenance)        each image has a SLSA provenance attestation (v0.2 or v1) whose subject is that image's manifest.
// Node's type stripping runs it: erasable syntax only.
import { UsageError } from './common.ts';
import { openArchive, platformName } from './image-oci.ts';
import type { ImageEntry } from './image-oci.ts';

export const defaultPlatforms = ['linux/amd64', 'linux/arm64'];

const spdx = (t: string): boolean => t === 'https://spdx.dev/Document' || t.startsWith('https://spdx.dev/Document/');
const slsa = (t: string): boolean => /^https:\/\/slsa\.dev\/provenance\/v(0\.2|1)$/.test(t);

export const checkIndex = (archivePath: string, wanted: string[] = defaultPlatforms): string[] => {
	const archive = openArchive(archivePath);
	const lines: string[] = [];
	for (const w of wanted) {
		const found = archive.images.filter(i => platformName(i.platform) === w);
		if (found.length === 0) lines.push(`M5-AC4 (platforms): the archive has no ${w} image (it has ${archive.images.map(i => platformName(i.platform)).join(', ') || 'none'})`);
		else if (found.length > 1) lines.push(`M5-AC4 (platforms): the archive has ${found.length} ${w} images, expected one`);
	}
	for (const i of archive.images) {
		const claimed = platformName(i.platform);
		const actual = `${i.config.os ?? '?'}/${i.config.architecture ?? '?'}`;
		if (claimed !== actual) lines.push(`M5-AC4 (arch): the ${claimed} entry's image config says ${actual}`);
	}
	if (archive.images.length > 1) {
		const keys = new Set(archive.images.flatMap(i => Object.keys(i.config.config?.Labels ?? {})));
		for (const key of [...keys].sort()) {
			const values = archive.images.map(i => (i.config.config?.Labels ?? {})[key]);
			if (new Set(values).size > 1) {
				lines.push(`M5-AC4 (same-build): label ${key} differs between ${archive.images.map((i, n) => `${platformName(i.platform)}=${JSON.stringify(values[n] ?? null)}`).join(' and ')}`);
			}
		}
	}
	const attestationFor = (image: ImageEntry, accept: (t: string) => boolean): boolean => archive.attestations
		.filter(a => a.forDigest === image.manifestDigest)
		.some(a => a.statements.some(s => accept(s.predicateType) && s.subjectDigests.includes(image.manifestDigest)));
	for (const i of archive.images) {
		const name = platformName(i.platform);
		if (!attestationFor(i, spdx)) lines.push(`M5-AC5 (sbom-attestation): the ${name} image has no SPDX SBOM attestation bound to its manifest ${i.manifestDigest.slice(0, 19)}`);
		if (!attestationFor(i, slsa)) lines.push(`M5-AC5 (provenance): the ${name} image has no SLSA provenance attestation bound to its manifest ${i.manifestDigest.slice(0, 19)}`);
	}
	return lines;
};

export const parsePlatforms = (value: string): string[] => {
	const list = value.split(',').map(s => s.trim()).filter(Boolean);
	if (list.length === 0 || list.some(p => !/^[a-z]+\/[a-z0-9]+$/.test(p))) throw new UsageError(`--platforms needs a comma list like linux/amd64,linux/arm64, not ${JSON.stringify(value)}`);
	return list;
};
