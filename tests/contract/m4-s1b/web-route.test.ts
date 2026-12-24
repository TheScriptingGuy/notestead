// M4-S1b contract suite (docs/test-plans/M4-S1b.md; ADR-0004 R-M4 §6, ADR-0008 "MCP exposure", ADR-0003 A15 §1, A17, A6 §4):
// `web`'s `/mcp` route to the supervisor and its exposure gate. A throwaway joplin/server at the pin; the ADR-0006 topology. On
// `front`: .10 the cloudflared stand-in (second entry of a two-entry TRUSTED_PROXIES, A17 §3; nothing runs at .12, the first), .11 a
// LAN peer. Every web has CLIENT_IP_HEADER=CF-Connecting-IP and TRUSTED_PROXIES="<.12>/32 <.10>/32":
//   web       MCP route on, MCP_PUBLIC unset (false): reaches `headless` on `back`
//   web-off   MCP route off: the reference answer (A17 §1)
//   web-pub   MCP route on, MCP_PUBLIC=true: reaches `headless` on `back`
//   web-rec   MCP route on, MCP_PUBLIC=true, on a network of its own where `headless:8090` is the upstream recorder
// One headless container with `mcp_token`, MCP_ALLOWED_ORIGINS=https://notes.example.test, MCP_RATE_LIMIT_CALLS=6 (a plain account).
//   ac1-web       M4-AC1 through web: from .11, raw initialize → 200 application/json, no Mcp-Session-Id, Cache-Control no-store and
//                 no-transform; tools/list → 200; the official SDK client initializes, lists tools and pings. Data level: the
//                 supervisor logged the requests.
//   ac18-gate     MCP_PUBLIC=false: from .10, every /mcp request (a valid Bearer, also with a forged CF-Connecting-IP / X-Forwarded-For /
//                 X-Real-IP naming the LAN peer; no token; `?token=`; GET; an OPTIONS preflight; `/mcp/`) gets web-off's whole answer
//                 (status 404, every header but Date, body). Sanity: two web-off batches agree. Data level: the supervisor logged
//                 none of them (the barrier's ping is the only new line).
//   ac18-lan      control: from .11 with the token through web → 200, logged by the supervisor.
//   ac18-public   MCP_PUBLIC=true: the same tunnel-peer request with the token → 200 with Cache-Control no-store, no-transform; the SDK
//                 client works from .10 through web-pub; logged.
//   ac18-neg      NEG MCP_PUBLIC=true from .10: no token → 401; a forged Cf-Access-Jwt-Assertion (and -Authenticated-User-Email) without
//                 a bearer → 401. Both reached the supervisor (logged with 401): the bearer decides, Cloudflare Access never stands in.
//   ac18-origin   the Origin check applies on both paths: https://evil.example with the token → 403 through web (.11) and web-pub (.10);
//                 control: the allow-listed Origin → 200 on both.
//   ac18-rate     the rate limit applies on both paths (one count per server): six tools/call, three through each path → 200; the
//                 seventh through web-pub and the eighth through web → 429 with Retry-After in whole seconds.
//   ac18-strip    through web-rec: Cookie, Cf-Access-Jwt-Assertion, Cf-Access-Authenticated-User-Email and Cf-Access-Client-Secret
//                 never reach the upstream; control: Authorization does. The answer's Cache-Control is the route's no-store,
//                 no-transform alone, not the upstream's max-age.
//   ac18-slow     an MCP answer that takes 95 s still arrives through web (no response-header timeout of 90 s or less, A6 §4).
//   ac18-scan     no web log and no headless log holds the MCP token or a Data API token the suite read, or an unredacted `token=`
//                 value; control: web's log holds /mcp access lines.
import { afterAll, beforeAll, describe, expect, test } from '@jest/globals';
import { randomBytes } from 'node:crypto';
import { connectWebToBack, createBack, createUser, headlessImage, hosts, removeBack, scrub, startObserver, waitForReady } from '../support/headless.ts';
import type { Back, Headless, HeadlessStack, Secret, User } from '../support/headless.ts';
import { containerLogs, createStack, ipOf, podman, teardownStack } from '../support/podman.ts';
import type { Stack } from '../support/podman.ts';
import { startJoplinServer, startWeb, webEnvFor } from '../support/services.ts';
import type { Web } from '../support/services.ts';
import { readApiToken } from '../m3-s4/support.ts';
import { makeGatewayToken, removeDir, startGatewayHeadless, tempDir } from '../m3-s6/support.ts';
import { mcpMount } from '../m4-s1a/support.ts';
import type { GatewaySecret } from '../m3-s6/support.ts';
import {
	allowedOrigin, barrier, clientAt, connectToRecorder, evilOrigin, expectRouted, http, initializeParams, lanPeer, mcpHeaders, mcpLines, mcpPublicEnv,
	mcpRouteEnv, post, removeRecorderNet, rpc, startRecorder, trustedPeer, unusedProxy,
} from './support.ts';
import type { HttpResult, Recorder, SdkResult, Step } from './support.ts';

const minute = 60_000;
const tag = (): string => randomBytes(4).toString('hex');
const directives = (v: string | undefined): string[] => (v ?? '').split(',').map(d => d.trim().toLowerCase()).filter(Boolean).sort();

describe('M4-S1b web\'s /mcp route and the exposure gate (contract)', () => {
	let stack: Stack | undefined;
	let back: Back | undefined;
	let rec: Recorder | undefined;
	let dir: string | undefined;
	let token: GatewaySecret;
	let hs: HeadlessStack;
	let webOff: Web;
	let webPub: Web;
	let webRec: Web;
	let user: User;
	let h: Headless | undefined;
	const apiTokens: string[] = [];
	const scrubbed: Secret[] = [];

	beforeAll(async () => {
		headlessImage();
		stack = createStack('m4s1bweb', 'm4-s1b');
		back = createBack(stack);
		dir = tempDir();
		token = makeGatewayToken(dir, 'mcp_token');
		scrubbed.push(token);
		const server = await startJoplinServer(stack, { role: 'server', host: hosts.server, testing: true });
		const trusted = { TRUSTED_PROXIES: `${ipOf(stack, unusedProxy)}/32 ${ipOf(stack, trustedPeer)}/32`, CLIENT_IP_HEADER: 'CF-Connecting-IP' };
		const web = await startWeb(stack, { role: 'web', host: hosts.web, env: webEnvFor(server.url, { [mcpRouteEnv]: 'true', ...trusted }) });
		const webBackIp = connectWebToBack(web, back);
		hs = { stack, back, server, web, webBackIp };
		webOff = await startWeb(stack, { role: 'web-off', host: 21, env: webEnvFor(server.url, trusted) });
		webPub = await startWeb(stack, { role: 'web-pub', host: 22, env: webEnvFor(server.url, { [mcpRouteEnv]: 'true', [mcpPublicEnv]: 'true', ...trusted }) });
		podman(['network', 'connect', '--ip', `${back.prefix}.22`, back.name, webPub.name]);
		rec = await startRecorder(stack);
		webRec = await startWeb(stack, { role: 'web-rec', host: 23, env: webEnvFor(server.url, { [mcpRouteEnv]: 'true', [mcpPublicEnv]: 'true', ...trusted }) });
		connectToRecorder(webRec, rec, 23);
		user = await createUser(server);
		scrubbed.push(user.password);
		h = startGatewayHeadless(hs, {
			label: 'm', env: { JOPLIN_SERVER_URL: 'http://web:8089/joplin-server', JOPLIN_USERNAME: user.email, MCP_ALLOWED_ORIGINS: allowedOrigin, MCP_RATE_LIMIT_CALLS: '6' },
			password: user.password, master: null, gateway: null, extraArgs: mcpMount(token),
		});
		await waitForReady(startObserver(hs, 'm'), h);
		apiTokens.push(readApiToken(h));
	}, 60 * minute);

	afterAll(() => {
		teardownStack(stack);
		removeBack(back);
		removeRecorderNet(rec);
		removeDir(dir);
	}, 5 * minute);

	const live = (): Headless => {
		if (!h) throw new Error('the headless container did not start');
		return h;
	};
	const from = (peer: number, steps: Step[]): (SdkResult | HttpResult)[] => {
		if (!stack) throw new Error('no stack');
		return clientAt(stack, peer, steps);
	};
	const sdkVia = (web: Web): Step => ({ op: 'sdk', url: `http://${web.ip}:8080/mcp`, headers: { Authorization: `Bearer ${token.value}` } });
	const toolCall = (): string => rpc('tools/call', { name: 'nst_no_such_tool', arguments: {} });
	const routedBarrier = async (before: number): Promise<string[]> => {
		if (!stack) throw new Error('no stack');
		const { first, lines } = await barrier(stack, hs.web, live(), token.value, before, 2);
		expectRouted(first);
		return lines;
	};

	test('ac1-web: M4-AC1 through web: raw initialize 200 JSON, no session id, no-store and no-transform; tools/list 200; the SDK client works', async () => {
		const hb = live();
		const before = mcpLines(hb).length;
		const [init, list, sdk] = from(lanPeer, [
			post(hs.web, rpc('initialize', initializeParams), mcpHeaders(token.value), '/mcp', { allHeaders: true }),
			post(hs.web, rpc('tools/list'), mcpHeaders(token.value)),
			sdkVia(hs.web),
		]) as [HttpResult, HttpResult, SdkResult];
		expectRouted(init);
		expect({ status: init.status, json: /^application\/json/i.test(init.headers?.['content-type'] ?? ''), session: init.headers?.['mcp-session-id'], cache: directives(init.headers?.['cache-control']) })
			.toEqual({ status: 200, json: true, session: undefined, cache: ['no-store', 'no-transform'] });
		expect((JSON.parse(init.body ?? '{}') as { result?: { protocolVersion?: unknown } }).result?.protocolVersion).toEqual(expect.any(String));
		expect({ status: list.status, tools: Array.isArray((JSON.parse(list.body ?? '{}') as { result?: { tools?: unknown } }).result?.tools) }).toEqual({ status: 200, tools: true });
		expect({ ok: sdk.ok, error: sdk.error, ping: sdk.ping }).toEqual({ ok: true, error: undefined, ping: {} });
		expect(mcpLines(hb).slice(before)).toEqual(expect.arrayContaining(['MCP POST initialize -> 200', 'MCP POST tools/list -> 200']));
	}, 10 * minute);

	test('ac18-gate: MCP_PUBLIC=false: from a trusted peer every /mcp request gets web-off\'s whole 404 (every header but Date, body); the supervisor sees none', async () => {
		const hb = live();
		const t = tag();
		const lan = ipOf(hs.stack, lanPeer);
		const cases: { id: string; method?: string; path?: string; headers: Record<string, string>; body?: string }[] = [
			{ id: 'bearer', headers: mcpHeaders(token.value), body: rpc('initialize', initializeParams) },
			{ id: 'forged-lan', headers: mcpHeaders(token.value, { 'CF-Connecting-IP': lan, 'X-Forwarded-For': lan, 'X-Real-IP': lan }), body: rpc('tools/list') },
			{ id: 'no-token', headers: mcpHeaders(null), body: rpc('tools/list') },
			{ id: 'query-token', path: `/mcp?token=${token.value}&nst${t}=1`, headers: mcpHeaders(null), body: rpc('tools/list') },
			{ id: 'get', method: 'GET', headers: { Authorization: `Bearer ${token.value}`, Accept: 'text/event-stream' } },
			{ id: 'options', method: 'OPTIONS', headers: { Origin: 'https://elsewhere.example', 'Access-Control-Request-Method': 'POST', 'Access-Control-Request-Headers': 'authorization, content-type' } },
			{ id: 'trailing-slash', path: '/mcp/', headers: mcpHeaders(token.value), body: rpc('ping') },
		];
		const steps = (web: Web): Step[] => cases.map(c => ({ op: 'http', method: c.method ?? 'POST', url: `http://${web.ip}:8080${c.path ?? '/mcp'}`, headers: c.headers, body: c.body, allHeaders: true }));
		const before = mcpLines(hb).length;
		const got = http(from(trustedPeer, steps(hs.web)));
		const reference = http(from(trustedPeer, steps(webOff)));
		const referenceAgain = http(from(trustedPeer, steps(webOff)));
		const shape = (r: HttpResult): Record<string, unknown> => ({ status: r.status, headers: r.headers, body: r.body });
		// The reference first (it holds today and must keep holding), then the comparison, then what the supervisor saw.
		expect(cases.map((c, i) => ({ id: c.id, status: reference[i].status }))).toEqual(cases.map(c => ({ id: c.id, status: 404 })));
		expect(referenceAgain.map(shape)).toEqual(reference.map(shape));
		expect(cases.map((c, i) => ({ id: c.id, ...shape(got[i]) }))).toEqual(cases.map((c, i) => ({ id: c.id, ...shape(reference[i]) })));
		expect(await routedBarrier(before)).toEqual(['MCP POST ping -> 200', 'MCP POST ping -> 200']);
	}, 15 * minute);

	test('ac18-lan: control: from a peer not in TRUSTED_PROXIES the token gets 200 through web; logged by the supervisor', async () => {
		const hb = live();
		const before = mcpLines(hb).length;
		const [r] = http(from(lanPeer, [post(hs.web, rpc('initialize', initializeParams), mcpHeaders(token.value))]));
		expectRouted(r);
		expect(r.status).toBe(200);
		expect(mcpLines(hb).slice(before)).toEqual(['MCP POST initialize -> 200']);
	}, 10 * minute);

	test('ac18-public: MCP_PUBLIC=true: the tunnel peer with the token gets 200 with Cache-Control no-store, no-transform; the SDK client works; logged', async () => {
		const hb = live();
		const before = mcpLines(hb).length;
		const [r, sdk] = from(trustedPeer, [post(webPub, rpc('initialize', initializeParams), mcpHeaders(token.value), '/mcp', { allHeaders: true }), sdkVia(webPub)]) as [HttpResult, SdkResult];
		expectRouted(r);
		expect({ status: r.status, cache: directives(r.headers?.['cache-control']) }).toEqual({ status: 200, cache: ['no-store', 'no-transform'] });
		expect({ ok: sdk.ok, error: sdk.error }).toEqual({ ok: true, error: undefined });
		expect(mcpLines(hb).slice(before)[0]).toBe('MCP POST initialize -> 200');
	}, 10 * minute);

	test('ac18-neg: NEG MCP_PUBLIC=true from the tunnel peer: no token → 401; a forged Cf-Access-Jwt-Assertion without a bearer → 401; both reached the supervisor', async () => {
		const hb = live();
		const before = mcpLines(hb).length;
		const forged = { 'Cf-Access-Jwt-Assertion': `eyJhbGciOiJSUzI1NiJ9.${randomBytes(24).toString('base64url')}.${randomBytes(32).toString('base64url')}`, 'Cf-Access-Authenticated-User-Email': 'someone@example.test' };
		const [none, access] = http(from(trustedPeer, [post(webPub, rpc('tools/list'), mcpHeaders(null)), post(webPub, rpc('tools/list'), mcpHeaders(null, forged))]));
		expectRouted(none);
		expect([none.status, access.status]).toEqual([401, 401]);
		expect(mcpLines(hb).slice(before)).toEqual(['MCP POST - -> 401', 'MCP POST - -> 401']);
	}, 10 * minute);

	test('ac18-origin: the Origin check applies on both paths: evil.example → 403 through web and web-pub; control: the allow-listed Origin → 200 on both', () => {
		const [lanEvil, lanOk] = http(from(lanPeer, [post(hs.web, rpc('tools/list'), mcpHeaders(token.value, { Origin: evilOrigin })), post(hs.web, rpc('tools/list'), mcpHeaders(token.value, { Origin: allowedOrigin }))]));
		const [pubEvil, pubOk] = http(from(trustedPeer, [post(webPub, rpc('tools/list'), mcpHeaders(token.value, { Origin: evilOrigin })), post(webPub, rpc('tools/list'), mcpHeaders(token.value, { Origin: allowedOrigin }))]));
		expectRouted(lanOk);
		expect([lanEvil.status, lanOk.status, pubEvil.status, pubOk.status]).toEqual([403, 200, 403, 200]);
	}, 10 * minute);

	test('ac18-rate: the rate limit applies on both paths: six tools/call (three each) → 200; the seventh via web-pub and the eighth via web → 429 with Retry-After', () => {
		const lan1 = http(from(lanPeer, [post(hs.web, toolCall(), mcpHeaders(token.value)), post(hs.web, toolCall(), mcpHeaders(token.value)), post(hs.web, toolCall(), mcpHeaders(token.value))]));
		expectRouted(lan1[0]);
		const pub1 = http(from(trustedPeer, [post(webPub, toolCall(), mcpHeaders(token.value)), post(webPub, toolCall(), mcpHeaders(token.value)), post(webPub, toolCall(), mcpHeaders(token.value)), post(webPub, toolCall(), mcpHeaders(token.value))]));
		const [lanOver] = http(from(lanPeer, [post(hs.web, toolCall(), mcpHeaders(token.value))]));
		expect({ statuses: [...lan1, ...pub1, lanOver].map(r => r.status), retryAfter: [pub1[3], lanOver].map(r => /^\d+$/.test(r.headers?.['retry-after'] ?? '')) })
			.toEqual({ statuses: [200, 200, 200, 200, 200, 200, 429, 429], retryAfter: [true, true] });
	}, 10 * minute);

	test('ac18-strip: Cookie and the Cloudflare Access headers never reach the upstream; control: Authorization does; Cache-Control is the route\'s alone', () => {
		const headers = mcpHeaders(token.value, {
			Cookie: `nst=${tag()}`,
			'Cf-Access-Jwt-Assertion': `eyJ.${randomBytes(16).toString('base64url')}.x`,
			'Cf-Access-Authenticated-User-Email': 'someone@example.test',
			'Cf-Access-Client-Secret': randomBytes(16).toString('hex'),
		});
		const [r] = http(from(trustedPeer, [post(webRec, rpc('ping'), headers, '/mcp', { allHeaders: true })]));
		expectRouted(r);
		const seen = (JSON.parse(r.body ?? '{}') as { headers?: Record<string, string> }).headers ?? {};
		expect({ status: r.status, authorization: seen.authorization === `Bearer ${token.value}`, stripped: ['cookie', 'cf-access-jwt-assertion', 'cf-access-authenticated-user-email', 'cf-access-client-secret'].filter(k => k in seen), cache: directives(r.headers?.['cache-control']) })
			.toEqual({ status: 200, authorization: true, stripped: [], cache: ['no-store', 'no-transform'] });
	}, 10 * minute);

	test('ac18-slow: an MCP answer that takes 95 s still arrives through web (no response-header timeout of 90 s or less)', () => {
		const [r] = http(from(trustedPeer, [post(webRec, rpc('ping'), mcpHeaders(token.value, { 'X-Nst-Delay-S': '95' }), '/mcp', { timeoutMs: 150_000 })]));
		expectRouted(r);
		expect({ status: r.status, slow: (r.elapsedMs ?? 0) >= 95_000 }).toEqual({ status: 200, slow: true });
	}, 10 * minute);

	test('ac18-scan: no web or headless log holds the MCP token, a Data API token or an unredacted token= value; control: web logged /mcp', () => {
		const hb = live();
		apiTokens.push(readApiToken(hb));
		const logs: [string, string][] = [['web', containerLogs(hs.web.name)], ['web-pub', containerLogs(webPub.name)], ['web-rec', containerLogs(webRec.name)], ['headless', containerLogs(hb.name)]];
		const secrets: [string, string][] = [['mcp_token', token.value], ...apiTokens.map((v, i): [string, string] => [`api.token#${i + 1}`, v])];
		const found: string[] = [];
		for (const [name, log] of logs) {
			for (const [label, value] of secrets) if (log.includes(value)) found.push(`${name}: ${label}`);
			for (const m of log.matchAll(/[?&]token=([^&\s"'\\]+)/gi)) if (!/^\[?REDACTED\]?$/i.test(m[1])) found.push(`${name}: unredacted token= value`);
		}
		expect({ webLoggedMcp: /"uri":"\/mcp/.test(logs[0][1]) }).toEqual({ webLoggedMcp: true });
		expect(found.map(f => scrub(f, scrubbed))).toEqual([]);
	});
});
