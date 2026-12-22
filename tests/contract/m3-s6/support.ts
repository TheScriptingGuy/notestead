// Harness for the M3-S6 contract suite (docs/test-plans/M3-S6.md §Fixtures): the opt-in Data API gateway through the real `web`
// image, the headless image as built and a throwaway joplin/server at the pin, in the ADR-0006 topology of M1-S5
// (tests/contract/support/headless.ts): `front` (server, web, the other device) and the internal `back` network (web's internal
// listener, the headless container, the slow-sync proxy, the status watcher).
//   - `web` runs with DATA_API_GATEWAY=true and publishes `/api/*` on :8080 (from the host, as a LAN client would call it). It reaches
//     the gateway as `headless` on `back` (§Seams 1): exactly one headless container runs at a time, with that alias.
//   - The headless containers get the `gateway_token` secret (a throwaway 32-byte token) as /run/secrets/gateway_token.
//   - Direct calls to the CLI run inside the headless container (tests/fixtures/m3-s6/in-container/direct.mjs): the comparison
//     side of "equal a direct call" and the raw-body NEG of M3-AC17.
//   - The slow-sync proxy (tests/fixtures/m3-s6/in-container/slow-target-proxy.mjs) sits between a headless container and web's
//     internal listener; armed, it holds the next sync request, so the next cycle's outage lasts at least that long.
//   - A status watcher on `back` (tests/fixtures/m3-s2/in-container/health-status-watch.mjs) samples /healthz and /status.
// Secrets and tokens are generated per run, travel on stdin or in bind-mounted files, and are scrubbed from every artifact; the
// raw container logs are kept in memory only, for the M3-AC13 scan.
import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { request as httpRequest } from 'node:http';
import type { IncomingHttpHeaders } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { connectWebToBack, execIn, hosts, startHeadless, stopContainer, stopHeadless } from '../support/headless.ts';
import type { Back, Headless, HeadlessOptions, HeadlessStack, Secret } from '../support/headless.ts';
import { containerLogs, containerName, nodeImage, podman, redact, repoRoot, runId, runLabel, testLabel, waitFor } from '../support/podman.ts';
import type { Stack } from '../support/podman.ts';
import { startJoplinServer, startWeb, webEnvFor } from '../support/services.ts';
import type { Web } from '../support/services.ts';
import { dataApiPortExecArgs } from '../../support/dataApiPort.ts';

export const m3s6InContainer = join(repoRoot, 'tests', 'fixtures', 'm3-s6', 'in-container');
export const m3s6Mount = '/opt/notestead-m3s6';
const m3s2InContainer = join(repoRoot, 'tests', 'fixtures', 'm3-s2', 'in-container');
const m3s2Mount = '/opt/notestead-m3s2';
// back: web .20 (M1-S5), the gateway-off web .21, headless .60, the slow proxy .65, the status watcher .70 (hosts.observer).
export const backHosts = { webOff: 21, proxy: 65 };

// ---- Tokens ----

export interface GatewaySecret extends Secret {
	file: string;
}

// ADR-0008: ≥ 32 bytes. 64 hex characters; `core` is the value itself (hex survives any escaping).
export const makeGatewayToken = (dir: string, label = 'gateway_token'): GatewaySecret => {
	const value = randomBytes(32).toString('hex');
	const file = join(dir, `${label}-${randomBytes(4).toString('hex')}`);
	writeFileSync(file, `${value}\n`, { mode: 0o444 });
	return { label, value, core: value, file };
};

export const gatewayMount = (t: GatewaySecret): string[] => ['-v', `${t.file}:/run/secrets/gateway_token:ro,Z`];

// ---- The stack ----

export const startGatewayStack = async (stack: Stack, back: Back): Promise<HeadlessStack> => {
	const server = await startJoplinServer(stack, { role: 'server', host: hosts.server, testing: true });
	const web = await startWeb(stack, { role: 'web', host: hosts.web, env: webEnvFor(server.url, { DATA_API_GATEWAY: 'true' }) });
	const webBackIp = connectWebToBack(web, back);
	return { stack, back, server, web, webBackIp };
};

// The same web image with the gateway off (DATA_API_GATEWAY unset), on `front` and on `back` (so it could reach `headless`).
export const startWebOff = async (hs: HeadlessStack): Promise<Web> => {
	const web = await startWeb(hs.stack, { role: 'web-off', host: 21, env: webEnvFor(hs.server.url) });
	podman(['network', 'connect', '--ip', `${hs.back.prefix}.${backHosts.webOff}`, '--alias', 'web-off', hs.back.name, web.name]);
	return web;
};

// ---- Calls through web (from the host) ----

export interface WebAnswer {
	status: number;
	headers: Headers;
	body: Buffer;
	text: string;
	ms: number;
}

export const viaWeb = async (web: Web, path: string, init: { method?: string; headers?: Record<string, string>; body?: Buffer | string; timeoutMs?: number } = {}): Promise<WebAnswer> => {
	const started = Date.now();
	const res = await fetch(`http://127.0.0.1:${web.port}${path}`, {
		method: init.method ?? 'GET',
		headers: init.headers ?? {},
		body: init.body,
		redirect: 'manual',
		signal: AbortSignal.timeout(init.timeoutMs ?? 150_000),
	});
	const body = Buffer.from(await res.arrayBuffer());
	return { status: res.status, headers: res.headers, body, text: body.toString('utf8'), ms: Date.now() - started };
};

// The request target exactly as given (no client-side URL normalisation: fetch would resolve `..` and `%2e%2e` before sending).
export const rawViaWeb = (web: Web, path: string, headers: Record<string, string> = {}, method = 'GET'): Promise<{ status: number; text: string; headers: IncomingHttpHeaders }> => new Promise((resolve, reject) => {
	const req = httpRequest({ host: '127.0.0.1', port: web.port, method, path, headers, agent: false }, res => {
		const chunks: Buffer[] = [];
		res.on('data', (c: Buffer) => chunks.push(c));
		res.on('end', () => resolve({ status: res.statusCode ?? 0, text: Buffer.concat(chunks).toString('utf8'), headers: res.headers }));
		res.on('error', reject);
	});
	req.setTimeout(60_000, () => req.destroy(new Error(`timeout: ${method} ${path}`)));
	req.on('error', reject);
	req.end();
});

export const bearer = (t: GatewaySecret): Record<string, string> => ({ Authorization: `Bearer ${t.value}` });

// ---- Direct calls inside the headless container ----

export interface DirectRequest {
	method?: string;
	path: string;
	headers?: Record<string, string>;
	body?: Buffer | string;
	token?: false;
	digestField?: string;
}

export interface DirectAnswer {
	status: number;
	contentType: string | null;
	contentDisposition: string | null;
	length: number;
	sha256: string;
	bodyBase64?: string;
	digest?: { bytes: number; lines: number; sha256: string } | null;
}

export interface DirectResult {
	responses: DirectAnswer[];
	clipper?: Record<string, boolean>;
	error?: string;
}

export const direct = (h: Headless, requests: DirectRequest[], clipper?: { markers: string[]; waitFor: string[] }): DirectResult => {
	const input = {
		requests: requests.map(r => ({
			method: r.method, path: r.path, headers: r.headers, token: r.token, digestField: r.digestField,
			...(r.body === undefined ? {} : { bodyBase64: (Buffer.isBuffer(r.body) ? r.body : Buffer.from(r.body, 'utf8')).toString('base64') }),
		})),
		...(clipper ? { clipper } : {}),
	};
	const res = spawnSync('podman', ['exec', '-i', ...dataApiPortExecArgs(), h.name, 'node', `${m3s6Mount}/direct.mjs`], { input: JSON.stringify(input), encoding: 'utf8', timeout: 10 * 60_000, killSignal: 'SIGKILL', maxBuffer: 256 * 1024 * 1024 });
	const line = (res.stdout ?? '').split('\n').filter(l => l.startsWith('RESULT ')).pop();
	if (!line) throw new Error(`direct.mjs in ${h.name} printed no result (exit ${res.status}, signal ${res.signal}): ${redact(`${res.stdout ?? ''}\n${res.stderr ?? ''}`).slice(-1500)}`);
	const result = JSON.parse(line.slice('RESULT '.length)) as DirectResult;
	if (result.error) throw new Error(`direct.mjs in ${h.name}: ${result.error}`);
	return result;
};

export const directBody = (a: DirectAnswer): Buffer => {
	if (a.bodyBase64 === undefined) throw new Error(`the direct answer (${a.length} bytes) was too large to return`);
	return Buffer.from(a.bodyBase64, 'base64');
};

export const directJson = (a: DirectAnswer): Record<string, unknown> => JSON.parse(directBody(a).toString('utf8')) as Record<string, unknown>;

// ---- Headless containers ----

export interface Running {
	h: Headless;
	label: string;
}

export const startGatewayHeadless = (hs: HeadlessStack, opts: HeadlessOptions & { gateway: GatewaySecret | null }): Headless => startHeadless(hs, {
	...opts,
	extraArgs: [...(opts.gateway ? gatewayMount(opts.gateway) : []), '-v', `${m3s6InContainer}:${m3s6Mount}:ro,Z`, ...(opts.extraArgs ?? [])],
});

// Stops a headless container, keeping its raw log in `rawLogs` (memory only) for the M3-AC13 scan; the artifact is scrubbed.
export const stopKeepingLog = (hs: HeadlessStack, h: Headless | undefined, rawLogs: Map<string, string>): void => {
	if (!h) return;
	rawLogs.set(h.name, containerLogs(h.name));
	stopHeadless(hs, h);
};

// ---- The slow-sync proxy ----

export interface Proxy {
	name: string;
	ip: string;
}

export const startSlowProxy = async (hs: HeadlessStack): Promise<Proxy> => {
	const name = containerName(hs.stack, 'slow-proxy');
	const ip = `${hs.back.prefix}.${backHosts.proxy}`;
	podman(['run', '-d', '--name', name, '--network', hs.back.name, '--ip', ip, '--label', `${testLabel}=contract`, '--label', `${runLabel}=${runId()}`,
		'-v', `${m3s6InContainer}:${m3s6Mount}:ro,Z`, nodeImage, 'node', `${m3s6Mount}/slow-target-proxy.mjs`, `http://${hs.webBackIp}:8089`]);
	hs.stack.containers.push(name);
	await waitFor(`${name} listening`, async () => (containerLogs(name).includes('LISTENING') ? true : undefined), { timeoutMs: 60_000 });
	return { name, ip };
};

export interface ProxyEvent {
	t: number;
	action: string;
	path?: string;
	ms?: number;
}

export const proxyEvents = (p: Proxy): ProxyEvent[] => containerLogs(p.name).split('\n').filter(l => l.startsWith('{')).map(l => JSON.parse(l) as ProxyEvent);

export const armSlow = (p: Proxy, ms: number): void => {
	podman(['exec', p.name, 'sh', '-c', `printf 'slow ${ms}\\n' > /tmp/mode`]);
};

// ---- The status watcher ----

export interface StatusSample {
	n: number;
	t: number;
	path: string;
	status?: number;
	body?: Record<string, unknown> | null;
	error?: string;
}

export const startStatusWatch = (hs: HeadlessStack, label: string): string => {
	const name = containerName(hs.stack, `status-watch-${label}`);
	podman(['run', '-d', '--name', name, '--network', hs.back.name, '--ip', `${hs.back.prefix}.${hosts.observer}`, '--label', `${testLabel}=contract`, '--label', `${runLabel}=${runId()}`,
		'-v', `${m3s2InContainer}:${m3s2Mount}:ro,Z`, nodeImage, 'node', `${m3s2Mount}/health-status-watch.mjs`, `http://${hs.back.prefix}.${hosts.headless}:8090`, '50']);
	hs.stack.containers.push(name);
	return name;
};

export const statusSamples = (watch: string): StatusSample[] => containerLogs(watch).split('\n').filter(l => l.startsWith('{')).map(l => {
	const raw = JSON.parse(l) as { n: number; t: number; path: string; status?: number; body?: string; error?: string };
	let body: Record<string, unknown> | null = null;
	try {
		body = raw.body ? JSON.parse(raw.body) as Record<string, unknown> : null;
	} catch {
		body = null;
	}
	return { n: raw.n, t: raw.t, path: raw.path, status: raw.status, body, error: raw.error };
});

export const stopWatch = (hs: HeadlessStack, name: string | undefined): void => stopContainer(hs, name);

// Waits for `/healthz` → 200 {"state":"ready"} in the watcher's samples.
export const waitReady = (watch: string, h: Headless, timeoutMs = 10 * 60_000): Promise<number> => waitFor(`${h.name} ready`, async () => statusSamples(watch).find(s => s.path === '/healthz' && s.status === 200 && s.body?.state === 'ready')?.t, {
	timeoutMs,
	intervalMs: 1_000,
	failFast: () => {
		const state = podman(['inspect', '--format', '{{.State.Status}}', h.name], { allowFail: true }).stdout.trim();
		return state === 'running' ? undefined : `${h.name} is ${state}; log tail:\n${redact(containerLogs(h.name)).slice(-3000)}`;
	},
});

// ---- Files in the headless container ----

// A harmless fixture file in the headless container's /tmp (tmpfs), for the M3-AC12 NEG: random text, nothing of the profile.
export const plantFixtureFile = (h: Headless, path: string, content: string): void => {
	const r = execIn(h.name, ['sh', '-c', `printf '%s' "$0" > "$1"`, content, path]);
	if (r.code !== 0) throw new Error(`cannot write ${path} in ${h.name}: ${redact(r.stderr).slice(-500)}`);
};

export const tempDir = (): string => mkdtempSync(join(tmpdir(), 'm3s6-'));
export const removeDir = (dir: string | undefined): void => {
	if (dir) rmSync(dir, { recursive: true, force: true });
};
