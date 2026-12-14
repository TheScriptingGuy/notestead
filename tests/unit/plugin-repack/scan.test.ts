// M2-AC24 the blocker scan and the warnings, unit layer (docs/test-plans/M2-S12a.md §M2-AC24; ADR-0011, PLUGINS-WEB E6). A plugin
// that needs child_process, electron, sqlite3 or a native addon is refused, naming the module and the entry; the features that do
// not work on web are warnings. The patterns are calls in JavaScript entries and the `.node` suffix, not words (U07 lookalikes).
import { describe, expect, test } from '@jest/globals';
import { api, expectOk, expectRefused } from './api.ts';
import { fixturePlugin } from './fixtures.ts';

const repack = async (input: Buffer) => api.repackPlugin(new Uint8Array(input));

// One fixture per blocked form; each also in a non-index file (lib/worker.js).
const blockedForms: { form: string; module: string; file?: string; data?: Buffer }[] = [
	{ form: 'require("child_process")', module: 'child_process' },
	{ form: 'require(\'node:child_process\')', module: 'child_process' },
	{ form: 'require("electron")', module: 'electron' },
	{ form: 'require(\'@electron/remote\')', module: 'electron' },
	{ form: 'require(\'sqlite3\')', module: 'sqlite3' },
	{ form: 'joplin.require("sqlite3")', module: 'sqlite3' },
];

describe('M2-AC24 blockers and warnings (unit)', () => {
	test('m2-ac24-u01…u04 each blocked module, in index.js and in another JavaScript entry, is refused naming the module and the entry', async () => {
		let n = 0;
		for (const { form, module } of blockedForms) {
			for (const file of ['index.js', 'lib/worker.js']) {
				n++;
				const files: Record<string, string> = { 'index.js': 'joplin.plugins.register({ onStart: async () => {} });\n' };
				files[file] = `${file === 'index.js' ? files['index.js'] : ''}const x = ${form};\n`;
				const r = expectRefused(await repack(fixturePlugin(`blocked-${n}`, files)), `${form} in ${file}`);
				expect({ form, file, code: r.code }).toEqual({ form, file, code: 'blocked' });
				expect({ form, file, module: r.reason.includes(module), entry: r.reason.includes(file) }).toEqual({ form, file, module: true, entry: true });
			}
		}
		const addon = expectRefused(await repack(fixturePlugin('blocked-addon', { 'index.js': '// x\n', 'build/Release/addon.node': Buffer.from([0x7f, 0x45, 0x4c, 0x46]) })));
		expect(addon.code).toBe('blocked');
		expect(addon.reason).toContain('native addon');
		expect(addon.reason).toContain('build/Release/addon.node');
	});

	test('m2-ac24-u04b two blockers in one plugin: both are named', async () => {
		const r = expectRefused(await repack(fixturePlugin('blocked-two', { 'index.js': 'require("child_process");\n', 'lib/db.js': 'require("sqlite3");\n' })));
		expect(r.code).toBe('blocked');
		for (const part of ['child_process', 'index.js', 'sqlite3', 'lib/db.js']) expect({ part, named: r.reason.includes(part) }).toEqual({ part, named: true });
		const scan = await api.scanPlugin(new Uint8Array(fixturePlugin('blocked-two', { 'index.js': 'require("child_process");\n', 'lib/db.js': 'require("sqlite3");\n' })));
		expect(scan.blockers.map(b => `${b.module} ${b.entry}`).sort()).toEqual(['child_process index.js', 'sqlite3 lib/db.js']);
	});

	test('m2-ac24-u05 each web-incompatible feature is a warning, the output is still produced; all at once gives exactly six feature names', async () => {
		const features: [string, string][] = [
			['require(\'fs\')', 'fs'],
			['require(\'fs-extra\')', 'fs-extra'],
			['joplin.require(\'fs-extra\')', 'fs-extra'],
			['joplin.fs.readFile(\'x\')', 'joplin.fs'],
			['joplin.imaging.createFromPath(\'x\')', 'joplin.imaging'],
			['joplin.views.dialogs.showOpenDialog({})', 'showOpenDialog'],
			['joplin.views.noteList.registerRenderer({})', 'views.noteList'],
		];
		let n = 0;
		for (const [code, feature] of features) {
			n++;
			const out = expectOk(await repack(fixturePlugin(`warn-${n}`, { 'index.js': `const v = ${code};\n` })), code);
			expect({ code, features: out.warnings.map(w => w.feature) }).toEqual({ code, features: [feature] });
			expect(out.warnings[0].entry).toBe('index.js');
		}
		const all = expectOk(await repack(fixturePlugin('warn-all', { 'index.js': features.map(([c]) => `${c};`).join('\n') })));
		expect([...new Set(all.warnings.map(w => w.feature))].sort()).toEqual(['fs', 'fs-extra', 'joplin.fs', 'joplin.imaging', 'showOpenDialog', 'views.noteList']);
		expect(all.warnings.filter(w => w.feature === 'fs-extra')).toHaveLength(1);
		const scan = await api.scanPlugin(new Uint8Array(fixturePlugin('warn-all', { 'index.js': features.map(([c]) => `${c};`).join('\n') })));
		expect(scan.warnings.map(w => w.feature).sort()).toEqual(all.warnings.map(w => w.feature).sort());
	});

	test('m2-ac24-u06 NEG: a clean plugin has no blocker, no warning, and is repacked', async () => {
		const input = fixturePlugin('clean');
		const scan = await api.scanPlugin(new Uint8Array(input));
		// D-SE-b1 (M2-S12b): phase 1b adds menus and menusOffered to every scan; stated exactly, so any other new field still fails.
		expect(scan).toEqual({ blockers: [], warnings: [], verdict: 'no blocker found', menus: [], menusOffered: false });
		expect(expectOk(await repack(input)).warnings).toEqual([]);
	});

	test('m2-ac24-u07 NEG lookalikes are not blockers: words, strings, other module names, a .node.md entry, a require in a non-JavaScript file', async () => {
		const input = fixturePlugin('lookalikes', {
			'index.js': [
				'const child_processor = 1;',
				'const name = "child_process";',
				'const e = require(\'electronic\');',
				'const s = require("sqlite3x");',
				'module.exports = { child_processor, name, e, s };',
			].join('\n'),
			'README.node.md': '# notes\n',
			'README.md': 'Do not call require(\'child_process\') in a plugin.\n',
		});
		const scan = await api.scanPlugin(new Uint8Array(input));
		expect(scan.blockers).toEqual([]);
		expect(scan.verdict).toBe('no blocker found');
		expectOk(await repack(input));
	});
});
