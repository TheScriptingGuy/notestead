// The plugin archive sniffer (docs/test-plans/M2-S12a.md, Harness items; M2-AC28): a file is a plugin archive by its content,
// whatever its name: a tar (ustar/GNU magic, or a valid v7 header checksum) holding a root `manifest.json`, also inside one gzip
// layer. Every `*.jpl` name is a hit too. Each detection has its NEG: a tar without a root manifest.json, a gzip of plain text.
// Used by M2-AC28-R01/R02 (the git tree), M2-AC28-C01 (the `web` image), the upload gate (ug-jpl-*) and, later, the release smoke.
import { afterEach, beforeEach, describe, expect, test } from '@jest/globals';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { isPluginArchive, scanFiles, scanTarMembers } from '../../support/pluginArchiveScan.ts';
import { ustar } from '../../support/ustar.ts';

const manifest = Buffer.from('{"manifest_version":1,"id":"org.notestead.test.scan-pas","name":"x","version":"1.0.0","app_min_version":"3.5"}');
const plugin = (): Buffer => ustar([{ name: 'index.js', data: Buffer.from('// x') }, { name: 'manifest.json', data: manifest }]);

describe('pluginArchiveScan (M2-S12a harness)', () => {
	let dir = '';
	beforeEach(() => {
		dir = mkdtempSync(join(tmpdir(), 'nst-pas-'));
	});
	afterEach(() => {
		rmSync(dir, { recursive: true, force: true });
	});
	const put = (rel: string, data: Buffer | string): void => {
		mkdirSync(dirname(join(dir, rel)), { recursive: true });
		writeFileSync(join(dir, rel), data);
	};

	test('pas-01 a tar with a root manifest.json is a plugin archive under any name; a .jpl name is a hit whatever its content', () => {
		expect(isPluginArchive(plugin())).toBe(true);
		put('data.bin', plugin());
		put('empty.jpl', '');
		put('notes.txt', 'hello');
		expect(scanFiles(dir, ['data.bin', 'empty.jpl', 'notes.txt'])).toEqual([
			{ path: 'data.bin', reasons: ['plugin archive'] },
			{ path: 'empty.jpl', reasons: ['.jpl name'] },
		]);
	});

	test('pas-02 one gzip layer is looked through (NEG: a gzip of plain text, a tar.gz without a manifest)', () => {
		expect(isPluginArchive(gzipSync(plugin()))).toBe(true);
		expect(isPluginArchive(gzipSync(Buffer.from('plain text, not a tar')))).toBe(false);
		expect(isPluginArchive(gzipSync(ustar([{ name: 'index.js', data: Buffer.from('x') }])))).toBe(false);
		put('y.tgz', gzipSync(plugin()));
		expect(scanFiles(dir, ['y.tgz'])).toEqual([{ path: 'y.tgz', reasons: ['plugin archive (gzip)'] }]);
	});

	test('pas-03 GNU tar formats are detected, v7 by its header checksum (NEG: only sub/manifest.json, a random buffer, a corrupt checksum)', () => {
		const src = join(dir, 'src');
		mkdirSync(join(src, 'sub'), { recursive: true });
		writeFileSync(join(src, 'manifest.json'), manifest);
		writeFileSync(join(src, 'index.js'), '// x');
		for (const format of ['gnu', 'pax', 'ustar', 'v7']) {
			const out = join(dir, `${format}.tar`);
			const r = spawnSync('tar', ['--format', format, '-cf', out, 'index.js', 'manifest.json'], { cwd: src });
			expect(r.status).toBe(0);
			expect({ format, hit: isPluginArchive(readFileSync(out)) }).toEqual({ format, hit: true });
			const dotted = join(dir, `${format}-dot.tar`);
			expect(spawnSync('tar', ['--format', format, '-cf', dotted, '.'], { cwd: src }).status).toBe(0);
			expect({ format, dotted: isPluginArchive(readFileSync(dotted)) }).toEqual({ format, dotted: true });
		}
		expect(isPluginArchive(ustar([{ name: 'sub/manifest.json', data: manifest }]))).toBe(false);
		expect(isPluginArchive(Buffer.alloc(4096, 0x5a))).toBe(false);
		expect(isPluginArchive(Buffer.alloc(0))).toBe(false);
		const v7 = readFileSync(join(dir, 'v7.tar'));
		v7[0] = v7[0] === 0x69 ? 0x6a : 0x69; // the checksum no longer matches; v7 has no magic to fall back on
		expect(isPluginArchive(v7)).toBe(false);
	});

	test('pas-04 the members of an exported filesystem (a tar of tars) are scanned and reported by path', () => {
		const outer = ustar([
			{ name: 'srv/www/index.html', data: Buffer.from('<html></html>') },
			{ name: 'srv/www/tools/x.bin', data: plugin() },
			{ name: 'srv/www/tools/y.tgz', data: gzipSync(plugin()) },
			{ name: 'srv/www/z.jpl', data: Buffer.from('not a tar') },
			{ name: 'srv/www/archive.tar', data: ustar([{ name: 'readme.txt', data: Buffer.from('x') }]) },
		]);
		expect(scanTarMembers(outer)).toEqual([
			{ path: 'srv/www/tools/x.bin', reasons: ['plugin archive'] },
			{ path: 'srv/www/tools/y.tgz', reasons: ['plugin archive (gzip)'] },
			{ path: 'srv/www/z.jpl', reasons: ['.jpl name'] },
		]);
	});
});
