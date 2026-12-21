// M3-S6b (docs/test-plans/M3-S6.md; ADR-0003 A14 §6 "each request is buffered completely before withApi", the lead's M3-S6a r2
// nit N3). Fake clock; every sync after the first takes 20 s (FakeCli), so a request made in the outage is queued (A7 §4).
// `strategy.withApi` is wrapped with a counter: the supervisor hands the gateway `(fn, o) => strategy.withApi(fn, o)`, read at
// call time, and nothing else calls it.
//   bf01 with the Data API up, a PUT whose body has only partly arrived has not reached withApi (0 calls); once the rest arrives
//        it does (1 call) and the CLI receives the whole body once, 200.
//   bf02 the same in the outage: while the body is partial, /status.queuedRequests is 0 (an upload is never held open by the
//        queue); once complete it is 1; after the cycle it is forwarded whole, once.
//   bf03 N3: a client that goes away while its body is being buffered (the Data API up, then in the outage) never reaches withApi,
//        nothing reaches the CLI, its access line says 499, and the next cycle stops the Data API at once.
//   or01 the order of A14 §6: in the outage, a body over the cap (413), a `file:` reference in POST /notes (400) and a multipart
//        POST /notes (400) are answered while the Data API is still down, without reaching withApi.
import { afterEach, describe, expect, test } from '@jest/globals';
import { request as httpRequest } from 'node:http';
import type { ClientRequest } from 'node:http';
import type { AddressInfo } from 'node:net';
import { advance, bootServing, makeGatewayHarness, marker, send, settle } from '../m3-s6/support.ts';
import type { GatewayBoot, GwResponse } from '../m3-s6/support.ts';
import { healthy, syncCompleted } from '../m3-s2/support/harness.ts';
import type { Behaviour } from '../m3-s2/support/harness.ts';
import { untilApiUp } from '../m3-s3/support.ts';

const g = makeGatewayHarness('m3s6b-buffer');

const syncMs = 20_000;
const slowCycles = (name: string, n: number): Behaviour => (name === 'sync' && n >= 2 ? { kind: 'exit', code: 0, afterMs: syncMs, output: syncCompleted } : healthy(name));
const MiB = 1024 * 1024;
const yieldToIo = (): Promise<void> => new Promise(resolve => setImmediate(resolve));
const turns = async (n: number): Promise<void> => {
	for (let i = 0; i < n; i++) {
		await advance(0);
		await yieldToIo();
	}
};
const anywayLine = /stopping the Data API anyway/;

// Counts the gateway's calls into the queue.
const countWithApi = (b: GatewayBoot): { calls: () => number } => {
	const strategy = b.ctx.sup.strategy as unknown as { withApi: (...args: unknown[]) => Promise<unknown> };
	const original = strategy.withApi.bind(strategy);
	let n = 0;
	strategy.withApi = (...args: unknown[]) => {
		n++;
		return original(...args);
	};
	return { calls: () => n };
};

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

const queued = async (b: GatewayBoot): Promise<unknown> => (await b.ctx.status()).body.queuedRequests;

// A request whose body the test sends in two parts (or abandons): headers with the full Content-Length, then `first` bytes.
interface Upload {
	req: ClientRequest;
	rest: () => void;
	abort: () => void;
	answered: () => number | undefined;
}
const upload = (b: GatewayBoot, method: string, path: string, body: Buffer, first: number): Upload => {
	const { port } = b.ctx.sup.health.address() as AddressInfo;
	let status: number | undefined;
	const req = httpRequest({ host: '127.0.0.1', port, method, path, agent: false, headers: { Authorization: `Bearer ${b.token}`, 'Content-Type': 'application/json', 'Content-Length': body.length } }, res => {
		status = res.statusCode;
		res.resume();
	});
	req.on('error', () => undefined);
	req.write(body.subarray(0, first));
	return { req, rest: () => req.end(body.subarray(first)), abort: () => req.destroy(), answered: () => status };
};

const noteBody = (n: number): Buffer => {
	const head = '{"title":"buffered","body":"';
	const tail = '"}';
	return Buffer.from(head + 'b'.repeat(n - head.length - tail.length) + tail, 'utf8');
};

const statusOf = (b: GatewayBoot, m: string): (string[] | undefined)[] => b.ctx.lines.filter(l => l.includes(m) && / gateway [A-Z]+ /.test(l)).map(l => / gateway (\S+) \S+ (\S+) \d+ ms$/.exec(l)?.slice(1, 3));

const untilAnswered = async (u: Upload): Promise<number | undefined> => {
	for (let i = 0; i < 5_000 && u.answered() === undefined; i++) await turns(1);
	return u.answered();
};

describe('M3-S6b every body is buffered before withApi (ADR-0003 A14 §6, N3)', () => {
	afterEach(async () => {
		await g.cleanup();
	});

	test('bf01 Data API up: a partly arrived body has not reached withApi; complete, it is forwarded whole once', async () => {
		const b = await bootServing(g, { script: slowCycles });
		const count = countWithApi(b);
		const m = marker('bf01');
		const body = noteBody(2 * MiB);
		const u = upload(b, 'PUT', `/api/notes/${m}`, body, MiB);
		await turns(200);
		const whilePartial = { calls: count.calls(), forwarded: b.stub.with(m).length };
		u.rest();
		const status = await untilAnswered(u);
		const seen = b.stub.with(m);
		expect({ whilePartial, status, calls: count.calls(), forwarded: seen.length, whole: seen[0]?.body.length === body.length })
			.toEqual({ whilePartial: { calls: 0, forwarded: 0 }, status: 200, calls: 1, forwarded: 1, whole: true });
	});

	test('bf02 in the outage: not queued while the body is partial (queuedRequests 0), queued once complete, then forwarded whole once', async () => {
		const b = await bootServing(g, { script: slowCycles });
		const m = marker('bf02');
		expect(await outageWithin(b, 10_000)).not.toBeNull();
		const body = noteBody(2 * MiB);
		const u = upload(b, 'PUT', `/api/notes/${m}`, body, MiB);
		await turns(200);
		const whilePartial = await queued(b);
		u.rest();
		let afterRest: unknown;
		for (let i = 0; i < 2_000 && (afterRest = await queued(b)) !== 1; i++) await turns(1);
		await untilApiUp(b.ctx, 60_000);
		const status = await untilAnswered(u);
		const seen = b.stub.with(m);
		expect({ whilePartial, afterRest, status, forwarded: seen.length, whole: seen[0]?.body.length === body.length })
			.toEqual({ whilePartial: 0, afterRest: 1, status: 200, forwarded: 1, whole: true });
	});

	test('bf03 N3 a client that leaves while its body is buffered never reaches withApi or the CLI; logged 499; next cycle at once', async () => {
		const b = await bootServing(g, { script: slowCycles });
		const count = countWithApi(b);
		const m = marker('bf03');
		const body = noteBody(2 * MiB);
		// Data API up.
		const up = upload(b, 'PUT', `/api/notes/${m}up`, body, MiB);
		await turns(200);
		up.abort();
		await turns(200);
		// In the outage.
		expect(await outageWithin(b, 10_000)).not.toBeNull();
		const cycleStart = Date.now();
		const down = upload(b, 'PUT', `/api/notes/${m}down`, body, MiB);
		await turns(200);
		down.abort();
		await turns(200);
		const queuedAfterAbort = await queued(b);
		await untilApiUp(b.ctx, 60_000);
		await turns(200);
		await advance(Math.max(0, cycleStart + 31_000 - Date.now()));
		const took = await outageWithin(b, 5_000);
		expect({ calls: count.calls(), forwarded: b.stub.with(m).length, queuedAfterAbort, lines: statusOf(b, m), nextCycleStoppedApiWithinMs: took, anyway: b.ctx.lines.filter(l => anywayLine.test(l)) })
			.toEqual({ calls: 0, forwarded: 0, queuedAfterAbort: 0, lines: [['PUT', '499'], ['PUT', '499']], nextCycleStoppedApiWithinMs: expect.any(Number), anyway: [] });
	});

	test('or01 in the outage, the cap (413), the file: guard (400) and the multipart refusal (400) answer at once, without withApi', async () => {
		const b = await bootServing(g, { script: slowCycles });
		const count = countWithApi(b);
		const m = marker('or01');
		expect(await outageWithin(b, 10_000)).not.toBeNull();
		const headers = { Authorization: `Bearer ${b.token}`, 'Content-Type': 'application/json' };
		const boundary = '----nstm3s6bor01';
		const attempt = async (p: Promise<GwResponse>): Promise<number | string> => {
			try {
				return (await settle(p, { fakeMs: 0, turns: 20_000 })).status;
			} catch {
				return 'no answer while the Data API is down';
			}
		};
		const statuses = {
			overCap: await attempt(send(b.ctx.sup.health, { method: 'PUT', path: `/api/notes/${m}cap`, headers, body: noteBody(10 * MiB + 1) })),
			guard: await attempt(send(b.ctx.sup.health, { method: 'POST', path: `/api/notes?${m}=guard`, headers, body: '{"title":"or01","body":"![x](file:///tmp/nst-m3s6-fixture.txt)"}' })),
			multipart: await attempt(send(b.ctx.sup.health, { method: 'POST', path: `/api/notes?${m}=mp`, headers: { ...headers, 'Content-Type': `multipart/form-data; boundary=${boundary}` }, body: `--${boundary}\r\nContent-Disposition: form-data; name="props"\r\n\r\n{"title":"or01"}\r\n--${boundary}--\r\n` })),
		};
		const apiUp = (await b.ctx.status()).body.apiUp;
		expect({ statuses, apiUp, calls: count.calls() }).toEqual({ statuses: { overCap: 413, guard: 400, multipart: 400 }, apiUp: false, calls: 0 });
	});
});
