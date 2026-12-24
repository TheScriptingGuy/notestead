// M4-S1b integration suite (docs/test-plans/M4-S1b.md; M4.md M4-AC1 stdio part; ADR-0004 R-M4 §1): the stdio `bin` of packages/mcp
// against a real pinned CLI `server start` standing in for desktop Joplin (fresh profile, a fixture port, a throwaway token). No
// containers. The official SDK client spawns the bin (tests/fixtures/m4-s1b/stdio-client.mjs); the token travels in the environment
// or a file, never in argv. Config names are QA's reading (test plan Q2): NOTESTEAD_DATA_API_URL, NOTESTEAD_DATA_API_TOKEN,
// NOTESTEAD_DATA_API_TOKEN_FILE.
//   st00 harness control: the stand-in is real: GET /ping → JoplinClipperServer; GET /folders with the token → 200, with a wrong
//        token → 403 (so a later row can't pass against a server that accepts anything).
//   st01 packages/mcp/package.json has `bin: { "notestead-mcp": <file> }` and the file exists.
//   st02 the token from the environment: initialize, tools/list, ping succeed; the server is `notestead-mcp` with the `tools`
//        capability; tools/list holds neither `sync_now` nor `sync_status`; ping → {}. The bin's stderr does not hold the token.
//   st03 the token from a file: the same.
//   st04 stdout is the protocol only: initialize then ping written raw; every stdout line is a JSON-RPC 2.0 message, and the two
//        answers carry the request ids.
//   st05 NEG configuration missing: no URL, or no token → the bin exits non-zero without answering, one stderr line names the missing
//        variable, stdout is empty; the token is not printed.
import { afterAll, beforeAll, describe, expect, jest, test } from '@jest/globals';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { waitFor } from '../../support/poll.ts';
import { findRepoRoot } from '../../support/repoRoot.ts';
import { fixturePort } from '../../support/fixturePort.ts';

jest.setTimeout(180_000);

const root = findRepoRoot();
const cli = join(root, 'packages', 'headless', 'node_modules', 'joplin', 'main.js');
const mcpDir = join(root, 'packages', 'mcp');
const stdioClient = join(root, 'tests', 'fixtures', 'm4-s1b', 'stdio-client.mjs');
const binName = 'notestead-mcp';

// The bin's file per packages/mcp/package.json, or the reason it can't be run (S1b not built).
const binPath = (): { path?: string; missing?: string } => {
	const pkg = JSON.parse(readFileSync(join(mcpDir, 'package.json'), 'utf8')) as { bin?: string | Record<string, string> };
	const entry = typeof pkg.bin === 'string' ? pkg.bin : pkg.bin?.[binName];
	if (!entry) return { missing: `Missing feature (M4-AC1 stdio, ADR-0004 R-M4 §1): packages/mcp/package.json has no bin "${binName}"` };
	const path = join(mcpDir, entry);
	return existsSync(path) ? { path } : { missing: `Missing feature (M4-AC1 stdio): bin "${binName}" names ${entry}, which does not exist` };
};
const requireBin = (): string => {
	const b = binPath();
	if (!b.path) throw new Error(b.missing);
	return b.path;
};

interface StdioResult {
	ok: boolean;
	serverName?: string;
	capabilities?: string[];
	tools?: string[];
	ping?: unknown;
	error?: string;
	stderr: string;
}

// A minimal environment: no inherited NOTESTEAD_* variable can configure the bin by accident.
const baseEnv = (): Record<string, string> => ({ PATH: process.env.PATH ?? '/usr/bin:/bin', HOME: process.env.HOME ?? tmpdir() });

describe('M4-S1b stdio bin against a CLI server start (integration)', () => {
	let profile = '';
	let port = 0;
	let token = '';
	let server: ChildProcess | undefined;
	let url = '';

	const viaSdk = (env: Record<string, string>): StdioResult => {
		const r = spawnSync(process.execPath, [stdioClient], {
			cwd: root,
			input: JSON.stringify({ command: process.execPath, args: [requireBin()], env: { ...baseEnv(), ...env }, cwd: mcpDir }),
			encoding: 'utf8', timeout: 120_000, killSignal: 'SIGKILL',
		});
		const line = r.stdout.split('\n').filter(l => l.startsWith('RESULT ')).pop();
		if (r.status !== 0 || !line) throw new Error(`the stdio client exited ${r.status} (signal ${r.signal}): ${r.stderr.split(token).join('<token>').slice(-1500)}`);
		return JSON.parse(line.slice('RESULT '.length)) as StdioResult;
	};

	beforeAll(async () => {
		profile = mkdtempSync(join(tmpdir(), 'nst-m4s1b-cli-'));
		port = await fixturePort();
		url = `http://127.0.0.1:${port}`;
		token = randomBytes(16).toString('hex');
		for (const [key, value] of [['api.token', token], ['api.port', String(port)]]) {
			const r = spawnSync(process.execPath, [cli, '--profile', profile, 'config', key, value], { encoding: 'utf8', timeout: 60_000, killSignal: 'SIGKILL' });
			if (r.status !== 0) throw new Error(`joplin config ${key} exited ${r.status}`);
		}
		// its output is not kept: the request lines carry the token
		server = spawn(process.execPath, [cli, '--profile', profile, 'server', 'start'], { stdio: 'ignore' });
		await waitFor('the CLI Data API to answer /ping', async () => {
			try {
				const res = await fetch(`${url}/ping`, { signal: AbortSignal.timeout(2_000) });
				return (await res.text()) === 'JoplinClipperServer' ? true : undefined;
			} catch {
				return undefined;
			}
		}, { timeoutMs: 60_000, intervalMs: 250 });
	});

	afterAll(async () => {
		if (server && server.exitCode === null) {
			const exited = new Promise(resolve => server?.once('exit', resolve));
			server.kill('SIGTERM');
			await exited;
		}
		if (profile) rmSync(profile, { recursive: true, force: true });
	});

	test('st00 harness control: the CLI stand-in answers /ping, accepts the token and refuses a wrong one', async () => {
		const ok = await fetch(`${url}/folders?token=${token}`);
		const wrong = await fetch(`${url}/folders?token=${randomBytes(16).toString('hex')}`);
		expect([ok.status, wrong.status]).toEqual([200, 403]);
	});

	test('st01 packages/mcp/package.json has bin "notestead-mcp" and the file exists', () => {
		expect(binPath()).toEqual({ path: expect.any(String) });
	});

	test('st02 token from the environment: initialize, tools/list, ping succeed; no sync_now or sync_status; the token is not on stderr', () => {
		const r = viaSdk({ NOTESTEAD_DATA_API_URL: url, NOTESTEAD_DATA_API_TOKEN: token });
		expect({ ok: r.ok, error: r.error, serverName: r.serverName, tools: r.capabilities?.includes('tools'), ping: r.ping })
			.toEqual({ ok: true, error: undefined, serverName: 'notestead-mcp', tools: true, ping: {} });
		expect((r.tools ?? []).filter(t => t === 'sync_now' || t === 'sync_status')).toEqual([]);
		expect(r.stderr.includes(token)).toBe(false);
	});

	test('st03 token from a file: initialize, tools/list, ping succeed', () => {
		const file = join(profile, 'stdio-token');
		writeFileSync(file, `${token}\n`, { mode: 0o600 });
		const r = viaSdk({ NOTESTEAD_DATA_API_URL: url, NOTESTEAD_DATA_API_TOKEN_FILE: file });
		expect({ ok: r.ok, error: r.error, serverName: r.serverName, ping: r.ping }).toEqual({ ok: true, error: undefined, serverName: 'notestead-mcp', ping: {} });
		expect(r.stderr.includes(token)).toBe(false);
	});

	test('st04 stdout carries only JSON-RPC 2.0 messages; the answers carry the request ids', async () => {
		const child = spawn(process.execPath, [requireBin()], { cwd: mcpDir, env: { ...baseEnv(), NOTESTEAD_DATA_API_URL: url, NOTESTEAD_DATA_API_TOKEN: token }, stdio: ['pipe', 'pipe', 'pipe'] });
		let out = '';
		child.stdout.setEncoding('utf8');
		child.stdout.on('data', c => {
			out += c;
		});
		const exited = new Promise(resolve => child.once('exit', resolve));
		try {
			const send = (m: Record<string, unknown>): void => {
				child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', ...m })}\n`);
			};
			send({ id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'nst-st04', version: '0' } } });
			await waitFor('the initialize answer', async () => (out.includes('"id":1') ? true : undefined), { timeoutMs: 60_000, intervalMs: 100, failFast: () => (child.exitCode === null ? undefined : `the bin exited ${child.exitCode}`) });
			send({ method: 'notifications/initialized' });
			send({ id: 2, method: 'ping' });
			await waitFor('the ping answer', async () => (out.includes('"id":2') ? true : undefined), { timeoutMs: 60_000, intervalMs: 100 });
		} finally {
			child.stdin.end();
			child.kill('SIGTERM');
			await exited;
		}
		const lines = out.split('\n').filter(l => l.length > 0);
		const parsed = lines.map(l => {
			try {
				return JSON.parse(l) as { jsonrpc?: string; id?: unknown };
			} catch {
				return { notJson: l.slice(0, 120) };
			}
		});
		expect(parsed.filter(p => (p as { jsonrpc?: string }).jsonrpc !== '2.0')).toEqual([]);
		expect(parsed.map(p => (p as { id?: unknown }).id).filter(id => id !== undefined)).toEqual([1, 2]);
	});

	describe('negative controls: missing configuration', () => {
		const run = (env: Record<string, string>): { code: number | null; stdout: string; stderr: string } => {
			const r = spawnSync(process.execPath, [requireBin()], { cwd: mcpDir, env: { ...baseEnv(), ...env }, input: '', encoding: 'utf8', timeout: 30_000, killSignal: 'SIGKILL' });
			return { code: r.status, stdout: r.stdout, stderr: r.stderr };
		};

		test('st05a NEG no NOTESTEAD_DATA_API_URL: non-zero exit, a stderr line names it, nothing on stdout, the token not printed', () => {
			const r = run({ NOTESTEAD_DATA_API_TOKEN: token });
			expect({ failed: r.code !== null && r.code !== 0, named: r.stderr.split('\n').some(l => l.includes('NOTESTEAD_DATA_API_URL')), stdout: r.stdout, leaked: r.stderr.includes(token) })
				.toEqual({ failed: true, named: true, stdout: '', leaked: false });
		});

		test('st05b NEG no token (neither variable): non-zero exit, a stderr line names the token variables, nothing on stdout', () => {
			const r = run({ NOTESTEAD_DATA_API_URL: url });
			expect({ failed: r.code !== null && r.code !== 0, named: r.stderr.split('\n').some(l => l.includes('NOTESTEAD_DATA_API_TOKEN')), stdout: r.stdout })
				.toEqual({ failed: true, named: true, stdout: '' });
		});
	});
});
