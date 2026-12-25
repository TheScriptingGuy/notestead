// Unit harness for M4-S6 in the supervisor (docs/test-plans/M4-S6.md §Seams). The REAL supervisor (runSupervisor) under Jest's fake
// timers with the scripted FakeCli (the M3-S2 harness), the M3-S6 stub of the CLI's Data API, the `mcp_token` secret (MCP on at the
// health server's /mcp) and real HTTP. The gateway is off. Every wait moves the FAKE clock and is bounded; none sleeps.
import { randomBytes } from 'node:crypto';
import { makeGatewayHarness, send, settle } from '../m3-s6/support.ts';
import type { GatewayBoot, GatewayBootOptions, GatewayHarness, GwResponse } from '../m3-s6/support.ts';
import { advance } from '../m3-s2/support/harness.ts';
import type { Ctx } from '../m3-s2/support/harness.ts';
import { initializeParams, mcpHeaders, newToken, rpc } from '../m4-s1a/support.ts';
import { resultObject } from '../../support/m4s6SyncTools.ts';
import type { ContentItem } from '../../support/m4s6SyncTools.ts';

export { advance, initializeParams, rpc };
export const quiet = { SYNC_INTERVAL: '3600', WRITE_DEBOUNCE: '3600' };
export const alwaysReady = {
	probeSearchIndex: async (): Promise<{ ready: boolean }> => ({ ready: true }),
	probeResource: async (): Promise<{ encryption_applied: number; encryption_blob_encrypted: number }> => ({ encryption_applied: 0, encryption_blob_encrypted: 0 }),
};

export interface McpBoot {
	b: GatewayBoot;
	ctx: Ctx;
	token: string;
}

export const makeMcpHarness = (prefix: string): GatewayHarness => makeGatewayHarness(prefix);

// MCP on (the `mcp_token` secret), the gateway off, the timers quiet unless `env` says otherwise; waits until serving.
export const bootMcp = async (g: GatewayHarness, opts: GatewayBootOptions = {}): Promise<McpBoot> => {
	const token = newToken();
	const b = await g.boot({
		...opts,
		gatewayToken: null,
		gatewayEnv: { DATA_API_GATEWAY: undefined },
		env: { ...quiet, ...(opts.env ?? {}) },
		secrets: { mcp_token: `${token}\n`, ...(opts.secrets ?? {}) },
		options: { ...alwaysReady, ...(opts.options ?? {}) },
	});
	await b.ctx.untilState('serving', 60_000);
	return { b, ctx: b.ctx, token };
};

export interface McpAnswer {
	res: GwResponse;
	sentAt: number;
	status: number;
	result?: { content?: ContentItem[]; tools?: Record<string, unknown>[]; isError?: boolean };
	error?: { code: number; message: string };
	// The tool result's first content item as JSON (sync_now, sync_status).
	body: Record<string, unknown>;
	// The fake-clock time it took.
	fakeMs: number;
}

const parse = (res: GwResponse, sentAt: number): McpAnswer => {
	let msg: { result?: McpAnswer['result']; error?: McpAnswer['error'] } = {};
	try {
		msg = JSON.parse(res.text) as typeof msg;
	} catch {
		msg = {};
	}
	return { res, sentAt, status: res.status, result: msg.result, error: msg.error, body: resultObject(msg.result?.content), fakeMs: res.at - sentAt };
};

// Sends one MCP request now and returns the pending answer (nothing moves the clock until it is settled).
export const sendMcp = (m: McpBoot, method: string, params: Record<string, unknown> = {}): { sentAt: number; answer: Promise<GwResponse> } => {
	const sentAt = Date.now();
	return { sentAt, answer: send(m.ctx.sup.health, { method: 'POST', path: '/mcp', headers: mcpHeaders(m.token), body: rpc(method, params) }) };
};

// Settles a pending answer, moving the fake clock by at most `fakeMs` (`stepMs` a turn).
export const answerOf = async (pending: { sentAt: number; answer: Promise<GwResponse> }, fakeMs = 0, stepMs = 50): Promise<McpAnswer> =>
	parse(await settle(pending.answer, { fakeMs, stepMs }), pending.sentAt);

export const mcpCall = (m: McpBoot, method: string, params: Record<string, unknown> = {}, fakeMs = 0, stepMs = 50): Promise<McpAnswer> =>
	answerOf(sendMcp(m, method, params), fakeMs, stepMs);
export const toolCall = (m: McpBoot, name: string, args: Record<string, unknown> = {}, fakeMs = 0, stepMs = 50): Promise<McpAnswer> =>
	mcpCall(m, 'tools/call', { name, arguments: args }, fakeMs, stepMs);

// GET /status now (no clock movement).
export const statusNow = async (m: McpBoot): Promise<Record<string, unknown>> => (await m.ctx.status()).body;

export interface LastSync {
	startedAt?: unknown;
	finishedAt?: unknown;
	result?: unknown;
	error?: unknown;
	cycle?: unknown;
}
export const lastSyncOf = (body: Record<string, unknown>): LastSync | undefined => (body.lastSync ?? undefined) as LastSync | undefined;

// Moves the fake clock `stepMs` at a time until `cond` holds on a fresh /status; fails naming the step it waited for.
export const untilStatus = async (m: McpBoot, what: string, cond: (body: Record<string, unknown>) => boolean, withinMs: number, stepMs = 50): Promise<Record<string, unknown>> => {
	let last: Record<string, unknown> = {};
	for (let waited = 0; waited <= withinMs; waited += stepMs) {
		last = await statusNow(m);
		if (cond(last)) return last;
		await advance(stepMs);
	}
	throw new Error(`step "${what}": not within ${withinMs} ms (fake clock); last /status ${JSON.stringify(last)}; log tail:\n${m.ctx.lines.slice(-12).join('\n')}`);
};

export const marker = (): string => randomBytes(6).toString('hex');
