// R-M4 §2 refusal texts at the unit layer (docs/test-plans/M4-S2.md, carry-forward 4; M4-AC20/AC21's text rule). withApi rejects
// with the gate's OWN error objects (packages/headless/src/apiQueue.ts SyncingError and ShuttingDownError, constructed here exactly
// as the gate does), and the MCP tool result must be an isError result (HTTP 200) with the error's text then ` Nothing was
// changed.`. Today every gate error is `Internal error` (sdkServer.ts).
//   rt01 SyncingError(12) → `Notestead is syncing with the Joplin Server; retry in 12 s. Nothing was changed.`
//   rt02 the search hold, SyncingError(7, 'The search index is still catching up after the sync') →
//        `The search index is still catching up after the sync; retry in 7 s. Nothing was changed.` (M4-AC21's exact text)
//   rt03 ShuttingDownError → `Notestead is shutting down. Nothing was changed.`
//   rt04 control: any other error (a TypeError naming internals) → `Internal error`, never the error's text.
//   Each in both modes, HTTP 200 and a JSON-RPC result (never a JSON-RPC error).
//   rt06 (R-S1b §6) the REST fallback maps the gateway's 503 answers the same way: `{"error":"The gateway is busy with other large
//        requests; retry in 5 s"}` (Retry-After: 5) and `{"error":"Notestead is syncing with the Joplin Server; retry in 12 s"}` →
//        isError with that text plus ` Nothing was changed.`, for a read and a write tool. Control: a 500 whose body names internals →
//        `Internal error`, the body not relayed.
//   rt05 the same mapping for an injected tool (the S1a `tools` option), read and write: the rule lives in the server, not in
//        the S2 registry. Today: `Internal error` for all four.
import { afterEach, describe, expect, test } from '@jest/globals';
import { join } from 'node:path';
import { findRepoRoot } from '../../support/repoRoot.ts';
import { refusalText } from '../../support/m4s2Tools.ts';
import { startS2, texts, tool } from './support.ts';
import type { S2UnderTest } from './support.ts';
import type { McpTool } from '../m4-s1a/support.ts';

interface GateModule {
	SyncingError: new (retryAfter: number, what?: string) => Error;
	ShuttingDownError: new () => Error;
}
const gate = async (): Promise<GateModule> => (await import(join(findRepoRoot(), 'packages', 'headless', 'src', 'apiQueue.ts'))) as GateModule;

describe('M4-S2 R-M4 §2 refusal texts (unit)', () => {
	let s: S2UnderTest | undefined;
	afterEach(async () => {
		await s?.close();
		s = undefined;
	});

	test('rt05 the mapping holds for injected tools too (read and write): the rule is the server\'s, not the registry\'s', async () => {
		const { SyncingError, ShuttingDownError } = await gate();
		let next: Error | undefined;
		const injected = (name: string, write: boolean): McpTool => ({
			name, description: name, inputSchema: { type: 'object', properties: {} }, write,
			run: async () => ({ content: [{ type: 'text' as const, text: 'ran' }] }),
		});
		s = await startS2({ reject: () => next, tools: [injected('nst_read', false), injected('nst_write', true)] });
		const cases: [Error, string, string][] = [
			[new SyncingError(12), 'nst_read', refusalText('Notestead is syncing with the Joplin Server; retry in 12 s')],
			[new SyncingError(7, 'The search index is still catching up after the sync'), 'nst_read', refusalText('The search index is still catching up after the sync; retry in 7 s')],
			[new ShuttingDownError(), 'nst_write', refusalText('Notestead is shutting down')],
			[new TypeError('nstleak'), 'nst_write', 'Internal error'],
		];
		const out: Record<string, unknown>[] = [];
		for (const [error, name] of cases) {
			next = error;
			const a = await tool(s, name);
			out.push({ name, status: a.status, isError: a.result?.isError, text: texts(a) });
		}
		expect(out).toEqual(cases.map(([, name, want]) => ({ name, status: 200, isError: true, text: [want] })));
	});

	test('rt06 (R-S1b §6) the fallback maps the gateway\'s 503 bodies to their text plus " Nothing was changed."; control: a 500 is "Internal error"', async () => {
		s = await startS2({ passthrough: false });
		const cases: [{ status: number; body: string; headers?: Record<string, string> }, string][] = [
			[{ status: 503, body: '{"error":"The gateway is busy with other large requests; retry in 5 s"}', headers: { 'Retry-After': '5' } }, refusalText('The gateway is busy with other large requests; retry in 5 s')],
			[{ status: 503, body: '{"error":"Notestead is syncing with the Joplin Server; retry in 12 s"}', headers: { 'Retry-After': '12' } }, refusalText('Notestead is syncing with the Joplin Server; retry in 12 s')],
			[{ status: 500, body: '{"error":"SQLITE_BUSY /data/profile/database.sqlite nstleak"}' }, 'Internal error'],
		];
		const out: Record<string, unknown>[] = [];
		const want: Record<string, unknown>[] = [];
		for (const [answer, expected] of cases) {
			s.stub.set({ restAnswer: answer });
			for (const [name, args] of [['list_notebooks', {}], ['create_notebook', { title: 'rt06' }]] as [string, Record<string, unknown>][]) {
				const a = await tool(s, name, args);
				out.push({ status: answer.status, name, http: a.status, isError: a.result?.isError, text: texts(a), leaked: a.raw.includes('nstleak') });
				want.push({ status: answer.status, name, http: 200, isError: true, text: [expected], leaked: false });
			}
		}
		expect(out).toEqual(want);
	});

	for (const [mode, passthrough] of [['passthrough', true], ['fallback', false]] as [string, boolean][]) {
		test(`rt01-rt04 (${mode}) the gate's refusals become isError results with their own text plus " Nothing was changed."; other errors are "Internal error"`, async () => {
			const { SyncingError, ShuttingDownError } = await gate();
			let next: Error | undefined;
			s = await startS2({ passthrough, reject: () => next });
			if (passthrough) {
				next = undefined;
				expect(await s.capture()).toBe(true);
			}
			const cases: [string, Error, string, string][] = [
				['rt01', new SyncingError(12), 'read_note', refusalText('Notestead is syncing with the Joplin Server; retry in 12 s')],
				['rt02', new SyncingError(7, 'The search index is still catching up after the sync'), 'search_notes', 'The search index is still catching up after the sync; retry in 7 s. Nothing was changed.'],
				['rt03', new ShuttingDownError(), 'create_note', refusalText('Notestead is shutting down')],
				['rt04', new TypeError('cannot read /data/profile/database.sqlite nstleak'), 'list_tags', 'Internal error'],
			];
			const out: Record<string, unknown>[] = [];
			for (const [row, error, name, want] of cases) {
				next = error;
				const a = await tool(s, name, name === 'read_note' ? { id: '0123456789abcdef0123456789abcdef' } : name === 'search_notes' ? { query: 'x' } : name === 'create_note' ? { title: 'x' } : {});
				out.push({ row, status: a.status, rpcError: a.error ?? null, isError: a.result?.isError, text: texts(a), leaked: a.raw.includes('nstleak'), want });
			}
			expect(out.map(o => ({ row: o.row, status: o.status, rpcError: o.rpcError, isError: o.isError, text: o.text, leaked: o.leaked })))
				.toEqual(cases.map(([row, , , want]) => ({ row, status: 200, rpcError: null, isError: true, text: [want], leaked: false })));
		});
	}
});
