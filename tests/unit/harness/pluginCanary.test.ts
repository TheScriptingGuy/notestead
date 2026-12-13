// The AGPL canary plugin builder (docs/test-plans/M2-S12a.md, "The canary fixture", can-01…05): built per test from our own source
// in tests/fixtures/plugins/canary/ with our ustar writer; never committed as a binary, never written under test-results/.
import { afterEach, beforeEach, describe, expect, test } from '@jest/globals';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildCanaryJpl, canaryArchive, canaryCommands, canaryMarkerWord, canaryStartLine } from '../../e2e/support/pluginCanary.ts';
import { api } from '../plugin-repack/api.ts';
import { findRepoRoot } from '../../support/repoRoot.ts';
import { tarRecords } from '../../support/tarRecords.ts';

// upstream:packages/lib/services/plugins/utils/validatePluginId.ts at v3.7.21 (without the three legacy exceptions).
const validId = (id: string): boolean => id.length >= 16 && id.length <= 256 && /^[0-9a-zA-Z][0-9a-zA-Z._-]*[0-9a-zA-Z]$/.test(id);
const entriesOf = (path: string): Map<string, Buffer> => new Map(tarRecords(readFileSync(path)).entries.map(e => [e.name, e.content]));
const manifestOf = (path: string): Record<string, unknown> => JSON.parse((entriesOf(path).get('manifest.json') as Buffer).toString('utf8')) as Record<string, unknown>;

describe('canary plugin builder (M2-S12a)', () => {
	let dir = '';
	beforeEach(() => {
		dir = mkdtempSync(join(tmpdir(), 'nst-canary-'));
	});
	afterEach(() => {
		rmSync(dir, { recursive: true, force: true });
	});

	test('can-01 each variant has the required manifest fields and a valid id; no-platforms has no platforms key', () => {
		const expected: Record<string, { id: string; platforms?: string[] }> = {
			'no-platforms': { id: 'org.notestead.test.canary' },
			'desktop': { id: 'org.notestead.test.canary-desktop', platforms: ['desktop'] },
			'mobile': { id: 'org.notestead.test.canary-mobile', platforms: ['desktop', 'mobile'] },
		};
		for (const variant of ['no-platforms', 'desktop', 'mobile'] as const) {
			const c = buildCanaryJpl({ variant, run: 'unit', dir });
			const m = manifestOf(c.path);
			for (const key of ['manifest_version', 'id', 'name', 'version', 'app_min_version']) expect({ variant, key, present: key in m }).toEqual({ variant, key, present: true });
			expect(m.manifest_version).toBe(1);
			expect(m.id).toBe(expected[variant].id);
			expect(c.id).toBe(expected[variant].id);
			expect(validId(c.id)).toBe(true);
			expect(m.app_min_version).toBe('3.5');
			expect(m.x_notestead_fixture).toEqual({ nested: [1, 'two'] });
			if (expected[variant].platforms) expect(m.platforms).toEqual(expected[variant].platforms);
			else expect('platforms' in m).toBe(false);
			expect(c.sha256).toBe(createHash('sha256').update(readFileSync(c.path)).digest('hex'));
		}
	});

	test('can-02 the run marker of every command is in index.js exactly once and no placeholder is left', () => {
		const c = buildCanaryJpl({ variant: 'no-platforms', run: 'r42', dir });
		const index = (entriesOf(c.path).get('index.js') as Buffer).toString('utf8');
		expect(Object.keys(c.markers).sort()).toEqual([...canaryCommands].sort());
		for (const [command, marker] of Object.entries(c.markers)) {
			expect(marker).toBe(`nst-canary-${command}-r42`);
			expect({ command, count: index.split(marker).length - 1 }).toEqual({ command, count: 1 });
		}
		expect(index).not.toContain('__NST_RUN__');
		expect(c.toolbarLabels).toEqual(['Notestead canary: append marker', 'Notestead canary: shared', 'Notestead canary: report']);
		expect(c.menuOnlyLabels).toEqual(['Notestead canary: menu item', 'Notestead canary: nested item', 'Notestead canary menu', 'Notestead canary submenu']);
		const cm = (entriesOf(c.path).get('cm-canary.js') as Buffer).toString('utf8');
		expect(cm).toContain(canaryMarkerWord);
	});

	test('can-03 the archive order is index.js, cm-canary.js, LICENSE.md, manifest.json (manifest not first)', () => {
		const c = buildCanaryJpl({ variant: 'no-platforms', run: 'unit', dir });
		expect([...entriesOf(c.path).keys()]).toEqual(['index.js', 'cm-canary.js', 'LICENSE.md', 'manifest.json']);
		// stable input for the unit and integration tests: the same run gives the same bytes
		const again = buildCanaryJpl({ variant: 'no-platforms', run: 'unit', dir: mkdtempSync(join(dir, 'again-')) });
		expect(again.sha256).toBe(c.sha256);
	});

	test('can-04 the source is ours: SPDX headers, no @joplin/ import, LICENSE.md with the AGPL notice', () => {
		const base = join(findRepoRoot(), 'tests', 'fixtures', 'plugins', 'canary');
		expect(readdirSync(base).sort()).toEqual(['LICENSE.md', 'README.md', 'cm-canary.js', 'index.js', 'manifest.base.json']);
		for (const file of ['index.js', 'cm-canary.js']) {
			const text = readFileSync(join(base, file), 'utf8');
			expect({ file, spdx: text.split('\n')[0] }).toEqual({ file, spdx: '// SPDX-License-Identifier: AGPL-3.0-or-later' });
			expect(text).not.toContain('@joplin/');
		}
		expect(readFileSync(join(base, 'LICENSE.md'), 'utf8')).toContain('AGPL-3.0-or-later');
		const c = buildCanaryJpl({ variant: 'no-platforms', run: 'unit', dir });
		expect((entriesOf(c.path).get('LICENSE.md') as Buffer).toString('utf8')).toContain('AGPL-3.0-or-later');
	});

	test('can-05 the output dir must be under the OS temp dir: a path under test-results/ throws and writes nothing', () => {
		const bad = join(findRepoRoot(), 'test-results', 'nst-canary-must-not-exist');
		mkdirSync(bad, { recursive: true });
		try {
			expect(() => buildCanaryJpl({ variant: 'no-platforms', run: 'unit', dir: bad })).toThrow(/temp/);
			expect(existsSync(join(bad, 'org.notestead.test.canary.jpl'))).toBe(false);
		} finally {
			rmSync(bad, { recursive: true, force: true });
		}
	});

	// M2-S12b (docs/test-plans/M2-S12b.md, "The canary: changes for phase 1b"): the start line, the report command, the undeclared
	// submenu item, and a module name built at run time, so the canary stays repackable (its own scan verdict is "no blocker found").
	test('can-06 phase 1b canary: start line first, a report command with a noteToolbar button, an undeclared submenu item, no literal child_process require, and the scan finds no blocker', async () => {
		const c = buildCanaryJpl({ variant: 'no-platforms', run: 'r42', dir });
		const index = (entriesOf(c.path).get('index.js') as Buffer).toString('utf8');
		const firstStatement = index.split('\n').find(l => l.trim() !== '' && !l.startsWith('//') && !l.startsWith('/*'));
		expect(firstStatement).toBe(`console.info('${canaryStartLine('r42')}');`);
		expect(index).toContain('toolbarButtons.create(\'nstCanaryReportButton\', \'nstCanaryReport\', \'noteToolbar\')');
		expect(index).toContain('{ commandName: \'nstCanaryUndeclared\' }');
		expect(index).not.toMatch(/name: 'nstCanaryUndeclared'/);
		expect(index).not.toContain('child_process');
		expect(index).toContain('childProcess');
		const scan = await api.scanPlugin(new Uint8Array(canaryArchive({ variant: 'no-platforms', run: 'unit' })));
		expect({ verdict: scan.verdict, blockers: scan.blockers }).toEqual({ verdict: 'no blocker found', blockers: [] });
	});
});
