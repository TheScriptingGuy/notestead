// M5-S7 shared pieces (docs/test-plans/M5-S7.md; M5.md M5-AC17; ADR-0006 R-M5 §1 C-P2, C-P3, C-P7 m3; ADR-0004; ADR-0010).
// The expected values are the spec: they are never read from packages/mcp/package.json (a test that reads its expectation from the
// file it checks proves nothing). Shared by Jest (CommonJS through ts-jest): no __dirname, no import.meta.
import { spawn } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import { existsSync } from 'node:fs';
import { createServer } from 'node:http';
import type { IncomingMessage, Server, ServerResponse } from 'node:http';
import type { AddressInfo, Socket } from 'node:net';
import { join } from 'node:path';
import { waitFor } from './poll.ts';
import { findRepoRoot } from './repoRoot.ts';

export const mcpDir = (): string => join(findRepoRoot(), 'packages', 'mcp');
export const packageName = 'notestead-mcp';
export const binName = 'notestead-mcp';
// ADR-0006 R-M5-S7 §1: in the GitHub login's case (the MCP Registry matches the publish permission case-sensitively).
export const expectedMcpName = 'io.github.TheScriptingGuy/notestead';
// ADR-0006 R-M5-S7 §2: the form `npm publish` normalises to (nothing auto-corrected), with the package's folder.
export const expectedRepository = { type: 'git', url: 'git+https://github.com/TheScriptingGuy/notestead.git', directory: 'packages/mcp' };
// R-M5-S7 §5: esbuild's single output file, the bin.
export const expectedBinPath = 'dist/notestead-mcp.js';
// R-M5-S7 §10: the published manifest's only export.
export const expectedPackedExports = { './package.json': './package.json' };
export const expectedLicense = 'AGPL-3.0-or-later';
// The unofficial notice (ADR-0010; M5-AC1 (c)): every pattern must match the description.
export const unofficialNotice: RegExp[] = [/unofficial/i, /not affiliated/i, /JOPLIN SAS/];
// ADR-0006 R-M5-S7 §3: the stdio bin's per-request timeout, whole seconds, 1-600, default 120.
export const timeoutEnv = 'NOTESTEAD_DATA_API_TIMEOUT';
export const timeoutDefaultSeconds = 120;
export const timeoutMaxSeconds = 600;
// R-M5-S7 §9: the variables `--help` names.
export const helpVariables = ['NOTESTEAD_DATA_API_URL', 'NOTESTEAD_DATA_API_TOKEN', 'NOTESTEAD_DATA_API_TOKEN_FILE', 'NOTESTEAD_DATA_API_TIMEOUT', 'NOTESTEAD_TIMEZONE', 'NOTESTEAD_ALLOW_REMOTE_LINKS', 'NOTESTEAD_ALLOW_PERMANENT_DELETE'];
// R-M5-S7 §11: the whole text of the isError answer when the Data API at `origin` (scheme://host:port) gives no answer within `seconds`.
// No "Nothing was changed.": a write may have reached the server.
export const timeoutText = (origin: string, seconds: number): string => `the Joplin Data API at ${origin} did not answer within ${seconds} s; the call may or may not have been applied. Check that Joplin is running (or raise NOTESTEAD_DATA_API_TIMEOUT), and read before you retry a write.`;
export const testToken = 'a1b2c3d4e5f60718293a4b5c6d7e8f90';

// Provisional P4 (plan, Q5): the TypeScript source entry of the stdio bin stays at packages/mcp/bin/notestead-mcp.ts. The dev-layer
// suites (M4-S1b, S2, S7, S9) run it with Node's type stripping, so `corepack yarn test` needs no build; the built JavaScript bin
// that `package.json` names is proven by the M5-S7 packed-tarball suite.
export const mcpSourceBin = (): string => {
	const path = join(mcpDir(), 'bin', 'notestead-mcp.ts');
	if (!existsSync(path)) throw new Error('Missing seam (docs/test-plans/M5-S7.md P4): the stdio bin\'s TypeScript source entry packages/mcp/bin/notestead-mcp.ts does not exist');
	return path;
};

export interface StubSeen {
	method: string;
	path: string;
	tokenLast: boolean;
}

// A Data API stand-in on 127.0.0.1. `hang`: it accepts the connection, reads the request and never answers (an unresponsive Data
// API, not a refused one). `answer`: every GET answers an empty page (`{"items":[],"has_more":false}`), the positive control.
export interface DataApiStub {
	url: string;
	host: string;
	seen: StubSeen[];
	close: () => Promise<void>;
}

export const startDataApiStub = async (mode: 'hang' | 'answer'): Promise<DataApiStub> => {
	const seen: StubSeen[] = [];
	const sockets = new Set<Socket>();
	const server: Server = createServer((req: IncomingMessage, res: ServerResponse) => {
		const url = new URL(req.url ?? '/', 'http://stub');
		const keys = [...url.searchParams.keys()];
		seen.push({ method: req.method ?? '', path: url.pathname, tokenLast: keys[keys.length - 1] === 'token' });
		req.resume();
		if (mode === 'hang') return;
		res.writeHead(200, { 'Content-Type': 'application/json' });
		res.end(JSON.stringify({ items: [], has_more: false }));
	});
	server.on('connection', s => {
		sockets.add(s);
		s.once('close', () => sockets.delete(s));
	});
	await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
	const port = (server.address() as AddressInfo).port;
	return {
		url: `http://127.0.0.1:${port}`,
		host: `127.0.0.1:${port}`,
		seen,
		close: async () => {
			for (const s of sockets) s.destroy();
			await new Promise<void>(resolve => server.close(() => resolve()));
		},
	};
};

export interface RpcAnswer {
	id: number;
	result?: { content?: { type: string; text?: string }[]; isError?: boolean; serverInfo?: { name?: string; version?: string }; tools?: unknown[] };
	error?: { code: number; message: string };
	// ms from the request being written to its answer being read
	elapsedMs: number;
}

export interface RawSession {
	// the answer to the `initialize` the session opened with
	initialize: RpcAnswer;
	request: (method: string, params?: Record<string, unknown>, opts?: { waitMs?: number }) => Promise<RpcAnswer>;
	stderr: () => string;
	stdoutLines: () => string[];
	end: () => Promise<{ code: number | null; signal: NodeJS.Signals | null }>;
	child: ChildProcess;
}

// The bin under raw newline-delimited JSON-RPC over stdio, timed per request. `initialize` + `notifications/initialized` are sent
// first. A request whose answer does not come within `waitMs` fails the test with "no answer (a hang)", never waits for ever.
export const rawSession = async (command: string, args: string[], env: Record<string, string>, cwd: string): Promise<RawSession> => {
	const child = spawn(command, args, { cwd, env, stdio: ['pipe', 'pipe', 'pipe'] });
	let out = '';
	let stderrText = '';
	child.stdout.setEncoding('utf8');
	child.stderr.setEncoding('utf8');
	child.stdout.on('data', c => {
		out += c;
	});
	child.stderr.on('data', c => {
		stderrText += c;
	});
	let closed = false;
	const exited = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>(resolve => child.once('close', (code, signal) => {
		closed = true;
		resolve({ code, signal });
	}));
	const lines = (): string[] => out.split('\n').filter(l => l.trim() !== '');
	const answers = (): { id?: unknown }[] => lines().flatMap(l => {
		try {
			return [JSON.parse(l) as { id?: unknown }];
		} catch {
			return [];
		}
	});
	let nextId = 1;
	// Judged once the bin's pipes have closed, so its last stderr lines are in the message.
	const failFast = (): string | undefined => (closed ? `the bin exited ${child.exitCode ?? child.signalCode}; stderr: ${stderrText.split('\n').filter(l => !/^\s+at /.test(l)).join('\n').slice(-800)}` : undefined);
	const request = async (method: string, params: Record<string, unknown> = {}, opts: { waitMs?: number } = {}): Promise<RpcAnswer> => {
		const id = nextId++;
		const started = performance.now();
		child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
		const answer = await waitFor(`the answer to ${method} (id ${id}); no answer means the bin hangs`, async () => answers().find(a => a.id === id), { timeoutMs: opts.waitMs ?? 30_000, intervalMs: 20, failFast });
		return { ...(answer as Omit<RpcAnswer, 'elapsedMs'>), elapsedMs: performance.now() - started };
	};
	let initialize: RpcAnswer;
	try {
		initialize = await request('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'nst-m5s7', version: '0' } }, { waitMs: 60_000 });
	} catch (error) {
		child.kill('SIGKILL');
		throw error;
	}
	child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' })}\n`);
	return {
		initialize, request, child,
		stderr: () => stderrText,
		stdoutLines: lines,
		end: async () => {
			child.stdin.end();
			if (child.exitCode === null && child.signalCode === null) {
				await waitFor('the bin to exit after stdin ends', async () => (child.exitCode !== null || child.signalCode !== null ? true : undefined), { timeoutMs: 10_000, intervalMs: 50 }).catch(() => child.kill('SIGKILL'));
			}
			return exited;
		},
	};
};

export const answerText = (a: RpcAnswer): string => (a.result?.content ?? []).map(c => c.text ?? '').join('\n');
