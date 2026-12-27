// `check:image inspect <web|headless> <oci-archive> --base <oci-archive> [--secret-allowlist <json>]` (M5-S2 seam I1; ADR-0006 R-M5-S2
// §2, §3; M5.md M5-AC4 non-root and no secrets, M5-AC5 strict labels):
//   M5-AC4 (non-root)    the image config's USER is a numeric, non-zero UID (the GID may be anything; a user name fails).
//   M5-AC4 (secrets)     gitleaks (pinned, --no-git --redact) over every layer that is not the base's, over Env and over the history,
//                        plus our path rule (.env, .env.*, SSH private keys, *.pem and *.key files holding a PRIVATE KEY block).
//                        A finding names its rule (`gitleaks:<rule>` or `path:<rule>`) and the place, never the value.
//   M5-AC5 (base-labels) every org.opencontainers.image.* label the base image sets carries our value in the image.
// A layer whose digest is one of the base image's is the base's content (a pinned upstream image) and is not scanned. A secret an upper
// layer deletes is still in the lower layer's blob, so each layer is scanned on its own. Node's type stripping runs it.
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { UsageError } from './common.ts';
import { scanDirectory } from './gitleaks.ts';
import { openArchive, platformName } from './image-oci.ts';
import type { ImageEntry, OciArchive } from './image-oci.ts';
import { decodedBlob, readTar } from './tar.ts';

export interface AllowEntry {
	path: string;
	sha256: string;
	reason: string;
}

const defaultAllowlist = join(import.meta.dirname, 'secret-allowlist.json');

// An entry needs a file path, the file's sha256 and a reason; a directory or a path alone is a usage error (exit 64).
export const readAllowlist = (file: string): AllowEntry[] => {
	let data: unknown;
	try {
		data = JSON.parse(readFileSync(file, 'utf8'));
	} catch (error) {
		throw new UsageError(`--secret-allowlist ${file} cannot be read as JSON (${(error as Error).message})`);
	}
	if (!Array.isArray(data)) throw new UsageError(`${file} must be a JSON array of { path, sha256, reason }`);
	return data.map((e: unknown, n) => {
		const x = (e ?? {}) as Record<string, unknown>;
		const where = `${file} entry ${n}`;
		if (typeof x.path !== 'string' || x.path === '' || x.path.endsWith('/')) throw new UsageError(`${where}: path must be one file's path, not a directory`);
		if (typeof x.sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(x.sha256)) throw new UsageError(`${where}: sha256 (the file's, 64 lowercase hex) is required`);
		if (typeof x.reason !== 'string' || x.reason.trim() === '') throw new UsageError(`${where}: a reason is required`);
		return { path: x.path.replace(/^\/+/, ''), sha256: x.sha256, reason: x.reason };
	});
};

const isNonRoot = (user: string | undefined): boolean => {
	const m = /^(\d+)(?::.*)?$/.exec(user ?? '');
	return m !== null && Number(m[1]) !== 0;
};

const pathRule = (path: string, content: () => Buffer): string | undefined => {
	const base = path.slice(path.lastIndexOf('/') + 1);
	if (base === '.env' || base.startsWith('.env.')) return 'dotenv-file';
	if (['id_rsa', 'id_ed25519', 'id_ecdsa'].includes(base)) return 'ssh-private-key';
	if (/\.(pem|key)$/i.test(base) && /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/.test(content().toString('latin1'))) return 'private-key-file';
	return undefined;
};

interface SecretFinding {
	rule: string;
	place: string;
	// The file's path inside the layer, for the allow-list.
	file?: string;
	sha256?: string;
}

const maxWrite = 25 * 1024 * 1024;

// Writes one layer's regular files under `dir` (never outside it); returns the path-rule findings.
const extractLayer = async (archive: string, layer: ImageEntry['layers'][number], dir: string): Promise<{ path: string; rule: string; sha256: string }[]> => {
	const hits: { path: string; rule: string; sha256: string }[] = [];
	const source = decodedBlob(archive, { start: layer.member.offset, end: layer.member.offset + layer.member.size - 1 });
	await readTar(source, entry => {
		if (entry.type !== 'file' || entry.path.split('/').includes('..')) return undefined;
		const base = entry.path.slice(entry.path.lastIndexOf('/') + 1);
		if (base.startsWith('.wh.') || entry.size > maxWrite) return undefined;
		const parts: Buffer[] = [];
		return {
			write: chunk => {
				parts.push(Buffer.from(chunk));
			},
			end: () => {
				const content = Buffer.concat(parts);
				const target = join(dir, entry.path);
				mkdirSync(dirname(target), { recursive: true });
				writeFileSync(target, content);
				const rule = pathRule(entry.path, () => content);
				if (rule) hits.push({ path: entry.path, rule, sha256: createHash('sha256').update(content).digest('hex') });
			},
		};
	});
	return hits;
};

// One gitleaks run per image: Env and history under meta/, each scanned layer under layer-<n>/ (a rule set compiles on every start, so
// one run is much cheaper than one per layer).
const scanSecrets = async (image: ImageEntry, base: OciArchive, archive: string): Promise<SecretFinding[]> => {
	const out: SecretFinding[] = [];
	const baseLayers = new Set(base.images.flatMap(b => b.layers.map(l => l.digest)));
	const work = mkdtempSync(join(tmpdir(), 'nst-inspect-'));
	try {
		const meta = join(work, 'meta');
		mkdirSync(meta);
		writeFileSync(join(meta, 'Env'), `${(image.config.config?.Env ?? []).join('\n')}\n`);
		writeFileSync(join(meta, 'history'), `${(image.config.history ?? []).map(h => h.created_by ?? '').join('\n')}\n`);
		const scanned: { dir: string; where: string }[] = [];
		for (const layer of image.layers) {
			if (baseLayers.has(layer.digest)) continue;
			const dir = `layer-${scanned.length}`;
			mkdirSync(join(work, dir));
			const where = `layer ${layer.digest.slice(0, 19)}`;
			scanned.push({ dir, where });
			for (const hit of await extractLayer(archive, layer, join(work, dir))) out.push({ rule: `path:${hit.rule}`, place: `${where}, ${hit.path}`, file: hit.path, sha256: hit.sha256 });
		}
		for (const leak of await scanDirectory(work)) {
			if (leak.file === 'meta/Env') out.push({ rule: `gitleaks:${leak.rule}`, place: 'Env' });
			else if (leak.file === 'meta/history') out.push({ rule: `gitleaks:${leak.rule}`, place: 'history' });
			else {
				const layer = scanned.find(l => leak.file.startsWith(`${l.dir}/`));
				if (!layer) continue;
				const file = leak.file.slice(layer.dir.length + 1);
				const abs = join(work, leak.file);
				const sha256 = existsSync(abs) ? createHash('sha256').update(readFileSync(abs)).digest('hex') : undefined;
				out.push({ rule: `gitleaks:${leak.rule}`, place: `${layer.where}, ${file}`, file, ...(sha256 ? { sha256 } : {}) });
			}
		}
	} finally {
		rmSync(work, { recursive: true, force: true });
	}
	return out;
};

export const inspectImage = async (kind: string, archivePath: string, basePath: string, allowlistPath?: string): Promise<string[]> => {
	const allow = readAllowlist(allowlistPath ?? defaultAllowlist);
	const image = openArchive(archivePath);
	const base = openArchive(basePath);
	if (image.images.length === 0) throw new UsageError(`${archivePath} holds no image`);
	const lines: string[] = [];
	const baseLabels = Object.assign({}, ...base.images.map(b => b.config.config?.Labels ?? {})) as Record<string, string>;
	for (const entry of image.images) {
		const name = platformName(entry.platform);
		const user = entry.config.config?.User;
		if (!isNonRoot(user)) lines.push(`M5-AC4 (non-root): the ${kind} image (${name}) runs with User ${JSON.stringify(user ?? '')}; it needs a numeric, non-zero UID (for example 1000:1000)`);
		const labels = entry.config.config?.Labels ?? {};
		for (const [key, baseValue] of Object.entries(baseLabels)) {
			if (!key.startsWith('org.opencontainers.image.')) continue;
			if (labels[key] === undefined) lines.push(`M5-AC5 (base-labels): the ${kind} image (${name}) does not set ${key}, so the base image's value survives`);
			else if (labels[key] === baseValue) lines.push(`M5-AC5 (base-labels): the ${kind} image (${name}) label ${key} is the base image's value, not ours`);
		}
		for (const f of await scanSecrets(entry, base, archivePath)) {
			if (f.file !== undefined && f.sha256 !== undefined && allow.some(a => a.path === f.file && a.sha256 === f.sha256)) continue;
			lines.push(`M5-AC4 (secrets): ${f.rule} in the ${kind} image (${name}), ${f.place}`);
		}
	}
	return lines;
};
