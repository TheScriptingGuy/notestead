// M4-S1b integration suite (docs/test-plans/M4-S1b.md; M4.md M4-AC1 stdio part; ADR-0004 R-M4 §1): the stdio `bin` of packages/mcp
// against a real pinned CLI `server start` standing in for desktop Joplin (fresh profile, a fixture port, a throwaway token). No
// containers. The official SDK client spawns the bin (tests/fixtures/m4-s1b/stdio-client.mjs); the token travels in the environment
// or a file, never in argv. Config per ADR-0004 R-S1b §2: NOTESTEAD_DATA_API_URL and exactly one of NOTESTEAD_DATA_API_TOKEN,
// NOTESTEAD_DATA_API_TOKEN_FILE (one trailing \n or \r\n stripped); bad configuration exits 64.
//   st00 harness control: the stand-in is real: GET /ping → JoplinClipperServer; GET /folders with the token → 200, with a wrong
//        token → 403 (so a later row can't pass against a server that accepts anything).
//   st01 packages/mcp/package.json has `bin: { "notestead-mcp": <file> }` and the bin's source entry exists (M5-S7 P4).
//   st02 the token from the environment: initialize, tools/list, ping succeed; the server is `notestead-mcp` with the `tools`
//        capability; tools/list holds neither `sync_now` nor `sync_status`; ping → {}. The bin's stderr does not hold the token.
//   st03 the token from a file (one trailing \n), the URL with a trailing `/`: the same.
//   st03b control: a CRLF-terminated token file works (exactly one trailing \r\n stripped).
//   st04 stdout is the protocol only: initialize then ping written raw; every stdout line is a JSON-RPC 2.0 message, and the two
//        answers carry the request ids.
//   st05* NEG bad configuration (R-S1b §2): exit 64 while stdin stays open (so before stdin is read), exactly one stderr line naming
//        the variable, nothing on stdout, and neither the token nor the offending value on stderr:
//        a/b/b2 missing URL, missing token, empty token variable; c both token variables; d a URL with a query, a fragment, user info,
//        a non-http(s) scheme, or a relative URL; e a token file with a trailing space; f an empty token file; g an unreadable token
//        file (missing, a directory); h a token holding whitespace or a control character (in the variable; in a file with two
//        trailing newlines, which proves only one is stripped).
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

// The bin's TypeScript source entry, or the reason it can't be run. Since M5-S7 package.json's bin names the built JavaScript (not
// present before a build), so this suite runs the source entry (docs/test-plans/M5-S7.md P4) and st01 checks that the manifest still
// names a bin "notestead-mcp"; the packed JavaScript bin is proven by tests/integration/m5-s7.
const binPath = (): { path?: string; missing?: string } => {
	const pkg = JSON.parse(readFileSync(join(mcpDir, 'package.json'), 'utf8')) as { bin?: string | Record<string, string> };
	const entry = typeof pkg.bin === 'string' ? pkg.bin : pkg.bin?.[binName];
	if (!entry) return { missing: `Missing feature (M4-AC1 stdio, ADR-0004 R-M4 §1): packages/mcp/package.json has no bin "${binName}"` };
	const path = join(mcpDir, 'bin', `${binName}.ts`);
	return existsSync(path) ? { path } : { missing: `Missing feature (M4-AC1 stdio, M5-S7 P4): the bin's source entry packages/mcp/bin/${binName}.ts does not exist` };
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

	test('st01 packages/mcp/package.json has bin "notestead-mcp" and its source entry exists', () => {
		expect(binPath()).toEqual({ path: expect.any(String) });
	});

	test('st02 token from the environment: initialize, tools/list, ping succeed; no sync_now or sync_status; the token is not on stderr', () => {
		const r = viaSdk({ NOTESTEAD_DATA_API_URL: url, NOTESTEAD_DATA_API_TOKEN: token });
		expect({ ok: r.ok, error: r.error, serverName: r.serverName, tools: r.capabilities?.includes('tools'), ping: r.ping })
			.toEqual({ ok: true, error: undefined, serverName: 'notestead-mcp', tools: true, ping: {} });
		expect((r.tools ?? []).filter(t => t === 'sync_now' || t === 'sync_status')).toEqual([]);
		expect(r.stderr.includes(token)).toBe(false);
	});

	test('st03 token from a file (one trailing newline), the URL with a trailing slash: initialize, tools/list, ping succeed', () => {
		const file = join(profile, 'stdio-token');
		writeFileSync(file, `${token}\n`, { mode: 0o600 });
		const r = viaSdk({ NOTESTEAD_DATA_API_URL: `${url}/`, NOTESTEAD_DATA_API_TOKEN_FILE: file });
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

	test('st03b control: a CRLF-terminated token file works (exactly one trailing CRLF stripped)', () => {
		const file = join(profile, 'stdio-token-crlf');
		writeFileSync(file, `${token}\r\n`, { mode: 0o600 });
		const r = viaSdk({ NOTESTEAD_DATA_API_URL: url, NOTESTEAD_DATA_API_TOKEN_FILE: file });
		expect({ ok: r.ok, error: r.error, serverName: r.serverName, ping: r.ping }).toEqual({ ok: true, error: undefined, serverName: 'notestead-mcp', ping: {} });
		expect(r.stderr.includes(token)).toBe(false);
	});

	describe('negative controls: bad configuration exits 64 before stdin is read', () => {
		// stdin stays open and nothing is written: a bin that waited for stdin would not exit, so the exit is the refusal itself.
		const refuse = async (env: Record<string, string>): Promise<{ code: number | null; stdout: string; stderr: string }> => {
			const child = spawn(process.execPath, [requireBin()], { cwd: mcpDir, env: { ...baseEnv(), ...env }, stdio: ['pipe', 'pipe', 'pipe'] });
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
			const exited = new Promise<number | null>(resolve => child.once('exit', code => resolve(code)));
			let code: number | null = null;
			try {
				await waitFor('the bin to refuse its configuration and exit', async () => (child.exitCode !== null || child.signalCode !== null ? true : undefined), { timeoutMs: 30_000, intervalMs: 100 });
				code = await exited;
			} finally {
				if (child.exitCode === null && child.signalCode === null) {
					child.kill('SIGKILL');
					await exited;
				}
				child.stdin.destroy();
			}
			return { code, stdout, stderr };
		};
		const expectRefused = async (env: Record<string, string>, variable: string, secretValues: string[] = []): Promise<void> => {
			const r = await refuse(env);
			const lines = r.stderr.split('\n');
			expect({ env: Object.keys(env).sort(), code: r.code, stdout: r.stdout, named: lines.filter(l => l.includes(variable)).length, leaked: [token, ...secretValues].filter(v => v.length > 0 && r.stderr.includes(v)).length })
				.toEqual({ env: Object.keys(env).sort(), code: 64, stdout: '', named: 1, leaked: 0 });
		};
		const tokenFile = (name: string, content: string): string => {
			const file = join(profile, name);
			writeFileSync(file, content, { mode: 0o600 });
			return file;
		};

		test('st05a NEG no NOTESTEAD_DATA_API_URL → 64, one line names it', async () => {
			await expectRefused({ NOTESTEAD_DATA_API_TOKEN: token }, 'NOTESTEAD_DATA_API_URL');
		});

		test('st05b NEG no token variable → 64, one line names NOTESTEAD_DATA_API_TOKEN', async () => {
			await expectRefused({ NOTESTEAD_DATA_API_URL: url }, 'NOTESTEAD_DATA_API_TOKEN');
		});

		test('st05b2 NEG an empty NOTESTEAD_DATA_API_TOKEN → 64, one line names it', async () => {
			await expectRefused({ NOTESTEAD_DATA_API_URL: url, NOTESTEAD_DATA_API_TOKEN: '' }, 'NOTESTEAD_DATA_API_TOKEN');
		});

		test('st05c NEG both NOTESTEAD_DATA_API_TOKEN and NOTESTEAD_DATA_API_TOKEN_FILE → 64, one line names NOTESTEAD_DATA_API_TOKEN', async () => {
			await expectRefused({ NOTESTEAD_DATA_API_URL: url, NOTESTEAD_DATA_API_TOKEN: token, NOTESTEAD_DATA_API_TOKEN_FILE: tokenFile('both', `${token}\n`) }, 'NOTESTEAD_DATA_API_TOKEN');
		});

		test('st05d NEG a URL with a query, a fragment, user info, a non-http(s) scheme, or relative → 64, one line names it, the value not echoed', async () => {
			const marker = randomBytes(6).toString('hex');
			const host = url.slice('http://'.length);
			for (const bad of [`${url}/?token=${token}`, `${url}/?q${marker}=1`, `${url}/#f${marker}`, `http://u${marker}:p${marker}@${host}`, `file:///tmp/${marker}`, `${host}/${marker}`]) {
				await expectRefused({ NOTESTEAD_DATA_API_URL: bad, NOTESTEAD_DATA_API_TOKEN: token }, 'NOTESTEAD_DATA_API_URL', [marker]);
			}
		});

		test('st05e NEG a token file with a trailing space → 64, one line names NOTESTEAD_DATA_API_TOKEN_FILE', async () => {
			await expectRefused({ NOTESTEAD_DATA_API_URL: url, NOTESTEAD_DATA_API_TOKEN_FILE: tokenFile('trailing-space', `${token} \n`) }, 'NOTESTEAD_DATA_API_TOKEN_FILE');
		});

		test('st05f NEG an empty token file (and one holding only a newline) → 64, one line names NOTESTEAD_DATA_API_TOKEN_FILE', async () => {
			for (const [name, content] of [['empty', ''], ['only-newline', '\n']]) {
				await expectRefused({ NOTESTEAD_DATA_API_URL: url, NOTESTEAD_DATA_API_TOKEN_FILE: tokenFile(name, content) }, 'NOTESTEAD_DATA_API_TOKEN_FILE');
			}
		});

		test('st05g NEG an unreadable token file (missing; a directory) → 64, one line names NOTESTEAD_DATA_API_TOKEN_FILE', async () => {
			for (const file of [join(profile, `missing-${randomBytes(4).toString('hex')}`), mkdtempSync(join(profile, 'dir-'))]) {
				await expectRefused({ NOTESTEAD_DATA_API_URL: url, NOTESTEAD_DATA_API_TOKEN_FILE: file }, 'NOTESTEAD_DATA_API_TOKEN_FILE');
			}
		});

		test('st05h NEG a token holding whitespace or a control character → 64 (variable; a file with two trailing newlines: only one is stripped)', async () => {
			const half = token.slice(0, 16);
			await expectRefused({ NOTESTEAD_DATA_API_URL: url, NOTESTEAD_DATA_API_TOKEN: `${half} ${token.slice(16)}` }, 'NOTESTEAD_DATA_API_TOKEN', [half]);
			await expectRefused({ NOTESTEAD_DATA_API_URL: url, NOTESTEAD_DATA_API_TOKEN: `${half}\t${token.slice(16)}` }, 'NOTESTEAD_DATA_API_TOKEN', [half]);
			await expectRefused({ NOTESTEAD_DATA_API_URL: url, NOTESTEAD_DATA_API_TOKEN_FILE: tokenFile('two-newlines', `${token}\n\n`) }, 'NOTESTEAD_DATA_API_TOKEN_FILE');
		});
	});
});
