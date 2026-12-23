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
// ADR-0004 R-S1a rows:
//   mo06 (§2) one start line in both states: with `mcp_token`, exactly one line containing `MCP endpoint` says `on` and `/mcp`;
//        without it, exactly one says `off` and names `mcp_token`. Neither holds the token.
//   mo07 (§2) NEG an `mcp_token` failing ^[A-Za-z0-9._~-]{32,512}$ after one trailing newline is stripped (31 and 513 characters,
//        `+`, `/`, `=`, a space, two trailing newlines) exits 64 before any CLI start; the line names `mcp_token` and the rule (its
//        bounds 32 and 512) and never the value. Control: 32 and 512 characters of the whole alphabet, with one newline, serve.
//   mo08 (§2) NEG an `mcp_token` equal to the `gateway_token` exits 64 before any CLI start, naming both secrets and echoing
//        neither value. Control: two different tokens serve.
//   mo09 (§3) NEG MCP_RATE_LIMIT_CALLS and MCP_RATE_LIMIT_WRITES set to `0`, `10001`, `1e3`, empty, `+5`, ` 5` or `-1` exit 64
//        before any CLI start, the line naming the variable and the range (1 and 10000). Control: `1` and `10000` serve.
//   mo10 (§4) NEG an MCP_ALLOWED_ORIGINS entry that is not an origin as WHATWG URL serialises it (`https://Host/`, a path, a
//        trailing `/`, the default port, upper case) exits 64 before any CLI start, the line naming the variable and the entry's
//        position (2 here). Control: `https://other.example.test,http://localhost:8080` serves.
import { afterEach, describe, expect, jest, test } from '@jest/globals';
import { bootServing, call, makeGatewayHarness, marker, quiet } from '../m3-s6/support.ts';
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

// The alphabet of A14 §3's rule, for tokens at the bounds.
const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789._~-';
// Starts 40 characters in, so even 32 characters include `.`, `_`, `~` and `-`.
const tokenOf = (length: number): string => Array.from({ length }, (_, i) => alphabet[(i + 40) % alphabet.length]).join('');
const mcpLines = (lines: string[]): string[] => lines.filter(l => l.includes('MCP endpoint'));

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

	test('mo06 one start line in both states: `MCP endpoint` on /mcp with mcp_token, off naming mcp_token without; no token in it', async () => {
		const token = newToken();
		const on = await bootServing(g, { secrets: { mcp_token: `${token}\n` } });
		const onLines = mcpLines(on.ctx.lines);
		expect({ count: onLines.length, on: onLines.every(l => /\bon\b/.test(l) && l.includes('/mcp')), token: on.ctx.lines.some(l => l.includes(token)) })
			.toEqual({ count: 1, on: true, token: false });
		await g.cleanup();
		const off = await bootServing(g);
		const offLines = mcpLines(off.ctx.lines);
		expect({ count: offLines.length, off: offLines.every(l => /\boff\b/.test(l) && l.includes('mcp_token')) }).toEqual({ count: 1, off: true });
	});

	test('mo07 NEG an mcp_token failing ^[A-Za-z0-9._~-]{32,512}$ exits 64 naming the rule, never the value; control: 32 and 512 characters serve', async () => {
		const refusedValues: [string, string][] = [
			['31 characters', `${tokenOf(31)}\n`], ['513 characters', `${tokenOf(513)}\n`], ['a +', `${tokenOf(40)}+x\n`], ['a /', `${tokenOf(40)}/x\n`],
			['an =', `${tokenOf(40)}=\n`], ['a space', `${tokenOf(20)} ${tokenOf(20)}\n`], ['two trailing newlines', `${tokenOf(40)}\n\n`],
		];
		for (const [label, content] of refusedValues) {
			const r = await g.h.bootRefused({}, undefined, { mcp_token: content });
			const value = content.replace(/\n+$/, '');
			expect({ label, exits: r.exits, cliStarts: r.cliStarts }).toEqual({ label, exits: [64], cliStarts: 0 });
			const named = r.lines.filter(l => l.includes('mcp_token'));
			expect({ label, named: named.length > 0, rule: named.some(l => l.includes('32') && l.includes('512')), echoed: r.lines.some(l => l.includes(value)) })
				.toEqual({ label, named: true, rule: true, echoed: false });
			await g.cleanup();
		}
		for (const length of [32, 512]) {
			const token = tokenOf(length);
			const b = await bootServing(g, { secrets: { mcp_token: `${token}\n` } });
			const r = await mcp(b, rpc('initialize', initializeParams), mcpHeaders(token));
			const missing = missingMcp(r);
			if (missing) throw new Error(missing);
			expect({ length, exits: b.ctx.exits.map(e => e.code), status: r.status }).toEqual({ length, exits: [], status: 200 });
			await g.cleanup();
		}
	});

	test('mo08 NEG mcp_token equal to gateway_token exits 64 naming both, echoing neither; control: different tokens serve', async () => {
		const shared = newToken();
		const r = await g.h.bootRefused({ ...quiet, DATA_API_GATEWAY: 'true' }, undefined, { gateway_token: `${shared}\n`, mcp_token: `${shared}\n` });
		expect({ exits: r.exits, cliStarts: r.cliStarts }).toEqual({ exits: [64], cliStarts: 0 });
		expect({ named: r.lines.some(l => l.includes('mcp_token') && l.includes('gateway_token')), echoed: r.lines.some(l => l.includes(shared)) }).toEqual({ named: true, echoed: false });
		await g.cleanup();
		const token = newToken();
		const b = await bootServing(g, { secrets: { mcp_token: `${token}\n` } });
		const ok = await mcp(b, rpc('initialize', initializeParams), mcpHeaders(token));
		const missing = missingMcp(ok);
		if (missing) throw new Error(missing);
		expect({ different: b.token !== token, status: ok.status }).toEqual({ different: true, status: 200 });
	});

	test('mo09 NEG MCP_RATE_LIMIT_CALLS/WRITES 0, 10001, 1e3, empty, +5, " 5", -1 exit 64 naming the variable and 1..10000; control: 1 and 10000 serve', async () => {
		for (const name of ['MCP_RATE_LIMIT_CALLS', 'MCP_RATE_LIMIT_WRITES']) {
			for (const value of ['0', '10001', '1e3', '', '+5', ' 5', '-1']) {
				const r = await g.h.bootRefused({ [name]: value }, undefined, { mcp_token: `${newToken()}\n` });
				const named = r.lines.filter(l => l.includes(name));
				expect({ name, value, exits: r.exits, cliStarts: r.cliStarts, named: named.length > 0, range: named.some(l => /\b1\b/.test(l) && l.includes('10000')) })
					.toEqual({ name, value, exits: [64], cliStarts: 0, named: true, range: true });
				await g.cleanup();
			}
			for (const value of ['1', '10000']) {
				const token = newToken();
				const b = await bootServing(g, { secrets: { mcp_token: `${token}\n` }, env: { [name]: value } });
				const r = await mcp(b, rpc('initialize', initializeParams), mcpHeaders(token));
				const missing = missingMcp(r);
				if (missing) throw new Error(missing);
				expect({ name, value, exits: b.ctx.exits.map(e => e.code), status: r.status }).toEqual({ name, value, exits: [], status: 200 });
				await g.cleanup();
			}
		}
	});

	test('mo10 NEG an MCP_ALLOWED_ORIGINS entry that is not a serialised origin exits 64 naming its position; control: valid origins serve', async () => {
		for (const entry of ['https://Host/', 'https://notes.example.test/path', 'https://notes.example.test/', 'https://notes.example.test:443', 'HTTPS://notes.example.test']) {
			const r = await g.h.bootRefused({ MCP_ALLOWED_ORIGINS: `https://other.example.test,${entry}` }, undefined, { mcp_token: `${newToken()}\n` });
			const named = r.lines.filter(l => l.includes('MCP_ALLOWED_ORIGINS'));
			expect({ entry, exits: r.exits, cliStarts: r.cliStarts, named: named.length > 0, position: named.some(l => /\b2\b/.test(l)) })
				.toEqual({ entry, exits: [64], cliStarts: 0, named: true, position: true });
			await g.cleanup();
		}
		const token = newToken();
		const b = await bootServing(g, { secrets: { mcp_token: `${token}\n` }, env: { MCP_ALLOWED_ORIGINS: 'https://other.example.test,http://localhost:8080' } });
		const r = await mcp(b, rpc('initialize', initializeParams), mcpHeaders(token, { Origin: 'http://localhost:8080' }));
		const missing = missingMcp(r);
		if (missing) throw new Error(missing);
		expect({ exits: b.ctx.exits.map(e => e.code), status: r.status }).toEqual({ exits: [], status: 200 });
	});
});
