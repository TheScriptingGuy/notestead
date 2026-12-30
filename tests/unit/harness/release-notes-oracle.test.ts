// Self-test of tests/support/releaseNotesOracle.ts (docs/test-plans/M5-S3.md §Harness, hx-rp) on a throwaway git repository whose
// commits copy the shapes the rp rows care about: a test-only fix (P-R1's a3cc6dc, 1f842ba), a lint-config-only fix (e1910f8), a
// shipped-file fix (79546b0), a feature, a docs commit, a hidden-type commit, a breaking chore, a merge, and a path that only shares
// a prefix with an excluded one.
//   hx-rp01 exclude-paths drops commits whose every file is excluded, keeps a prefix-only match (tests2/) and a mixed commit.
//   hx-rp02 bootstrap-sha drops everything up to and including it.
//   hx-rp03 changelog-sections decide visibility (docs listed when not hidden); breaking changes are always listed; merges never.
//   hx-rp04 a package path reads only the commits touching it.
//   hx-rp05 a shallow clone is refused, naming seam R7.
//   hx-rp06 prereleaseFindings (rp06, review M5-S3-r1 C6): controls (rc with prerelease true; release-as 0.1.0 without prerelease;
//           neither; prerelease false) give nothing; NEGs (an rc without prerelease, or with prerelease false; prerelease true with
//           release-as 0.1.0 or without release-as; a beta release-as; the package overriding the top level) each give a finding.
//   hx-rp07 searchDepthFindings (rp07, M5-S3a): a depth equal to the commits since bootstrap-sha passes; one less fails, naming the
//           count; unset with a smaller default fails; after a v* tag only the commits since the tag count.
import { afterAll, describe, expect, test } from '@jest/globals';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { firstReleaseNotes, git, prereleaseFindings, searchDepthFindings } from '../../support/releaseNotesOracle.ts';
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
	test.each([
		['rc with prerelease true (the rc config)', { 'release-as': '0.1.0-rc.1', prerelease: true }, []],
		['release-as 0.1.0, no prerelease (the chore(release): 0.1.0 config)', { 'release-as': '0.1.0' }, []],
		['neither (after the second chore(release) commit)', {}, []],
		['prerelease false, no release-as', { prerelease: false }, []],
		['the rc set on the package', { packages: { '.': { 'release-as': '0.2.0-rc.3', prerelease: true } } }, []],
		['an rc without prerelease', { 'release-as': '0.1.0-rc.1' }, ['is an rc but prerelease is null']],
		['an rc with prerelease false', { 'release-as': '0.1.0-rc.1', prerelease: false }, ['is an rc but prerelease is false']],
		['prerelease true with release-as 0.1.0', { 'release-as': '0.1.0', prerelease: true }, ['prerelease is true but release-as is "0.1.0"']],
		['prerelease true without release-as', { prerelease: true }, ['prerelease is true but release-as is null']],
		['a beta release-as', { 'release-as': '0.1.0-beta.1', prerelease: true }, ['is a pre-release that is not X.Y.Z-rc.N', 'prerelease is true but']],
		['the package drops prerelease the top level sets', { 'release-as': '0.1.0-rc.1', prerelease: true, packages: { '.': { prerelease: false } } }, ['is an rc but prerelease is false']],
	] as [string, RpConfig, string[]][])('hx-rp06 prerelease iff release-as is an rc: %s', (_what, c, want) => {
		const f = prereleaseFindings(c);
		expect({ count: f.length, hits: want.map(w => f.some(x => x.includes(w))) }).toEqual({ count: want.length, hits: want.map(() => true) });
	});
	test('hx-rp07 commit-search-depth covers the commits since bootstrap-sha, or since the last v* tag', () => {
		const n = Number(git(repo, ['rev-list', '--count', `${shas.c0}..HEAD`]).trim());
		const b = shas.c0;
		const before = {
			equal: searchDepthFindings(repo, { 'bootstrap-sha': b, 'commit-search-depth': n }),
			short: searchDepthFindings(repo, { 'bootstrap-sha': b, 'commit-search-depth': n - 1 }),
			unset: searchDepthFindings(repo, { 'bootstrap-sha': b }, n - 2),
		};
		git(repo, [...id, 'tag', '-a', 'v0.0.1', '-m', 'v0.0.1', shas.breaking]);
		const sinceTag = Number(git(repo, ['rev-list', '--count', 'v0.0.1..HEAD']).trim());
		const after = searchDepthFindings(repo, { 'bootstrap-sha': b, 'commit-search-depth': sinceTag });
		git(repo, ['tag', '-d', 'v0.0.1']);
		expect({ n, sinceTag, ...before, after }).toEqual({
			n: 11, sinceTag: 4, equal: [], after: [],
			short: [`commit-search-depth is ${n - 1}, but ${n} commits follow bootstrap-sha: release-please would miss the 1 oldest`],
			unset: [`commit-search-depth is unset (default ${n - 2}), but ${n} commits follow bootstrap-sha: release-please would miss the 2 oldest`],
		});
	});
});
