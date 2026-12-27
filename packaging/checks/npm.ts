// Rule (f) for the npm tarball (M5-S1; ADR-0006 R-M5-S7 §8): the tarball is installed with npm into an empty directory (no workspace, no
// yarn project), and the installed bin must run `--help` and `--version` with Node's type stripping off, loading no TypeScript source.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { setTimeout as sleep } from 'node:timers/promises';
import type { Findings } from './common.ts';

const noStripTypes = '--no-experimental-strip-types';
const typeScript = /\.(?:ts|mts|cts|tsx)$/;
const declaration = /\.d\.(?:ts|mts|cts)$/;
export const isTypeScriptSource = (path: string): boolean => typeScript.test(path) && !declaration.test(path);
const recorder = resolve(dirname(fileURLToPath(import.meta.url)), 'load-recorder.mjs');
const transient = /\b(?:ETIMEDOUT|ECONNRESET|ECONNREFUSED|EAI_AGAIN|ENOTFOUND|ENETUNREACH|EPIPE|E50[0-9]|E429|socket hang up|network)\b/i;

const tail = (text: string, lines = 6): string => text.split('\n').filter(l => l.trim() !== '' && !/^\s+at /.test(l)).slice(-lines).join(' | ');

export interface Manifest {
	name?: string;
	version?: string;
	description?: string;
	bin?: string | Record<string, string>;
	dependencies?: Record<string, string>;
	optionalDependencies?: Record<string, string>;
	peerDependencies?: Record<string, string>;
}

export const binEntries = (manifest: Manifest): [string, string][] => {
	const unscoped = (manifest.name ?? '').replace(/^@[^/]+\//, '');
	if (typeof manifest.bin === 'string') return [[unscoped, manifest.bin]];
	return Object.entries(manifest.bin ?? {});
};

export const installAndRun = async (tarball: string, manifest: Manifest, findings: Findings): Promise<void> => {
	const bins = binEntries(manifest);
	if (bins.length === 0) {
		findings.ac1('f', 'the manifest has no bin to run');
		return;
	}
	for (const [name, path] of bins) {
		if (isTypeScriptSource(path)) findings.ac1('f', `bin ${name} is TypeScript source (${path}); it must be JavaScript built from the sources`);
	}
	if (bins.some(([, path]) => isTypeScriptSource(path))) return;
	const root = mkdtempSync(join(tmpdir(), 'nst-gate-npm-'));
	try {
		const userconfig = join(root, 'npmrc');
		writeFileSync(userconfig, '');
		const work = join(root, 'empty');
		mkdirSync(work);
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
		const hasDependencies = Object.keys({ ...manifest.dependencies, ...manifest.optionalDependencies }).length > 0;
		const args = ['install', resolve(tarball), '--omit=dev', '--ignore-scripts', '--no-package-lock', '--no-save', ...(hasDependencies ? [] : ['--offline'])];
		let installed = false;
		let last = '';
		for (let attempt = 1; attempt <= 3 && !installed; attempt++) {
			const r = spawnSync('npm', args, { cwd: work, env, encoding: 'utf8', timeout: 10 * 60_000, killSignal: 'SIGKILL' });
			if (r.status === 0) {
				installed = true;
				break;
			}
			last = tail(`${r.stdout}\n${r.stderr}`);
			if (hasDependencies && transient.test(last) && attempt < 3) await sleep(attempt * 5_000);
			else break;
		}
		if (!installed) {
			findings.ac1('f', `npm install of the tarball into an empty directory failed: ${last}`);
			return;
		}
		const packageDir = join(work, 'node_modules', ...(manifest.name ?? '').split('/'));
		for (const [name, path] of bins) {
			const bin = join(packageDir, path);
			if (!existsSync(bin)) {
				findings.ac1('f', `bin ${name} names ${path}, which is not in the installed package`);
				continue;
			}
			const first = readFileSync(bin, 'utf8').split('\n')[0];
			if (!/^#!\/usr\/bin\/env node\s*$/.test(first)) findings.ac1('f', `bin ${path} does not start with "#!/usr/bin/env node" (first line ${JSON.stringify(first.slice(0, 60))})`);
			const log = join(root, `load-${name.replace(/\W/g, '_')}.log`);
			const run = (flag: string) => spawnSync(process.execPath, [noStripTypes, '--import', pathToFileURL(recorder).href, bin, flag], {
				cwd: work, env: { PATH: env.PATH, HOME: root, NST_LOAD_LOG: log }, input: '', encoding: 'utf8', timeout: 30_000, killSignal: 'SIGKILL',
			});
			const help = run('--help');
			if (help.status !== 0) findings.ac1('f', `${path} --help exited ${help.status} with ${noStripTypes}: ${tail(`${help.stdout}\n${help.stderr}`)}`);
			else if (help.stdout.trim() === '') findings.ac1('f', `${path} --help printed nothing`);
			const version = run('--version');
			if (version.status !== 0) findings.ac1('f', `${path} --version exited ${version.status} with ${noStripTypes}: ${tail(`${version.stdout}\n${version.stderr}`)}`);
			else if (manifest.version && !version.stdout.includes(manifest.version)) findings.ac1('f', `${path} --version printed ${JSON.stringify(version.stdout.trim().slice(0, 80))}, not the package version ${manifest.version}`);
			const loaded = existsSync(log) ? [...new Set(readFileSync(log, 'utf8').split('\n').filter(l => l.startsWith('file:')).map(l => fileURLToPath(l)))] : [];
			const ts = loaded.filter(isTypeScriptSource).map(p => (p.startsWith(`${work}/`) ? p.slice(work.length + 1) : p));
			if (ts.length > 0) findings.ac1('f', `${path} loads TypeScript source: ${ts.join(', ')}`);
		}
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
};
