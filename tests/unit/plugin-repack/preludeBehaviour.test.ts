// The menu script's behaviour, run in the prelude sandbox (docs/test-plans/M2-S12b.md §M2-AC29 to §M2-AC31; ADR-0011 R10 to R13).
// - M2-AC29 which commands get a button (R10, R11), when (R11.3), the skip lines (R11.5), and nothing at all on desktop (R12).
// - M2-AC30 every menu command once in the note action menu, through `toolbarButtons.create(<id>, <command>, 'noteToolbar')` with
//   ids `notestead-menus-<n>`; the plugin's own calls pass through unchanged; the `os` stub and its scope (R13).
// - M2-AC31 the fail-safe: no global, or one that cannot be replaced, gives exactly one line and a plugin that runs as in phase 1a.
// The browser is the authority (M2-AC30-01); here the fake has upstream's shape (pre-h-01…05).
import { describe, expect, test } from '@jest/globals';
import { menusApi } from './api.ts';
import { pluginCalls, preludeIdPrefix, prefixedLines, runPlugin } from './preludeHarness.ts';
import type { HarnessOptions, HarnessRun } from './preludeHarness.ts';

const prelude = (): string => menusApi().MENU_PRELUDE;
const prefix = (): string => menusApi().PRELUDE_LOG_PREFIX;
const withPrelude = async (original: string, opts: HarnessOptions = {}): Promise<HarnessRun> => runPlugin(original, { ...opts, prelude: prelude() });
const failSafeReasons = ['window.joplin is not set', 'window.joplin cannot be replaced'];

// A plugin whose onStart runs `body` and then marks its own end.
const plugin = (body: string): string => `
joplin.plugins.register({
	onStart: async () => {
${body}
		__nstMark('onStart-end');
	},
});
`;
const register = (...names: string[]): string => names.map(n => `\t\tawait joplin.commands.register({ name: '${n}', label: 'Label of ${n}', execute: async () => {} });`).join('\n');

// Like the canary: two noteToolbar buttons, a menuItems item for a toolbar command, a menuItems-only item, a two-level submenu.
const canaryLike = plugin(`${register('cmdToolbar', 'cmdShared', 'cmdMenuItem', 'cmdNested')}
		await joplin.views.toolbarButtons.create('tbToolbar', 'cmdToolbar', 'noteToolbar');
		await joplin.views.toolbarButtons.create('tbShared', 'cmdShared', 'noteToolbar');
		await joplin.views.menuItems.create('miShared', 'cmdShared');
		await joplin.views.menuItems.create('miMenuItem', 'cmdMenuItem');
		await joplin.views.menus.create('menu', 'Canary menu', [{ label: 'Sub', submenu: [{ label: 'Deeper', submenu: [{ commandName: 'cmdNested' }] }] }]);`);

const counts = (names: string[]): Record<string, number> => names.reduce<Record<string, number>>((acc, n) => ({ ...acc, [n]: (acc[n] ?? 0) + 1 }), {});

// The prelude's own button calls: three arguments, an id in its namespace, location noteToolbar.
const expectPreludeCallShape = (run: HarnessRun): void => {
	for (const c of run.calls.filter(x => x.path === 'views.toolbarButtons.create' && typeof x.args[0] === 'string' && x.args[0].startsWith(preludeIdPrefix))) {
		expect({ args: c.args.length, location: c.args[2], id: /^notestead-menus-\d+$/.test(String(c.args[0])) }).toEqual({ args: 3, location: 'noteToolbar', id: true });
	}
};

const skipLine = (command: string, reason: string): string => `${prefix()} skipped ${command}: ${reason}`;

describe('M2-S12b the menu script in the prelude harness', () => {
	describe('m2-ac29 which commands get a button, and when (unit, prelude harness; R10 to R12)', () => {
		test('m2-ac29-p06 only commands this plugin registered: undeclared and built-in commands get no button and one skip line each; a command registered after onStart gets its button once both exist', async () => {
			const run = await withPrelude(`
${plugin(`${register('cmdOwn')}
		await joplin.views.menuItems.create('miOwn', 'cmdOwn');
		await joplin.views.menuItems.create('miUndeclared', 'nstUndeclared');
		await joplin.views.menuItems.create('miBuiltin', 'exportPdf');
		await joplin.views.menuItems.create('miLate', 'cmdLate', 'tools');
		window.__nstLater = async () => {
			await joplin.commands.register({ name: 'cmdLate', execute: async () => {} });
			__nstMark('late-registered');
		};`)}
`, { declared: ['exportPdf'] });
			expect(run.scriptError).toBeUndefined();
			expect(run.preludeButtons().map(v => v.commandName)).toEqual(['cmdOwn']);
			expect(run.noteActionMenu()).toEqual(['cmdOwn']);
			const lines = prefixedLines(run, prefix()).map(l => l.text);
			expect(lines).toContain(skipLine('nstUndeclared', 'not registered by this plugin'));
			expect(lines).toContain(skipLine('exportPdf', 'not registered by this plugin'));
			await run.later('__nstLater');
			expect(run.scriptError).toBeUndefined();
			expect(counts(run.noteActionMenu())).toEqual({ cmdOwn: 1, cmdLate: 1 });
			expectPreludeCallShape(run);
		});

		test('m2-ac29-p07 commandArgs: occurrences only with non-empty commandArgs give no button (one "needs arguments" line); one argument-free occurrence, or commandArgs: [], is enough for one button', async () => {
			const run = await withPrelude(plugin(`${register('cmdArgs', 'cmdMixed', 'cmdEmptyArgs')}
		await joplin.views.menus.create('m1', 'Args', [
			{ commandName: 'cmdArgs', commandArgs: ['a'] },
			{ commandName: 'cmdArgs', commandArgs: ['b'] },
			{ commandName: 'cmdMixed', commandArgs: ['x'] },
			{ commandName: 'cmdMixed' },
			{ commandName: 'cmdEmptyArgs', commandArgs: [] },
		]);`));
			expect(run.scriptError).toBeUndefined();
			expect(counts(run.noteActionMenu())).toEqual({ cmdMixed: 1, cmdEmptyArgs: 1 });
			expect(prefixedLines(run, prefix()).map(l => l.text).filter(t => t.includes('cmdArgs'))).toEqual([skipLine('cmdArgs', 'needs arguments')]);
			expectPreludeCallShape(run);
		});

		test('m2-ac29-p08 locations (R10, confirmed by the user, S12-UD3): every location but folderContextMenu and tagContextMenu is mirrored, an unknown future location too; a command found only in those two gets a "folder or tag context menu" line', async () => {
			const mirrored = ['file', 'edit', 'view', 'note', 'tools', 'help', 'context', 'noteListContextMenu', 'editorContextMenu', 'someFutureLocation'];
			const commands = mirrored.map(l => `cmd_${l}`);
			const run = await withPrelude(plugin(`${register(...commands, 'cmdFolder', 'cmdTag', 'cmdFolderMenu', 'cmdBoth')}
${mirrored.map(l => `\t\tawait joplin.views.menuItems.create('mi_${l}', 'cmd_${l}', '${l}');`).join('\n')}
		await joplin.views.menuItems.create('miFolder', 'cmdFolder', 'folderContextMenu');
		await joplin.views.menuItems.create('miTag', 'cmdTag', 'tagContextMenu');
		await joplin.views.menus.create('folderMenu', 'Folder menu', [{ commandName: 'cmdFolderMenu' }], 'folderContextMenu');
		await joplin.views.menuItems.create('miBothFolder', 'cmdBoth', 'folderContextMenu');
		await joplin.views.menuItems.create('miBothTools', 'cmdBoth', 'tools');`));
			expect(run.scriptError).toBeUndefined();
			expect(Object.keys(counts(run.noteActionMenu())).sort()).toEqual([...commands, 'cmdBoth'].sort());
			expect(Object.values(counts(run.noteActionMenu())).every(n => n === 1)).toBe(true);
			const lines = prefixedLines(run, prefix()).map(l => l.text);
			for (const c of ['cmdFolder', 'cmdTag', 'cmdFolderMenu']) expect(lines).toContain(skipLine(c, 'folder or tag context menu'));
			expect(lines.some(l => l.includes('cmdBoth'))).toBe(false);
			expectPreludeCallShape(run);
		});

		test('m2-ac29-p13 timing (R11.3): buttons are created after onStart settles (also when it rejects); a later eligible command gets its button at once; a later plugin noteToolbar button for a covered command is not forwarded and resolves undefined', async () => {
			const run = await withPrelude(plugin(`${register('cmdA')}
		await joplin.views.menuItems.create('miA', 'cmdA');
		window.__nstLater = async () => {
			await joplin.commands.register({ name: 'cmdB', execute: async () => {} });
			await joplin.views.menuItems.create('miB', 'cmdB');
			__nstMark('b-created');
		};
		window.__nstOwnButton = async () => {
			const r = await joplin.views.toolbarButtons.create('ownA', 'cmdA', 'noteToolbar');
			__nstMark('own-button:' + String(r));
		};`));
			expect(run.scriptError).toBeUndefined();
			const end = run.marks.find(m => m.value === 'onStart-end');
			expect(end).toBeDefined();
			const created = run.calls.filter(c => c.path === 'views.toolbarButtons.create' && String(c.args[0]).startsWith(preludeIdPrefix));
			expect(created.map(c => c.args[1])).toEqual(['cmdA']);
			expect(created.every(c => c.seq > (end?.seq ?? Infinity))).toBe(true);

			await run.later('__nstLater');
			expect(counts(run.noteActionMenu())).toEqual({ cmdA: 1, cmdB: 1 });
			await run.later('__nstOwnButton');
			expect(run.marks.map(m => m.value)).toContain('own-button:undefined');
			expect(run.calls.filter(c => c.path === 'views.toolbarButtons.create' && c.args[0] === 'ownA')).toEqual([]);
			expect(counts(run.noteActionMenu())).toEqual({ cmdA: 1, cmdB: 1 });

			const rejecting = await withPrelude(`
joplin.plugins.register({ onStart: async () => {
${register('cmdR')}
	await joplin.views.menuItems.create('miR', 'cmdR');
	throw new Error('the plugin failed half-way');
} });
`);
			expect(rejecting.onStartOutcome).toBe('rejected');
			expect(rejecting.noteActionMenu()).toEqual(['cmdR']);
			expectPreludeCallShape(run);
		});

		test('m2-ac29-p14 skip lines (R11.5): one line per skipped command, not per occurrence, in the form "<prefix> skipped <command>: <reason>"; never naming a fail-safe reason', async () => {
			const run = await withPrelude(plugin(`${register('cmdOk')}
		await joplin.views.menuItems.create('u1', 'nstUndeclared');
		await joplin.views.menuItems.create('u2', 'nstUndeclared', 'edit');
		await joplin.views.menus.create('um', 'Menu', [{ commandName: 'nstUndeclared' }, { commandName: 'cmdOk' }]);`));
			const lines = prefixedLines(run, prefix()).map(l => l.text);
			expect(lines).toEqual([skipLine('nstUndeclared', 'not registered by this plugin')]);
			for (const reason of failSafeReasons) expect(lines.some(l => l.includes(reason))).toBe(false);
			expect(prefix()).toBe('Notestead menu script:');
		});

		test('m2-ac29-p15 desktop (R12): with globalThis.process.versions.electron a string, the prelude wraps nothing, require(\'os\') is the host\'s, no prefixed line is written, and the plugin\'s calls are those of a run without it', async () => {
			const baseline = await runPlugin(`window.__os = require('os');\n${canaryLike}`, { electron: true });
			const run = await withPrelude(`window.__os = require('os');\n${canaryLike}`, { electron: true });
			expect(run.scriptError).toBeUndefined();
			expect(run.window.joplin).toBe(run.fake);
			expect(run.window.require).toBe(run.runnerRequire);
			expect(run.window.__os).toBe(run.nodeOs);
			expect(run.preludeButtons()).toEqual([]);
			expect(prefixedLines(run, prefix())).toEqual([]);
			expect(pluginCalls(run)).toEqual(pluginCalls(baseline));
		});

		// R11.3 as ruled: buttons wait for onStart to settle. A plugin that never calls plugins.register (upstream allows it:
		// JoplinPlugins.register only starts onStart), or whose onStart never settles (upstream does not await onStart, so a plugin
		// may wait there on a dialog or a loop), gets no button. This pins that it then runs exactly as phase 1a: nothing breaks, its
		// calls pass through, no false fail-safe line. Whether it should get buttons is Q-A7 for the architect (test plan).
		test('m2-ac29-p17 no settled onStart (R11.3; Q-A7): without plugins.register, or with an onStart that never settles, the plugin\'s calls pass through unchanged, nothing breaks, no fail-safe line, and no prelude button', async () => {
			const noRegister = `
${register('cmdTop').replace(/^\t\t/gm, '')}
await joplin.views.menuItems.create('miTop', 'cmdTop');
__nstMark('top-end');
`;
			const neverSettles = plugin(`${register('cmdHang')}
		await joplin.views.menuItems.create('miHang', 'cmdHang');
		__nstMark('before-hang');
		await new Promise(() => {});`);
			for (const [name, original, mark] of [['no plugins.register', noRegister, 'top-end'], ['onStart never settles', neverSettles, 'before-hang']] as const) {
				const opts = { onStartMayHang: true };
				const baseline = await runPlugin(original, opts);
				const run = await withPrelude(original, opts);
				expect({ name, scriptError: run.scriptError }).toEqual({ name, scriptError: undefined });
				expect({ name, onStart: run.onStartOutcome }).toEqual({ name, onStart: name === 'no plugins.register' ? 'not called' : 'pending' });
				expect({ name, marks: run.marks.map(m => m.value) }).toEqual({ name, marks: [mark] });
				expect({ name, calls: pluginCalls(run) }).toEqual({ name, calls: pluginCalls(baseline) });
				expect({ name, buttons: run.preludeButtons() }).toEqual({ name, buttons: [] });
				expect({ name, menu: run.noteActionMenu() }).toEqual({ name, menu: [] });
				for (const reason of failSafeReasons) expect({ name, reason, lines: run.console.filter(c => c.text.includes(reason)).map(c => c.text) }).toEqual({ name, reason, lines: [] });
			}
		});
	});

	describe('m2-ac30 menu commands in the note action menu (unit, prelude harness)', () => {
		test('m2-ac30-p01 flattened, once: one noteToolbar button per command named in menus (every level) or menuItems; commands with a button get none; no button for labels', async () => {
			const run = await withPrelude(canaryLike);
			expect(run.scriptError).toBeUndefined();
			expect(counts(run.noteActionMenu())).toEqual({ cmdToolbar: 1, cmdShared: 1, cmdMenuItem: 1, cmdNested: 1 });
			expect(run.preludeButtons().map(v => v.commandName).sort()).toEqual(['cmdMenuItem', 'cmdNested']);
			for (const label of ['Canary menu', 'Sub', 'Deeper']) expect(run.views.some(v => v.kind === 'toolbarButton' && v.commandName === label)).toBe(false);
			expectPreludeCallShape(run);
		});

		test('m2-ac30-p02 either order: the shared command\'s menu item before or after its toolbar button, it is listed once and no create rejects', async () => {
			for (const order of ['menu first', 'button first'] as const) {
				const steps = ['\t\tawait joplin.views.menuItems.create(\'mi\', \'cmdShared\');', '\t\tawait joplin.views.toolbarButtons.create(\'tb\', \'cmdShared\', \'noteToolbar\');'];
				const run = await withPrelude(plugin(`${register('cmdShared')}\n${(order === 'menu first' ? steps : [...steps].reverse()).join('\n')}`));
				expect({ order, error: run.scriptError, outcome: run.onStartOutcome, menu: run.noteActionMenu() }).toEqual({ order, error: undefined, outcome: 'resolved', menu: ['cmdShared'] });
			}
		});

		test('m2-ac30-p03 across APIs: one command in two menus and in menuItems gets one button', async () => {
			const run = await withPrelude(plugin(`${register('cmdX')}
		await joplin.views.menus.create('m1', 'One', [{ commandName: 'cmdX' }]);
		await joplin.views.menus.create('m2', 'Two', [{ label: 'Sub', submenu: [{ commandName: 'cmdX' }] }], 'edit');
		await joplin.views.menuItems.create('mi', 'cmdX', 'view');`));
			expect(run.noteActionMenu()).toEqual(['cmdX']);
		});

		test('m2-ac30-p04 separators, label-only items and empty submenus give no button and no rejection', async () => {
			const run = await withPrelude(plugin(`${register('cmdY')}
		await joplin.views.menus.create('m', 'Menu', [
			{ type: 'separator' },
			{ label: 'Just a label' },
			{ label: 'Empty', submenu: [] },
			{ commandName: 'cmdY' },
		]);`));
			expect({ error: run.scriptError, outcome: run.onStartOutcome, menu: run.noteActionMenu() }).toEqual({ error: undefined, outcome: 'resolved', menu: ['cmdY'] });
		});

		test('m2-ac30-p05 legacy arities (G5) are read as upstream reads them: a two-argument toolbar button counts for the dedupe; legacy menuItems and menus calls get buttons', async () => {
			const run = await withPrelude(plugin(`${register('cmdLegacyTb', 'cmdLegacyMi', 'cmdLegacyMenu')}
		await joplin.views.toolbarButtons.create('cmdLegacyTb', 'noteToolbar');
		await joplin.views.menuItems.create('miTb', 'cmdLegacyTb');
		await joplin.views.menuItems.create('cmdLegacyMi', 'tools', { accelerator: 'CmdOrCtrl+Alt+L' });
		await joplin.views.menus.create('Legacy menu', [{ commandName: 'cmdLegacyMenu' }]);`));
			expect(run.scriptError).toBeUndefined();
			expect(counts(run.noteActionMenu())).toEqual({ cmdLegacyTb: 1, cmdLegacyMi: 1, cmdLegacyMenu: 1 });
			expect(run.preludeButtons().map(v => v.commandName).sort()).toEqual(['cmdLegacyMenu', 'cmdLegacyMi']);
		});

		test('m2-ac30-p09 the prelude\'s own failures stay inside: its rejected create never reaches the plugin (onStart completes, a prefixed line names the command); a plugin id in the prelude\'s namespace breaks nothing', async () => {
			const run = await withPrelude(canaryLike, { rejectCreate: v => (v.id.startsWith(preludeIdPrefix) ? 'simulated failure of the prelude\'s create' : undefined) });
			expect({ error: run.scriptError, outcome: run.onStartOutcome, end: run.marks.some(m => m.value === 'onStart-end') }).toEqual({ error: undefined, outcome: 'resolved', end: true });
			const lines = prefixedLines(run, prefix()).map(l => l.text);
			for (const c of ['cmdMenuItem', 'cmdNested']) expect({ command: c, named: lines.some(l => l.includes(c)) }).toEqual({ command: c, named: true });
			expect(counts(run.noteActionMenu())).toEqual({ cmdToolbar: 1, cmdShared: 1 });

			const collision = await withPrelude(plugin(`${register('cmdA', 'cmdB')}
		try { await joplin.views.toolbarButtons.create('${preludeIdPrefix}0', 'cmdA', 'noteToolbar'); __nstMark('own-create-ok'); } catch (e) { __nstMark('own-create-failed: ' + e.message); }
		await joplin.views.menuItems.create('miB', 'cmdB');`));
			expect(collision.marks.map(m => m.value)).toEqual(['own-create-ok', 'onStart-end']);
			expect(collision.scriptError).toBeUndefined();
			const menu = counts(collision.noteActionMenu());
			expect(menu.cmdA).toBe(1);
			expect(menu.cmdB === 1 || prefixedLines(collision, prefix()).some(l => l.text.includes('cmdB'))).toBe(true);
		});

		test('m2-ac30-p10 pass-through: every call the plugin makes reaches the fake with identical arguments, in order, and returns its value; onStart runs once; the prelude never reads then on the proxy', async () => {
			const original = `
${plugin(`${register('cmdToolbar', 'cmdMenuItem')}
		__nstMark(await joplin.settings.value('someSetting'));
		await joplin.views.toolbarButtons.create('tbToolbar', 'cmdToolbar', 'noteToolbar');
		__nstMark(await joplin.data.get(['notes'], { fields: ['id', 'title'] }));
		await joplin.views.menuItems.create('miMenuItem', 'cmdMenuItem', 'tools', { accelerator: 'CmdOrCtrl+Shift+M' });
		await joplin.contentScripts.register('codeMirrorPlugin', 'cs', './cs.js');`)}`;
			const baseline = await runPlugin(original);
			const run = await withPrelude(original);
			expect(run.scriptError).toBeUndefined();
			expect(pluginCalls(run)).toEqual(pluginCalls(baseline));
			expect(run.marks.map(m => m.value)).toEqual(baseline.marks.map(m => m.value));
			expect(run.onStartCalls).toBe(1);
			expect(run.thenReads).toEqual([]);
		});

		test('m2-ac30-p11 the os stub (I-b5): tmpdir(), homedir() and platform() are non-empty strings and EOL is "\\n"', async () => {
			const run = await withPrelude(`
const o = require('os');
__nstMark(JSON.stringify({ tmpdir: o.tmpdir(), homedir: o.homedir(), platform: o.platform(), eol: o.EOL }));
${canaryLike}`);
			expect(run.scriptError).toBeUndefined();
			const r = JSON.parse(run.marks[0].value) as Record<string, unknown>;
			for (const k of ['tmpdir', 'homedir', 'platform']) expect({ k, nonEmptyString: typeof r[k] === 'string' && (r[k] as string).length > 0 }).toEqual({ k, nonEmptyString: true });
			expect(r.eol).toBe('\n');
		});

		test('m2-ac30-p12 NEG of the stub\'s scope: path is upstream\'s own object; child_process, node:os and fs throw upstream\'s error unchanged, and upstream\'s require is called once for each', async () => {
			const run = await withPrelude(`
window.__path = require('path');
for (const name of ['child_process', 'node:os', 'fs']) {
	try { require(name); __nstMark(name + ': returned'); } catch (e) { __nstMark(name + ': ' + e.message); }
}
${canaryLike}`);
			expect(run.scriptError).toBeUndefined();
			expect(run.window.__path).toBe(run.pathModule);
			expect(run.marks.map(m => m.value).filter(v => v !== 'onStart-end')).toEqual(['child_process', 'node:os', 'fs'].map(n => `${n}: Unable to require module ${n} on mobile.`));
			for (const n of ['child_process', 'node:os', 'fs']) expect({ n, calls: run.requireCalls.filter(c => c === n).length }).toEqual({ n, calls: 1 });
		});

		test('m2-ac30-p16 the os stub only stands in (R13): when upstream\'s require(\'os\') returns a module, the prelude returns that module', async () => {
			const upstreamOs = { tmpdir: () => '/upstream/tmp', EOL: '\n', __nst: 'upstream os' };
			const run = await withPrelude(`window.__os = require('os');\n${canaryLike}`, { modules: { os: upstreamOs } });
			expect(run.scriptError).toBeUndefined();
			expect(run.window.__os).toBe(upstreamOs);
		});
	});

	describe('m2-ac31 the prelude\'s fail-safe (unit, prelude harness)', () => {
		const guarded = `
if (typeof joplin === 'undefined') { __nstMark('no joplin'); }
try { require('os'); __nstMark('os: returned'); } catch (e) { __nstMark('os: ' + e.message); }
`;

		test('m2-ac31-f01 no global: the prelude registers and wraps nothing (require is the runner\'s, os throws upstream\'s error), and writes exactly one line naming "window.joplin is not set"', async () => {
			const run = await withPrelude(guarded, { joplin: 'absent' });
			expect(run.scriptError).toBeUndefined();
			expect(run.window.require).toBe(run.runnerRequire);
			expect(run.marks.map(m => m.value)).toEqual(['no joplin', 'os: Unable to require module os on mobile.']);
			expect(run.calls).toEqual([]);
			const lines = prefixedLines(run, prefix());
			expect(lines).toHaveLength(1);
			expect(lines[0].text).toContain('window.joplin is not set');
		});

		for (const [id, mode] of [['m2-ac31-f02', 'non-writable'], ['m2-ac31-f03', 'getter-only']] as const) {
			test(`${id} a ${mode} global: one line naming "window.joplin cannot be replaced"; the plugin runs as in phase 1a (its own button and menus reach the fake, no prelude button, no os stub)`, async () => {
				const run = await withPrelude(`${guarded}\n${canaryLike}`, { joplin: mode });
				expect(run.scriptError).toBeUndefined();
				const lines = prefixedLines(run, prefix());
				expect(lines).toHaveLength(1);
				expect(lines[0].text).toContain('window.joplin cannot be replaced');
				expect(run.views.filter(v => v.kind === 'toolbarButton').map(v => v.id)).toEqual(['tbToolbar', 'tbShared']);
				expect(run.calls.filter(c => c.path === 'views.menus.create')).toHaveLength(1);
				expect(run.preludeButtons()).toEqual([]);
				expect(run.marks.map(m => m.value)).toContain('os: Unable to require module os on mobile.');
				expect(run.window.require).toBe(run.runnerRequire);
			});
		}

		test('m2-ac31-f04 one line, not one per call: a non-writable global and a plugin with five menus and ten menu items', async () => {
			const menus = Array.from({ length: 5 }, (_, i) => `\t\tawait joplin.views.menus.create('m${i}', 'Menu ${i}', [{ commandName: 'c${i}' }]);`).join('\n');
			const items = Array.from({ length: 10 }, (_, i) => `\t\tawait joplin.views.menuItems.create('i${i}', 'c${i % 5}');`).join('\n');
			const run = await withPrelude(plugin(`${register('c0', 'c1', 'c2', 'c3', 'c4')}\n${menus}\n${items}`), { joplin: 'non-writable' });
			expect(prefixedLines(run, prefix())).toHaveLength(1);
		});

		test('m2-ac31-n01 NEG both assumptions true: no line names either fail-safe reason (positive: f01 and f02 see the line)', async () => {
			const run = await withPrelude(canaryLike);
			expect(run.scriptError).toBeUndefined();
			for (const reason of failSafeReasons) expect({ reason, lines: run.console.filter(c => c.text.includes(reason)).map(c => c.text) }).toEqual({ reason, lines: [] });
		});
	});
});
