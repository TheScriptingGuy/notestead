// M4-AC1's budget row at the library level (docs/test-plans/M4-S1a.md; ADR-0004 R-M4 §6, ADR-0003 A15 §4, A18 §4). The server is
// given a budget spy with the InFlightBudget shape (tryReserve, release, inFlight); the supervisor passes its one shared budget
// (tests/unit/m4-s1a/mount.test.ts).
//   bu01 an authenticated POST reserves 4 × its Content-Length, and does so before its body has arrived (the headers and 1 KiB
//        sent, the rest held back); once the rest arrives it is answered 200, and the reservation is released exactly once with
//        the same number of bytes after the answer.
//   bu02 a chunked POST (no Content-Length) reserves 4 × 10 MiB.
//   bu03 NEG budget short: 503 with Retry-After: 5, answered without the body (none of it sent); nothing reserved, so nothing to
//        release; no withApi call. Control: the same request with the budget free → 200.
//   bu04 the reservation comes after authentication: with the budget short, a request without the token gets 401 and tryReserve
//        is never called.
//   bu05 a client that goes away mid-body: the reservation is released exactly once.
//   bu06 (QA interpretation I6, ADR-0008 "Request bodies are capped at 10 MiB") a Content-Length above 10 MiB → 413 before the
//        body is read, with `Connection: close` (R-S1a §4), and nothing is reserved.
//   bu07 (ADR-0004 R-S1a §4, A14 §6, A18 §4) a chunked body that passes 10 MiB → 413 as soon as it does; the 4 × 10 MiB reserved
//        after authentication is released exactly once with the same bytes, inFlight() is back to 0, and nothing reached withApi.
//        Control: a chunked body under the cap is answered 200 (bu02).
import { afterEach, describe, expect, test } from '@jest/globals';
import { request as httpRequest } from 'node:http';
import type { ClientRequest, IncomingMessage } from 'node:http';
import type { AddressInfo } from 'node:net';
import { waitFor } from '../../support/poll.ts';
import { MiB, initializeParams, mcpHeaders, mcpMaxBodyBytes, post, reserveFactor, rpc, startMcp } from './support.ts';
import type { McpUnderTest } from './support.ts';

const open: McpUnderTest[] = [];
const start = async (...args: Parameters<typeof startMcp>): Promise<McpUnderTest> => {
	const m = await startMcp(...args);
	open.push(m);
	return m;
};

// A JSON-RPC initialize padded with spaces to exactly `size` bytes (valid JSON).
const padded = (size: number): Buffer => {
	const core = rpc('initialize', initializeParams);
	return Buffer.from(core + ' '.repeat(size - Buffer.byteLength(core)), 'utf8');
};

interface Held {
	req: ClientRequest;
	answer: Promise<{ status: number; headers: IncomingMessage['headers']; text: string }>;
}

// Sends the headers and the first `first` bytes of `body`; the caller writes or withholds the rest.
const hold = (m: McpUnderTest, body: Buffer, first: number, headers: Record<string, string>): Held => {
	const { port } = m.server.address() as AddressInfo;
	let req: ClientRequest | undefined;
	const answer = new Promise<{ status: number; headers: IncomingMessage['headers']; text: string }>((resolve, reject) => {
		req = httpRequest({ host: '127.0.0.1', port, method: 'POST', path: '/mcp', headers: { ...headers, 'Content-Length': String(body.length) }, agent: false }, res => {
			const chunks: Buffer[] = [];
			res.on('data', (c: Buffer) => chunks.push(c));
			res.on('end', () => resolve({ status: res.statusCode ?? 0, headers: res.headers, text: Buffer.concat(chunks).toString('utf8') }));
			res.on('error', reject);
		});
		req.on('error', () => undefined);
		req.flushHeaders();
		if (first > 0) req.write(body.subarray(0, first));
	});
	return { req: req as ClientRequest, answer };
};

describe('M4-AC1 MCP reserves from the in-flight budget (library, R-M4 §6)', () => {
	afterEach(async () => {
		while (open.length) await open.pop()?.close();
	});

	test('bu01 4 × Content-Length is reserved before the body arrives; 200 once it has; released once, with the same bytes', async () => {
		const m = await start();
		const body = padded(64 * 1024);
		const held = hold(m, body, 1024, mcpHeaders(m.token));
		await waitFor('the reservation while the body is still held back', async () => (m.budget.tryReserve.mock.calls.length > 0 ? true : undefined), { timeoutMs: 10_000, intervalMs: 10 });
		expect({ reserved: m.budget.tryReserve.mock.calls.map(c => c[0]), released: m.budget.release.mock.calls.length }).toEqual({ reserved: [reserveFactor * body.length], released: 0 });
		held.req.end(body.subarray(1024));
		const r = await held.answer;
		expect(r.status).toBe(200);
		await waitFor('the release after the answer', async () => (m.budget.release.mock.calls.length > 0 ? true : undefined), { timeoutMs: 10_000, intervalMs: 10 });
		expect({ released: m.budget.release.mock.calls.map(c => c[0]), inFlight: m.budget.inFlight() }).toEqual({ released: [reserveFactor * body.length], inFlight: 0 });
	});

	test('bu02 a chunked POST reserves 4 × 10 MiB', async () => {
		const m = await start();
		const r = await post(m, rpc('initialize', initializeParams), mcpHeaders(m.token), { chunked: true });
		expect(r.status).toBe(200);
		expect(m.budget.tryReserve.mock.calls.map(c => c[0])).toEqual([reserveFactor * mcpMaxBodyBytes]);
	});

	test('bu03 NEG budget short → 503 with Retry-After: 5 without the body; nothing reserved or released; control: free → 200', async () => {
		const short = await start({ tools: 'test', reserve: () => false });
		const body = padded(32 * 1024);
		const held = hold(short, body, 0, mcpHeaders(short.token));
		const r = await held.answer;
		held.req.destroy();
		expect({ status: r.status, retryAfter: r.headers['retry-after'] }).toEqual({ status: 503, retryAfter: '5' });
		expect({ released: short.budget.release.mock.calls.length, inFlight: short.budget.inFlight(), dataApi: short.calls }).toEqual({ released: 0, inFlight: 0, dataApi: [] });
		const free = await start({ tools: 'test' });
		expect((await post(free, body, mcpHeaders(free.token))).status).toBe(200);
	});

	test('bu04 reservation after authentication: short budget and no token → 401; tryReserve never called', async () => {
		const m = await start({ reserve: () => false });
		const r = await post(m, rpc('tools/list'), mcpHeaders(null));
		expect({ status: r.status, reserveCalls: m.budget.tryReserve.mock.calls.length }).toEqual({ status: 401, reserveCalls: 0 });
	});

	test('bu05 a client that goes away mid-body: the reservation is released exactly once', async () => {
		const m = await start();
		const body = padded(256 * 1024);
		const held = hold(m, body, 4096, mcpHeaders(m.token));
		await waitFor('the reservation', async () => (m.budget.tryReserve.mock.calls.length > 0 ? true : undefined), { timeoutMs: 10_000, intervalMs: 10 });
		held.req.destroy();
		held.answer.catch(() => undefined);
		await waitFor('the release after the client went away', async () => (m.budget.release.mock.calls.length > 0 ? true : undefined), { timeoutMs: 10_000, intervalMs: 10 });
		// One more turn: a second release would show here.
		await post(m, rpc('ping'), mcpHeaders(m.token));
		expect({ released: m.budget.release.mock.calls.filter(c => c[0] === reserveFactor * body.length).length, inFlight: m.budget.inFlight() }).toEqual({ released: 1, inFlight: 0 });
	});

	test('bu06 a Content-Length above 10 MiB → 413 with Connection: close before the body is read; nothing reserved', async () => {
		const m = await start();
		const body = Buffer.alloc(mcpMaxBodyBytes + 1, 0x20);
		const r = await post(m, body, mcpHeaders(m.token, { 'Content-Length': String(body.length) }), { partial: MiB });
		expect({ status: r.status, connection: r.headers.connection, reserveCalls: m.budget.tryReserve.mock.calls.filter(c => c[0] > 0).length }).toEqual({ status: 413, connection: 'close', reserveCalls: 0 });
	});

	test('bu07 a chunked body over 10 MiB → 413; the 4 × 10 MiB reservation is released once; inFlight 0; no withApi call', async () => {
		const m = await start();
		const body = padded(mcpMaxBodyBytes + MiB);
		const r = await post(m, body, mcpHeaders(m.token), { chunked: true });
		const reserved = reserveFactor * mcpMaxBodyBytes;
		expect({ status: r.status, reserved: m.budget.tryReserve.mock.calls.filter(c => c[0] === reserved).length }).toEqual({ status: 413, reserved: 1 });
		await waitFor('the release after the 413', async () => (m.budget.release.mock.calls.length > 0 ? true : undefined), { timeoutMs: 10_000, intervalMs: 10 });
		await post(m, rpc('ping'), mcpHeaders(m.token));
		expect({ released: m.budget.release.mock.calls.filter(c => c[0] === reserved).length, inFlight: m.budget.inFlight(), dataApi: m.calls }).toEqual({ released: 1, inFlight: 0, dataApi: [] });
	});
});
