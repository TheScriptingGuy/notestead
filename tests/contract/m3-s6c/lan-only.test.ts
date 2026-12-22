// M3-S6c contract suite (docs/test-plans/M3-S6.md §M3-S6c): the Data API gateway is LAN only (the user's O19 = B; ADR-0003 A14 §11,
// A15 §1; M3-AC23). A request that `web` would route to the gateway (`/api`, `/api/*`) whose immediate TCP peer is in
// TRUSTED_PROXIES gets web's gateway-off static 404 (status, Content-Type, body) and never reaches the supervisor.
// Topology (the M3-S6 harness, tests/contract/m3-s6/support.ts): a throwaway joplin/server at the pin; on `front` fixture clients at
// fixed addresses, .10 the cloudflared stand-in (in TRUSTED_PROXIES) and .11 a LAN peer (not in it); three web containers of the image
// under test, all with CLIENT_IP_HEADER=CF-Connecting-IP and TRUSTED_PROXIES="<.12>/32 <.10>/32" unless said otherwise (ADR-0003 A17
// §3: two entries, the stand-in second, so a matcher that reads only the first entry fails; nothing runs at .12):
//   web       DATA_API_GATEWAY=true (reaches `headless` on `back`)
//   web-off   the gateway off: the reference answer
//   web-empty DATA_API_GATEWAY=true, TRUSTED_PROXIES and CLIENT_IP_HEADER unset (reaches `headless` on `back`)
// and one headless container with the gateway on (a plain account, no cycles).
//   ac23-trusted  from .10, every gateway-routed request (a valid token as Bearer, as `?token=`, none; OPTIONS preflight; POST; DELETE;
//                 `/api`, `/api/ping`, `/API/notes`; the forged CF-Connecting-IP / X-Forwarded-For / X-Real-IP of a LAN client) → the whole
//                 response equals the same request's to web-off from .10, which is 404 (ADR-0003 A17 §1): status, every header but
//                 `Date` (names case-insensitively, values) and the body bytes. Sanity: two identical batches to web-off agree on all of
//                 that (the evidence A17 §1 asks for before any other header could be excluded). Data level: the supervisor logs no
//                 `gateway` access line for any of them (barrier: a later LAN request's line is the only new one), and the POST created
//                 no note.
//   ac23-lan      control: from .11 with the gateway token → 200, the same JSON as a direct call to the CLI; its access line is logged.
//   ac23-forged   NEG (the decision is on the TCP peer, not headers): from .11 with CF-Connecting-IP, X-Forwarded-For and X-Real-IP
//                 naming .10 → 200 with the token (not blocked) and the gateway's own 403 without it (not waved through, reached the
//                 gateway); both logged by the supervisor.
//   ac23-empty    with TRUSTED_PROXIES empty, web starts and no request is front-proxied: from .10 with the token → 200 (also with a
//                 forged CF-Connecting-IP).
//   ac23-others   `/`, `/mcp` and `/joplin-server/api/ping` answer .10 with the same status as .11 (unchanged by the peer).
import { afterAll, beforeAll, describe, expect, test } from '@jest/globals';
import { randomBytes } from 'node:crypto';
import { connectWebToBack, createBack, createUser, headlessImage, hosts, removeBack } from '../support/headless.ts';
import type { Back, Headless, HeadlessStack, User } from '../support/headless.ts';
import { containerLogs, createStack, ipOf, podman, runClient, teardownStack, waitFor } from '../support/podman.ts';
import type { ClientRequest, ClientResponse, Stack } from '../support/podman.ts';
import { startJoplinServer, startWeb, webEnvFor } from '../support/services.ts';
import type { Web } from '../support/services.ts';
import { direct, directJson, makeGatewayToken, removeDir, startGatewayHeadless, startStatusWatch, tempDir, waitReady } from '../m3-s6/support.ts';
import type { GatewaySecret } from '../m3-s6/support.ts';

const minute = 60_000;
const trustedPeer = 10;
// A second TRUSTED_PROXIES entry, listed first; nothing runs there (A17 §3).
const unusedProxy = 12;
const lanPeer = 11;
const tag = (): string => randomBytes(4).toString('hex');

// The supervisor's gateway access lines (ADR-0003 A14 §9: `gateway <METHOD> <path> <status|499> <ms> ms`).
const accessLines = (h: Headless): string[] => containerLogs(h.name).split('\n').filter(l => /\bgateway [A-Z]+ \/\S* (?:\d{3}|499) \d+ ms\b/.test(l));

interface Answer {
	status: number;
	// Every header but `Date` (Node gives the names in lower case), A17 §1.
	headers: Record<string, string | string[] | undefined>;
	body: string;
}

type PeerRequest = Omit<ClientRequest, 'url'> & { path: string };

const answerOf = (r: ClientResponse): Answer => ({
	status: r.status,
	headers: Object.fromEntries(Object.entries(r.headers).map(([k, v]) => [k.toLowerCase(), v] as const).filter(([k]) => k !== 'date').sort(([a], [b]) => a.localeCompare(b))),
	body: r.body,
});
const contentTypeOf = (r: ClientResponse): string => String(r.headers['content-type'] ?? '');

describe('M3-S6c the Data API gateway is LAN only (M3-AC23)', () => {
	let stack: Stack | undefined;
	let back: Back | undefined;
	let dir: string | undefined;
	let gw: GatewaySecret;
	let hs: HeadlessStack;
	let webOff: Web;
	let webEmpty: Web | undefined;
	let emptyError: unknown;
	let user: User;
	let h: Headless | undefined;

	beforeAll(async () => {
		headlessImage();
		stack = createStack('m3s6c', 'm3-s6c');
		back = createBack(stack);
		dir = tempDir();
		gw = makeGatewayToken(dir);
		const server = await startJoplinServer(stack, { role: 'server', host: hosts.server, testing: true });
		const trusted = { TRUSTED_PROXIES: `${ipOf(stack, unusedProxy)}/32 ${ipOf(stack, trustedPeer)}/32`, CLIENT_IP_HEADER: 'CF-Connecting-IP' };
		const web = await startWeb(stack, { role: 'web', host: hosts.web, env: webEnvFor(server.url, { DATA_API_GATEWAY: 'true', ...trusted }) });
		const webBackIp = connectWebToBack(web, back);
		hs = { stack, back, server, web, webBackIp };
		webOff = await startWeb(stack, { role: 'web-off', host: 21, env: webEnvFor(server.url, trusted) });
		try {
			webEmpty = await startWeb(stack, { role: 'web-empty', host: 22, env: webEnvFor(server.url, { DATA_API_GATEWAY: 'true' }) });
			podman(['network', 'connect', '--ip', `${back.prefix}.22`, back.name, webEmpty.name]);
		} catch (error) {
			// Asserted by ac23-empty ("web starts"), so the other rows still run.
			emptyError = error;
		}
		user = await createUser(server);
		const watch = startStatusWatch(hs, 'c');
		h = startGatewayHeadless(hs, { label: 'c', env: { JOPLIN_SERVER_URL: 'http://web:8089/joplin-server', JOPLIN_USERNAME: user.email, DATA_API_GATEWAY: 'true' }, password: user.password, master: null, gateway: gw });
		await waitReady(watch, h);
	}, 60 * minute);

	afterAll(() => {
		teardownStack(stack);
		removeBack(back);
		removeDir(dir);
	}, 5 * minute);

	const live = (): Headless => {
		if (!h) throw new Error('the headless container did not start');
		return h;
	};
	const urlOf = (web: Web, path: string): string => `http://${web.ip}:8080${path}`;
	const from = (peer: number, web: Web, requests: PeerRequest[]): ClientResponse[] => {
		if (!stack) throw new Error('no stack');
		return runClient(stack, peer, requests.map(r => ({ method: r.method, headers: r.headers, body: r.body, url: urlOf(web, r.path) })));
	};
	const bearer = (): Record<string, string> => ({ Authorization: `Bearer ${gw.value}` });

	// A later request from the LAN peer whose access line must be the only new one: everything sent before it has been logged by then.
	const barrier = async (hb: Headless, before: number): Promise<string[]> => {
		const path = `/api/notes/nstbarrier${tag()}`;
		from(lanPeer, hs.web, [{ path, headers: bearer() }]);
		await waitFor(`the supervisor to log ${path}`, async () => (accessLines(hb).some(l => l.includes(path)) ? true : undefined), { timeoutMs: minute, intervalMs: 250 });
		return accessLines(hb).slice(before).map(l => (l.includes(path) ? 'barrier' : l.slice(l.indexOf('gateway '))));
	};

	test('ac23-trusted: from a peer in TRUSTED_PROXIES every gateway-routed request gets web-off\'s whole 404 (every header but Date, body bytes); the supervisor logs none of them; no note created', async () => {
		const hb = live();
		const t = tag();
		const lan = ipOf(hs.stack, lanPeer);
		const json = { ...bearer(), 'Content-Type': 'application/json' };
		const cases: { id: string; method?: string; path: string; headers?: Record<string, string>; body?: string }[] = [
			{ id: 'bearer', path: `/api/notes?fields=id&nst${t}=1`, headers: bearer() },
			{ id: 'query-token', path: `/api/notes?fields=id&nst${t}=2&token=${gw.value}` },
			{ id: 'no-token', path: `/api/notes?fields=id&nst${t}=3` },
			{ id: 'options-preflight', method: 'OPTIONS', path: `/api/notes?nst${t}=4`, headers: { Origin: 'https://elsewhere.example', 'Access-Control-Request-Method': 'GET', 'Access-Control-Request-Headers': 'authorization' } },
			{ id: 'post', method: 'POST', path: `/api/notes?nst${t}=5`, headers: json, body: JSON.stringify({ title: `M3-S6c trusted ${t}`, body: 'must not be created' }) },
			{ id: 'delete', method: 'DELETE', path: `/api/notes/${randomBytes(16).toString('hex')}?nst${t}=6`, headers: bearer() },
			{ id: 'bare-api', path: `/api?nst${t}=7`, headers: bearer() },
			{ id: 'ping', path: `/api/ping?nst${t}=8`, headers: bearer() },
			{ id: 'upper-case', path: `/API/notes?fields=id&nst${t}=9`, headers: bearer() },
			{ id: 'forged-lan-headers', path: `/api/notes?fields=id&nst${t}=10`, headers: { ...bearer(), 'CF-Connecting-IP': lan, 'X-Forwarded-For': lan, 'X-Real-IP': lan } },
		];
		// A17 §3: .12 (the first TRUSTED_PROXIES entry) is free on front, so only the second entry can match .10.
		const onFront = podman(['network', 'inspect', hs.stack.net, '--format', '{{range .Containers}}{{range .Interfaces}}{{range .Subnets}}{{.IPNet}} {{end}}{{end}}{{end}}'], { allowFail: true }).stdout;
		const addresses = onFront.split(/\s+/).filter(Boolean).map(x => x.split('/')[0]);
		// Not vacuous: the listing holds web's own address.
		expect({ webListed: addresses.includes(hs.web.ip), atUnused: addresses.filter(x => x === ipOf(hs.stack, unusedProxy)) }).toEqual({ webListed: true, atUnused: [] });
		const before = accessLines(hb).length;
		const got = from(trustedPeer, hs.web, cases).map(answerOf);
		const reference = from(trustedPeer, webOff, cases).map(answerOf);
		const referenceAgain = from(trustedPeer, webOff, cases).map(answerOf);
		const lines = await barrier(hb, before);
		expect({ reference: reference.map(r => r.status) }).toEqual({ reference: cases.map(() => 404) });
		// Sanity (A17 §1's evidence rule): web-off answers two identical batches alike, Date aside.
		expect(referenceAgain).toEqual(reference);
		expect(cases.map((c, i) => ({ id: c.id, ...got[i] }))).toEqual(cases.map((c, i) => ({ id: c.id, ...reference[i] })));
		// Data level: nothing reached the supervisor, and the POST did not create a note.
		expect(lines).toEqual(['barrier']);
		const titles = (directJson(direct(hb, [{ path: '/notes?fields=id,title&limit=100' }]).responses[0]).items as { title: string }[]).map(n => n.title);
		expect(titles.filter(x => x.includes(t))).toEqual([]);
	}, 10 * minute);

	test('ac23-lan: control: from a LAN peer not in TRUSTED_PROXIES the gateway token gets 200, equal to a direct call; logged by the supervisor', async () => {
		const hb = live();
		const t = tag();
		const before = accessLines(hb).length;
		const [r] = from(lanPeer, hs.web, [{ path: `/api/notes?fields=id,title&order_by=title&nst${t}=1`, headers: bearer() }]);
		expect(r.status).toBe(200);
		expect(JSON.parse(r.body)).toEqual(directJson(direct(hb, [{ path: '/notes?fields=id,title&order_by=title' }]).responses[0]));
		const lines = await barrier(hb, before);
		expect(lines).toEqual([expect.stringMatching(/^gateway GET \/api\/notes 200 /), 'barrier']);
	}, 10 * minute);

	test('ac23-forged: NEG: a LAN peer naming the trusted proxy in CF-Connecting-IP / X-Forwarded-For / X-Real-IP is judged by its TCP peer: 200 with the token, the gateway\'s 403 without', async () => {
		const hb = live();
		const t = tag();
		const proxy = ipOf(hs.stack, trustedPeer);
		const forged = { 'CF-Connecting-IP': proxy, 'X-Forwarded-For': proxy, 'X-Real-IP': proxy };
		const before = accessLines(hb).length;
		const [withToken, withoutToken] = from(lanPeer, hs.web, [
			{ path: `/api/notes?fields=id&nst${t}=1`, headers: { ...bearer(), ...forged } },
			{ path: `/api/notes?fields=id&nst${t}=2`, headers: forged },
		]);
		expect({ withToken: withToken.status, withoutToken: { status: withoutToken.status, contentType: contentTypeOf(withoutToken), body: withoutToken.body } }).toEqual({
			withToken: 200,
			withoutToken: { status: 403, contentType: expect.stringMatching(/^application\/json\b/), body: '{"error":"Invalid or missing gateway token"}' },
		});
		const lines = await barrier(hb, before);
		expect(lines).toEqual([expect.stringMatching(/^gateway GET \/api\/notes 200 /), expect.stringMatching(/^gateway GET \/api\/notes 403 /), 'barrier']);
	}, 10 * minute);

	test('ac23-empty: with TRUSTED_PROXIES empty web starts and no request is front-proxied: from the stand-in\'s address the token gets 200', () => {
		expect({ started: webEmpty !== undefined, error: emptyError === undefined ? null : String(emptyError).slice(0, 300) }).toEqual({ started: true, error: null });
		const t = tag();
		const empty = webEmpty as Web;
		const [plain, forged] = from(trustedPeer, empty, [
			{ path: `/api/notes?fields=id&nst${t}=1`, headers: bearer() },
			{ path: `/api/notes?fields=id&nst${t}=2`, headers: { ...bearer(), 'CF-Connecting-IP': ipOf(hs.stack, lanPeer) } },
		]);
		expect([plain.status, forged.status]).toEqual([200, 200]);
	}, 10 * minute);

	test('ac23-others: /, /mcp and /joplin-server/api/ping answer the trusted peer with the same status as a LAN peer', () => {
		const paths = ['/', '/mcp', '/joplin-server/api/ping'];
		const cases = paths.map(path => ({ path }));
		const trusted = from(trustedPeer, hs.web, cases).map(r => r.status);
		const lan = from(lanPeer, hs.web, cases).map(r => r.status);
		expect(paths.map((p, i) => ({ path: p, status: trusted[i] }))).toEqual(paths.map((p, i) => ({ path: p, status: lan[i] })));
		expect(trusted[0]).toBe(200);
		expect(trusted[2]).toBe(200);
	}, 10 * minute);
});
