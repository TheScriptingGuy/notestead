// Harness for M5-S2, multi-arch images (docs/test-plans/M5-S2.md; M5.md M5-AC4, M5-AC5, M5-AC20; ADR-0006 R-M5 §1, §3, §4).
// The checks are the product (`corepack yarn check:image <inspect|index|sbom|containerfile> …`, ci-cd's code in packaging/checks/,
// seam I1 of the plan); this module is the judge's side. It builds the artifacts the checks read at test time, runs a check as
// CI does, and reads its verdict.
//   - Images are OCI archives written by hand in the layout `podman save --format oci-archive` and BuildKit's
//     `--output type=oci` write: one index.json, gzip layers, an image config with User, Env, Labels and history.
//   - A multi-arch image is one index with a manifest per platform, plus BuildKit's attestation manifests (platform
//     unknown/unknown, annotations vnd.docker.reference.type=attestation-manifest and vnd.docker.reference.digest=<image manifest>)
//     whose in-toto layers carry an SPDX SBOM and a SLSA provenance statement for their subject.
//   - SBOMs are SPDX 2.3 JSON documents whose packages carry an npm purl (`pkg:npm/%40scope/name@version`), as BuildKit's
//     syft scanner writes them.
// No container engine and no registry are needed, so these rows run in ci.yml's integration layer.
// Shared by Jest (CommonJS through ts-jest): no __dirname, no import.meta.
import { spawnSync } from 'node:child_process';
import type { SpawnSyncReturns } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { findRepoRoot } from './repoRoot.ts';
import type { Scratch } from './prepublish.ts';

export const repo = findRepoRoot();
const sha256 = (data: Buffer | string): string => createHash('sha256').update(data).digest('hex');

const run = (cmd: string, args: string[], cwd?: string): SpawnSyncReturns<Buffer> => {
	const r = spawnSync(cmd, args, { cwd, timeout: 120_000, killSignal: 'SIGKILL', maxBuffer: 256 * 1024 * 1024 });
	if (r.status !== 0) throw new Error(`${cmd} ${args.join(' ')} failed (exit ${r.status}, signal ${r.signal}): ${String(r.stderr).slice(0, 2000)}`);
	return r;
};

const writeTree = (root: string, files: Record<string, Buffer | string>): void => {
	for (const [path, content] of Object.entries(files)) {
		const target = join(root, ...path.split('/'));
		mkdirSync(dirname(target), { recursive: true });
		writeFileSync(target, content);
	}
};

// ---- Image specs ----

export interface Layer {
	files: Record<string, Buffer | string>;
	// Paths an upper layer deletes (an OCI whiteout, `.wh.<name>`).
	whiteouts?: string[];
}

export interface Platform {
	architecture: 'amd64' | 'arm64' | string;
	os: string;
	variant?: string;
}

export interface ImageConfig {
	// The image config's `User`; undefined leaves it out (the engine's default is root).
	user?: string;
	env?: string[];
	labels?: Record<string, string>;
	// The config's `history` entries (`created_by` is what a build step ran, ARG values included).
	history?: string[];
}

export interface PlatformImage {
	platform: Platform;
	config: ImageConfig;
	layers: Layer[];
	// BuildKit's attestations for this image. undefined: none. `sbom`/`provenance` null: that statement is left out.
	attestations?: {
		sbom?: SpdxDocument | null;
		provenance?: Record<string, unknown> | null;
		// Overrides the statements' subject digest (an attestation for another manifest).
		subjectDigest?: string;
	};
}

export interface Descriptor {
	mediaType: string;
	digest: string;
	size: number;
	platform?: Platform;
	annotations?: Record<string, string>;
}

const blob = (layout: string, data: Buffer): { digest: string; size: number } => {
	const hex = sha256(data);
	writeFileSync(join(layout, 'blobs', 'sha256', hex), data);
	return { digest: `sha256:${hex}`, size: data.length };
};

const json = (value: unknown): Buffer => Buffer.from(JSON.stringify(value));

const layerBlob = (s: Scratch, layout: string, layer: Layer): { desc: { digest: string; size: number }; diffId: string } => {
	const root = s.dir('layer');
	const whiteouts = Object.fromEntries((layer.whiteouts ?? []).map(p => {
		const parts = p.split('/');
		return [[...parts.slice(0, -1), `.wh.${parts[parts.length - 1]}`].join('/'), ''];
	}));
	writeTree(root, { ...layer.files, ...whiteouts });
	const tops = readdirSync(root).sort();
	if (tops.length === 0) throw new Error('ociImages: an empty layer (give it at least one file)');
	const tar = run('tar', ['--create', '--file=-', `--directory=${root}`, '--format=posix', '--owner=0', '--group=0', '--numeric-owner', ...tops]).stdout;
	return { desc: blob(layout, gzipSync(tar)), diffId: `sha256:${sha256(tar)}` };
};

// Writes one image (config, layers, manifest) into `layout`; returns its manifest descriptor.
const writeImage = (s: Scratch, layout: string, img: PlatformImage): Descriptor => {
	const layers = img.layers.map(l => layerBlob(s, layout, l));
	const config = blob(layout, json({
		architecture: img.platform.architecture,
		os: img.platform.os,
		...(img.platform.variant ? { variant: img.platform.variant } : {}),
		config: {
			...(img.config.user === undefined ? {} : { User: img.config.user }),
			Env: img.config.env ?? ['PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin'],
			Labels: img.config.labels ?? {},
		},
		rootfs: { type: 'layers', diff_ids: layers.map(l => l.diffId) },
		history: (img.config.history ?? ['/bin/sh -c #(nop) ADD file:base in /']).map(c => ({ created: '2026-12-27T00:00:00Z', created_by: c })),
	}));
	const manifest = blob(layout, json({
		schemaVersion: 2,
		mediaType: 'application/vnd.oci.image.manifest.v1+json',
		config: { mediaType: 'application/vnd.oci.image.config.v1+json', ...config },
		layers: layers.map(l => ({ mediaType: 'application/vnd.oci.image.layer.v1.tar+gzip', ...l.desc })),
	}));
	return { mediaType: 'application/vnd.oci.image.manifest.v1+json', ...manifest, platform: img.platform };
};

export const spdxPredicateType = 'https://spdx.dev/Document';
export const provenancePredicateType = 'https://slsa.dev/provenance/v0.2';

export const provenancePredicate = (): Record<string, unknown> => ({
	builder: { id: 'https://github.com/TheScriptingGuy/notestead/.github/workflows/images.yml' },
	buildType: 'https://mobyproject.org/buildkit@v1',
	invocation: { configSource: { entryPoint: 'packages/headless/Containerfile' } },
	metadata: { buildInvocationID: 'm5s2-fixture', completeness: { parameters: true, environment: true, materials: false } },
	materials: [{ uri: 'pkg:docker/docker.io/library/node@22.23.3-bookworm-slim', digest: { sha256: '0'.repeat(64) } }],
});

// BuildKit's attestation manifest for `subject` (one in-toto layer per statement).
const writeAttestation = (layout: string, ref: string, subject: Descriptor, a: NonNullable<PlatformImage['attestations']>): Descriptor | undefined => {
	const subjectHex = (a.subjectDigest ?? subject.digest).replace(/^sha256:/, '');
	const platform = subject.platform as Platform;
	const statements: [string, unknown][] = [];
	if (a.sbom !== null) statements.push([spdxPredicateType, a.sbom ?? spdxDocument([])]);
	if (a.provenance !== null) statements.push([provenancePredicateType, a.provenance ?? provenancePredicate()]);
	if (statements.length === 0) return undefined;
	const layers = statements.map(([type, predicate]) => ({
		mediaType: 'application/vnd.in-toto+json',
		...blob(layout, json({
			_type: 'https://in-toto.io/Statement/v0.1',
			predicateType: type,
			subject: [{ name: `pkg:docker/${ref}?platform=${encodeURIComponent(`${platform.os}/${platform.architecture}`)}`, digest: { sha256: subjectHex } }],
			predicate,
		})),
		annotations: { 'in-toto.io/predicate-type': type },
	}));
	const config = blob(layout, json({ architecture: 'unknown', os: 'unknown', config: {}, rootfs: { type: 'layers', diff_ids: layers.map(l => l.digest) } }));
	const manifest = blob(layout, json({ schemaVersion: 2, mediaType: 'application/vnd.oci.image.manifest.v1+json', config: { mediaType: 'application/vnd.oci.image.config.v1+json', ...config }, layers }));
	return {
		mediaType: 'application/vnd.oci.image.manifest.v1+json',
		...manifest,
		platform: { architecture: 'unknown', os: 'unknown' },
		annotations: { 'vnd.docker.reference.digest': subject.digest, 'vnd.docker.reference.type': 'attestation-manifest' },
	};
};

export interface ArchiveSpec {
	ref: string;
	images: PlatformImage[];
}

// An OCI archive (a tar of an OCI layout) holding one index: each image's manifest (with its platform), then the attestation
// manifests. The index carries the reference in `org.opencontainers.image.ref.name` on each image manifest, as podman writes it.
export const makeOciArchive = (s: Scratch, spec: ArchiveSpec): string => {
	const layout = s.dir('oci');
	mkdirSync(join(layout, 'blobs', 'sha256'), { recursive: true });
	const manifests: Descriptor[] = [];
	const attestations: Descriptor[] = [];
	for (const img of spec.images) {
		const d = writeImage(s, layout, img);
		manifests.push({ ...d, annotations: { 'org.opencontainers.image.ref.name': spec.ref } });
		if (img.attestations) {
			const a = writeAttestation(layout, spec.ref, d, img.attestations);
			if (a) attestations.push(a);
		}
	}
	writeFileSync(join(layout, 'index.json'), JSON.stringify({ schemaVersion: 2, mediaType: 'application/vnd.oci.image.index.v1+json', manifests: [...manifests, ...attestations] }));
	writeFileSync(join(layout, 'oci-layout'), JSON.stringify({ imageLayoutVersion: '1.0.0' }));
	const out = join(s.dir('archive'), 'image.oci.tar');
	run('tar', ['--create', `--file=${out}`, `--directory=${layout}`, '--format=posix', 'blobs', 'index.json', 'oci-layout']);
	return out;
};

export const platforms: Record<'amd64' | 'arm64', Platform> = { amd64: { architecture: 'amd64', os: 'linux' }, arm64: { architecture: 'arm64', os: 'linux', variant: 'v8' } };
export const hostPlatform = (): Platform => (process.arch === 'arm64' ? platforms.arm64 : platforms.amd64);

// ---- SPDX ----

export interface SpdxPackage {
	name: string;
	version: string;
}

export interface SpdxDocument {
	spdxVersion: string;
	packages: Record<string, unknown>[];
	[key: string]: unknown;
}

export const npmPurl = (p: SpdxPackage): string => `pkg:npm/${p.name.startsWith('@') ? `%40${p.name.slice(1)}` : p.name}@${p.version}`;

export const spdxDocument = (packages: SpdxPackage[], extra: Record<string, unknown>[] = []): SpdxDocument => ({
	spdxVersion: 'SPDX-2.3',
	dataLicense: 'CC0-1.0',
	SPDXID: 'SPDXRef-DOCUMENT',
	name: 'm5s2-fixture',
	documentNamespace: 'https://example.invalid/spdx/m5s2-fixture',
	creationInfo: { created: '2026-12-27T00:00:00Z', creators: ['Tool: m5s2-fixture'] },
	packages: [
		...packages.map((p, n) => ({
			SPDXID: `SPDXRef-Package-npm-${n}`,
			name: p.name,
			versionInfo: p.version,
			downloadLocation: 'NOASSERTION',
			externalRefs: [{ referenceCategory: 'PACKAGE-MANAGER', referenceType: 'purl', referenceLocator: npmPurl(p) }],
		})),
		...extra,
	],
});

// A non-npm package as BuildKit's scanner lists base-image content (a Debian package), which the closure check ignores.
export const debPackage = (name: string, version: string): Record<string, unknown> => ({
	SPDXID: `SPDXRef-Package-deb-${name}`,
	name,
	versionInfo: version,
	downloadLocation: 'NOASSERTION',
	externalRefs: [{ referenceCategory: 'PACKAGE-MANAGER', referenceType: 'purl', referenceLocator: `pkg:deb/debian/${name}@${version}?arch=arm64` }],
});

// ---- Running a check ----

export interface CheckRun {
	status: number | null;
	output: string;
	// The rule tags the findings carry, sorted and unique: `M5-AC4 (<id>)`, `M5-AC5 (<id>)`, `M5-AC20 (<id>)`.
	rules: string[];
}

const tagPattern = /^(M5-AC(?:4|5|20) \([a-z-]+\)):/gm;

export const runCheck = (args: string[], env: Record<string, string> = {}): CheckRun => {
	const r = spawnSync('corepack', ['yarn', 'check:image', ...args], {
		cwd: repo, encoding: 'utf8', timeout: 10 * 60_000, killSignal: 'SIGKILL', maxBuffer: 64 * 1024 * 1024,
		env: { ...process.env, NO_COLOR: '1', FORCE_COLOR: '0', ...env },
	});
	const output = `${r.stdout ?? ''}${r.stderr ?? ''}`;
	if (/Couldn't find a script named "check:image"/.test(output)) {
		throw new Error('Missing feature (M5-S2 seam I1): the root package.json has no `check:image` script (`corepack yarn check:image <inspect|index|sbom|containerfile> …`, packaging/checks/)');
	}
	if (r.signal) throw new Error(`check:image was killed (${r.signal}) after 10 min: ${output.slice(-2000)}`);
	return { status: r.status, output, rules: [...new Set([...output.matchAll(tagPattern)].map(m => m[1]))].sort() };
};

export const verdict = (c: CheckRun): { status: number | null; rules: string[] } => ({ status: c.status, rules: c.rules });
export const findings = (c: CheckRun, tag: string): string[] => c.output.split('\n').filter(l => l.startsWith(`${tag}:`));
