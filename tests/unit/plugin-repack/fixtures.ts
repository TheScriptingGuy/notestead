// Synthetic plugin fixtures of the M2-S12a unit tests (docs/test-plans/M2-S12a.md, "Synthetic fixtures"): built in memory by our
// own tar writers, never committed. Every fixture plugin is ours: its own id (org.notestead.test.scan-<case>), author "Notestead
// tests" and an SPDX line in each JavaScript entry. The GNU tar variants (long names, pax records, directories, modes, LICENSE,
// NOTICE) are what real .jpl producers emit, which our writer does not; they are built in a temp dir by the system's GNU tar.
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { findRepoRoot } from '../../support/repoRoot.ts';
import { ustar, ustarRaw } from '../../support/ustar.ts';
import type { RawTarEntry } from '../../support/ustar.ts';

export const spdx = '// SPDX-License-Identifier: AGPL-3.0-or-later\n';

export const fixtureManifest = (name: string, extra: Record<string, unknown> = {}): Record<string, unknown> => ({
	manifest_version: 1,
	id: `org.notestead.test.scan-${name}`,
	name: `Notestead scan fixture ${name}`,
	version: '1.0.0',
	app_min_version: '3.5',
	author: 'Notestead tests',
	description: `Notestead test fixture (M2-S12a): ${name}`,
	...extra,
});

const json = (value: unknown): Buffer => Buffer.from(`${JSON.stringify(value, null, 2)}\n`, 'utf8');

// A fixture plugin: manifest.json first, then `files` in order (a JavaScript entry gets the SPDX line unless it has one).
export const fixturePlugin = (name: string, files: Record<string, string | Buffer> = { 'index.js': 'joplin.plugins.register({ onStart: async () => {} });\n' }, manifest: Record<string, unknown> = {}): Buffer =>
	ustar([
		{ name: 'manifest.json', data: json(fixtureManifest(name, manifest)) },
		...Object.entries(files).map(([path, data]) => ({
			name: path,
			data: Buffer.isBuffer(data) ? data : Buffer.from(/\.(js|cjs|mjs)$/.test(path) && !data.startsWith('// SPDX') ? `${spdx}${data}` : data, 'utf8'),
		})),
	]);

// A raw fixture (refusal cases): the given entries, plus a valid manifest.json at the end unless `manifest: false`.
export const rawPlugin = (name: string, entries: RawTarEntry[], opts: { manifest?: boolean; trailer?: boolean } = {}): Buffer =>
	ustarRaw([
		...entries,
		...(opts.manifest === false ? [] : [{ name: 'manifest.json', data: json(fixtureManifest(name)) }]),
	], { trailer: opts.trailer });

// A plugin whose manifest.json holds exactly `text` (invalid JSON, a JSON array …).
export const pluginWithManifestText = (text: string): Buffer =>
	ustar([{ name: 'index.js', data: Buffer.from(`${spdx}// x\n`) }, { name: 'manifest.json', data: Buffer.from(text, 'utf8') }]);

export interface GnuFile { path: string; data: string | Buffer; mode?: number }

// A plugin archive written by GNU tar in `format`, with the members in `order` (directories listed as `dir/` are added without
// recursion). `manifest` is written as manifest.json.
export const gnuTarPlugin = (format: 'gnu' | 'pax' | 'ustar', files: GnuFile[], order: string[]): Buffer => {
	const dir = mkdtempSync(join(tmpdir(), 'nst-rpk-gnu-'));
	try {
		const src = join(dir, 'src');
		mkdirSync(src);
		for (const f of files) {
			const p = join(src, f.path);
			mkdirSync(dirname(p), { recursive: true });
			writeFileSync(p, f.data);
			chmodSync(p, f.mode ?? 0o644);
		}
		const out = join(dir, 'out.tar');
		const r = spawnSync('tar', ['--format', format, '--no-recursion', '--mtime=@0', '--owner=0', '--group=0', '--numeric-owner', '-cf', out, ...order], { cwd: src, encoding: 'utf8' });
		if (r.status !== 0) throw new Error(`tar --format ${format} exited ${r.status}: ${r.stderr}`);
		return readFileSync(out);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
};

export const longDir = `assets/${'a'.repeat(70)}/${'b'.repeat(40)}`;
export const longJs = `${longDir}/content-script-with-a-long-name.js`;

// The GNU tar variants of a real-looking plugin: a long name (GNU 'L' or pax `path=` or a ustar prefix), directories, modes 0755
// and 0600, LICENSE and NOTICE, and manifest.json first, in the middle or last.
export const gnuVariants = (manifest: Record<string, unknown> = fixtureManifest('gnu-variant')): { label: string; input: Buffer }[] => {
	const files: GnuFile[] = [
		{ path: 'index.js', data: `${spdx}joplin.plugins.register({ onStart: async () => {} });\n` },
		{ path: longJs, data: `${spdx}module.exports = {};\n` },
		{ path: 'bin/tool.sh', data: '#!/bin/sh\n', mode: 0o755 },
		{ path: 'private.txt', data: 'x\n', mode: 0o600 },
		{ path: 'LICENSE', data: 'AGPL-3.0-or-later\n' },
		{ path: 'NOTICE', data: 'Notestead test fixture\n' },
		{ path: 'manifest.json', data: json(manifest) },
	];
	const rest = ['index.js', 'assets/', `assets/${'a'.repeat(70)}/`, `${longDir}/`, longJs, 'bin/', 'bin/tool.sh', 'private.txt', 'LICENSE', 'NOTICE'];
	const orders: Record<string, string[]> = {
		first: ['manifest.json', ...rest],
		middle: [...rest.slice(0, 5), 'manifest.json', ...rest.slice(5)],
		last: [...rest, 'manifest.json'],
	};
	return (['gnu', 'pax', 'ustar'] as const).flatMap(format => Object.entries(orders).map(([where, order]) => ({ label: `${format}, manifest ${where}`, input: gnuTarPlugin(format, files, order) })));
};

// The pin file's web.appVersion (R1), read by the test, never copied.
export const pinnedAppVersionFromPin = (): string | undefined => {
	const pin = JSON.parse(readFileSync(join(findRepoRoot(), 'upstream', 'joplin-version.json'), 'utf8')) as { web?: { appVersion?: unknown } };
	return typeof pin.web?.appVersion === 'string' ? pin.web.appVersion : undefined;
};

export const toolPackageVersion = (): string =>
	(JSON.parse(readFileSync(join(findRepoRoot(), 'packages', 'plugin-repack', 'package.json'), 'utf8')) as { version: string }).version;
