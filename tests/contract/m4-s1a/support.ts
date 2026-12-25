// Support for the M4-S1a contract suite (docs/test-plans/M4-S1a.md): the MCP client container on `back` (the official SDK client and
// raw HTTP, tests/fixtures/m4-s1a/mcp-client.mjs), the `mcp_token` secret, and the in-container writer that uses the product client.
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { containerName, nodeImage, redact, repoRoot, runId, runLabel, testLabel } from '../support/podman.ts';
import { hosts } from '../support/headless.ts';
import type { Headless, HeadlessStack } from '../support/headless.ts';
import { dataApiPortExecArgs } from '../../support/dataApiPort.ts';
import type { GatewaySecret } from '../m3-s6/support.ts';

export const m4s1aFixtures = join(repoRoot, 'tests', 'fixtures', 'm4-s1a');
export const m4s1aMount = '/opt/notestead-m4s1a';
export const allowedOrigin = 'https://notes.example.test';
export const evilOrigin = 'https://evil.example';
export const protocolVersion = '2025-06-18';

export const mcpMount = (t: GatewaySecret): string[] => ['-v', `${t.file}:/run/secrets/mcp_token:ro,Z`];
export const inContainerArgs = ['-v', `${join(m4s1aFixtures, 'in-container')}:${m4s1aMount}:ro,Z`];

export const mcpUrl = (hs: HeadlessStack, path = '/mcp'): string => `http://${hs.back.prefix}.${hosts.headless}:8090${path}`;

export interface SdkStep {
	op: 'sdk';
	url: string;
	headers?: Record<string, string>;
}

export interface HttpStep {
	op: 'http';
	method?: string;
	url: string;
	headers?: Record<string, string>;
	body?: string;
}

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
}

// Runs the steps in one client container on `back`. The input (tokens included) goes on stdin, never in argv.
export const mcpClient = (hs: HeadlessStack, steps: (SdkStep | HttpStep)[]): (SdkResult | HttpResult)[] => {
	const name = containerName(hs.stack, `mcpclient-${Date.now().toString(36)}`);
	const r = spawnSync('podman', ['run', '--rm', '-i', '--name', name, '--network', hs.back.name, '--ip', `${hs.back.prefix}.${hosts.client}`,
		'--label', `${testLabel}=contract`, '--label', `${runLabel}=${runId()}`,
		'-v', `${join(repoRoot, 'node_modules')}:/work/node_modules:ro`,
		'-v', `${m4s1aFixtures}:/work/fixture:ro,Z`,
		nodeImage, 'node', '/work/fixture/mcp-client.mjs'], { input: JSON.stringify({ steps }), encoding: 'utf8', timeout: 5 * 60_000, killSignal: 'SIGKILL', maxBuffer: 16 * 1024 * 1024 });
	const line = (r.stdout ?? '').split('\n').filter(l => l.startsWith('RESULT ')).pop();
	if (r.status !== 0 || !line) throw new Error(`the MCP client failed (exit ${r.status}, signal ${r.signal}): ${redact(`${r.stdout ?? ''}\n${r.stderr ?? ''}`).slice(-2000)}`);
	return JSON.parse(line.slice('RESULT '.length)) as (SdkResult | HttpResult)[];
};

export const httpOnly = (results: (SdkResult | HttpResult)[]): HttpResult[] => results as HttpResult[];

let id = 0;
export const rpc = (method: string, params: Record<string, unknown> = {}): string => JSON.stringify({ jsonrpc: '2.0', id: ++id, method, params });
export const initializeParams = { protocolVersion, capabilities: {}, clientInfo: { name: 'nst-m4-s1a-contract', version: '0.0.0' } };

export const headers = (token: string | null, extra: Record<string, string> = {}): Record<string, string> => ({
	'Content-Type': 'application/json',
	Accept: 'application/json, text/event-stream',
	'MCP-Protocol-Version': protocolVersion,
	...(token === null ? {} : { Authorization: `Bearer ${token}` }),
	...extra,
});

export const step = (hs: HeadlessStack, body: string, h: Record<string, string>, path = '/mcp'): HttpStep => ({ op: 'http', method: 'POST', url: mcpUrl(hs, path), headers: h, body });

// The supervisor's own 404 (no /mcp route): say so once instead of a bare status mismatch.
export const missingMcp = (r: HttpResult): string | undefined => (r.status === 404 && (r.body ?? '').includes('"not found"')
	? 'Missing feature (ADR-0004 R-M4 §1, M4-AC1): headless:8090 answers /mcp with the supervisor\'s own 404 although the mcp_token secret is mounted'
	: undefined);

export const expectMcp = (r: HttpResult): void => {
	const missing = missingMcp(r);
	if (missing) throw new Error(missing);
};

export interface ClientWrite {
	id?: string;
	postStatus?: number;
	putStatus?: number;
	error?: string;
}

// ac19-client: one note written through the product client inside the headless container (POST metadata, then PUT body).
export const clientWrite = (h: Headless, input: { title: string; parentId: string; body: string }): ClientWrite => {
	const payload = JSON.stringify({ title: input.title, parentId: input.parentId, bodyBase64: Buffer.from(input.body, 'utf8').toString('base64') });
	const r = spawnSync('podman', ['exec', '-i', ...dataApiPortExecArgs(), h.name, 'node', `${m4s1aMount}/client-write.mjs`], { input: payload, encoding: 'utf8', timeout: 5 * 60_000, killSignal: 'SIGKILL', maxBuffer: 16 * 1024 * 1024 });
	const line = (r.stdout ?? '').split('\n').filter(l => l.startsWith('RESULT ')).pop();
	if (!line) return { error: `client-write.mjs printed no result (exit ${r.status}): ${redact(`${r.stdout ?? ''}\n${r.stderr ?? ''}`).slice(-1500)}` };
	return JSON.parse(line.slice('RESULT '.length)) as ClientWrite;
};
