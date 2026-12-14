// Helpers for the M2-S13 tests (docs/test-plans/M2-S13.md): reading and tampering with source.html's links into our repo and its
// development-build statement, a sandbox git repository for `dev-reoverlay` (HEAD and the clean/dirty state under the test's control),
// and the static release-path scan of M2-AC34. Erasable TypeScript only (Node type stripping).
import assert from 'node:assert/strict';
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { basename, join, relative, sep } from 'node:path';
import { git, makeTempDir, readJson, repoRoot, run } from './repo.mts';
import type { Pin, RunResult } from './repo.mts';
import { requireWorkspaceScript } from './webBundle.mts';

export const story = 'm2-s13';
export const contract = 'docs/test-plans/M2-S13.md §Command contracts';

// ---- source.html ----

// The development-build statement (contract: it contains the words "Development build", case-insensitive; the template's paragraph).
export const devStatementPattern = /development build/i;
const devParagraph = '<p><strong>Development build:</strong> built from this commit plus uncommitted local changes, so the commit alone is not its complete source.</p>';

export const statesDevBuild = (html: string): boolean => devStatementPattern.test(html);

// source.html without its development-build paragraph (whatever the overlay wrote).
export const withoutDevStatement = (html: string): string => {
	const stripped = html.replace(/\n?[ \t]*<p>\s*<strong>\s*Development build:?\s*<\/strong>[\s\S]*?<\/p>/i, '');
	assert.ok(!statesDevBuild(stripped), 'fixture: could not remove the development-build statement from source.html');
	return stripped;
};

// source.html with the template's development-build paragraph added before the Licences heading.
export const withDevStatement = (html: string): string => {
	const base = withoutDevStatement(html);
	const anchor = /\n([ \t]*)<h2>Licences<\/h2>/.exec(base);
	assert.ok(anchor, 'fixture: source.html has no <h2>Licences</h2> to insert the development-build statement before');
	return `${base.slice(0, anchor.index)}\n${anchor[1]}${devParagraph}${base.slice(anchor.index)}`;
};

export interface RepoLink {
	href: string;
	kind: 'tree' | 'blob';
	ref: string;
}

const hrefs = (html: string): string[] => [...html.matchAll(/\bhref\s*=\s*"([^"]*)"/gi)].map(m => m[1].replace(/&amp;/g, '&'));

// Links into a repository's commits (`…/tree/<ref>`, `…/blob/<ref>/…`) that are not into upstream's repo (the pin's web.repo).
// "Our" links are recognised without our repo URL, so an importer whose `origin` differs from the builder's sees the same links.
export const ourCommitLinks = (html: string, pin: Pin): RepoLink[] => {
	const upstream = pin.web.repo.replace(/\.git$/, '').replace(/\/+$/, '');
	const links: RepoLink[] = [];
	for (const href of hrefs(html)) {
		if (href === upstream || href.startsWith(`${upstream}/`)) continue;
		const m = /^https?:\/\/[^/]+\/.+?\/(tree|blob)\/([^/?#]+)(?:[/?#]|$)/.exec(href);
		if (m) links.push({ href, kind: m[1] as 'tree' | 'blob', ref: m[2] });
	}
	return links;
};

// Replaces `/<kind>/<from>` by `/<kind>/<to>` in href values only (the link text keeps the old commit).
export const retargetLinks = (html: string, kind: 'tree' | 'blob', from: string, to: string, pathPrefix = ''): string => {
	let count = 0;
	const out = html.replace(/(\bhref\s*=\s*")([^"]*)(")/gi, (_all, open: string, href: string, close: string) => {
		const needle = `/${kind}/${from}${pathPrefix === '' ? '' : `/${pathPrefix}`}`;
		if (!href.includes(needle)) return `${open}${href}${close}`;
		count++;
		return `${open}${href.replace(needle, `/${kind}/${to}${pathPrefix === '' ? '' : `/${pathPrefix}`}`)}${close}`;
	});
	assert.ok(count > 0, `fixture: source.html has no href with /${kind}/${from}${pathPrefix === '' ? '' : `/${pathPrefix}`}`);
	return out;
};

// Unlinks every <a> whose href points into our repo's commits (keeps the text), so source.html has no such link.
export const withoutOurCommitLinks = (html: string, pin: Pin): string => {
	const ours = new Set(ourCommitLinks(html, pin).map(l => l.href));
	assert.ok(ours.size > 0, 'fixture: source.html has no link into our repo to remove');
	const out = html.replace(/<a\b[^>]*\bhref\s*=\s*"([^"]*)"[^>]*>([\s\S]*?)<\/a>/gi, (all, href: string, text: string) => (ours.has(href) ? text : all));
	assert.equal(ourCommitLinks(out, pin).length, 0, 'fixture: a link into our repo survived');
	return out;
};

// A real commit of this repository's history that is not `not` (M2-S6's proof-run head), else a synthetic one.
export const otherCommit = (not: string): string => {
	const known = '65dc7b498a2186f858997f983fde1eedef47e88d';
	return known !== not ? known : '0123456789abcdef0123456789abcdef01234567';
};

// ---- A sandbox repository for dev-reoverlay ----
// A git repo in a temp dir holding a copy of the working tree's web-build package, the pin, the root package.json and LICENSE, with
// node_modules linked to the real ones (ignored by the sandbox's .gitignore). Its HEAD and its clean/dirty state are the test's, so
// "dist at commit X, HEAD = Y" and "clean tree" are exact, whatever state the real checkout is in. Commands run with the workspace
// script's own command line (packages/web-build/package.json), from the sandbox's packages/web-build, as yarn would.

export interface Sandbox {
	root: string;
	webBuildDir: string;
	repoUrl: string;
}

const sandboxRepoUrl = 'https://example.invalid/notestead-sandbox/notestead';

const sgit = (sb: Sandbox, args: string[]): string => git(sb.root, args).trim();

export const createSandbox = (prefix: string): Sandbox => {
	const root = makeTempDir(prefix);
	const sb: Sandbox = { root, webBuildDir: join(root, 'packages', 'web-build'), repoUrl: sandboxRepoUrl };
	for (const file of ['package.json', 'LICENSE', join('upstream', 'joplin-version.json')]) cpSync(join(repoRoot, file), join(root, file), { recursive: true });
	const source = join(repoRoot, 'packages', 'web-build');
	cpSync(source, sb.webBuildDir, { recursive: true, filter: from => !relative(source, from).split(sep).includes('node_modules') });
	symlinkSync(join(repoRoot, 'node_modules'), join(root, 'node_modules'));
	if (existsSync(join(source, 'node_modules'))) symlinkSync(join(source, 'node_modules'), join(sb.webBuildDir, 'node_modules'));
	writeFileSync(join(root, '.gitignore'), 'node_modules\n');
	sgit(sb, ['init', '-q', '-b', 'main']);
	sgit(sb, ['config', 'user.email', 'qa-sandbox@example.invalid']);
	sgit(sb, ['config', 'user.name', 'M2-S13 sandbox']);
	sgit(sb, ['config', 'commit.gpgsign', 'false']);
	sgit(sb, ['add', '-A']);
	sgit(sb, ['commit', '-q', '-m', 'sandbox X']);
	return sb;
};

export const sandboxHead = (sb: Sandbox): string => sgit(sb, ['rev-parse', 'HEAD']);
export const sandboxStatus = (sb: Sandbox): string => git(sb.root, ['status', '--porcelain']).trim();

// Commits a change to the overlay's CSS (a new rule), so the commit after it has a CSS that differs from the one before. Returns the new HEAD.
export const commitCssChange = (sb: Sandbox, label: string): string => {
	const css = join(sb.webBuildDir, 'overlay', 'notestead-overlay.css');
	writeFileSync(css, `${readFileSync(css, 'utf8')}\n/* ${label}: a sandbox-only change, so the re-overlaid CSS is provably this commit's */\n.m2s13-sandbox-${label} { outline: 0; }\n`);
	sgit(sb, ['add', '-A']);
	sgit(sb, ['commit', '-q', '-m', `sandbox ${label}`]);
	return sandboxHead(sb);
};

export const sandboxFileAt = (sb: Sandbox, commit: string, path: string): Buffer =>
	Buffer.from(git(sb.root, ['show', `${commit}:${path}`]), 'utf8');

// Runs the web-build workspace script `script` of the sandbox with `args`, the way `corepack yarn workspace web-build <script>` does.
export const sandboxWebBuild = (sb: Sandbox, label: string, script: string, args: string[]): RunResult => {
	requireWorkspaceScript(script, contract);
	const scripts = readJson<{ scripts?: Record<string, string> }>(join(sb.webBuildDir, 'package.json')).scripts ?? {};
	const line = scripts[script];
	assert.ok(typeof line === 'string' && line.trim() !== '', `the sandbox copy of packages/web-build/package.json has no script "${script}"`);
	return run(story, label, 'sh', ['-c', `${line} "$@"`, 'sh', ...args], { cwd: sb.webBuildDir, env: { NOTESTEAD_SOURCE_REPO: sb.repoUrl }, timeoutMs: 10 * 60_000 });
};

// ---- M2-AC34 static check: nothing on a release path invokes dev-reoverlay ----

export interface ScanFinding {
	file: string;
	line: number;
	why: string;
}

const walk = (dir: string): string[] => {
	if (!existsSync(dir)) return [];
	const out: string[] = [];
	for (const entry of readdirSync(dir).sort()) {
		if (entry === 'node_modules' || entry === '.git') continue;
		const p = join(dir, entry);
		if (statSync(p).isDirectory()) out.push(...walk(p));
		else out.push(p);
	}
	return out;
};

const mention = /dev-?reoverlay|reoverlay/i;
const call = /\b\w*[Rr]eoverlay\w*\s*\(/;

const findLines = (file: string, root: string, pattern: RegExp, why: string): ScanFinding[] =>
	readFileSync(file, 'utf8').split('\n').flatMap((text, i) => (pattern.test(text) ? [{ file: relative(root, file), line: i + 1, why }] : []));

// The body of `const <name> = …` up to the first line that is exactly `};` (top-level arrow functions in webBuild.ts).
const functionBody = (text: string, name: string): string | null => {
	const start = text.search(new RegExp(`\\bconst ${name}\\b`));
	if (start < 0) return null;
	const end = text.indexOf('\n};', start);
	return end < 0 ? text.slice(start) : text.slice(start, end);
};

// Every place under `root` where a release path could invoke dev-reoverlay:
//   - any mention in .github/**, packaging/** or deploy/** (workflows, release tooling, images);
//   - any package.json script other than web-build's own `dev-reoverlay` that mentions it;
//   - in packages/web-build (sources, not *.test.ts): a call of a *Reoverlay* function outside its own module (a file whose name
//     contains "reoverlay") and webBuild.ts, and in webBuild.ts any mention inside `runBuild` or `runPackage`.
export const releasePathFindings = (root: string): ScanFinding[] => {
	const findings: ScanFinding[] = [];
	for (const dir of ['.github', 'packaging', 'deploy']) {
		for (const file of walk(join(root, dir))) findings.push(...findLines(file, root, mention, 'a release-path file mentions dev-reoverlay'));
	}
	for (const manifest of [join(root, 'package.json'), ...walk(join(root, 'packages')).filter(f => basename(f) === 'package.json')]) {
		const scripts = readJson<{ scripts?: Record<string, string> }>(manifest).scripts ?? {};
		for (const [name, value] of Object.entries(scripts)) {
			const own = name === 'dev-reoverlay' && relative(root, manifest) === join('packages', 'web-build', 'package.json');
			if (!own && mention.test(value)) findings.push({ file: relative(root, manifest), line: 0, why: `script "${name}" invokes dev-reoverlay` });
		}
	}
	const webBuild = join(root, 'packages', 'web-build');
	for (const file of [...walk(join(webBuild, 'src')), ...walk(join(webBuild, 'bin'))]) {
		if (!file.endsWith('.ts') || file.endsWith('.test.ts')) continue;
		const name = basename(file);
		if (/reoverlay/i.test(name)) continue;
		if (name === 'webBuild.ts') {
			const text = readFileSync(file, 'utf8');
			for (const fn of ['runBuild', 'runPackage']) {
				const body = functionBody(text, fn);
				if (body === null) findings.push({ file: relative(root, file), line: 0, why: `cannot find \`const ${fn}\` to check it (the static check of M2-AC34 relies on it)` });
				else if (mention.test(body)) findings.push({ file: relative(root, file), line: 0, why: `${fn} mentions dev-reoverlay` });
			}
			continue;
		}
		findings.push(...findLines(file, root, call, 'a build/package code path calls a *Reoverlay* function'));
	}
	return findings;
};

export const describeFindings = (findings: ScanFinding[]): string =>
	findings.map(f => `${f.file}${f.line > 0 ? `:${f.line}` : ''}: ${f.why}`).join('\n') || '(none)';

export const writePlanted = (root: string, files: Record<string, string>): void => {
	for (const [path, text] of Object.entries(files)) {
		const target = join(root, ...path.split('/'));
		mkdirSync(join(target, '..'), { recursive: true });
		writeFileSync(target, text);
	}
};
