// Reads an OCI archive that holds one image or a multi-arch index, in either layout: the flat index.json podman and our merge write, or
// the nested one BuildKit's `--output type=oci` writes (index.json -> an index blob -> image manifests plus attestation manifests).
// M5-S2 (ADR-0006 R-M5-S2 §3, §4); no registry and no container engine. Node's type stripping runs it: erasable syntax only.
import { existsSync } from 'node:fs';
import { listMembers, readMember } from './tar.ts';
import type { Member } from './tar.ts';
import { UsageError } from './common.ts';

export interface Platform {
	os: string;
	architecture: string;
	variant?: string;
}

interface Descriptor {
	mediaType?: string;
	digest: string;
	size?: number;
	platform?: Platform;
	annotations?: Record<string, string>;
}

export interface ImageConfig {
	architecture?: string;
	os?: string;
	config?: { User?: string; Env?: string[] | null; Labels?: Record<string, string> | null };
	history?: { created_by?: string }[];
}

export interface ImageEntry {
	manifestDigest: string;
	platform: Platform;
	ref: string;
	config: ImageConfig;
	layers: { digest: string; member: Member }[];
}

export interface AttestationStatement {
	predicateType: string;
	subjectDigests: string[];
	// The predicate is parsed on demand (an SBOM can be tens of MB).
	predicate: () => unknown;
}

export interface AttestationEntry {
	// The image manifest the attestation manifest says it belongs to (vnd.docker.reference.digest).
	forDigest: string;
	statements: AttestationStatement[];
}

export interface OciArchive {
	archive: string;
	images: ImageEntry[];
	attestations: AttestationEntry[];
	readBlob: (digest: string) => Buffer;
}

const blobPath = (digest: string): string => `blobs/${digest.replace(':', '/')}`;
const isIndex = (d: Descriptor): boolean => /image\.index|manifest\.list/.test(d.mediaType ?? '');
export const platformName = (p: Platform): string => `${p.os}/${p.architecture}`;

export const openArchive = (archive: string): OciArchive => {
	if (!existsSync(archive)) throw new UsageError(`${archive} does not exist`);
	let members: Member[];
	try {
		members = listMembers(archive);
	} catch (error) {
		throw new UsageError(`${archive} is not a tar file (${(error as Error).message})`);
	}
	const byPath = new Map(members.map(m => [m.path, m]));
	const readPath = (path: string): Buffer => {
		const m = byPath.get(path);
		if (!m) throw new UsageError(`${archive} is not an OCI archive: it has no ${path}`);
		return readMember(archive, m);
	};
	const readBlob = (digest: string): Buffer => readPath(blobPath(digest));
	const json = <T>(digest: string): T => JSON.parse(readBlob(digest).toString('utf8')) as T;
	let top: { manifests?: Descriptor[] };
	try {
		top = JSON.parse(readPath('index.json').toString('utf8')) as { manifests?: Descriptor[] };
	} catch (error) {
		if (error instanceof UsageError) throw error;
		throw new UsageError(`${archive}: index.json is not JSON`);
	}
	if (!top.manifests || top.manifests.length === 0) throw new UsageError(`${archive}: index.json lists no manifest`);

	// Every manifest descriptor in the archive, nested indexes flattened; a descriptor under an index inherits the index's ref name.
	const flat: { d: Descriptor; ref: string }[] = [];
	const walk = (ds: Descriptor[], ref: string, depth: number): void => {
		for (const d of ds) {
			const r = d.annotations?.['org.opencontainers.image.ref.name'] ?? d.annotations?.['io.containerd.image.name'] ?? ref;
			if (isIndex(d) && depth < 4) walk(json<{ manifests?: Descriptor[] }>(d.digest).manifests ?? [], r, depth + 1);
			else flat.push({ d, ref: r });
		}
	};
	walk(top.manifests, '', 0);

	const images: ImageEntry[] = [];
	const attestations: AttestationEntry[] = [];
	for (const { d, ref } of flat) {
		const manifest = json<{ config: Descriptor; layers: (Descriptor & { annotations?: Record<string, string> })[] }>(d.digest);
		if (d.annotations?.['vnd.docker.reference.type'] === 'attestation-manifest') {
			const statements = manifest.layers.map((l): AttestationStatement => {
				const raw = readBlob(l.digest);
				const head = JSON.parse(raw.toString('utf8')) as { predicateType?: string; subject?: { digest?: { sha256?: string } }[] };
				return {
					predicateType: head.predicateType ?? l.annotations?.['in-toto.io/predicate-type'] ?? '',
					subjectDigests: (head.subject ?? []).map(s => `sha256:${s.digest?.sha256 ?? ''}`),
					predicate: () => (JSON.parse(raw.toString('utf8')) as { predicate?: unknown }).predicate,
				};
			});
			attestations.push({ forDigest: d.annotations['vnd.docker.reference.digest'] ?? '', statements });
			continue;
		}
		const config = json<ImageConfig>(manifest.config.digest);
		const platform: Platform = d.platform ?? { os: config.os ?? 'unknown', architecture: config.architecture ?? 'unknown' };
		if (platform.os === 'unknown' && platform.architecture === 'unknown') continue;
		const layers = manifest.layers.map(l => {
			const member = byPath.get(blobPath(l.digest));
			if (!member) throw new UsageError(`${archive}: layer ${l.digest} is not in the archive`);
			return { digest: l.digest, member };
		});
		images.push({ manifestDigest: d.digest, platform, ref, config, layers });
	}
	return { archive, images, attestations, readBlob };
};
