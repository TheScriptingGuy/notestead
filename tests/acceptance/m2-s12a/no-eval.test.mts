// M2-AC24-S01/S02 (docs/test-plans/M2-S12a.md §M2-AC24): plugin code is data, statically. The library's sources (src/** and bin/**,
// without tests) contain no eval(, new Function, Function(, dynamic import(, the vm module, or a string setTimeout/setInterval.
// S02 is the positive control: the same check on a scratch copy with one planted line per form reports each with file and line.
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, describe, it } from 'node:test';
import { makeTempDir, removeDir, repoRoot } from '../support/repo.mts';
import { evalForms, evalProblems } from '../support/repackChecks.mts';

const scratch: string[] = [];
after(() => {
	for (const d of scratch) removeDir(d);
});

describe('M2-AC24 no dynamic evaluation in packages/plugin-repack', () => {
	it('M2-AC24-S01 the library\'s sources have none of the forms', () => {
		assert.deepEqual(evalProblems(join(repoRoot, 'packages', 'plugin-repack')), []);
	});

	it('M2-AC24-S02 the check reports each planted form with its file and line; comments and lookalikes are not hits', () => {
		const dir = makeTempDir('nst-s02');
		scratch.push(dir);
		mkdirSync(join(dir, 'src'));
		const planted = [
			'const a = eval(code);',
			'const b = new Function(\'x\', code);',
			'const c = Function(code);',
			'const d = await import(name);',
			'import vm from \'node:vm\';',
			'setTimeout(\'run()\', 1);',
		];
		const clean = [
			'// never eval( plugin code, nor new Function',
			'const isFunction = (x: unknown) => typeof x === \'function\';',
			'import { readFileSync } from \'node:fs\';',
			'const e = obj.import(x);',
		];
		writeFileSync(join(dir, 'src', 'index.ts'), `${[...clean, ...planted].join('\n')}\n`);
		const problems = evalProblems(dir);
		assert.equal(evalForms.length, planted.length);
		assert.deepEqual(problems, evalForms.map((f, i) => `src/index.ts:${clean.length + i + 1}: ${f.form}`));
	});
});
