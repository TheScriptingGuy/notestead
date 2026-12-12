// M2-AC23-A02…A04, every commit, no upstream tree (docs/test-plans/M2-S12a.md, rulings R1 and R3):
// - A02: web.appVersion is x.y.z and its major.minor equals the pin's `minor` (catches a minor bump that forgot the field);
// - A03: every @joplin/lib resolution in yarn.lock has the pin's major.minor (the in-process gate contract runs on that copy);
// - A04: packages/plugin-repack has no @joplin/lib dependency or import, and no literal copy of web.appVersion.
// Each check has its NEG on a scratch copy, through the same function (tests/acceptance/support/repackChecks.mts).
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, describe, it } from 'node:test';
import { makeTempDir, pinPath, readJson, removeDir, repoRoot } from '../support/repo.mts';
import { appVersionProblems, libraryIndependenceProblems, lockfileLibProblems } from '../support/repackChecks.mts';

const pin = (): { minor: string; web: { appVersion?: unknown } } => readJson(pinPath);
const scratch: string[] = [];
after(() => {
	for (const d of scratch) removeDir(d);
});

describe('M2-AC23 pin consistency (every commit)', () => {
	it('M2-AC23-A02 web.appVersion is x.y.z with the pin\'s major.minor', () => {
		assert.deepEqual(appVersionProblems(pin()), []);
	});

	it('M2-AC23-A02-neg the same check fails on a minor bump that forgot the field, and on a malformed or missing field', () => {
		const base = { minor: '3.7', web: { appVersion: '3.7.0' } };
		assert.deepEqual(appVersionProblems(base), [], 'positive control: a consistent pin passes');
		for (const bad of [{ minor: '3.8', web: { appVersion: '3.7.0' } }, { minor: '3.7', web: { appVersion: '3.7' } }, { minor: '3.7', web: { appVersion: 'v3.7.0' } }, { minor: '3.7', web: {} }]) {
			const problems = appVersionProblems(bad);
			assert.equal(problems.length, 1, `${JSON.stringify(bad)} must fail`);
		}
		assert.match(appVersionProblems({ minor: '3.8', web: { appVersion: '3.7.0' } })[0], /3\.7\.0.*3\.8/);
	});

	it('M2-AC23-A03 every @joplin/lib in yarn.lock has the pin\'s major.minor (NEG: a scratch lockfile with 3.8.0 names both versions)', () => {
		const lock = readFileSync(join(repoRoot, 'yarn.lock'), 'utf8');
		assert.deepEqual(lockfileLibProblems(lock, pin().minor), []);
		const bumped = lockfileLibProblems(lock.replace(/resolution: "@joplin\/lib@npm:[^"]+"/, 'resolution: "@joplin/lib@npm:3.8.0"'), pin().minor);
		assert.equal(bumped.length, 1);
		assert.match(bumped[0], /3\.8\.0/);
		assert.match(bumped[0], /3\.7/);
	});

	it('M2-AC23-A04 packages/plugin-repack has no @joplin/lib dependency or import and no literal copy of web.appVersion', () => {
		const appVersion = typeof pin().web.appVersion === 'string' ? pin().web.appVersion as string : undefined;
		assert.deepEqual(libraryIndependenceProblems(join(repoRoot, 'packages', 'plugin-repack'), appVersion), []);
	});

	it('M2-AC23-A04-neg a scratch package with a planted @joplin/lib import, a dependency and a quoted version is reported with file and line; an empty dir is "package missing"', () => {
		const dir = makeTempDir('nst-a04');
		scratch.push(dir);
		assert.match(libraryIndependenceProblems(dir, '3.7.0').join('\n'), /package missing/);
		mkdirSync(join(dir, 'src'));
		writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: 'x', dependencies: { '@joplin/lib': '3.7.1' } }));
		writeFileSync(join(dir, 'src', 'index.ts'), 'export const a = 1;\nimport x from \'@joplin/lib/services/plugins/utils/isCompatible\';\nexport const v = \'3.7.0\';\n');
		writeFileSync(join(dir, 'src', 'index.test.ts'), 'export const v = \'3.7.0\';\n');
		const problems = libraryIndependenceProblems(dir, '3.7.0');
		assert.deepEqual(problems, [
			'package.json dependencies names @joplin/lib',
			'src/index.ts:2: imports @joplin/',
			'src/index.ts:3: a literal copy of web.appVersion 3.7.0 (import it from the pin file, R1)',
		]);
	});
});
