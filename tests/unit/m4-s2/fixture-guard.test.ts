// ADR-0004 R-S2 §7 condition 1 (docs/test-plans/M4-S2.md §Fixtures F2): tests/fixtures/m4-s2/change-master-password.cjs is the only
// file of the repository that names the CLI's internals the AC22 fixture uses. A GUARD: it passes today and fails the moment a
// second module (test or product) starts reaching into them.
//   fx01 among tracked files outside node_modules, only that module names `joplin/app.js`-style paths (`'app.js'` beside a CLI dir),
//        `@joplin/lib/services/e2ee/utils` or `@joplin/lib/services/synchronizer/syncInfoUtils`; docs and this guard excepted.
//   fx01b (R-S2 §11) the changer compares the master key's `content` by sha256 only and never prints it: every `.content` in its code
//        is `typeof <key>.content` or `digest(<key>.content)` (digest = sha256), and it writes nothing to stdout or stderr but the
//        `moved` text, the scrubbed `CHANGE FAILED` text and `CHANGED <effect>` (the effect has no content field; `fx02` checks its
//        exact keys).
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

	test('fx01b the changer compares the master key content by sha256 only and never prints it', () => {
		const code = readFileSync(join(root, owner), 'utf8').split('\n').filter(l => !l.trimStart().startsWith('//')).join('\n');
		const uses = [...code.matchAll(/[\w.()]*\.content\b[)]?/g)].map(m => m[0]);
		const writes = [...code.matchAll(/process\.(stdout|stderr)\.write\(`([^`]*)`/g)].map(m => `${m[1]}:${m[2].split('${')[0]}`);
		expect({
			digest: /const digest = s => createHash\('sha256'\)\.update\(String\(s\)\)\.digest\('hex'\);/.test(code),
			uses: uses.every(u => /^digest\((before|after)\.content\)$/.test(u) || /^(before|after)\.content$/.test(u)),
			typeofOnly: [...code.matchAll(/(\S+)\s+(before|after)\.content\b/g)].every(m => m[1] === 'typeof' || m[1].endsWith('digest(')),
			writes: writes.sort(),
		}).toEqual({
			digest: true, uses: true, typeofOnly: true,
			writes: ['stderr:CHANGE FAILED: ', 'stderr:upstream internals moved; see ADR-0004 R-S2 §7 (', 'stdout:CHANGED '],
		});
	});
});
