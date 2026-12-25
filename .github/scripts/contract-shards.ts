// The contract layer's shard map (M4-CI1; ADR-0007 A7; docs/test-plans/M4-CI1.md §Seams S1, S2).
// Usage (each command also takes [--root <dir>]; the default root is the repository, the map is <root>/.github/contract-shards.json):
//   node .github/scripts/contract-shards.ts check               every contract file is in exactly one shard; exit 1 and the problems otherwise
//   node .github/scripts/contract-shards.ts files <shard>       the shard's files, one per line (for `jest --runTestsByPath`)
//   node .github/scripts/contract-shards.ts results --dir <d>   every expected result artifact is in the download tree <d>, with its result
// Node's type stripping runs it: erasable syntax only.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

export interface Shard { name: string; paths: string[] }
export interface ShardMap { runners: string[]; shards: Shard[] }

const posix = (p: string): string => p.split(sep).join('/');
const contractRoot = 'tests/contract/';

// Every *.test.ts below <root>/tests/contract/ (jest.contract.config.js's testMatch), as sorted POSIX paths relative to root.
export const contractFiles = (root: string): string[] => {
	const out: string[] = [];
	const walk = (dir: string): void => {
		if (!existsSync(dir)) return;
		for (const e of readdirSync(dir, { withFileTypes: true })) {
			if (e.name === 'node_modules') continue;
			const full = join(dir, e.name);
			if (e.isDirectory()) walk(full);
			else if (e.name.endsWith('.test.ts')) out.push(posix(relative(root, full)));
		}
	};
	walk(join(root, contractRoot));
	return out.sort();
};

export const loadShardMap = (file: string): ShardMap => {
	const bad = (why: string): Error => new Error(`${file}: ${why}`);
	let doc: unknown;
	try {
		doc = JSON.parse(readFileSync(file, 'utf8'));
	} catch (error) {
		throw bad(`cannot read the shard map (${(error as Error).message})`);
	}
	const d = doc as { runners?: unknown; shards?: unknown };
	const strings = (v: unknown): v is string[] => Array.isArray(v) && v.every(x => typeof x === 'string');
	if (!d || !strings(d.runners) || d.runners.length === 0) throw bad('"runners" must be a non-empty array of strings');
	if (!Array.isArray(d.shards)) throw bad('"shards" must be an array');
	for (const s of d.shards as { name?: unknown; paths?: unknown }[]) {
		if (!s || typeof s.name !== 'string' || !/^[a-z0-9-]+$/.test(s.name)) throw bad('every shard needs a "name" of [a-z0-9-]+');
		if (!strings(s.paths)) throw bad(`shard ${s.name}: "paths" must be an array of strings`);
	}
	return doc as ShardMap;
};

const validEntry = (e: string): boolean => e.startsWith(contractRoot) && (e.endsWith('/') ? e.length > contractRoot.length : e.endsWith('.test.ts'));
const covers = (entry: string, file: string): boolean => (entry.endsWith('/') ? file.startsWith(entry) : file === entry);

export const shardProblems = (files: string[], map: ShardMap): string[] => {
	const problems: string[] = [];
	if (map.shards.length < 2) problems.push(`fewer than two shards: ${map.shards.length}`);
	const seen = new Set<string>();
	for (const s of map.shards) {
		if (seen.has(s.name)) problems.push(`duplicate shard name: ${s.name}`);
		seen.add(s.name);
	}
	const owners = new Map<string, string[]>(files.map(f => [f, []]));
	for (const s of map.shards) {
		const hits = new Set<string>();
		for (const entry of s.paths) {
			if (!validEntry(entry)) {
				problems.push(`invalid entry (a directory ending in / or a .test.ts file under tests/contract/): ${s.name}: ${entry}`);
				continue;
			}
			const hit = files.filter(f => covers(entry, f));
			if (hit.length === 0) problems.push(`entry matches no contract file: ${s.name}: ${entry}`);
			hit.forEach(f => hits.add(f));
		}
		for (const f of hits) owners.get(f)?.push(s.name);
		if (hits.size === 0) problems.push(`shard has no files: ${s.name}`);
	}
	for (const [f, o] of owners) {
		if (o.length === 0) problems.push(`in no shard: ${f}`);
		else if (o.length > 1) problems.push(`in more than one shard (${o.join(', ')}): ${f}`);
	}
	return problems;
};

export const shardFiles = (files: string[], map: ShardMap, name: string): string[] => {
	const shard = map.shards.find(s => s.name === name);
	if (!shard) throw new Error(`no shard named ${name} (known: ${map.shards.map(s => s.name).join(', ')})`);
	return files.filter(f => shard.paths.some(e => covers(e, f))).sort();
};

export const expectedArtifacts = (map: ShardMap): string[] => [
	...map.shards.flatMap(s => map.runners.map(r => `test-results-contract-${s.name}-${r}`)),
	...map.runners.map(r => `test-results-e2e-${r}`),
];

const filesBelow = (dir: string): string[] =>
	readdirSync(dir, { withFileTypes: true }).flatMap(e => (e.isDirectory() ? filesBelow(join(dir, e.name)).map(f => `${e.name}/${f}`) : [e.name]));
const endsWithPath = (rel: string, tail: string): boolean => rel === tail || rel.endsWith(`/${tail}`);

// The download tree of actions/download-artifact (no name, no merge-multiple): one directory per artifact.
export const resultProblems = (dir: string, map: ShardMap): string[] => {
	const problems: string[] = [];
	const present = existsSync(dir) ? readdirSync(dir, { withFileTypes: true }).filter(e => e.isDirectory() && e.name.startsWith('test-results-')).map(e => e.name) : [];
	const expected = expectedArtifacts(map);
	for (const name of expected) {
		if (!present.includes(name)) {
			problems.push(`missing result artifact: ${name}`);
			continue;
		}
		const files = filesBelow(join(dir, name));
		if (name.startsWith('test-results-e2e-')) {
			const ok = files.some(f => endsWithPath(f, 'e2e/junit.xml') && readFileSync(join(dir, name, f), 'utf8').includes('<testsuite'));
			if (!ok) problems.push(`no e2e/junit.xml with a <testsuite> in artifact: ${name}`);
		} else {
			const ok = files.some(f => {
				if (!endsWithPath(f, 'contract/jest-results.json')) return false;
				try {
					return Number((JSON.parse(readFileSync(join(dir, name, f), 'utf8')) as { numTotalTests?: unknown }).numTotalTests) >= 1;
				} catch {
					return false;
				}
			});
			if (!ok) problems.push(`no contract/jest-results.json with at least one test in artifact: ${name}`);
		}
	}
	for (const name of present) if (!expected.includes(name)) problems.push(`unexpected result artifact: ${name}`);
	return problems;
};

const main = (argv: string[]): number => {
	const args = [...argv];
	const take = (flag: string): string | undefined => {
		const i = args.indexOf(flag);
		if (i < 0) return undefined;
		const [, value] = args.splice(i, 2);
		return value;
	};
	const root = resolve(take('--root') ?? join(dirname(fileURLToPath(import.meta.url)), '..', '..'));
	const dirArg = take('--dir');
	const [command, name] = args;
	try {
		const map = loadShardMap(join(root, '.github', 'contract-shards.json'));
		if (command === 'check') {
			const problems = shardProblems(contractFiles(root), map);
			problems.forEach(p => process.stdout.write(`${p}\n`));
			return problems.length === 0 ? 0 : 1;
		}
		if (command === 'files' && name) {
			shardFiles(contractFiles(root), map, name).forEach(f => process.stdout.write(`${f}\n`));
			return 0;
		}
		if (command === 'results' && dirArg) {
			const problems = resultProblems(resolve(dirArg), map);
			problems.forEach(p => process.stdout.write(`${p}\n`));
			return problems.length === 0 ? 0 : 1;
		}
	} catch (error) {
		console.error((error as Error).message);
		return 1;
	}
	console.error('usage: node .github/scripts/contract-shards.ts check | files <shard> | results --dir <dir>   [--root <dir>]');
	return 1;
};

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exitCode = main(process.argv.slice(2));
