// M3-AC11 the gateway's writes and the endpoint's timeouts (docs/test-plans/M3-S6.md; ADR-0003 A14 §6 and §8).
//   wd01 every forwarded request whose method is not GET, HEAD or OPTIONS arms the write debounce (WRITE_DEBOUNCE=10 → a cycle
//        starts 10 s later), whatever the CLI answers (a 404 from the CLI counts too).
//   wd02 **NEG** forwarded GET, HEAD and OPTIONS arm nothing, and neither does a request the gateway refused itself (403, its own
//        404): 60 s later no cycle has started. **Control** in the same test: one forwarded PUT then starts a cycle 10 s later.
//   tm01 the endpoint's timeouts: with the gateway on, `requestTimeout` is 300 s and `headersTimeout` stays 10 s; with it off, both
//        stay 10 s (the control). Node checks request timeouts on its own real-time interval (30 s by default), so the slow-body
//        row below cannot tell 10 s from 300 s by itself; this row can.
//   tm02 a request body still arriving after 11 s completes: forwarded whole, answered 200. The 12 parts are written one per real
//        second (11 real pauses through tests/support/poll.ts, which Jest's fake clock does not drive), so the body takes ≥ 11 s.
import { afterEach, describe, expect, test } from '@jest/globals';
import { advance, bootServing, call, expectGateway, makeGatewayHarness, marker, send, settleReal } from './support.ts';
import type { Ctx, GatewayBoot } from './support.ts';

const g = makeGatewayHarness('m3s6-writes');

const bearer = (b: GatewayBoot): Record<string, string> => ({ Authorization: `Bearer ${b.token}` });
const syncStarts = (ctx: Ctx, since: number): number[] => ctx.cli.starts('sync').map(e => e.t).filter(t => t >= since);
const id = '0123456789abcdef0123456789abcdef';
const debounced = { SYNC_INTERVAL: '3600', WRITE_DEBOUNCE: '10' };

describe('M3-AC11 gateway writes arm the debounce; the endpoint\'s timeouts (ADR-0003 A14 §6, §8)', () => {
	afterEach(async () => {
		await g.cleanup();
	});

	test('wd01 forwarded POST, PUT and DELETE each arm the write debounce, whatever the CLI answers', async () => {
		for (const [method, body, cliStatus] of [['POST', '{"title":"wd01"}', 200], ['PUT', '{"title":"wd01"}', 404], ['DELETE', undefined, 200]] as const) {
			const b = await bootServing(g, { gatewayEnv: debounced });
			await advance(100_000);
			const m = marker(`wd01${method}`);
			b.stub.respond(r => (r.url.includes(m) ? { status: cliStatus, headers: { 'Content-Type': 'application/json' }, body: '{}' } : undefined));
			const wrote = Date.now();
			const r = await call(b.ctx, { method, path: method === 'POST' ? `/api/notes?${m}=1` : `/api/notes/${id}?${m}=1`, headers: { ...bearer(b), 'Content-Type': 'application/json' }, body });
			expectGateway(r);
			expect({ method, status: r.status }).toEqual({ method, status: cliStatus });
			expect(b.stub.with(m)).toHaveLength(1);
			await advance(9_000);
			expect({ method, early: syncStarts(b.ctx, wrote) }).toEqual({ method, early: [] });
			await advance(6_000);
			expect({ method, cycles: syncStarts(b.ctx, wrote).length }).toEqual({ method, cycles: 1 });
			await g.cleanup();
		}
	});

	test('wd02 NEG GET, HEAD, OPTIONS and refused requests arm nothing; control: a PUT then does', async () => {
		const b = await bootServing(g, { gatewayEnv: debounced });
		await advance(100_000);
		const m = marker('wd02');
		const from = Date.now();
		const quiet: { method: string; path: string; headers: Record<string, string>; body?: string; status: number }[] = [
			{ method: 'GET', path: `/api/notes?${m}=1`, headers: bearer(b), status: 200 },
			{ method: 'HEAD', path: `/api/notes?${m}=2`, headers: bearer(b), status: 200 },
			{ method: 'OPTIONS', path: `/api/notes?${m}=3`, headers: bearer(b), status: 200 },
			{ method: 'PUT', path: `/api/notes/${id}?${m}=4`, headers: { 'Content-Type': 'application/json' }, body: '{"title":"x"}', status: 403 },
			{ method: 'DELETE', path: `/api/notes/${id}?${m}=5`, headers: { Authorization: 'Bearer nst-wrong-token-of-sufficient-length-xx' }, status: 403 },
			{ method: 'POST', path: `/api/mcp?${m}=6`, headers: { ...bearer(b), 'Content-Type': 'application/json' }, body: '{"jsonrpc":"2.0","id":1,"method":"tools/list"}', status: 404 },
			{ method: 'DELETE', path: `/api/master_keys/${id}?${m}=7`, headers: bearer(b), status: 404 },
		];
		for (const q of quiet) {
			const r = await call(b.ctx, q);
			expectGateway(r);
			expect({ method: q.method, path: q.path, status: r.status }).toEqual({ method: q.method, path: q.path, status: q.status });
		}
		await advance(60_000);
		expect(syncStarts(b.ctx, from)).toEqual([]);
		// Control: the debounce is armed by a forwarded write.
		const wrote = Date.now();
		const put = await call(b.ctx, { method: 'PUT', path: `/api/notes/${id}?${m}=8`, headers: { ...bearer(b), 'Content-Type': 'application/json' }, body: '{"title":"x"}' });
		expect(put.status).toBe(200);
		await advance(15_000);
		expect(syncStarts(b.ctx, wrote)).toHaveLength(1);
	});

	test('tm01 gateway on: requestTimeout 300 s, headersTimeout 10 s; control: gateway off keeps 10 s and 10 s', async () => {
		const on = await bootServing(g);
		expect({ requestTimeout: on.ctx.sup.health.requestTimeout, headersTimeout: on.ctx.sup.health.headersTimeout }).toEqual({ requestTimeout: 300_000, headersTimeout: 10_000 });
		await g.cleanup();
		const off = await bootServing(g, { gatewayToken: null, gatewayEnv: { DATA_API_GATEWAY: undefined } });
		expect({ requestTimeout: off.ctx.sup.health.requestTimeout, headersTimeout: off.ctx.sup.health.headersTimeout }).toEqual({ requestTimeout: 10_000, headersTimeout: 10_000 });
	});

	test('tm02 a request body still arriving after 11 s (real time) is forwarded whole and answered 200', async () => {
		const b = await bootServing(g);
		const m = marker('tm02');
		const body = Buffer.from(JSON.stringify({ title: 'tm02', body: 'x'.repeat(12 * 1024) }), 'utf8');
		// Bounded by real time (the trickle takes ≥ 11 s; 40 s leaves room on a slow runner), not by a turn budget (M3-S6a r1, x64 CI).
		const r = await settleReal(send(b.ctx.sup.health, { method: 'PUT', path: `/api/notes/${id}?${m}=1`, headers: { ...bearer(b), 'Content-Type': 'application/json' }, body, trickle: { chunks: 12, intervalMs: 1_000 } }), 40_000);
		expectGateway(r);
		expect(r.status).toBe(200);
		const seen = b.stub.with(m);
		expect(seen).toHaveLength(1);
		expect(seen[0].body.equals(body)).toBe(true);
	}, 60_000);
});
