// M5-S7 stdio rows at the unit layer (docs/test-plans/M5-S7.md; M5.md M5-AC17 second to fourth bullets; ADR-0006 R-M5 §1/§2 C-P2,
// C-P3, C-P7 m3; ADR-0004 R-S1b §2): the stdio bin's TypeScript source entry (P4), spawned with Node's type stripping, against a
// Data API stand-in on 127.0.0.1 (tests/support/m5s7.ts). Raw newline-delimited JSON-RPC, every answer timed and bounded.
// The packed JavaScript bin is checked by tests/integration/m5-s7 (the same rows against the installed tarball).
//   h01  `--help` exits 0 with no configuration and stdin left open; stdout names notestead-mcp, NOTESTEAD_DATA_API_URL,
//        NOTESTEAD_DATA_API_TOKEN and the timeout variable (P2); no JSON-RPC on stdout.
//   sv01 initialize: serverInfo is { name: "notestead-mcp", version: packages/mcp/package.json's version } (C-P3).
//   to01 NEG (the backlog's): a Data API that accepts the connection and never answers, NOTESTEAD_DATA_API_TIMEOUT_MS=1500:
//        tools/call list_notebooks answers isError, naming the stub's host and the timeout, no sooner than the timeout and within
//        it plus slack; the stub saw GET /folders; the token is in neither the answer nor stderr; a ping afterwards answers {}.
//   to02 control: the same call against a stub that answers is not an error.
//   to03 NEG config: a timeout value that is not a whole number of ms (0, -1, 1.5, 10s, abc) exits 64 before stdin is read,
//        with one stderr line naming the variable and not the value; nothing on stdout.
import { afterEach, describe, expect, jest, test } from '@jest/globals';
import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { waitFor } from '../../support/poll.ts';
import { answerText, binName, mcpDir, mcpSourceBin, rawSession, startDataApiStub, testToken, timeoutEnv } from '../../support/m5s7.ts';
import type { DataApiStub } from '../../support/m5s7.ts';

jest.setTimeout(120_000);

const timeoutMs = 1_500;
const slackMs = 6_000;
const baseEnv = (): Record<string, string> => ({ PATH: process.env.PATH ?? '/usr/bin:/bin' });
const configured = (stub: DataApiStub, extra: Record<string, string> = {}): Record<string, string> => ({ ...baseEnv(), NOTESTEAD_DATA_API_URL: stub.url, NOTESTEAD_DATA_API_TOKEN: testToken, ...extra });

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

describe('M5-AC17 the stdio bin: --help, serverVersion, the per-request timeout (unit, source entry)', () => {
	let stub: DataApiStub | undefined;
	afterEach(async () => {
		await stub?.close();
		stub = undefined;
	});

	test('h01 --help exits 0 with no configuration and stdin open; stdout names the bin and its variables', async () => {
		const r = await runOpenStdin(['--help'], baseEnv());
		const names = [binName, 'NOTESTEAD_DATA_API_URL', 'NOTESTEAD_DATA_API_TOKEN', timeoutEnv];
		expect({ code: r.code, named: names.filter(n => r.stdout.includes(n)), jsonRpc: /"jsonrpc"/.test(r.stdout) }).toEqual({ code: 0, named: names, jsonRpc: false });
	});

	test('sv01 initialize answers serverInfo { name: "notestead-mcp", version: package.json\'s version }', async () => {
		stub = await startDataApiStub('answer');
		const version = (JSON.parse(readFileSync(join(mcpDir(), 'package.json'), 'utf8')) as { version: string }).version;
		const s = await rawSession(process.execPath, [mcpSourceBin()], configured(stub), mcpDir());
		try {
			expect(s.initialize.result?.serverInfo).toEqual({ name: binName, version });
		} finally {
			await s.end();
		}
	});

	test('to01 NEG: an unresponsive Data API → isError naming its host within the timeout, not a hang; the bin still serves', async () => {
		stub = await startDataApiStub('hang');
		const s = await rawSession(process.execPath, [mcpSourceBin()], configured(stub, { [timeoutEnv]: String(timeoutMs) }), mcpDir());
		try {
			const a = await s.request('tools/call', { name: 'list_notebooks', arguments: {} }, { waitMs: timeoutMs + slackMs });
			const text = answerText(a);
			expect({
				isError: a.result?.isError,
				namesHost: text.includes(stub.host),
				saysTimeout: /tim(?:e|ed)[ -]?out|within/i.test(text),
				notEarly: a.elapsedMs >= timeoutMs * 0.75,
				withinBound: a.elapsedMs <= timeoutMs + slackMs,
				reachedStub: stub.seen.some(r => r.method === 'GET' && r.path === '/folders'),
				tokenInText: text.includes(testToken),
			}).toEqual({ isError: true, namesHost: true, saysTimeout: true, notEarly: true, withinBound: true, reachedStub: true, tokenInText: false });
			const ping = await s.request('ping', {}, { waitMs: 10_000 });
			expect(ping.result).toEqual({});
		} finally {
			await s.end();
		}
		expect(s.stderr().includes(testToken)).toBe(false);
	});

	test('to02 control: the same call against a Data API that answers is not an error', async () => {
		stub = await startDataApiStub('answer');
		const s = await rawSession(process.execPath, [mcpSourceBin()], configured(stub, { [timeoutEnv]: String(timeoutMs) }), mcpDir());
		try {
			const a = await s.request('tools/call', { name: 'list_notebooks', arguments: {} }, { waitMs: timeoutMs + slackMs });
			expect({ isError: a.result?.isError === true, error: a.error, text: answerText(a) }).toEqual({ isError: false, error: undefined, text: expect.stringContaining('notebooks') });
		} finally {
			await s.end();
		}
	});

	test('to03 NEG: a timeout that is not a whole number of ms exits 64 before stdin is read, naming the variable, never the value', async () => {
		stub = await startDataApiStub('answer');
		const out: unknown[] = [];
		for (const value of ['0', '-1', '1.5', '10s', 'abcq7']) {
			const r = await runOpenStdin([], configured(stub, { [timeoutEnv]: value }));
			const lines = r.stderr.split('\n').filter(l => l.trim() !== '');
			out.push({ value, code: r.code, stdout: r.stdout, lines: lines.length, named: lines.some(l => l.includes(timeoutEnv)), echoed: value.length > 1 && lines.some(l => l.replace(timeoutEnv, '').includes(value)) });
		}
		expect(out).toEqual(['0', '-1', '1.5', '10s', 'abcq7'].map(value => ({ value, code: 64, stdout: '', lines: 1, named: true, echoed: false })));
	});
});
