// M3-AC11, the lead's M3-S6a r1 finding C3 (docs/reviews/M3-S6a-r1.md; docs/test-plans/M3-S6.md §r1 fixes). An error the gateway
// does not expect must not be told to the client as "Notestead is shutting down" (a client would back off from a healthy service), and
// it must leave a trace in the supervisor's log, redacted, never in the answer.
// Seam: the supervisor hands the gateway `(fn, o) => strategy.withApi(fn, o)`, read at call time (supervisor.ts), so the test replaces
// `strategy.withApi` with one that rejects with an unexpected error.
//   er01 C3 an unexpected rejection (a TypeError whose message holds the gateway token and a marker) answers 500 with a JSON body
//        `{"error": <text>}` that holds neither "shutting down", the marker nor the token; one supervisor line names the marker, and no
//        line holds the token (the redactor ran).
//   er02 **NEG control** for er01: the real shutdown path (strategy.stop() stops the queue; ADR-0003 A7) still answers 503
//        `{"error":"Notestead is shutting down"}`. So er01 tells an unexpected error apart from shutdown, not every error from 503.
import { afterEach, describe, expect, test } from '@jest/globals';
import { bootServing, call, expectGateway, makeGatewayHarness, marker, settle } from './support.ts';

const g = makeGatewayHarness('m3s6-errors');

describe('M3-S6a r1 C3: an unexpected gateway error is a 500, logged and redacted, not "shutting down"', () => {
	afterEach(async () => {
		await g.cleanup();
	});

	test('er01 C3 an unexpected withApi rejection answers 500 with a fixed JSON error; the log names it, redacted', async () => {
		const b = await bootServing(g);
		const m = marker('er01');
		const strategy = b.ctx.sup.strategy as unknown as { withApi: (...args: unknown[]) => Promise<unknown> };
		strategy.withApi = async () => {
			throw new TypeError(`${m} unexpected failure near ${b.token}`);
		};
		const r = await call(b.ctx, { method: 'GET', path: '/api/notes?fields=id', headers: { Authorization: `Bearer ${b.token}` } });
		expectGateway(r);
		let body: unknown;
		try {
			body = JSON.parse(r.text);
		} catch {
			body = r.text;
		}
		const lines = b.ctx.lines;
		expect({
			status: r.status,
			errorIsText: typeof (body as { error?: unknown })?.error === 'string',
			saysShuttingDown: /shutting down/i.test(r.text),
			answerHoldsMarker: r.text.includes(m),
			answerHoldsToken: r.text.includes(b.token),
			logNamesIt: lines.some(l => l.includes(m) && !/ gateway [A-Z]+ /.test(l)),
			logHoldsToken: lines.some(l => l.includes(b.token)),
		}).toEqual({
			status: 500,
			errorIsText: true,
			saysShuttingDown: false,
			answerHoldsMarker: false,
			answerHoldsToken: false,
			logNamesIt: true,
			logHoldsToken: false,
		});
	});

	test('er02 NEG control: the real shutdown (the queue stopped) still answers 503 "Notestead is shutting down"', async () => {
		const b = await bootServing(g);
		const strategy = b.ctx.sup.strategy as unknown as { stop: () => Promise<void> };
		await settle(strategy.stop(), { fakeMs: 60_000, stepMs: 50 });
		const r = await call(b.ctx, { method: 'GET', path: '/api/notes?fields=id', headers: { Authorization: `Bearer ${b.token}` } });
		expectGateway(r);
		expect({ status: r.status, body: r.text }).toEqual({ status: 503, body: '{"error":"Notestead is shutting down"}' });
	});
});
