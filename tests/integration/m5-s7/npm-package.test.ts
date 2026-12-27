// M5-S7 integration suite (docs/test-plans/M5-S7.md; M5.md M5-AC17; ADR-0006 R-M5 §1/§2 C-P2, C-P3, C-P7 m3; ADR-0004; ADR-0010):
// `corepack yarn pack` of packages/mcp (the release's packer, R-M5-S7 §6), then `npm install` of the tarball into an EMPTY directory (production dependencies from the npm
// registry, install scripts off, an npm cache and user config of the suite's own), then the installed bin with no TypeScript loader.
// The NEG fixtures under tests/fixtures/m5-s7/ are stand-alone packages outside any yarn project, so they are packed with `npm pack`;
// they go through the same empty-directory install (offline) and THE SAME CHECK (tests/support/npmPackage.ts).
// No Joplin, no container: the Data API is the stand-in of tests/support/m5s7.ts on 127.0.0.1.
//   pk01 the tarball holds package.json, README.md, LICENSE (the repository's AGPL text, byte for byte) and the bin's file.
//   pk02 the packed manifest: name notestead-mcp, no private, mcpName io.github.TheScriptingGuy/notestead, license, the exact
//        repository object (R-M5-S7 §2), engines.node >= 22, the unofficial notice, files with LICENSE and the README, bin
//        dist/notestead-mcp.js.
//   pk03 the packed manifest's dependencies, optionalDependencies and peerDependencies install from the registry: no
//        workspace:/file:/link: spec, no workspace of ours (F1; M5-AC1 (g)); @modelcontextprotocol/sdk and entities are there,
//        exactly pinned (R-M5-S7 §4).
//   pk04 THE CHECK passes on the installed package: a JavaScript bin with a node shebang; `node --no-experimental-strip-types
//        <bin> --help` exits 0 naming the bin; so does the npm shim node_modules/.bin/notestead-mcp; no TypeScript module loaded.
//   pk05 the installed bin serves over stdio with no TypeScript loader: initialize, tools/list, tools/call list_notebooks (against
//        the answering stub) succeed, and no module loaded in that session is TypeScript source.
//   sv02 C-P3 not a constant: initialize's serverInfo.version equals the installed package.json's version, and still does after
//        that file's version is changed to a fresh value.
//   pk06 the installed bin's `--version` with no TypeScript loader prints exactly the installed version (R-M5-S7 §9).
//   pk07 the packed manifest is bin-only (R-M5-S7 §10): no `main`, `exports` exactly { "./package.json": "./package.json" }, no
//        TypeScript path in any field. Control: the workspace manifest still names ./src/index.ts, and the walker finds it.
//   to04 C-P7 m3 on the published bin: an unresponsive Data API, NOTESTEAD_DATA_API_TIMEOUT=1 → isError with §11's exact text,
//        no sooner than the timeout and within it plus slack.
//   nc01 NEG: a fixture package whose bin is a .ts file fails the check (ts-bin, help-run).
//   nc02 NEG: a fixture whose JavaScript bin imports a .ts module fails the check (ts-loaded names it, help-run).
//   nc03 control: a fixture whose bin and modules are JavaScript passes the check (so the check is not always red).
import { afterAll, beforeAll, describe, expect, jest, test } from '@jest/globals';
import { spawn, spawnSync } from 'node:child_process';
import { cpSync, existsSync, readdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { waitFor } from '../../support/poll.ts';
import { findRepoRoot } from '../../support/repoRoot.ts';
import { answerText, binName, expectedBinPath, expectedLicense, expectedMcpName, expectedPackedExports, expectedRepository, mcpDir, packageName, rawSession, startDataApiStub, testToken, timeoutEnv, timeoutText, unofficialNotice } from '../../support/m5s7.ts';
import type { DataApiStub } from '../../support/m5s7.ts';
import { binEntry, checkInstalledBin, isRegistrySpec, isTypeScriptSource, noTypeStripping, npmInstallTarball, npmPack, npmScratch, readLoadLog, recordedNodeArgs, typeScriptPathsIn, workspaceNames, yarnPack } from '../../support/npmPackage.ts';
import type { NpmScratch, Packed } from '../../support/npmPackage.ts';

jest.setTimeout(20 * 60_000);

const root = findRepoRoot();
const sessionClient = join(root, 'tests', 'fixtures', 'm5-s7', 'stdio-session.mjs');
const fixtureDir = (name: string): string => join(root, 'tests', 'fixtures', 'm5-s7', name);
const timeoutSeconds = 1;
const timeoutMs = timeoutSeconds * 1000;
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
		const bin = binEntry(installedManifest(), binName);
		if (!bin) throw new Error(`the installed manifest has no bin "${binName}"`);
		return join(ready().installed, bin);
	};
	// The SDK session client, spawned asynchronously (D1): the Data API stand-in lives in this Jest process, so its event loop must keep
	// running while the session talks to it. Bounded: a client that hasn't exited after 120 s is killed and the row fails.
	const sdk = async (args: string[], env: Record<string, string>, calls: { name: string; arguments?: Record<string, unknown> }[] = []): Promise<SdkResult> => {
		const child = spawn(process.execPath, [sessionClient], { cwd: root, stdio: ['pipe', 'pipe', 'pipe'] });
		let stdout = '';
		let stderr = '';
		child.stdout.setEncoding('utf8');
		child.stderr.setEncoding('utf8');
		child.stdout.on('data', c => {
			stdout += c;
		});
		child.stderr.on('data', c => {
			stderr += c;
		});
		const closed = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>(resolve => child.once('close', (code, signal) => resolve({ code, signal })));
		child.stdin.end(JSON.stringify({ command: process.execPath, args, env: { PATH: scratch.env.PATH, HOME: scratch.root, ...env }, cwd: installDir, calls }));
		try {
			await waitFor('the stdio session client to exit', async () => (child.exitCode !== null || child.signalCode !== null ? true : undefined), { timeoutMs: 120_000, intervalMs: 50 });
		} catch (error) {
			child.kill('SIGKILL');
			throw error;
		}
		const r = await closed;
		const line = stdout.split('\n').filter(l => l.startsWith('RESULT ')).pop();
		if (r.code !== 0 || !line) throw new Error(`the stdio session client exited ${r.code} (signal ${r.signal}): ${stderr.split(testToken).join('<token>').slice(-1500)}`);
		return JSON.parse(line.slice('RESULT '.length)) as SdkResult;
	};

	beforeAll(async () => {
		scratch = npmScratch('m5s7');
		const asError = (error: unknown): Error => (error instanceof Error ? error : new Error(String(error)));
		try {
			packed = yarnPack(mcpDir(), scratch, 'mcp');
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
		const bin = binEntry(p.manifest, binName)?.replace(/^\.\//, '');
		expect({ manifest: p.files.includes('package.json'), readme: p.files.includes('README.md'), license: p.files.includes('LICENSE'), bin: bin !== undefined && p.files.includes(bin) })
			.toEqual({ manifest: true, readme: true, license: true, bin: true });
		expect(readFileSync(join(p.extracted, 'LICENSE')).equals(readFileSync(join(root, 'LICENSE')))).toBe(true);
	});

	test('pk02 the packed manifest has the publishing fields of M5-AC17 (R-M5-S7 §1, §2, §5)', () => {
		const m = packedOnly().manifest;
		const files = Array.isArray(m.files) ? (m.files as unknown[]).map(String) : [];
		const bin = String(binEntry(m, binName) ?? '');
		const description = String(m.description ?? '');
		expect({
			name: m.name, private: Object.hasOwn(m, 'private'), mcpName: m.mcpName, license: m.license,
			repository: m.repository,
			enginesNode: /^>=\s*22(?:\.\d+){0,2}$/.test(String((m.engines as { node?: unknown } | undefined)?.node ?? '').trim()),
			notice: unofficialNotice.every(p => p.test(description)),
			files: { license: files.includes('LICENSE'), readme: files.some(f => /^README(?:\.md)?$/.test(f)) },
			bin: bin.replace(/^\.\//, ''),
		}).toEqual({
			name: packageName, private: false, mcpName: expectedMcpName, license: expectedLicense,
			repository: expectedRepository,
			enginesNode: true, notice: true, files: { license: true, readme: true }, bin: expectedBinPath,
		});
	});

	test('pk03 every dependency installs from the registry and names no workspace of ours; the SDK and entities are exactly pinned', () => {
		const m = packedOnly().manifest;
		const fields = ['dependencies', 'optionalDependencies', 'peerDependencies'];
		const deps = fields.flatMap(field => Object.entries((m[field] as Record<string, string> | undefined) ?? {}).map(([name, spec]) => ({ field, name, spec })));
		const ours = workspaceNames(root);
		// the control: the rule knows the workspace names it guards against
		expect(ours).toEqual(expect.arrayContaining(['headless', 'notestead-mcp']));
		// F1: `data-api-client` was our workspace until R-M5-S7 §12 moved it into notestead-mcp; on npm it is an unrelated package, so
		// the packed manifest must never name it, workspace or not.
		const foreign = ['data-api-client'];
		const bad = deps.flatMap(({ field, name, spec }) => {
			if (!isRegistrySpec(spec)) return [`${field} ${name}@${spec}: not a registry version`];
			if (ours.includes(name)) return [`${field} ${name}@${spec}: a workspace of this repository; npm would fetch an unrelated package of that name, or fail (F1)`];
			if (foreign.includes(name)) return [`${field} ${name}@${spec}: our former workspace's name; on npm an unrelated package (F1)`];
			return [];
		});
		expect(bad).toEqual([]);
		const runtime = (m.dependencies as Record<string, string> | undefined) ?? {};
		const exact = (v: string | undefined): boolean => v !== undefined && /^\d+\.\d+\.\d+$/.test(v);
		expect({ sdk: exact(runtime['@modelcontextprotocol/sdk']), entities: exact(runtime.entities) }).toEqual({ sdk: true, entities: true });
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
			const r = await sdk(recordedNodeArgs(installedBin()), { NOTESTEAD_DATA_API_URL: stub.url, NOTESTEAD_DATA_API_TOKEN: testToken, NST_LOAD_LOG: log }, [{ name: 'list_notebooks' }]);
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

	test('pk06 the installed bin\'s --version, with no TypeScript loader, prints exactly the installed version', () => {
		const r = spawnSync(process.execPath, [noTypeStripping, installedBin(), '--version'], { cwd: installDir, env: { PATH: scratch.env.PATH, HOME: scratch.root }, input: '', encoding: 'utf8', timeout: 30_000, killSignal: 'SIGKILL' });
		expect({ code: r.status, stdout: r.stdout }).toEqual({ code: 0, stdout: `${String(installedManifest().version)}\n` });
	});

	test('pk07 the packed manifest is bin-only: no main, exports only ./package.json, no TypeScript path; control: the workspace manifest', () => {
		const m = packedOnly().manifest;
		expect({ main: Object.hasOwn(m, 'main'), exports: m.exports, typescript: typeScriptPathsIn(m) }).toEqual({ main: false, exports: expectedPackedExports, typescript: [] });
		const workspace = JSON.parse(readFileSync(join(mcpDir(), 'package.json'), 'utf8')) as Record<string, unknown>;
		expect(typeScriptPathsIn(workspace)).toEqual(expect.arrayContaining([expect.stringContaining('./src/index.ts')]));
	});

	test('sv02 serverInfo.version follows the installed package.json\'s version, not a constant', async () => {
		stub = await startDataApiStub('answer');
		const manifestPath = join(ready().installed, 'package.json');
		const original = readFileSync(manifestPath, 'utf8');
		try {
			const env = { NOTESTEAD_DATA_API_URL: stub.url, NOTESTEAD_DATA_API_TOKEN: testToken };
			const before = await sdk(recordedNodeArgs(installedBin()), env);
			const fresh = `${String((JSON.parse(original) as { version: string }).version).replace(/-.*$/, '')}-nst.${Date.now().toString(36)}`;
			writeFileSync(manifestPath, JSON.stringify({ ...(JSON.parse(original) as Record<string, unknown>), version: fresh }, null, 2));
			const after = await sdk(recordedNodeArgs(installedBin()), env);
			expect([before.serverInfo?.version, after.serverInfo?.version]).toEqual([(JSON.parse(original) as { version: string }).version, fresh]);
		} finally {
			writeFileSync(manifestPath, original);
			await stub.close();
			stub = undefined;
		}
	});

	test('to04 NEG on the published bin: an unresponsive Data API → isError with the exact timeout text within the timeout, not a hang', async () => {
		stub = await startDataApiStub('hang');
		const s = await rawSession(process.execPath, recordedNodeArgs(installedBin()), { PATH: scratch.env.PATH, HOME: scratch.root, NOTESTEAD_DATA_API_URL: stub.url, NOTESTEAD_DATA_API_TOKEN: testToken, [timeoutEnv]: String(timeoutSeconds), NST_LOAD_LOG: join(scratch.dir('load-logs'), 'to04.log') }, installDir);
		try {
			const a = await s.request('tools/call', { name: 'list_notebooks', arguments: {} }, { waitMs: timeoutMs + slackMs });
			expect({ isError: a.result?.isError, text: answerText(a), notEarly: a.elapsedMs >= timeoutMs * 0.75, withinBound: a.elapsedMs <= timeoutMs + slackMs })
				.toEqual({ isError: true, text: timeoutText(stub.url, timeoutSeconds), notEarly: true, withinBound: true });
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
