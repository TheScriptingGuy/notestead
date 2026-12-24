// R-M4 §2 refusal texts at the unit layer, with ADR-0004 R-S2 §5's seam (docs/test-plans/M4-S2.md, carry-forward 4; M4-AC20/AC21's
// text rule). `createMcpServer({ describeRefusal })`: the supervisor injects a mapper that recognises the gate's classes by
// `instanceof` and returns the refusal's first part; `mcp` appends ` Nothing was changed.`; `undefined` (or no mapper) gives the
// fixed `Internal error`. withApi rejects with the gate's OWN error objects (packages/headless/src/apiQueue.ts), constructed as the
// gate does. Today every gate error is `Internal error` (sdkServer.ts).
//   rt01 SyncingError(12) → `Notestead is syncing with the Joplin Server; retry in 12 s. Nothing was changed.`
//   rt02 the search hold, SyncingError(7, 'The search index is still catching up after the sync') →
//        `The search index is still catching up after the sync; retry in 7 s. Nothing was changed.` (M4-AC21's exact text)
//   rt03 ShuttingDownError → `Notestead is shutting down. Nothing was changed.`
//   rt04 control: any other error (a TypeError naming internals) → `Internal error`, never the error's text.
//   rt01–rt04 in both modes with the supervisor's real mapper (headless `describeRefusal`), HTTP 200 and a JSON-RPC result.
//   rt05 (R-S2 §5, the `mcp` row) an injected tool, read and write: an injected mapper's text plus the suffix is the result; a mapper
//        answering undefined gives `Internal error`; with NO mapper even the gate's real SyncingError gives `Internal error` (mcp
//        recognises nothing by itself: no duck typing).
//   rt06 (R-S2 §5, NEG of duck typing) in the supervisor's server (fallback, the real mapper), a Data API answer of 503 with a JSON
//        `error` (the gateway's shape) or a 500 naming internals is not a refusal: `Internal error`, the body not relayed. (stdio's own
//        mapper for the gateway's 503s is `sd02`.)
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
	describeRefusal?: (error: unknown) => string | undefined;
}
const gate = async (): Promise<GateModule> => (await import(join(findRepoRoot(), 'packages', 'headless', 'src', 'apiQueue.ts'))) as GateModule;
// The supervisor's mapper (plan §Seams M6: exported by packages/headless/src/apiQueue.ts beside the classes it recognises).
const supervisorMapper = async (): Promise<(error: unknown) => string | undefined> => {
	const m = await gate();
	if (typeof m.describeRefusal !== 'function') throw new Error('Missing seam (M4-S2 plan §Seams M6, ADR-0004 R-S2 §5): packages/headless/src/apiQueue.ts exports no describeRefusal(error): string | undefined');
	return m.describeRefusal;
};

describe('M4-S2 R-M4 §2 refusal texts (unit)', () => {
	let s: S2UnderTest | undefined;
	afterEach(async () => {
		await s?.close();
		s = undefined;
	});

	test('rt05 (R-S2 §5) an injected mapper\'s text plus the suffix is the result; undefined is "Internal error"; no mapper: even a real SyncingError is "Internal error"', async () => {
		const { SyncingError } = await gate();
		class NstRefusal extends Error {}
		let next: Error | undefined;
		const injected = (name: string, write: boolean): McpTool => ({
			name, description: name, inputSchema: { type: 'object', properties: {} }, write,
			run: async () => ({ content: [{ type: 'text' as const, text: 'ran' }] }),
		});
		const tools = [injected('nst_read', false), injected('nst_write', true)];
		s = await startS2({ reject: () => next, tools, describeRefusal: e => (e instanceof NstRefusal ? `nst mapped refusal ${e.message}` : undefined) });
		const out: Record<string, unknown>[] = [];
		for (const [error, name] of [[new NstRefusal('one'), 'nst_read'], [new NstRefusal('two'), 'nst_write'], [new TypeError('nstleak'), 'nst_write']] as [Error, string][]) {
			next = error;
			const a = await tool(s, name);
			out.push({ name, status: a.status, isError: a.result?.isError, text: texts(a), leaked: a.raw.includes('nstleak') });
		}
		await s.close();
		s = await startS2({ reject: () => next, tools });
		next = new SyncingError(12);
		const unmapped = await tool(s, 'nst_read');
		expect({ out, unmapped: { isError: unmapped.result?.isError, text: texts(unmapped) } }).toEqual({
			out: [
				{ name: 'nst_read', status: 200, isError: true, text: ['nst mapped refusal one. Nothing was changed.'], leaked: false },
				{ name: 'nst_write', status: 200, isError: true, text: ['nst mapped refusal two. Nothing was changed.'], leaked: false },
				{ name: 'nst_write', status: 200, isError: true, text: ['Internal error'], leaked: false },
			],
			unmapped: { isError: true, text: ['Internal error'] },
		});
	});

	test('rt06 (R-S2 §5 NEG) in the supervisor\'s server a Data API 503 with a JSON error, or a 500, is not a refusal: "Internal error", nothing relayed', async () => {
		s = await startS2({ passthrough: false, describeRefusal: await supervisorMapper() });
		const answers = [
			{ status: 503, body: '{"error":"The gateway is busy with other large requests; retry in 5 s nstleak"}', headers: { 'Retry-After': '5' } },
			{ status: 503, body: '{"error":"Notestead is syncing with the Joplin Server; retry in 12 s nstleak"}', headers: { 'Retry-After': '12' } },
			{ status: 500, body: '{"error":"SQLITE_BUSY /data/profile/database.sqlite nstleak"}' },
		];
		const out: Record<string, unknown>[] = [];
		const want: Record<string, unknown>[] = [];
		for (const answer of answers) {
			s.stub.set({ restAnswer: answer });
			for (const [name, args] of [['list_notebooks', {}], ['create_notebook', { title: 'rt06' }]] as [string, Record<string, unknown>][]) {
				const a = await tool(s, name, args);
				out.push({ status: answer.status, name, http: a.status, isError: a.result?.isError, text: texts(a), leaked: a.raw.includes('nstleak') });
				want.push({ status: answer.status, name, http: 200, isError: true, text: ['Internal error'], leaked: false });
			}
		}
		// Control: the stub really answered (the calls reached REST).
		expect(s.stub.requests.filter(r => r.path !== '/mcp').length).toBeGreaterThan(0);
		expect(out).toEqual(want);
	});

	for (const [mode, passthrough] of [['passthrough', true], ['fallback', false]] as [string, boolean][]) {
		test(`rt01-rt04 (${mode}) the gate's refusals become isError results with their own text plus " Nothing was changed."; other errors are "Internal error"`, async () => {
			const { SyncingError, ShuttingDownError } = await gate();
			let next: Error | undefined;
			// D1: the supervisor's real mapper (R-S2 §5); without it mcp maps nothing (rt05).
			s = await startS2({ passthrough, reject: () => next, describeRefusal: await supervisorMapper() });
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
