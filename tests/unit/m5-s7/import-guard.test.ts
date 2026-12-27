// M5-S7 import guard (docs/test-plans/M5-S7.md; M5.md M5-AC17, the §12 bullet; ADR-0006 R-M5-S7 §12), static, on the committed
// tree. F3: the headless image runs notestead-mcp's sources after a production-only install, so a name only in devDependencies is
// missing at run time (ERR_MODULE_NOT_FOUND, CI on 193d58f). The real proof stays CI's contract a/b and e2e on both arches.
//   ig01 every bare specifier imported by a non-test file under packages/mcp/src, packages/mcp/bin, packages/headless/src and
//        packages/headless/bin (the image's entry point, added by QA to §12's three) is a Node builtin, the workspace's own name or
//        a subpath of it, or a name in THAT workspace's `dependencies`; no relative import leaves its workspace. Control: the scan
//        reads files in all four directories and sees the SDK import in mcp and the notestead-mcp import in headless.
//   ig02 NEG a fixture workspace (tests/fixtures/m5-s7/import-guard-neg) that imports a devDependency-only name, its subpath (a
//        dynamic import and require.resolve), an undeclared name and a path outside the workspace fails, each violation naming the
//        file and the specifier; its builtins, dependency, self-reference, in-workspace relative import, comment and test file are
//        not flagged (the control half).
//   ig03 the extractor: static, side-effect, dynamic, re-export, require and require.resolve forms are found; `import type` and
//        `export type … from` are type-only (erased, not counted); commented-out imports and a URL in a string are not imports.
//   ig04 headless reaches the Data API client only as `notestead-mcp/data-api-client` (§12), never as a bare `data-api-client`
//        or a path into packages/mcp; and notestead-mcp's own sources never import their package's client subpath by name.
import { describe, expect, test } from '@jest/globals';
import { join } from 'node:path';
import { describeViolations, importsIn, scanWorkspace, whyDevOnly, whyLeaves, whyUndeclared } from '../../support/importGuard.ts';
import { findRepoRoot } from '../../support/repoRoot.ts';
import { clientSpecifier } from '../../support/workspaces.ts';

const repo = findRepoRoot();
const mcpDir = join(repo, 'packages', 'mcp');
const headlessDir = join(repo, 'packages', 'headless');
const fixtureDir = join(repo, 'tests', 'fixtures', 'm5-s7', 'import-guard-neg');

describe('M5-AC17 R-M5-S7 §12: shipped modules import only what a production install provides (unit, static)', () => {
	test('ig01 packages/mcp (src, bin) and packages/headless (src, bin) import only builtins, themselves and their own dependencies', () => {
		const mcp = scanWorkspace(mcpDir, ['src', 'bin']);
		const headless = scanWorkspace(headlessDir, ['src', 'bin']);
		// the control: the scan is not vacuous
		expect({
			mcpSrc: mcp.files.some(f => f.startsWith('src/')),
			mcpBin: mcp.files.some(f => f.startsWith('bin/')),
			headlessSrc: headless.files.some(f => f.startsWith('src/')),
			headlessBin: headless.files.some(f => f.startsWith('bin/')),
			mcpSeesSdk: mcp.imports.some(i => i.specifier.startsWith('@modelcontextprotocol/sdk/')),
			headlessSeesMcp: headless.imports.some(i => i.specifier === 'notestead-mcp' || i.specifier.startsWith('notestead-mcp/')),
		}).toEqual({ mcpSrc: true, mcpBin: true, headlessSrc: true, headlessBin: true, mcpSeesSdk: true, headlessSeesMcp: true });
		expect([...describeViolations('packages/mcp', mcp.violations), ...describeViolations('packages/headless', headless.violations)]).toEqual([]);
	});

	test('ig02 NEG a fixture importing a devDependency-only name (and an undeclared one, and a path outside) fails, naming file and specifier', () => {
		const scan = scanWorkspace(fixtureDir, ['src', 'bin']);
		const sortKey = (v: { file: string; specifier: string }): string => `${v.file} ${v.specifier}`;
		expect([...scan.violations].sort((x, y) => sortKey(x).localeCompare(sortKey(y)))).toEqual([
			{ file: 'bin/cli.mjs', specifier: 'dev-only-dep', why: whyDevOnly },
			{ file: 'src/index.mjs', specifier: '../../outside-the-workspace.mjs', why: whyLeaves },
			{ file: 'src/index.mjs', specifier: 'dev-only-dep', why: whyDevOnly },
			{ file: 'src/index.mjs', specifier: 'dev-only-dep/deep', why: whyDevOnly },
			{ file: 'src/index.mjs', specifier: 'never-declared', why: whyUndeclared },
		]);
		// the control half: what must not be flagged was seen, and the test file was not scanned
		expect({
			seen: ['node:fs', 'path', 'prod-dep', 'nst-import-guard-fixture/sub', './local.mjs'].map(s => scan.imports.some(i => i.specifier === s)),
			testFileScanned: scan.files.includes('src/index.test.mjs'),
			commentCounted: scan.imports.some(i => i.specifier === 'commented-out'),
		}).toEqual({ seen: [true, true, true, true, true], testFileScanned: false, commentCounted: false });
		expect(describeViolations('fixture', scan.violations)).toContain(`fixture/src/index.mjs: 'dev-only-dep' is ${whyDevOnly}`);
	});

	test('ig03 the extractor finds every runtime form, marks type-only imports, and ignores comments and URLs in strings', () => {
		const text = [
			"import { a } from 'static-a';",
			'import b, { c } from "static-b";',
			'import {',
			'\td,',
			'\te,',
			"} from 'multi-line';",
			"import 'side-effect';",
			"export * from 'reexport-all';",
			"export { f } from 'reexport-named';",
			"const g = await import('dynamic');",
			"const h = require('required');",
			"const i = require.resolve('resolved');",
			"import type { T } from 'type-only';",
			"export type { U } from 'type-reexport';",
			"import { type V, w } from 'mixed-type';",
			"// import { x } from 'line-comment';",
			"/* import { y } from 'block-comment'; */",
			"const url = 'https://example.invalid/x'; // import { z } from 'tail-comment';",
		].join('\n');
		const found = importsIn(text).map(f => `${f.specifier}${f.typeOnly ? ' (type)' : ''}`).sort();
		expect(found).toEqual([
			'dynamic', 'mixed-type', 'multi-line', 'reexport-all', 'reexport-named', 'required', 'resolved', 'side-effect', 'static-a', 'static-b',
			'type-only (type)', 'type-reexport (type)',
		].sort());
	});

	test('ig04 headless imports the client as notestead-mcp/data-api-client only; mcp never imports its own client subpath by name', () => {
		const headless = scanWorkspace(headlessDir, ['src', 'bin']);
		const mcp = scanWorkspace(mcpDir, ['src', 'bin']);
		const clientImports = headless.imports.filter(i => /data-api-client/.test(i.specifier));
		expect({
			// the control: the gateway (the A16 normaliser) and the supervisor's client use are still imports of the client
			headlessUsesClient: clientImports.length > 0,
			notThroughSubpath: clientImports.filter(i => i.specifier !== clientSpecifier).map(i => `${i.file}: ${i.specifier}`),
			mcpBySubpath: mcp.imports.filter(i => i.specifier === clientSpecifier || i.specifier === 'data-api-client').map(i => `${i.file}: ${i.specifier}`),
		}).toEqual({ headlessUsesClient: true, notThroughSubpath: [], mcpBySubpath: [] });
	});
});
