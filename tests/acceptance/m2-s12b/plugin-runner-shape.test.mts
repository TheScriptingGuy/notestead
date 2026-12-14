// M2-AC31-A01 (docs/test-plans/M2-S12b.md §M2-AC31, G1, G2, G6): the three upstream files the menu script and its unit harness depend
// on still have the shape ADR-0011 assumes, read from the upstream tree at web.commit (every bump; runs on every commit). The browser
// run (M2-AC31-E01, M2-AC30-01) is the authority; this is its early warning, and it keeps tests/unit/plugin-repack/preludeHarness.ts
// honest. NEG: scratch copies with one change each fail, naming the change.
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { upstreamFileAt } from '../support/upstream.mts';

const files = {
	startStop: 'packages/app-mobile/components/plugins/backgroundPage/startStopPlugin.ts',
	init: 'packages/app-mobile/components/plugins/backgroundPage/initializePluginBackgroundIframe.ts',
	runner: 'packages/app-mobile/components/plugins/backgroundPage/pluginRunnerBackgroundPage.ts',
};

interface Sources { startStop: string; init: string; runner: string }

// Every way the sources differ from ADR-0011's assumptions, or [].
const shapeProblems = (src: Sources): string[] => {
	const problems: string[] = [];
	const start = src.startStop.indexOf('const initialJavaScript = `');
	if (start < 0) return ['startStopPlugin.ts: no initialJavaScript template'];
	const end = src.startStop.indexOf('`;', start);
	const template = src.startStop.slice(start + 'const initialJavaScript = `'.length, end);
	if (!template.trimStart().startsWith('"use strict";')) problems.push('the runner script no longer starts with "use strict"');
	const order: [string, string][] = [
		['the async wrapper', '(async () => {'],
		['window.require is set', 'window.require = function(module) {'],
		['initializePluginBackgroundIframe is awaited', 'await pluginBackgroundPage.initializePluginBackgroundIframe('],
		['the plugin script', '${pluginScript}'],
		['the wrapper ends', '})();'],
	];
	let at = 0;
	for (const [what, needle] of order) {
		const i = template.indexOf(needle, at);
		if (i < 0) {
			problems.push(template.includes(needle) ? `the runner script's order changed: ${what} comes too early` : `the runner script no longer has: ${what}`);
			continue;
		}
		at = i + needle.length;
	}
	const awaitAt = template.indexOf('await pluginBackgroundPage.initializePluginBackgroundIframe(');
	const scriptAt = template.indexOf('${pluginScript}');
	if (awaitAt >= 0 && scriptAt >= 0 && awaitAt > scriptAt) problems.push('initializePluginBackgroundIframe is awaited after the plugin script (window.joplin would not be set when the prelude runs)');
	if (!/\)\.joplin\s*=\s*messenger\.remoteApi\.api\.joplin;/.test(src.init)) problems.push('initializePluginBackgroundIframe no longer sets window.joplin by plain assignment');
	if (/defineProperty\([^)]*joplin/.test(src.init)) problems.push('initializePluginBackgroundIframe defines window.joplin with Object.defineProperty');
	if (!src.runner.includes('throw new Error(`Unable to require module ${moduleName} on mobile.`);')) problems.push('requireModule\'s error message changed (M2-AC30-P12 and the canary report assert it)');
	if (!/if \(moduleName === 'path'\) \{\s*return pathLibrary;/.test(src.runner)) problems.push('requireModule no longer returns path');
	return problems;
};

const upstream = (): Sources => ({
	startStop: upstreamFileAt(files.startStop).toString('utf8'),
	init: upstreamFileAt(files.init).toString('utf8'),
	runner: upstreamFileAt(files.runner).toString('utf8'),
});

describe('M2-AC31-A01 the plugin runner\'s shape at web.commit (ADR-0011 prelude assumptions)', () => {
	it('M2-AC31-A01 strict script, require set, window.joplin assigned and awaited before the plugin script, upstream\'s require error', () => {
		assert.deepEqual(shapeProblems(upstream()), []);
	});

	it('M2-AC31-A01 NEG scratch copies: the await moved after the plugin script, a non-writable defineProperty, a changed error message each fail naming the change', () => {
		const src = upstream();
		const awaitLine = 'await pluginBackgroundPage.initializePluginBackgroundIframe(${JSON.stringify(messageChannelId)});';
		assert.ok(src.startStop.includes(awaitLine), 'fixture sanity: the await line is in startStopPlugin.ts');
		const moved = src.startStop.replace(awaitLine, '').replace('${pluginScript}', `\${pluginScript}\n\t\t\t${awaitLine}`);
		assert.ok(shapeProblems({ ...src, startStop: moved }).some(p => p.includes('initializePluginBackgroundIframe is awaited after the plugin script')));
		const defined = src.init.replace(/\(window as [^)]*\)\.joplin\s*=\s*messenger\.remoteApi\.api\.joplin;/, 'Object.defineProperty(window, \'joplin\', { value: messenger.remoteApi.api.joplin, writable: false });');
		assert.notEqual(defined, src.init, 'fixture sanity: the assignment was replaced');
		const definedProblems = shapeProblems({ ...src, init: defined });
		assert.ok(definedProblems.some(p => p.includes('plain assignment')) && definedProblems.some(p => p.includes('defineProperty')), JSON.stringify(definedProblems));
		const message = src.runner.replace('on mobile.`);', 'on this platform.`);');
		assert.ok(shapeProblems({ ...src, runner: message }).some(p => p.includes('requireModule\'s error message changed')));
	});
});
