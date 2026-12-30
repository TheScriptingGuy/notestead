// QA's oracle for release-please's first release notes (docs/test-plans/M5-S3.md rp rows; M5.md M5-AC6 "release-please
// bootstrap-sha/exclude-paths keep P-R1's three no-behaviour fix(...) commits and 79546b0 out of the changelog (dry run: the
// computed first release notes)"). It is the judge's own reading of release-please v4's documented manifest options, computed from
// local git, not release-please itself (which reads history through the GitHub API with a token; plan Q2):
//   - bootstrap-sha (top level): with no previous release, only commits after it (exclusive) up to HEAD are read;
//   - exclude-paths (top level and per package): a commit whose every file is one of the paths or under one (`p` or `p/…`) is dropped;
//   - a package at path P reads the commits touching a file under P (`.` reads every commit);
//   - a Conventional Commit subject `type(scope)!: text`; visible types are the config's changelog-sections without `hidden: true`,
//     else release-please's default (feat, fix, perf, revert, deps); a breaking change (`!` or a BREAKING CHANGE footer) is always
//     listed; merge commits are not conventional and never listed.
// Shared by Jest (CommonJS through ts-jest): no __dirname, no import.meta.
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

export interface ChangelogSection { type: string; section?: string; hidden?: boolean }
export interface ExtraFile { type?: string; path?: string; jsonpath?: string }
export interface PackageConfig {
	'exclude-paths'?: string[];
	'changelog-sections'?: ChangelogSection[];
	'extra-files'?: (string | ExtraFile)[];
	'release-type'?: string;
	'include-component-in-tag'?: boolean;
	'include-v-in-tag'?: boolean;
	draft?: boolean;
	prerelease?: boolean;
	'release-as'?: string;
	component?: string;
	'package-name'?: string;
}
export interface RpConfig extends PackageConfig {
	'bootstrap-sha'?: string;
	'commit-search-depth'?: number;
	packages?: Record<string, PackageConfig>;
	plugins?: unknown[];
}

export const configPath = (root: string): string => join(root, 'release-please-config.json');
export const manifestPath = (root: string): string => join(root, '.release-please-manifest.json');
export const loadConfig = (root: string): RpConfig => {
	if (!existsSync(configPath(root))) throw new Error('Missing feature (M5-AC6): release-please-config.json does not exist');
	return JSON.parse(readFileSync(configPath(root), 'utf8')) as RpConfig;
};
export const loadManifest = (root: string): Record<string, string> => {
	if (!existsSync(manifestPath(root))) throw new Error('Missing feature (M5-AC6): .release-please-manifest.json does not exist');
	return JSON.parse(readFileSync(manifestPath(root), 'utf8')) as Record<string, string>;
};
// A package's effective option: its own, else the top level's.
export const option = <K extends keyof PackageConfig>(c: RpConfig, path: string, key: K): PackageConfig[K] => {
	const own = c.packages?.[path]?.[key];
	return own !== undefined ? own : c[key];
};

// rp07 (M5-S3a, run 52718516105): release-please reads at most `commit-search-depth` commits (default 500) back from HEAD
// looking for the last release, so the first release notes cover only the newest 500 of the commits since bootstrap-sha (the run
// listed 52 entries where this oracle finds 96, none older than 500 commits). The depth must cover every commit since the last
// release tag (v*), or since bootstrap-sha before the first release.
export const releasePleaseDefaultDepth = 500;
export const searchDepthFindings = (repo: string, c: RpConfig, defaultDepth = releasePleaseDefaultDepth): string[] => {
	const tags = git(repo, ['tag', '--list', 'v*', '--merged', 'HEAD', '--sort=-creatordate']).split('\n').filter(Boolean);
	const since = tags[0] ?? c['bootstrap-sha'];
	if (!since) return ['no release tag and no bootstrap-sha: release-please would read the whole history'];
	const count = Number(git(repo, ['rev-list', '--count', `${since}..HEAD`]).trim());
	const depth = c['commit-search-depth'] ?? defaultDepth;
	return depth >= count ? [] : [`commit-search-depth is ${c['commit-search-depth'] ?? `unset (default ${defaultDepth})`}, but ${count} commits follow ${tags[0] ? `the release tag ${tags[0]}` : 'bootstrap-sha'}: release-please would miss the ${count - depth} oldest`];
};

// rp06 (review M5-S3-r1 C6; ADR-0006 R-M5-S3 §5, O22): `prerelease` is true exactly when `release-as` names an rc (X.Y.Z-rc.N), in
// both directions. The only pre-releases are rcs, so any other pre-release suffix in release-as is a finding too.
export const prereleaseFindings = (c: RpConfig, path = '.'): string[] => {
	const out: string[] = [];
	const as = option(c, path, 'release-as');
	const pre = option(c, path, 'prerelease');
	const rc = typeof as === 'string' && /^\d+\.\d+\.\d+-rc\.\d+$/.test(as);
	if (typeof as === 'string' && !rc && as.includes('-')) out.push(`release-as ${JSON.stringify(as)} is a pre-release that is not X.Y.Z-rc.N`);
	if (rc && pre !== true) out.push(`release-as ${JSON.stringify(as)} is an rc but prerelease is ${JSON.stringify(pre ?? null)}, not true (the rc would be a stable GitHub release)`);
	if (!rc && pre !== undefined && pre !== false) out.push(`prerelease is ${JSON.stringify(pre)} but release-as is ${JSON.stringify(as ?? null)}, not an rc (a stable version would be marked a pre-release)`);
	return out;
};

export const git = (repo: string, args: string[]): string => {
	const r = spawnSync('git', ['-C', repo, ...args], { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 });
	if (r.status !== 0) throw new Error(`git ${args.join(' ')} in ${repo} exited ${r.status}: ${r.stderr.trim()}`);
	return r.stdout;
};

export interface Commit { sha: string; subject: string; body: string; files: string[]; type?: string; breaking: boolean }

export const parseConventional = (subject: string, body: string): { type?: string; breaking: boolean } => {
	const m = /^([A-Za-z]+)(\([^)]*\))?(!)?: \S/.exec(subject);
	const footer = /^BREAKING[ -]CHANGE: /m.test(body);
	if (!m) return { breaking: false };
	return { type: m[1].toLowerCase(), breaking: m[3] === '!' || footer };
};

export const commitsSince = (repo: string, bootstrap: string | undefined): Commit[] => {
	if (git(repo, ['rev-parse', '--is-shallow-repository']).trim() === 'true') {
		throw new Error(`${repo} is a shallow clone: the release-please rows read the whole history (seam R7 of docs/test-plans/M5-S3.md: check out with fetch-depth: 0)`);
	}
	const range = bootstrap ? [`${bootstrap}..HEAD`] : ['HEAD'];
	const out = git(repo, ['log', '--no-merges', '--name-only', '--no-renames', '--format=%x1e%H%x1f%s%x1f%b%x1d', ...range]);
	return out.split('\x1e').filter(r => r.trim() !== '').map(rec => {
		const [head, names] = rec.split('\x1d');
		const [sha, subject, body] = head.split('\x1f');
		const files = (names ?? '').split('\n').map(l => l.trim()).filter(l => l !== '');
		return { sha, subject, body, files, ...parseConventional(subject, body) };
	});
};

const norm = (p: string): string => p.replace(/^\.\//, '').replace(/\/+$/, '');
export const under = (file: string, path: string): boolean => {
	const p = norm(path);
	return p === '' || p === '.' || file === p || file.startsWith(`${p}/`);
};
export const defaultVisible = ['feat', 'fix', 'perf', 'revert', 'deps'];

export const firstReleaseNotes = (repo: string, c: RpConfig, path: string): Commit[] => {
	const bootstrap = c['bootstrap-sha'];
	const exclude = [...(c['exclude-paths'] ?? []), ...(c.packages?.[path]?.['exclude-paths'] ?? [])];
	const sections = option(c, path, 'changelog-sections');
	const visible = sections ? sections.filter(s => !s.hidden).map(s => s.type.toLowerCase()) : defaultVisible;
	return commitsSince(repo, bootstrap)
		.filter(k => k.files.some(f => under(f, path)))
		.filter(k => !(k.files.length > 0 && k.files.every(f => exclude.some(e => under(f, e)))))
		.filter(k => k.type !== undefined && (k.breaking || visible.includes(k.type)));
};
