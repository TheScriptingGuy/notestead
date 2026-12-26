// M5-S7 per-request timeout of data-api-client (docs/test-plans/M5-S7.md; M5.md M5-AC17 fourth bullet; ADR-0006 R-M5 §2 C-P7 m3),
// unit, with an injected fetch (the client's `fetch` option). Real timers with a short timeout: nothing here sleeps, every wait is
// bounded by `withTimeout` (tests/support/poll.ts), so a client without the timeout fails the row in seconds instead of hanging.
// Seam P1 (plan): createDataApiClient({ fetch, log, timeoutMs }); a request that has not finished (headers and body) within
// `timeoutMs` rejects with a DataApiUnreachableError (or a subclass), whose message names the method, the path and the timeout, never
// the URL or the token; the signal handed to fetch is aborted.
//   dc01 a fetch that never settles and ignores its signal: `get` rejects within the bound, no sooner than the timeout, as a
//        DataApiUnreachableError naming "GET /folders" and the timeout in ms; neither the message nor a log line holds the token.
//   dc02 the signal handed to fetch is aborted when the timeout fires.
//   dc03 the headers come but the body never ends: `get` and `getBytes` reject within the bound (the timeout covers the body).
//   dc04 every method times out: post, put, delete, postMultipart, getBytes, mcp.
//   dc05 control: the same client, a prompt answer: every method resolves with its status (the timeout does not fire early).
import { describe, expect, test } from '@jest/globals';
import { withTimeout } from '../../support/poll.ts';
import { clientModulePath } from '../m4-s1a/support.ts';

type Init = { method?: string; headers?: Record<string, string>; body?: string | Uint8Array; signal?: AbortSignal };
type FetchLike = (url: string, init?: Init) => Promise<Response>;
interface Access { baseUrl: string; token: string }
interface Client {
	get: (a: Access, path: string, query?: Record<string, string | number>) => Promise<{ status: number }>;
	post: (a: Access, path: string, json: unknown) => Promise<{ status: number }>;
	put: (a: Access, path: string, json: unknown) => Promise<{ status: number }>;
	delete: (a: Access, path: string) => Promise<{ status: number }>;
	postMultipart: (a: Access, path: string, parts: { props: Record<string, unknown>; file: { name: string; mime: string; data: Uint8Array } }) => Promise<{ status: number }>;
	getBytes: (a: Access, path: string) => Promise<{ status: number }>;
	mcp: (a: Access, message: unknown) => Promise<{ status: number }>;
}
interface ClientModule {
	createDataApiClient: (options: { fetch?: FetchLike; log?: (line: string) => void; timeoutMs?: number }) => Client;
	DataApiUnreachableError: new (...args: never[]) => Error;
}

const load = async (): Promise<ClientModule> => (await import(clientModulePath)) as ClientModule;
const token = 'f00dfeedf00dfeedf00dfeedf00dfeed';
const access: Access = { baseUrl: 'http://127.0.0.1:41184', token };
const timeoutMs = 200;
// The bound a row waits before it calls the request a hang: the timeout plus generous slack for a loaded Pi.
const boundMs = timeoutMs + 4_000;

const never = (): Promise<Response> => new Promise<Response>(() => undefined);
const stalledBody = (): Response => new Response(new ReadableStream<Uint8Array>({ start: () => undefined }), { status: 200, headers: { 'Content-Type': 'application/json' } });
const prompt = (): Response => new Response('{"items":[]}', { status: 200, headers: { 'Content-Type': 'application/json' } });

// Runs `call` and answers how it settled, and when.
const settle = async (call: () => Promise<unknown>): Promise<{ rejected: boolean; error?: unknown; elapsedMs: number }> => {
	const started = performance.now();
	try {
		await withTimeout('the Data API request (a hang if it never settles)', call(), boundMs);
		return { rejected: false, elapsedMs: performance.now() - started };
	} catch (error) {
		if (error instanceof Error && /did not answer within \d+ ms$/.test(error.message) && /a hang if it never settles/.test(error.message)) throw new Error(`Missing feature (M5-AC17, C-P7 m3): the request did not settle within ${boundMs} ms with timeoutMs ${timeoutMs}: data-api-client has no per-request timeout`);
		return { rejected: true, error, elapsedMs: performance.now() - started };
	}
};

const methods = (c: Client): [string, () => Promise<unknown>][] => [
	['get', () => c.get(access, '/folders')],
	['post', () => c.post(access, '/folders', { title: 'x' })],
	['put', () => c.put(access, '/folders/f0000000000000000000000000000001', { title: 'x' })],
	['delete', () => c.delete(access, '/folders/f0000000000000000000000000000001')],
	['postMultipart', () => c.postMultipart(access, '/resources', { props: { title: 'x' }, file: { name: 'x.txt', mime: 'text/plain', data: new Uint8Array([1]) } })],
	['getBytes', () => c.getBytes(access, '/resources/r0000000000000000000000000000001/file')],
	['mcp', () => c.mcp(access, { jsonrpc: '2.0', id: 1, method: 'tools/list' })],
];

describe('M5-AC17 C-P7 m3: data-api-client has a per-request timeout (unit)', () => {
	test('dc01 a fetch that never settles: get rejects after the timeout as DataApiUnreachableError naming the method, path and timeout, never the token', async () => {
		const mod = await load();
		const logs: string[] = [];
		const client = mod.createDataApiClient({ fetch: never, log: l => logs.push(l), timeoutMs });
		const r = await settle(() => client.get(access, '/folders'));
		const message = r.error instanceof Error ? r.error.message : String(r.error);
		expect({
			rejected: r.rejected,
			unreachable: r.error instanceof mod.DataApiUnreachableError,
			notEarly: r.elapsedMs >= timeoutMs * 0.75,
			namesRequest: message.includes('GET /folders'),
			namesTimeout: message.includes(`${timeoutMs} ms`),
			token: `${message}\n${logs.join('\n')}`.includes(token),
		}).toEqual({ rejected: true, unreachable: true, notEarly: true, namesRequest: true, namesTimeout: true, token: false });
	});

	test('dc02 the signal handed to fetch is aborted when the timeout fires', async () => {
		const mod = await load();
		const signals: (AbortSignal | undefined)[] = [];
		const client = mod.createDataApiClient({ fetch: (_url, init) => { signals.push(init?.signal); return never(); }, timeoutMs });
		const r = await settle(() => client.get(access, '/folders'));
		expect({ rejected: r.rejected, signals: signals.length, aborted: signals[0]?.aborted }).toEqual({ rejected: true, signals: 1, aborted: true });
	});

	test('dc03 headers arrive but the body never ends: get and getBytes reject within the bound', async () => {
		const mod = await load();
		const client = mod.createDataApiClient({ fetch: async () => stalledBody(), timeoutMs });
		const got = await settle(() => client.get(access, '/folders'));
		const bytes = await settle(() => client.getBytes(access, '/resources/r0000000000000000000000000000001/file'));
		expect([got, bytes].map(r => ({ rejected: r.rejected, unreachable: r.error instanceof mod.DataApiUnreachableError }))).toEqual([{ rejected: true, unreachable: true }, { rejected: true, unreachable: true }]);
	});

	test('dc04 every method times out against a fetch that never settles', async () => {
		const mod = await load();
		const client = mod.createDataApiClient({ fetch: never, timeoutMs });
		const out: [string, boolean, boolean][] = [];
		for (const [name, call] of methods(client)) {
			const r = await settle(call);
			out.push([name, r.rejected, r.error instanceof mod.DataApiUnreachableError]);
		}
		expect(out).toEqual(methods(client).map(([name]) => [name, true, true]));
	});

	test('dc05 control: a prompt answer resolves for every method with the same timeoutMs', async () => {
		const mod = await load();
		const client = mod.createDataApiClient({ fetch: async () => prompt(), timeoutMs });
		const out: [string, boolean, number | undefined][] = [];
		for (const [name, call] of methods(client)) {
			const r = await settle(async () => {
				const v = await call() as { status: number };
				out.push([name, true, v.status]);
			});
			if (r.rejected) out.push([name, false, undefined]);
		}
		expect(out).toEqual(methods(client).map(([name]) => [name, true, 200]));
	});
});
