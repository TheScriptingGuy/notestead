// M5-AC8 (docs/test-plans/M5-S4.md; ADR-0003 A20 §3, ADR-0006): the stack comes up from the SHIPPED deploy/compose.yaml with podman
// compose and docker compose, compose secrets and the two-network topology; M3-AC10's egress rows and M1-AC11's tunnel mode run
// against it. Harness: tests/contract/support/deployStack.ts (a byte-identical copy of the file, a harness .env, run-time secrets)
// plus tests/stack/compose.deploy-override.yaml (test-only `server` and `listener`, never `headless` or `backend`).
//   ds00  the copy under test is byte-identical to deploy/compose.yaml.
//   ds01  podman compose: web serves / (200) on its published 127.0.0.1 port; headless reaches `ready` (its /status, from inside).
//   ac10-c1  inside headless, https://example.com fails at the network (no HTTP status).
//   ac10-c2  inside headless, the listener's frontend address fails and the listener logs no connection; control: a container on
//            frontend gets 200 and is logged.
//   ac10-c3  positive control: inside headless, http://web:8089/joplin-server/api/ping is 200 {"status":"ok"}.
//   ac10-c4  POST /notes straight to the CLI (the test-only bypass) with http and https images on the listener: 200, the listener logs
//            nothing; control: the CLI's log has `Cannot download image at <url>` for both.
//   ac10-c6  sensitivity: headless connected to frontend too (`<engine> network connect`, at run time: the override never touches
//            headless): the same POST makes the listener log connections from it, and the note gets a resource.
//   tm01  M1-AC11 tunnel mode on the deploy file: a fixture peer at CLOUDFLARED_ADDRESS sending CF-Connecting-IP 203.0.113.7 is
//         logged by web with that client_ip; the same header from another frontend address is logged with the peer's own address.
//   g01   alternative G (ADR-0006 R-M5-S4 §1): headless's JOPLIN_SERVER_URL is web's backend address from .env (WEB_BACKEND_ADDRESS),
//         and inside headless that address answers /joplin-server/api/ping 200 {"status":"ok"}: the sync path needs no name lookup.
//   g02   alternative G: a peer on frontend reaches the tunnel's service URL http://<WEB_FRONTEND_ADDRESS>:8080/ (200).
//   ds02  docker compose (CI): the same file comes up the same way (web 200, headless ready); the images move from podman to docker
//         with `podman save | docker load`.
import { afterAll, beforeAll, describe, expect, jest, test } from '@jest/globals';
import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { request } from '../support/http.ts';
import { nodeImage, podman, repoRoot, waitFor, webImageInfo } from '../support/podman.ts';
import { headlessImage } from '../support/headless.ts';
import { dataApiPortExecArgs } from '../../support/dataApiPort.ts';
import { compose, containerOf, deployFile, down, networkOf, prepareRun, requireDeployFile, sha256, up } from '../support/deployStack.ts';
import type { DeployRun, Engine } from '../support/deployStack.ts';

jest.setTimeout(30 * 60_000);
const minute = 60_000;
const directScript = readFileSync(join(repoRoot, 'tests', 'fixtures', 'm3-s6', 'in-container', 'direct.mjs'), 'utf8');

const sh = (engine: Engine, args: string[], input?: string, timeoutMs = 2 * minute): { status: number | null; stdout: string; stderr: string } => {
	const r = spawnSync(engine, args, { encoding: 'utf8', input, timeout: timeoutMs, killSignal: 'SIGKILL', maxBuffer: 64 * 1024 * 1024 });
	return { status: r.status, stdout: r.stdout ?? '', stderr: r.stderr ?? '' };
};
const hostPortOf = (engine: Engine, container: string, port: number): number => {
	const out = sh(engine, ['port', container, String(port)]).stdout.trim().split('\n')[0] ?? '';
	const p = Number(out.slice(out.lastIndexOf(':') + 1));
	if (!p) throw new Error(`${container} publishes no ${port}: ${JSON.stringify(out)}`);
	return p;
};
const ipOn = (engine: Engine, container: string, network: string): string =>
	sh(engine, ['inspect', container, '--format', `{{(index .NetworkSettings.Networks "${network}").IPAddress}}`]).stdout.trim();

interface Fetched { ok: boolean; status?: number; text?: string; code?: string }
const fetchIn = (engine: Engine, container: string, url: string): Fetched => {
	const script = 'fetch(process.argv[1],{signal:AbortSignal.timeout(10000)}).then(async r=>console.log(JSON.stringify({ok:true,status:r.status,text:(await r.text()).slice(0,200)}))).catch(e=>console.log(JSON.stringify({ok:false,code:String(e.cause?.code??e.cause?.name??e.name)})))';
	const r = sh(engine, ['exec', container, 'node', '-e', script, url]);
	const line = r.stdout.trim().split('\n').pop() ?? '';
	try {
		return JSON.parse(line) as Fetched;
	} catch {
		throw new Error(`fetch in ${container} printed no result (exit ${String(r.status)}): ${r.stderr.slice(-400)}`);
	}
};

// Brings a run up: server and listener first, the throwaway server seeded, then the shipped services.
const bringUp = async (run: DeployRun): Promise<{ web: string; headless: string; webPort: number }> => {
	compose(run.engine, run.args(['up', '-d', 'server', 'listener']), { timeoutMs: 20 * minute });
	const server = containerOf(run, 'server');
	const serverPort = hostPortOf(run.engine, server, 22300);
	const host = new URL(run.env.JOPLIN_SERVER_PUBLIC_URL).host;
	await waitFor('the throwaway server answers /api/ping', async () => ((await request({ port: serverPort, path: '/api/ping', headers: { Host: host } })).status === 200 ? true : undefined), { timeoutMs: 5 * minute });
	const seeded = await request({ port: serverPort, path: '/api/debug', method: 'POST', headers: { Host: host, 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'createTestUsers' }) });
	if (seeded.status !== 200) throw new Error(`createTestUsers returned ${seeded.status}`);
	up(run);
	const web = containerOf(run, 'web');
	const headless = containerOf(run, 'headless');
	const webPort = hostPortOf(run.engine, web, 8080);
	await waitFor('web serves /', async () => ((await request({ port: webPort, path: '/' })).status === 200 ? true : undefined), { timeoutMs: 5 * minute });
	await waitFor('headless /status is ready', async () => (fetchIn(run.engine, headless, 'http://127.0.0.1:8090/status').text?.includes('"state":"ready"') ? true : undefined), { timeoutMs: 15 * minute, intervalMs: 2000 });
	return { web, headless, webPort };
};

describe('M5-AC8 the stack from deploy/compose.yaml (contract)', () => {
	describe('podman compose', () => {
		let run: DeployRun | undefined;
		let s: { web: string; headless: string; webPort: number };
		let listener = '';
		let listenerIp = '';
		let frontend = '';

		beforeAll(async () => {
			run = prepareRun('podman', 'stack');
			s = await bringUp(run);
			listener = containerOf(run, 'listener');
			frontend = networkOf(run, 'frontend');
			listenerIp = ipOn('podman', listener, frontend);
		}, 30 * minute);

		afterAll(() => down(run), 10 * minute);

		// The listener's connection log (one JSON line per connection or request), after a fresh mark (tests/fixtures/m3-s9).
		const listenerLines = (): { port?: number; remote?: string; path?: string; mark?: string }[] =>
			sh('podman', ['logs', listener]).stdout.split('\n').filter(l => l.startsWith('{')).map(l => JSON.parse(l) as { port?: number; remote?: string; path?: string; mark?: string });
		const mark = async (): Promise<number> => {
			const id = randomUUID();
			const res = await request({ port: hostPortOf('podman', listener, 8081), path: `/mark/${id}` });
			expect(res.status).toBe(200);
			return waitFor(`listener mark ${id}`, () => {
				const all = listenerLines();
				const at = all.findIndex(l => l.mark === id);
				return Promise.resolve(at < 0 ? undefined : all.slice(0, at).filter(l => l.port !== undefined).length);
			}, { timeoutMs: minute, intervalMs: 200 });
		};
		const between = (from: number, to: number): unknown[] => listenerLines().filter(l => l.port !== undefined).slice(from, to);
		const http = (path: string): string => `http://${listenerIp}:8080${path}`;
		const https = (path: string): string => `https://${listenerIp}:8443${path}`;
		const direct = (requests: { method?: string; path: string; body?: string }[]): { status: number; bodyBase64?: string }[] => {
			const input = JSON.stringify({ requests: requests.map(r => ({ method: r.method, path: r.path, ...(r.body === undefined ? {} : { bodyBase64: Buffer.from(r.body).toString('base64') }) })) });
			const r = sh('podman', ['exec', '-i', ...dataApiPortExecArgs(), s.headless, 'node', '--input-type=module', '-e', directScript], input, 5 * minute);
			const line = r.stdout.split('\n').filter(l => l.startsWith('RESULT ')).pop();
			if (!line) throw new Error(`direct.mjs printed no result (exit ${String(r.status)}): ${r.stderr.slice(-800)}`);
			return (JSON.parse(line.slice(7)) as { responses: { status: number; bodyBase64?: string }[] }).responses;
		};
		const json = (a: { bodyBase64?: string }): Record<string, unknown> => JSON.parse(Buffer.from(a.bodyBase64 ?? '', 'base64').toString('utf8')) as Record<string, unknown>;
		const directNote = (body: string): { status: number; id: string } => {
			const folder = json(direct([{ method: 'POST', path: '/folders', body: JSON.stringify({ title: 'nstm5s4 direct' }) }])[0]);
			const note = direct([{ method: 'POST', path: '/notes', body: JSON.stringify({ title: 'nstm5s4 direct note', body, parent_id: folder.id }) }])[0];
			return { status: note.status, id: note.status === 200 ? String(json(note).id) : '' };
		};
		const downloadFailures = (url: string): number => Number.parseInt(sh('podman', ['exec', s.headless, 'sh', '-c', 'grep -cF -- "Cannot download image at $1" /data/profile/log.txt || true', 'nst', url]).stdout.trim() || '0', 10);

		test('ds00 the file under test is byte-identical to deploy/compose.yaml', () => {
			expect(sha256((run as DeployRun).composeFile)).toBe(sha256(deployFile));
		});

		test('ds01 podman compose: web serves / on 127.0.0.1, headless is ready', async () => {
			expect({ web: (await request({ port: s.webPort, path: '/' })).status, ready: fetchIn('podman', s.headless, 'http://127.0.0.1:8090/status').text?.includes('"state":"ready"') }).toEqual({ web: 200, ready: true });
		});

		test('ac10-c1 inside headless, https://example.com is unreachable', () => {
			const inside = fetchIn('podman', s.headless, 'https://example.com');
			expect({ ok: inside.ok, status: inside.status }).toEqual({ ok: false, status: undefined });
		});

		test('ac10-c2 inside headless, the listener on frontend is unreachable and logs nothing; control: a frontend container reaches it', async () => {
			const m0 = await mark();
			const inside = fetchIn('podman', s.headless, http('/lan'));
			const m1 = await mark();
			const control = podman(['run', '--rm', '--network', frontend, nodeImage, 'node', '-e', 'fetch(process.argv[1],{signal:AbortSignal.timeout(10000)}).then(r=>console.log(r.status)).catch(e=>console.log(String(e.cause?.code??e.name)))', http('/lan-control')], { timeoutMs: 2 * minute });
			const m2 = await mark();
			expect({ inside: inside.ok, connections: between(m0, m1), control: control.stdout.trim(), controlLogged: between(m1, m2).filter(l => (l as { path?: string }).path === '/lan-control').length })
				.toEqual({ inside: false, connections: [], control: '200', controlLogged: 1 });
		});

		test('ac10-c3 positive control: inside headless, web:8089/joplin-server/api/ping is 200 {"status":"ok"}', () => {
			const ping = fetchIn('podman', s.headless, 'http://web:8089/joplin-server/api/ping');
			expect({ ok: ping.ok, status: ping.status, statusOk: /"status"\s*:\s*"ok"/.test(ping.text ?? '') }).toEqual({ ok: true, status: 200, statusOk: true });
		});

		test('g01 alternative G: headless syncs through web\'s fixed backend address', () => {
			const r = run as DeployRun;
			const env = sh('podman', ['exec', s.headless, 'printenv', 'JOPLIN_SERVER_URL']).stdout.trim();
			const ping = fetchIn('podman', s.headless, `http://${r.webBackendIp}:8089/joplin-server/api/ping`);
			expect({ env, status: ping.status, statusOk: /"status"\s*:\s*"ok"/.test(ping.text ?? '') }).toEqual({ env: `http://${r.webBackendIp}:8089/joplin-server`, status: 200, statusOk: true });
		});

		test('g02 alternative G: the tunnel\'s service URL http://<WEB_FRONTEND_ADDRESS>:8080/ answers on frontend', () => {
			const r = run as DeployRun;
			const out = podman(['run', '--rm', '--network', frontend, nodeImage, 'node', '-e', 'fetch(process.argv[1],{signal:AbortSignal.timeout(10000)}).then(r=>console.log(r.status)).catch(e=>console.log(String(e.cause?.code??e.name)))', `http://${r.webFrontendIp}:8080/`], { timeoutMs: 2 * minute });
			expect(out.stdout.trim()).toBe('200');
		});

		test('ac10-c4 the un-guarded POST /notes with http(s) images reaches nothing; control: a failed download logged for each URL', async () => {
			const urls = [http('/x.png'), https('/x.png')];
			const m0 = await mark();
			const note = directNote(`nstm5s4 c4 ![](${urls[0]}) ![](${urls[1]})`);
			const m1 = await mark();
			expect({ status: note.status, connections: between(m0, m1), attempted: urls.map(u => downloadFailures(u) >= 1) }).toEqual({ status: 200, connections: [], attempted: [true, true] });
		});

		test('ac10-c6 sensitivity: headless also on frontend reaches the listener, and the note gets a resource', async () => {
			podman(['network', 'connect', frontend, s.headless]);
			try {
				const m0 = await mark();
				const note = directNote(`nstm5s4 c6 ![](${http('/y.png')})`);
				const m1 = await mark();
				const resources = json(direct([{ path: `/notes/${note.id}/resources` }])[0]).items as unknown[];
				expect({ status: note.status, reached: between(m0, m1).length > 0, resources: resources.length }).toEqual({ status: 200, reached: true, resources: 1 });
			} finally {
				podman(['network', 'disconnect', frontend, s.headless], { allowFail: true });
			}
		});

		test('tm01 M1-AC11 tunnel mode on the deploy file: CF-Connecting-IP counts only from cloudflared\'s address', async () => {
			const r = run as DeployRun;
			const marker = randomUUID();
			const from = (ip: string, tag: string): void => {
				podman(['run', '--rm', '--network', frontend, '--ip', ip, nodeImage, 'node', '-e', 'fetch(process.argv[1],{headers:{"CF-Connecting-IP":"203.0.113.7"},signal:AbortSignal.timeout(10000)}).then(r=>console.log(r.status)).catch(e=>console.log(String(e.cause?.code??e.name)))', `http://web:8080/joplin-server/api/nstm5s4-${tag}-${marker}`], { timeoutMs: 2 * minute });
			};
			const other = `${r.frontendPrefix}.11`;
			from(r.cloudflaredIp, 'tunnel');
			from(other, 'other');
			const clientIp = (tag: string): string | undefined => {
				const line = sh('podman', ['logs', s.web]).stdout.split('\n').concat(sh('podman', ['logs', s.web]).stderr.split('\n')).find(l => l.includes(`nstm5s4-${tag}-${marker}`) && l.includes('client_ip'));
				return line ? (/"client_ip":"([^"]+)"/.exec(line) ?? [])[1] : undefined;
			};
			await waitFor('web logged both requests', () => Promise.resolve(clientIp('tunnel') && clientIp('other') ? true : undefined), { timeoutMs: minute });
			expect({ tunnel: clientIp('tunnel'), other: clientIp('other') }).toEqual({ tunnel: '203.0.113.7', other });
		});
	});

	describe('docker compose (CI)', () => {
		let run: DeployRun | undefined;

		afterAll(() => down(run), 10 * minute);

		test('ds02 docker compose: web serves / on 127.0.0.1, headless is ready', async () => {
			// Fail fast, before minutes of image transfer: the file must exist and docker must be there (CI's runners).
			requireDeployFile();
			compose('docker', ['version']);
			// The images under test exist in podman; docker gets the same ones.
			for (const image of [webImageInfo().image, headlessImage()]) {
				const saved = spawnSync('sh', ['-c', 'podman save "$1" | docker load', 'nst', image], { encoding: 'utf8', timeout: 10 * minute, killSignal: 'SIGKILL' });
				if (saved.status !== 0) throw new Error(`podman save | docker load ${image} failed (exit ${String(saved.status)}): ${saved.stderr.slice(-800)}`);
			}
			run = prepareRun('docker', 'docker');
			const s = await bringUp(run);
			expect({ web: (await request({ port: s.webPort, path: '/' })).status, ready: fetchIn('docker', s.headless, 'http://127.0.0.1:8090/status').text?.includes('"state":"ready"') }).toEqual({ web: 200, ready: true });
		}, 30 * minute);
	});
});
