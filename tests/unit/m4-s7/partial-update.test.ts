// ADR-0004 R-S7 §1 (docs/test-plans/M4-S7.md, RED2): update_note's partial operations, serialised MCP writes, the full-body hint, and the
// body computed in upstream's order. The S2 registry against the stub Data API (tests/unit/m4-s2/support.ts), both modes. In the
// passthrough the stub's upstream applies update_note to its store as upstream does (body wins; else prepend, append, replace_text).
//   ms06 serialisation: call A (`body: "[x](java"`) is in flight with its write parked at the stub (a gate, not a timer); call B
//        (`append: "script:alert(6))"`) then enters its withApi and must make NO Data API request while A holds the in-process write lock
//        (a bounded window, holdsFor). A is released; B then reads A's body, the joined target is refused (isError naming it), and the
//        stored body holds no refused target. Without the lock B reads the old body, passes, and the two writes form `javascript:`.
//   ms07 a full `body` that repeats an https image the note already holds is refused with the flag unset, naming it, with the hint
//        `use append, prepend or replace_text to keep targets the note already has`. Control: the same image kept through `append`.
//   ms08 seam Z8 computeUpdatedBody(stored, args): body wins; else prepend, then append, then replace_text on the result of both (it
//        must match exactly once, counted with overlap, else it throws); empty prepend/append are skipped. ms08-fb: the fallback writes
//        exactly that body for a combined call (prepend + append + replace_text).
import { afterEach, describe, expect, test } from '@jest/globals';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { holdsFor, waitFor } from '../../support/poll.ts';
import { startS2, texts, tool } from '../m4-s2/support.ts';
import type { S2UnderTest, StubRequest } from '../m4-s2/support.ts';
import { repo } from './support.ts';

const folder = 'f0000000000000000000000000000081';
const note = 'a0000000000000000000000000000081';
const hint = 'use append, prepend or replace_text to keep targets the note already has';

type Mode = 'passthrough' | 'fallback';
const modes: Mode[] = ['passthrough', 'fallback'];

interface UpdateArgs {
	body?: string;
	prepend?: string;
	append?: string;
	replace_text?: { find: string; replace: string };
}

// Upstream's order (R-S7 §1; upstream:packages/lib/services/ai/tools/global/updateNote.ts:78-101 at cli-v3.7.1), for the stub's upstream.
const upstreamApply = (stored: string, args: UpdateArgs): string => {
	if (args.body !== undefined) return args.body;
	let next = stored;
	if (args.prepend) next = `${args.prepend}${next}`;
	if (args.append) next = `${next}${args.append}`;
	if (args.replace_text) next = next.replace(args.replace_text.find, args.replace_text.replace);
	return next;
};

const start = async (mode: Mode, seedBody: string): Promise<S2UnderTest> => {
	const s = await startS2({ passthrough: mode === 'passthrough' });
	s.stub.folders.set(folder, { id: folder, title: 'pu notebook', parent_id: '', encryption_applied: 0 });
	s.stub.notes.set(note, { id: note, title: 'pu note', body: seedBody, parent_id: folder, encryption_applied: 0 });
	if (mode === 'passthrough') {
		s.stub.set({
			onToolCall: (name, args, id) => {
				const item = s.stub.notes.get(String(args.id));
				if (name === 'update_note' && item) item.body = upstreamApply(String(item.body ?? ''), args as UpdateArgs);
				return { jsonrpc: '2.0', id, result: { content: [{ type: 'text', text: JSON.stringify({ id: args.id }) }] } };
			},
		});
		if (!await s.capture()) throw new Error('precondition: the passthrough did not capture upstream\'s tools/list');
	}
	return s;
};

const isWrite = (mode: Mode) => (r: { method: string; path: string; json?: unknown }): boolean => (mode === 'fallback'
	? r.method === 'PUT' && r.path.startsWith('/notes/')
	: r.path === '/mcp' && (r.json as { method?: string } | undefined)?.method === 'tools/call');
const writes = (s: S2UnderTest, mode: Mode): StubRequest[] => s.stub.requests.filter(isWrite(mode));

type ComputeUpdatedBody = (stored: string, args: UpdateArgs) => string;
const loadCompute = async (): Promise<ComputeUpdatedBody> => {
	const path = join(repo, 'packages', 'mcp', 'src', 'updateBody.ts');
	if (!existsSync(path)) throw new Error('Missing seam (docs/test-plans/M4-S7.md §Seams Z8): packages/mcp/src/updateBody.ts does not exist');
	const mod = await import(path) as { computeUpdatedBody?: unknown };
	if (typeof mod.computeUpdatedBody !== 'function') throw new Error('Missing seam (M4-S7 §Seams Z8): packages/mcp/src/updateBody.ts exports no computeUpdatedBody(stored, args): string');
	return mod.computeUpdatedBody as ComputeUpdatedBody;
};

describe('R-S7 §1 partial update_note: serialised writes, the full-body hint, upstream\'s order (unit, stub Data API)', () => {
	let s: S2UnderTest | undefined;
	afterEach(async () => {
		if (s) {
			s.stub.set({ hold: undefined });
			while (s.stub.held() > 0) s.stub.release();
			await s.close();
		}
		s = undefined;
	});

	for (const mode of modes) {
		test(`ms06 (${mode}) two concurrent update_note calls can't form a refused target: B waits for A's write, then is refused`, async () => {
			s = await start(mode, 'ms06-seed');
			const u = s;
			u.stub.set({ hold: isWrite(mode) });
			const pA = tool(u, 'update_note', { id: note, body: '[x](java' });
			await waitFor('A\'s write parked at the stub', async () => (u.stub.held() === 1 ? true : undefined), { timeoutMs: 30_000, intervalMs: 20 });
			const callsBefore = u.calls.length;
			const pB = tool(u, 'update_note', { id: note, append: 'script:alert(6))' });
			// If a check below fails while A and B are pending, the server closes under them in afterEach: their rejections belong to
			// this test, so they are settled here and never surface in the next one.
			const settled = Promise.allSettled([pA, pB]);
			let failure: unknown;
			try {
				await waitFor('B inside its withApi call', async () => (u.calls.length > callsBefore ? true : undefined), { timeoutMs: 30_000, intervalMs: 20 });
				const mark = u.stub.requests.length;
				await holdsFor('B makes no Data API request while A holds the write lock', async () => {
					const sent = u.stub.requests.slice(mark).map(r => `${r.method} ${r.path}`);
					return sent.length > 0 || u.stub.held() > 1 ? `B sent ${JSON.stringify(sent)} (parked: ${u.stub.held()})` : undefined;
				}, { windowMs: 1_500, intervalMs: 50 });
			} catch (error) {
				failure = error;
			}
			u.stub.set({ hold: undefined });
			while (u.stub.held() > 0) u.stub.release();
			await settled;
			if (failure !== undefined) throw failure;
			const [a, b] = await Promise.all([pA, pB]);
			expect({
				a: a.result?.isError === true,
				b: { isError: b.result?.isError === true, names: texts(b).join('\n').includes('alert(6)') },
				body: u.stub.notes.get(note)?.body,
				writes: writes(u, mode).length,
			}).toEqual({ a: false, b: { isError: true, names: true }, body: '[x](java', writes: 1 });
		});

		test(`ms07 (${mode}) a full body repeating a stored https image is refused with the hint; control: the image kept through append`, async () => {
			const stored = 'From my phone: ![](https://img.example/ms07.png)';
			s = await start(mode, stored);
			const full = await tool(s, 'update_note', { id: note, body: `${stored} edited` });
			const fullText = texts(full).join('\n');
			const afterFull = s.stub.notes.get(note)?.body;
			const kept = await tool(s, 'update_note', { id: note, append: ' edited' });
			expect({
				full: { isError: full.result?.isError === true, names: fullText.includes('img.example/ms07.png'), hint: fullText.includes(hint) },
				afterFull,
				kept: { isError: kept.result?.isError === true, writes: writes(s, mode).length },
				body: s.stub.notes.get(note)?.body,
			}).toEqual({ full: { isError: true, names: true, hint: true }, afterFull: stored, kept: { isError: false, writes: 1 }, body: `${stored} edited` });
		});
	}

	test('ms08 computeUpdatedBody follows upstream\'s order: body wins; prepend, append, then replace_text once; empty parts skipped', async () => {
		const compute = await loadCompute();
		const throws = (run: () => string): boolean => {
			try {
				run();
				return false;
			} catch {
				return true;
			}
		};
		expect({
			combined: compute('mid', { prepend: 'pre ', append: ' post', replace_text: { find: 'mid post', replace: 'MID' } }),
			bodyWins: compute('mid', { body: 'B', append: ' x', prepend: 'y ' }),
			emptySkipped: compute('mid', { prepend: '', append: '' }),
			missing: throws(() => compute('mid', { replace_text: { find: 'nope', replace: 'x' } })),
			overlap: throws(() => compute('aaa', { replace_text: { find: 'aa', replace: 'b' } })),
		}).toEqual({ combined: 'pre MID', bodyWins: 'B', emptySkipped: 'mid', missing: true, overlap: true });
	});

	test('ms08-fb the fallback writes upstream\'s combined body (prepend, append, then replace_text)', async () => {
		s = await start('fallback', 'mid');
		const a = await tool(s, 'update_note', { id: note, prepend: 'pre ', append: ' post', replace_text: { find: 'mid post', replace: 'MID [src](https://example.com/ms08)' } });
		expect({ isError: a.result?.isError === true, body: s.stub.notes.get(note)?.body }).toEqual({ isError: false, body: 'pre MID [src](https://example.com/ms08)' });
	});
});
