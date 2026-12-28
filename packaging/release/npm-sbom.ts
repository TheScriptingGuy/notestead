// `corepack yarn release:npm-sbom <tgz> --out <spdx.json>` (M5-S3 seam R8; M5-AC6; ADR-0006 R-M5-S3 R8): the SPDX 2.3 SBOM of the packed
// npm tarball: the tarball is unpacked into a scratch directory, its production dependencies are installed there with npm (scripts off,
// an empty user config and a cache of its own), and `npm sbom --sbom-format spdx --omit dev` describes notestead-mcp at the packed
// version with every installed npm package by purl. The release then runs `check:image sbom <spdx.json> --workspace notestead-mcp`
// (the M5-AC5 closure rule against yarn.lock) before it publishes.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { productionClosure } from '../checks/image-sbom.ts';
import { Usage, one, parseArgs, run } from './common.ts';

const sh = (cmd: string, args: string[], cwd: string, env: NodeJS.ProcessEnv): string => {
	const r = spawnSync(cmd, args, { cwd, env, encoding: 'utf8', timeout: 10 * 60_000, killSignal: 'SIGKILL', maxBuffer: 256 * 1024 * 1024 });
	if (r.status !== 0) throw new Error(`${cmd} ${args.join(' ')} exited ${r.status}: ${`${r.stdout}\n${r.stderr}`.trim().split('\n').slice(-12).join('\n')}`);
	return r.stdout;
};

run('release:npm-sbom', () => {
	const p = parseArgs(process.argv.slice(2), ['--out']);
	if (p.positional.length !== 1) throw new Usage('give exactly one npm tarball');
	const tgz = resolve(p.positional[0]);
	const out = resolve(one(p, '--out') as string);
	if (!existsSync(tgz)) throw new Usage(`${tgz} does not exist`);
	const work = mkdtempSync(join(tmpdir(), 'nst-npm-sbom-'));
	try {
		const userconfig = join(work, 'npmrc');
		writeFileSync(userconfig, '');
		const env: NodeJS.ProcessEnv = {
			PATH: process.env.PATH, HOME: work, npm_config_userconfig: userconfig, npm_config_cache: join(work, 'npm-cache'),
			npm_config_update_notifier: 'false', npm_config_fund: 'false', npm_config_audit: 'false', npm_config_loglevel: 'error',
		};
		sh('tar', ['-xzf', tgz, '-C', work], work, env);
		const pkg = join(work, 'package');
		if (!existsSync(join(pkg, 'package.json'))) throw new Usage(`${tgz} has no package/package.json: it is not an npm tarball`);
		// The tarball's own dependencies are pinned, their transitive ones are ranges: a fresh install resolves whatever is newest today.
		// What we test and ship is yarn.lock's closure, so each name that has one version in that closure (both arches) is pinned to it.
		const manifest = JSON.parse(readFileSync(join(pkg, 'package.json'), 'utf8')) as { name: string; dependencies?: Record<string, string>; overrides?: Record<string, string> };
		const versions = new Map<string, Set<string>>();
		for (const cpu of ['x64', 'arm64'] as const) for (const c of productionClosure(manifest.name, cpu)) versions.set(c.name, (versions.get(c.name) ?? new Set()).add(c.version));
		const overrides: Record<string, string> = {};
		for (const [name, set] of [...versions].sort()) if (set.size === 1 && !(name in (manifest.dependencies ?? {})) && name !== manifest.name) overrides[name] = [...set][0];
		writeFileSync(join(pkg, 'package.json'), `${JSON.stringify({ ...manifest, overrides: { ...manifest.overrides, ...overrides } }, null, 2)}\n`);
		sh('npm', ['install', '--omit=dev', '--ignore-scripts', '--no-package-lock'], pkg, env);
		const doc = sh('npm', ['sbom', '--sbom-format', 'spdx', '--omit', 'dev'], pkg, env);
		const parsed = JSON.parse(doc) as { spdxVersion?: string };
		if (parsed.spdxVersion !== 'SPDX-2.3') throw new Error(`npm sbom wrote ${JSON.stringify(parsed.spdxVersion)}, not SPDX-2.3`);
		mkdirSync(dirname(out), { recursive: true });
		const tmp = `${out}.tmp`;
		writeFileSync(tmp, doc);
		renameSync(tmp, out);
		return `release:npm-sbom: wrote ${out}`;
	} finally {
		rmSync(work, { recursive: true, force: true });
	}
});
