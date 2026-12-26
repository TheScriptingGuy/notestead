// ADR-0004 R-S2 §4 and §5 (stdio) at the unit layer (docs/test-plans/M4-S2.md): the stdio bin of packages/mcp, spawned, against the stub
// Data API (support.ts), which offers a working upstream `/mcp` (so a bin that tried the passthrough would succeed at it).
// Raw newline-delimited JSON-RPC on stdin/stdout.
//   sd01 stdio serves the REST fallback only: tools/list holds the ten names with the tool table's annotations (openWorldHint
//        false included, R-S2 §2); list_notebooks, read_note, search_notes, read_image and create_note are answered (results, not
//        errors) and reached REST (GET /folders, GET /notes/:id, GET /search); the stub saw NO request to /mcp, for tools/list
//        or any call.
//   sd02 stdio's own mapper (R-S2 §5): a Data API answer of 503 with a JSON `error` (the gateway's busy and syncing answers) →
//        isError with that text plus ` Nothing was changed.`; NEG: a 503 that is not JSON, and a 500 with a marker → `Internal
//        error`, nothing relayed.
import { afterEach, describe, expect, jest, test } from '@jest/globals';
import { spawn } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import { join } from 'node:path';
import { waitFor } from '../../support/poll.ts';
import { findRepoRoot } from '../../support/repoRoot.ts';
import { mcpSourceBin } from '../../support/m5s7.ts';
import { allowList, refusalText, toolTable } from '../../support/m4s2Tools.ts';
import { gapTools } from '../../support/m4s3TodoTools.ts';
import { startStub } from './support.ts';
import type { Stub } from './support.ts';

jest.setTimeout(120_000);

const mcpDir = join(findRepoRoot(), 'packages', 'mcp');
// The TypeScript source entry (docs/test-plans/M5-S7.md P4): package.json's bin is the built JavaScript since M5-S7.
const bin = (): string => mcpSourceBin();

interface Answer {
	id: number;
	result?: { tools?: Record<string, unknown>[]; content?: { type: string; text?: string; mimeType?: string }[]; isError?: boolean };
	error?: { code: number; message: string };
	raw: string;
}

// One bin session: initialize, initialized, then `requests` (ids from 2), waits for every answer, ends stdin, waits for the exit.
const session = async (stub: Stub, requests: { method: string; params?: Record<string, unknown> }[]): Promise<Answer[]> => {
	const child: ChildProcess = spawn(process.execPath, [bin()], {
		cwd: mcpDir, stdio: ['pipe', 'pipe', 'pipe'],
		env: { PATH: process.env.PATH ?? '/usr/bin:/bin', NOTESTEAD_DATA_API_URL: stub.url, NOTESTEAD_DATA_API_TOKEN: 'a1b2c3d4e5f60718293a4b5c6d7e8f90' },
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
	const answers = (): Answer[] => out.split('\n').filter(l => l.startsWith('{')).map(l => ({ ...(JSON.parse(l) as Omit<Answer, 'raw'>), raw: l }));
	const failFast = (): string | undefined => (child.exitCode === null ? undefined : `the bin exited ${child.exitCode}`);
	try {
		send({ id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'nst-sd', version: '0' } } });
		await waitFor('the initialize answer', async () => (answers().some(a => a.id === 1) ? true : undefined), { timeoutMs: 60_000, intervalMs: 50, failFast });
		send({ method: 'notifications/initialized' });
		requests.forEach((r, i) => send({ id: i + 2, method: r.method, params: r.params ?? {} }));
		await waitFor('every answer', async () => (requests.every((_r, i) => answers().some(a => a.id === i + 2)) ? true : undefined), { timeoutMs: 60_000, intervalMs: 50, failFast });
	} finally {
		child.stdin?.end();
		if (child.exitCode === null) {
			await waitFor('the bin to exit after stdin ends', async () => (child.exitCode !== null || child.signalCode !== null ? true : undefined), { timeoutMs: 10_000, intervalMs: 50 }).catch(() => child.kill('SIGKILL'));
		}
		await exited;
	}
	return requests.map((_r, i) => answers().find(a => a.id === i + 2) as Answer);
};
const call = (name: string, args: Record<string, unknown> = {}): { method: string; params: Record<string, unknown> } => ({ method: 'tools/call', params: { name, arguments: args } });
const texts = (a: Answer | undefined): string[] => (a?.result?.content ?? []).map(c => c.text ?? '');

describe('M4-S2 R-S2 §4/§5 stdio serves the REST fallback only (unit, the bin against the stub)', () => {
	let stub: Stub | undefined;
	afterEach(async () => {
		await stub?.close();
		stub = undefined;
	});

	test('sd01 the ten names with the table\'s annotations; the calls are answered through REST; no request ever reaches /mcp', async () => {
		stub = await startStub({ upstream: 'up' });
		const folder = 'f0000000000000000000000000000011';
		const note = 'a0000000000000000000000000000011';
		stub.folders.set(folder, { id: folder, title: 'sd01 notebook', parent_id: '', encryption_applied: 0 });
		stub.notes.set(note, { id: note, title: 'sd01 note', body: 'sd01 body', parent_id: folder, encryption_applied: 0 });
		const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
		const rid = 'b0000000000000000000000000000011';
		stub.resources.set(rid, { id: rid, title: 'p.png', mime: 'image/png', size: png.length });
		stub.files.set(rid, png);
		const [list, ...calls] = await session(stub, [
			{ method: 'tools/list' }, call('list_notebooks'), call('read_note', { id: note }), call('search_notes', { query: 'sd01' }), call('read_image', { id: rid }),
			call('create_note', { title: 'sd01 created', body: 'x', notebook_id: folder }),
		]);
		const paths = stub.requests.map(r => `${r.method} ${r.path.replace(/[0-9a-f]{32}/g, ':id')}`);
		expect({
			tools: [...(list?.result?.tools ?? [])].map(t => ({ name: t.name, annotations: t.annotations })).sort((a, b) => String(a.name).localeCompare(String(b.name))),
			answered: calls.map(c => ({ error: c?.error ?? null, isError: c?.result?.isError === true })),
			rest: ['GET /folders', 'GET /notes/:id', 'GET /search'].map(p => paths.includes(p)),
			mcp: paths.filter(p => p.endsWith(' /mcp')),
		}).toEqual({
			// M4-S3, M4-S4: plus the gap tools (REST, served by stdio as well).
			tools: [...toolTable, ...gapTools].map(t => ({ name: t.name, annotations: t.annotations })).sort((a, b) => a.name.localeCompare(b.name)),
			answered: calls.map(() => ({ error: null, isError: false })),
			rest: [true, true, true],
			mcp: [],
		});
		expect(allowList.length).toBe(10);
	});

	test('sd02 stdio maps the gateway\'s 503 JSON answers to their text plus " Nothing was changed."; NEG a non-JSON 503 and a 500 are "Internal error"', async () => {
		stub = await startStub({ upstream: 'up' });
		const cases: [{ status: number; body: string; headers?: Record<string, string> }, string][] = [
			[{ status: 503, body: '{"error":"The gateway is busy with other large requests; retry in 5 s"}', headers: { 'Retry-After': '5' } }, refusalText('The gateway is busy with other large requests; retry in 5 s')],
			[{ status: 503, body: '{"error":"Notestead is syncing with the Joplin Server; retry in 12 s"}', headers: { 'Retry-After': '12' } }, refusalText('Notestead is syncing with the Joplin Server; retry in 12 s')],
			[{ status: 503, body: 'Service Unavailable nstmarker', headers: { 'Content-Type': 'text/plain' } }, 'Internal error'],
			[{ status: 500, body: '{"error":"SQLITE_BUSY nstmarker"}' }, 'Internal error'],
		];
		const out: Record<string, unknown>[] = [];
		for (const [answer] of cases) {
			stub.set({ restAnswer: answer });
			const [read, write] = await session(stub, [call('list_notebooks'), call('create_notebook', { title: 'sd02' })]);
			out.push({ status: answer.status, read: { isError: read?.result?.isError, text: texts(read) }, write: { isError: write?.result?.isError, text: texts(write) }, leaked: [read, write].some(a => a?.raw.includes('nstmarker')) });
		}
		expect(out).toEqual(cases.map(([answer, want]) => ({ status: answer.status, read: { isError: true, text: [want] }, write: { isError: true, text: [want] }, leaked: false })));
	});
});
