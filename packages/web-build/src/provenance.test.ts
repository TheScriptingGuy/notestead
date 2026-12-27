import { canonicalRepoUrl, ourRepoUrl, ourSource } from './provenance.ts';
import { removeTempDirs, repoRoot, tempDir } from './testing/fixtures.ts';
import { git } from './upstreamCopy.ts';

describe('provenance', () => {
	afterAll(removeTempDirs);

	test('names the canonical repository, whatever the local origin is', () => {
		const bare = tempDir('no-remote');
		git(bare, ['init', '--quiet']);
		expect(ourRepoUrl(bare, {})).toBe(canonicalRepoUrl);
		git(bare, ['remote', 'add', 'origin', 'git@github-alias:someone/else.git']);
		expect(ourRepoUrl(bare, {})).toBe(canonicalRepoUrl);
	});

	test('takes NOTESTEAD_SOURCE_REPO when it is a plain https URL, dropping a trailing .git', () => {
		expect(ourRepoUrl(repoRoot, { NOTESTEAD_SOURCE_REPO: 'https://example.org/ours.git' })).toBe('https://example.org/ours');
	});

	test.each(['http://example.org/ours', 'https://u:p@example.org/ours', 'https://example.org/ours?x=1', 'https://example.org/ours#f', 'https://example.org/', 'git@example.org:ours.git', 'nope'])('refuses NOTESTEAD_SOURCE_REPO=%j', value => {
		expect(() => ourRepoUrl(repoRoot, { NOTESTEAD_SOURCE_REPO: value })).toThrow('NOTESTEAD_SOURCE_REPO');
	});

	test('reads our commit as a full SHA', () => {
		expect(ourSource(repoRoot).commit).toBe(git(repoRoot, ['rev-parse', 'HEAD']).toString().trim());
	});
});
