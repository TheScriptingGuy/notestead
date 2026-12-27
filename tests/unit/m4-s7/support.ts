// Unit harness for M4-S7 (docs/test-plans/M4-S7.md §Seams). The seams are loaded at run time, so a missing one is one clear
// "Missing seam" failure and the test sources type-check before the code exists:
//   Z1 packages/mcp/src/sanitizer.ts exports refusedTarget(text, { allowRemoteLinks }): string | undefined;
//   Z2 createMcpServer's config takes allowRemoteLinks?: boolean (default false) (tests/unit/m4-s2/support.ts passes it through);
//   Z3 notestead-mcp/data-api-client exports PostNotesBodyError (extends DataApiError) with `field`;
//   Z4 packages/headless loadConfig returns mcpAllowRemoteLinks: boolean (MCP_ALLOW_REMOTE_LINKS).
// The stdio bin session (raw newline-delimited JSON-RPC) is the one of tests/unit/m4-s2/stdio-fallback.test.ts.
import { spawn } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { waitFor } from '../../support/poll.ts';
import { findRepoRoot } from '../../support/repoRoot.ts';
import { mcpSourceBin } from '../../support/m5s7.ts';
import type { Stub } from '../m4-s2/support.ts';

export const repo = findRepoRoot();

// ---- Z1 the sanitizer ----

export type RefusedTarget = (text: string, options: { allowRemoteLinks: boolean }) => string | undefined;

export const sanitizerPath = join(repo, 'packages', 'mcp', 'src', 'sanitizer.ts');

export const loadSanitizer = async (): Promise<RefusedTarget> => {
	if (!existsSync(sanitizerPath)) throw new Error('Missing seam (docs/test-plans/M4-S7.md §Seams Z1): packages/mcp/src/sanitizer.ts does not exist');
	const mod = await import(sanitizerPath) as { refusedTarget?: unknown };
	if (typeof mod.refusedTarget !== 'function') throw new Error('Missing seam (M4-S7 §Seams Z1): packages/mcp/src/sanitizer.ts exports no refusedTarget(text, { allowRemoteLinks }): string | undefined');
	return mod.refusedTarget as RefusedTarget;
};

// ---- the stdio bin ----

const mcpDir = join(repo, 'packages', 'mcp');
// The TypeScript source entry (docs/test-plans/M5-S7.md P4): package.json's bin is the built JavaScript since M5-S7.
const bin = (): string => mcpSourceBin();

export interface StdioAnswer {
	id: number;
	result?: { content?: { type: string; text?: string }[]; isError?: boolean };
	error?: { code: number; message: string };
	raw: string;
}

// One bin session against the stub: initialize, initialized, then `requests` (ids from 2), every answer awaited (named deadlines), stdin
// ended, the exit awaited.
export const stdioSession = async (stub: Stub, requests: { method: string; params?: Record<string, unknown> }[], env: Record<string, string> = {}): Promise<StdioAnswer[]> => {
	const child: ChildProcess = spawn(process.execPath, [bin()], {
		cwd: mcpDir, stdio: ['pipe', 'pipe', 'pipe'],
		env: { PATH: process.env.PATH ?? '/usr/bin:/bin', NOTESTEAD_DATA_API_URL: stub.url, NOTESTEAD_DATA_API_TOKEN: 'a1b2c3d4e5f60718293a4b5c6d7e8f90', ...env },
	});
	let out = '';
	child.stdout?.setEncoding('utf8');
	child.stdout?.on('data', c => {
		out += c;
	});
	child.stderr?.resume();
	const exited = new Promise(resolve => child.once('exit', resolve));
	const send = (m: Record<string, unknown>): void => {
		child.stdin?.write(`${JSON.stringify({ jsonrpc: '2.0', ...m })}\n`);
	};
	const answers = (): StdioAnswer[] => out.split('\n').filter(l => l.startsWith('{')).map(l => ({ ...(JSON.parse(l) as Omit<StdioAnswer, 'raw'>), raw: l }));
	const failFast = (): string | undefined => (child.exitCode === null ? undefined : `the bin exited ${child.exitCode}`);
	try {
		send({ id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'nst-s7', version: '0' } } });
		await waitFor('the stdio initialize answer', async () => (answers().some(a => a.id === 1) ? true : undefined), { timeoutMs: 60_000, intervalMs: 50, failFast });
		send({ method: 'notifications/initialized' });
		requests.forEach((r, i) => send({ id: i + 2, method: r.method, params: r.params ?? {} }));
		await waitFor('every stdio answer', async () => (requests.every((_r, i) => answers().some(a => a.id === i + 2)) ? true : undefined), { timeoutMs: 60_000, intervalMs: 50, failFast });
	} finally {
		child.stdin?.end();
		if (child.exitCode === null) {
			await waitFor('the stdio bin to exit after stdin ends', async () => (child.exitCode !== null || child.signalCode !== null ? true : undefined), { timeoutMs: 10_000, intervalMs: 50 }).catch(() => child.kill('SIGKILL'));
		}
		await exited;
	}
	return requests.map((_r, i) => answers().find(a => a.id === i + 2) as StdioAnswer);
};

export const stdioCall = (name: string, args: Record<string, unknown> = {}): { method: string; params: Record<string, unknown> } => ({ method: 'tools/call', params: { name, arguments: args } });
export const stdioTexts = (a: StdioAnswer | undefined): string => (a?.result?.content ?? []).map(c => c.text ?? '').join('\n');

// The bin started with `env` and stdin left open: its exit code and stderr (a bad configuration exits 64 before stdin is read). If it is
// still running when the named deadline passes, it is killed and the code is null.
export const exitOf = async (env: Record<string, string>): Promise<{ code: number | null; stderr: string }> => {
	const child = spawn(process.execPath, [bin()], { cwd: mcpDir, stdio: ['pipe', 'pipe', 'pipe'], env: { PATH: process.env.PATH ?? '/usr/bin:/bin', ...env } });
	let stderr = '';
	child.stderr?.setEncoding('utf8');
	child.stderr?.on('data', c => {
		stderr += c;
	});
	child.stdout?.resume();
	const exited = new Promise(resolve => child.once('exit', resolve));
	await waitFor('the stdio bin to exit on its configuration', async () => (child.exitCode !== null || child.signalCode !== null ? true : undefined), { timeoutMs: 15_000, intervalMs: 50 }).catch(() => child.kill('SIGKILL'));
	await exited;
	child.stdin?.end();
	return { code: child.exitCode, stderr };
};
