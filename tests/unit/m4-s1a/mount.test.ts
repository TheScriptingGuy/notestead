// M4-S1a in the supervisor (docs/test-plans/M4-S1a.md; ADR-0004 R-M4 §1, §6; ADR-0003 Decision 6). The real supervisor
// (runSupervisor) under the M3-S2/M3-S6 harness: fake timers, the scripted FakeCli, a stub of the CLI's Data API, and real HTTP to
// its endpoint (the health port, :8090 in the image). Seams (§Seams S3): the secret file `mcp_token` turns /mcp on (Q2's default)
// and holds the bearer token (32-512 URL-unreserved characters, as the gateway token); env MCP_ALLOWED_ORIGINS (comma-separated),
// MCP_READ_ONLY (true|false), MCP_RATE_LIMIT_CALLS and MCP_RATE_LIMIT_WRITES (positive integers).
//   mo01 with `mcp_token`, POST /mcp on the supervisor's endpoint answers initialize (200, JSON-RPC result) with the bearer token,
//        and 401 without it; /healthz and /status answer as before.
//   mo02 without `mcp_token`, /mcp is the supervisor's own 404 (`{"error":"not found"}`), as the gateway is when off.
//   mo03 one budget per supervisor (R-M4 §6): with the gateway and MCP both on, the supervisor creates exactly one in-flight budget
//        through gatewayBudget.ts. With that budget exhausted, MCP answers 503 with Retry-After: 5 and the gateway answers its own
//        busy 503; control: with it free, MCP answers initialize 200.
//   mo04 NEG a malformed `mcp_token` (too short, a space, empty) refuses to start (exit 64, no CLI started); the error names
//        `mcp_token` and never echoes the value. Invalid MCP_READ_ONLY / MCP_RATE_LIMIT_* values refuse to start too and name the
//        variable.
//   mo05 MCP_READ_ONLY, MCP_ALLOWED_ORIGINS and MCP_RATE_LIMIT_CALLS reach the server: with MCP_ALLOWED_ORIGINS set, that Origin is
//        accepted and https://evil.example gets 403; with MCP_RATE_LIMIT_CALLS=2, the third tools/call in the minute gets 429.
import { afterEach, describe, expect, jest, test } from '@jest/globals';
import { bootServing, call, makeGatewayHarness, marker } from '../m3-s6/support.ts';
import type { GatewayBoot, GwResponse } from '../m3-s6/support.ts';
import { bearer, expectBusy, jsonOfSize } from '../m3-s6d/support.ts';
import type { BudgetModule, InFlightBudget } from '../m3-s6d/support.ts';
import { allowedOrigin, evilOrigin, initializeParams, mcpHeaders, newToken, rpc, rpcResult } from './support.ts';

jest.setTimeout(120_000);

interface MockState {
	created: number[];
	exhausted: boolean;
}

// The supervisor's budget module, wrapped: it records each budget created, and `exhausted` makes every reservation fail.
jest.mock('../../../packages/headless/src/gatewayBudget.ts', () => {
	const actual = jest.requireActual<BudgetModule>('../../../packages/headless/src/gatewayBudget.ts');
	const mockState: MockState = { created: [], exhausted: false };
	return {
		...actual,
		mockState,
		createInFlightBudget: (limitBytes: number): InFlightBudget => {
			mockState.created.push(limitBytes);
			const real = actual.createInFlightBudget(limitBytes);
			return {
				tryReserve: bytes => (mockState.exhausted && bytes > 0 ? false : real.tryReserve(bytes)),
				release: bytes => real.release(bytes),
				inFlight: () => real.inFlight(),
			};
		},
	};
});

const state = (): MockState => jest.requireMock<{ mockState: MockState }>('../../../packages/headless/src/gatewayBudget.ts').mockState;

const g = makeGatewayHarness('m4s1a-mount');

const mcp = (b: GatewayBoot, body: string, headers: Record<string, string>): Promise<GwResponse> => call(b.ctx, { method: 'POST', path: '/mcp', headers, body });

const missingMcp = (r: GwResponse): string | undefined => (r.status === 404 && r.text === '{"error":"not found"}'
	? 'Missing feature (ADR-0004 R-M4 §1, M4-AC1): the supervisor answers /mcp with its own 404 although the mcp_token secret is there'
	: undefined);

describe('M4-S1a /mcp in the supervisor (R-M4 §1, §6)', () => {
	afterEach(async () => {
		state().exhausted = false;
		state().created.length = 0;
		await g.cleanup();
	});

	test('mo01 with mcp_token: POST /mcp answers initialize with the token (200) and 401 without; /healthz and /status unchanged', async () => {
		const token = newToken();
		const b = await bootServing(g, { secrets: { mcp_token: `${token}\n` } });
		const init = await mcp(b, rpc('initialize', initializeParams), mcpHeaders(token));
		const missing = missingMcp(init);
		if (missing) throw new Error(missing);
		expect(init.status).toBe(200);
		expect(rpcResult(init).protocolVersion).toEqual(expect.any(String));
		expect((await mcp(b, rpc('tools/list'), mcpHeaders(null))).status).toBe(401);
		const health = await call(b.ctx, { path: '/healthz' });
		const status = await call(b.ctx, { path: '/status' });
		expect({ healthState: typeof (JSON.parse(health.text) as { state?: unknown }).state, status: status.status }).toEqual({ healthState: 'string', status: 200 });
	});

	test('mo02 without mcp_token, /mcp is the supervisor\'s own 404', async () => {
		const b = await bootServing(g);
		const r = await mcp(b, rpc('initialize', initializeParams), mcpHeaders(newToken()));
		expect({ status: r.status, body: r.text }).toEqual({ status: 404, body: '{"error":"not found"}' });
	});

	test('mo03 one budget per supervisor: gateway and MCP on → one budget; exhausted → MCP 503 Retry-After 5 and the gateway\'s busy 503; free → 200', async () => {
		const token = newToken();
		const b = await bootServing(g, { secrets: { mcp_token: `${token}\n` } });
		const first = await mcp(b, rpc('initialize', initializeParams), mcpHeaders(token));
		const missing = missingMcp(first);
		if (missing) throw new Error(missing);
		expect(first.status).toBe(200);
		expect(state().created).toEqual([160 * 1024 * 1024]);
		state().exhausted = true;
		const refused = await mcp(b, rpc('initialize', initializeParams), mcpHeaders(token));
		expect({ status: refused.status, retryAfter: refused.headers['retry-after'] }).toEqual({ status: 503, retryAfter: '5' });
		const gw = await call(b.ctx, { method: 'POST', path: `/api/notes?${marker('mo03')}=1`, headers: { ...bearer(b), 'Content-Type': 'application/json' }, body: jsonOfSize(1024) });
		expectBusy(gw, 'a gateway POST while the shared budget is exhausted');
		state().exhausted = false;
		expect((await mcp(b, rpc('initialize', initializeParams), mcpHeaders(token))).status).toBe(200);
	});

	test('mo04 NEG a malformed mcp_token or MCP_* value refuses to start (64, no CLI); the error names it and never echoes the value', async () => {
		const values: [string, string][] = [['too short', 'abc123'], ['a space', `${newToken().slice(0, 40)} ${newToken().slice(0, 10)}`], ['empty', '']];
		for (const [label, value] of values) {
			const r = await g.h.bootRefused({}, undefined, { mcp_token: `${value}\n` });
			expect({ label, exits: r.exits, cliStarts: r.cliStarts }).toEqual({ label, exits: [64], cliStarts: 0 });
			expect({ label, named: r.lines.some(l => l.includes('mcp_token')), echoed: value !== '' && r.lines.some(l => l.includes(value)) }).toEqual({ label, named: true, echoed: false });
			await g.cleanup();
		}
		for (const [name, value] of [['MCP_READ_ONLY', 'yes'], ['MCP_RATE_LIMIT_CALLS', '0'], ['MCP_RATE_LIMIT_CALLS', 'ten'], ['MCP_RATE_LIMIT_WRITES', '-1']]) {
			const r = await g.h.bootRefused({ [name]: value }, undefined, { mcp_token: `${newToken()}\n` });
			expect({ name, value, exits: r.exits, cliStarts: r.cliStarts, named: r.lines.some(l => l.includes(name)) }).toEqual({ name, value, exits: [64], cliStarts: 0, named: true });
			await g.cleanup();
		}
	});

	test('mo05 MCP_ALLOWED_ORIGINS and MCP_RATE_LIMIT_CALLS reach the server: allowed Origin 200, evil 403; third tools/call → 429', async () => {
		const token = newToken();
		const b = await bootServing(g, { secrets: { mcp_token: `${token}\n` }, env: { MCP_ALLOWED_ORIGINS: `https://other.example.test,${allowedOrigin}`, MCP_RATE_LIMIT_CALLS: '2' } });
		const allowed = await mcp(b, rpc('initialize', initializeParams), mcpHeaders(token, { Origin: allowedOrigin }));
		const missing = missingMcp(allowed);
		if (missing) throw new Error(missing);
		const evil = await mcp(b, rpc('initialize', initializeParams), mcpHeaders(token, { Origin: evilOrigin }));
		expect([allowed.status, evil.status]).toEqual([200, 403]);
		const calls: number[] = [];
		for (let i = 0; i < 3; i++) calls.push((await mcp(b, rpc('tools/call', { name: 'nst_no_such_tool', arguments: {} }), mcpHeaders(token))).status);
		expect(calls).toEqual([200, 200, 429]);
	});
});
