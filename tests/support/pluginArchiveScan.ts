// The plugin archive sniffer (docs/test-plans/M2-S12a.md, Harness items pas-01…04; M2-AC28). A file is a plugin archive by its
// content, whatever its name: a tar (ustar/GNU magic at offset 257, or, for a v7 archive without magic, a valid header checksum)
// whose entries include a root `manifest.json` (also `./manifest.json`), directly or inside one gzip layer. Every `*.jpl` name is a
// hit too. Used for the git tree (M2-AC28-R01/R02), the `web` image (M2-AC28-C01), the upload gate (ug-jpl-*) and the release
// smoke. Shared by Jest (CommonJS), Playwright and node:test (ESM): no __dirname, no import.meta.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { headerChecksumOk, tarRecords } from './tarRecords.ts';

export type ArchiveReason = 'plugin archive' | 'plugin archive (gzip)' | '.jpl name';
export interface ArchiveHit { path: string; reasons: ArchiveReason[] }

// No real plugin comes near this once unzipped (the largest in the official repository is 84 MB, M2-S12a F7).
const maxGunzipBytes = 512 * 1024 * 1024;

const looksLikeTar = (buf: Buffer): boolean => {
	if (buf.length < 512) return false;
	const magic = buf.subarray(257, 262).toString('latin1');
	if (magic === 'ustar') return true;
	// v7: no magic; a name, and a header checksum that adds up
	return buf[0] !== 0 && headerChecksumOk(buf.subarray(0, 512));
};

const hasRootManifest = (buf: Buffer): boolean => {
	if (!looksLikeTar(buf)) return false;
	let entries;
	try {
		entries = tarRecords(buf).entries;
	} catch {
		return false;
	}
	return entries.some(e => (e.typeflag === '0' || e.typeflag === '7') && (e.name === 'manifest.json' || e.name === './manifest.json'));
};

const isGzip = (buf: Buffer): boolean => buf.length >= 2 && buf[0] === 0x1f && buf[1] === 0x8b;

// The archive kind of a buffer, or undefined.
export const pluginArchiveKind = (buf: Buffer): 'plugin archive' | 'plugin archive (gzip)' | undefined => {
	if (hasRootManifest(buf)) return 'plugin archive';
	if (isGzip(buf)) {
		try {
			if (hasRootManifest(gunzipSync(buf, { maxOutputLength: maxGunzipBytes }))) return 'plugin archive (gzip)';
		} catch {
			return undefined;
		}
	}
	return undefined;
};

export const isPluginArchive = (buf: Buffer): boolean => pluginArchiveKind(buf) !== undefined;

const reasonsFor = (path: string, data: () => Buffer): ArchiveReason[] => {
	const reasons: ArchiveReason[] = [];
	const kind = pluginArchiveKind(data());
	if (kind) reasons.push(kind);
	if (/\.jpl$/i.test(path)) reasons.push('.jpl name');
	return reasons;
};

// Files of a tree (paths relative to `root`, for example from `git ls-files`), in the given order.
export const scanFiles = (root: string, relPaths: string[]): ArchiveHit[] => relPaths.flatMap(path => {
	const reasons = reasonsFor(path, () => readFileSync(join(root, path)));
	return reasons.length > 0 ? [{ path, reasons }] : [];
});

// The regular members of a tar holding a whole filesystem (`podman export`), by their path in that filesystem.
export const scanTarMembers = (outer: Buffer): ArchiveHit[] => tarRecords(outer).entries
	.filter(e => e.typeflag === '0' || e.typeflag === '7')
	.flatMap(e => {
		const path = e.name.replace(/^\.\//, '');
		const reasons = reasonsFor(path, () => e.content);
		return reasons.length > 0 ? [{ path, reasons }] : [];
	});
