// ADR-0004 R-S2 §7 condition 1 (docs/test-plans/M4-S2.md §Fixtures F2): tests/fixtures/m4-s2/change-master-password.cjs is the only
// file of the repository that names the CLI's internals the AC22 fixture uses. A GUARD: it passes today and fails the moment a
// second module (test or product) starts reaching into them.
//   fx01 among tracked files outside node_modules, only that module names `joplin/app.js`-style paths (`'app.js'` beside a CLI dir),
//        `@joplin/lib/services/e2ee/utils` or `@joplin/lib/services/synchronizer/syncInfoUtils`; docs and this guard excepted.
import { describe, expect, test } from '@jest/globals';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { findRepoRoot } from '../../support/repoRoot.ts';

const root = findRepoRoot();
const owner = 'tests/fixtures/m4-s2/change-master-password.cjs';
const self = 'tests/unit/m4-s2/fixture-guard.test.ts';
const patterns = [/@joplin\/lib\/services\/e2ee\/utils\b/, /@joplin\/lib\/services\/synchronizer\/syncInfoUtils\b/, /['"`]app\.js['"`]/];

describe('M4-S2 R-S2 §7 the AC22 fixture keeps the CLI internals in one module (unit GUARD)', () => {
	test('fx01 only change-master-password.cjs names the internals', () => {
		const listed = spawnSync('git', ['ls-files', '-co', '--exclude-standard'], { cwd: root, encoding: 'utf8', timeout: 30_000, killSignal: 'SIGKILL' });
		const files = listed.stdout.split('\n').filter(f => /\.(c|m)?(j|t)sx?$/.test(f) && !f.includes('node_modules/') && f !== self);
		const naming = files.filter(f => {
			let text = '';
			try {
				text = readFileSync(join(root, f), 'utf8');
			} catch {
				return false;
			}
			return patterns.some(p => p.test(text));
		});
		expect({ status: listed.status, naming }).toEqual({ status: 0, naming: [owner] });
	});
});
