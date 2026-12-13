// SPDX-License-Identifier: AGPL-3.0-or-later
// Builds the page's JavaScript: the library and the page script, each transpiled from TypeScript by the TypeScript compiler API
// (no bundler), plus the two JSON files the library imports. The output is committed under deploy/web/tool/app/js/ because the
// `web` image is built from deploy/web only; a unit test regenerates it and fails when the committed copy is stale.
// Node only (it is the build, not the library).
import { readFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import ts from 'typescript';

export interface BuiltFile { name: string; content: string }

// The library sources and the page script, in a fixed order.
const sources = ['constants', 'manifest', 'scan', 'tar', 'index'];

// Imports are flattened into one directory: `../src/index.ts` and `./tar.ts` become `./index.js` and `./tar.js`, and the two JSON
// imports become `./pin.json` and `./package.json`, which carry only the fields the library reads.
const rewriteImports = (js: string): string => js.replace(/(\bfrom\s+|\bimport\s+)(['"])([^'"]+)\2/g, (whole, lead: string, quote: string, spec: string) => {
	let target = spec;
	if (spec.endsWith('upstream/joplin-version.json')) target = './pin.json';
	else if (spec.endsWith('package.json')) target = './package.json';
	else if (spec.endsWith('.ts')) target = `./${basename(spec, '.ts')}.js`;
	return `${lead}${quote}${target}${quote}`;
});

const transpile = (path: string, name: string): BuiltFile => {
	const out = ts.transpileModule(readFileSync(path, 'utf8'), {
		fileName: path,
		compilerOptions: { target: ts.ScriptTarget.ES2023, module: ts.ModuleKind.ESNext, verbatimModuleSyntax: true, removeComments: false },
	});
	return { name, content: `${rewriteImports(out.outputText)}` };
};

export const buildTool = (repoRoot: string): BuiltFile[] => {
	const pkgDir = join(repoRoot, 'packages', 'plugin-repack');
	const pin = JSON.parse(readFileSync(join(repoRoot, 'upstream', 'joplin-version.json'), 'utf8')) as { web: { appVersion: string } };
	const pkg = JSON.parse(readFileSync(join(pkgDir, 'package.json'), 'utf8')) as { version: string };
	return [
		...sources.map(s => transpile(join(pkgDir, 'src', `${s}.ts`), `${s}.js`)),
		transpile(join(pkgDir, 'web', 'page.ts'), 'page.js'),
		{ name: 'pin.json', content: `${JSON.stringify({ web: { appVersion: pin.web.appVersion } }, null, '\t')}\n` },
		{ name: 'package.json', content: `${JSON.stringify({ version: pkg.version }, null, '\t')}\n` },
	];
};
