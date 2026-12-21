// Unit harness for M3-S6, the opt-in Data API gateway (docs/test-plans/M3-S6.md §Seams). The real supervisor (runSupervisor)
// under Jest's fake timers with the scripted FakeCli (the M3-S2 harness, tests/unit/m3-s2/support/harness.ts), plus:
//   - a stub of the CLI's Data API: a real HTTP server on 127.0.0.1 at the port the supervisor is given as `dataApiPort`, so
//     whatever the gateway forwards arrives here (method, URL, headers, the exact body bytes). It answers like upstream's
//     ClipperServer for the token check (403 `Invalid "token" parameter` unless `?token=` is the token of the current
//     `server start`), and otherwise as the test's responder says;
//   - a client for the gateway on the supervisor's own HTTP endpoint (`/api/*` on the health port, :8090 in the image,
//     ADR-0003 Decision 5 and A6 §4), which drives the fake clock while it waits for the answer.
// ADR-0003 A14 (2026-12-21) rules what the gateway accepts, forwards and logs; the expectations below follow it (forbiddenBody,
// notFoundBody, the header allow-lists).
// The seams this harness relies on (§Seams of the plan):
//   env DATA_API_GATEWAY=true turns the gateway on; the secret file `gateway_token` (ADR-0003 Decision 6) holds its token;
//   env CYCLE_QUEUE_TIMEOUT as in M3-S2; env GATEWAY_ALLOW_FILE_URLS=true turns the `file:` guard off (M3-AC12);
//   the gateway forwards `/api/<rest>` to `<api.baseUrl>/<rest>` through strategy.withApi (so the queue, the search hold and the
//   resource hold apply, ADR-0003 A7 §4, A9) with the current internal token as `?token=`.
// The default search and resource probes are replaced (always ready, never encrypted) so that the stub sees only what the
// gateway forwards; the queue tests inject their own.
import { expect } from '@jest/globals';
import { randomBytes } from 'node:crypto';
import { createServer, request as httpRequest } from 'node:http';
import type { IncomingHttpHeaders, IncomingMessage, OutgoingHttpHeaders, Server, ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { advance, makeHarness } from '../m3-s2/support/harness.ts';
import type { BootOptions, Ctx, Harness } from '../m3-s2/support/harness.ts';
import { findRepoRoot } from '../../support/repoRoot.ts';
import { waitFor } from '../../support/poll.ts';

export { advance };
export type { Ctx };

// ADR-0008: gateway token ≥ 32 bytes. 64 hex characters (32 random bytes), fresh per call.
export const newGatewayToken = (): string => randomBytes(32).toString('hex');
// A value that is never a token: the same length as a gateway token, so a length check alone can't reject it.
export const sameLengthWrong = (token: string): string => (token[0] === 'f' ? 'e' : 'f') + token.slice(1);

// ---- The stub of the CLI's Data API ----

export interface StubRequest {
	t: number;
	method: string;
	// The request target as received (path and query).
	url: string;
	path: string;
	query: URLSearchParams;
	headers: IncomingHttpHeaders;
	body: Buffer;
}

export interface StubAnswer {
	status: number;
	headers?: OutgoingHttpHeaders;
	body?: Buffer | string;
}

// 'reset': the socket is destroyed without an answer (the CLI died mid-request). 'hold': never answered (until reset()).
export type Responder = (req: StubRequest) => StubAnswer | 'reset' | 'hold' | undefined;

export interface Stub {
	port: number;
	requests: StubRequest[];
	// The token the stub accepts (the current `server start`'s api.token); set by the harness after boot.
	token: () => string | undefined;
	setToken: (current: () => string | undefined) => void;
	respond: (responder: Responder) => void;
	// Requests whose URL contains `marker` (each test marks its requests, so nothing else counts).
	with: (marker: string) => StubRequest[];
	close: () => Promise<void>;
}

// What upstream answers when no responder decides: 200 JSON naming the route (application/json, as ClipperServer's
// writeResponseJson), so a relayed answer can be compared byte for byte.
export const defaultAnswer = (req: StubRequest): StubAnswer => ({
	status: 200,
	headers: { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' },
	body: JSON.stringify({ stub: true, method: req.method, path: req.path, bytes: req.body.length }),
});

export const startStub = async (): Promise<Stub> => {
	const requests: StubRequest[] = [];
	let token: () => string | undefined = () => undefined;
	let responder: Responder = () => undefined;
	const held: ServerResponse[] = [];
	const server: Server = createServer((req: IncomingMessage, res: ServerResponse) => {
		const chunks: Buffer[] = [];
		req.on('data', (c: Buffer) => chunks.push(c));
		req.on('end', () => {
			const url = req.url ?? '/';
			const parsed = new URL(url, 'http://stub.invalid');
			const r: StubRequest = { t: Date.now(), method: req.method ?? '', url, path: parsed.pathname, query: parsed.searchParams, headers: req.headers, body: Buffer.concat(chunks) };
			requests.push(r);
			// Upstream's checkToken_: only GET /ping and the auth routes go without a token.
			const open = (r.method === 'GET' && (r.path === '/ping' || r.path === '/auth' || r.path === '/auth/check')) || (r.method === 'POST' && r.path === '/auth');
			if (!open) {
				const given = r.query.get('token');
				const expected = token();
				if (!given || given !== expected) {
					res.writeHead(403, { 'Content-Type': 'application/json' });
					res.end(JSON.stringify({ error: given ? 'Invalid "token" parameter' : 'Missing "token" parameter' }));
					return;
				}
			}
			const answer = responder(r) ?? defaultAnswer(r);
			if (answer === 'reset') {
				req.socket.destroy();
				return;
			}
			if (answer === 'hold') {
				held.push(res);
				return;
			}
			res.writeHead(answer.status, answer.headers ?? {});
			res.end(answer.body);
		});
	});
	await new Promise<void>((resolve, reject) => {
		server.once('error', reject);
		server.listen(0, '127.0.0.1', () => resolve());
	});
	const { port } = server.address() as AddressInfo;
	return {
		port,
		requests,
		token: () => token(),
		setToken: current => {
			token = current;
		},
		respond: r => {
			responder = r;
		},
		with: marker => requests.filter(r => r.url.includes(marker)),
		close: () => new Promise<void>(resolve => {
			for (const res of held) res.socket?.destroy();
			server.closeAllConnections();
			server.close(() => resolve());
		}),
	};
};

// ---- The gateway client ----

export interface GwRequest {
	method?: string;
	// The path on the supervisor's endpoint, `/api/...` with any query.
	path: string;
	// A header given as an array is sent as several header lines.
	headers?: Record<string, string | string[]>;
	body?: Buffer | string;
	// Send the body with Transfer-Encoding: chunked (no Content-Length).
	chunked?: boolean;
	// A14 §3 "answered before the body is read": send the headers (with the full Content-Length) and only this many bytes of the
	// body, then wait; the request is destroyed once the answer is complete.
	partial?: number;
	// A14 §6 the slow body: the body in `chunks` parts, one every `intervalMs` of real time (the server's request timeout runs on
	// real time). The returned promise resolves after the last part is written; `send`'s answer comes after that.
	trickle?: { chunks: number; intervalMs: number };
}

export interface GwResponse {
	status: number;
	headers: IncomingHttpHeaders;
	body: Buffer;
	text: string;
	// The instant (fake clock) the answer was complete.
	at: number;
}

export const json = (r: GwResponse): Record<string, unknown> => {
	try {
		return JSON.parse(r.text) as Record<string, unknown>;
	} catch {
		throw new Error(`the gateway answered ${r.status} with a body that is not JSON: ${r.text.slice(0, 300)}`);
	}
};

const yieldToIo = (): Promise<void> => new Promise(resolve => setImmediate(resolve));

// Sends one request to the supervisor's endpoint. The answer arrives over real sockets; `settle` lets the event loop turn.
export const send = (server: Server, req: GwRequest): Promise<GwResponse> => new Promise((resolve, reject) => {
	const { port } = server.address() as AddressInfo;
	const body = req.body === undefined ? undefined : Buffer.isBuffer(req.body) ? req.body : Buffer.from(req.body, 'utf8');
	const headers: Record<string, string | string[] | number> = { ...(req.headers ?? {}) };
	if (body && !req.chunked && headers['Content-Length'] === undefined) headers['Content-Length'] = body.length;
	let answered = false;
	const out = httpRequest({ host: '127.0.0.1', port, method: req.method ?? 'GET', path: req.path, headers, agent: false }, res => {
		answered = true;
		const chunks: Buffer[] = [];
		res.on('data', (c: Buffer) => chunks.push(c));
		res.on('end', () => {
			const b = Buffer.concat(chunks);
			resolve({ status: res.statusCode ?? 0, headers: res.headers, body: b, text: b.toString('utf8'), at: Date.now() });
		});
		res.on('error', reject);
	});
	// A server may answer (413) and close before the whole body is written: the write error after an answer is not a failure.
	out.on('error', error => {
		if (!answered) reject(error);
	});
	if (body && req.partial !== undefined) {
		out.write(body.subarray(0, req.partial));
		out.on('response', res => res.on('end', () => out.destroy()));
		return;
	}
	if (body && req.trickle) {
		const { chunks, intervalMs } = req.trickle;
		const step = Math.ceil(body.length / chunks);
		let i = 0;
		// waitFor's interval is the one real-time pause the tests may use (tests/support/poll.ts); its deadline reads the faked
		// clock, which does not move here, so only the parts written end the loop.
		void waitFor('the trickled body to be written', async () => {
			out.write(body.subarray(i * step, (i + 1) * step));
			i++;
			return i >= chunks ? true : undefined;
		}, { intervalMs, timeoutMs: Number.MAX_SAFE_INTEGER }).then(() => out.end(), (error: unknown) => reject(error));
		return;
	}
	if (body && req.chunked) {
		// Several chunks, so the gateway can't rely on one `data` event.
		const step = Math.max(1, Math.ceil(body.length / 7));
		for (let i = 0; i < body.length; i += step) out.write(body.subarray(i, i + step));
		out.end();
	} else {
		out.end(body);
	}
});

// Waits for `p` while letting real I/O run, moving the fake clock by `stepMs` per turn, at most `fakeMs` in total (0: the clock
// does not move, only pending timers due now run). Fails when `p` has not settled after `turns` loop turns.
export const settle = async <T>(p: Promise<T>, opts: { fakeMs?: number; stepMs?: number; turns?: number } = {}): Promise<T> => {
	let done = false;
	let value: T | undefined;
	let error: unknown;
	let failed = false;
	p.then(v => {
		done = true;
		value = v;
	}, (e: unknown) => {
		done = true;
		failed = true;
		error = e;
	});
	let budget = opts.fakeMs ?? 0;
	const step = opts.stepMs ?? 10;
	for (let i = 0; i < (opts.turns ?? 20_000); i++) {
		if (done) break;
		const move = Math.min(step, budget);
		budget -= move;
		await advance(move);
		await yieldToIo();
	}
	if (!done) throw new Error(`no answer: the request did not settle (fake clock moved ${(opts.fakeMs ?? 0) - budget} ms)`);
	if (failed) throw error;
	return value as T;
};

// Waits for `p` for at most `realMs` of real time without moving the fake clock: for a request whose answer depends on real I/O pacing
// (`trickle`). A turn budget is not a time bound: a fast runner spends it sooner (x64 CI, M3-S6a r1). The interval of waitFor is the
// real-time pause (tests/support/poll.ts); its own deadline reads the faked clock, so the probe count bounds the wait.
export const settleReal = async <T>(p: Promise<T>, realMs: number, intervalMs = 50): Promise<T> => {
	let done = false;
	let failed = false;
	let value: T | undefined;
	let error: unknown;
	p.then(v => {
		done = true;
		value = v;
	}, (e: unknown) => {
		done = true;
		failed = true;
		error = e;
	});
	let probes = 0;
	const budget = Math.ceil(realMs / intervalMs);
	await waitFor(`an answer within ${realMs} ms of real time`, async () => {
		probes++;
		return done ? true : undefined;
	}, { intervalMs, timeoutMs: Number.MAX_SAFE_INTEGER / 2, failFast: () => (probes >= budget ? `no answer within ${realMs} ms of real time` : undefined) });
	if (failed) throw error;
	return value as T;
};

// One request, answered without moving the fake clock further than `fakeMs`.
export const call = (ctx: Ctx, req: GwRequest, fakeMs = 0): Promise<GwResponse> => settle(send(ctx.sup.health, req), { fakeMs });

// A marker for one test's requests: a hex word, safe in paths and queries.
export const marker = (label: string): string => `nst${label.replace(/[^a-z0-9]/gi, '').toLowerCase()}${randomBytes(6).toString('hex')}`;

// ---- Boot ----

export interface GatewayBoot {
	ctx: Ctx;
	stub: Stub;
	token: string;
	// The api.token of the current `server start` (the internal token).
	internal: () => string;
}

export interface GatewayBootOptions extends BootOptions {
	// The gateway token's secret file content; null: no file. Default: a fresh token.
	gatewayToken?: string | null;
	// Extra env (DATA_API_GATEWAY defaults to "true"); a key set to undefined is left out of the environment.
	gatewayEnv?: Record<string, string | undefined>;
}

export const quiet = { SYNC_INTERVAL: '3600', WRITE_DEBOUNCE: '3600' };

export const alwaysReady = {
	probeSearchIndex: async (): Promise<{ ready: boolean }> => ({ ready: true }),
	probeResource: async (): Promise<{ encryption_applied: number; encryption_blob_encrypted: number }> => ({ encryption_applied: 0, encryption_blob_encrypted: 0 }),
};

export interface GatewayHarness {
	h: Harness;
	stubs: Stub[];
	boot: (opts?: GatewayBootOptions) => Promise<GatewayBoot>;
	cleanup: () => Promise<void>;
}

export const makeGatewayHarness = (prefix: string): GatewayHarness => {
	const h = makeHarness(prefix);
	const stubs: Stub[] = [];
	const boot = async (opts: GatewayBootOptions = {}): Promise<GatewayBoot> => {
		const stub = await startStub();
		stubs.push(stub);
		const token = opts.gatewayToken === undefined ? newGatewayToken() : opts.gatewayToken;
		const merged: Record<string, string | undefined> = { ...quiet, DATA_API_GATEWAY: 'true', ...(opts.gatewayEnv ?? {}), ...(opts.env ?? {}) };
		const env = Object.fromEntries(Object.entries(merged).filter((e): e is [string, string] => e[1] !== undefined));
		const ctx = await h.boot({
			...opts,
			env,
			secrets: token === null ? (opts.secrets ?? {}) : { gateway_token: token, ...(opts.secrets ?? {}) },
			options: { ...alwaysReady, ...(opts.options ?? {}), dataApiPort: stub.port },
		});
		const internal = (): string => {
			const tokens = ctx.serverTokens();
			const last = tokens[tokens.length - 1];
			if (!last) throw new Error('no server start has an api.token yet');
			return last;
		};
		stub.setToken(() => {
			try {
				return internal();
			} catch {
				return undefined;
			}
		});
		return { ctx, stub, token: token ?? '', internal };
	};
	const cleanup = async (): Promise<void> => {
		await h.cleanup();
		while (stubs.length) await stubs.pop()?.close();
	};
	return { h, stubs, boot, cleanup };
};

// Boots and waits until the Data API serves (the initial sync done, `server start` answering).
export const bootServing = async (g: GatewayHarness, opts: GatewayBootOptions = {}): Promise<GatewayBoot> => {
	const b = await g.boot(opts);
	await b.ctx.untilState('serving', 60_000);
	return b;
};

// ---- Assertions ----

// ADR-0003 A14 §3: one 403 body for every refused credential (no oracle), JSON.
export const forbiddenBody = '{"error":"Invalid or missing gateway token"}';
// ADR-0003 A14 §4: the gateway's own 404 for a route that is not forwarded.
export const notFoundBody = '{"error":"Not Found"}';

export const expect403 = (r: GwResponse, label: string): void => {
	expect({ label, status: r.status, type: String(r.headers['content-type'] ?? ''), body: r.text }).toEqual({ label, status: 403, type: expect.stringMatching(/^application\/json\b/), body: forbiddenBody });
};

export const expectGateway404 = (r: GwResponse, label: string): void => {
	expect({ label, status: r.status, type: String(r.headers['content-type'] ?? ''), body: r.text }).toEqual({ label, status: 404, type: expect.stringMatching(/^application\/json\b/), body: notFoundBody });
};

// ADR-0003 A14 §5: the headers the CLI may receive, and those a client may receive (plus what Node's HTTP layer adds itself).
export const forwardedHeaderAllowList = ['host', 'content-type', 'content-length', 'connection'];
export const relayedHeaderAllowList = ['content-type', 'content-disposition', 'content-length', 'retry-after', 'connection', 'date', 'keep-alive', 'transfer-encoding'];
export const unexpectedHeaders = (headers: IncomingHttpHeaders, allowed: string[]): string[] => Object.keys(headers).map(k => k.toLowerCase()).filter(k => !allowed.includes(k));

// The query string as the stub received it (raw spelling, order kept), without the leading `?`.
export const rawQuery = (r: StubRequest): string => (r.url.includes('?') ? r.url.slice(r.url.indexOf('?') + 1) : '');

// The forwarded request carries exactly one `token` query parameter, the internal one, and nothing of the gateway token.
export const expectForwardedWithInternalToken = (r: StubRequest, internal: string, gatewayToken: string): void => {
	expect(r.query.getAll('token')).toEqual([internal]);
	expect(r.url.includes(gatewayToken)).toBe(false);
};

// The gateway's 503 (ADR-0003 A6 §4, A7 §4): Retry-After an integer in [5, 60], JSON, `{"error":"<what>; retry in N s"}` with
// the same N. Returns N.
export const expect503 = (r: GwResponse, what: RegExp): number => {
	expect(r.status).toBe(503);
	const header = String(r.headers['retry-after'] ?? '');
	expect(header).toMatch(/^[0-9]+$/);
	const n = Number(header);
	expect(n).toBeGreaterThanOrEqual(5);
	expect(n).toBeLessThanOrEqual(60);
	expect(String(r.headers['content-type'] ?? '')).toMatch(/^application\/json\b/);
	const body = json(r);
	expect(Object.keys(body)).toEqual(['error']);
	expect(String(body.error)).toMatch(what);
	expect(String(body.error).endsWith(`; retry in ${n} s`)).toBe(true);
	return n;
};

// ---- The pure seam (M3-AC17 unit) ----

export interface GatewayModule {
	escapeJsonBody: (body: Buffer) => Buffer;
	// ADR-0003 A14 §6: the cap on a non-multipart body and on any body to the notes route (10 MiB), and on a multipart body to the
	// other routes (100 MiB), in bytes; a larger body is answered 413 and never forwarded.
	gatewayMaxBodyBytes?: number;
	gatewayMaxUploadBytes?: number;
}

export const loadGatewayModule = async (): Promise<GatewayModule> => {
	const path = join(findRepoRoot(), 'packages', 'headless', 'src', 'gateway.ts');
	let mod: Partial<GatewayModule>;
	try {
		mod = await import(path) as Partial<GatewayModule>;
	} catch (error) {
		throw new Error(`Missing seam (docs/test-plans/M3-S6.md §Seams 6): packages/headless/src/gateway.ts could not be loaded (${(error as Error).message.split('\n')[0]})`);
	}
	if (typeof mod.escapeJsonBody !== 'function') throw new Error('Missing seam (M3-S6 §Seams 6): gateway.ts exports no escapeJsonBody(body: Buffer): Buffer');
	return mod as GatewayModule;
};

// The gateway is off or missing: say so once, instead of a bare 404 assertion failing.
export const missingGateway = (r: GwResponse): string | undefined => (r.status === 404 && r.text === '{"error":"not found"}'
	? 'Missing feature (ADR-0003 Decision 5, M3-AC11): the supervisor answers /api/* with its own 404; no gateway is served with DATA_API_GATEWAY=true'
	: undefined);

export const expectGateway = (r: GwResponse): void => {
	const missing = missingGateway(r);
	if (missing) throw new Error(missing);
};
