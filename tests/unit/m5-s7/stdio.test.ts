// M5-S7 stdio rows at the unit layer (docs/test-plans/M5-S7.md; M5.md M5-AC17; ADR-0006 R-M5 §1/§2 C-P2, C-P3, C-P7 m3, R-M5-S7 §3,
// §7, §9, §11; ADR-0004 R-S1b §2): the stdio bin's TypeScript source entry, spawned with Node's type stripping, against a Data API
// stand-in on 127.0.0.1 (tests/support/m5s7.ts). Raw newline-delimited JSON-RPC, every answer timed and bounded. The packed JavaScript
// bin is checked by tests/integration/m5-s7 (the same rows against the installed tarball).
//   h01  `--help` exits 0 with no configuration and stdin left open; stdout names notestead-mcp and every variable of R-M5-S7 §9;
//        no JSON-RPC on stdout.
//   v01  `--version` prints exactly package.json's version and a newline on stdout, exits 0, with no configuration and stdin open.
//   a01  NEG: an unknown argument (`--bogus`), even with a valid configuration, prints usage on stderr and exits 64; nothing on stdout.
//   sv01 initialize: serverInfo is { name: "notestead-mcp", version: packages/mcp/package.json's version } (C-P3).
//   to01 NEG (the backlog's): a Data API that accepts the connection and never answers, NOTESTEAD_DATA_API_URL with a path prefix
//        (/api), NOTESTEAD_DATA_API_TIMEOUT=1: tools/call list_notebooks answers isError with exactly §11's text for the URL's origin
//        (no path, no token, no "Nothing was changed."), no sooner than the timeout and within it plus slack; the stub saw
//        GET /api/folders; the token is not on stderr; a ping afterwards answers {}.
//   to02 control: the same call against a stub that answers is not an error.
//   to03 NEG config at the bin: NOTESTEAD_DATA_API_TIMEOUT=0 and =1500ms exit 64 before stdin is read, with one stderr line naming the
//        variable and not the value; nothing on stdout.
//   to05 the default and the range, through stdioConfig (no waiting): unset → 120 s; 1 and 600 accepted; 0, 601, 1.5, 1500ms, -1,
//        abc refused with a StdioConfigError naming the variable, never the value. Seam: loadStdioConfig(env).dataApiTimeoutSeconds.
import { afterEach, describe, expect, jest, test } from '@jest/globals';
import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { waitFor } from '../../support/poll.ts';
import { answerText, binName, helpVariables, mcpDir, mcpSourceBin, rawSession, startDataApiStub, testToken, timeoutDefaultSeconds, timeoutEnv, timeoutMaxSeconds, timeoutText } from '../../support/m5s7.ts';
import type { DataApiStub } from '../../support/m5s7.ts';

jest.setTimeout(120_000);

const timeoutSeconds = 1;
const slackMs = 6_000;
const baseEnv = (): Record<string, string> => ({ PATH: process.env.PATH ?? '/usr/bin:/bin' });
const configured = (stub: DataApiStub, extra: Record<string, string> = {}): Record<string, string> => ({ ...baseEnv(), NOTESTEAD_DATA_API_URL: stub.url, NOTESTEAD_DATA_API_TOKEN: testToken, ...extra });
const packageVersion = (): string => (JSON.parse(readFileSync(join(mcpDir(), 'package.json'), 'utf8')) as { version: string }).version;

interface StdioConfigModule {
	loadStdioConfig: (env: Record<string, string | undefined>) => Record<string, unknown>;
	StdioConfigError: new (...args: never[]) => Error;
}
const loadStdioConfigModule = async (): Promise<StdioConfigModule> => (await import(join(mcpDir(), 'src', 'stdioConfig.ts'))) as StdioConfigModule;

// Runs the source bin with stdin left open and nothing written; answers once it exits (bounded).
const runOpenStdin = async (args: string[], env: Record<string, string>): Promise<{ code: number | null; stdout: string; stderr: string }> => {
	const child = spawn(process.execPath, [mcpSourceBin(), ...args], { cwd: mcpDir(), env, stdio: ['pipe', 'pipe', 'pipe'] });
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
		throw new Error(`${String(error)}; stdout: ${stdout.slice(0, 300)}; stderr: ${stderr.slice(0, 300)}`);
	}
	const code = await exited;
	child.stdin.destroy();
	return { code, stdout, stderr };
};

describe('M5-AC17 the stdio bin: --help, --version, serverVersion, the per-request timeout (unit, source entry)', () => {
	let stub: DataApiStub | undefined;
	afterEach(async () => {
		await stub?.close();
		stub = undefined;
	});

	test('h01 --help exits 0 with no configuration and stdin open; stdout names the bin and its variables', async () => {
		const r = await runOpenStdin(['--help'], baseEnv());
		const names = [binName, ...helpVariables];
		expect({ code: r.code, named: names.filter(n => r.stdout.includes(n)), jsonRpc: /"jsonrpc"/.test(r.stdout) }).toEqual({ code: 0, named: names, jsonRpc: false });
	});

	test('v01 --version prints exactly the package version and a newline, exits 0, with no configuration and stdin open', async () => {
		const r = await runOpenStdin(['--version'], baseEnv());
		expect({ code: r.code, stdout: r.stdout }).toEqual({ code: 0, stdout: `${packageVersion()}\n` });
	});

	test('a01 NEG: an unknown argument prints usage on stderr and exits 64, even with a valid configuration', async () => {
		stub = await startDataApiStub('answer');
		const r = await runOpenStdin(['--bogus'], configured(stub));
		expect({ code: r.code, stdout: r.stdout, usage: r.stderr.includes(binName) && r.stderr.includes('NOTESTEAD_DATA_API_URL') }).toEqual({ code: 64, stdout: '', usage: true });
	});

	test('sv01 initialize answers serverInfo { name: "notestead-mcp", version: package.json\'s version }', async () => {
		stub = await startDataApiStub('answer');
		const s = await rawSession(process.execPath, [mcpSourceBin()], configured(stub), mcpDir());
		try {
			expect(s.initialize.result?.serverInfo).toEqual({ name: binName, version: packageVersion() });
		} finally {
			await s.end();
		}
	});

	test('to01 NEG: an unresponsive Data API → isError with the exact timeout text for its origin, within the timeout, not a hang', async () => {
		stub = await startDataApiStub('hang');
		const timeoutMs = timeoutSeconds * 1000;
		const s = await rawSession(process.execPath, [mcpSourceBin()], configured(stub, { NOTESTEAD_DATA_API_URL: `${stub.url}/api`, [timeoutEnv]: String(timeoutSeconds) }), mcpDir());
		try {
			const a = await s.request('tools/call', { name: 'list_notebooks', arguments: {} }, { waitMs: timeoutMs + slackMs });
			expect({
				isError: a.result?.isError,
				text: answerText(a),
				notEarly: a.elapsedMs >= timeoutMs * 0.75,
				withinBound: a.elapsedMs <= timeoutMs + slackMs,
				reachedStub: stub.seen.some(r => r.method === 'GET' && r.path === '/api/folders'),
			}).toEqual({ isError: true, text: timeoutText(stub.url, timeoutSeconds), notEarly: true, withinBound: true, reachedStub: true });
			const ping = await s.request('ping', {}, { waitMs: 10_000 });
			expect(ping.result).toEqual({});
		} finally {
			await s.end();
		}
		expect(s.stderr().includes(testToken)).toBe(false);
	});

	test('to02 control: the same call against a Data API that answers is not an error', async () => {
		stub = await startDataApiStub('answer');
		const s = await rawSession(process.execPath, [mcpSourceBin()], configured(stub, { [timeoutEnv]: String(timeoutSeconds) }), mcpDir());
		try {
			const a = await s.request('tools/call', { name: 'list_notebooks', arguments: {} }, { waitMs: timeoutSeconds * 1000 + slackMs });
			expect({ isError: a.result?.isError === true, error: a.error, text: answerText(a) }).toEqual({ isError: false, error: undefined, text: expect.stringContaining('notebooks') });
		} finally {
			await s.end();
		}
	});

	test('to03 NEG: a bad timeout exits 64 before stdin is read, naming the variable, never the value', async () => {
		stub = await startDataApiStub('answer');
		const values = ['0', '1500ms'];
		const out: unknown[] = [];
		for (const value of values) {
			const r = await runOpenStdin([], configured(stub, { [timeoutEnv]: value }));
			const lines = r.stderr.split('\n').filter(l => l.trim() !== '');
			out.push({ value, code: r.code, stdout: r.stdout, lines: lines.length, named: lines.some(l => l.includes(timeoutEnv)), echoed: value.length > 1 && lines.some(l => l.replace(timeoutEnv, '').includes(value)) });
		}
		expect(out).toEqual(values.map(value => ({ value, code: 64, stdout: '', lines: 1, named: true, echoed: false })));
	});

	test('to05 the timeout through stdioConfig: unset → 120 s; 1 and 600 accepted; 0, 601, 1.5, 1500ms, -1, abc refused naming the variable', async () => {
		const { loadStdioConfig, StdioConfigError } = await loadStdioConfigModule();
		const env = (extra: Record<string, string> = {}): Record<string, string> => ({ NOTESTEAD_DATA_API_URL: 'http://127.0.0.1:41184', NOTESTEAD_DATA_API_TOKEN: testToken, ...extra });
		const accepted = [undefined, '1', String(timeoutMaxSeconds)].map(value => {
			const c = loadStdioConfig(value === undefined ? env() : env({ [timeoutEnv]: value }));
			return [value ?? 'unset', c.dataApiTimeoutSeconds];
		});
		expect(accepted).toEqual([['unset', timeoutDefaultSeconds], ['1', 1], [String(timeoutMaxSeconds), timeoutMaxSeconds]]);
		const bad = ['0', String(timeoutMaxSeconds + 1), '1.5', '1500ms', '-1', 'abcq7'];
		const refused = bad.map(value => {
			try {
				loadStdioConfig(env({ [timeoutEnv]: value }));
				return { value, refused: false };
			} catch (error) {
				const message = error instanceof Error ? error.message : String(error);
				return { value, refused: error instanceof StdioConfigError, named: message.includes(timeoutEnv), echoed: value.length > 1 && message.replace(timeoutEnv, '').includes(value) };
			}
		});
		expect(refused).toEqual(bad.map(value => ({ value, refused: true, named: true, echoed: false })));
	});
});
