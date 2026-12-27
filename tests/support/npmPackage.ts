// M5-S7 (docs/test-plans/M5-S7.md; M5.md M5-AC17, ADR-0006 R-M5 §1 C-P2): pack a package directory with `npm pack`, install the
// tarball into an empty directory with npm, and check that the installed bin runs with **no TypeScript loader**. The same check runs on
// packages/mcp (pk04/pk05) and on the NEG fixtures under tests/fixtures/m5-s7/ (nc01–nc03), so the NEG proves the check, not a copy.
// Shared by Jest (CommonJS through ts-jest): no __dirname, no import.meta.
//   - npm runs with an empty user config and a cache of its own (never the user's ~/.npmrc or ~/.npm), install scripts off.
//   - "No TypeScript loader": Node runs with `--no-experimental-strip-types` (Node >= 22.18 strips types by default outside
//     node_modules), and a resolve hook (tests/fixtures/m5-s7/load-recorder.mjs) records every file the bin loads, so a `.ts` module
//     the bin needs is named even when its failure would be hidden.
import { spawnSync } from 'node:child_process';
import type { SpawnSyncReturns } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, isAbsolute, join, relative } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { retryWithBackoff } from './poll.ts';
import { findRepoRoot } from './repoRoot.ts';

// The flag that turns Node's built-in type stripping off: the bin must run without it (C-P2).
export const noTypeStripping = '--no-experimental-strip-types';
const tsExtension = /\.(?:ts|mts|cts|tsx)$/;
const declarationFile = /\.d\.(?:ts|mts|cts)$/;
export const isTypeScriptSource = (path: string): boolean => tsExtension.test(path) && !declarationFile.test(path);

export const loadRecorder = (): string => join(findRepoRoot(), 'tests', 'fixtures', 'm5-s7', 'load-recorder.mjs');

// A scratch area of one suite: an npm cache, an empty user config, and the directories the suite makes. `remove()` at teardown.
export interface NpmScratch {
	root: string;
	env: Record<string, string>;
	dir: (name: string) => string;
	remove: () => void;
}

export const npmScratch = (label: string): NpmScratch => {
	const root = mkdtempSync(join(tmpdir(), `nst-${label}-`));
	const userconfig = join(root, 'npmrc');
	writeFileSync(userconfig, '');
	const env: Record<string, string> = {
		PATH: `${dirname(process.execPath)}:${process.env.PATH ?? '/usr/bin:/bin'}`,
		HOME: root,
		npm_config_userconfig: userconfig,
		npm_config_cache: join(root, 'npm-cache'),
		npm_config_update_notifier: 'false',
		npm_config_fund: 'false',
		npm_config_audit: 'false',
		npm_config_loglevel: 'warn',
	};
	return {
		root, env,
		dir: name => {
			const d = join(root, name);
			mkdirSync(d, { recursive: true });
			return d;
		},
		remove: () => rmSync(root, { recursive: true, force: true }),
	};
};

const tail = (text: string, lines = 15): string => text.split('\n').filter(l => l.trim() !== '').slice(-lines).join('\n');
// Stack frames are dropped: the error line says what broke.
const describeRun = (what: string, r: SpawnSyncReturns<string>): string => `${what} exited ${r.status} (signal ${r.signal ?? 'none'}${r.error ? `, ${r.error.message}` : ''}):\n${tail(`${r.stdout ?? ''}\n${r.stderr ?? ''}`.split('\n').filter(l => !/^\s+at /.test(l)).join('\n'))}`;

export interface Packed {
	tarball: string;
	// Every path in the tarball, without the leading `package/`, sorted.
	files: string[];
	// The tarball extracted (its `package/` directory), to read files from.
	extracted: string;
	manifest: Record<string, unknown>;
}

// The tarball in `dest` (exactly one), listed and extracted.
const openTarball = (dest: string, scratch: NpmScratch, name: string, packer: string): Packed => {
	const tarballs = readdirSync(dest).filter(f => f.endsWith('.tgz'));
	if (tarballs.length !== 1) throw new Error(`${packer} wrote ${tarballs.length} tarballs to ${dest}: ${tarballs.join(', ')}`);
	const tarball = join(dest, tarballs[0]);
	const list = spawnSync('tar', ['-tzf', tarball], { encoding: 'utf8', timeout: 60_000, killSignal: 'SIGKILL' });
	if (list.status !== 0) throw new Error(describeRun('tar -tzf', list));
	const files = list.stdout.split('\n').filter(l => l !== '' && !l.endsWith('/')).map(l => l.replace(/^package\//, '')).sort();
	const into = scratch.dir(`${name}-extracted`);
	const x = spawnSync('tar', ['-xzf', tarball, '-C', into], { encoding: 'utf8', timeout: 60_000, killSignal: 'SIGKILL' });
	if (x.status !== 0) throw new Error(describeRun('tar -xzf', x));
	const extracted = join(into, 'package');
	return { tarball, files, extracted, manifest: JSON.parse(readFileSync(join(extracted, 'package.json'), 'utf8')) as Record<string, unknown> };
};

// `corepack yarn pack` in a workspace of this repository: the release's packer (ADR-0006 R-M5-S7 §6). It runs the workspace's own
// `prepack`/`postpack`, rewrites `workspace:` ranges and applies `publishConfig`. Yarn and corepack use the caller's environment
// (corepack's cache lives under HOME); yarn reads no ~/.npmrc.
export const yarnPack = (workspaceDir: string, scratch: NpmScratch, name: string): Packed => {
	const dest = scratch.dir(`${name}-pack`);
	const r = spawnSync('corepack', ['yarn', 'pack', '--out', join(dest, 'package.tgz')], { cwd: workspaceDir, env: { ...process.env, PATH: scratch.env.PATH }, encoding: 'utf8', timeout: 15 * 60_000, killSignal: 'SIGKILL' });
	if (r.status !== 0) throw new Error(describeRun(`corepack yarn pack in ${relative(findRepoRoot(), workspaceDir) || workspaceDir}`, r));
	return openTarball(dest, scratch, name, 'corepack yarn pack');
};

// `npm pack` of a stand-alone package directory (the NEG fixtures, outside any yarn project), the tarball in a fresh directory.
export const npmPack = (packageDir: string, scratch: NpmScratch, name: string): Packed => {
	const dest = scratch.dir(`${name}-pack`);
	const r = spawnSync('npm', ['pack', '--pack-destination', dest], { cwd: packageDir, env: scratch.env, encoding: 'utf8', timeout: 15 * 60_000, killSignal: 'SIGKILL' });
	if (r.status !== 0) throw new Error(describeRun(`npm pack in ${packageDir}`, r));
	return openTarball(dest, scratch, name, 'npm pack');
};

// A registry failure that is not the package's fault (strategy §6, the C-Q10 precedent): retried with growing waits.
const transientRegistry = /\b(?:ETIMEDOUT|ECONNRESET|ECONNREFUSED|EAI_AGAIN|ENOTFOUND|ENETUNREACH|EPIPE|E50[0-9]|E429|socket hang up|network)\b/i;

// `npm install <tarball>` into the empty directory `into` (production dependencies only, no install scripts). `offline` for a
// fixture package without dependencies (no registry needed). Answers the installed package's directory.
export const npmInstallTarball = async (tarball: string, into: string, scratch: NpmScratch, opts: { packageName: string; offline?: boolean }): Promise<string> => {
	const args = ['install', tarball, '--omit=dev', '--ignore-scripts', '--no-package-lock', '--no-save', ...(opts.offline ? ['--offline'] : [])];
	const outcome = await retryWithBackoff<SpawnSyncReturns<string>>(async () => {
		const r = spawnSync('npm', args, { cwd: into, env: scratch.env, encoding: 'utf8', timeout: 10 * 60_000, killSignal: 'SIGKILL' });
		if (r.status === 0) return { value: r };
		const text = `${r.stdout}\n${r.stderr}`;
		if (!opts.offline && transientRegistry.test(text)) return { retry: describeRun('npm install', r) };
		throw new Error(describeRun(`npm install of ${tarball} into an empty directory`, r));
	}, { delaysMs: [5_000, 20_000] });
	if ('exhausted' in outcome) throw new Error(`npm install failed ${outcome.attempts} times on registry errors; last: ${outcome.exhausted}`);
	const installed = join(into, 'node_modules', ...opts.packageName.split('/'));
	if (!existsSync(join(installed, 'package.json'))) throw new Error(`npm install ran, but ${installed}/package.json does not exist`);
	return installed;
};

export interface BinCheck {
	// Empty when the bin passes. Each entry names the rule it breaks.
	failures: string[];
	// The installed bin's absolute path, when the manifest names one that exists.
	bin?: string;
	// Every file the bin loaded during `--help`, relative to the install directory where it lies inside it.
	loaded: string[];
	helpStdout: string;
}

// The path of bin `binName` in either manifest form npm and yarn accept: `"bin": "<path>"` (the bin is named after the package) or
// `"bin": { "<binName>": "<path>" }`. `corepack yarn install` rewrites a one-entry object named after the package into the string form
// (seen in M5-S7 VERIFY), so a row that judges the bin must read both.
export const binEntry = (manifest: Record<string, unknown>, binName: string): string | undefined => {
	const bin = manifest.bin;
	if (typeof bin === 'string') return manifest.name === binName ? bin : undefined;
	if (bin && typeof bin === 'object') {
		const entry = (bin as Record<string, unknown>)[binName];
		return typeof entry === 'string' ? entry : undefined;
	}
	return undefined;
};

// The files a run under the load recorder resolved (file: URLs only), as absolute paths.
export const readLoadLog = (path: string): string[] => {
	if (!existsSync(path)) return [];
	return [...new Set(readFileSync(path, 'utf8').split('\n').filter(l => l.startsWith('file:')).map(l => fileURLToPath(l)))].sort();
};

// The recorder's Node arguments: no type stripping, the resolve hook, then the script.
export const recordedNodeArgs = (script: string): string[] => [noTypeStripping, '--import', pathToFileURL(loadRecorder()).href, script];

// THE CHECK (M5-AC17 C-P2 and its NEG): the installed package `packageDir` (inside `installDir`/node_modules) has a JavaScript bin
// `binName` with a node shebang; `node --no-experimental-strip-types <bin> --help` exits 0 and prints usage naming the bin; so does the
// npm shim `node_modules/.bin/<binName>` (what `npx` runs) with type stripping off for every node it starts; and no module the bin
// loaded is TypeScript source.
export const checkInstalledBin = (installDir: string, packageDir: string, binName: string, scratch: NpmScratch): BinCheck => {
	const failures: string[] = [];
	const manifest = JSON.parse(readFileSync(join(packageDir, 'package.json'), 'utf8')) as Record<string, unknown>;
	const entry = binEntry(manifest, binName);
	if (!entry) return { failures: [`no-bin: the manifest has no bin "${binName}"`], loaded: [], helpStdout: '' };
	const bin = join(packageDir, entry);
	if (isTypeScriptSource(entry)) failures.push(`ts-bin: bin "${binName}" is TypeScript source (${entry}); it must be JavaScript built from the sources`);
	if (!existsSync(bin)) return { failures: [...failures, `bin-missing: bin "${binName}" names ${entry}, which is not in the installed package`], loaded: [], helpStdout: '' };
	const firstLine = readFileSync(bin, 'utf8').split('\n')[0];
	if (!/^#!\/usr\/bin\/env node\s*$/.test(firstLine)) failures.push(`shebang: bin "${binName}" does not start with "#!/usr/bin/env node" (first line: ${JSON.stringify(firstLine.slice(0, 80))})`);
	// A minimal environment: nothing that could configure the bin, so --help alone decides the outcome.
	const env = { PATH: scratch.env.PATH, HOME: scratch.root };
	const log = join(scratch.dir('load-logs'), `${binName}-${Date.now()}-${Math.random().toString(36).slice(2)}.log`);
	const help = spawnSync(process.execPath, [...recordedNodeArgs(bin), '--help'], { cwd: installDir, env: { ...env, NST_LOAD_LOG: log }, input: '', encoding: 'utf8', timeout: 30_000, killSignal: 'SIGKILL' });
	if (help.status !== 0) failures.push(`help-run: ${describeRun(`node ${noTypeStripping} ${relative(installDir, bin)} --help`, help)}`);
	else if (!help.stdout.includes(binName)) failures.push(`help-text: --help exited 0 but its stdout does not name "${binName}": ${JSON.stringify(help.stdout.slice(0, 300))}`);
	const loadedAbs = readLoadLog(log);
	const loaded = loadedAbs.map(p => (p.startsWith(installDir) ? relative(installDir, p) : p));
	const tsLoaded = loaded.filter(isTypeScriptSource);
	if (tsLoaded.length > 0) failures.push(`ts-loaded: the bin loaded TypeScript source: ${tsLoaded.join(', ')}`);
	if (help.status === 0 && loadedAbs.length === 0) failures.push('load-log: the load recorder saw no module (the harness is broken)');
	const shim = join(installDir, 'node_modules', '.bin', binName);
	if (!existsSync(shim)) failures.push(`shim-missing: npm made no node_modules/.bin/${binName}`);
	else {
		const viaShim = spawnSync(shim, ['--help'], { cwd: installDir, env: { ...env, NODE_OPTIONS: noTypeStripping }, input: '', encoding: 'utf8', timeout: 30_000, killSignal: 'SIGKILL' });
		if (viaShim.status !== 0) failures.push(`shim-run: ${describeRun(`node_modules/.bin/${binName} --help (NODE_OPTIONS=${noTypeStripping})`, viaShim)}`);
	}
	return { failures, bin, loaded, helpStdout: help.stdout };
};

// Every workspace manifest of this repository (packages/*/package.json), with its directory name.
export const workspaceManifests = (root: string = findRepoRoot()): { dir: string; manifest: Record<string, unknown> }[] => {
	const dir = join(root, 'packages');
	return readdirSync(dir).filter(d => existsSync(join(dir, d, 'package.json'))).sort().map(d => ({ dir: d, manifest: JSON.parse(readFileSync(join(dir, d, 'package.json'), 'utf8')) as Record<string, unknown> }));
};

// The names of this repository's workspace packages (ADR-0006 R-M5-S7 §4: none may be a registry dependency of a published tarball).
export const workspaceNames = (root: string = findRepoRoot()): string[] =>
	workspaceManifests(root).map(w => w.manifest.name).filter((n): n is string => typeof n === 'string').sort();

// Every string in a manifest (any field, any depth) that is a path to TypeScript source, with where it was found.
export const typeScriptPathsIn = (value: unknown, at = ''): string[] => {
	if (typeof value === 'string') return /^\S+$/.test(value) && isTypeScriptSource(value) ? [`${at}: ${value}`] : [];
	if (Array.isArray(value)) return value.flatMap((v, i) => typeScriptPathsIn(v, `${at}[${i}]`));
	if (value && typeof value === 'object') return Object.entries(value).flatMap(([k, v]) => typeScriptPathsIn(v, at ? `${at}.${k}` : k));
	return [];
};

// A dependency range a registry install can resolve: no workspace:, file:, link:, portal:, git or URL spec, no absolute path.
export const isRegistrySpec = (spec: string): boolean => !/^(?:workspace:|file:|link:|portal:|patch:|git\+|git:|github:|https?:)/.test(spec) && !isAbsolute(spec) && !spec.startsWith('.');
