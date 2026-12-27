// M5-AC2 (R-M5 §1; STATUS "before M5 pre-publish") at the source: the repository URL source.html is generated with
// (packages/web-build/src/provenance.ts `ourRepoUrl(repoRoot, env)`) is the canonical https://github.com/TheScriptingGuy/notestead,
// never one derived from a local remote. The maintainer's checkout has the SSH alias remote
// `git@github-notestead:TheScriptingGuy/notestead.git`, which today becomes the fake host https://github-notestead/….
// Each row makes a throwaway git repository with that `origin` (no network, no commit needed).
//   su01  NEG-shaped: an SSH-alias origin gives the canonical URL, not https://github-notestead/….
//   su02  control: the canonical https origin (with .git) gives the canonical URL.
//   su03  a fork's origin (git@github.com:someone/notestead.git) also gives the canonical URL: the source offer never derives
//         from a local remote (Q6's provisional reading).
//   su04  NOTESTEAD_SOURCE_REPO still wins when set (a fork that publishes its own build names its own repository).
//   su05  NEG (R-M5-S1 §6) NOTESTEAD_SOURCE_REPO that is not an https: URL without user info, query or fragment stops the build:
//         ourRepoUrl throws, naming the variable, and never echoes a credential (http:, user:password@, ?query, #fragment, an
//         ssh form, not a URL).
import { afterAll, describe, expect, test } from '@jest/globals';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as provenance from '../../../packages/web-build/src/provenance.ts';

const canonical = 'https://github.com/TheScriptingGuy/notestead';
const roots: string[] = [];

const checkout = (origin: string): string => {
	const dir = mkdtempSync(join(tmpdir(), 'nst-m5s1-su-'));
	roots.push(dir);
	for (const args of [['init', '-q', dir], ['-C', dir, 'remote', 'add', 'origin', origin]]) {
		const r = spawnSync('git', args, { encoding: 'utf8', timeout: 30_000, killSignal: 'SIGKILL' });
		if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`);
	}
	return dir;
};

const url = (origin: string, env: NodeJS.ProcessEnv = {}): string => provenance.ourRepoUrl(checkout(origin), env);

describe('M5-AC2 R-M5 §1: source.html names the canonical repository URL (unit)', () => {
	afterAll(() => {
		for (const r of roots) rmSync(r, { recursive: true, force: true });
	});

	test('su01 an SSH-alias origin (git@github-notestead:…) gives the canonical URL, not a fake host', () => {
		expect(url('git@github-notestead:TheScriptingGuy/notestead.git')).toBe(canonical);
	});

	test('su02 control: the canonical https origin gives the canonical URL', () => {
		expect(url(`${canonical}.git`)).toBe(canonical);
	});

	test('su03 a fork\'s origin still gives the canonical URL (never derived from a local remote)', () => {
		expect(url('git@github.com:someone/notestead.git')).toBe(canonical);
	});

	test('su04 NOTESTEAD_SOURCE_REPO wins when set', () => {
		expect(url('git@github-notestead:TheScriptingGuy/notestead.git', { NOTESTEAD_SOURCE_REPO: 'https://github.com/someone/notestead' })).toBe('https://github.com/someone/notestead');
	});

	test.each([
		['http:', 'http://github.com/someone/notestead'],
		['user info', 'https://someone:s3cr3t-m5s1@github.com/someone/notestead'],
		['a query', 'https://github.com/someone/notestead?ref=main'],
		['a fragment', 'https://github.com/someone/notestead#readme'],
		['an ssh form', 'git@github.com:someone/notestead.git'],
		['not a URL', 'notestead'],
	])('su05 NEG NOTESTEAD_SOURCE_REPO with %s stops the build, naming the variable, never a credential', (what, value) => {
		let message: string | undefined;
		let returned: string | undefined;
		try {
			returned = url(`${canonical}.git`, { NOTESTEAD_SOURCE_REPO: value });
		} catch (error) {
			message = error instanceof Error ? error.message : String(error);
		}
		expect({ what, returned, threw: message !== undefined, named: message?.includes('NOTESTEAD_SOURCE_REPO') ?? false, leaks: message?.includes('s3cr3t-m5s1') ?? false })
			.toEqual({ what, returned: undefined, threw: true, named: true, leaks: false });
	});
});
