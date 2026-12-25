// Support for the M4-S1b contract suite (docs/test-plans/M4-S1b.md): MCP clients on `front` at fixed addresses (the official SDK
// client and raw HTTP, tests/fixtures/m4-s1a/mcp-client.mjs, input on stdin so no token is in argv), the supervisor's MCP access
// lines (`MCP <method> <rpc methods> -> <status>`, packages/mcp), and the upstream recorder that stands in for `headless:8090` on
// a network of its own (tests/fixtures/m4-s1b/upstream-recorder.mjs).
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { containerLogs, containerName, freeSubnetPrefix, ipOf, nodeImage, podman, redact, repoRoot, runId, runLabel, testLabel, waitFor } from '../support/podman.ts';
import type { Stack } from '../support/podman.ts';
import type { Headless } from '../support/headless.ts';
import type { Web } from '../support/services.ts';

export const protocolVersion = '2025-06-18';
export const allowedOrigin = 'https://notes.example.test';
export const evilOrigin = 'https://evil.example';

// Front addresses (ADR-0003 A17 §3, as in tests/contract/m3-s6c/lan-only.test.ts): .10 the cloudflared stand-in, listed second in
// TRUSTED_PROXIES; .12 the first entry, where nothing runs; .11 a LAN peer, not in it.
export const trustedPeer = 10;
export const lanPeer = 11;
export const unusedProxy = 12;

// The web switches as QA reads them (docs/test-plans/M4-S1b.md §Seams W1, Q1): one name each, so a ruling changes one line.
export const mcpRouteEnv = 'MCP_ENABLED' as const;
export const mcpPublicEnv = 'MCP_PUBLIC' as const;

export interface SdkResult {
	ok: boolean;
	serverName?: string;
	protocolVersion?: string;
	tools?: string[];
	ping?: unknown;
	error?: string;
}

export interface HttpResult {
	status: number;
	headers?: Record<string, string>;
	body?: string;
	// Set by the client when the body was over its 4 MiB limit and was cut (tests/fixtures/m4-s1a/mcp-client.mjs).
	truncated?: true;
	bodyLength?: number;
	error?: string;
	elapsedMs?: number;
}

export interface Step {
	op: 'sdk' | 'http';
	url: string;
	method?: string;
	headers?: Record<string, string>;
	body?: string;
	allHeaders?: boolean;
	timeoutMs?: number;
}

const fixture = join(repoRoot, 'tests', 'fixtures', 'm4-s1a');
let counter = 0;

// One client container at `host` on front; every step runs in order. Tokens travel on stdin.
export const clientAt = (stack: Stack, host: number, steps: Step[], timeoutMs = 5 * 60_000): (SdkResult | HttpResult)[] => {
	const name = containerName(stack, `mcpc${host}-${++counter}`);
	const r = spawnSync('podman', ['run', '--rm', '-i', '--name', name, '--network', stack.net, '--ip', ipOf(stack, host),
		'--label', `${testLabel}=contract`, '--label', `${runLabel}=${runId()}`,
		'-v', `${join(repoRoot, 'node_modules')}:/work/node_modules:ro`,
		'-v', `${fixture}:/work/fixture:ro,Z`,
		nodeImage, 'node', '/work/fixture/mcp-client.mjs'], { input: JSON.stringify({ steps }), encoding: 'utf8', timeout: timeoutMs, killSignal: 'SIGKILL', maxBuffer: 16 * 1024 * 1024 });
	const line = (r.stdout ?? '').split('\n').filter(l => l.startsWith('RESULT ')).pop();
	if (r.status !== 0 || !line) throw new Error(`the MCP client at .${host} failed (exit ${r.status}, signal ${r.signal}): ${redact(`${r.stdout ?? ''}\n${r.stderr ?? ''}`).slice(-2000)}`);
	return JSON.parse(line.slice('RESULT '.length)) as (SdkResult | HttpResult)[];
};

export const http = (results: (SdkResult | HttpResult)[]): HttpResult[] => results as HttpResult[];

let id = 0;
export const rpc = (method: string, params: Record<string, unknown> = {}): string => JSON.stringify({ jsonrpc: '2.0', id: ++id, method, params });
export const initializeParams = { protocolVersion, capabilities: {}, clientInfo: { name: 'nst-m4-s1b-contract', version: '0.0.0' } };

export const mcpHeaders = (token: string | null, extra: Record<string, string> = {}): Record<string, string> => ({
	'Content-Type': 'application/json',
	Accept: 'application/json, text/event-stream',
	'MCP-Protocol-Version': protocolVersion,
	...(token === null ? {} : { Authorization: `Bearer ${token}` }),
	...extra,
});

export const urlOf = (web: Web, path = '/mcp'): string => `http://${web.ip}:8080${path}`;

export const post = (web: Web, body: string, headers: Record<string, string>, path = '/mcp', extra: Omit<Partial<Step>, 'url'> = {}): Step => ({ op: 'http', method: 'POST', headers, body, ...extra, url: urlOf(web, path) });

// The supervisor's MCP access lines (packages/mcp: one per request, `MCP <method> <rpc methods> -> <status>`).
export const mcpLines = (h: Headless): string[] => containerLogs(h.name).split('\n').filter(l => /\bMCP [A-Z]+ \S+ -> \d{3}\b/.test(l)).map(l => l.slice(l.indexOf('MCP ')));

// The barrier: `pings` pings from the LAN peer through `web`, sent after everything else and awaited one by one; once that many
// `ping -> 200` lines are logged after `before`, every request sent earlier that reached the supervisor has been logged too (the
// client awaited each answer, and a line is written when its response closes). Returns the lines after `before`.
export const barrier = async (stack: Stack, web: Web, h: Headless, token: string, before: number, pings = 1): Promise<{ first: HttpResult; lines: string[] }> => {
	const results = clientAt(stack, lanPeer, Array.from({ length: pings }, () => post(web, rpc('ping'), mcpHeaders(token)))) as HttpResult[];
	const first = results[0];
	if (first.status === 200) {
		await waitFor(`the supervisor to log ${pings} barrier ping(s)`, async () => (mcpLines(h).slice(before).filter(l => l === 'MCP POST ping -> 200').length >= pings ? true : undefined), { timeoutMs: 60_000, intervalMs: 250 });
	}
	return { first, lines: mcpLines(h).slice(before) };
};

// "web's static 404 for /mcp with the route off" missing (S1b not built): the route is on, but the answer is the static site's.
export const routeMissing = (r: HttpResult): string | undefined => (r.status === 404
	? `Missing feature (M4-AC18, ADR-0004 R-M4 §6): web answers /mcp from a peer outside TRUSTED_PROXIES with 404 although ${mcpRouteEnv}=true (no /mcp route to headless:8090)`
	: undefined);

export const expectRouted = (r: HttpResult): void => {
	const missing = routeMissing(r);
	if (missing) throw new Error(missing);
};

// ---- The upstream recorder on a network of its own ----

export interface Recorder {
	net: string;
	prefix: string;
	name: string;
}

export const startRecorder = async (stack: Stack): Promise<Recorder> => {
	const prefix = freeSubnetPrefix();
	const net = `nst-${stack.suite}-rec-${runId()}`;
	podman(['network', 'create', '--internal', '--subnet', `${prefix}.0/24`, '--label', `${testLabel}=contract`, '--label', `${runLabel}=${runId()}`, net]);
	const name = containerName(stack, 'recorder');
	podman(['run', '-d', '--name', name, '--network', net, '--ip', `${prefix}.60`, '--network-alias', 'headless',
		'--label', `${testLabel}=contract`, '--label', `${runLabel}=${runId()}`,
		'-v', `${join(repoRoot, 'tests', 'fixtures', 'm4-s1b')}:/fixture:ro,Z`, nodeImage, 'node', '/fixture/upstream-recorder.mjs']);
	stack.containers.push(name);
	await waitFor('the upstream recorder to listen', async () => (containerLogs(name).includes('recorder listening on 8090') ? true : undefined), { timeoutMs: 120_000, intervalMs: 250 });
	return { net, prefix, name };
};

export const connectToRecorder = (web: Web, rec: Recorder, host: number): void => {
	podman(['network', 'connect', '--ip', `${rec.prefix}.${host}`, rec.net, web.name]);
};

export const removeRecorderNet = (rec: Recorder | undefined): void => {
	if (rec) podman(['network', 'rm', '-f', rec.net], { allowFail: true });
};
