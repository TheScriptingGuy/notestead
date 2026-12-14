// M2-AC29 the prelude, library layer (docs/backlog/M2.md §M2-S12 "Phase 1b"; docs/test-plans/M2-S12b.md §M2-AC29, I-b1 to I-b3, G1).
// With the menu option on, the output's root index.js is MENU_PRELUDE, "\n", then the original bytes unchanged; its header differs
// only in size and chksum; every other entry except manifest.json keeps its records; `changes` lists menus-prelude and os-stub.
// The option is offered only when the root index.js calls views.menus.create( or views.menuItems.create(. NEGs: the option off
// leaves index.js byte-identical; a second repack is refused; an offer is never made for lookalikes or other entries.
// U07 checks that the prelude can be pasted in front of any plugin script (upstream pastes both into one strict function body, G1).
import { describe, expect, test } from '@jest/globals';
import { createHash } from 'node:crypto';
import ts from 'typescript';
import { canaryArchive, canaryEntries } from '../../e2e/support/pluginCanary.ts';
import { tarRecords } from '../../support/tarRecords.ts';
import type { TarRecord } from '../../support/tarRecords.ts';
import { ustar, ustarRaw } from '../../support/ustar.ts';
import { expectOk, expectOkMenus, expectRefused, manifestIn, menusApi } from './api.ts';
import type { RepackOkMenus } from './api.ts';
import { fixtureManifest, fixturePlugin, gnuTarPlugin, longDir, spdx } from './fixtures.ts';
import { runPlugin } from './preludeHarness.ts';

const sha256 = (b: Uint8Array): string => createHash('sha256').update(b).digest('hex');
const canary = (): Buffer => canaryArchive({ variant: 'no-platforms', run: 'unit' });
const records = (b: Uint8Array): TarRecord[] => tarRecords(Buffer.from(b)).entries;
const entry = (b: Uint8Array, name: string): TarRecord => {
	const e = records(b).find(r => r.name === name);
	if (!e) throw new Error(`no ${name} in the archive`);
	return e;
};
const mask = (h: Buffer): Buffer => Buffer.concat([h.subarray(0, 124), h.subarray(136, 148), h.subarray(156)]);
const withMenus = async (input: Buffer, menus?: boolean): Promise<RepackOkMenus> =>
	expectOkMenus(await menusApi().repackPlugin(new Uint8Array(input), menus === undefined ? {} : { menus }), `repack (menus: ${String(menus)})`);

const menusIndex = `${spdx}joplin.plugins.register({ onStart: async () => {
	await joplin.commands.register({ name: 'fxCmd', execute: async () => {} });
	await joplin.views.menus.create('fxMenu', 'Fixture menu', [{ commandName: 'fxCmd' }]);
} });
`;

// The U01 inputs: the canary (index.js first), the canary with index.js in the middle, and GNU tar's pax and gnu formats with a
// long name, directories and index.js in the middle.
const layoutCases = (): { label: string; input: Buffer }[] => {
	const { entries } = canaryEntries({ variant: 'no-platforms', run: 'unit' });
	const byName = new Map(entries.map(e => [e.name, e]));
	const middle = ustar(['cm-canary.js', 'index.js', 'LICENSE.md', 'manifest.json'].map(n => byName.get(n) as { name: string; data: Buffer }));
	const files = [
		{ path: 'manifest.json', data: `${JSON.stringify(fixtureManifest('menus-gnu'), null, 2)}\n` },
		{ path: `${longDir}/content-script-with-a-long-name.js`, data: `${spdx}module.exports = {};\n` },
		{ path: 'index.js', data: menusIndex },
		{ path: 'LICENSE', data: 'AGPL-3.0-or-later\n' },
	];
	const order = ['manifest.json', 'assets/', `assets/${'a'.repeat(70)}/`, `${longDir}/`, `${longDir}/content-script-with-a-long-name.js`, 'index.js', 'LICENSE'];
	return [
		{ label: 'canary, index.js first', input: canary() },
		{ label: 'canary, index.js in the middle', input: middle },
		{ label: 'GNU tar pax, long name, index.js in the middle', input: gnuTarPlugin('pax', files, order) },
		{ label: 'GNU tar gnu, long name, index.js in the middle', input: gnuTarPlugin('gnu', files, order) },
	];
};

describe('M2-AC29 the prelude (unit, library)', () => {
	test('m2-ac29-u01 with the option on, index.js is MENU_PRELUDE + "\\n" + the original bytes; its header differs only in size and chksum; every other entry but manifest.json keeps its records in order; the output is larger', async () => {
		const prelude = Buffer.from(menusApi().MENU_PRELUDE, 'utf8');
		expect(prelude.length).toBeGreaterThan(0);
		for (const c of layoutCases()) {
			const out = await withMenus(c.input, true);
			expect({ case: c.label, menusOffered: out.menusOffered }).toEqual({ case: c.label, menusOffered: true });
			const before = entry(c.input, 'index.js');
			const after = entry(out.output, 'index.js');
			const expected = Buffer.concat([prelude, Buffer.from('\n'), before.content]);
			expect({ case: c.label, prefix: Buffer.compare(after.content.subarray(0, prelude.length + 1), expected.subarray(0, prelude.length + 1)) }).toEqual({ case: c.label, prefix: 0 });
			expect({ case: c.label, suffixIdentical: Buffer.compare(after.content.subarray(prelude.length + 1), before.content) }).toEqual({ case: c.label, suffixIdentical: 0 });
			expect({ case: c.label, length: after.content.length }).toEqual({ case: c.label, length: expected.length });
			expect({ case: c.label, headerOnlySizeAndChksum: mask(before.header).equals(mask(after.header)), ext: before.ext.equals(after.ext) }).toEqual({ case: c.label, headerOnlySizeAndChksum: true, ext: true });
			const a = records(c.input);
			const b = records(out.output);
			expect({ case: c.label, order: b.map(e => e.name) }).toEqual({ case: c.label, order: a.map(e => e.name) });
			for (let i = 0; i < a.length; i++) {
				if (a[i].name === 'index.js' || a[i].name === 'manifest.json') continue;
				const same = a[i].ext.equals(b[i].ext) && a[i].header.equals(b[i].header) && a[i].data.equals(b[i].data);
				expect({ case: c.label, entry: a[i].name, recordsIdentical: same }).toEqual({ case: c.label, entry: a[i].name, recordsIdentical: true });
			}
			expect({ case: c.label, larger: out.output.length > c.input.length }).toEqual({ case: c.label, larger: true });
		}
	});

	test('m2-ac29-u02 changes: the manifest\'s notestead_repack.changes is ["platforms", "menus-prelude", "os-stub"]; the result lists platforms, name, notestead_repack, menus-prelude, os-stub (I-b3)', async () => {
		const out = await withMenus(canary(), true);
		expect((manifestIn(out.output).notestead_repack as { changes?: unknown }).changes).toEqual(['platforms', 'menus-prelude', 'os-stub']);
		expect(out.changes.map(c => c.key)).toEqual(['platforms', 'name', 'notestead_repack', 'menus-prelude', 'os-stub']);
		for (const c of out.changes) expect({ key: c.key, described: c.description.length > 0 }).toEqual({ key: c.key, described: true });
	});

	test('m2-ac29-u03 offered exactly when the root index.js calls views.menus.create( or views.menuItems.create( (NEG lookalikes: menusX, toolbarButtons, a README, a webview script)', async () => {
		const plugin = (name: string, files: Record<string, string>): Buffer => fixturePlugin(`menus-${name}`, files);
		const positives: { label: string; input: Buffer; apis: string[] }[] = [
			{ label: 'canary (both)', input: canary(), apis: ['views.menuItems', 'views.menus'] },
			{ label: 'only views.menus', input: plugin('only-menus', { 'index.js': 'joplin.views.menus.create(\'m\', \'M\', []);\n' }), apis: ['views.menus'] },
			{ label: 'only views.menuItems', input: plugin('only-items', { 'index.js': 'joplin.views.menuItems.create(\'i\', \'c\');\n' }), apis: ['views.menuItems'] },
			{ label: 'spacing', input: plugin('spacing', { 'index.js': 'joplin . views . menuItems . create (\'i\', \'c\');\n' }), apis: ['views.menuItems'] },
			{ label: 'minified (r.default.views.menuItems.create)', input: plugin('minified', { 'index.js': 'r.default.views.menuItems.create("Format","fmt","edit");\n' }), apis: ['views.menuItems'] },
		];
		for (const p of positives) {
			const scan = await menusApi().scanPlugin(new Uint8Array(p.input));
			expect({ case: p.label, offered: scan.menusOffered, found: scan.menus.filter(m => m.entry === 'index.js').map(m => m.api).sort() }).toEqual({ case: p.label, offered: true, found: p.apis });
		}
		const negatives: { label: string; input: Buffer }[] = [
			{ label: 'views.menusX', input: plugin('lookalike-x', { 'index.js': 'joplin.views.menusX.create(\'m\');\n' }) },
			{ label: 'views.toolbarButtons', input: plugin('lookalike-tb', { 'index.js': 'joplin.views.toolbarButtons.create(\'b\', \'c\', \'noteToolbar\');\n' }) },
			{ label: 'a README mentioning it', input: plugin('readme', { 'index.js': 'joplin.plugins.register({ onStart: async () => {} });\n', 'README.md': 'Call "views.menus.create(" to add a menu.\n' }) },
			{ label: 'a hit only in webview/panel.js', input: plugin('webview', { 'index.js': 'joplin.plugins.register({ onStart: async () => {} });\n', 'webview/panel.js': 'joplin.views.menus.create(\'m\', \'M\', []);\n' }) },
		];
		for (const n of negatives) {
			const scan = await menusApi().scanPlugin(new Uint8Array(n.input));
			expect({ case: n.label, offered: scan.menusOffered, inIndex: scan.menus.filter(m => m.entry === 'index.js') }).toEqual({ case: n.label, offered: false, inIndex: [] });
		}
	});

	test('m2-ac29-u04 NEG the option off (unset or false) leaves index.js byte-identical and changes ["platforms"]; on a plugin without menu APIs the option on changes nothing (menusOffered false)', async () => {
		const input = canary();
		const unset = await withMenus(input);
		const off = await withMenus(input, false);
		for (const [label, out] of [['unset', unset], ['false', off]] as const) {
			expect({ label, indexIdentical: entry(out.output, 'index.js').content.equals(entry(input, 'index.js').content) }).toEqual({ label, indexIdentical: true });
			expect({ label, changes: (manifestIn(out.output).notestead_repack as { changes?: unknown }).changes, keys: out.changes.map(c => c.key), offered: out.menusOffered }).toEqual({ label, changes: ['platforms'], keys: ['platforms', 'name', 'notestead_repack'], offered: true });
		}
		expect(sha256(off.output)).toBe(sha256(unset.output));
		const clean = fixturePlugin('menus-clean');
		const cleanOn = await withMenus(clean, true);
		const cleanOff = await withMenus(clean, false);
		expect({ offered: cleanOn.menusOffered, same: sha256(cleanOn.output) === sha256(cleanOff.output), keys: cleanOn.changes.map(c => c.key) }).toEqual({ offered: false, same: true, keys: ['platforms', 'name', 'notestead_repack'] });
	});

	test('m2-ac29-u05 never twice: repacking the U01 output with the option on is refused already-repacked, with no output', async () => {
		const once = await withMenus(canary(), true);
		const again = expectRefused(await menusApi().repackPlugin(once.output, { menus: true }), 'second repack');
		expect(again.code).toBe('already-repacked');
	});

	test('m2-ac29-u06 edge entries: no root index.js (only dist/index.js) is not offered; index.js with a pax size= record is refused not-a-tar naming it; ./index.js is the root entry and keeps its name record', async () => {
		const distOnly = fixturePlugin('menus-dist', { 'dist/index.js': 'joplin.views.menus.create(\'m\', \'M\', []);\n' });
		const scan = await menusApi().scanPlugin(new Uint8Array(distOnly));
		expect(scan.menusOffered).toBe(false);
		const distOut = await withMenus(distOnly, true);
		expect({ offered: distOut.menusOffered, same: sha256(distOut.output) === sha256((await withMenus(distOnly, false)).output) }).toEqual({ offered: false, same: true });

		const paxSized = ustarRaw([
			{ name: 'index.js', data: Buffer.from(menusIndex), paxSize: true },
			{ name: 'manifest.json', data: Buffer.from(`${JSON.stringify(fixtureManifest('menus-paxsize'), null, 2)}\n`) },
		]);
		expectOk(await menusApi().repackPlugin(new Uint8Array(paxSized), { menus: false }), 'positive control: the same file with the option off');
		const refused = expectRefused(await menusApi().repackPlugin(new Uint8Array(paxSized), { menus: true }), 'pax size= on index.js');
		expect({ code: refused.code, entry: refused.entry }).toEqual({ code: 'not-a-tar', entry: 'index.js' });

		const dotSlash = ustarRaw([
			{ name: './index.js', data: Buffer.from(menusIndex) },
			{ name: './manifest.json', data: Buffer.from(`${JSON.stringify(fixtureManifest('menus-dotslash'), null, 2)}\n`) },
		]);
		const out = await withMenus(dotSlash, true);
		const after = records(out.output).find(r => r.rawName === './index.js');
		expect(after?.content.subarray(0, Buffer.byteLength(menusApi().MENU_PRELUDE)).toString('utf8')).toBe(menusApi().MENU_PRELUDE);
		expect(after?.header.subarray(0, 100).equals(records(dotSlash)[0].header.subarray(0, 100))).toBe(true);
	});

	test('m2-ac29-u07 the prelude is safe to paste in front of any plugin script (G1): no top-level declaration, return or await, ends in ";", and every tricky original still runs once (positive: each original alone)', async () => {
		const prelude = menusApi().MENU_PRELUDE;
		const sf = ts.createSourceFile('prelude.js', prelude, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
		const diagnostics = (sf as unknown as { parseDiagnostics?: ts.Diagnostic[] }).parseDiagnostics ?? [];
		expect(diagnostics.map(d => ts.flattenDiagnosticMessageText(d.messageText, ' '))).toEqual([]);
		const topLevel = sf.statements.map(s => ts.SyntaxKind[s.kind]);
		expect(topLevel.filter(k => k !== 'ExpressionStatement' && k !== 'EmptyStatement')).toEqual([]);
		const topLevelAwait: string[] = [];
		const walk = (node: ts.Node, inFunction: boolean): void => {
			if (!inFunction && (ts.isAwaitExpression(node) || (ts.isForOfStatement(node) && node.awaitModifier))) topLevelAwait.push(node.getText(sf).slice(0, 40));
			ts.forEachChild(node, child => walk(child, inFunction || ts.isFunctionLike(node)));
		};
		walk(sf, false);
		expect(topLevelAwait).toEqual([]);
		expect(prelude.trimEnd().endsWith(';')).toBe(true);

		const originals: [string, string][] = [
			['iife', '(() => { __nstMark(\'iife\'); })()'],
			['array', '[1].forEach(() => __nstMark(\'array\'));'],
			['template', '`x`.length; __nstMark(\'template\');'],
			['regex', '/re/.test(\'\'); __nstMark(\'regex\');'],
			['plus', '+1; __nstMark(\'plus\');'],
			['minus', '-1; __nstMark(\'minus\');'],
			['directive', '"use strict"; __nstMark(\'directive\');'],
			['var-require', 'var require = window.require; __nstMark(\'var-require\');'],
			['const-os', 'const os = 1; __nstMark(\'const-os\');'],
			['let-window2', 'let window2 = 1; __nstMark(\'let-window2\');'],
			['fn-joplinWrap', 'function joplinWrap() {} __nstMark(\'fn-joplinWrap\');'],
			['const-joplin', 'const joplin = window.joplin; __nstMark(\'const-joplin\');'],
			['let-process', 'let process = {}; __nstMark(\'let-process\');'],
		];
		// Every identifier of the prelude's source, declared by the plugin at its top level (var and let): a free reference of the
		// prelude to one of them would see the plugin's binding (undefined, or a TDZ error). Standard globals and words that cannot be
		// declared in strict mode are left out.
		const allowed = new Set(['globalThis', 'window', 'Object', 'Array', 'Promise', 'Error', 'TypeError', 'String', 'Number', 'Boolean', 'Symbol', 'Reflect', 'JSON', 'Map', 'Set', 'WeakMap', 'WeakSet', 'Math', 'Date', 'RegExp', 'Proxy', 'Function', 'undefined', 'NaN', 'Infinity', 'console', 'arguments', 'eval', 'queueMicrotask', 'setTimeout', 'clearTimeout', 'implements', 'interface', 'let', 'package', 'private', 'protected', 'public', 'static', 'yield', 'async', 'await', 'of', 'get', 'set']);
		const identifiers = new Set<string>();
		const collect = (node: ts.Node): void => {
			if (ts.isIdentifier(node) && !allowed.has(node.text)) identifiers.add(node.text);
			ts.forEachChild(node, collect);
		};
		collect(sf);
		const names = [...identifiers].sort();
		if (names.length > 0) {
			originals.push(['var-all', `var ${names.join(', ')}; __nstMark('var-all');`]);
			originals.push(['let-all', `let ${names.map(n => `${n} = 1`).join(', ')}; __nstMark('let-all');`]);
		}
		for (const [label, original] of originals) {
			const alone = await runPlugin(original, { idleMs: 20 });
			expect({ label, error: alone.scriptError, marks: alone.marks.map(m => m.value) }).toEqual({ label, error: undefined, marks: [label] });
			const withPrelude = await runPlugin(original, { prelude, idleMs: 20 });
			expect({ label, error: withPrelude.scriptError, marks: withPrelude.marks.map(m => m.value) }).toEqual({ label, error: undefined, marks: [label] });
		}
	});

	test('m2-ac29-u08 determinism: two runs give the same bytes, the input is not changed, and MENU_PRELUDE has no carriage return and no U+2028/U+2029', async () => {
		const input = canary();
		const copy = Buffer.from(input);
		const a = await withMenus(input, true);
		const b = await withMenus(input, true);
		expect(sha256(a.output)).toBe(sha256(b.output));
		expect(input.equals(copy)).toBe(true);
		expect(/[\r\u2028\u2029]/.test(menusApi().MENU_PRELUDE)).toBe(false);
	});
});
