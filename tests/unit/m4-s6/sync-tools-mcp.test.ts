// M4-S6 at the packages/mcp layer (docs/test-plans/M4-S6.md; ADR-0004 Decision 3 `sync_now`/`sync_status`, Decision 4, R-M4 §1, §2;
// ADR-0003 A6 §4). The MCP server of packages/mcp with the S2 registry, served by a real node:http server, a stub Data API, and an
// injected fake of the supervisor's sync seam (plan §Seams S1: createMcpServer({ …, sync?: { status, syncNow, nextSyncEta } })).
// The cap (MCP_SYNC_WAIT_MAX), the cycle numbering and the join are the supervisor's: sync-now-supervisor.test.ts.
//   sn01 with `sync`: tools/list holds sync_now and sync_status with the table's annotations (tests/support/m4s6SyncTools.ts) beside the
//        ten; both are listed under MCP_READ_ONLY; neither counts as a write (MCP_RATE_LIMIT_WRITES=1: three calls, no 429).
//   sn02 NEG without `sync` (stdio's shape, R-M4 §1): neither is listed, and calling either is "unknown tool". Control: sn01.
//   sn03 sync_status returns exactly sync.status() (the /status body, cycle included); no withApi call; no write-result item.
//   sn04 sync_now passes `wait` to sync.syncNow (omitted → true, R-S6 §4) and returns its result object unchanged; no withApi call.
//   sn05 a failed cycle is reported, not an error: {state:'done', result:'failed', error:<label>} is a plain result (no isError).
//   wr01 every write tool, in both modes, ends its successful result with ONE more text item {"synced":false,"next_sync_eta":<eta>};
//        the eta is sync.nextSyncEta() read AFTER the call's withApi settled (the debounce is armed in withApi's finally, R-M4 §4).
//   wr02 NEG no item on read tools, on the sync tools, or on isError results of write tools (the read-only refusal, a gate refusal
//        through describeRefusal, an upstream isError result).
//   wr03 NEG without `sync` (stdio), write results carry no item (R-S6 §6). Control: wr01.
import { afterEach, describe, expect, test } from '@jest/globals';
import { allowList, readTools, writeTools } from '../../support/m4s2Tools.ts';
import { resultObject, syncItems, syncItemShape, syncToolNames, syncTools } from '../../support/m4s6SyncTools.ts';
import { gapReadNames, gapToolNames } from '../../support/m4s3TodoTools.ts';
import type { ContentItem } from '../../support/m4s6SyncTools.ts';
import { call, isUnknownTool, listNames, startS2, tool } from '../m4-s2/support.ts';
import type { RpcAnswer, S2Options, S2UnderTest } from '../m4-s2/support.ts';

interface FakeSync {
	status: () => Record<string, unknown>;
	syncNow: (wait: boolean) => Promise<Record<string, unknown>>;
	nextSyncEta: () => string | null;
	waits: boolean[];
	statusReads: number;
	events: string[];
}

const eta = '2026-12-25T09:00:30.000Z';
// A /status body as the supervisor would serve it (distinctive values, `cycle` and a lastSync with its cycle, R-S6 §2).
const statusBody = (): Record<string, unknown> => ({
	state: 'ready', apiUp: true, cliVersion: '3.7.1', syncVersion: 3, searchReady: true,
	lastSync: { startedAt: '2026-12-25T09:00:00.000Z', finishedAt: '2026-12-25T09:00:12.000Z', result: 'ok', cycle: 7 },
	lastSuccessAt: '2026-12-25T09:00:12.000Z', nextSyncAt: '2026-12-25T09:05:00.000Z', queuedRequests: 0, outageMsP50: 9000, outageMsP95: 9000, cycle: 7,
});

const fakeSync = (events: string[], nowResult: (wait: boolean) => Record<string, unknown> = wait => (wait
	? { state: 'done', cycle: 8, startedAt: '2026-12-25T09:01:00.000Z', finishedAt: '2026-12-25T09:01:11.000Z', result: 'ok' }
	: { state: 'running', cycle: 8 })): FakeSync => {
	const f: FakeSync = {
		waits: [], statusReads: 0, events,
		status: () => {
			f.statusReads++;
			return statusBody();
		},
		syncNow: async wait => {
			f.waits.push(wait);
			return nowResult(wait);
		},
		nextSyncEta: () => {
			events.push('eta');
			return eta;
		},
	};
	return f;
};

const content = (a: RpcAnswer): ContentItem[] => (a.result?.content ?? []) as ContentItem[];
const folderId = 'f6000000000000000000000000000001';
const noteFor = (i: number): string => `e60000000000000000000000000000${String(i).padStart(2, '0')}`;

// One successful call per write tool, on its own note (delete_note trashes its note; D2 of M4-S2).
const writeCalls = (s: S2UnderTest): [string, Record<string, unknown>][] => {
	s.stub.folders.set(folderId, { id: folderId, title: 'M4-S6 notebook', parent_id: '', encryption_applied: 0 });
	const own = (i: number): string => {
		const id = noteFor(i);
		s.stub.notes.set(id, { id, title: `M4-S6 note ${i}`, body: 'b', parent_id: folderId, encryption_applied: 0 });
		return id;
	};
	return [
		['create_note', { title: 'M4-S6 created', body: 'x', notebook_id: folderId }],
		['update_note', { id: own(1), append: ' more' }],
		['delete_note', { id: own(2) }],
		['manage_tags', { note_id: own(3), add: ['m4s6tag'] }],
		['create_notebook', { title: 'M4-S6 nb' }],
	];
};

describe('M4-S6 sync tools and the write-result item in packages/mcp (unit, stub Data API, fake sync seam)', () => {
	let s: S2UnderTest | undefined;
	afterEach(async () => {
		await s?.close();
		s = undefined;
	});

	const start = async (opts: S2Options & { withSync?: boolean } = {}): Promise<{ s: S2UnderTest; sync: FakeSync; events: string[] }> => {
		const events: string[] = [];
		const sync = fakeSync(events);
		const u = await startS2({ ...opts, events, ...(opts.withSync === false ? {} : { sync }) });
		if (opts.passthrough !== false) expect(await u.capture()).toBe(true);
		s = u;
		return { s: u, sync, events };
	};

	test('sn01 with `sync`: sync_now and sync_status are listed with the table\'s annotations, also under MCP_READ_ONLY; neither counts as a write', async () => {
		const { s: u } = await start({ writesPerMinute: 1 });
		const list = (await call(u, 'tools/list')).result?.tools ?? [];
		const listed = syncTools.map(row => {
			const t = list.find(x => x.name === row.name);
			return { name: row.name, annotations: t?.annotations ?? null, schemaType: (t?.inputSchema as { type?: unknown } | undefined)?.type ?? null };
		});
		const waitProp = ((list.find(x => x.name === 'sync_now')?.inputSchema as { properties?: Record<string, { type?: unknown }> } | undefined)?.properties ?? {}).wait?.type ?? null;
		const answers = [await tool(u, 'sync_now', { wait: false }), await tool(u, 'sync_now', { wait: false }), await tool(u, 'sync_status')];
		await u.close();
		s = undefined;
		const ro = await start({ readOnly: true });
		const roNames = await listNames(ro.s);
		expect({
			names: list.map(t => String(t.name)).sort(),
			listed,
			waitProp,
			limited: answers.map(a => ({ status: a.status, isError: a.result?.isError === true })),
			readOnly: roNames.sort(),
		}).toEqual({
			names: [...allowList, ...gapToolNames, ...syncToolNames].sort(),
			listed: syncTools.map(row => ({ name: row.name, annotations: row.annotations, schemaType: 'object' })),
			waitProp: 'boolean',
			limited: answers.map(() => ({ status: 200, isError: false })),
			readOnly: [...readTools, ...gapReadNames, ...syncToolNames].sort(),
		});
	});

	test('sn02 NEG without `sync` (stdio): neither sync tool is listed, and calling either is "unknown tool"', async () => {
		const { s: u, sync } = await start({ withSync: false });
		const names = await listNames(u);
		const now = await tool(u, 'sync_now', { wait: true });
		const status = await tool(u, 'sync_status');
		expect({ listed: names.filter(n => syncToolNames.includes(n as 'sync_now' | 'sync_status')), now: isUnknownTool(now), status: isUnknownTool(status), seamUsed: sync.waits.length + sync.statusReads })
			.toEqual({ listed: [], now: true, status: true, seamUsed: 0 });
	});

	test('sn03 sync_status returns exactly sync.status() (the /status body, cycle included); no withApi call; no write-result item', async () => {
		const { s: u, sync } = await start();
		const before = u.calls.length;
		const a = await tool(u, 'sync_status');
		expect({ status: a.status, rpcError: a.error?.message ?? null, isError: a.result?.isError === true, body: resultObject(content(a)), withApi: u.calls.length - before, reads: sync.statusReads, item: syncItems(content(a)).length })
			.toEqual({ status: 200, rpcError: null, isError: false, body: statusBody(), withApi: 0, reads: 1, item: 0 });
	});

	test('sn04 sync_now passes `wait` (omitted → true) to sync.syncNow and returns its result unchanged; no withApi call', async () => {
		const { s: u, sync } = await start();
		const before = u.calls.length;
		const omitted = await tool(u, 'sync_now');
		const waited = await tool(u, 'sync_now', { wait: true });
		const notWaited = await tool(u, 'sync_now', { wait: false });
		expect({
			rpcErrors: [omitted, waited, notWaited].map(a => a.error?.message ?? null),
			waits: sync.waits,
			omitted: resultObject(content(omitted)), waited: resultObject(content(waited)), notWaited: resultObject(content(notWaited)),
			isError: [omitted, waited, notWaited].map(a => a.result?.isError === true),
			withApi: u.calls.length - before,
			items: [omitted, waited, notWaited].map(a => syncItems(content(a)).length),
		}).toEqual({
			rpcErrors: [null, null, null],
			waits: [true, true, false],
			omitted: { state: 'done', cycle: 8, startedAt: '2026-12-25T09:01:00.000Z', finishedAt: '2026-12-25T09:01:11.000Z', result: 'ok' },
			waited: { state: 'done', cycle: 8, startedAt: '2026-12-25T09:01:00.000Z', finishedAt: '2026-12-25T09:01:11.000Z', result: 'ok' },
			notWaited: { state: 'running', cycle: 8 },
			isError: [false, false, false],
			withApi: 0,
			items: [0, 0, 0],
		});
	});

	test('sn05 a failed cycle is reported as a result, not as an error: state done, result failed, the label', async () => {
		const events: string[] = [];
		const failed = { state: 'done', cycle: 9, startedAt: '2026-12-25T09:02:00.000Z', finishedAt: '2026-12-25T09:02:01.000Z', result: 'failed', error: 'target:unreachable:ECONNREFUSED' };
		const u = await startS2({ events, sync: fakeSync(events, () => failed) });
		s = u;
		const a = await tool(u, 'sync_now', { wait: true });
		expect({ status: a.status, rpcError: a.error?.message ?? null, isError: a.result?.isError === true, body: resultObject(content(a)) }).toEqual({ status: 200, rpcError: null, isError: false, body: failed });
	});

	for (const [mode, passthrough] of [['passthrough', true], ['fallback', false]] as const) {
		test(`wr01 (${mode}) every write tool's successful result ends with ONE item {"synced":false,"next_sync_eta":<eta>}, the eta read after its withApi settled`, async () => {
			const { s: u, events } = await start({ passthrough });
			const out: Record<string, unknown>[] = [];
			for (const [name, args] of writeCalls(u)) {
				const mark = events.length;
				const a = await tool(u, name, args);
				const mine = events.slice(mark);
				out.push({
					name, isError: a.result?.isError === true, shape: syncItemShape(content(a)), eta: syncItems(content(a))[0]?.next_sync_eta ?? null,
					readAfterWrite: mine.lastIndexOf('eta') > mine.lastIndexOf('withApi:end') && mine.includes('withApi:end'),
					// The tool's own result is still there before the item.
					ownContent: content(a).length >= 2,
				});
			}
			expect(out).toEqual(writeTools.map(name => ({ name, isError: false, shape: { count: 1, last: true, synced: false, etaIso: true }, eta, readAfterWrite: true, ownContent: true })));
		});
	}

	test('wr02 NEG no write-result item on read tools, on the sync tools, or on isError results of write tools', async () => {
		const { s: u } = await start();
		u.stub.folders.set(folderId, { id: folderId, title: 'M4-S6 notebook', parent_id: '', encryption_applied: 0 });
		u.stub.notes.set(noteFor(10), { id: noteFor(10), title: 'r', body: 'b', parent_id: folderId, encryption_applied: 0 });
		const reads: Record<string, Record<string, unknown>> = { search_notes: { query: 'x' }, read_note: { id: noteFor(10) }, list_notebooks: {}, list_tags: {} };
		const readItems: { name: string; items: number }[] = [];
		for (const [name, args] of Object.entries(reads)) readItems.push({ name, items: syncItems(content(await tool(u, name, args))).length });
		const syncItemsSeen: { name: string; items: number }[] = [];
		for (const name of syncToolNames) syncItemsSeen.push({ name, items: syncItems(content(await tool(u, name, {}))).length });
		// An upstream isError result of a write tool.
		u.stub.set({ onToolCall: (_name, _args, id) => ({ jsonrpc: '2.0', id, result: { content: [{ type: 'text', text: 'Note not found: x' }], isError: true } }) });
		const upstreamError = await tool(u, 'update_note', { id: noteFor(11), append: 'x' });
		await u.close();
		s = undefined;
		// The read-only refusal.
		const ro = await start({ readOnly: true });
		const roRefusal = await tool(ro.s, 'create_notebook', { title: 'nope' });
		await ro.s.close();
		s = undefined;
		// A gate refusal (the supervisor's mapper's text plus " Nothing was changed.").
		const refusedEvents: string[] = [];
		class Refused extends Error {}
		const gate = await startS2({ events: refusedEvents, sync: fakeSync(refusedEvents), reject: () => new Refused('held'), describeRefusal: e => (e instanceof Refused ? 'Notestead is syncing with the Joplin Server; retry in 12 s' : undefined), passthrough: false });
		s = gate;
		const gateRefusal = await tool(gate, 'create_notebook', { title: 'nope' });
		expect({
			readItems,
			syncItemsSeen,
			errors: [upstreamError, roRefusal, gateRefusal].map(a => ({ isError: a.result?.isError === true, items: syncItems(content(a)).length })),
		}).toEqual({
			readItems: Object.keys(reads).map(name => ({ name, items: 0 })),
			syncItemsSeen: syncToolNames.map(name => ({ name, items: 0 })),
			errors: [{ isError: true, items: 0 }, { isError: true, items: 0 }, { isError: true, items: 0 }],
		});
	});

	test('wr03 NEG without `sync` (stdio\'s shape), successful write results carry no write-result item', async () => {
		const { s: u } = await start({ withSync: false });
		const out: Record<string, unknown>[] = [];
		for (const [name, args] of writeCalls(u)) {
			const a = await tool(u, name, args);
			out.push({ name, isError: a.result?.isError === true, items: syncItems(content(a)).length });
		}
		expect(out).toEqual(writeTools.map(name => ({ name, isError: false, items: 0 })));
	});
});
