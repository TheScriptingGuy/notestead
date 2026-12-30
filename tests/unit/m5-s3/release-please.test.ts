// M5-S3 release-please configuration (docs/test-plans/M5-S3.md rp rows; M5.md M5-AC6: "release-please bootstrap-sha/exclude-paths
// keep P-R1's three no-behaviour fix(...) commits and 79546b0 out of the changelog (dry run: the computed first release notes)";
// ADR-0006 one lockstep semver, git tag vX.Y.Z; channels.md §8 DRAFT release; R-M5-S7 §7 serverInfo.version from package.json).
// The first release notes are QA's oracle (tests/support/releaseNotesOracle.ts, self-test hx-rp) on this repository's history with
// the committed config; the computed notes are written to test-results/m5-s3/first-release-notes.md as the dry-run evidence.
//   rp01 the config and the manifest exist; one package at `.` (lockstep) with a semver in the manifest; tag vX.Y.Z
//        (include-component-in-tag false, include-v-in-tag not false); draft releases; bootstrap-sha a full SHA on HEAD's history.
//   rp02 none of a3cc6dc, 1f842ba, e1910f8 (P-R1, M1-S6a review) and 79546b0 is in the first release notes.
//   rp03 no commit that touches only tests/ or docs/ is in them (P-R1's rule: test- or docs-only commits never make a release).
//   rp04 the first release has a releasable commit, or the config sets release-as (else release-please never opens the PR).
//   rp05 lockstep: release-please updates packages/mcp/package.json's version (a json extra-file at $.version), so the npm package,
//        the stdio and the HTTP MCP serverInfo.version (C-S7-1) carry the release version; packages/mcp/server.json too if it exists.
//   rp06 (review r1 C6; R-M5-S3 §5, addendum 1) prerelease is true exactly when release-as names an rc (X.Y.Z-rc.N), both directions,
//        so the rc is a GitHub pre-release and v0.1.0 is not. A guard row: the rc config passes it; the NEGs are hx-rp06.
//   rp07 (M5-S3a, run 52718516105) commit-search-depth covers every commit since the last v* tag (or bootstrap-sha before the first
//        release), so release-please's notes are the oracle's (rp02-rp04 judge the oracle's list). NEGs: hx-rp07.
import { describe, expect, test } from '@jest/globals';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { firstReleaseNotes, git, loadConfig, loadManifest, option, prereleaseFindings, searchDepthFindings, under } from '../../support/releaseNotesOracle.ts';
import type { ExtraFile, RpConfig } from '../../support/releaseNotesOracle.ts';
import { findRepoRoot } from '../../support/repoRoot.ts';

const root = findRepoRoot();
const named = { a3cc6dc: 'fix(harness): redact per-test secrets', '1f842ba': 'fix(harness): contract sweep', e1910f8: 'fix(lint): ban setTimeout/setInterval', '79546b0': 'fix(web): entrypoint shellcheck' };
const full = (short: string): string => git(root, ['rev-parse', `${short}^{commit}`]).trim();
const paths = (c: RpConfig): string[] => Object.keys(c.packages ?? {});

const notesFor = (c: RpConfig) => {
	const all = paths(c).map(p => ({ path: p, notes: firstReleaseNotes(root, c, p) }));
	const dir = join(root, 'test-results', 'm5-s3');
	mkdirSync(dir, { recursive: true });
	writeFileSync(join(dir, 'first-release-notes.md'), all.map(({ path, notes }) => `## ${path}\n\n${notes.map(n => `- ${n.sha.slice(0, 9)} ${n.subject}`).join('\n')}\n`).join('\n'));
	return all;
};

describe('M5-S3 release-please', () => {
	test('rp01 config: one lockstep package, tag vX.Y.Z, draft releases, a bootstrap-sha on the history', () => {
		const c = loadConfig(root);
		const m = loadManifest(root);
		const problems: string[] = [];
		if (JSON.stringify(paths(c)) !== '["."]') problems.push(`packages are ${JSON.stringify(paths(c))}, not exactly ["."] (one lockstep version; extra-files carry it to the workspaces)`);
		if (!/^\d+\.\d+\.\d+$/.test(m['.'] ?? '')) problems.push(`the manifest's "." is ${JSON.stringify(m['.'] ?? null)}, not X.Y.Z`);
		if (option(c, '.', 'include-component-in-tag') !== false) problems.push('include-component-in-tag is not false (the tag would carry a component, not vX.Y.Z)');
		if (option(c, '.', 'include-v-in-tag') === false) problems.push('include-v-in-tag is false (the tag would be X.Y.Z, not vX.Y.Z)');
		if (option(c, '.', 'draft') !== true) problems.push('draft is not true (immutable releases need draft, upload, then publish)');
		const b = c['bootstrap-sha'];
		if (!b || !/^[0-9a-f]{40}$/.test(b)) problems.push(`bootstrap-sha is ${JSON.stringify(b ?? null)}, not a full 40-hex SHA`);
		else {
			try {
				git(root, ['merge-base', '--is-ancestor', b, 'HEAD']);
			} catch (e) {
				problems.push(`bootstrap-sha ${b} is not on HEAD's history: ${(e as Error).message.split('\n')[0]}`);
			}
		}
		expect(problems).toEqual([]);
	});

	test('rp02 P-R1\'s three fix commits and 79546b0 are not in the first release notes', () => {
		const c = loadConfig(root);
		const listed = new Set(notesFor(c).flatMap(n => n.notes.map(k => k.sha)));
		const found = Object.entries(named).filter(([s]) => listed.has(full(s))).map(([s, what]) => `${s} ${what}`);
		expect(found).toEqual([]);
	});

	test('rp03 no test-only or docs-only commit is in the first release notes', () => {
		const c = loadConfig(root);
		const only = notesFor(c).flatMap(({ path, notes }) => notes.filter(k => k.files.every(f => under(f, 'tests') || under(f, 'docs'))).map(k => `${path}: ${k.sha.slice(0, 9)} ${k.subject}`));
		expect(only).toEqual([]);
	});

	test('rp04 the first release has a releasable commit, or release-as is set', () => {
		const c = loadConfig(root);
		const count = notesFor(c).reduce((n, x) => n + x.notes.length, 0);
		expect({ releasable: count > 0 || option(c, '.', 'release-as') !== undefined, count }).toMatchObject({ releasable: true });
	});

	test('rp05 lockstep: release-please writes the release version into packages/mcp/package.json (and server.json if present)', () => {
		const c = loadConfig(root);
		const extras = [...(c['extra-files'] ?? []), ...(c.packages?.['.']?.['extra-files'] ?? [])];
		const json = (path: string, jsonpath: string): boolean => extras.some(e => typeof e === 'object' && (e as ExtraFile).type === 'json' && (e as ExtraFile).path === path && (e as ExtraFile).jsonpath === jsonpath);
		const want: [string, string][] = [['packages/mcp/package.json', '$.version']];
		if (existsSync(join(root, 'packages', 'mcp', 'server.json'))) want.push(['packages/mcp/server.json', '$.version'], ['packages/mcp/server.json', '$.packages[0].version']);
		expect(want.filter(([p, j]) => !json(p, j)).map(([p, j]) => `${p} ${j}`)).toEqual([]);
	});
	test('rp06 prerelease is true exactly when release-as names an rc', () => {
		expect(prereleaseFindings(loadConfig(root))).toEqual([]);
	});
	test('rp07 commit-search-depth covers every commit release-please must read for the next release notes', () => {
		expect(searchDepthFindings(root, loadConfig(root))).toEqual([]);
	});
});
