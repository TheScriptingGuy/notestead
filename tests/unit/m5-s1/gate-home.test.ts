// ADR-0006 R-M5-S1 §1 (M5.md M5-AC1), static: the gate lives in packaging/checks/, started by the root `check:prepublish` script,
// and imports nothing from tests/**. It may reuse product code only through a workspace's declared export and a dependency
// declared in the root manifest, never through a relative path into packages/ (the R-M5-S7 §12 rule).
//   gh01  the root package.json's `check:prepublish` script runs a file under packaging/checks/.
//   gh02  every non-test source under packaging/checks/ (at least one): no relative import leaves packaging/ (so none reaches
//         packages/ or tests/), and every bare specifier is a Node builtin or a package the root package.json declares
//         (dependencies or devDependencies).
import { describe, expect, test } from '@jest/globals';
import { readFileSync } from 'node:fs';
import { builtinModules } from 'node:module';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import { importsIn, shippedSources } from '../../support/importGuard.ts';
import { findRepoRoot } from '../../support/repoRoot.ts';
import { packageNameOf } from '../../support/workspaces.ts';

const root = findRepoRoot();
const manifest = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as { scripts?: Record<string, string>; dependencies?: Record<string, string>; devDependencies?: Record<string, string> };

describe('R-M5-S1 §1: the gate lives in packaging/checks/ and imports product code only through declared exports (unit, static)', () => {
	test('gh01 the root check:prepublish script runs a file under packaging/checks/', () => {
		const script = manifest.scripts?.['check:prepublish'];
		expect({ script, inChecks: /(?:^|\s|\.\/)packaging\/checks\/\S+/.test(script ?? '') }).toEqual({ script: expect.any(String), inChecks: true });
	});

	test('gh02 packaging/checks/ imports nothing from tests/ or packages/ by path, and only declared packages', () => {
		const dir = join(root, 'packaging', 'checks');
		const declared = { ...(manifest.dependencies ?? {}), ...(manifest.devDependencies ?? {}) };
		const files = shippedSources(dir);
		const violations: string[] = [];
		for (const file of files) {
			const shown = relative(root, file).split(sep).join('/');
			for (const { specifier, typeOnly } of importsIn(readFileSync(file, 'utf8'))) {
				if (typeOnly) continue;
				if (specifier.startsWith('.') || isAbsolute(specifier)) {
					const inside = relative(join(root, 'packaging'), resolve(join(file, '..'), specifier));
					if (inside.startsWith('..') || isAbsolute(inside)) violations.push(`${shown}: '${specifier}' leaves packaging/`);
					continue;
				}
				if (specifier.startsWith('node:') || builtinModules.includes(packageNameOf(specifier))) continue;
				if (!Object.hasOwn(declared, packageNameOf(specifier))) violations.push(`${shown}: '${specifier}' is not declared in the root package.json`);
			}
		}
		expect({ sources: files.length > 0, violations }).toEqual({ sources: true, violations: [] });
	});
});
