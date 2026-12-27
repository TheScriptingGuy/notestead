// M5-S7 manifest rows (docs/test-plans/M5-S7.md; M5.md M5-AC17; ADR-0006 R-M5 §1 and R-M5-S7, ADR-0004, ADR-0010), static, on
// packages/mcp/package.json (the workspace manifest) as committed. The packed manifest is checked again by the integration suite (pk02,
// pk03, pk07), since the `corepack yarn pack` tarball is what ships. Expected values come from tests/support/m5s7.ts, never from the
// file under test.
//   pj01 name is notestead-mcp.          pj02 no `private` key.            pj03 mcpName io.github.TheScriptingGuy/notestead (§1).
//   pj04 license AGPL-3.0-or-later.      pj05 repository is exactly { type, url: git+https://….git, directory: packages/mcp } (§2).
//   pj06 engines.node is ">= 22" (a lower bound of major 22, nothing else).
//   pj07 the description carries the unofficial notice (unofficial, not affiliated, JOPLIN SAS).
//   pj08 `files` lists LICENSE and the README; packages/mcp/LICENSE exists and is the repository's AGPL text, byte for byte.
//   pj09 bin "notestead-mcp" is dist/notestead-mcp.js, esbuild's output (C-P2, §5), never TypeScript source.
//   pj10 the version is a plain semver (what serverVersion must equal, C-P3).
//   pj11 every dependency on one of our workspaces, in any workspace manifest, is `workspace:*` (§4 hardening; F1 can't recur in our
//        own installs). Control: the rule sees at least the headless → notestead-mcp edge.
//   pj12 (§12) the Data API client is inside notestead-mcp: its `exports` maps ./data-api-client to
//        ./src/data-api-client/index.ts, and neither its dependencies nor its devDependencies name data-api-client (no internal
//        package is left to leak, F1); @modelcontextprotocol/sdk and entities are exactly pinned `dependencies` (the bundle's
//        externals).
//   pj13 esbuild is an exactly pinned root devDependency (§5).
//   pj14 the committed manifest is in the form `corepack yarn install` writes, so an install leaves the tree clean: the one bin, named
//        after the package, is the string form `"bin": "<path>"` (M5-S7 VERIFY: yarn rewrote the object form during
//        M1-S1-T02's `install --immutable`, which then broke pj09/pk01/pk02 and M1-S1-T04 in the same run). Control: the rule flags the
//        object form and accepts a two-bin object.
import { describe, expect, test } from '@jest/globals';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { findRepoRoot } from '../../support/repoRoot.ts';
import { binName, expectedBinPath, expectedLicense, expectedMcpName, expectedRepository, mcpDir, packageName, unofficialNotice } from '../../support/m5s7.ts';
import { binEntry, isTypeScriptSource, workspaceManifests, workspaceNames } from '../../support/npmPackage.ts';

const manifest = (): Record<string, unknown> => JSON.parse(readFileSync(join(mcpDir(), 'package.json'), 'utf8')) as Record<string, unknown>;

// The engines.node rule: `>=22`, `>=22.x` or `>=22.x.y`, alone (a lower bound on major 22; no upper bound, no `||`).
const enginesNodeOk = (range: unknown): boolean => typeof range === 'string' && /^>=\s*22(?:\.\d+){0,2}$/.test(range.trim());

describe('M5-AC17 packages/mcp/package.json is publishable as notestead-mcp (static)', () => {
	test('pj01 name is "notestead-mcp"', () => {
		expect(manifest().name).toBe(packageName);
	});

	test('pj02 the "private" key is gone', () => {
		expect(Object.hasOwn(manifest(), 'private')).toBe(false);
	});

	test('pj03 mcpName is the MCP Registry name', () => {
		expect(manifest().mcpName).toBe(expectedMcpName);
	});

	test('pj04 license is AGPL-3.0-or-later', () => {
		expect(manifest().license).toBe(expectedLicense);
	});

	test('pj05 repository is exactly { type: "git", url: "git+https://github.com/TheScriptingGuy/notestead.git", directory: "packages/mcp" }', () => {
		expect(manifest().repository).toEqual(expectedRepository);
	});

	test('pj06 engines.node is a lower bound of Node 22; control: the rule refuses other ranges', () => {
		const engines = manifest().engines as { node?: unknown } | undefined;
		expect({ node: engines?.node, ok: enginesNodeOk(engines?.node) }).toEqual({ node: expect.any(String), ok: true });
		const rule = ['>=22', '>= 22.0.0', '>=22.19.0', '>=20', '>=24', '^22', '22.x', '>=22 <25', '>=18 || >=22', ''].map(r => [r, enginesNodeOk(r)]);
		expect(rule).toEqual([['>=22', true], ['>= 22.0.0', true], ['>=22.19.0', true], ['>=20', false], ['>=24', false], ['^22', false], ['22.x', false], ['>=22 <25', false], ['>=18 || >=22', false], ['', false]]);
	});

	test('pj07 the description carries the unofficial notice', () => {
		const description = String(manifest().description ?? '');
		expect(unofficialNotice.map(p => [String(p), p.test(description)])).toEqual(unofficialNotice.map(p => [String(p), true]));
	});

	test('pj08 files lists LICENSE and the README; packages/mcp/LICENSE is the repository\'s AGPL text byte for byte', () => {
		const files = manifest().files;
		expect(Array.isArray(files)).toBe(true);
		const list = (files as unknown[]).map(String);
		expect({ license: list.includes('LICENSE'), readme: list.some(f => /^README(?:\.md)?$/.test(f)) }).toEqual({ license: true, readme: true });
		const own = join(mcpDir(), 'LICENSE');
		expect({ exists: existsSync(own) }).toEqual({ exists: true });
		expect(readFileSync(own).equals(readFileSync(join(findRepoRoot(), 'LICENSE')))).toBe(true);
		expect(existsSync(join(mcpDir(), 'README.md'))).toBe(true);
	});

	test('pj09 bin "notestead-mcp" is dist/notestead-mcp.js, not TypeScript source; control: the rule flags .ts, .mts and .cts', () => {
		const entry = binEntry(manifest(), binName);
		expect(typeof entry).toBe('string');
		expect({ entry: String(entry).replace(/^\.\//, ''), typescript: isTypeScriptSource(String(entry)) }).toEqual({ entry: expectedBinPath, typescript: false });
		expect(['a.ts', 'a.mts', 'a.cts', 'a.d.ts', 'a.js'].map(isTypeScriptSource)).toEqual([true, true, true, false, false]);
	});

	test('pj10 version is a plain semver (the value initialize must report)', () => {
		expect(String(manifest().version)).toMatch(/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/);
	});

	test('pj11 every dependency on one of our workspaces is workspace:* (control: the known edges are seen)', () => {
		const ours = new Set(workspaceNames());
		const edges = workspaceManifests().flatMap(({ dir, manifest: m }) => ['dependencies', 'devDependencies', 'optionalDependencies', 'peerDependencies']
			.flatMap(field => Object.entries((m[field] as Record<string, string> | undefined) ?? {}).filter(([name]) => ours.has(name)).map(([name, spec]) => ({ edge: `${dir} -> ${name}`, field, spec }))));
		const seen = edges.map(e => e.edge);
		expect(seen).toEqual(expect.arrayContaining([`headless -> ${packageName}`]));
		expect(edges.filter(e => e.spec !== 'workspace:*')).toEqual([]);
	});

	test('pj12 the client is the ./data-api-client export of notestead-mcp, not a dependency; the SDK and entities are exactly pinned', () => {
		const m = manifest() as { exports?: Record<string, unknown>; dependencies?: Record<string, string>; devDependencies?: Record<string, string> };
		const exact = (v: string | undefined): boolean => v !== undefined && /^\d+\.\d+\.\d+$/.test(v);
		expect({
			clientExport: m.exports?.['./data-api-client'],
			clientInDependencies: Object.hasOwn(m.dependencies ?? {}, 'data-api-client'),
			clientInDevDependencies: Object.hasOwn(m.devDependencies ?? {}, 'data-api-client'),
			sdkExact: exact(m.dependencies?.['@modelcontextprotocol/sdk']),
			entitiesExact: exact(m.dependencies?.entities),
		}).toEqual({ clientExport: './src/data-api-client/index.ts', clientInDependencies: false, clientInDevDependencies: false, sdkExact: true, entitiesExact: true });
	});

	test('pj14 the one bin named after the package is in yarn\'s string form, so corepack yarn install leaves the manifest unchanged', () => {
		const yarnWouldRewrite = (m: Record<string, unknown>): boolean => {
			const bin = m.bin;
			if (!bin || typeof bin !== 'object') return false;
			const keys = Object.keys(bin);
			return keys.length === 1 && keys[0] === m.name;
		};
		expect([
			yarnWouldRewrite({ name: 'x', bin: { x: 'a.js' } }),
			yarnWouldRewrite({ name: 'x', bin: 'a.js' }),
			yarnWouldRewrite({ name: 'x', bin: { x: 'a.js', y: 'b.js' } }),
		]).toEqual([true, false, false]);
		expect({ bin: manifest().bin, yarnWouldRewrite: yarnWouldRewrite(manifest()) }).toEqual({ bin: manifest().bin, yarnWouldRewrite: false });
	});

	test('pj13 esbuild is an exactly pinned root devDependency', () => {
		const root = JSON.parse(readFileSync(join(findRepoRoot(), 'package.json'), 'utf8')) as { devDependencies?: Record<string, string> };
		expect(String(root.devDependencies?.esbuild ?? '')).toMatch(/^\d+\.\d+\.\d+$/);
	});
});
