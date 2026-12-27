// M5-AC18 (docs/test-plans/M5-S4.md; R-M5 §6, ADR-0002 rule 3): every `web` route that proxies to another service removes
// Cloudflare's Access credentials upstream, and a static 404 carries the same Cache-Control as other static answers.
// One web container of the image under test with both opt-in routes on (DATA_API_GATEWAY=true, MCP_ENABLED=true). One header-echo
// container (tests/fixtures/m5-s4/echo.mjs) is both upstreams: JOPLIN_SERVER_URL points at it, and it carries the network alias
// `headless`, so `/mcp` and `/api` (headless:8090) reach it too. Requests come from the runner through the published :8080 (a peer
// that is not a trusted proxy, so the MCP route's lan gate lets them in).
//   ah01  NEG, for each route (`/joplin-server/api/…`, `/mcp`, `/api/…`) and each header (Cf-Access-Jwt-Assertion,
//         Cf-Access-Authenticated-User-Email, Cf-Access-Client-Id, Cf-Access-Client-Secret, and Cookie with CF_Authorization): the
//         header is absent at the echo. Control: X-Nst-Probe, sent in the same request, arrives with its value on every route.
//   ah02  a static 404 (a path the bundle doesn't have) carries the Cache-Control of a static 200 (`/`), and that value is set.
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { request } from '../support/http.ts';
import { createStack, exitedWith, hostPort, ipOf, nodeImage, repoRoot, startContainer, teardownStack, waitFor, webImageInfo } from '../support/podman.ts';
import type { Stack } from '../support/podman.ts';
import { parseEcho, startWeb, webEnvFor } from '../support/services.ts';
import type { Web } from '../support/services.ts';

const echoHost = 40;
const routes = [
	{ route: '/joplin-server', path: '/joplin-server/api/nstm5s4-probe' },
	{ route: '/mcp', path: '/mcp' },
	{ route: '/api', path: '/api/notes' },
];
const accessHeaders = ['Cf-Access-Jwt-Assertion', 'Cf-Access-Authenticated-User-Email', 'Cf-Access-Client-Id', 'Cf-Access-Client-Secret'];

describe('M5-AC18 web strips Cloudflare Access credentials on every proxied route; static 404 caching (contract)', () => {
	let stack: Stack | undefined;
	let web: Web;

	beforeAll(async () => {
		webImageInfo(); // fail fast, before any container starts
		stack = createStack('m5s4-access', 'm5-s4');
		const echoName = startContainer(stack, {
			role: 'echo',
			host: echoHost,
			image: nodeImage,
			publish: [8090],
			env: { NST_ECHO_PORT: '8090' },
			args: ['--network-alias', 'headless'],
			volumes: [`${join(repoRoot, 'tests', 'fixtures', 'm5-s4', 'echo.mjs')}:/fixture/echo.mjs:ro,Z`],
			command: ['node', '/fixture/echo.mjs'],
		});
		const echoPort = hostPort(echoName, 8090);
		await waitFor(`${echoName} ready`, async () => ((await request({ port: echoPort, path: '/ready' })).status === 200 ? true : undefined), { timeoutMs: 60_000, failFast: () => exitedWith(echoName) });
		web = await startWeb(stack, { role: 'web', host: 20, env: webEnvFor(`http://${ipOf(stack, echoHost)}:8090`, { DATA_API_GATEWAY: 'true', MCP_ENABLED: 'true' }) });
	}, 5 * 60_000);

	afterAll(() => teardownStack(stack));

	test('ah01 NEG each Cf-Access header (and the CF_Authorization cookie) is absent at the upstream of every proxied route; control: X-Nst-Probe arrives', async () => {
		const out: Record<string, unknown>[] = [];
		for (const { route, path } of routes) {
			for (const header of [...accessHeaders, 'Cookie']) {
				const value = header === 'Cookie' ? `CF_Authorization=nst-${randomUUID()}` : `nst-${randomUUID()}`;
				const probe = `nst-${randomUUID()}`;
				const res = await request({ port: web.port, path, method: route === '/mcp' ? 'POST' : 'GET', headers: { [header]: value, 'X-Nst-Probe': probe, 'Content-Type': 'application/json' }, body: route === '/mcp' ? '{}' : undefined });
				const echoed = res.status === 200 ? parseEcho(res.text) : undefined;
				out.push({
					route, header,
					status: res.status,
					arrived: echoed === undefined ? 'no echo' : (echoed.headers[header.toLowerCase()] ?? []).some(v => v.includes(value)),
					control: echoed === undefined ? 'no echo' : (echoed.headers['x-nst-probe'] ?? []).includes(probe),
				});
			}
		}
		expect(out).toEqual(routes.flatMap(({ route }) => [...accessHeaders, 'Cookie'].map(header => ({ route, header, status: 200, arrived: false, control: true }))));
	});

	test('ah02 a static 404 carries the Cache-Control of a static 200', async () => {
		const ok = await request({ port: web.port, path: '/' });
		const missing = await request({ port: web.port, path: `/nstm5s4-no-such-file-${randomUUID()}.js` });
		expect({ okStatus: ok.status, missingStatus: missing.status, okHasValue: typeof ok.headers['cache-control'] === 'string' && ok.headers['cache-control'] !== '', missing: missing.headers['cache-control'] ?? null })
			.toEqual({ okStatus: 200, missingStatus: 404, okHasValue: true, missing: ok.headers['cache-control'] ?? null });
	});
});
