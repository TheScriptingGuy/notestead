// The `mcpClient` fixture's calls and the M4-S8 result helpers (docs/test-plans/M4-S8.md D2, D3). The calls go through the
// in-container probe tests/fixtures/m4-s8/in-container/mcp-call.mjs: real HTTP to the supervisor's /mcp inside the headless container,
// the bearer token read there. Nothing here knows the token.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { expect } from '@playwright/test';
import { findRepoRoot } from '../../support/repoRoot.ts';
import { redactText } from '../../support/redact.ts';

export interface McpContent { type: string; text?: string; [key: string]: unknown }

export interface McpAnswer {
	// HTTP status; 0 when the request itself failed (the probe's message is in error)
	status: number;
	result?: { content?: McpContent[]; isError?: boolean; tools?: { name: string }[]; [key: string]: unknown };
	error?: { code?: number; message: string };
	ms?: number;
}

export interface McpCallRecord { at: string; method: string; tool?: string; status: number; isError: boolean; rpcError?: string; ms?: number }

export interface McpClient {
	// One JSON-RPC request (stateless streamable HTTP: no initialize is needed, M4-S1a ac1-http).
	call: (method: string, params?: Record<string, unknown>, timeoutMs?: number) => McpAnswer;
	tool: (name: string, args?: Record<string, unknown>, timeoutMs?: number) => McpAnswer;
	// What was called so far, value-free (method, tool name, status, isError, duration): attached as mcp-calls.json on failure.
	calls: () => McpCallRecord[];
}

const probeSource = (): string => readFileSync(join(findRepoRoot(), 'tests', 'fixtures', 'm4-s8', 'in-container', 'mcp-call.mjs'), 'utf8');

// The client of one headless container. `container` must have been started with the MCP override (HeadlessService.mcp).
export const mcpClientFor = (container: string): McpClient => {
	const source = probeSource();
	const records: McpCallRecord[] = [];
	const call = (method: string, params: Record<string, unknown> = {}, timeoutMs = 150_000): McpAnswer => {
		const input = `const NST_INPUT = ${JSON.stringify({ method, params, timeoutMs })};\n`;
		const r = spawnSync('podman', ['exec', '-i', container, 'node', '--input-type=module', '-'], { input: input + source, encoding: 'utf8', timeout: timeoutMs + 30_000, killSignal: 'SIGKILL' });
		const line = (r.stdout ?? '').split('\n').filter(l => l.startsWith('RESULT ')).pop();
		const answer: McpAnswer = line
			? JSON.parse(line.slice('RESULT '.length)) as McpAnswer
			: { status: 0, error: { message: `mcp probe printed no result (exit ${r.status}): ${redactText(`${r.stdout}\n${r.stderr}`).slice(-1000)}` } };
		records.push({
			at: new Date().toISOString(), method, ...(method === 'tools/call' ? { tool: String(params.name) } : {}),
			status: answer.status, isError: answer.result?.isError === true, ...(answer.error ? { rpcError: answer.error.message.slice(0, 200) } : {}), ms: answer.ms,
		});
		return answer;
	};
	return {
		call,
		tool: (name, args = {}, timeoutMs) => call('tools/call', { name, arguments: args }, timeoutMs),
		calls: () => records.map(r => ({ ...r })),
	};
};

// The text of every content item, joined.
export const mcpText = (a: McpAnswer): string => (a.result?.content ?? []).map(c => c.text ?? '').join('\n');

// The first content item's JSON object (upstream's tools and ours answer with it); a non-JSON answer is reported as its text.
export const mcpJson = (a: McpAnswer): Record<string, unknown> => {
	try {
		const v = JSON.parse(a.result?.content?.[0]?.text ?? '') as unknown;
		if (typeof v === 'object' && v !== null && !Array.isArray(v)) return v as Record<string, unknown>;
	} catch {
		// reported below
	}
	return { notJson: (a.result?.content?.[0]?.text ?? JSON.stringify(a.error ?? null)).slice(0, 300) };
};

// A call that must have succeeded before anything is read from it: HTTP 200, no JSON-RPC error, not isError.
export const expectMcpOk = (a: McpAnswer, what: string): McpAnswer => {
	expect({ status: a.status, rpcError: a.error?.message ?? null, isError: a.result?.isError === true, text: a.result?.isError ? mcpText(a).slice(0, 300) : '' }, `${what} succeeded`)
		.toEqual({ status: 200, rpcError: null, isError: false, text: '' });
	return a;
};

// The id a create_* tool returned.
export const createdId = (a: McpAnswer, what: string): string => {
	expectMcpOk(a, what);
	const id = String(mcpJson(a).id ?? '');
	expect(id, `${what} returned a note/notebook id`).toMatch(/^[0-9a-f]{32}$/);
	return id;
};

// The supervisor's cycle counter as sync_status reports it (/status.cycle, ADR-0003 A6 §4; M4-AC14).
export const cycleOf = (mcp: McpClient): number => {
	const status = mcpJson(expectMcpOk(mcp.tool('sync_status'), 'sync_status'));
	const cycle = Number(status.cycle);
	expect(Number.isInteger(cycle), `sync_status carries a cycle counter: ${JSON.stringify(status).slice(0, 300)}`).toBe(true);
	return cycle;
};

// The cycle of sync_status's lastSync, and its result.
export const lastSyncOf = (mcp: McpClient): { cycle: number; result: string } => {
	const last = (mcpJson(expectMcpOk(mcp.tool('sync_status'), 'sync_status')).lastSync ?? {}) as { cycle?: unknown; result?: unknown };
	return { cycle: Number(last.cycle ?? -1), result: String(last.result ?? '') };
};

// M4-AC14 / R-S6 §2: sync_now {wait:true}; when it answers `running` (the cycle outlived MCP_SYNC_WAIT_MAX), sync_status is polled until
// that cycle is recorded. Returns the cycle that satisfied the request, which must have succeeded (result ok). Polls every 3 s: the
// default MCP_RATE_LIMIT_CALLS is 60 a minute.
export const syncNowDone = async (mcp: McpClient, timeoutMs = 5 * 60_000): Promise<{ cycle: number; state: string; ms: number }> => {
	const started = Date.now();
	const answer = expectMcpOk(mcp.tool('sync_now', { wait: true }), 'sync_now {wait:true}');
	const now = mcpJson(answer);
	const cycle = Number(now.cycle);
	expect({ state: ['done', 'running'].includes(String(now.state)), cycle: Number.isInteger(cycle) }, `sync_now's answer ${JSON.stringify(now).slice(0, 300)}`).toEqual({ state: true, cycle: true });
	if (now.state === 'done') {
		expect(now.result, 'the cycle sync_now ran succeeded').toBe('ok');
	} else {
		await expect.poll(() => {
			const last = lastSyncOf(mcp);
			return last.cycle >= cycle ? last.result : `cycle ${cycle} not yet recorded (lastSync.cycle ${last.cycle})`;
		}, { message: `the cycle ${cycle} sync_now started finished ok`, timeout: timeoutMs, intervals: [3_000] }).toBe('ok');
	}
	return { cycle, state: String(now.state), ms: Date.now() - started };
};
