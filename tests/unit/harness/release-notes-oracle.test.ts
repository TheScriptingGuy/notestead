// Self-test of tests/support/releaseNotesOracle.ts (docs/test-plans/M5-S3.md §Harness, hx-rp) on a throwaway git repository whose
// commits copy the shapes the rp rows care about: a test-only fix (P-R1's a3cc6dc, 1f842ba), a lint-config-only fix (e1910f8), a
// shipped-file fix (79546b0), a feature, a docs commit, a hidden-type commit, a breaking chore, a merge, and a path that only shares
// a prefix with an excluded one.
//   hx-rp01 exclude-paths drops commits whose every file is excluded, keeps a prefix-only match (tests2/) and a mixed commit.
//   hx-rp02 bootstrap-sha drops everything up to and including it.
//   hx-rp03 changelog-sections decide visibility (docs listed when not hidden); breaking changes are always listed; merges never.
//   hx-rp04 a package path reads only the commits touching it.
//   hx-rp05 a shallow clone is refused, naming seam R7.
import { afterAll, describe, expect, test } from '@jest/globals';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { firstReleaseNotes, git } from '../../support/releaseNotesOracle.ts';
import type { RpConfig } from '../../support/releaseNotesOracle.ts';

const base = mkdtempSync(join(tmpdir(), 'nst-m5s3-rp-'));
const repo = join(base, 'repo');
mkdirSync(repo);
const id = ['-c', 'user.name=QA fixture', '-c', 'user.email=qa@example.invalid', '-c', 'commit.gpgsign=false'];
git(repo, ['init', '-q', '-b', 'main']);
const shas: Record<string, string> = {};
const commit = (key: string, message: string, files: string[]): void => {
	for (const f of files) {
		mkdirSync(dirname(join(repo, f)), { recursive: true });
		writeFileSync(join(repo, f), `${key}\n`);
	}
	git(repo, ['add', '-A']);
	git(repo, [...id, 'commit', '-q', '-m', message]);
	shas[key] = git(repo, ['rev-parse', 'HEAD']).trim();
};
commit('c0', 'chore: init', ['README.md']);
commit('feat', 'feat(mcp): add a tool', ['packages/mcp/src/tool.ts']);
commit('testfix', 'fix(harness): redact secrets', ['tests/support/secrets.ts', 'tests/unit/harness/secrets.test.ts']);
commit('lintfix', 'fix(lint): ban timers', ['eslint.config.js']);
commit('webfix', 'fix(web): shellcheck clean', ['deploy/web/entrypoint.sh']);
commit('docs', 'docs: a guide', ['docs/guide.md']);
commit('hidden', 'test: a row', ['packages/mcp/src/tool.test.ts']);
commit('breaking', 'chore!: drop Node 20', ['package.json']);
commit('prefix', 'fix(x): only shares a prefix', ['tests2/x.ts']);
commit('mixed', 'fix(mcp): code and its test', ['packages/mcp/src/b.ts', 'tests/unit/b.test.ts']);
git(repo, ['checkout', '-q', '-b', 'side']);
commit('side', 'fix(headless): on a branch', ['packages/headless/src/s.ts']);
git(repo, ['checkout', '-q', 'main']);
git(repo, [...id, 'merge', '-q', '--no-ff', '-m', 'Merge side: fix(headless) on a branch', 'side']);
const keysOf = (cfg: RpConfig, path = '.'): string[] => {
	const bySha = new Map(Object.entries(shas).map(([k, v]) => [v, k]));
	return firstReleaseNotes(repo, cfg, path).map(c => bySha.get(c.sha) ?? `unknown:${c.subject}`).sort();
};

describe('hx-rp the first-release-notes oracle', () => {
	afterAll(() => rmSync(base, { recursive: true, force: true }));
	test('hx-rp01 exclude-paths', () => {
		expect(keysOf({ 'bootstrap-sha': shas.c0, 'exclude-paths': ['tests', 'eslint.config.js/'] })).toEqual(['breaking', 'feat', 'mixed', 'prefix', 'side', 'webfix']);
		expect(keysOf({ 'bootstrap-sha': shas.c0, packages: { '.': { 'exclude-paths': ['./tests/'] } } })).toEqual(['breaking', 'feat', 'lintfix', 'mixed', 'prefix', 'side', 'webfix']);
	});
	test('hx-rp02 bootstrap-sha', () => {
		expect(keysOf({ 'bootstrap-sha': shas.webfix })).toEqual(['breaking', 'mixed', 'prefix', 'side']);
		expect(keysOf({})).toEqual(['breaking', 'feat', 'lintfix', 'mixed', 'prefix', 'side', 'testfix', 'webfix']);
	});
	test('hx-rp03 changelog-sections, breaking changes, merges', () => {
		const cfg: RpConfig = { 'bootstrap-sha': shas.c0, 'changelog-sections': [{ type: 'feat', section: 'Features' }, { type: 'docs', section: 'Docs' }, { type: 'fix', hidden: true }] };
		expect(keysOf(cfg)).toEqual(['breaking', 'docs', 'feat']);
	});
	test('hx-rp04 a package path', () => {
		expect(keysOf({ 'bootstrap-sha': shas.c0 }, 'packages/mcp')).toEqual(['feat', 'mixed']);
	});
	test('hx-rp05 a shallow clone is refused', () => {
		const shallow = join(base, 'shallow');
		git(base, ['clone', '-q', '--depth', '1', `file://${repo}`, shallow]);
		expect(() => firstReleaseNotes(shallow, {}, '.')).toThrow(/shallow clone.*seam R7/);
	});
});
