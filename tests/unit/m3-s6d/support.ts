// Unit harness for M3-S6d, M3-AC24 (docs/test-plans/M3-S6d.md; ADR-0003 A15 §4 (b)): the gateway's budget for request bodies in
// flight. Built on the M3-S6 harness (tests/unit/m3-s6/support.ts: the real supervisor under fake timers, the scripted FakeCli and a
// real HTTP stub of the CLI's Data API). Added here:
//   - `openRequest`: a request whose headers are sent at once (Content-Length or chunked) and whose body is written only when the test
//     says so, or never. A request that has been given a reservation and has not sent its body holds that reservation: this is how
//     the tests fill the budget without moving any body bytes.
//   - `serverSide`: the supervisor's own IncomingMessage/ServerResponse for a marked request, taken from the health server's 'request'
//     event. The health server dispatches /api/* to the gateway synchronously (healthServer.ts handleRequest), and the gateway's
//     handler is the first 'request' listener, so when this listener runs the gateway has already taken its synchronous decision:
//     `res.headersSent` false means it was not refused "at once" (A15 §4 (b): the 503 is sent before any of the body is read).
//   - `fill` / `expectInFlightZero`: holders that add up to an exact number of reserved bytes (multipart POST /resources, reserved
//     1 × their Content-Length), and the check that nothing else is in flight: holders adding up to the whole budget are all
//     accepted (nothing was left reserved) and a 1-byte upload next to them is refused (nothing was released twice).
import { expect } from '@jest/globals';
import { request as httpRequest } from 'node:http';
import type { IncomingHttpHeaders, IncomingMessage, Server, ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { findRepoRoot } from '../../support/repoRoot.ts';
import { advance, call, marker, settle } from '../m3-s6/support.ts';
import type { GatewayBoot, GwResponse } from '../m3-s6/support.ts';

export const MiB = 1024 * 1024;
// ADR-0003 A14 §6 and A15 §4 (b).
export const capBody = 10 * MiB;
export const capUpload = 100 * MiB;
export const budget = 160 * MiB;
export const multipart = 'multipart/form-data; boundary=nstm3s6dboundary';
export const busyBody = '{"error":"The gateway is busy with other large requests; retry in 5 s"}';
export const noteId = '0123456789abcdef0123456789abcdef';

export const bearer = (b: GatewayBoot): Record<string, string> => ({ Authorization: `Bearer ${b.token}` });

// One shared buffer of bytes, sliced for every body (the 100 MiB uploads are not allocated per request).
let pool: Buffer | undefined;
export const bytes = (n: number): Buffer => {
	if (!pool) pool = Buffer.alloc(capUpload + 1, 0x61);
	if (n > pool.length) throw new Error(`bytes(${n}): larger than the pool`);
	return pool.subarray(0, n);
};

// A JSON object of exactly `n` bytes, ASCII only (escapeJsonBody leaves it unchanged, so the stub sees the same bytes).
export const jsonOfSize = (n: number): Buffer => {
	const head = '{"title":"nstm3s6d","body":"';
	const tail = '"}';
	const fill = n - head.length - tail.length;
	if (fill < 0) throw new Error(`jsonOfSize(${n}): too small`);
	return Buffer.concat([Buffer.from(head), bytes(fill), Buffer.from(tail)]);
};

// ---- Requests whose body the test writes, or never writes ----

export interface OpenRequest {
	answer: Promise<GwResponse>;
	write: (chunk: Buffer) => void;
	end: (chunk?: Buffer) => void;
	// The client goes away (an abandoned upload): the socket is destroyed.
	destroy: () => void;
	answered: () => boolean;
}

export interface OpenOptions {
	method: string;
	path: string;
	headers?: Record<string, string>;
	// Sent as Content-Length (the body is written later, or never).
	length?: number;
	// Transfer-Encoding: chunked instead of a Content-Length.
	chunked?: boolean;
}

export const openRequest = (server: Server, o: OpenOptions): OpenRequest => {
	const { port } = server.address() as AddressInfo;
	const headers: Record<string, string | number> = { ...(o.headers ?? {}) };
	if (o.length !== undefined) headers['Content-Length'] = o.length;
	if (o.chunked) headers['Transfer-Encoding'] = 'chunked';
	let answered = false;
	let gone = false;
	const out = httpRequest({ host: '127.0.0.1', port, method: o.method, path: o.path, headers, agent: false });
	const answer = new Promise<GwResponse>((resolve, reject) => {
		out.on('response', res => {
			answered = true;
			const chunks: Buffer[] = [];
			res.on('data', (c: Buffer) => chunks.push(c));
			res.on('end', () => {
				const b = Buffer.concat(chunks);
				resolve({ status: res.statusCode ?? 0, headers: res.headers, body: b, text: b.toString('utf8'), at: Date.now() });
			});
			res.on('error', reject);
		});
		// The gateway may answer and close before the body is written (503, 413): a write error after an answer is not a failure,
		// and neither is the error of a socket the test destroyed itself.
		out.on('error', error => {
			if (!answered && !gone) reject(error);
		});
	});
	answer.catch(() => undefined);
	out.flushHeaders();
	return {
		answer,
		write: chunk => {
			out.write(chunk);
		},
		end: chunk => {
			out.end(chunk);
		},
		destroy: () => {
			gone = true;
			out.destroy();
		},
		answered: () => answered,
	};
};

export interface ServerSide {
	req: IncomingMessage;
	res: ServerResponse;
	// Resolves when the supervisor's response has closed (the exchange is over on the gateway's side).
	closed: Promise<void>;
}

// The supervisor's side of the next request whose URL contains `m` (register before sending).
export const serverSide = (health: Server, m: string): Promise<ServerSide> => new Promise(resolve => {
	const on = (req: IncomingMessage, res: ServerResponse): void => {
		if (!(req.url ?? '').includes(m)) return;
		health.off('request', on);
		const closed = new Promise<void>(done => {
			if (res.closed) done();
			else res.once('close', () => done());
		});
		resolve({ req, res, closed });
	};
	health.on('request', on);
});

export interface Opened {
	// The marker in the request's query (the stub's `with(m)` finds it if it was forwarded).
	m: string;
	request: OpenRequest;
	side: ServerSide;
	// The gateway answered synchronously, in its request handler (a refusal "at once").
	refusedAtOnce: boolean;
}

// Opens a request and waits until the gateway's handler has run for it.
export const open = async (b: GatewayBoot, o: OpenOptions): Promise<Opened> => {
	const m = marker('open');
	const path = `${o.path}${o.path.includes('?') ? '&' : '?'}${m}=1`;
	const seen = serverSide(b.ctx.sup.health, m);
	const request = openRequest(b.ctx.sup.health, { ...o, path });
	const side = await settle(seen);
	return { m, request, side, refusedAtOnce: side.res.headersSent };
};

// The client leaves; resolves when the gateway's side of the exchange has closed.
export const abandon = async (held: Opened[]): Promise<void> => {
	for (const h of held) h.request.destroy();
	for (const h of held) await settle(h.side.closed);
};

// Holders adding up to exactly `total` reserved bytes: multipart POST /resources with a Content-Length and no body (1 × the size,
// A15 §4 (b)), at most one upload cap each. Fails, naming the holder, if any of them is refused.
export const fill = async (b: GatewayBoot, total: number, label: string): Promise<Opened[]> => {
	const held: Opened[] = [];
	for (let left = total, i = 1; left > 0; i++) {
		const size = Math.min(capUpload, left);
		left -= size;
		const h = await open(b, { method: 'POST', path: `/api/resources?hold=${i}`, headers: { ...bearer(b), 'Content-Type': multipart }, length: size });
		held.push(h);
		if (h.refusedAtOnce || h.request.answered()) {
			const r = await settle(h.request.answer);
			await abandon(held);
			throw new Error(`${label}: a holder of ${size} bytes (multipart POST /api/resources, reserved 1 × its size) was refused with ${r.status} ${r.text} while filling ${total} bytes of the ${budget}-byte budget: more was in flight than the test put there`);
		}
	}
	return held;
};

export const fillTo = (b: GatewayBoot, remaining: number, label: string): Promise<Opened[]> => fill(b, budget - remaining, label);

// A15 §4 (b) "When the budget is short": the exact answer.
export const expectBusy = (r: GwResponse, label: string): void => {
	expect({
		label,
		status: r.status,
		retryAfter: r.headers['retry-after'],
		connection: r.headers.connection,
		type: String(r.headers['content-type'] ?? ''),
		body: r.text,
	}).toEqual({ label, status: 503, retryAfter: '5', connection: 'close', type: expect.stringMatching(/^application\/json\b/), body: busyBody });
};

export const isBusy = (r: GwResponse): boolean => r.status === 503 && r.text === busyBody;

// Nothing is reserved: holders adding up to the whole budget are accepted, and a 1-byte upload next to them is refused.
export const expectInFlightZero = async (b: GatewayBoot, label: string): Promise<void> => {
	const held = await fill(b, budget, `${label} (in flight must be 0)`);
	try {
		const probe = await call(b.ctx, { method: 'POST', path: `/api/resources?${marker('probe')}=1`, headers: { ...bearer(b), 'Content-Type': multipart }, body: bytes(1) });
		expect({ label: `${label}: a 1-byte upload next to holders of the whole budget (in flight must not be below 0)`, busy: isBusy(probe), status: probe.status }).toEqual({ label: `${label}: a 1-byte upload next to holders of the whole budget (in flight must not be below 0)`, busy: true, status: 503 });
	} finally {
		await abandon(held);
	}
};

// Lets real I/O and due fake timers run until `cond` holds (the fake clock does not move).
export const until = async (what: string, cond: () => boolean, turns = 20_000): Promise<void> => {
	for (let i = 0; i < turns; i++) {
		if (cond()) return;
		await advance(0);
		await new Promise<void>(resolve => setImmediate(resolve));
	}
	throw new Error(`never happened: ${what}`);
};

// The access lines (A14 §9) the supervisor logged for `method path status`.
export const accessLines = (lines: string[], method: string, path: string, status: number): string[] => lines.filter(l => new RegExp(`\\bgateway ${method} ${path.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')} ${status} \\d+ ms\\b`).test(l));

export type Headers = IncomingHttpHeaders;

// ---- The seam for the never-releasing build (docs/test-plans/M3-S6d.md §Seams) ----

export const budgetModulePath = join(findRepoRoot(), 'packages', 'headless', 'src', 'gatewayBudget.ts');

export interface InFlightBudget {
	tryReserve: (bytes: number) => boolean;
	release: (bytes: number) => void;
	inFlight: () => number;
}

export interface BudgetModule {
	createInFlightBudget: (limitBytes: number) => InFlightBudget;
}
