// A fixture `joplin` package tree for the syncVersion guard (docs/test-plans/M3-S5.md; ADR-0003 A13 §1): `<root>/joplin/package.json`
// with, unless `lib` is false, its own `node_modules/@joplin/lib/package.json` and, unless `settingJs` is null, the lib's
// `models/Setting.js` with the given text. The reader resolves `@joplin/lib/package.json` from the `joplin` package directory
// (createRequire(<dir>/package.json)) and reads `models/Setting.js` as text, so this tree is all it can see. Not upstream code: the
// file only carries the lines a case needs.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export interface CliPackageFixture {
	// The `joplin` package directory (what `cliPackageDir` / readCliSyncVersion take).
	dir: string;
	// The fixture's models/Setting.js path (whether or not it was written).
	settingJs: string;
}

// Setting.js text shaped like the published file around the constant (upstream:packages/lib/models/Setting.ts:306, compiled), with
// `lines` in the constants object. A guard on the first line proves the file is read as text and never loaded as code.
export const settingJsWith = (lines: string[]): string => [
	'"use strict";',
	'throw new Error("nst-m3s5: this fixture Setting.js must be read as text, never required");',
	'const constants_ = {',
	'    env: \'dev\',',
	'    isDemo: false,',
	...lines,
	'    flagOpenDevTools: false,',
	'};',
	'',
].join('\n');

// `version`: the `joplin` manifest's version (default 3.7.1, the pin), what the supervisor records and compares (M3-AC14).
export const makeCliPackage = (root: string, opts: { settingJs?: string | null; lib?: boolean; version?: string } = {}): CliPackageFixture => {
	const dir = join(root, 'joplin');
	mkdirSync(dir, { recursive: true });
	writeFileSync(join(dir, 'package.json'), `${JSON.stringify({ name: 'joplin', version: opts.version ?? '3.7.1', bin: { joplin: './main.js' } }, null, '\t')}\n`);
	const libDir = join(dir, 'node_modules', '@joplin', 'lib');
	const settingJs = join(libDir, 'models', 'Setting.js');
	if (opts.lib === false) return { dir, settingJs };
	mkdirSync(join(libDir, 'models'), { recursive: true });
	writeFileSync(join(libDir, 'package.json'), `${JSON.stringify({ name: '@joplin/lib', version: '3.7.1' }, null, '\t')}\n`);
	const text = opts.settingJs === undefined ? settingJsWith(['    syncVersion: 3,']) : opts.settingJs;
	if (text !== null) writeFileSync(settingJs, text);
	return { dir, settingJs };
};
