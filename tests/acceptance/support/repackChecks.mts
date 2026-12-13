// The repository-level checks of M2-S12a (docs/test-plans/M2-S12a.md M2-AC23-A02…A04, M2-AC24-S01/S02, M2-AC28-R01…R03). Each is
// a pure function over files or text, so the NEG tests call the same function on a scratch copy. Erasable TypeScript only.
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { parse } from 'yaml';
import { scanFiles } from '../../support/pluginArchiveScan.ts';

export const sha256File = (path: string): string => createHash('sha256').update(readFileSync(path)).digest('hex');

// ---- M2-AC23-A02: web.appVersion is x.y.z and its major.minor is the pin's minor (R1) ----
export const appVersionProblems = (pin: { minor?: unknown; web?: { appVersion?: unknown } }): string[] => {
	const v = pin.web?.appVersion;
	if (v === undefined) return ['upstream/joplin-version.json has no web.appVersion (R1: `version` of packages/app-mobile/package.json at web.commit)'];
	if (typeof v !== 'string' || !/^\d+\.\d+\.\d+$/.test(v)) return [`web.appVersion ${JSON.stringify(v)} is not x.y.z`];
	const majorMinor = v.split('.').slice(0, 2).join('.');
	if (majorMinor !== pin.minor) return [`web.appVersion ${v} (major.minor ${majorMinor}) does not match the pin's minor ${JSON.stringify(pin.minor)}`];
	return [];
};

// ---- M2-AC23-A03: every @joplin/lib resolution in yarn.lock has the pin's major.minor (R3) ----
export const lockfileLibProblems = (lockText: string, minor: string): string[] => {
	const versions = [...lockText.matchAll(/resolution: "@joplin\/lib@npm:([^"]+)"/g)].map(m => m[1]);
	if (versions.length === 0) return ['yarn.lock resolves no @joplin/lib (the in-process gate contract needs the pinned copy, R3)'];
	return versions.filter(v => v.split('.').slice(0, 2).join('.') !== minor).map(v => `yarn.lock resolves @joplin/lib ${v}, whose major.minor is not the pin's minor ${minor}`);
};

// Source files of a package dir (src/** and bin/**, TypeScript and JavaScript), without tests; paths relative to `pkgDir`.
export const packageSources = (pkgDir: string): string[] => {
	const out: string[] = [];
	const walk = (dir: string): void => {
		if (!existsSync(dir)) return;
		for (const name of readdirSync(dir).sort()) {
			const p = join(dir, name);
			if (statSync(p).isDirectory()) walk(p);
			else if (/\.(ts|mts|cts|js|mjs|cjs)$/.test(name) && !/\.test\.(ts|mts|js)$/.test(name)) out.push(relative(pkgDir, p));
		}
	};
	walk(join(pkgDir, 'src'));
	walk(join(pkgDir, 'bin'));
	return out;
};

// ---- M2-AC23-A04: no @joplin/lib dependency or import, and no literal copy of web.appVersion (R1, R3) ----
export const libraryIndependenceProblems = (pkgDir: string, appVersion: string | undefined): string[] => {
	const manifestPath = join(pkgDir, 'package.json');
	if (!existsSync(manifestPath)) return [`package missing: ${pkgDir} has no package.json`];
	const problems: string[] = [];
	if (appVersion === undefined) problems.push('web.appVersion is missing from upstream/joplin-version.json, so no literal copy can be checked');
	const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as Record<string, unknown>;
	for (const field of ['dependencies', 'devDependencies', 'peerDependencies', 'optionalDependencies']) {
		const deps = manifest[field] as Record<string, unknown> | undefined;
		if (deps && Object.keys(deps).some(d => d.startsWith('@joplin/'))) problems.push(`package.json ${field} names ${Object.keys(deps).filter(d => d.startsWith('@joplin/')).join(', ')}`);
	}
	const sources = packageSources(pkgDir);
	if (sources.length === 0) problems.push(`package missing: ${pkgDir} has no source under src/ or bin/`);
	for (const file of sources) {
		readFileSync(join(pkgDir, file), 'utf8').split('\n').forEach((line, i) => {
			if (/(from\s+|require\(\s*|import\(\s*)['"]@joplin\//.test(line)) problems.push(`${file}:${i + 1}: imports @joplin/`);
			if (appVersion !== undefined && (line.includes(`'${appVersion}'`) || line.includes(`"${appVersion}"`) || line.includes(`\`${appVersion}\``))) problems.push(`${file}:${i + 1}: a literal copy of web.appVersion ${appVersion} (import it from the pin file, R1)`);
		});
	}
	return problems;
};

// ---- M2-AC24-S01/S02: no dynamic code evaluation in the library ----
export const evalForms: { form: string; pattern: RegExp }[] = [
	{ form: 'eval(', pattern: /\beval\s*\(/ },
	{ form: 'new Function', pattern: /\bnew\s+Function\b/ },
	{ form: 'Function(', pattern: /(?<!\bnew\s+)(?<![.\w$])Function\s*\(/ },
	{ form: 'dynamic import(', pattern: /(^|[^.\w$])import\s*\(/ },
	{ form: 'vm module', pattern: /['"](node:)?vm['"]/ },
	{ form: 'string setTimeout/setInterval', pattern: /\bset(Timeout|Interval)\s*\(\s*['"`]/ },
];

// Block comments and whole-line or trailing `//` comments are blanked (keeping line numbers), so a comment saying "never eval()" is no hit.
const withoutComments = (text: string): string =>
	text.replace(/\/\*[\s\S]*?\*\//g, m => m.replace(/[^\n]/g, ' ')).split('\n').map(l => l.replace(/(^|\s)\/\/.*$/, '$1')).join('\n');

export const evalProblems = (pkgDir: string): string[] => {
	const sources = packageSources(pkgDir);
	if (sources.length === 0) return [`package missing: ${pkgDir} has no source under src/ or bin/`];
	const problems: string[] = [];
	for (const file of sources) {
		withoutComments(readFileSync(join(pkgDir, file), 'utf8')).split('\n').forEach((line, i) => {
			for (const { form, pattern } of evalForms) if (pattern.test(line)) problems.push(`${file}:${i + 1}: ${form}`);
		});
	}
	return problems;
};

// ---- M2-AC28-R01/R02: plugin archives in the repository are exactly the allow-listed ones, each with its class evidence (R2) ----
export interface AllowEntry {
	path: string;
	sha256: string;
	class: 'ours' | 'user-published';
	notice?: string;
	licence?: string;
	provenance?: string;
	decision?: string;
}
export interface AllowList { entries: AllowEntry[] }

export const userAccountPrefix = 'https://github.com/TheScriptingGuy/';

const evidenceProblems = (root: string, e: AllowEntry, userPublished: Set<string>): string[] => {
	const p: string[] = [];
	const name = `allow-list entry ${e.path}`;
	const at = (rel: string | undefined): string | undefined => (rel && existsSync(join(root, rel)) ? join(root, rel) : undefined);
	if (!at(e.path)) return [`${name}: the file does not exist`];
	if (sha256File(join(root, e.path)) !== e.sha256) p.push(`${name}: sha256 differs from the file's`);
	if (e.class === 'ours') {
		const notice = at(e.notice);
		if (!notice) p.push(`${name}: class ours needs a notice file`);
		else if (!readFileSync(notice, 'utf8').includes('AGPL-3.0-or-later')) p.push(`${name}: its notice ${e.notice} does not say AGPL-3.0-or-later`);
	} else if (e.class === 'user-published') {
		if (!userPublished.has(e.path)) p.push(`${name}: not in the user-published set of the user's decisions (S12-UD1); a new entry needs a new user decision`);
		if (!e.decision) p.push(`${name}: class user-published needs the user's decision`);
		const prov = at(e.provenance);
		const lic = at(e.licence);
		if (!prov) p.push(`${name}: class user-published needs provenance.json`);
		if (!lic) p.push(`${name}: class user-published needs its licence file`);
		if (prov) {
			const pj = JSON.parse(readFileSync(prov, 'utf8')) as { sha256?: string; license?: { sha256?: string }; release?: { url?: string }; sourceOffer?: string };
			if (pj.sha256 !== e.sha256) p.push(`${name}: provenance.json sha256 differs from the entry's`);
			if (!pj.release?.url?.startsWith(userAccountPrefix)) p.push(`${name}: provenance.json release.url is not on the user's GitHub account`);
			if (!pj.sourceOffer?.startsWith(userAccountPrefix)) p.push(`${name}: provenance.json sourceOffer is not on the user's GitHub account`);
			if (lic && pj.license?.sha256 !== sha256File(lic)) p.push(`${name}: the licence file's sha256 differs from provenance.json license.sha256`);
		}
	} else p.push(`${name}: unknown class ${JSON.stringify((e as { class: unknown }).class)}`);
	return p;
};

// `files`: the tree's files relative to `root` (git ls-files for the repository). `userPublished`: the literal set the test holds.
export const redistributionProblems = (root: string, files: string[], allow: AllowList, userPublished: Set<string>): string[] => {
	const hits = scanFiles(root, files);
	const listed = new Map(allow.entries.map(e => [e.path, e]));
	const problems: string[] = [];
	for (const hit of hits) if (!listed.has(hit.path)) problems.push(`${hit.path}: a plugin archive (${hit.reasons.join(', ')}) that is not allow-listed`);
	for (const e of allow.entries) {
		if (!hits.some(h => h.path === e.path)) problems.push(`allow-list entry ${e.path}: not a plugin archive in the tree (stale entry)`);
		problems.push(...evidenceProblems(root, e, userPublished));
	}
	const published = allow.entries.filter(e => e.class === 'user-published').map(e => e.path).sort();
	const expected = [...userPublished].sort();
	if (published.join('\n') !== expected.join('\n')) problems.push(`the user-published class is ${JSON.stringify(published)}, not the decided set ${JSON.stringify(expected)}`);
	return problems;
};

// ---- M2-AC28-R03: no workflow uploads a plugin archive (CC-JPL) ----
interface Step { uses?: unknown; with?: { path?: unknown } }
export const uploadStepProblems = (files: { name: string; text: string }[]): { steps: number; problems: string[] } => {
	let steps = 0;
	const problems: string[] = [];
	for (const f of files) {
		const doc = parse(f.text) as { jobs?: Record<string, { steps?: Step[] }>; runs?: { steps?: Step[] } } | null;
		const all: Step[] = [...Object.values(doc?.jobs ?? {}).flatMap(j => j?.steps ?? []), ...(doc?.runs?.steps ?? [])];
		all.forEach((s, i) => {
			if (typeof s?.uses !== 'string' || !s.uses.startsWith('actions/upload-artifact@')) return;
			steps++;
			const lines = String(s.with?.path ?? '').split('\n').map(l => l.trim()).filter(l => l !== '');
			const where = `${f.name} step ${i + 1}`;
			if (!lines.includes('!**/*.jpl')) problems.push(`${where}: its path has no line !**/*.jpl`);
			for (const l of lines) {
				if (!l.startsWith('!') && /\.jpl\b/i.test(l)) problems.push(`${where}: uploads ${l}`);
				if (/runner\.temp/.test(l) && /plugins?/i.test(l)) problems.push(`${where}: uploads a temp plugin dir ${l}`);
			}
		});
	}
	return { steps, problems };
};
