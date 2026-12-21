// M3-AC11/M3-AC13, the lead's M3-S6a r1 findings C1 and C2 (docs/reviews/M3-S6a-r1.md; docs/test-plans/M3-S6.md §r1 fixes). A
// client that goes away must not leave a call inside `withApi`: a call that never settles stays in flight, and the next cycle's drain
// then waits the whole CYCLE_QUEUE_TIMEOUT before it stops the Data API (ADR-0003 A7 §2) - every later sync is late by that much.
// Fake clock; every sync after the first takes 20 s (FakeCli), so a request made in the outage is queued (A7 §4).
//   ab01 C1 a GET and a PUT made while the Data API is down are queued (/status.queuedRequests 2); both clients abort before the
//        cycle ends. After the cycle: nothing reaches the CLI (a write is not executed for a client that is gone), and the next
//        cycle stops the Data API at once (≤ 5 s, no "stopping the Data API anyway" line). C2: each aborted request has one access
//        line with status 499.
//   ab02 **NEG control** for ab01: the same two requests not aborted are forwarded once each after the cycle, answered 200, logged
//        200, and the next cycle stops the Data API at once too (so ab01's drain check measures the abort, not the setup).
//   ab03 C1/C2 a request already forwarded whose client aborts while the CLI has not answered: the call settles (the next cycle stops
//        the Data API at once) and its access line says 499.
import { afterEach, describe, expect, test } from '@jest/globals';
import { request as httpRequest } from 'node:http';
import type { ClientRequest } from 'node:http';
import type { AddressInfo } from 'node:net';
import { advance, bootServing, makeGatewayHarness, marker, settle } from './support.ts';
import type { GatewayBoot } from './support.ts';
import { healthy, syncCompleted } from '../m3-s2/support/harness.ts';
import type { Behaviour } from '../m3-s2/support/harness.ts';
import { untilApiUp } from '../m3-s3/support.ts';

const g = makeGatewayHarness('m3s6-abort');

const syncMs = 20_000;
const slowCycles = (name: string, n: number): Behaviour => (name === 'sync' && n >= 2 ? { kind: 'exit', code: 0, afterMs: syncMs, output: syncCompleted } : healthy(name));
const yieldToIo = (): Promise<void> => new Promise(resolve => setImmediate(resolve));
const anywayLine = /stopping the Data API anyway/;

// Requests a cycle and steps the clock until /status.apiUp is false; returns the fake time it took (or null after `withinMs`).
const outageWithin = async (b: GatewayBoot, withinMs: number): Promise<number | null> => {
	const from = Date.now();
	void b.ctx.sup.strategy.requestSync('manual');
	for (let waited = 0; waited <= withinMs; waited += 10) {
		if ((await b.ctx.status()).body.apiUp === false) return Date.now() - from;
		await advance(10);
	}
	return null;
};

// The marker goes in the path: the access line holds the path without its query (A14 §9).
// A request whose answer the test may never read: the client side stays in the test's hands (abort = destroy).
const open = (b: GatewayBoot, method: string, path: string, body?: string): { req: ClientRequest; answered: () => number | undefined } => {
	const { port } = b.ctx.sup.health.address() as AddressInfo;
	let status: number | undefined;
	const headers: Record<string, string | number> = { Authorization: `Bearer ${b.token}` };
	if (body !== undefined) {
		headers['Content-Type'] = 'application/json';
		headers['Content-Length'] = Buffer.byteLength(body);
	}
	const req = httpRequest({ host: '127.0.0.1', port, method, path, headers, agent: false }, res => {
		status = res.statusCode;
		res.resume();
	});
	req.on('error', () => undefined);
	req.end(body);
	return { req, answered: () => status };
};

const untilQueued = async (b: GatewayBoot, n: number): Promise<void> => {
	for (let i = 0; i < 2_000; i++) {
		if ((await b.ctx.status()).body.queuedRequests === n) return;
		await advance(0);
		await yieldToIo();
	}
	throw new Error(`the gateway did not queue ${n} request(s); /status.queuedRequests is ${String((await b.ctx.status()).body.queuedRequests)}`);
};

const turns = async (n: number): Promise<void> => {
	for (let i = 0; i < n; i++) {
		await advance(0);
		await yieldToIo();
	}
};

const statusOf = (lines: string[]): (string[] | undefined)[] => lines.map(l => / gateway (\S+) \S+ (\S+) \d+ ms$/.exec(l)?.slice(1, 3));
const accessLines = (b: GatewayBoot, m: string): string[] => b.ctx.lines.filter(l => l.includes(m) && / gateway [A-Z]+ /.test(l));

describe('M3-S6a r1 C1/C2: a client that goes away leaves nothing inside withApi', () => {
	afterEach(async () => {
		await g.cleanup();
	});

	test('ab01 C1 queued GET and PUT, both clients abort: nothing reaches the CLI; the next cycle stops the API at once; C2: lines say 499', async () => {
		const b = await bootServing(g, { script: slowCycles });
		const m = marker('ab01');
		const first = await outageWithin(b, 10_000);
		expect(first).not.toBeNull();
		const cycleStart = Date.now();
		const get = open(b, 'GET', `/api/notes/${m}get?fields=id`);
		const put = open(b, 'PUT', `/api/notes/${m}put`, '{"title":"written for a client that left"}');
		await untilQueued(b, 2);
		get.req.destroy();
		put.req.destroy();
		await turns(50);
		await untilApiUp(b.ctx, 60_000);
		await settle(Promise.resolve(), { fakeMs: 2_000, stepMs: 50 });
		await turns(50);
		const reachedCli = b.stub.with(m).map(r => r.method);
		// C2: one access line each, status 499 (not Node's default 200 for a response never written).
		const lines = statusOf(accessLines(b, m)).sort();
		// C1: the next cycle (after A2's 30 s spacing) is not held by a call that never settles.
		await advance(Math.max(0, cycleStart + 31_000 - Date.now()));
		const took = await outageWithin(b, 5_000);
		// One assertion, so a RED run shows every facet at once.
		expect({ reachedCli, lines, nextCycleStoppedApiWithinMs: took, anyway: b.ctx.lines.filter(l => anywayLine.test(l)) })
			.toEqual({ reachedCli: [], lines: [['GET', '499'], ['PUT', '499']], nextCycleStoppedApiWithinMs: expect.any(Number), anyway: [] });
	});

	test('ab02 NEG control: the same queued requests, not aborted, are forwarded once each and logged 200; the next cycle stops the API at once', async () => {
		const b = await bootServing(g, { script: slowCycles });
		const m = marker('ab02');
		expect(await outageWithin(b, 10_000)).not.toBeNull();
		const cycleStart = Date.now();
		const get = open(b, 'GET', `/api/notes/${m}get?fields=id`);
		const put = open(b, 'PUT', `/api/notes/${m}put`, '{"title":"written for a client that stayed"}');
		await untilQueued(b, 2);
		await untilApiUp(b.ctx, 60_000);
		for (let i = 0; i < 2_000 && (get.answered() === undefined || put.answered() === undefined); i++) await turns(1);
		expect([get.answered(), put.answered()]).toEqual([200, 200]);
		expect(b.stub.with(m).map(r => r.method).sort()).toEqual(['GET', 'PUT']);
		await turns(50);
		expect(statusOf(accessLines(b, m)).sort()).toEqual([['GET', '200'], ['PUT', '200']]);
		await advance(Math.max(0, cycleStart + 31_000 - Date.now()));
		const took = await outageWithin(b, 5_000);
		expect({ nextCycleStoppedApiWithinMs: took, anyway: b.ctx.lines.filter(l => anywayLine.test(l)) }).toEqual({ nextCycleStoppedApiWithinMs: expect.any(Number), anyway: [] });
	});

	test('ab03 C1/C2 a forwarded request whose client aborts before the CLI answers: the call settles (next cycle at once); its line says 499', async () => {
		const b = await bootServing(g, { script: slowCycles });
		await advance(31_000);
		const m = marker('ab03');
		b.stub.respond(r => (r.url.includes(m) ? 'hold' : undefined));
		const get = open(b, 'GET', `/api/notes/${m}held?fields=id`);
		for (let i = 0; i < 2_000 && b.stub.with(m).length === 0; i++) await turns(1);
		expect(b.stub.with(m)).toHaveLength(1);
		get.req.destroy();
		await turns(100);
		const lines = statusOf(accessLines(b, m));
		const took = await outageWithin(b, 5_000);
		expect({ lines, nextCycleStoppedApiWithinMs: took, anyway: b.ctx.lines.filter(l => anywayLine.test(l)) })
			.toEqual({ lines: [['GET', '499']], nextCycleStoppedApiWithinMs: expect.any(Number), anyway: [] });
	});
});
