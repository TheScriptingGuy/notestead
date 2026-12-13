// The prelude sandbox and its fakes (docs/test-plans/M2-S12b.md, Harness items pre-h-01…05). GREEN on arrival: they test the harness
// against upstream's shape at the web pin (G1 to G6), with no prelude, so the M2-S12b prelude tests cannot pass on a harness that is
// kinder than upstream.
import { afterEach, describe, expect, jest, test } from '@jest/globals';
import { createJoplinFake, fakeRequire, runPlugin } from '../plugin-repack/preludeHarness.ts';

describe('prelude harness (M2-S12b)', () => {
	afterEach(() => {
		jest.useRealTimers();
	});

	// An unhandled rejection in the plugin frame is not recorded here: jest-circus fails the running test with it (see the harness).
	test('pre-h-01 a plain original with no prelude registers what it calls: commands, views, console, marks, onStart once (positive)', async () => {
		const run = await runPlugin(`
			console.info('plain started');
			joplin.plugins.register({
				onStart: async () => {
					await joplin.commands.register({ name: 'cmdA', label: 'A', execute: async () => {} });
					await joplin.views.toolbarButtons.create('btnA', 'cmdA', 'noteToolbar');
					await joplin.views.menuItems.create('itemA', 'cmdA', 'tools');
					await joplin.views.menus.create('menuA', 'Menu A', [{ commandName: 'cmdA' }], 'tools');
					__nstMark('onStart-end');
				},
			});
		`);
		expect(run.scriptError).toBeUndefined();
		expect(run.calls.map(c => c.path)).toEqual(['plugins.register', 'commands.register', 'views.toolbarButtons.create', 'views.menuItems.create', 'views.menus.create']);
		expect(run.calls[0].args).toEqual([{ onStart: '[function]' }]);
		expect(run.views.map(v => [v.kind, v.id, v.commandName ?? v.label, v.location])).toEqual([
			['toolbarButton', 'btnA', 'cmdA', 'noteToolbar'],
			['menuItem', 'itemA', 'cmdA', 'tools'],
			['menu', 'menuA', 'Menu A', 'tools'],
		]);
		expect(run.views[0].handle).toBe('plugin-view-org.notestead.test.prelude-btnA');
		expect(run.declared()).toEqual(['cmdA']);
		expect(run.noteActionMenu()).toEqual(['cmdA']);
		expect(run.console.map(c => [c.level, c.text])).toEqual([['info', 'plain started']]);
		expect(run.marks.map(m => m.value)).toEqual(['onStart-end']);
		expect(run.onStartCalls).toBe(1);
		expect(run.onStartOutcome).toBe('resolved');
		expect(run.thenReads).toEqual([]);
		expect(run.window.require).toBe(run.runnerRequire);
		expect(typeof run.runnerRequire).toBe('function');
	});

	test('pre-h-02 the fake has upstream\'s proxy traits (G2): nothing enumerable, no "in", a new proxy per read, a callable then, and await never settles', async () => {
		const { joplin, state } = createJoplinFake();
		const j = joplin as Record<string, unknown>;
		expect(Object.keys(j)).toEqual([]);
		expect('views' in j).toBe(false);
		expect(j.views === j.views).toBe(false);
		expect(typeof j.then).toBe('function');
		expect(j.___is_joplin_wrapper___).toBe(true);
		expect(state.thenReads).toEqual(['(root)']);
		jest.useFakeTimers({ doNotFake: ['setImmediate', 'nextTick', 'queueMicrotask'] });
		let settled = 'pending';
		void (async () => {
			await (joplin as Promise<unknown>);
			settled = 'settled';
		})().catch(() => {
			settled = 'rejected';
		});
		await jest.advanceTimersByTimeAsync(100);
		expect(settled).toBe('pending');
		expect(state.calls.map(c => c.path)).toEqual(['then']);
	});

	test('pre-h-03 the fake require is upstream\'s (G6): path is returned, anything else throws "Unable to require module <name> on mobile."', () => {
		const calls: string[] = [];
		const path = { sep: '/' };
		const req = fakeRequire({}, path, calls);
		expect(req('path')).toBe(path);
		for (const name of ['os', 'child_process', 'node:os', 'fs']) expect(() => req(name)).toThrow(`Unable to require module ${name} on mobile.`);
		expect(calls).toEqual(['path', 'os', 'child_process', 'node:os', 'fs']);
		const withOs = fakeRequire({ os: { tmpdir: () => '/x' } }, path, []);
		expect((withOs('os') as { tmpdir: () => string }).tmpdir()).toBe('/x');
	});

	test('pre-h-04 the global modes, view ids and legacy arities are upstream\'s (G4, G5); an undeclared toolbar command breaks the note action menu (G3)', async () => {
		const probe = `
			const d = Object.getOwnPropertyDescriptor(window, 'joplin');
			__nstMark(JSON.stringify(d ? { writable: d.writable, set: typeof d.set, get: typeof d.get, configurable: d.configurable } : null));
			try { window.joplin = 1; __nstMark('assigned'); } catch (e) { __nstMark(e.name); }
		`;
		const marksOf = async (mode: 'set' | 'absent' | 'non-writable' | 'getter-only'): Promise<string[]> => (await runPlugin(probe, { joplin: mode })).marks.map(m => m.value);
		expect(await marksOf('set')).toEqual([JSON.stringify({ writable: true, set: 'undefined', get: 'undefined', configurable: true }), 'assigned']);
		expect(await marksOf('absent')).toEqual(['null', 'assigned']);
		expect(await marksOf('non-writable')).toEqual([JSON.stringify({ writable: false, set: 'undefined', get: 'undefined', configurable: false }), 'TypeError']);
		expect(await marksOf('getter-only')).toEqual([JSON.stringify({ set: 'undefined', get: 'function', configurable: false }), 'TypeError']);

		const run = await runPlugin(`
			joplin.plugins.register({ onStart: async () => {
				await joplin.commands.register({ name: 'c1', execute: async () => {} });
				await joplin.views.toolbarButtons.create('c1', 'noteToolbar');
				await joplin.views.menuItems.create('c1', 'tools', { accelerator: 'X' });
				await joplin.views.menuItems.create('item', 'c1');
				await joplin.views.menus.create('Label', [{ commandName: 'c1' }]);
				await joplin.views.toolbarButtons.create('dup', 'c1', 'noteToolbar');
				try { await joplin.views.toolbarButtons.create('dup', 'c1', 'noteToolbar'); } catch (e) { __nstMark(e.message); }
				await joplin.views.toolbarButtons.create('ghost', 'undeclaredCmd', 'noteToolbar');
			} });
		`);
		expect(run.views.map(v => [v.kind, v.id, v.commandName ?? v.label, v.location])).toEqual([
			['toolbarButton', '0', 'c1', 'noteToolbar'],
			['menuItem', '1', 'c1', 'tools'],
			['menuItem', 'item', 'c1', 'tools'],
			['menu', '3', 'Label', 'tools'],
			['toolbarButton', 'dup', 'c1', 'noteToolbar'],
			['toolbarButton', 'ghost', 'undeclaredCmd', 'noteToolbar'],
		]);
		expect(run.marks.map(m => m.value)).toEqual(['View already added or there is already a view with this ID: plugin-view-org.notestead.test.prelude-dup']);
		expect(() => run.noteActionMenu()).toThrow('Command not found: undeclaredCmd');
	});

	test('pre-h-05 the harness reports what breaks a plugin: a SyntaxError, a TDZ ReferenceError, a rejected onStart, a strict-mode write to an undeclared global (positive controls of M2-AC29-U07 and M2-AC30-P09)', async () => {
		expect((await runPlugin('const a = 1;\nconst a = 2;')).scriptError).toMatch(/^SyntaxError: /);
		expect((await runPlugin('x.y;\nlet x = 1;')).scriptError).toMatch(/^ReferenceError: /);
		const rejected = await runPlugin('joplin.plugins.register({ onStart: async () => { throw new Error(\'boom\'); } });');
		expect(rejected.onStartOutcome).toBe('rejected');
		const strict = await runPlugin('undeclaredGlobal = 1;');
		expect(strict.scriptError).toMatch(/^ReferenceError: /);
	});
});
