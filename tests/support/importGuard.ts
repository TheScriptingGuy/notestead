// The static import guard of ADR-0006 R-M5-S7 §12 (docs/test-plans/M5-S7.md, rows ig01-ig04). The headless image installs
// production dependencies only (`corepack yarn workspaces focus --production headless`), so every bare specifier a shipped module
// imports must be a Node builtin, the package's own name (or a subpath of it), or a name in THAT workspace's `dependencies`. A name
// only in `devDependencies` is dropped by the image's install: F3 (ERR_MODULE_NOT_FOUND for 'data-api-client' from
// /app/packages/mcp/src/index.ts, CI on 193d58f). A relative import that leaves the workspace is refused too (§12 rejects the
// cross-package relative import: it bypasses the manifests the SBOM closure reads).
// Type-only imports (`import type`, `export type … from`) are erased before Node runs the file, so they are not counted.
// Shared by Jest (CommonJS through ts-jest): no __dirname, no import.meta.
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { builtinModules } from 'node:module';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import { packageNameOf } from './workspaces.ts';

export interface FoundImport {
	specifier: string;
	typeOnly: boolean;
}

export interface ImportViolation {
	// The file, relative to the workspace directory.
	file: string;
	specifier: string;
	why: string;
}

export interface WorkspaceScan {
	files: string[];
	imports: { file: string; specifier: string }[];
	violations: ImportViolation[];
}

export const whyDevOnly = 'only in devDependencies: the image\'s production install (yarn workspaces focus --production) drops it';
export const whyUndeclared = 'not in this workspace\'s dependencies';
export const whyLeaves = 'a relative import that leaves the workspace (R-M5-S7 §12: import through the package\'s exports)';

// Block comments and `//` comments blanked (newlines kept), so commented-out imports are not counted. A `//` right after `:` or a
// quote (a URL, a string) is kept.
const stripComments = (text: string): string => text
	.replace(/\/\*[\s\S]*?\*\//g, m => m.replace(/[^\n]/g, ' '))
	.split('\n')
	.map(line => line.replace(/^\s*\/\/.*$/, '').replace(/(^|[^:'"`\\])\/\/.*$/, '$1'))
	.join('\n');

// Every module specifier in a source text: static import/export … from, side-effect imports, dynamic import('…'), require('…') and
// require.resolve('…') with a literal.
export const importsIn = (text: string): FoundImport[] => {
	const code = stripComments(text);
	const found: FoundImport[] = [];
	for (const m of code.matchAll(/(?:^|[;\s}])(?:import|export)(\s+type\b)?[^'"`;]*?\bfrom\s*(['"])([^'"\n]+)\2/g)) found.push({ specifier: m[3], typeOnly: m[1] !== undefined });
	for (const m of code.matchAll(/(?:^|[;\s])import\s*(['"])([^'"\n]+)\1/g)) found.push({ specifier: m[2], typeOnly: false });
	for (const m of code.matchAll(/\bimport\s*\(\s*(['"])([^'"\n]+)\1\s*\)/g)) found.push({ specifier: m[2], typeOnly: false });
	for (const m of code.matchAll(/\brequire(?:\.resolve)?\s*\(\s*(['"])([^'"\n]+)\1\s*\)/g)) found.push({ specifier: m[2], typeOnly: false });
	return found;
};

const isBuiltin = (specifier: string): boolean => specifier.startsWith('node:') || builtinModules.includes(packageNameOf(specifier));

// Non-test source files under `dir` (recursive, node_modules skipped).
export const shippedSources = (dir: string): string[] => (existsSync(dir) ? readdirSync(dir).sort().flatMap(name => {
	const path = join(dir, name);
	if (statSync(path).isDirectory()) return name === 'node_modules' ? [] : shippedSources(path);
	return /\.(?:ts|mts|cts|js|mjs|cjs)$/.test(name) && !/\.d\.[cm]?ts$/.test(name) && !/\.test\.[cm]?[jt]s$/.test(name) ? [path] : [];
}) : []);

// Scans `subdirs` of one workspace (a directory holding a package.json) against that workspace's own manifest.
export const scanWorkspace = (workspaceDir: string, subdirs: string[]): WorkspaceScan => {
	const manifest = JSON.parse(readFileSync(join(workspaceDir, 'package.json'), 'utf8')) as { name?: string; dependencies?: Record<string, string>; devDependencies?: Record<string, string> };
	const dependencies = manifest.dependencies ?? {};
	const devDependencies = manifest.devDependencies ?? {};
	const files = subdirs.flatMap(s => shippedSources(join(workspaceDir, s)));
	const imports: WorkspaceScan['imports'] = [];
	const violations: ImportViolation[] = [];
	for (const path of files) {
		const file = relative(workspaceDir, path).split(sep).join('/');
		for (const { specifier, typeOnly } of importsIn(readFileSync(path, 'utf8'))) {
			if (typeOnly) continue;
			imports.push({ file, specifier });
			if (specifier.startsWith('.') || isAbsolute(specifier)) {
				const target = resolve(join(path, '..'), specifier);
				const inside = relative(workspaceDir, target);
				if (inside.startsWith('..') || isAbsolute(inside)) violations.push({ file, specifier, why: whyLeaves });
				continue;
			}
			if (isBuiltin(specifier)) continue;
			const name = packageNameOf(specifier);
			if (name === manifest.name) continue;
			if (Object.hasOwn(dependencies, name)) continue;
			violations.push({ file, specifier, why: Object.hasOwn(devDependencies, name) ? whyDevOnly : whyUndeclared });
		}
	}
	return { files: files.map(f => relative(workspaceDir, f).split(sep).join('/')), imports, violations };
};

// One line per violation, naming the workspace, the file and the specifier (what the row's failure message shows).
export const describeViolations = (workspace: string, violations: ImportViolation[]): string[] =>
	violations.map(v => `${workspace}/${v.file}: '${v.specifier}' is ${v.why}`);
