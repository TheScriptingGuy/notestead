// ADR-0004 R-M4 §6 / ADR-0003 A16 §2 (docs/test-plans/M4-S7.md): "it normalises the text with the A16 §2 normaliser, imported from one
// shared module and not copied". packages/mcp can't import packages/headless (R-M4 §1: headless depends on mcp, never the reverse), so
// the normaliser must live outside packages/headless, and the gateway and the sanitizer both import it.
//   nz01 GUARD exactly one non-test source file under packages/*/src defines A16 §2's deletable class (the `\p{Cc}\p{Cf}` character
//        class), and it is not in packages/headless.
//   nz02 GUARD packages/headless/src/gateway.ts and packages/mcp/src/sanitizer.ts each import that module (a relative import of its file,
//        or a workspace specifier, resolved through the package's `exports`, whose module is it or re-exports from it); neither
//        defines the class itself (nz01's count).
//   nz03 the behaviour is shared, not only the text: the gateway still refuses the A16 rows (M3-S6b's fg rows run unchanged), and the
//        sanitizer refuses them as bodies (sanitizer.test.ts sz-a16). This row checks the bound both share: a target behind 14 levels
//        of `&amp;` (15 changing rounds) is refused as `file:`, and 15 levels (the 16-round bound) is refused too (as unreadable).
import { describe, expect, test } from '@jest/globals';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { resolveWorkspaceExport } from '../../support/workspaces.ts';
import { loadSanitizer, repo } from './support.ts';

const packagesDir = join(repo, 'packages');
const classPattern = /\\p\{Cc\}\\p\{Cf\}|\\p\{Cf\}\\p\{Cc\}/;

const sourceFiles = (): string[] => {
	const out: string[] = [];
	const walk = (dir: string): void => {
		for (const name of readdirSync(dir)) {
			if (name === 'node_modules') continue;
			const path = join(dir, name);
			if (statSync(path).isDirectory()) walk(path);
			else if (/\.(ts|mts|js|mjs)$/.test(name) && !/\.test\./.test(name)) out.push(path);
		}
	};
	for (const pkg of readdirSync(packagesDir)) {
		const src = join(packagesDir, pkg, 'src');
		if (existsSync(src)) walk(src);
	}
	return out;
};

const definers = (): string[] => sourceFiles().filter(f => classPattern.test(readFileSync(f, 'utf8'))).map(f => relative(repo, f));

const specifiers = (text: string): string[] => [...text.matchAll(/(?:import|export)\s[^'"]*?from\s+['"]([^'"]+)['"]/g)].map(m => m[1]);

// Whether `file` imports `target` directly, or through a workspace specifier (resolved through that package's `exports`, so
// `notestead-mcp/data-api-client` after ADR-0006 R-M5-S7 §12) whose module is `target` or re-exports from it.
const importsModule = (file: string, target: string): boolean => {
	const text = readFileSync(file, 'utf8');
	for (const spec of specifiers(text)) {
		if (spec.startsWith('.')) {
			const path = resolve(dirname(file), spec);
			if (path === target || `${path}.ts` === target) return true;
			continue;
		}
		const index = resolveWorkspaceExport(spec, repo);
		if (index === undefined || !existsSync(index) || index === file) continue;
		if (index === target) return true;
		if (specifiers(readFileSync(index, 'utf8')).some(s => s.startsWith('.') && [resolve(dirname(index), s), `${resolve(dirname(index), s)}.ts`].includes(target))) return true;
	}
	return false;
};

describe('R-M4 §6 the A16 normaliser is one shared module (unit)', () => {
	test('nz01 GUARD exactly one source file defines A16 §2\'s deletable class, outside packages/headless', () => {
		const found = definers();
		expect({ count: found.length, inHeadless: found.filter(f => f.startsWith('packages/headless/')) }).toEqual({ count: 1, inHeadless: [] });
	});

	test('nz02 GUARD the gateway and the sanitizer both import that module', () => {
		const found = definers();
		const target = found.length === 1 ? join(repo, found[0]) : '';
		const gateway = join(packagesDir, 'headless', 'src', 'gateway.ts');
		const sanitizer = join(packagesDir, 'mcp', 'src', 'sanitizer.ts');
		expect({
			module: found,
			gateway: target !== '' && importsModule(gateway, target),
			sanitizer: target !== '' && existsSync(sanitizer) && importsModule(sanitizer, target),
		}).toEqual({ module: [expect.any(String)], gateway: true, sanitizer: true });
	});

	test('nz03 the 16-round bound is shared: 14 and 15 levels of &amp; around a file: image are both refused by the sanitizer', async () => {
		const refusedTarget = await loadSanitizer();
		const nest = (levels: number): string => `<img src="file&${'amp;'.repeat(levels)}colon;///etc/nz03">`;
		// One level is the plain double encoding (sz a13); 15 can't be shown clean within the bound, and must not be accepted for that.
		expect([1, 14, 15].map(levels => ({ levels, refused: refusedTarget(nest(levels), { allowRemoteLinks: true }) !== undefined })))
			.toEqual([1, 14, 15].map(levels => ({ levels, refused: true })));
	});
});
