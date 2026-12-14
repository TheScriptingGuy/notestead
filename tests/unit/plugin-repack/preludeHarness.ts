// The prelude sandbox (docs/test-plans/M2-S12b.md, Harness items, pre-h-01…05): runs `<prelude>\n<original>` the way upstream's web
// plugin runner runs a plugin's index.js, in a `node:vm` context whose global is its own `window`, with an upstream-shaped fake of
// the `joplin` global and of upstream's `require`. It is a description of upstream's shape at the web pin v3.7.21, written by us,
// never a copy; `M2-AC31-A01` ties it to upstream at every bump, and the browser (`M2-AC30-01`) is the authority.
//
// Shape (upstream:packages/app-mobile/components/plugins/backgroundPage/startStopPlugin.ts:53-66, G1): one strict-mode script, the
// background bundle (it defines `pluginBackgroundPage`), then an async arrow that sets `window.require`, awaits
// `initializePluginBackgroundIframe` (which assigns `window.joplin`, initializePluginBackgroundIframe.ts:12) and then holds the
// plugin's script text, so the prelude shares the plugin's function scope. The only difference: the arrow's promise is kept
// (`__nstHost.done = …`) so the harness can report what the script threw, and the runner's `window.require` is remembered
// (`__nstHost.runnerRequire`) so a test can tell whether a prelude replaced it.
//
// The fake (G2): a Proxy over a function with only `get` and `apply` traps (upstream:packages/lib/utils/ipc/RemoteMessenger.ts:120-136):
// every property read is a new proxy, nothing is enumerable, `then` is a callable remote method, so `await joplin` never settles.
// Calls resolve on a later macrotask, as an IPC round trip does. The view rules are upstream's (G4, G5): ids become handles
// `plugin-view-<pluginId>-<id>` and a duplicate rejects; the legacy arities of the three `create` methods are read exactly as
// upstream reads them. `noteActionMenu()` lists the commands of the `noteToolbar` buttons and throws for an undeclared one, as the
// note screen does while rendering (G3).
//
// Unhandled rejections: an unhandled rejection in the plugin frame fails the running Jest test through jest-circus's own handler
// on the real process (shown with a planted rejection in the M2-S12b RED evidence); Jest's `process` global and its `node:process`
// and `createRequire` are separate from the real process, so the harness cannot record them itself. A run waits until it is quiet
// (`idleMs`), so a rejection lands inside the test that caused it.
//
// Evaluating our own prelude and the tests' tiny originals here is the unit layer's job (D-b3); the library never evaluates code.
import vm from 'node:vm';
import { waitFor } from '../../support/poll.ts';

export type JoplinMode = 'set' | 'absent' | 'non-writable' | 'getter-only';

export interface HarnessOptions {
	// prepended to the original with one "\n" (absent: the original alone)
	prelude?: string;
	// how `initializePluginBackgroundIframe` provides `window.joplin` (default 'set': a plain assignment, as upstream)
	joplin?: JoplinMode;
	// desktop (R12): `globalThis.process.versions.electron` is a string, and `require` is Node-like (`nodeModules`)
	electron?: boolean;
	// what upstream's `require` returns besides `path` (R13: a future upstream that provides `os`)
	modules?: Record<string, unknown>;
	// commands the app itself declares (built-ins); the plugin's own come from `commands.register`
	declared?: string[];
	// a create call that must reject: return its error message, or undefined
	rejectCreate?: (view: { api: ViewKind; id: string; commandName?: string }) => string | undefined;
	pluginId?: string;
	// how long the run must be quiet (no call, no pending reply) before it counts as settled
	idleMs?: number;
	// an onStart that never settles (M2-AC29-P17): it does not count as a pending reply, so the run can be quiet while it waits
	onStartMayHang?: boolean;
}

export type ViewKind = 'toolbarButton' | 'menuItem' | 'menu';

export interface FakeCall { seq: number; path: string; args: unknown[] }
export interface ConsoleCall { seq: number; level: string; text: string }
export interface Mark { seq: number; value: string }
export interface ViewRecord { seq: number; kind: ViewKind; id: string; handle: string; commandName?: string; location: string; label?: string; items?: unknown }

export interface HarnessRun {
	// a SyntaxError of the whole script, or what the script's async body threw ("<name>: <message>")
	scriptError?: string;
	// every call that reached the fake, in order (arguments cloned; functions as "[function]")
	calls: FakeCall[];
	console: ConsoleCall[];
	// `__nstMark(value)` calls of the original
	marks: Mark[];
	views: ViewRecord[];
	// the plugin's registered commands and the app's declared ones
	declared: () => string[];
	// how often the fake called the object's onStart, and how the last call ended
	onStartCalls: number;
	onStartOutcome: 'resolved' | 'rejected' | 'not called' | 'pending';
	// the paths on which `then` was read (G2: reading it is a remote call that never settles)
	thenReads: string[];
	// the names upstream's `require` (the fake) was called with
	requireCalls: string[];
	// the module the fake's require returns for `path` (identity checks)
	pathModule: Record<string, unknown>;
	// the Node-like `os` module of the desktop mode (identity checks)
	nodeOs: Record<string, unknown>;
	// the plugin frame's global object (its `window`)
	window: Record<string, unknown>;
	// the original `window.require` the runner set (before any prelude replaced it)
	runnerRequire: unknown;
	// the fake `joplin` the runner installed
	fake: unknown;
	// the note action menu's command names (one per noteToolbar button view, in order); throws `Command not found: <name>`
	noteActionMenu: () => string[];
	// calls `window[name]()` (a function the original stored for later) and waits until the run is quiet again
	later: (name: string) => Promise<void>;
	// views and calls of the prelude's own namespace (R11: ids `notestead-menus-<n>`)
	preludeButtons: () => ViewRecord[];
}

export const preludeIdPrefix = 'notestead-menus-';
const defaultPluginId = 'org.notestead.test.prelude';
const sanitize = (value: unknown, seen = new WeakSet<object>()): unknown => {
	if (typeof value === 'function') return '[function]';
	if (value === null || typeof value !== 'object') return value;
	if (seen.has(value)) return '[cycle]';
	seen.add(value);
	if (Array.isArray(value)) return value.map(v => sanitize(v, seen));
	return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, sanitize(v, seen)]));
};

const errorText = (error: unknown): string => {
	if (error && typeof error === 'object' && 'message' in error) {
		const e = error as { name?: unknown; message?: unknown };
		return `${String(e.name ?? 'Error')}: ${String(e.message)}`;
	}
	return String(error);
};

interface FakeState {
	seq: () => number;
	calls: FakeCall[];
	views: ViewRecord[];
	declared: Set<string>;
	thenReads: string[];
	pending: number;
	lastActivity: number;
	onStartCalls: number;
	onStartOutcome: HarnessRun['onStartOutcome'];
}

// The upstream-shaped fake of `window.joplin` (G2). Exported for the harness's own tests (pre-h-02).
export const createJoplinFake = (opts: Pick<HarnessOptions, 'declared' | 'rejectCreate' | 'pluginId' | 'onStartMayHang'> = {}): { joplin: unknown; state: FakeState } => {
	let counter = 0;
	const pluginId = opts.pluginId ?? defaultPluginId;
	const state: FakeState = {
		seq: () => ++counter,
		calls: [],
		views: [],
		declared: new Set(opts.declared ?? []),
		thenReads: [],
		pending: 0,
		lastActivity: Date.now(),
		onStartCalls: 0,
		onStartOutcome: 'not called',
	};

	const addView = (seq: number, kind: ViewKind, id: string, rest: Omit<ViewRecord, 'seq' | 'kind' | 'id' | 'handle'>): void => {
		// upstream:packages/lib/services/plugins/utils/createViewHandle.ts:5-8 and Plugin.ts:172-175
		if (!id) throw new Error('A view ID must be provided');
		const handle = `plugin-view-${pluginId}-${id}`;
		if (state.views.some(v => v.handle === handle)) throw new Error(`View already added or there is already a view with this ID: ${handle}`);
		const forced = opts.rejectCreate?.({ api: kind, id, commandName: rest.commandName });
		if (forced !== undefined) throw new Error(forced);
		state.views.push({ seq, kind, id, handle, ...rest });
	};

	const perPath = new Map<string, number>();
	const handle = (seq: number, path: string, args: unknown[]): unknown => {
		switch (path) {
		case 'plugins.register': {
			const script = args[0] as { onStart?: () => unknown } | undefined;
			if (script && typeof script.onStart === 'function') {
				const counted = opts.onStartMayHang ? 0 : 1;
				state.pending += counted;
				setImmediate(() => {
					state.onStartCalls++;
					state.onStartOutcome = 'pending';
					let result: unknown;
					try {
						result = (script.onStart as () => unknown)();
					} catch {
						state.onStartOutcome = 'rejected';
						state.pending -= counted;
						state.lastActivity = Date.now();
						return;
					}
					Promise.resolve(result).then(() => {
						state.onStartOutcome = 'resolved';
					}, () => {
						state.onStartOutcome = 'rejected';
					}).finally(() => {
						state.pending -= counted;
						state.lastActivity = Date.now();
					});
				});
			}
			return undefined;
		}
		case 'commands.register': {
			const command = args[0] as { name?: unknown } | undefined;
			if (typeof command?.name === 'string') state.declared.add(command.name);
			return undefined;
		}
		// upstream:packages/lib/services/plugins/api/JoplinViewsToolbarButtons.ts:27-33 (fewer than three arguments: legacy)
		case 'views.toolbarButtons.create': {
			let [id, commandName, location] = args as [string, string, string];
			if (args.length < 3) {
				location = commandName;
				commandName = id;
				id = `${state.views.length}`;
			}
			addView(seq, 'toolbarButton', id, { commandName, location });
			return undefined;
		}
		// upstream:packages/lib/services/plugins/api/JoplinViewsMenuItems.ts:30-37 (a non-string location: legacy)
		case 'views.menuItems.create': {
			let [id, commandName] = args as [string, string];
			let location: unknown = args[2] === undefined ? 'tools' : args[2];
			if (typeof location !== 'string') {
				location = (args[1] as unknown) || 'tools';
				commandName = args[0] as string;
				id = `${state.views.length}`;
			}
			addView(seq, 'menuItem', id, { commandName, location: location as string });
			return undefined;
		}
		// upstream:packages/lib/services/plugins/api/JoplinViewsMenus.ts:43-50 (a non-array third argument: legacy)
		case 'views.menus.create': {
			let [id, label, items] = args as [string, string, unknown];
			let location: unknown = args[3] === undefined ? 'tools' : args[3];
			if (!Array.isArray(items)) {
				location = (args[2] as unknown) || 'tools';
				items = args[1];
				label = args[0] as string;
				id = `${state.views.length}`;
			}
			addView(seq, 'menu', id, { label, items: sanitize(items), location: location as string });
			return undefined;
		}
		default: {
			// a value per path and per call of that path, so a baseline run and a run with a prelude compare equal
			const n = (perPath.get(path) ?? 0) + 1;
			perPath.set(path, n);
			return `fake-result:${path}#${n}`;
		}
		}
	};

	const invoke = (path: string[], args: unknown[]): unknown => {
		const seq = state.seq();
		const name = path.join('.');
		state.calls.push({ seq, path: name, args: sanitize(args) as unknown[] });
		state.lastActivity = Date.now();
		// `then` is a remote method like any other: the remote has none, and the callbacks are never called (G2)
		if (path[path.length - 1] === 'then') return new Promise(() => undefined);
		state.pending++;
		return new Promise((resolve, reject) => {
			setImmediate(() => {
				try {
					resolve(handle(seq, name, args));
				} catch (error) {
					reject(error);
				} finally {
					state.pending--;
					state.lastActivity = Date.now();
				}
			});
		});
	};

	const makeApiFor = (path: string[]): unknown => new Proxy(() => undefined, {
		get: (_target, property): unknown => {
			if (property === '___is_joplin_wrapper___') return true;
			const key = String(property);
			if (key === 'then') state.thenReads.push(path.join('.') || '(root)');
			return makeApiFor([...path, key]);
		},
		apply: (_target, _thisArg, argumentsList: unknown[]) => invoke(path, argumentsList),
	});

	return { joplin: makeApiFor([]), state };
};

// upstream:packages/app-mobile/components/plugins/backgroundPage/pluginRunnerBackgroundPage.ts:13-44 (no legacy plugin id here)
export const fakeRequire = (modules: Record<string, unknown>, pathModule: Record<string, unknown>, calls: string[]) => (moduleName: string): unknown => {
	calls.push(moduleName);
	if (moduleName === 'path') return pathModule;
	if (Object.hasOwn(modules, moduleName)) return modules[moduleName];
	throw new Error(`Unable to require module ${moduleName} on mobile.`);
};

const backgroundScript = `
var pluginBackgroundPage = {
	requireModule: function (moduleName, pluginId) {
		return __nstHost.requireModule(moduleName, pluginId);
	},
	initializePluginBackgroundIframe: async function (channelId) {
		await __nstHost.tick();
		var mode = __nstHost.mode;
		if (mode === 'set') window.joplin = __nstHost.fake;
		else if (mode === 'non-writable') Object.defineProperty(window, 'joplin', { value: __nstHost.fake, writable: false, enumerable: true, configurable: false });
		else if (mode === 'getter-only') Object.defineProperty(window, 'joplin', { get: function () { return __nstHost.fake; }, enumerable: true, configurable: false });
	},
};
`;

// The runner's script for `pluginScript` (G1's shape).
export const runnerScript = (pluginScript: string, pluginId: string): string => `
		"use strict";
		${backgroundScript}

		__nstHost.done = (async () => {
			window.require = function(module) {
				return pluginBackgroundPage.requireModule(module, ${JSON.stringify(pluginId)});
			};
			window.exports = window.exports || {};
			__nstHost.runnerRequire = window.require;

			await pluginBackgroundPage.initializePluginBackgroundIframe(${JSON.stringify('nst-channel')});

			${pluginScript}
		})();
	`;

// Quiet: no reply pending and no call, console line or mark for `idleMs` (the run's own end condition, polled with waitFor).
const waitQuiet = async (state: FakeState, idleMs: number, timeoutMs = 10_000): Promise<void> => {
	await waitFor(`the plugin run to be quiet for ${idleMs} ms`, async () => (state.pending === 0 && Date.now() - state.lastActivity >= idleMs ? true : undefined), { timeoutMs, intervalMs: 5 });
};

// Runs `original` (with `opts.prelude` in front, if given) and resolves once the run is quiet.
export const runPlugin = async (original: string, opts: HarnessOptions = {}): Promise<HarnessRun> => {
	const pluginId = opts.pluginId ?? defaultPluginId;
	const { joplin, state } = createJoplinFake(opts);
	const consoleCalls: ConsoleCall[] = [];
	const marks: Mark[] = [];
	const requireCalls: string[] = [];
	const pathModule: Record<string, unknown> = { sep: '/', join: (...p: string[]) => p.join('/'), __nst: 'fake path' };
	const nodeOs: Record<string, unknown> = { tmpdir: () => '/node/tmp', EOL: '\n', __nst: 'node os' };
	const upstreamRequire = fakeRequire(opts.modules ?? {}, pathModule, requireCalls);
	const nodeRequire = (moduleName: string): unknown => {
		requireCalls.push(moduleName);
		if (moduleName === 'os') return nodeOs;
		if (moduleName === 'path') return pathModule;
		throw new Error(`Cannot find module '${moduleName}'`);
	};
	const record = (level: string) => (...args: unknown[]): void => {
		consoleCalls.push({ seq: state.seq(), level, text: args.map(a => (typeof a === 'string' ? a : (() => {
			try {
				return JSON.stringify(a);
			} catch {
				return String(a);
			}
		})())).join(' ') });
		state.lastActivity = Date.now();
	};
	const host: Record<string, unknown> = {
		mode: opts.joplin ?? 'set',
		fake: joplin,
		tick: () => new Promise(r => setImmediate(r)),
		requireModule: (moduleName: string) => (opts.electron ? nodeRequire(moduleName) : upstreamRequire(moduleName)),
		done: undefined,
		runnerRequire: undefined,
	};
	const sandbox: Record<string, unknown> = {
		__nstHost: host,
		__nstMark: (value: unknown) => {
			marks.push({ seq: state.seq(), value: String(value) });
			state.lastActivity = Date.now();
		},
		console: { log: record('log'), info: record('info'), warn: record('warn'), error: record('error'), debug: record('debug') },
		// the plugin frame's own timers, browser globals a plugin or the prelude may use (the test itself never waits on them)
		// eslint-disable-next-line no-restricted-syntax -- a global of the sandboxed frame, not a delay in the test
		setTimeout,
		clearTimeout,
		// eslint-disable-next-line no-restricted-syntax -- a global of the sandboxed frame, not a delay in the test
		setInterval,
		clearInterval,
		queueMicrotask,
	};
	if (opts.electron) sandbox.process = { versions: { electron: '30.0.0', node: '20.0.0' } };
	// An ordinary global object (no contextify interceptors): a strict-mode write to a getter-only or non-writable global property
	// throws as it does on a browser `window` (pre-h-04).
	const context = vm.createContext(vm.constants.DONT_CONTEXTIFY) as Record<string, unknown>;
	for (const [key, value] of Object.entries(sandbox)) context[key] = value;
	vm.runInContext('globalThis.window = globalThis;', context);

	let scriptError: string | undefined;
	{
		const source = opts.prelude === undefined ? original : `${opts.prelude}\n${original}`;
		let script: vm.Script | undefined;
		try {
			script = new vm.Script(runnerScript(source, pluginId), { filename: 'plugin-background.js' });
		} catch (error) {
			scriptError = errorText(error);
		}
		if (script) {
			script.runInContext(context);
			try {
				await (host.done as Promise<unknown>);
			} catch (error) {
				scriptError = errorText(error);
			}
		}
		await waitQuiet(state, opts.idleMs ?? 100);
	}
	const win = context;
	const run: HarnessRun = {
		scriptError,
		calls: state.calls,
		console: consoleCalls,
		marks,
		views: state.views,
		declared: () => [...state.declared].sort(),
		get onStartCalls() {
			return state.onStartCalls;
		},
		get onStartOutcome() {
			return state.onStartOutcome;
		},
		thenReads: state.thenReads,
		requireCalls,
		pathModule,
		nodeOs,
		window: win,
		runnerRequire: host.runnerRequire,
		fake: joplin,
		noteActionMenu: () => {
			const names = state.views.filter(v => v.kind === 'toolbarButton' && v.location === 'noteToolbar').map(v => String(v.commandName));
			for (const n of names) if (!state.declared.has(n)) throw new Error(`Command not found: ${n}`);
			return names;
		},
		later: async (name: string) => {
			const fn = win[name];
			if (typeof fn !== 'function') throw new Error(`the original stored no function window.${name}`);
			try {
				await (fn as () => Promise<unknown>)();
			} catch (error) {
				run.scriptError = errorText(error);
			}
			await waitQuiet(state, opts.idleMs ?? 100);
		},
		preludeButtons: () => state.views.filter(v => v.id.startsWith(preludeIdPrefix)),
	};
	return run;
};

// The calls the original made itself: every call except the prelude's own `toolbarButtons.create` in its namespace.
export const pluginCalls = (run: HarnessRun): { path: string; args: unknown[] }[] =>
	run.calls.filter(c => !(c.path === 'views.toolbarButtons.create' && typeof c.args[0] === 'string' && c.args[0].startsWith(preludeIdPrefix))).map(c => ({ path: c.path, args: c.args }));

// Console calls whose text starts with `prefix`.
export const prefixedLines = (run: HarnessRun, prefix: string): ConsoleCall[] => run.console.filter(c => c.text.startsWith(prefix));
