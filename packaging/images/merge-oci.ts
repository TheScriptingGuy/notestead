// Merges per-arch OCI archives (`docker buildx build --output type=oci`, one platform each, with BuildKit's attestation manifests) into
// one multi-arch OCI archive, without a registry (M5-S2, ADR-0006 R-M5-S2 §4; plan Q6). The result is an OCI layout whose index.json has
// one entry, an index blob that lists every image manifest (with its platform) and every attestation manifest, so a later publish
// (M5-S3) can copy it with skopeo. Blobs are content-addressed, so the merge is a union. Nothing here talks to a network.
//   node packaging/images/merge-oci.ts --out <merged.oci.tar> [--ref <reference>] <archive> <archive>...
// Exit 0: written. 64: a wrong call. 1: an archive that cannot be merged (two images for one platform, an unreadable layout).
// Node's type stripping runs it: erasable syntax only.
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

interface Descriptor {
	mediaType: string;
	digest: string;
	size: number;
	platform?: { os: string; architecture: string; variant?: string };
	annotations?: Record<string, string>;
}

const usage = 'usage: node packaging/images/merge-oci.ts --out <merged.oci.tar> [--ref <reference>] <archive> <archive>...';
const fail = (message: string, code = 1): never => {
	process.stderr.write(`merge-oci: ${message}\n${code === 64 ? `${usage}\n` : ''}`);
	return process.exit(code);
};

const tar = (args: string[]): void => {
	const r = spawnSync('tar', args, { encoding: 'utf8', timeout: 20 * 60_000, killSignal: 'SIGKILL' });
	if (r.status !== 0) fail(`tar ${args[0]} failed: ${r.stderr}`);
};

const argv = process.argv.slice(2);
let out: string | undefined;
let ref: string | undefined;
const inputs: string[] = [];
for (let i = 0; i < argv.length; i++) {
	if (argv[i] === '--out' && argv[i + 1] !== undefined) out = argv[++i];
	else if (argv[i] === '--ref' && argv[i + 1] !== undefined) ref = argv[++i];
	else if (argv[i].startsWith('--')) fail(`unknown option ${argv[i]}`, 64);
	else inputs.push(argv[i]);
}
if (out === undefined) fail('--out is required', 64);
if (inputs.length < 2) fail('give at least two archives to merge', 64);
for (const f of inputs) if (!existsSync(f)) fail(`${f} does not exist`, 64);

const work = mkdtempSync(join(tmpdir(), 'nst-merge-oci-'));
try {
	const merged = join(work, 'merged');
	mkdirSync(join(merged, 'blobs', 'sha256'), { recursive: true });
	const leaves: Descriptor[] = [];
	inputs.forEach((archive, n) => {
		const dir = join(work, `in-${n}`);
		mkdirSync(dir);
		tar(['-xf', resolve(archive), '-C', dir]);
		const blobs = join(dir, 'blobs', 'sha256');
		for (const name of readdirSync(blobs)) {
			const target = join(merged, 'blobs', 'sha256', name);
			if (!existsSync(target)) copyFileSync(join(blobs, name), target);
		}
		const readJson = <T>(path: string): T => JSON.parse(readFileSync(path, 'utf8')) as T;
		const blobJson = <T>(digest: string): T => readJson<T>(join(blobs, digest.replace(/^sha256:/, '')));
		const walk = (ds: Descriptor[], depth: number): void => {
			for (const d of ds) {
				if (/image\.index|manifest\.list/.test(d.mediaType) && depth < 4) {
					const inner = blobJson<{ manifests?: Descriptor[] }>(d.digest);
					const name = d.annotations?.['org.opencontainers.image.ref.name'];
					if (name !== undefined && ref === undefined) ref = name;
					walk(inner.manifests ?? [], depth + 1);
				} else {
					const name = d.annotations?.['org.opencontainers.image.ref.name'];
					if (name !== undefined && ref === undefined) ref = name;
					const annotations = Object.fromEntries(Object.entries(d.annotations ?? {}).filter(([k]) => k !== 'org.opencontainers.image.ref.name'));
					leaves.push({ ...d, ...(Object.keys(annotations).length > 0 ? { annotations } : {}) });
				}
			}
		};
		walk(readJson<{ manifests?: Descriptor[] }>(join(dir, 'index.json')).manifests ?? [], 0);
		rmSync(dir, { recursive: true, force: true });
	});
	const isAttestation = (d: Descriptor): boolean => d.annotations?.['vnd.docker.reference.type'] === 'attestation-manifest';
	const images = leaves.filter(d => !isAttestation(d));
	const seen = new Set<string>();
	for (const d of images) {
		const p = d.platform ? `${d.platform.os}/${d.platform.architecture}` : '';
		if (p === '') fail(`an image manifest (${d.digest}) has no platform`);
		if (seen.has(p)) fail(`two archives hold a ${p} image`);
		seen.add(p);
	}
	const unique = (ds: Descriptor[]): Descriptor[] => [...new Map(ds.map(d => [d.digest, d])).values()];
	const index = Buffer.from(JSON.stringify({ schemaVersion: 2, mediaType: 'application/vnd.oci.image.index.v1+json', manifests: [...unique(images), ...unique(leaves.filter(isAttestation))] }));
	const digest = createHash('sha256').update(index).digest('hex');
	writeFileSync(join(merged, 'blobs', 'sha256', digest), index);
	writeFileSync(join(merged, 'index.json'), JSON.stringify({
		schemaVersion: 2,
		mediaType: 'application/vnd.oci.image.index.v1+json',
		manifests: [{ mediaType: 'application/vnd.oci.image.index.v1+json', digest: `sha256:${digest}`, size: index.length, ...(ref === undefined ? {} : { annotations: { 'org.opencontainers.image.ref.name': ref } }) }],
	}));
	writeFileSync(join(merged, 'oci-layout'), JSON.stringify({ imageLayoutVersion: '1.0.0' }));
	mkdirSync(resolve(out as string, '..'), { recursive: true });
	tar(['--create', `--file=${resolve(out as string)}`, `--directory=${merged}`, '--format=posix', 'blobs', 'index.json', 'oci-layout']);
	process.stdout.write(`merge-oci: wrote ${resolve(out as string)} (${[...seen].join(', ')}; ${leaves.length - images.length} attestation manifest(s))\n`);
} finally {
	rmSync(work, { recursive: true, force: true });
}
