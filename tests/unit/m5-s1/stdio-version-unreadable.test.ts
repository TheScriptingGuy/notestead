// ADR-0006 R-M5-S1 §7 (M5.md M5-AC2; C-S7-4) at the stdio bin: when its own package.json is unreadable or has no valid `version`
// (no file, not JSON, a `version` that is not a non-empty string), the bin exits 64, naming the path, before stdin is read and before
// any Data API request. There is no fallback version.
// Seam (R-M5-S7 §7): the bin reads its manifest at `../package.json` relative to its own file. Each row runs the TypeScript source
// bin (as tests/unit/m5-s7/stdio.test.ts) from a mirror under test-results/: <mirror>/bin/notestead-mcp.ts is a copy of the
// source bin, <mirror>/src and <mirror>/node_modules link to packages/mcp's, and <mirror>/package.json is the row's manifest. The
// mirror sits inside the repository, so the bin's bare imports resolve as they do from packages/mcp.
//   sb01  NEG no package.json: `--version` exits 64, stdout empty, stderr names the path.
//   sb02  NEG a package.json without `version`, with a number, with an empty string: a configured start (stdin open) exits 64
//         before stdin is read; stderr names the path and not the token; the Data API stub saw no request. Every manifest keeps
//         "type": "module", so only the version differs. Not JSON is not a row here: the manifest is also the bin's package scope,
//         and Node refuses an unparsable one (ERR_INVALID_PACKAGE_CONFIG) before any of our code runs (plan Q12).
//   sb03  control: a valid manifest (9.8.7-m5s1): `--version` prints it, and a configured start's initialize reports it.
import { afterAll, afterEach, describe, expect, jest, test } from '@jest/globals';
import { spawn } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { waitFor } from '../../support/poll.ts';
import { findRepoRoot } from '../../support/repoRoot.ts';
import { mcpDir, mcpSourceBin, rawSession, startDataApiStub, testToken } from '../../support/m5s7.ts';
import type { DataApiStub } from '../../support/m5s7.ts';

jest.setTimeout(120_000);

const base = join(findRepoRoot(), 'test-results', 'm5-s1');
mkdirSync(base, { recursive: true });
const mirrors: string[] = [];

// A mirror of packages/mcp whose package.json is `manifest` (null: none). Returns its directory and its bin.
const mirror = (manifest: string | null): { dir: string; bin: string; manifestPath: string } => {
	const dir = mkdtempSync(join(base, 'stdio-mirror-'));
	mirrors.push(dir);
	mkdirSync(join(dir, 'bin'));
	const bin = join(dir, 'bin', 'notestead-mcp.ts');
	copyFileSync(mcpSourceBin(), bin);
	symlinkSync(join(mcpDir(), 'src'), join(dir, 'src'), 'dir');
	symlinkSync(join(mcpDir(), 'node_modules'), join(dir, 'node_modules'), 'dir');
	const manifestPath = join(dir, 'package.json');
	if (manifest !== null) writeFileSync(manifestPath, manifest);
	return { dir, bin, manifestPath };
};

const baseEnv = (): Record<string, string> => ({ PATH: process.env.PATH ?? '/usr/bin:/bin' });
const configured = (stub: DataApiStub): Record<string, string> => ({ ...baseEnv(), NOTESTEAD_DATA_API_URL: stub.url, NOTESTEAD_DATA_API_TOKEN: testToken });

// Runs the bin with stdin left open and nothing written; answers once it exits (bounded: a bin that keeps serving fails the row).
const runOpenStdin = async (bin: string, cwd: string, args: string[], env: Record<string, string>): Promise<{ code: number | null; stdout: string; stderr: string }> => {
	const child = spawn(process.execPath, [bin, ...args], { cwd, env, stdio: ['pipe', 'pipe', 'pipe'] });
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
	const exited = new Promise<number | null>(resolve => child.once('close', code => resolve(code)));
	try {
		await waitFor(`the bin (${args.join(' ') || 'no arguments'}) to exit with stdin open`, async () => (child.exitCode !== null || child.signalCode !== null ? true : undefined), { timeoutMs: 15_000, intervalMs: 50 });
	} catch (error) {
		child.kill('SIGKILL');
		await exited;
		return { code: null, stdout, stderr: `${stderr}\n[still running after 15 s: ${String(error)}]` };
	}
	const code = await exited;
	child.stdin.destroy();
	return { code, stdout, stderr };
};

describe('R-M5-S1 §7: the stdio bin exits 64 on an unreadable or invalid package.json (unit, source bin)', () => {
	let stub: DataApiStub | undefined;
	afterEach(async () => {
		await stub?.close();
		stub = undefined;
	});
	afterAll(() => {
		for (const d of mirrors) rmSync(d, { recursive: true, force: true });
	});

	test('sb01 NEG no package.json: --version exits 64, naming the path, nothing on stdout', async () => {
		const m = mirror(null);
		const r = await runOpenStdin(m.bin, m.dir, ['--version'], baseEnv());
		expect({ code: r.code, stdout: r.stdout, namesPath: r.stderr.includes(m.manifestPath), stderr: r.code === 64 ? '' : r.stderr.slice(-600) })
			.toEqual({ code: 64, stdout: '', namesPath: true, stderr: '' });
	});

	test.each([
		['no version field', '{"name":"notestead-mcp","type":"module"}\n'],
		['a number for version', '{"name":"notestead-mcp","type":"module","version":1}\n'],
		['an empty version', '{"name":"notestead-mcp","type":"module","version":""}\n'],
	])('sb02 NEG a package.json with %s: a configured start exits 64 before stdin is read, no Data API request', async (_what, content) => {
		stub = await startDataApiStub('answer');
		const m = mirror(content);
		const r = await runOpenStdin(m.bin, m.dir, [], configured(stub));
		expect({ code: r.code, stdout: r.stdout, namesPath: r.stderr.includes(m.manifestPath), leaksToken: r.stderr.includes(testToken), requests: stub.seen.length, stderr: r.code === 64 ? '' : r.stderr.slice(-600) })
			.toEqual({ code: 64, stdout: '', namesPath: true, leaksToken: false, requests: 0, stderr: '' });
	});

	test('sb03 control: a valid manifest: --version prints it, and initialize reports it', async () => {
		const m = mirror('{"name":"notestead-mcp","version":"9.8.7-m5s1","type":"module"}\n');
		const v = await runOpenStdin(m.bin, m.dir, ['--version'], baseEnv());
		expect({ code: v.code, stdout: v.stdout }).toEqual({ code: 0, stdout: '9.8.7-m5s1\n' });
		stub = await startDataApiStub('answer');
		const s = await rawSession(process.execPath, [m.bin], configured(stub), m.dir);
		try {
			expect(s.initialize.result?.serverInfo?.version).toBe('9.8.7-m5s1');
		} finally {
			await s.end();
		}
	});
});
