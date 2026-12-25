// M4-S6 contract suite (docs/test-plans/M4-S6.md; M4.md §M4-S6: M4-AC14, M4-AC20; ADR-0004 Decision 3, Decision 4, gate 1, R-M4 §2;
// ADR-0003 A6 §4). The REAL pinned CLI under the REAL supervisor in this process (tests/contract/m3-s3/support.ts bootSupervisor +
// `mcp_token`), a throwaway joplin/server behind `web`; plain accounts, one fresh server user per supervisor. MCP over real HTTP on the
// health port. The Joplin Server's own view (data level) through its API as the user (serverRaw). Two supervisors, one stack:
//   B  passthrough, MCP_SYNC_WAIT_MAX=2, the slow CLI (tests/fixtures/m3-s2/slow-cli.mjs: the real CLI, `sync` delayed by the control
//      file), SYNC_INTERVAL and WRITE_DEBOUNCE 3600: cycles only when a row asks.            ac14-cap+ac20
//   F  MCP_PASSTHROUGH=false (the M4-AC4 setup), WRITE_DEBOUNCE=5, defaults otherwise.        ac14-now, ac14-join, ac14-write, ac20-neg
// Every row first waits (bounded, named) until F has nothing pending (`quiesce`), so no row depends on the debounce another one armed.
// No row awaits strategy.requestSync (it settles only on a successful cycle; docs/testing/strategy.md); every step is bounded and named.
// Rows:
//   ac14-now   M4-AC14: sync_now {wait:true} runs one cycle and returns {state:'done', cycle:c0+1, …} equal to that cycle's
//              /status.lastSync; sync_status then equals GET /status (same names and values, `cycle` included). Data level: a note
//              written through REST before the call is on the Joplin Server after it. NEG: it is not there before the call.
//   ac14-join  M4-AC14 NEG: two concurrent sync_now {wait:true} produce one cycle: both answer cycle c0+1; /status.cycle grew by 1;
//              one `sync` child.
//   ac14-write M4-AC14 bullet 3 (R-S6 §5, §8): a write tool's result carries {synced:false, next_sync_eta}; next_sync_eta <=
//              max(write + WRITE_DEBOUNCE, last cycle start + 30 s); the cycle that covers it starts at next_sync_eta (-1 s/+10 s) and
//              the notebook reaches the Joplin Server. NEG: it is not there right after the write. (The row where the interval timer
//              is due before the debounce, so the eta and the formula differ, is unit sv10.)
//   ac14-cap+ac20  one slow cycle (25 s sync) on B:
//              gate 1 NEG: sync_now {wait:true} with MCP_SYNC_WAIT_MAX=2 → {state:'running', cycle:c0+1} within 3 s; the cycle goes on;
//                /status later reports cycle c0+1 done (lastSync.cycle, ok); no second cycle (one `sync` child, nothing pending).
//              M4-AC20: while the Data API is down: initialize, ping, tools/list, sync_status, sync_now {wait:false} each answer within 1 s;
//                tools/list equals its answer before the cycle; create_notebook sent then waits for the cycle and succeeds; the CLI's
//                request log over the cycle has POST /mcp and no POST /folders (a cycle never switches a tool to the REST fallback).
//   ac20-neg   M4-AC20 NEG: on F (the fallback, M4-AC4's setup) the same create_notebook during a cycle is served after it by the REST
//              fallback: POST /folders in the CLI's log and no POST /mcp, proving the log would show a switch.
// M4-AC20's refusal past CYCLE_QUEUE_TIMEOUT (exact text, HTTP 200, nothing applied later) is M4-S2's rf-sync (tests/contract/m4-s2/
// tools.test.ts), run again in this story's VERIFY.
import { afterAll, beforeAll, describe, expect, test } from '@jest/globals';
import { randomBytes } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createBack, createUser, removeBack, startStack } from '../support/headless.ts';
import type { Back, HeadlessStack, Secret, User } from '../support/headless.ts';
import { createStack, teardownStack } from '../support/podman.ts';
import type { Stack } from '../support/podman.ts';
import { waitFor, withTimeout } from '../../support/poll.ts';
import { findRepoRoot } from '../../support/repoRoot.ts';
import { serverRaw, stopSupervisor } from '../m3-s3/support.ts';
import type { Running } from '../m3-s3/support.ts';
import { bootMcp, settledClipper, json, listTools, mcpToken, rpcCall, tool } from '../m4-s2/support.ts';
import type { Answer, Mcp } from '../m4-s2/support.ts';
import { cycleDone, etaUpperBound, resultObject, syncItems } from '../../support/m4s6SyncTools.ts';
import type { ContentItem } from '../../support/m4s6SyncTools.ts';

const minute = 60_000;
const hex = (): string => randomBytes(4).toString('hex');
const slowCli = join(findRepoRoot(), 'tests', 'fixtures', 'm3-s2', 'slow-cli.mjs');
const isId = (v: unknown): v is string => typeof v === 'string' && /^[0-9a-f]{32}$/.test(v);
const body = (a: Answer): Record<string, unknown> => resultObject(a.result?.content as ContentItem[] | undefined);
const rowStep = (row: string) => <T>(name: string, ms: number, promise: Promise<T>): Promise<T> => withTimeout(`${row} step "${name}"`, promise, ms);

interface LastSync {
	startedAt?: unknown;
	finishedAt?: unknown;
	result?: unknown;
	error?: unknown;
	cycle?: unknown;
}
const lastSyncOf = (s: Record<string, unknown>): LastSync => (s.lastSync ?? {}) as LastSync;

describe('M4-S6 sync tools (contract, real CLI, in-process supervisor)', () => {
	let stack: Stack | undefined;
	let back: Back | undefined;
	let hs: HeadlessStack;
	const running: { r: Running; secrets: Secret[] }[] = [];
	const logsDir = (): string => join(stack?.logsDir ?? '/tmp', 'm4-s6');
	const servers: Record<string, { m: Mcp; user: User } | undefined> = {};

	const live = async (key: 'B' | 'F'): Promise<{ m: Mcp; user: User }> => {
		if (servers[key]) return servers[key] as { m: Mcp; user: User };
		const env: Record<string, Record<string, string>> = { B: { MCP_SYNC_WAIT_MAX: '2' }, F: { MCP_PASSTHROUGH: 'false', WRITE_DEBOUNCE: '5' } };
		const user = await createUser(hs.server);
		const list: Running[] = [];
		const token = mcpToken();
		const secrets = [user.password, token];
		const m = await withTimeout(`boot supervisor ${key}`, bootMcp(hs, { label: `m4s6-${key.toLowerCase()}`, user, master: null, secrets, logsDir: logsDir(), env: env[key], token, ...(key === 'B' ? { binPath: slowCli } : {}) }, list), 12 * minute)
			.finally(() => {
				for (const x of list) running.push({ r: x, secrets });
			});
		servers[key] = { m, user };
		return servers[key] as { m: Mcp; user: User };
	};

	const status = async (m: Mcp): Promise<Record<string, unknown>> => (await m.r.status()).body;
	const cycleOf = async (m: Mcp): Promise<number> => {
		const c = (await status(m)).cycle;
		if (typeof c !== 'number') throw new Error(`Missing feature (docs/test-plans/M4-S6.md §Seams S2; ADR-0004 R-M4 §2): GET /status has no numeric \`cycle\` (got ${JSON.stringify(c)})`);
		return c;
	};
	const syncStarts = (m: Mcp, mark: number): number => m.r.events.slice(mark).filter(e => e.kind === 'start' && e.name === 'sync').length;
	// Nothing pending: serving, the Data API up, and the next due time is the hourly timer (no debounce, no request armed).
	const quiesce = (row: string, m: Mcp): Promise<true> => waitFor(`${row} step "supervisor quiet (no cycle running or pending)"`, async () => {
		const s = await status(m);
		const next = Date.parse(String(s.nextSyncAt));
		return s.state === 'ready' && s.apiUp === true && Number.isFinite(next) && next - Date.now() > 30 * minute ? true : undefined;
	}, { timeoutMs: 4 * minute, intervalMs: 250 });
	const untilApiDown = (row: string, m: Mcp): Promise<true> => waitFor(`${row} step "the Data API down in the cycle"`, async () => (m.r.sup.strategy.status().apiUp === false ? true : undefined), { timeoutMs: 2 * minute, intervalMs: 25 });
	const untilCycleDone = (row: string, m: Mcp, n: number, timeoutMs = 5 * minute): Promise<Record<string, unknown>> => waitFor(`${row} step "cycle ${n} reported done in /status (lastSync.cycle)"`, async () => {
		const s = await status(m);
		// R-S6 §2: cycle n is done when lastSync.cycle >= n (a late poll can find n+1 already recorded).
		return cycleDone(s, n) ? s : undefined;
	}, { timeoutMs, intervalMs: 250 });
	// The server's view as the user: 200 once the item was synced up, 404 before.
	const onServer = async (user: User, id: string): Promise<number> => (await serverRaw(hs, user, `root:/${id}.md`)).status;
	// A note written through the Data API without arming the write debounce (a test's setup, not a product write). The account may
	// have no notebook yet, and the Data API refuses a note without one (500 "Cannot find folder for note", dispute D3), so the note
	// goes into a notebook made in the same call.
	const restNote = (m: Mcp, title: string): Promise<string> => m.r.withApi(async api => {
		const post = async (path: string, payload: Record<string, unknown>): Promise<string> => {
			const res = await fetch(`${api.baseUrl}${path}?token=${encodeURIComponent(api.token)}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload), signal: AbortSignal.timeout(60_000) });
			const created = await res.json() as { id?: string };
			if (res.status !== 200 || !isId(created.id)) throw new Error(`precondition: POST ${path} answered ${res.status}`);
			return created.id;
		};
		const parentId = await post('/folders', { title: `${title} nb` });
		return post('/notes', { title, parent_id: parentId });
	});

	beforeAll(async () => {
		stack = createStack('m4s6sync', 'm4-s6');
		back = createBack(stack);
		hs = await startStack(stack, back);
	}, 30 * minute);

	afterAll(async () => {
		for (const { r, secrets } of running) await stopSupervisor(r, logsDir(), secrets);
		teardownStack(stack);
		removeBack(back);
	}, 5 * minute);

	test('ac14-now sync_now {wait:true} runs one cycle and returns its lastSync and cycle number; sync_status equals /status; the note reached the server', async () => {
		const step = rowStep('ac14-now');
		const { m, user } = await step('boot F', 13 * minute, live('F'));
		await quiesce('ac14-now', m);
		const noteId = await step('REST setup note', 2 * minute, restNote(m, `M4-S6 now ${hex()}`));
		const before = await step('server view before sync_now', minute, onServer(user, noteId));
		const c0 = await cycleOf(m);
		const mark = m.r.events.length;
		const now = await step('sync_now {wait:true}', 3 * minute, tool(m, 'sync_now', { wait: true }));
		// sync_status between two identical /status reads (searchReady may turn true just after a cycle): the pair pins the moment.
		const pair = await step('sync_status between two equal /status reads', 2 * minute, (async () => {
			for (let i = 0; i < 5; i++) {
				const first = await status(m);
				const answer = await tool(m, 'sync_status');
				const second = await status(m);
				if (JSON.stringify(first) === JSON.stringify(second)) return { syncStatus: answer, st: first };
			}
			throw new Error('ac14-now step "sync_status between two equal /status reads": /status changed around every one of 5 tries');
		})());
		const { syncStatus, st } = pair;
		const after = await step('server view after sync_now', minute, onServer(user, noteId));
		expect({
			rpcError: now.error ?? null, isError: now.result?.isError === true,
			now: body(now), syncStatus: body(syncStatus), counter: st.cycle, syncs: syncStarts(m, mark),
			server: { before, after },
		}).toEqual({
			rpcError: null, isError: false,
			now: { state: 'done', ...lastSyncOf(st) }, syncStatus: st, counter: c0 + 1, syncs: 1,
			server: { before: 404, after: 200 },
		});
		expect({ cycle: lastSyncOf(st).cycle, result: lastSyncOf(st).result }).toEqual({ cycle: c0 + 1, result: 'ok' });
	}, 30 * minute);

	test('ac14-join NEG two concurrent sync_now calls produce one cycle: the same cycle number, the counter +1, one sync child', async () => {
		const step = rowStep('ac14-join');
		const { m } = await step('boot F', 13 * minute, live('F'));
		await quiesce('ac14-join', m);
		const c0 = await cycleOf(m);
		const mark = m.r.events.length;
		const [a, b] = await step('two concurrent sync_now {wait:true}', 3 * minute, Promise.all([tool(m, 'sync_now', { wait: true }), tool(m, 'sync_now', { wait: true })]));
		const st = await status(m);
		expect({ states: [body(a).state, body(b).state], cycles: [body(a).cycle, body(b).cycle], counter: st.cycle, syncs: syncStarts(m, mark) })
			.toEqual({ states: ['done', 'done'], cycles: [c0 + 1, c0 + 1], counter: c0 + 1, syncs: 1 });
	}, 30 * minute);

	test('ac14-write a write result carries synced:false and next_sync_eta; the debounced cycle starts then and the notebook reaches the server', async () => {
		const step = rowStep('ac14-write');
		const { m, user } = await step('boot F', 13 * minute, live('F'));
		await quiesce('ac14-write', m);
		const c0 = await cycleOf(m);
		const lastStart = Date.parse(String(lastSyncOf(await status(m)).startedAt));
		const created = await step('create_notebook', 2 * minute, tool(m, 'create_notebook', { title: `M4-S6 write ${hex()}` }));
		// The write was noted before its answer arrived, so the answer's arrival bounds the write time from above.
		const answeredAt = Date.now();
		const id = json(created).id;
		if (created.status !== 200 || created.result?.isError === true || !isId(id)) throw new Error(`precondition: ac14-write create_notebook gave no id: HTTP ${created.status} ${created.raw.slice(0, 300)}`);
		const right = await step('server view right after the write', minute, onServer(user, id));
		const items = syncItems(created.result?.content as ContentItem[] | undefined);
		const eta = Date.parse(String(items[0]?.next_sync_eta));
		const done = await untilCycleDone('ac14-write', m, c0 + 1, Number.isFinite(eta) ? Math.max(0, eta - Date.now()) + 4 * minute : 4 * minute);
		const later = await step('server view after the debounced cycle', minute, onServer(user, id));
		const startedAt = Date.parse(String(lastSyncOf(done).startedAt));
		// lastSync.startedAt (an attempt start, the initial one included) is never earlier than the scheduler's own last start, so
		// the bound below is at least the ruling's bound: still an upper bound.
		const bound = etaUpperBound(answeredAt, 5_000, Number.isFinite(lastStart) ? lastStart : null);
		expect({
			items: items.map(i => ({ synced: i.synced, eta: typeof i.next_sync_eta })),
			etaWithinBound: eta <= bound ? true : { eta: new Date(eta).toISOString(), bound: new Date(bound).toISOString() },
			startedAtEta: startedAt >= eta - 1_000 && startedAt <= eta + 10_000,
			result: lastSyncOf(done).result,
			server: { right, later },
		}).toEqual({ items: [{ synced: false, eta: 'string' }], etaWithinBound: true, startedAtEta: true, result: 'ok', server: { right: 404, later: 200 } });
	}, 30 * minute);

	test('ac14-cap+ac20 one slow cycle on B: the cap answers running within 3 s and no second cycle; MCP answers during the outage; no switch to the fallback', async () => {
		const step = rowStep('ac14-cap+ac20');
		const { m } = await step('boot B', 13 * minute, live('B'));
		const c0 = await cycleOf(m);
		const listBefore = await step('tools/list before the cycle', minute, listTools(m));
		writeFileSync(join(m.r.dir, 'slow-cli.json'), JSON.stringify({ syncDelayMs: 25_000 }));
		try {
			const mark = m.r.events.length;
			const cap = await step('sync_now {wait:true} at MCP_SYNC_WAIT_MAX=2', minute, tool(m, 'sync_now', { wait: true }));
			await untilApiDown('ac14-cap+ac20', m);
			const quick: Answer[] = [];
			for (const [method, params] of [
				['initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'nst-m4-s6', version: '0.0.0' } }],
				['ping', {}],
				['tools/list', {}],
				['tools/call', { name: 'sync_status', arguments: {} }],
				['tools/call', { name: 'sync_now', arguments: { wait: false } }],
			] as [string, Record<string, unknown>][]) quick.push(await step(`${method} during the outage`, minute, rpcCall(m, method, params)));
			const write = tool(m, 'create_notebook', { title: `M4-S6 during ${hex()}` });
			const stillDown = m.r.sup.strategy.status().apiUp === false;
			const written = await step('create_notebook sent during the outage', 4 * minute, write);
			const done = await untilCycleDone('ac14-cap+ac20', m, c0 + 1);
			// The supervisor empties log-clipper.txt before every `server start` (ADR-0008; dispute D2), so after the cycle the whole file
			// is exactly the requests of the server that started in it: the capture, then the forwarded call.
			const clipper = (await settledClipper(m.r));
			const id = json(written).id;
			const restFolder = isId(id) ? (await step('REST read of the notebook', minute, m.r.withApi(async api => (await fetch(`${api.baseUrl}/folders/${id}?fields=id&token=${encodeURIComponent(api.token)}`, { signal: AbortSignal.timeout(60_000) })).status))) : 0;
			expect({
				cap: { status: cap.status, rpcError: cap.error ?? null, body: body(cap), within3s: cap.ms < 3_000 },
				quick: quick.map(a => ({ status: a.status, rpcError: a.error ?? null, within1s: a.ms < 1_000 })),
				precondition: { stillDown },
				toolsUnchanged: JSON.stringify(quick[2].result?.tools ?? null) === JSON.stringify(listBefore),
				syncStatusApiUp: body(quick[3]).apiUp,
				syncNowJoined: body(quick[4]),
				written: { status: written.status, isError: written.result?.isError === true, waited: written.ms >= 1_000, rest: restFolder },
				// The capture after the new `server start` is one POST /mcp; the forwarded create_notebook is another.
				fallbackLog: { mcpPostsAtLeast2: clipper.filter(l => l === 'POST /mcp').length >= 2, restFolders: clipper.filter(l => l === 'POST /folders').length },
				done: { counter: done.cycle, result: lastSyncOf(done).result, syncs: syncStarts(m, mark), nothingPending: Date.parse(String(done.nextSyncAt)) - Date.now() > 30 * minute },
			}).toEqual({
				cap: { status: 200, rpcError: null, body: { state: 'running', cycle: c0 + 1 }, within3s: true },
				quick: quick.map(() => ({ status: 200, rpcError: null, within1s: true })),
				precondition: { stillDown: true },
				toolsUnchanged: true,
				syncStatusApiUp: false,
				syncNowJoined: { state: 'running', cycle: c0 + 1 },
				written: { status: 200, isError: false, waited: true, rest: 200 },
				fallbackLog: { mcpPostsAtLeast2: true, restFolders: 0 },
				done: { counter: c0 + 1, result: 'ok', syncs: 1, nothingPending: true },
			});
		} finally {
			writeFileSync(join(m.r.dir, 'slow-cli.json'), JSON.stringify({ syncDelayMs: 0 }));
		}
	}, 30 * minute);

	test('ac20-neg NEG on F (the REST fallback) a create_notebook during a cycle is served after it as POST /folders, never POST /mcp', async () => {
		const step = rowStep('ac20-neg');
		const { m } = await step('boot F', 13 * minute, live('F'));
		await quiesce('ac20-neg', m);
		const c0 = await cycleOf(m);
		// Not awaited: requestSync settles only on a successful cycle; the row polls for its effects instead.
		void m.r.sup.strategy.requestSync('manual');
		await untilApiDown('ac20-neg', m);
		const written = await step('create_notebook sent during the outage', 4 * minute, tool(m, 'create_notebook', { title: `M4-S6 neg ${hex()}` }));
		await untilCycleDone('ac20-neg', m, c0 + 1);
		// The whole file: it was emptied when the cycle's `server start` began (ADR-0008; dispute D2).
		const clipper = (await settledClipper(m.r));
		expect({ status: written.status, isError: written.result?.isError === true, id: isId(json(written).id), fallbackLog: { mcp: clipper.includes('POST /mcp'), restFolders: clipper.filter(l => l === 'POST /folders').length } })
			.toEqual({ status: 200, isError: false, id: true, fallbackLog: { mcp: false, restFolders: 1 } });
	}, 30 * minute);
});
