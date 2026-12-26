// M5-S7 integration suite (docs/test-plans/M5-S7.md; M5.md M5-AC17; ADR-0006 R-M5 §1/§2 C-P2, C-P3, C-P7 m3; ADR-0004; ADR-0010):
// `npm pack` of packages/mcp, then `npm install` of the tarball into an EMPTY directory (production dependencies from the npm
// registry, install scripts off, an npm cache and user config of the suite's own), then the installed bin with no TypeScript loader.
// The NEG fixtures under tests/fixtures/m5-s7/ go through the same pack, install and check (tests/support/npmPackage.ts), offline.
// No Joplin, no container: the Data API is the stand-in of tests/support/m5s7.ts on 127.0.0.1.
//   pk01 the tarball holds package.json, README.md, LICENSE (the repository's AGPL text, byte for byte) and the bin's file.
//   pk02 the packed manifest: name notestead-mcp, no private, mcpName, license, the exact repository.url, engines.node >= 22, the
//        unofficial notice in the description, files with LICENSE and the README, a JavaScript bin.
//   pk03 the packed manifest's dependencies install from the registry: no workspace:/file:/link: spec, and no dependency on a
//        private workspace package of this repository (data-api-client) unless the tarball bundles it.
//   pk04 THE CHECK passes on the installed package: a JavaScript bin with a node shebang; `node --no-experimental-strip-types
//        <bin> --help` exits 0 naming the bin; so does the npm shim node_modules/.bin/notestead-mcp; no TypeScript module loaded.
//   pk05 the installed bin serves over stdio with no TypeScript loader: initialize, tools/list, tools/call list_notebooks (against
//        the answering stub) succeed, and no module loaded in that session is TypeScript source.
//   sv02 C-P3 not a constant: initialize's serverInfo.version equals the installed package.json's version, and still does after
//        that file's version is changed to a fresh value.
//   to04 C-P7 m3 on the published bin: an unresponsive Data API, NOTESTEAD_DATA_API_TIMEOUT_MS=1500 → isError naming the host,
//        no sooner than the timeout and within it plus slack.
//   nc01 NEG: a fixture package whose bin is a .ts file fails the check (ts-bin, help-run).
//   nc02 NEG: a fixture whose JavaScript bin imports a .ts module fails the check (ts-loaded names it, help-run).
//   nc03 control: a fixture whose bin and modules are JavaScript passes the check (so the check is not always red).
import { afterAll, beforeAll, describe, expect, jest, test } from '@jest/globals';
import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, readdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { findRepoRoot } from '../../support/repoRoot.ts';
import { answerText, binName, expectedLicense, expectedMcpName, expectedRepoUrl, mcpDir, packageName, rawSession, startDataApiStub, testToken, timeoutEnv, unofficialNotice } from '../../support/m5s7.ts';
import type { DataApiStub } from '../../support/m5s7.ts';
import { checkInstalledBin, isRegistrySpec, isTypeScriptSource, npmInstallTarball, npmPack, npmScratch, privateWorkspaceNames, readLoadLog, recordedNodeArgs } from '../../support/npmPackage.ts';
import type { NpmScratch, Packed } from '../../support/npmPackage.ts';

jest.setTimeout(20 * 60_000);

const root = findRepoRoot();
const sessionClient = join(root, 'tests', 'fixtures', 'm5-s7', 'stdio-session.mjs');
const fixtureDir = (name: string): string => join(root, 'tests', 'fixtures', 'm5-s7', name);
const timeoutMs = 1_500;
const slackMs = 6_000;

interface SdkResult {
	ok: boolean;
	serverInfo?: { name?: string; version?: string };
	tools?: string[];
	calls?: { isError?: boolean; content?: { type: string; text?: string }[]; rpcError?: string }[];
	error?: string;
	stderr: string;
}

describe('M5-AC17 notestead-mcp packed, installed into an empty directory, run with no TypeScript loader (integration)', () => {
	let scratch: NpmScratch;
	let packed: Packed | undefined;
	let installDir = '';
	let installed = '';
	let packError: Error | undefined;
	let installError: Error | undefined;
	let stub: DataApiStub | undefined;

	// pk01–pk03 need the tarball only; the other rows need it installed.
	const packedOnly = (): Packed => {
		if (packError || !packed) throw packError ?? new Error('the pack step did not run');
		return packed;
	};
	const ready = (): { packed: Packed; installed: string } => {
		const p = packedOnly();
		if (installError || !installed) throw installError ?? new Error('the install step did not run');
		return { packed: p, installed };
	};
	const installedManifest = (): Record<string, unknown> => JSON.parse(readFileSync(join(ready().installed, 'package.json'), 'utf8')) as Record<string, unknown>;
	const installedBin = (): string => {
		const bin = (installedManifest().bin as Record<string, string> | undefined)?.[binName];
		if (!bin) throw new Error(`the installed manifest has no bin "${binName}"`);
		return join(ready().installed, bin);
	};
	const sdk = (args: string[], env: Record<string, string>, calls: { name: string; arguments?: Record<string, unknown> }[] = []): SdkResult => {
		const r = spawnSync(process.execPath, [sessionClient], {
			cwd: root, encoding: 'utf8', timeout: 120_000, killSignal: 'SIGKILL',
			input: JSON.stringify({ command: process.execPath, args, env: { PATH: scratch.env.PATH, HOME: scratch.root, ...env }, cwd: installDir, calls }),
		});
		const line = r.stdout.split('\n').filter(l => l.startsWith('RESULT ')).pop();
		if (r.status !== 0 || !line) throw new Error(`the stdio session client exited ${r.status} (signal ${r.signal}): ${r.stderr.split(testToken).join('<token>').slice(-1500)}`);
		return JSON.parse(line.slice('RESULT '.length)) as SdkResult;
	};

	beforeAll(async () => {
		scratch = npmScratch('m5s7');
		const asError = (error: unknown): Error => (error instanceof Error ? error : new Error(String(error)));
		try {
			packed = npmPack(mcpDir(), scratch, 'mcp');
		} catch (error) {
			packError = asError(error);
			return;
		}
		// Installed under the name the tarball carries, so the later rows judge the package's contents; pk02 judges the name.
		try {
			installDir = scratch.dir('mcp-install');
			installed = await npmInstallTarball(packed.tarball, installDir, scratch, { packageName: String(packed.manifest.name) });
		} catch (error) {
			installError = asError(error);
		}
	});

	afterAll(async () => {
		await stub?.close();
		scratch?.remove();
	});

	test('pk01 the tarball holds package.json, README.md, LICENSE (the repository\'s AGPL text) and the bin\'s file', () => {
		const p = packedOnly();
		const bin = (p.manifest.bin as Record<string, string> | undefined)?.[binName]?.replace(/^\.\//, '');
		expect({ manifest: p.files.includes('package.json'), readme: p.files.includes('README.md'), license: p.files.includes('LICENSE'), bin: bin !== undefined && p.files.includes(bin) })
			.toEqual({ manifest: true, readme: true, license: true, bin: true });
		expect(readFileSync(join(p.extracted, 'LICENSE')).equals(readFileSync(join(root, 'LICENSE')))).toBe(true);
	});

	test('pk02 the packed manifest has the publishing fields of M5-AC17', () => {
		const m = packedOnly().manifest;
		const repo = m.repository as { type?: unknown; url?: unknown } | undefined;
		const files = Array.isArray(m.files) ? (m.files as unknown[]).map(String) : [];
		const bin = String((m.bin as Record<string, unknown> | undefined)?.[binName] ?? '');
		const description = String(m.description ?? '');
		expect({
			name: m.name, private: Object.hasOwn(m, 'private'), mcpName: m.mcpName, license: m.license,
			repository: { type: repo?.type, url: repo?.url },
			enginesNode: /^>=\s*22(?:\.\d+){0,2}$/.test(String((m.engines as { node?: unknown } | undefined)?.node ?? '').trim()),
			notice: unofficialNotice.every(p => p.test(description)),
			files: { license: files.includes('LICENSE'), readme: files.some(f => /^README(?:\.md)?$/.test(f)) },
			binIsJavaScript: /\.(?:js|mjs|cjs)$/.test(bin) && !isTypeScriptSource(bin),
		}).toEqual({
			name: packageName, private: false, mcpName: expectedMcpName, license: expectedLicense,
			repository: { type: 'git', url: expectedRepoUrl },
			enginesNode: true, notice: true, files: { license: true, readme: true }, binIsJavaScript: true,
		});
	});

	test('pk03 every dependency installs from the registry; none is a private workspace package unless bundled', () => {
		const m = packedOnly().manifest;
		const deps = { ...(m.dependencies as Record<string, string> | undefined ?? {}), ...(m.optionalDependencies as Record<string, string> | undefined ?? {}) };
		const bundled = new Set(((m.bundleDependencies ?? m.bundledDependencies) as string[] | undefined) ?? []);
		const privateNames = privateWorkspaceNames(root);
		// the control: the rule knows the private workspace packages it guards against
		expect(privateNames).toEqual(expect.arrayContaining(['data-api-client']));
		const bad = Object.entries(deps).flatMap(([name, spec]) => {
			if (bundled.has(name)) return packedOnly().files.some(f => f.startsWith(`node_modules/${name}/`)) ? [] : [`${name}: listed in bundleDependencies but not in the tarball`];
			if (!isRegistrySpec(spec)) return [`${name}@${spec}: not a registry version`];
			if (privateNames.includes(name)) return [`${name}@${spec}: a private workspace package of this repository; npm would fetch an unrelated package of that name, or fail`];
			return [];
		});
		expect(bad).toEqual([]);
	});

	test('pk04 THE CHECK passes on the installed notestead-mcp: JavaScript bin, --help with no TypeScript loader, the npm shim, no .ts loaded', () => {
		const { installed: dir } = ready();
		const check = checkInstalledBin(installDir, dir, binName, scratch);
		expect(check.failures).toEqual([]);
		expect(check.loaded.length).toBeGreaterThan(0);
	});

	test('pk05 the installed bin serves initialize, tools/list and a tool call over stdio with no TypeScript loader; nothing it loads is .ts', async () => {
		stub = await startDataApiStub('answer');
		const log = join(scratch.dir('load-logs'), 'pk05.log');
		try {
			const r = sdk(recordedNodeArgs(installedBin()), { NOTESTEAD_DATA_API_URL: stub.url, NOTESTEAD_DATA_API_TOKEN: testToken, NST_LOAD_LOG: log }, [{ name: 'list_notebooks' }]);
			const loaded = readLoadLog(log);
			expect({ ok: r.ok, error: r.error, name: r.serverInfo?.name, listsTools: (r.tools ?? []).includes('list_notebooks'), call: r.calls?.[0]?.isError })
				.toEqual({ ok: true, error: undefined, name: binName, listsTools: true, call: false });
			expect({ loadedSome: loaded.length > 0, typescript: loaded.filter(isTypeScriptSource) }).toEqual({ loadedSome: true, typescript: [] });
			expect(r.stderr.includes(testToken)).toBe(false);
		} finally {
			await stub.close();
			stub = undefined;
		}
	});

	test('sv02 serverInfo.version follows the installed package.json\'s version, not a constant', async () => {
		stub = await startDataApiStub('answer');
		const manifestPath = join(ready().installed, 'package.json');
		const original = readFileSync(manifestPath, 'utf8');
		try {
			const env = { NOTESTEAD_DATA_API_URL: stub.url, NOTESTEAD_DATA_API_TOKEN: testToken };
			const before = sdk(recordedNodeArgs(installedBin()), env);
			const fresh = `${String((JSON.parse(original) as { version: string }).version).replace(/-.*$/, '')}-nst.${Date.now().toString(36)}`;
			writeFileSync(manifestPath, JSON.stringify({ ...(JSON.parse(original) as Record<string, unknown>), version: fresh }, null, 2));
			const after = sdk(recordedNodeArgs(installedBin()), env);
			expect([before.serverInfo?.version, after.serverInfo?.version]).toEqual([(JSON.parse(original) as { version: string }).version, fresh]);
		} finally {
			writeFileSync(manifestPath, original);
			await stub.close();
			stub = undefined;
		}
	});

	test('to04 NEG on the published bin: an unresponsive Data API → isError naming the host within the timeout, not a hang', async () => {
		stub = await startDataApiStub('hang');
		const s = await rawSession(process.execPath, recordedNodeArgs(installedBin()), { PATH: scratch.env.PATH, HOME: scratch.root, NOTESTEAD_DATA_API_URL: stub.url, NOTESTEAD_DATA_API_TOKEN: testToken, [timeoutEnv]: String(timeoutMs), NST_LOAD_LOG: join(scratch.dir('load-logs'), 'to04.log') }, installDir);
		try {
			const a = await s.request('tools/call', { name: 'list_notebooks', arguments: {} }, { waitMs: timeoutMs + slackMs });
			const text = answerText(a);
			expect({ isError: a.result?.isError, namesHost: text.includes(stub.host), notEarly: a.elapsedMs >= timeoutMs * 0.75, withinBound: a.elapsedMs <= timeoutMs + slackMs, token: text.includes(testToken) })
				.toEqual({ isError: true, namesHost: true, notEarly: true, withinBound: true, token: false });
		} finally {
			await s.end();
			await stub.close();
			stub = undefined;
		}
	});

	// The NEG fixtures: the same pack, install (offline: no dependencies) and check. A fixture is copied out of the repository first and
	// its `*.fixture` files lose that suffix (the TypeScript sources are kept as `.ts.fixture`, so the repository's lint and type check
	// never take them for project code).
	const checkFixture = async (name: string): Promise<{ failures: string[]; rules: string[] }> => {
		const copy = join(scratch.dir(`fx-${name}-src`), name);
		cpSync(fixtureDir(name), copy, { recursive: true });
		for (const entry of readdirSync(copy, { recursive: true, encoding: 'utf8' })) if (entry.endsWith('.fixture')) renameSync(join(copy, entry), join(copy, entry.slice(0, -'.fixture'.length)));
		const p = npmPack(copy, scratch, `fx-${name}`);
		const into = scratch.dir(`fx-${name}-install`);
		const dir = await npmInstallTarball(p.tarball, into, scratch, { packageName: String(p.manifest.name), offline: true });
		const check = checkInstalledBin(into, dir, 'nst-m5s7-fixture', scratch);
		return { failures: check.failures, rules: [...new Set(check.failures.map(f => f.split(':')[0]))].sort() };
	};

	test('nc01 NEG: a fixture package whose bin is a .ts file fails the check', async () => {
		const r = await checkFixture('ts-bin');
		expect(r.rules).toEqual(expect.arrayContaining(['help-run', 'ts-bin']));
	});

	test('nc02 NEG: a fixture whose JavaScript bin imports a .ts module fails the check, naming that module', async () => {
		const r = await checkFixture('ts-dep');
		expect({ rules: r.rules.filter(x => x !== 'shim-run'), namesModule: r.failures.some(f => f.startsWith('ts-loaded:') && f.includes('bin/usage.ts')) })
			.toEqual({ rules: ['help-run', 'ts-loaded'], namesModule: true });
	});

	test('nc03 control: a fixture whose bin and modules are JavaScript passes the check', async () => {
		const r = await checkFixture('js-bin');
		expect(r.failures).toEqual([]);
	});

	test('harness control: the scratch npm environment never reads the user\'s npm config or cache', () => {
		expect({ userconfig: scratch.env.npm_config_userconfig.startsWith(scratch.root), cache: scratch.env.npm_config_cache.startsWith(scratch.root), exists: existsSync(scratch.env.npm_config_userconfig) })
			.toEqual({ userconfig: true, cache: true, exists: true });
	});
});
