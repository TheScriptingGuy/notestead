// M2-AC28 backstop (docs/test-plans/M2-S12a.md, ug-jpl-01…04; "Licence and artifact rules"): the upload gate removes every plugin
// archive left in the result trees before CI uploads them, found by content (tests/support/pluginArchiveScan.ts) or by a .jpl name,
// and a zip (a Playwright trace) holding one is removed whole. The allow-listed repeating-todos fixture has no exception here (R2).
import { afterEach, beforeEach, describe, expect, test } from '@jest/globals';
import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative } from 'node:path';
import { gzipSync } from 'node:zlib';
import { findRepoRoot } from '../../support/repoRoot.ts';
import { runUploadGate } from '../../support/uploadGate.ts';
import { ustar } from '../../support/ustar.ts';
import { writeZip } from '../../support/zip.ts';

const plugin = (): Buffer => ustar([
	{ name: 'index.js', data: Buffer.from('// SPDX-License-Identifier: AGPL-3.0-or-later\n') },
	{ name: 'manifest.json', data: Buffer.from('{"manifest_version":1,"id":"org.notestead.test.scan-gate","name":"x","version":"1.0.0","app_min_version":"3.5"}') },
]);

describe('upload gate removes plugin archives (M2-AC28, ug-jpl)', () => {
	let work = '';
	let root = '';
	beforeEach(() => {
		work = mkdtempSync(join(tmpdir(), 'nst-unit-ugjpl-'));
		root = join(work, 'test-results');
	});
	afterEach(() => {
		rmSync(work, { recursive: true, force: true });
	});
	const put = (rel: string, data: Buffer | string): string => {
		const p = join(root, rel);
		mkdirSync(dirname(p), { recursive: true });
		writeFileSync(p, data);
		return p;
	};
	const keep = (): string[] => [
		put('e2e/output/a/network.log', 'GET / 200\n'),
		put('e2e/output/a/trace.zip', writeZip([{ name: 'trace.trace', data: Buffer.from('{"type":"before"}\n') }])),
		put('contract/m2-s12a/tool.html', '<html>turned off</html>'),
	];
	// Paths in the summary are relative to the working directory, like its `redacted` list.
	const shown = (rel: string): string => relative(process.cwd(), join(root, rel));
	const gate = (): ReturnType<typeof runUploadGate> => runUploadGate({ roots: [root], secretsDirs: [join(work, 'no-secrets')], summaryFile: join(work, 'summary.json') });

	test('ug-jpl-00 positive control: a tree without plugin archives is untouched', () => {
		const files = keep();
		const before = files.map(f => readFileSync(f));
		const summary = gate();
		expect(summary.pluginArchivesRemoved).toEqual([]);
		expect(files.map((f, i) => existsSync(f) && readFileSync(f).equals(before[i]))).toEqual([true, true, true]);
	});

	test('ug-jpl-01 a .jpl file is removed and listed', () => {
		const files = keep();
		const jpl = put('e2e/output/a/org.notestead.test.canary-web-repack.jpl', plugin());
		const empty = put('e2e/output/b/empty.jpl', '');
		const summary = gate();
		expect(existsSync(jpl)).toBe(false);
		expect(existsSync(empty)).toBe(false);
		expect(summary.pluginArchivesRemoved.sort()).toEqual([shown('e2e/output/a/org.notestead.test.canary-web-repack.jpl'), shown('e2e/output/b/empty.jpl')].sort());
		expect(files.every(f => existsSync(f))).toBe(true);
	});

	test('ug-jpl-02 a renamed plugin tar (any name, also gzipped) is removed', () => {
		keep();
		const renamed = put('e2e/output/a/attachment-1.bin', plugin());
		const gzipped = put('e2e/output/a/attachment-2.tgz', gzipSync(plugin()));
		const summary = gate();
		expect(existsSync(renamed)).toBe(false);
		expect(existsSync(gzipped)).toBe(false);
		expect(summary.pluginArchivesRemoved.sort()).toEqual([shown('e2e/output/a/attachment-1.bin'), shown('e2e/output/a/attachment-2.tgz')].sort());
	});

	test('ug-jpl-03 a trace zip holding a plugin archive is removed whole', () => {
		const files = keep();
		const trace = put('e2e/output/c/trace.zip', writeZip([
			{ name: 'trace.trace', data: Buffer.from('{}\n') },
			{ name: 'resources/0123abcd.dat', data: plugin() },
		]));
		const named = put('e2e/output/d/trace.zip', writeZip([{ name: 'resources/x.jpl', data: Buffer.from('x') }]));
		const summary = gate();
		expect(existsSync(trace)).toBe(false);
		expect(existsSync(named)).toBe(false);
		expect(summary.pluginArchivesRemoved.sort()).toEqual([shown('e2e/output/c/trace.zip'), shown('e2e/output/d/trace.zip')].sort());
		expect(files.every(f => existsSync(f))).toBe(true);
	});

	test('ug-jpl-04 a copy of the allow-listed repeating-todos fixture is removed too (no exception in CI artifacts, R2)', () => {
		keep();
		const copy = join(root, 'e2e', 'output', 'a', 'fixture-copy.dat');
		mkdirSync(dirname(copy), { recursive: true });
		copyFileSync(join(findRepoRoot(), 'tests', 'fixtures', 'plugins', 'repeating-todos', 'repeating-todos-2.1.2.jpl'), copy);
		const summary = gate();
		expect(existsSync(copy)).toBe(false);
		expect(summary.pluginArchivesRemoved).toEqual([shown('e2e/output/a/fixture-copy.dat')]);
	});

	test('ug-jpl-cli the CLI lists each removed archive and exits 0', () => {
		keep();
		put('e2e/output/a/x.jpl', plugin());
		const r = spawnSync(process.execPath, [join(findRepoRoot(), 'tests', 'harness', 'upload-gate.ts'), '--root', root, '--secrets-dir', join(work, 'no-secrets'), '--summary', join(work, 'cli.json')], { encoding: 'utf8', cwd: work });
		expect({ status: r.status, stderr: r.stderr }).toEqual({ status: 0, stderr: '' });
		expect(r.stdout).toContain('upload-gate: removed plugin archive test-results/e2e/output/a/x.jpl');
	});
});
