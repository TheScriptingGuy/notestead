// QA's oracle for ADR-0006 R-M5 §3 (C-P3; M5.md M5-AC5): the production dependency closure of one workspace, as yarn.lock resolves
// it, read through `corepack yarn info --all --recursive --json` (the command the rule names). It is the judge's own computation,
// not the product's check:
//   - start from the workspace's package.json `dependencies` and `optionalDependencies` (never devDependencies), each mapped to the
//     locator yarn resolved it to (the workspace entry's Dependencies list);
//   - a workspace dependency (`workspace:`) recurses into that workspace's own production dependencies, the same way;
//   - a registry package's Dependencies are all followed (a published package's devDependencies are never in the lockfile);
//   - virtual locators (`name@virtual:<hash>#npm:X`) and patches count as the package they instantiate;
//   - a package whose yarn.lock `conditions:` exclude the platform (`os=…`, `cpu=…`) is not installed there (Q5 of the plan).
// The result is the set of `name@version` of registry packages; workspaces themselves are not in it (Q5).
// Shared by Jest (CommonJS through ts-jest): no __dirname, no import.meta.
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { findRepoRoot } from './repoRoot.ts';

const root = findRepoRoot();

interface InfoEntry {
	value: string;
	children: { Version?: string; Dependencies?: { descriptor: string; locator: string }[] };
}

export interface ClosurePackage {
	name: string;
	version: string;
	locator: string;
}

// The package name of a locator or descriptor (`@scope/name@npm:1.0.0` → `@scope/name`).
export const nameOf = (locator: string): string => {
	const at = locator.indexOf('@', locator.startsWith('@') ? 1 : 0);
	return at < 0 ? locator : locator.slice(0, at);
};

// `name@virtual:<hash>#npm:X` → `name@npm:X`; other locators unchanged.
const devirtualize = (locator: string): string => {
	const m = /^(.+?)@virtual:[0-9a-f]+#(.+)$/.exec(locator);
	return m ? `${m[1]}@${m[2]}` : locator;
};

let cachedInfo: Map<string, InfoEntry> | undefined;
export const projectInfo = (): Map<string, InfoEntry> => {
	if (cachedInfo) return cachedInfo;
	const r = spawnSync('corepack', ['yarn', 'info', '--all', '--recursive', '--json'], { cwd: root, encoding: 'utf8', timeout: 180_000, killSignal: 'SIGKILL', maxBuffer: 256 * 1024 * 1024, env: { ...process.env, NO_COLOR: '1' } });
	if (r.status !== 0) throw new Error(`corepack yarn info --all --recursive --json failed (exit ${r.status}): ${(r.stderr ?? '').slice(-2000)}`);
	const map = new Map<string, InfoEntry>();
	for (const line of r.stdout.split('\n')) {
		if (line.trim() === '') continue;
		const e = JSON.parse(line) as InfoEntry;
		map.set(e.value, e);
	}
	cachedInfo = map;
	return map;
};

// yarn.lock's `conditions:` per resolution (`os=linux & cpu=arm64`), for the platform filter.
let cachedConditions: Map<string, string> | undefined;
const lockConditions = (): Map<string, string> => {
	if (cachedConditions) return cachedConditions;
	const map = new Map<string, string>();
	let resolution = '';
	for (const line of readFileSync(join(root, 'yarn.lock'), 'utf8').split('\n')) {
		const r = /^ {2}resolution: "(.+)"$/.exec(line);
		if (r) resolution = r[1];
		const c = /^ {2}conditions: (.+)$/.exec(line);
		if (c && resolution) map.set(resolution, c[1]);
	}
	cachedConditions = map;
	return map;
};

// Whether `conditions` (`os=linux & cpu=arm64`, `os=darwin`, …) allow linux on `cpu`.
const allowed = (conditions: string | undefined, cpu: string): boolean => {
	if (!conditions) return true;
	return conditions.split('&').map(t => t.trim()).every(term => {
		const [key, value] = term.split('=').map(x => x.trim());
		if (key === 'os') return value === 'linux';
		if (key === 'cpu') return value === cpu;
		if (key === 'libc') return value === 'glibc';
		return true;
	});
};

const workspaceManifest = (locator: string): { dependencies?: Record<string, string>; optionalDependencies?: Record<string, string> } => {
	const m = /@workspace:(.+)$/.exec(locator);
	if (!m) throw new Error(`not a workspace locator: ${locator}`);
	return JSON.parse(readFileSync(join(root, m[1] === '.' ? '' : m[1], 'package.json'), 'utf8')) as { dependencies?: Record<string, string>; optionalDependencies?: Record<string, string> };
};

// The production closure of the workspace `workspace` (its package name) for linux on `cpu` (`arm64` or `x64`).
export const productionClosure = (workspace: string, cpu: 'arm64' | 'x64'): ClosurePackage[] => {
	const info = projectInfo();
	const conditions = lockConditions();
	const start = [...info.keys()].find(k => k.startsWith(`${workspace}@workspace:`));
	if (!start) throw new Error(`yarn info has no workspace ${workspace}`);
	const out = new Map<string, ClosurePackage>();
	const seen = new Set<string>();
	const queue: string[] = [start];
	while (queue.length > 0) {
		const locator = devirtualize(queue.shift() as string);
		if (seen.has(locator)) continue;
		seen.add(locator);
		const entry = info.get(locator);
		if (!entry) throw new Error(`yarn info has no entry for ${locator}`);
		let deps = entry.children.Dependencies ?? [];
		if (locator.includes('@workspace:')) {
			const manifest = workspaceManifest(locator);
			const prod = new Set([...Object.keys(manifest.dependencies ?? {}), ...Object.keys(manifest.optionalDependencies ?? {})]);
			deps = deps.filter(d => prod.has(nameOf(d.descriptor)));
		} else {
			if (!allowed(conditions.get(locator), cpu)) continue;
			out.set(locator, { name: nameOf(locator), version: entry.children.Version ?? '', locator });
		}
		for (const d of deps) queue.push(d.locator);
	}
	return [...out.values()].sort((a, b) => (a.locator < b.locator ? -1 : 1));
};

export const key = (p: { name: string; version: string }): string => `${p.name}@${p.version}`;
