// The M2-AC32 real-plugin pins (ADR-0011 R14; docs/test-plans/M2-S12b.md §M2-AC32): tests/fixtures/plugins/real-plugins.json holds
// metadata only. Each plugin is fetched from the official repository at a fixed commit and checked against its sha256 before anything
// runs; a mismatch is "plugin changed upstream". Shared by the Playwright spec and the node:test check rp-01 (erasable TypeScript).
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { findRepoRoot } from './repoRoot.ts';

export const officialRepository = 'joplin/plugins';
// M2-AC32's three plugins (docs/backlog/M2.md §M2-S12): two that run a menu command, one the repackager refuses.
export const pinnedIds = ['net.rmusin.joplin-table-formatter', 'io.github.jackgruber.copytags', 'io.github.jackgruber.backup'];

export interface PluginPin {
	id: string;
	version: string;
	sha256: string;
	publishHash: string;
	commit: string;
	role: 'run' | 'refused' | 'pending';
	command?: { name: string; label: string };
	module?: string;
	entry?: string;
	question?: string;
	url?: string;
}

export interface PinFile { repository: string; plugins: PluginPin[] }

export const pinFilePath = (): string => join(findRepoRoot(), 'tests', 'fixtures', 'plugins', 'real-plugins.json');
export const readPins = (path = pinFilePath()): PinFile => JSON.parse(readFileSync(path, 'utf8')) as PinFile;

// The only place a plugin is downloaded from (upstream's repository client falls back to the same path, RepositoryApi.ts:187).
export const pinUrl = (pin: Pick<PluginPin, 'id' | 'commit'>): string => `https://raw.githubusercontent.com/${officialRepository}/${pin.commit}/plugins/${pin.id}/plugin.jpl`;

// Everything wrong with a pin file, or [] (rp-01).
export const pinProblems = (doc: unknown): string[] => {
	const problems: string[] = [];
	const file = doc as Partial<PinFile> | null;
	if (!file || typeof file !== 'object') return ['the pin file is not an object'];
	if (file.repository !== officialRepository) problems.push(`repository must be ${officialRepository} (got ${JSON.stringify(file.repository)})`);
	const plugins = Array.isArray(file.plugins) ? file.plugins : [];
	if (!Array.isArray(file.plugins)) problems.push('plugins must be a list');
	const ids = plugins.map(p => p?.id);
	if (JSON.stringify([...ids].sort()) !== JSON.stringify([...pinnedIds].sort())) problems.push(`the pinned ids must be exactly ${pinnedIds.join(', ')} (got ${JSON.stringify(ids)})`);
	for (const p of plugins) {
		const at = `pin ${JSON.stringify(p?.id)}`;
		if (!p || typeof p !== 'object') {
			problems.push('a pin is not an object');
			continue;
		}
		if (typeof p.version !== 'string' || !/^\d+\.\d+\.\d+$/.test(p.version)) problems.push(`${at}: version must be x.y.z`);
		if (typeof p.sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(p.sha256)) problems.push(`${at}: sha256 must be 64 lowercase hex digits`);
		if (p.publishHash !== `sha256:${p.sha256}`) problems.push(`${at}: publishHash must be "sha256:" + sha256`);
		if (typeof p.commit !== 'string' || !/^[0-9a-f]{40}$/.test(p.commit)) problems.push(`${at}: commit must be a full joplin/plugins commit (40 hex digits)`);
		if (p.url !== undefined && p.url !== pinUrl(p)) problems.push(`${at}: a url other than the official repository's (${String(p.url)})`);
		if (p.role === 'run') {
			if (typeof p.command?.name !== 'string' || p.command.name === '' || typeof p.command.label !== 'string' || p.command.label === '') problems.push(`${at}: a run pin needs command.name and command.label`);
		} else if (p.role === 'refused') {
			if (typeof p.module !== 'string' || typeof p.entry !== 'string') problems.push(`${at}: a refused pin needs module and entry`);
		} else if (p.role === 'pending') {
			if (typeof p.question !== 'string' || p.question === '') problems.push(`${at}: a pending pin needs the open question`);
		} else {
			problems.push(`${at}: role must be run, refused or pending`);
		}
	}
	return problems;
};

export const sha256Hex = (b: Uint8Array): string => createHash('sha256').update(b).digest('hex');

// Downloads a pinned plugin into `dir` (a temp dir the caller removes) and checks its sha256 first.
export const downloadPinned = async (pin: PluginPin, dir: string): Promise<{ path: string; bytes: Buffer }> => {
	const url = pinUrl(pin);
	const response = await fetch(url, { signal: AbortSignal.timeout(120_000), headers: { 'user-agent': 'notestead-tests' } });
	if (!response.ok) throw new Error(`downloading ${pin.id} ${pin.version} from ${url}: HTTP ${response.status}`);
	const bytes = Buffer.from(await response.arrayBuffer());
	const got = sha256Hex(bytes);
	if (got !== pin.sha256) throw new Error(`plugin changed upstream: ${pin.id} expected ${pin.sha256} got ${got}`);
	const path = join(dir, `${pin.id}.jpl`);
	writeFileSync(path, bytes);
	return { path, bytes };
};

// NET04's comparison with master's manifests.json, or [] when every pin still matches.
export const driftOf = (pins: PluginPin[], manifests: Record<string, { version?: string; _publish_hash?: string } | undefined>): string[] =>
	pins.flatMap(p => {
		const current = manifests[p.id];
		if (!current) return [`plugin changed upstream: ${p.id} ${p.version} → (no longer in manifests.json)`];
		return current.version === p.version && current._publish_hash === p.publishHash ? [] : [`plugin changed upstream: ${p.id} ${p.version} → ${current.version ?? '(none)'}`];
	});
