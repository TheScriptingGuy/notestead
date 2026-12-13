// M2-AC28-R04 (docs/test-plans/M2-S12a.md §M2-AC28): packages/plugin-repack is AGPL-3.0-or-later, and `corepack yarn check:licenses`
// (M1-AC24's allow-list) exits 0 with every runtime dependency of the package in its report. M1-AC24's own NEGs cover the checker;
// M1-AC25 (check:no-upstream-copy over every tracked file) reaches the new package without change.
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { assertExitZero, ensureInstalled, readJson, repoRoot, yarnScript } from '../support/repo.mts';

const story = 'm2-s12a';
const pkgJson = join(repoRoot, 'packages', 'plugin-repack', 'package.json');

describe('M2-AC28-R04 licences of packages/plugin-repack', () => {
	it('M2-AC28-R04 the package is AGPL-3.0-or-later and check:licenses passes, listing each of its dependencies', () => {
		assert.ok(existsSync(pkgJson), 'package missing: packages/plugin-repack/package.json (docs/test-plans/M2-S12a.md D5)');
		const manifest = readJson<{ license?: string; dependencies?: Record<string, string> }>(pkgJson);
		assert.equal(manifest.license, 'AGPL-3.0-or-later');
		ensureInstalled(story);
		const r = yarnScript(story, 'check-licenses', 'check:licenses', [], { timeoutMs: 10 * 60_000 });
		assertExitZero(r);
		for (const dep of Object.keys(manifest.dependencies ?? {})) {
			assert.ok(r.output.split('\n').some(l => l.startsWith(`${dep}@`)), `check:licenses lists no ${dep}@… (a dependency of packages/plugin-repack)`);
		}
	});
});
