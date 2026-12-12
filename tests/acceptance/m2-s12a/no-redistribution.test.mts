// M2-AC28 no redistribution, at the repository level (docs/test-plans/M2-S12a.md §M2-AC28, ADR-0011 Amendment R2, user decision
// S12-UD1). Every tracked file is sniffed by content, whatever its name (tests/support/pluginArchiveScan.ts): the plugin archives
// in the repository are exactly the allow-listed ones, each with its class evidence. The user-published class is held literally
// here: adding an entry fails until this test changes with a new user decision cited in the test plan. R03: no workflow uploads a
// plugin archive (RED until the ci-cd brief CC-JPL lands).
import assert from 'node:assert/strict';
import { copyFileSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { after, describe, it } from 'node:test';
import { git, makeTempDir, readJson, removeDir, repoRoot } from '../support/repo.mts';
import { redistributionProblems, sha256File, uploadStepProblems } from '../support/repackChecks.mts';
import type { AllowEntry, AllowList } from '../support/repackChecks.mts';
import { ustar } from '../../support/ustar.ts';

const allowListPath = join(repoRoot, 'tests', 'fixtures', 'plugins', 'redistribution-allow-list.json');
const repeatingTodos = 'tests/fixtures/plugins/repeating-todos/repeating-todos-2.1.2.jpl';
// The user's decisions, literally (S12-UD1, 2026-12-12). A new user-published plugin needs a new decision and a change here.
const userPublished = new Set([repeatingTodos]);

const thirdParty = (): Buffer => ustar([
	{ name: 'index.js', data: Buffer.from('// a third party plugin\n') },
	{ name: 'manifest.json', data: Buffer.from(JSON.stringify({ manifest_version: 1, id: 'com.example.thirdparty.plugin', name: 'Third', version: '1.0.0', app_min_version: '3.5', author: 'Third Party' })) },
]);

const scratch: string[] = [];
after(() => {
	for (const d of scratch) removeDir(d);
});
const filesUnder = (root: string, dir = ''): string[] => readdirSync(join(root, dir), { withFileTypes: true }).flatMap(d => (d.isDirectory() ? filesUnder(root, join(dir, d.name)) : [join(dir, d.name)])).sort();
const put = (root: string, rel: string, data: Buffer | string): void => {
	mkdirSync(dirname(join(root, rel)), { recursive: true });
	writeFileSync(join(root, rel), data);
};
// A scratch tree holding a copy of the user's fixture and its evidence, with the real allow-list.
const scratchTree = (): string => {
	const root = makeTempDir('nst-ac28');
	scratch.push(root);
	for (const rel of [repeatingTodos, 'tests/fixtures/plugins/repeating-todos/LICENSE', 'tests/fixtures/plugins/repeating-todos/provenance.json']) {
		mkdirSync(dirname(join(root, rel)), { recursive: true });
		copyFileSync(join(repoRoot, rel), join(root, rel));
	}
	put(root, 'src/app.ts', 'export {};\n');
	return root;
};

describe('M2-AC28 no plugin archive outside the allow-list', () => {
	it('M2-AC28-R01 the tracked plugin archives are exactly the allow-listed ones, each with its sha256 and class evidence', () => {
		const files = git(repoRoot, ['ls-files', '-z']).split('\0').filter(f => f !== '');
		assert.ok(files.includes(repeatingTodos), 'fixture sanity: the repeating-todos fixture is tracked');
		const allow = readJson<AllowList>(allowListPath);
		assert.deepEqual(redistributionProblems(repoRoot, files, allow, userPublished), []);
	});

	it('M2-AC28-R02 NEG: a planted third-party plugin as x.jpl, the same bytes as data.bin and gzipped as y.tgz are all named (positive control: the tree without them passes)', () => {
		const root = scratchTree();
		const allow = readJson<AllowList>(allowListPath);
		assert.deepEqual(redistributionProblems(root, filesUnder(root), allow, userPublished), [], 'positive control');
		put(root, 'build/x.jpl', thirdParty());
		put(root, 'build/data.bin', thirdParty());
		put(root, 'build/y.tgz', gzipSync(thirdParty()));
		const problems = redistributionProblems(root, filesUnder(root), allow, userPublished);
		for (const name of ['build/x.jpl', 'build/data.bin', 'build/y.tgz']) assert.ok(problems.some(p => p.startsWith(`${name}:`)), `${name} must be named: ${problems.join('; ')}`);
		assert.equal(problems.length, 3);
	});

	it('M2-AC28-R02b NEG: each missing or wrong piece of class evidence fails, naming the entry (positive control: an ours entry with its notice)', () => {
		const root = scratchTree();
		put(root, 'fixtures/ours.jpl', thirdParty());
		put(root, 'fixtures/NOTICE.md', 'Part of Notestead, AGPL-3.0-or-later.\n');
		const base = readJson<AllowList>(allowListPath).entries;
		const ours: AllowEntry = { path: 'fixtures/ours.jpl', sha256: sha256File(join(root, 'fixtures/ours.jpl')), class: 'ours', notice: 'fixtures/NOTICE.md' };
		const check = (entries: AllowEntry[]): string[] => redistributionProblems(root, filesUnder(root), { entries }, userPublished);
		assert.deepEqual(check([...base, ours]), [], 'positive control');

		const rt = base[0];
		const cases: { label: string; entries: AllowEntry[]; expect: RegExp }[] = [
			{ label: 'ours without notice', entries: [...base, { ...ours, notice: undefined }], expect: /fixtures\/ours\.jpl: class ours needs a notice/ },
			{ label: 'user-published without provenance', entries: [{ ...rt, provenance: undefined }, ours], expect: /repeating-todos-2\.1\.2\.jpl: class user-published needs provenance\.json/ },
			{ label: 'user-published without decision', entries: [{ ...rt, decision: undefined }, ours], expect: /repeating-todos-2\.1\.2\.jpl: class user-published needs the user's decision/ },
			{ label: 'wrong entry sha256', entries: [{ ...rt, sha256: '0'.repeat(64) }, ours], expect: /repeating-todos-2\.1\.2\.jpl: (sha256 differs|provenance\.json sha256 differs)/ },
			{ label: 'licence sha256 differs', entries: [{ ...rt, licence: 'fixtures/NOTICE.md' }, ours], expect: /repeating-todos-2\.1\.2\.jpl: the licence file's sha256 differs/ },
			{ label: 'a second user-published entry not in the decided set', entries: [...base, { ...ours, class: 'user-published', licence: rt.licence, provenance: rt.provenance, decision: 'S12-UD1' }], expect: /fixtures\/ours\.jpl: not in the user-published set/ },
		];
		for (const c of cases) {
			const problems = check(c.entries);
			assert.ok(problems.some(p => c.expect.test(p)), `${c.label}: expected ${c.expect}, got ${JSON.stringify(problems)}`);
		}
		// the planted provenance mismatch: a provenance.json whose sha256 differs from the file
		const prov = JSON.parse(readFileSync(join(root, rt.provenance as string), 'utf8')) as Record<string, unknown>;
		writeFileSync(join(root, rt.provenance as string), JSON.stringify({ ...prov, sha256: '1'.repeat(64) }));
		assert.ok(check([...base, ours]).some(p => /provenance\.json sha256 differs/.test(p)));
	});

	it('M2-AC28-R03 every actions/upload-artifact step excludes !**/*.jpl and uploads no plugin dir (CC-JPL)', () => {
		const dirs = [join(repoRoot, '.github', 'workflows'), join(repoRoot, '.github', 'actions')];
		const files = dirs.flatMap(d => filesUnder(d).filter(f => /\.ya?ml$/.test(f)).map(f => ({ name: join(d, f).slice(repoRoot.length + 1), text: readFileSync(join(d, f), 'utf8') })));
		const { steps, problems } = uploadStepProblems(files);
		assert.ok(steps > 0, 'fixture sanity: the workflows have upload-artifact steps');
		assert.deepEqual(problems, []);
	});

	it('M2-AC28-R03-neg the workflow check sees a missing exclusion, a .jpl upload and a temp plugin dir (positive control: a compliant step)', () => {
		const step = (path: string): string => `jobs:\n  t:\n    steps:\n      - uses: actions/upload-artifact@0000000000000000000000000000000000000000\n        with:\n          path: |\n${path.split('\n').map(l => `            ${l}`).join('\n')}\n`;
		assert.deepEqual(uploadStepProblems([{ name: 'ok.yml', text: step('test-results/\n!**/*.jpl') }]).problems, []);
		assert.equal(uploadStepProblems([{ name: 'a.yml', text: step('test-results/') }]).problems.length, 1);
		assert.equal(uploadStepProblems([{ name: 'b.yml', text: step('out/x.jpl\n!**/*.jpl') }]).problems.length, 1);
		assert.equal(uploadStepProblems([{ name: 'c.yml', text: step('${{ runner.temp }}/plugins\n!**/*.jpl') }]).problems.length, 1);
	});
});
