// SPDX-License-Identifier: AGPL-3.0-or-later
// The menu script (ADR-0011 decision 1 "Phase 1b", Amendments R10 to R13): the text that is put in front of a plugin's root index.js.
// This file only holds that text; the library never evaluates it. The text is plain JavaScript that the plugin frame runs, in the
// same strict function body as the plugin's own top-level code, so it is one expression statement ending in ";" (no top-level
// declaration, return or await, and no ASI hazard against the original's first token), and it reaches every host global through
// `globalThis`, never as a bare identifier a plugin's own top-level `let process` or `const joplin` could shadow.
//
// What it does, with only the public plugin API from inside the plugin's own sandbox (nothing in the app is touched):
//  - Desktop (R12): when `globalThis.process.versions.electron` is a string it does nothing and writes nothing.
//  - Fail-safe (M2-AC31): when `window.joplin` is not set or cannot be replaced, or `window.require` is not a function, it writes one
//    prefixed line and changes nothing.
//  - Menus (R10, R11): it wraps `window.joplin` (a proxy whose every property read is a remote call, so the wrapper only reads
//    properties and forwards calls with `Reflect.apply`; it never reads `then`, awaits, spreads or enumerates it). It collects the
//    commands the plugin registers, the commands named by `views.menus` and `views.menuItems` (every level of a submenu) and the
//    plugin's own `noteToolbar` buttons. Once the plugin's `onStart` has settled it creates one `noteToolbar` button
//    (`toolbarButtons.create('notestead-menus-<n>', <command>, 'noteToolbar')`) per command the plugin registered, that appears in a
//    mirrored location without `commandArgs` and has no button yet. Later ones are created as they come.
//  - `os` (R13): `window.require` calls upstream's require first and returns a small stub only when that throws for `os`.
export const PRELUDE_LOG_PREFIX = 'Notestead menu script:';

export const MENU_PRELUDE: string = String.raw`(function () {
	const g = globalThis;
	const prefix = 'Notestead menu script:';
	const log = function (text) {
		try {
			g.console.warn(prefix + ' ' + text);
		} catch (error) {
			return;
		}
	};
	const why = function (error) {
		try {
			return String(error && error.message ? error.message : error);
		} catch (other) {
			return 'unknown error';
		}
	};
	try {
		const electron = g.process && g.process.versions && g.process.versions.electron;
		if (typeof electron === 'string') return;
	} catch (error) {
		// not a desktop frame
	}
	const real = g.joplin;
	if (real === undefined || real === null) {
		log('window.joplin is not set; the menu script does nothing');
		return;
	}
	const upstreamRequire = g.require;
	if (typeof upstreamRequire !== 'function') {
		log('window.require is not a function; the menu script does nothing');
		return;
	}

	const registered = new Set();
	const occurrences = new Map();
	const covered = new Set();
	const ours = new Set();
	const usedIds = new Set();
	const skipped = new Map();
	let settled = false;
	let counter = 0;

	const mirrored = function (location) {
		return location !== 'folderContextMenu' && location !== 'tagContextMenu';
	};
	const addOccurrence = function (name, location, args) {
		if (typeof name !== 'string' || name === '') return;
		let found = occurrences.get(name);
		if (!found) {
			found = { free: false, args: false };
			occurrences.set(name, found);
		}
		if (!mirrored(location)) return;
		if (args === undefined || args === null || (Array.isArray(args) && args.length === 0)) found.free = true;
		else found.args = true;
	};
	const walk = function (items, location, depth) {
		if (!Array.isArray(items) || depth > 32) return;
		for (const item of items) {
			if (!item || typeof item !== 'object') continue;
			addOccurrence(item.commandName, location, item.commandArgs);
			walk(item.submenu, location, depth + 1);
		}
	};

	const skip = function (name, reason) {
		if (skipped.get(name) === reason) return;
		skipped.set(name, reason);
		log('skipped ' + name + ': ' + reason);
	};
	const addButton = function (name) {
		ours.add(name);
		let id;
		do {
			id = 'notestead-menus-' + counter++;
		} while (usedIds.has(id));
		try {
			const result = Reflect.apply(real.views.toolbarButtons.create, undefined, [id, name, 'noteToolbar']);
			Promise.resolve(result).then(undefined, function (error) {
				log('could not add ' + name + ' to the note action menu: ' + why(error));
			});
		} catch (error) {
			log('could not add ' + name + ' to the note action menu: ' + why(error));
		}
	};
	const flush = function () {
		if (!settled) return;
		for (const [name, found] of occurrences) {
			if (ours.has(name) || covered.has(name)) continue;
			if (!registered.has(name)) skip(name, 'not registered by this plugin');
			else if (found.free) addButton(name);
			else if (found.args) skip(name, 'needs arguments');
			else skip(name, 'folder or tag context menu');
		}
	};
	const settle = function () {
		settled = true;
		flush();
	};
	const guarded = function (record, args) {
		try {
			record(args);
		} catch (error) {
			// the plugin's own call must never fail because of the bookkeeping
		}
		try {
			flush();
		} catch (error) {
			log('internal error: ' + why(error));
		}
	};

	const pluginsRegister = function (...args) {
		const script = args[0];
		if (!script || typeof script !== 'object' || typeof script.onStart !== 'function') {
			const result = Reflect.apply(real.plugins.register, undefined, args);
			settle();
			return result;
		}
		const original = script.onStart;
		const wrapped = Object.assign({}, script, {
			onStart: async function (...startArgs) {
				try {
					return await Reflect.apply(original, script, startArgs);
				} finally {
					settle();
				}
			},
		});
		return Reflect.apply(real.plugins.register, undefined, [wrapped, ...args.slice(1)]);
	};
	const commandsRegister = function (...args) {
		const result = Reflect.apply(real.commands.register, undefined, args);
		try {
			const name = args[0] && args[0].name;
			if (typeof name === 'string') {
				Promise.resolve(result).then(function () {
					registered.add(name);
					guarded(function () {}, args);
				}, function () {});
			}
		} catch (error) {
			// no bookkeeping, no button
		}
		return result;
	};
	const menusCreate = function (...args) {
		guarded(function (a) {
			const legacy = !Array.isArray(a[2]);
			if (!legacy && typeof a[0] === 'string') usedIds.add(a[0]);
			const items = legacy ? a[1] : a[2];
			const where = legacy ? a[2] : (a[3] === undefined ? 'tools' : a[3]);
			walk(items, typeof where === 'string' ? where : 'tools', 0);
		}, args);
		return Reflect.apply(real.views.menus.create, undefined, args);
	};
	const menuItemsCreate = function (...args) {
		guarded(function (a) {
			const legacy = a[2] !== undefined && typeof a[2] !== 'string';
			if (!legacy && typeof a[0] === 'string') usedIds.add(a[0]);
			const where = legacy ? (a[1] || 'tools') : (a[2] === undefined ? 'tools' : a[2]);
			addOccurrence(legacy ? a[0] : a[1], typeof where === 'string' ? where : 'tools', undefined);
		}, args);
		return Reflect.apply(real.views.menuItems.create, undefined, args);
	};
	const toolbarButtonsCreate = function (...args) {
		let forward = true;
		guarded(function (a) {
			const legacy = a.length < 3;
			if (!legacy && typeof a[0] === 'string') usedIds.add(a[0]);
			const name = legacy ? a[0] : a[1];
			const where = legacy ? a[1] : a[2];
			if (where !== 'noteToolbar' || typeof name !== 'string') return;
			if (ours.has(name)) forward = false;
			else covered.add(name);
		}, args);
		if (!forward) return Promise.resolve(undefined);
		return Reflect.apply(real.views.toolbarButtons.create, undefined, args);
	};

	const branch = function (read, overrides) {
		return new Proxy({}, {
			get: function (target, property) {
				if (typeof property === 'string' && Object.hasOwn(overrides, property)) return overrides[property];
				return read()[property];
			},
		});
	};
	const wrapper = branch(function () {
		return real;
	}, {
		plugins: branch(function () {
			return real.plugins;
		}, { register: pluginsRegister }),
		commands: branch(function () {
			return real.commands;
		}, { register: commandsRegister }),
		views: branch(function () {
			return real.views;
		}, {
			menus: branch(function () {
				return real.views.menus;
			}, { create: menusCreate }),
			menuItems: branch(function () {
				return real.views.menuItems;
			}, { create: menuItemsCreate }),
			toolbarButtons: branch(function () {
				return real.views.toolbarButtons;
			}, { create: toolbarButtonsCreate }),
		}),
	});
	// "Replaceable" as the canary defines it (I-b7): writable, or has a setter, or is configurable.
	const put = function (value) {
		try {
			g.joplin = value;
		} catch (error) {
			const descriptor = Object.getOwnPropertyDescriptor(g, 'joplin');
			if (!descriptor || !descriptor.configurable) return false;
			try {
				Object.defineProperty(g, 'joplin', { value: value, writable: true, enumerable: descriptor.enumerable, configurable: true });
			} catch (other) {
				return false;
			}
		}
		return g.joplin === value;
	};
	if (!put(wrapper)) {
		log('window.joplin cannot be replaced; the menu script does nothing');
		return;
	}

	const osStub = {
		EOL: '\n',
		tmpdir: function () {
			return '/tmp';
		},
		homedir: function () {
			return '/';
		},
		platform: function () {
			return 'linux';
		},
	};
	const wrappedRequire = function (...args) {
		try {
			return Reflect.apply(upstreamRequire, undefined, args);
		} catch (error) {
			if (args[0] === 'os') return osStub;
			throw error;
		}
	};
	try {
		g.require = wrappedRequire;
	} catch (error) {
		put(real);
		log('window.require cannot be replaced; the menu script does nothing');
	}
})();`;
