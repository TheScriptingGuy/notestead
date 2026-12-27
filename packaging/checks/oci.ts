// Reads an image saved as an OCI archive (`podman save --format oci-archive`, `buildx --output type=oci`): the reference, the config's
// labels and the layers, in order (ADR-0006 R-M5-S1 §2, G1, G5). No registry and no container engine. Node's type stripping runs it.
import { existsSync } from 'node:fs';
import { decodedBlob, listMembers, readMember, summarise } from './tar.ts';
import type { FileSummary, Member } from './tar.ts';
import { UsageError } from './common.ts';

export interface Layer {
	digest: string;
	member: Member;
}

export interface OciImage {
	archive: string;
	ref: string;
	labels: Record<string, string>;
	layers: Layer[];
}

interface Descriptor {
	mediaType?: string;
	digest: string;
	annotations?: Record<string, string>;
}

const blobPath = (digest: string): string => `blobs/${digest.replace(':', '/')}`;

export const openOci = (archive: string): OciImage => {
	if (!existsSync(archive)) throw new UsageError(`${archive} does not exist`);
	let members: Member[];
	try {
		members = listMembers(archive);
	} catch (error) {
		throw new UsageError(`${archive} is not a tar file (${(error as Error).message})`);
	}
	const byPath = new Map(members.map(m => [m.path, m]));
	const read = (path: string): Buffer => {
		const m = byPath.get(path);
		if (!m) throw new UsageError(`${archive} is not an OCI archive: it has no ${path} (the gate reads \`podman save --format oci-archive\` files)`);
		return readMember(archive, m);
	};
	const json = <T>(path: string): T => JSON.parse(read(path).toString('utf8')) as T;
	const index = json<{ manifests?: Descriptor[] }>('index.json');
	const first = index.manifests?.[0];
	if (!first) throw new UsageError(`${archive}: index.json lists no manifest`);
	const ref = first.annotations?.['org.opencontainers.image.ref.name'] ?? first.annotations?.['io.containerd.image.name'] ?? '';
	// A multi-platform image: take its first image manifest.
	let descriptor: Descriptor = first;
	for (let depth = 0; depth < 3 && /image\.index|manifest\.list/.test(descriptor.mediaType ?? ''); depth++) {
		const inner: { manifests?: Descriptor[] } = json<{ manifests?: Descriptor[] }>(blobPath(descriptor.digest));
		const next = inner.manifests?.[0];
		if (!next) throw new UsageError(`${archive}: an image index lists no manifest`);
		descriptor = next;
	}
	const manifest = json<{ config: Descriptor; layers: Descriptor[] }>(blobPath(descriptor.digest));
	const config = json<{ config?: { Labels?: Record<string, string> | null } }>(blobPath(manifest.config.digest));
	const layers = manifest.layers.map(l => {
		const member = byPath.get(blobPath(l.digest));
		if (!member) throw new UsageError(`${archive}: layer ${l.digest} is not in the archive`);
		return { digest: l.digest, member };
	});
	return { archive, ref, labels: config.config?.Labels ?? {}, layers };
};

export interface MergedFile {
	sha256: string;
	content?: Buffer;
}

// Every layer's files, in order, hashed. `onFile` sees each file of each layer (rule (a) reads every layer blob: a file an upper layer
// whites out is still published in the lower blob, R-M5-S1 §10). The result is the merged filesystem (whiteouts applied), with the
// bytes of the files `keep` named.
export const scanLayers = async (image: OciImage, keep: (path: string) => boolean, onFile: (layer: Layer, file: FileSummary) => void): Promise<Map<string, MergedFile>> => {
	const merged = new Map<string, MergedFile>();
	for (const layer of image.layers) {
		const source = decodedBlob(image.archive, { start: layer.member.offset, end: layer.member.offset + layer.member.size - 1 });
		await summarise(source, (path, size) => keep(path) && size <= 8 * 1024 * 1024, (file, entry) => {
			const slash = file.path.lastIndexOf('/');
			const dir = slash < 0 ? '' : file.path.slice(0, slash);
			const base = file.path.slice(slash + 1);
			onFile(layer, file);
			if (entry.type === 'file' && base === '.wh..wh..opq') {
				for (const key of [...merged.keys()]) if (dir === '' || key.startsWith(`${dir}/`)) merged.delete(key);
			} else if (base.startsWith('.wh.')) {
				const target = `${dir ? `${dir}/` : ''}${base.slice(4)}`;
				for (const key of [...merged.keys()]) if (key === target || key.startsWith(`${target}/`)) merged.delete(key);
			} else {
				merged.set(file.path, { sha256: file.sha256, ...(file.content ? { content: file.content } : {}) });
			}
		});
	}
	return merged;
};
