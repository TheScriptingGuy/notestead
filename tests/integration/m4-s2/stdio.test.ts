// M4-S2 integration suite for the stdio bin (docs/test-plans/M4-S2.md; M4.md §M4-S2 R-S1b §4; carry-forward 6; ADR-0004 R-M4 §1).
// The bin of packages/mcp against a real pinned CLI `server start` standing in for desktop Joplin (fresh profile, a fixture port, a
// throwaway token), as tests/integration/m4-s1b/stdio.test.ts. No containers. The official SDK client spawns the bin
// (tests/fixtures/m4-s2/stdio-call.mjs).
//   sx00 harness control: the stand-in accepts the token, refuses a wrong one (403), and holds the seeded notebook and note.
//   sx01 control for sx02/sx03: with the right URL and token, tools/list is exactly the ten allow-listed names; list_notebooks
//        lists the seeded notebook, read_note returns the seeded body; create_note of a 64 KiB non-ASCII body creates a note whose
//        body, read back through REST, has the same sha256 (M4-AC19 on stdio). No token on stderr or in any result.
//   sx02 R-S1b §4 an unreachable Data API (a free port): tools/list still answers; list_notebooks and read_note return an isError
//        result (HTTP-free: a JSON-RPC result, not an error) naming the cause (cannot reach / connection refused) and
//        NOTESTEAD_DATA_API_URL; never the token. The bin stays up: the second call answers too.
//   sx03 R-S1b §4 a token the Data API refuses (403): list_notebooks and create_note return isError naming the refusal and
//        NOTESTEAD_DATA_API_TOKEN; neither the wrong token nor the right one appears anywhere; nothing was created (REST).
//   sx04 carry-forward 6: stdin ending while a tools/call is in flight does not lose its answer. A holding proxy in front of the CLI
//        holds the bin's first Data API request; stdin is ended; the bin stays up while held (1 s window); once released, the
//        answer (a result listing the seeded notebook) is written to stdout, then the bin exits 0.
//   sx04b control: stdin ending with nothing in flight exits 0 promptly (≤ 10 s).
import { afterAll, beforeAll, describe, expect, jest, test } from '@jest/globals';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { holdsFor, waitFor } from '../../support/poll.ts';
import { findRepoRoot } from '../../support/repoRoot.ts';
import { mcpSourceBin } from '../../support/m5s7.ts';
import { fixturePort } from '../../support/fixturePort.ts';
import { stdioToolNames } from '../../support/m4s3TodoTools.ts';

jest.setTimeout(240_000);

const root = findRepoRoot();
const cli = join(root, 'packages', 'headless', 'node_modules', 'joplin', 'main.js');
const mcpDir = join(root, 'packages', 'mcp');
const client = join(root, 'tests', 'fixtures', 'm4-s2', 'stdio-call.mjs');
const urlVar = 'NOTESTEAD_DATA_API_URL';
const tokenVar = 'NOTESTEAD_DATA_API_TOKEN';
const sha256 = (s: string): string => createHash('sha256').update(s, 'utf8').digest('hex');

// The TypeScript source entry (docs/test-plans/M5-S7.md P4): package.json's bin is the built JavaScript since M5-S7.
const bin = (): string => mcpSourceBin();
const baseEnv = (): Record<string, string> => ({ PATH: process.env.PATH ?? '/usr/bin:/bin', HOME: process.env.HOME ?? tmpdir() });

interface CallOut {
	isError?: boolean;
	content?: { type: string; text?: string }[];
	rpcError?: string;
}
interface Out {
	ok: boolean;
	tools?: string[];
	calls?: CallOut[];
	error?: string;
	stderr: string;
	raw: string;
}
const text = (c: CallOut | undefined): string => (c?.content ?? []).map(x => x.text ?? '').join('\n');

describe('M4-S2 stdio bin: errors, M4-AC19 and stdin end against a CLI server start (integration)', () => {
	let profile = '';
	let url = '';
	let token = '';
	let server: ChildProcess | undefined;
	let folderId = '';
	let noteId = '';
	const noteBody = `M4-S2 stdio seed ${randomBytes(4).toString('hex')} Grüße`;

	const rest = async (method: string, path: string, body?: unknown): Promise<{ status: number; json: Record<string, unknown> }> => {
		const res = await fetch(`${url}${path}${path.includes('?') ? '&' : '?'}token=${token}`, { method, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
		const t = await res.text();
		let json: Record<string, unknown> = {};
		try {
			json = JSON.parse(t) as Record<string, unknown>;
		} catch {
			json = {};
		}
		return { status: res.status, json };
	};

	const run = (env: Record<string, string>, calls: { name: string; arguments?: Record<string, unknown> }[]): Out => {
		const r = spawnSync(process.execPath, [client], {
			cwd: root, input: JSON.stringify({ command: process.execPath, args: [bin()], env: { ...baseEnv(), ...env }, cwd: mcpDir, calls }),
			encoding: 'utf8', timeout: 180_000, killSignal: 'SIGKILL', maxBuffer: 64 * 1024 * 1024,
		});
		const line = r.stdout.split('\n').filter(l => l.startsWith('RESULT ')).pop();
		if (r.status !== 0 || !line) throw new Error(`the stdio client exited ${r.status} (signal ${r.signal}): ${r.stderr.split(token).join('<token>').slice(-1500)}`);
		return { ...(JSON.parse(line.slice('RESULT '.length)) as Omit<Out, 'raw'>), raw: line };
	};

	beforeAll(async () => {
		profile = mkdtempSync(join(tmpdir(), 'nst-m4s2-cli-'));
		const port = await fixturePort();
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
		folderId = String((await rest('POST', '/folders', { title: 'M4-S2 stdio notebook' })).json.id);
		noteId = String((await rest('POST', '/notes', { title: 'M4-S2 stdio note', parent_id: folderId })).json.id);
		await rest('PUT', `/notes/${noteId}`, { body: noteBody });
	});

	afterAll(async () => {
		if (server && server.exitCode === null) {
			const exited = new Promise(resolve => server?.once('exit', resolve));
			server.kill('SIGTERM');
			await exited;
		}
		if (profile) rmSync(profile, { recursive: true, force: true });
	});

	test('sx00 harness control: the stand-in accepts the token, refuses a wrong one, and holds the seeded notebook and note', async () => {
		const wrong = await fetch(`${url}/folders?token=${randomBytes(16).toString('hex')}`);
		const note = await rest('GET', `/notes/${noteId}?fields=id,parent_id,body`);
		expect({ wrong: wrong.status, note: note.status, parent: note.json.parent_id, body: note.json.body }).toEqual({ wrong: 403, note: 200, parent: folderId, body: noteBody });
	});

	test('sx01 control: the ten names; list_notebooks, read_note and a 64 KiB non-ASCII create_note work (sha256 equal through REST); no token anywhere', async () => {
		const big = `${'Ünïcødé 中文 😀 – '.repeat(3_000)}`.slice(0, 64 * 1024);
		const title = `M4-S2 stdio create ${randomBytes(4).toString('hex')}`;
		const r = run({ [urlVar]: url, [tokenVar]: token }, [
			{ name: 'list_notebooks' }, { name: 'read_note', arguments: { id: noteId } }, { name: 'create_note', arguments: { title, body: big, notebook_id: folderId } },
		]);
		const [list, read, create] = r.calls ?? [];
		let createdId = '';
		try {
			createdId = String((JSON.parse(text(create)) as { id?: string }).id ?? '');
		} catch {
			createdId = '';
		}
		const back = createdId ? await rest('GET', `/notes/${createdId}?fields=id,title,body,parent_id`) : { status: 0, json: {} };
		expect({
			ok: r.ok, error: r.error, tools: [...(r.tools ?? [])].sort(),
			list: { isError: list?.isError, hasFolder: text(list).includes(folderId) },
			read: { isError: read?.isError, hasBody: text(read).includes(noteBody) },
			create: { isError: create?.isError, status: back.status, title: back.json.title, parent: back.json.parent_id, sha: back.json.body === undefined ? null : sha256(String(back.json.body)) },
			leak: r.raw.includes(token) || r.stderr.includes(token),
		}).toEqual({
			ok: true, error: undefined, tools: [...stdioToolNames].sort(),
			list: { isError: false, hasFolder: true },
			read: { isError: false, hasBody: true },
			create: { isError: false, status: 200, title, parent: folderId, sha: sha256(big) },
			leak: false,
		});
	});

	test('sx02 an unreachable Data API: tools/list answers; each call is an isError result naming the cause and NOTESTEAD_DATA_API_URL; no token; the bin stays up', async () => {
		const dead = `http://127.0.0.1:${await fixturePort()}`;
		const r = run({ [urlVar]: dead, [tokenVar]: token }, [{ name: 'list_notebooks' }, { name: 'read_note', arguments: { id: noteId } }]);
		const calls = (r.calls ?? []).map(c => ({ rpcError: c.rpcError ?? null, isError: c.isError, namesVar: text(c).includes(urlVar), cause: /reach|refused|connect/i.test(text(c)) }));
		expect({ ok: r.ok, error: r.error, listed: (r.tools ?? []).length, calls, leak: r.raw.includes(token) || r.stderr.includes(token) }).toEqual({
			ok: true, error: undefined, listed: stdioToolNames.length,
			calls: [0, 1].map(() => ({ rpcError: null, isError: true, namesVar: true, cause: true })),
			leak: false,
		});
	});

	test('sx03 a token the Data API refuses (403): isError naming the refusal and NOTESTEAD_DATA_API_TOKEN; no token anywhere; nothing created', async () => {
		const wrong = randomBytes(16).toString('hex');
		const title = `M4-S2 stdio refused ${randomBytes(4).toString('hex')}`;
		const r = run({ [urlVar]: url, [tokenVar]: wrong }, [{ name: 'list_notebooks' }, { name: 'create_note', arguments: { title, body: 'x', notebook_id: folderId } }]);
		const calls = (r.calls ?? []).map(c => ({ rpcError: c.rpcError ?? null, isError: c.isError, namesVar: text(c).includes(tokenVar), cause: /refus|reject|403|invalid|not accepted/i.test(text(c)) }));
		const notes = await rest('GET', `/folders/${folderId}/notes?fields=id,title&limit=100`);
		expect({
			ok: r.ok, calls,
			leak: [wrong, token].filter(t => r.raw.includes(t) || r.stderr.includes(t)).length,
			listed: notes.status,
			created: ((notes.json.items ?? []) as { title: string }[]).filter(n => n.title === title).length,
		}).toEqual({ ok: true, calls: [0, 1].map(() => ({ rpcError: null, isError: true, namesVar: true, cause: true })), leak: 0, listed: 200, created: 0 });
	});

	describe('carry-forward 6: stdin end', () => {
		// A proxy in front of the CLI that holds the first Data API request (anything but GET /ping) until released.
		interface Holding {
			url: string;
			held: () => boolean;
			release: () => void;
			close: () => Promise<void>;
		}
		const holdingProxy = async (): Promise<Holding> => {
			let releaseFn: (() => void) | undefined;
			const gate = new Promise<void>(resolve => {
				releaseFn = resolve;
			});
			let held = false;
			let first = true;
			const forward = async (req: IncomingMessage, res: ServerResponse, body: Buffer): Promise<void> => {
				const target = `${url}${req.url ?? '/'}`;
				const up = await fetch(target, { method: req.method, ...(body.length > 0 ? { body } : {}), headers: { 'Content-Type': String(req.headers['content-type'] ?? 'application/json') } });
				const out = Buffer.from(await up.arrayBuffer());
				res.writeHead(up.status, { 'Content-Type': up.headers.get('content-type') ?? 'application/json', 'Content-Length': out.length });
				res.end(out);
			};
			const proxy: Server = createServer((req, res) => {
				const chunks: Buffer[] = [];
				req.on('data', c => chunks.push(c as Buffer));
				req.on('end', () => {
					const body = Buffer.concat(chunks);
					const hold = first && !(req.method === 'GET' && (req.url ?? '').startsWith('/ping'));
					if (hold) {
						first = false;
						held = true;
					}
					(hold ? gate : Promise.resolve()).then(() => forward(req, res, body)).catch(() => {
						res.destroy();
					});
				});
			});
			await new Promise<void>(resolve => proxy.listen(0, '127.0.0.1', resolve));
			return {
				url: `http://127.0.0.1:${(proxy.address() as AddressInfo).port}`,
				held: () => held,
				release: () => releaseFn?.(),
				close: () => new Promise<void>(resolve => {
					proxy.closeAllConnections();
					proxy.close(() => resolve());
				}),
			};
		};

		const spawnBin = (dataApiUrl: string): { child: ChildProcess; out: () => string; exit: Promise<number | null> } => {
			const child = spawn(process.execPath, [bin()], { cwd: mcpDir, env: { ...baseEnv(), [urlVar]: dataApiUrl, [tokenVar]: token }, stdio: ['pipe', 'pipe', 'pipe'] });
			let out = '';
			child.stdout?.setEncoding('utf8');
			child.stdout?.on('data', c => {
				out += c;
			});
			child.stderr?.resume();
			const exit = new Promise<number | null>(resolve => child.once('exit', code => resolve(code)));
			return { child, out: () => out, exit };
		};
		const send = (child: ChildProcess, m: Record<string, unknown>): void => {
			child.stdin?.write(`${JSON.stringify({ jsonrpc: '2.0', ...m })}\n`);
		};
		const handshake = async (b: ReturnType<typeof spawnBin>): Promise<void> => {
			send(b.child, { id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'nst-sx04', version: '0' } } });
			await waitFor('the initialize answer', async () => (b.out().includes('"id":1') ? true : undefined), { timeoutMs: 60_000, intervalMs: 100, failFast: () => (b.child.exitCode === null ? undefined : `the bin exited ${b.child.exitCode}`) });
			send(b.child, { method: 'notifications/initialized' });
		};

		test('sx04 stdin ending with a tools/call in flight: the bin stays up while the Data API answer is held, writes the answer, then exits 0', async () => {
			const proxy = await holdingProxy();
			const b = spawnBin(proxy.url);
			try {
				await handshake(b);
				send(b.child, { id: 2, method: 'tools/call', params: { name: 'list_notebooks', arguments: {} } });
				await waitFor('the bin\'s first Data API request to be held', async () => (proxy.held() ? true : undefined), {
					timeoutMs: 60_000, intervalMs: 50,
					failFast: () => {
						if (b.child.exitCode !== null) return `the bin exited ${b.child.exitCode}`;
						const early = b.out().split('\n').find(l => l.includes('"id":2'));
						return early ? `the tools/call was answered without a Data API request: ${early.slice(0, 300)}` : undefined;
					},
				});
				b.child.stdin?.end();
				await holdsFor('the bin stays up while its answer is in flight', async () => (b.child.exitCode === null && b.child.signalCode === null ? undefined : `the bin exited (${b.child.exitCode ?? b.child.signalCode}) with the tools/call answer unwritten`), { windowMs: 1_000, intervalMs: 50 });
				proxy.release();
				const code = await b.exit;
				const answer = b.out().split('\n').filter(l => l.includes('"id":2')).map(l => JSON.parse(l) as { result?: { isError?: boolean; content?: { text?: string }[] }; error?: unknown })[0];
				expect({ code, error: answer?.error ?? null, isError: answer?.result?.isError === true, hasFolder: (answer?.result?.content ?? []).some(c => (c.text ?? '').includes(folderId)) })
					.toEqual({ code: 0, error: null, isError: false, hasFolder: true });
			} finally {
				proxy.release();
				if (b.child.exitCode === null && b.child.signalCode === null) b.child.kill('SIGKILL');
				await b.exit;
				await proxy.close();
			}
		});

		test('sx04b control: stdin ending with nothing in flight exits 0 within 10 s', async () => {
			const b = spawnBin(url);
			try {
				await handshake(b);
				const ended = Date.now();
				b.child.stdin?.end();
				await waitFor('the bin to exit after stdin ends', async () => (b.child.exitCode !== null || b.child.signalCode !== null ? true : undefined), { timeoutMs: 10_000, intervalMs: 50 });
				expect({ code: await b.exit, within: Date.now() - ended <= 10_000 }).toEqual({ code: 0, within: true });
			} finally {
				if (b.child.exitCode === null && b.child.signalCode === null) b.child.kill('SIGKILL');
				await b.exit;
			}
		});
	});
});
