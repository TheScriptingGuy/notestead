// M5-S7 manifest rows (docs/test-plans/M5-S7.md; M5.md M5-AC17 first bullet; ADR-0006 R-M5 §1, ADR-0004, ADR-0010), static, on
// packages/mcp/package.json as committed. The packed manifest is checked again by the integration suite (pk02), since `npm pack` is
// what ships. Expected values come from tests/support/m5s7.ts, never from the file under test.
//   pj01 name is notestead-mcp.          pj02 no `private` key.            pj03 mcpName is the registry name.
//   pj04 license AGPL-3.0-or-later.      pj05 repository.url is exactly the canonical URL (type git).
//   pj06 engines.node is ">= 22" (a lower bound of major 22, nothing else).
//   pj07 the description carries the unofficial notice (unofficial, not affiliated, JOPLIN SAS).
//   pj08 `files` lists LICENSE and the README; packages/mcp/LICENSE exists and is the repository's AGPL text, byte for byte.
//   pj09 bin "notestead-mcp" is JavaScript (.js/.mjs/.cjs), never TypeScript source (C-P2).
//   pj10 the version is a plain semver (what serverVersion must equal, C-P3).
import { describe, expect, test } from '@jest/globals';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { findRepoRoot } from '../../support/repoRoot.ts';
import { binName, expectedLicense, expectedMcpName, expectedRepoUrl, mcpDir, packageName, unofficialNotice } from '../../support/m5s7.ts';
import { isTypeScriptSource } from '../../support/npmPackage.ts';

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

	test('pj05 repository is { type: "git", url: the canonical https URL, exactly }', () => {
		const repo = manifest().repository as { type?: unknown; url?: unknown } | undefined;
		expect({ type: repo?.type, url: repo?.url }).toEqual({ type: 'git', url: expectedRepoUrl });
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

	test('pj09 bin "notestead-mcp" is JavaScript, not TypeScript source; control: the rule flags .ts, .mts and .cts', () => {
		const bin = manifest().bin as Record<string, unknown> | undefined;
		const entry = bin?.[binName];
		expect(typeof entry).toBe('string');
		expect({ entry, javascript: /\.(?:js|mjs|cjs)$/.test(String(entry)), typescript: isTypeScriptSource(String(entry)) }).toEqual({ entry, javascript: true, typescript: false });
		expect(['a.ts', 'a.mts', 'a.cts', 'a.d.ts', 'a.js'].map(isTypeScriptSource)).toEqual([true, true, true, false, false]);
	});

	test('pj10 version is a plain semver (the value initialize must report)', () => {
		expect(String(manifest().version)).toMatch(/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/);
	});
});
