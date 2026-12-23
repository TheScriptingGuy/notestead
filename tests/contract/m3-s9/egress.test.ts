// M3-S9 contract suite, M3-AC10 (docs/test-plans/M3-S9.md; docs/backlog/M3.md §M3-S9; ADR-0006 topology; ADR-0003 A15 §3, L32):
// the headless container's egress is confined to web's internal listener.
// Topology (tests/contract/support/headless.ts, ADR-0006): `front` (server, web, and the M3-S9 listener: egress allowed) and the
// `--internal` `back` network (web's internal listener :8089, the headless container, the status watcher). The headless image is
// built from this tree; web runs with DATA_API_GATEWAY=true (startGatewayStack); the account has no E2EE.
// The listener (tests/fixtures/m3-s9/in-container/listener.mjs) is "the test HTTP server" and "the LAN host": a container on
// `front`, published to the test runner, logging every TCP connection on :8080 (HTTP, answers a PNG; each request logged too, with its path) and :8443 (stands for
// https). It is on a container network, not the host: rootless podman answers a container's connection to the host's own LAN
// address itself (ECONNREFUSED, measured), so a host listener could not show that an unconfined container reaches it.
//   ac10-c1  inside headless, `fetch('https://example.com')` fails at the network (no HTTP status). Recorded, not asserted:
//            whether the runner itself reaches example.com (CI may have no internet; the LAN rows carry the NEG's meaning).
//   ac10-c2  inside headless, `fetch('http://<listener>:8080/lan')` fails and the listener logs no connection. Control: a
//            container on `front` fetches the same URL (200, logged), so the listener is reachable when not confined.
//   ac10-c3  positive control: inside headless, GET http://web:8089/joplin-server/api/ping answers 200 {"status":"ok"}.
//   ac10-c4  the un-guarded upstream POST /notes (inside the container, straight to the CLI with the internal token: the test-only
//            bypass) with `![](http://<listener>:8080/x.png)` and `![](https://<listener>:8443/x.png)` answers 200; the listener
//            logs nothing; control: the CLI's log has `Cannot download image at <url>` for both.
//   ac10-c5  the production path (A15 §3): POST /api/notes through web with the gateway token.
//            (a) a Markdown note, `![](http://<listener>:8080/a.png)`: 200; the listener logs nothing; no resource; the body holds
//                a.png; control: `Cannot download image at` for a.png. The body also carries `<img src="https://<listener>:8443/b.png">`
//                as a recorded non-attempt, not an oracle (ADR-0003 A20 §1): upstream extracts only Markdown image tokens from a
//                Markdown note (markupLanguageUtils.extractImageUrls by the note's markup_language).
//            (b) an HTML note (markup_language 2), `<img src="http://<listener>:8080/c.png">` and `<img src="https://<listener>:8443/d.png">`:
//                the same oracles, with the control for both URLs: the `<img>` path is attempted and confined.
//   ac10-c6  sensitivity (the NEG of c2, c4 and c5): the same image, also attached to `front` (not confined): the same direct
//            POST /notes (Markdown) makes the listener log connections from it on both ports, and the note gets a resource; so does
//            an HTML note with an http `<img>` through the gateway. So it is the confinement, nothing else, that stops c4 and c5.
// The CLI's log (`/data/profile/log.txt`) is only counted inside the container (grep -c), never copied out: it is the profile's.
import { afterAll, beforeAll, describe, expect, test } from '@jest/globals';
import { mkdirSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { createBack, createUser, execIn, removeBack } from '../support/headless.ts';
import type { Back, Headless, HeadlessStack, User } from '../support/headless.ts';
import { containerLogs, createStack, hostPort, ipOf, nodeImage, podman, repoRoot, startContainer, teardownStack, waitFor } from '../support/podman.ts';
import type { Stack } from '../support/podman.ts';
import { bearer, direct, directJson, makeGatewayToken, removeDir, startGatewayHeadless, startGatewayStack, startStatusWatch, tempDir, viaWeb, waitReady } from '../m3-s6/support.ts';
import type { GatewaySecret } from '../m3-s6/support.ts';

const minute = 60_000;
const listenerHost = 80;
const openFrontHost = 61;
const fixture = join(repoRoot, 'tests', 'fixtures', 'm3-s9', 'in-container');
const logsDir = (): string => join(repoRoot, 'test-results', 'contract', 'm3-s9');

interface Connection {
	t: number;
	port: number;
	remote: string;
	// Set on request lines (:8080), absent on connection lines.
	path?: string;
}

interface Fetched {
	ok: boolean;
	status?: number;
	text?: string;
	code?: string;
}

describe('M3-S9 headless egress confinement (M3-AC10)', () => {
	// Order-dependent by design (lead r1 M2): ac10-c6 stops the confined pair and reuses its fixed `back` addresses, so it must
	// stay last, and this file must not be split or run in parallel.
	let stack: Stack | undefined;
	let back: Back | undefined;
	let dir: string | undefined;
	let hs: HeadlessStack;
	let user: User;
	let gateway: GatewaySecret;
	let listener: string;
	let listenerIp: string;
	let confined: Headless | undefined;
	let confinedWatch: string | undefined;

	interface Line extends Partial<Connection> {
		mark?: string;
	}
	const lines = (): Line[] => containerLogs(listener).split('\n').filter(l => l.startsWith('{')).map(l => JSON.parse(l) as Line);
	// The log barrier (listener.mjs :8081): the number of connection lines logged before a fresh mark, once that mark is in the log.
	const settle = async (): Promise<number> => {
		const id = randomUUID();
		const res = await fetch(`http://127.0.0.1:${hostPort(listener, 8081)}/mark/${id}`, { signal: AbortSignal.timeout(10_000) });
		expect(res.status).toBe(200);
		return waitFor(`listener mark ${id} in the log`, () => {
			const all = lines();
			const at = all.findIndex(l => l.mark === id);
			return Promise.resolve(at < 0 ? undefined : all.slice(0, at).filter(l => l.port !== undefined).length);
		}, { timeoutMs: 60_000, intervalMs: 200 });
	};
	// The connection lines logged between two barriers.
	const between = (from: number, to: number): Connection[] => lines().filter(l => l.port !== undefined).slice(from, to) as Connection[];
	const record = (name: string, value: unknown): void => {
		mkdirSync(logsDir(), { recursive: true });
		writeFileSync(join(logsDir(), `${name}.json`), JSON.stringify(value, null, 1));
	};

	// fetch() inside a container with its own node: the result, or the network error's code. 10 s bound.
	const fetchIn = (container: string, url: string): Fetched => {
		const script = `fetch(process.argv[1],{signal:AbortSignal.timeout(10000)}).then(async r=>console.log(JSON.stringify({ok:true,status:r.status,text:(await r.text()).slice(0,200)}))).catch(e=>console.log(JSON.stringify({ok:false,code:String(e.cause?.code??e.cause?.name??e.name)})))`;
		const r = execIn(container, ['node', '-e', script, url], { timeoutMs: 60_000 });
		const line = r.stdout.trim().split('\n').pop() ?? '';
		try {
			return JSON.parse(line) as Fetched;
		} catch {
			throw new Error(`fetch in ${container} printed no result (exit ${String(r.code)}): ${r.stderr.slice(-400)}`);
		}
	};

	// `Cannot download image at <url>` lines in the CLI's own log, counted inside the container.
	const downloadFailures = (h: Headless, url: string): number => {
		const r = execIn(h.name, ['sh', '-c', 'grep -cF -- "Cannot download image at $1" /data/profile/log.txt || true', 'nst', url]);
		return Number.parseInt(r.stdout.trim() || '0', 10);
	};

	const http = (path: string): string => `http://${listenerIp}:8080${path}`;
	const https = (path: string): string => `https://${listenerIp}:8443${path}`;

	beforeAll(async () => {
		stack = createStack('m3s9egress', 'm3-s9');
		back = createBack(stack);
		dir = tempDir();
		gateway = makeGatewayToken(dir);
		hs = await startGatewayStack(stack, back);
		user = await createUser(hs.server);
		listener = startContainer(stack, { role: 'listener', host: listenerHost, image: nodeImage, publish: [8080, 8081, 8443], volumes: [`${fixture}:/fixture/m3-s9:ro,Z`], command: ['node', '/fixture/m3-s9/listener.mjs'] });
		listenerIp = ipOf(stack, listenerHost);
		// Reachable from the test runner (the AC's "reachable from the test runner"), through the published port.
		const port = hostPort(listener, 8080);
		await waitFor('the listener answers the runner', async () => {
			try {
				return (await fetch(`http://127.0.0.1:${port}/ready`, { signal: AbortSignal.timeout(2_000) })).status === 200 ? true : undefined;
			} catch {
				return undefined;
			}
		}, { timeoutMs: 60_000, intervalMs: 250 });
		confined = startGatewayHeadless(hs, { label: 'confined', password: user.password, master: null, gateway, env: { JOPLIN_SERVER_URL: 'http://web:8089/joplin-server', JOPLIN_USERNAME: user.email, DATA_API_GATEWAY: 'true' } });
		confinedWatch = startStatusWatch(hs, 'confined');
		await waitReady(confinedWatch, confined);
	}, 60 * minute);

	afterAll(() => {
		teardownStack(stack);
		removeBack(back);
		removeDir(dir);
	}, 5 * minute);

	test('ac10-c1 inside headless, https://example.com is unreachable (a network error, no HTTP status)', async () => {
		const inside = fetchIn((confined as Headless).name, 'https://example.com');
		let runner: Fetched;
		try {
			const r = await fetch('https://example.com', { signal: AbortSignal.timeout(10_000) });
			runner = { ok: true, status: r.status };
		} catch (error) {
			runner = { ok: false, code: String((error as { cause?: { code?: string } }).cause?.code ?? (error as Error).name) };
		}
		record('ac10-c1', { inside, runner });
		expect({ ok: inside.ok, status: inside.status }).toEqual({ ok: false, status: undefined });
	});

	test('ac10-c2 inside headless, a host on a non-internal network is unreachable and logs no connection. Control: a container on front reaches it', async () => {
		const mark = await settle();
		const inside = fetchIn((confined as Headless).name, http('/lan'));
		const afterInsideAt = await settle();
		const afterInside = between(mark, afterInsideAt);
		const control = podman(['run', '--rm', '--network', (stack as Stack).net, nodeImage, 'node', '-e',
			'fetch(process.argv[1],{signal:AbortSignal.timeout(10000)}).then(r=>console.log(r.status)).catch(e=>console.log(String(e.cause?.code??e.name)))', http('/lan-control')], { timeoutMs: 2 * minute });
		record('ac10-c2', { inside, afterInside, control: control.stdout.trim() });
		expect({ inside: inside.ok, connections: afterInside }).toEqual({ inside: false, connections: [] });
		expect({ controlStatus: control.stdout.trim(), controlLogged: between(afterInsideAt, await settle()).filter(c => c.path === '/lan-control').length }).toEqual({ controlStatus: '200', controlLogged: 1 });
	});

	test('ac10-c3 positive control: inside headless, GET http://web:8089/joplin-server/api/ping answers 200 {"status":"ok"}', () => {
		const ping = fetchIn((confined as Headless).name, 'http://web:8089/joplin-server/api/ping');
		expect({ ok: ping.ok, status: ping.status, statusOk: /"status"\s*:\s*"ok"/.test(ping.text ?? '') }).toEqual({ ok: true, status: 200, statusOk: true });
	});

	// A folder and a note through the un-guarded upstream route, straight to the CLI inside the container.
	const directNote = (h: Headless, body: string): { status: number; id: string } => {
		const folder = direct(h, [{ method: 'POST', path: '/folders', body: JSON.stringify({ title: 'nstm3s9 direct' }) }]).responses[0];
		const folderId = String(directJson(folder).id);
		const note = direct(h, [{ method: 'POST', path: '/notes', body: JSON.stringify({ title: 'nstm3s9 direct note', body, parent_id: folderId }) }]).responses[0];
		return { status: note.status, id: note.status === 200 ? String(directJson(note).id) : '' };
	};
	const directResources = (h: Headless, noteId: string): unknown[] => directJson(direct(h, [{ path: `/notes/${noteId}/resources` }]).responses[0]).items as unknown[];

	test('ac10-c4 the un-guarded upstream POST /notes with http(s) images reaches nothing; control: the CLI logged a failed download for each URL', async () => {
		const h = confined as Headless;
		const urls = [http('/x.png'), https('/x.png')];
		const mark = await settle();
		const note = directNote(h, `nstm3s9 c4 ![](${urls[0]}) ![](${urls[1]})`);
		const after = between(mark, await settle());
		record('ac10-c4', { note, after });
		expect({ status: note.status, connections: after }).toEqual({ status: 200, connections: [] });
		expect({ resources: directResources(h, note.id).length }).toEqual({ resources: 0 });
		expect(urls.map(u => downloadFailures(h, u) >= 1)).toEqual([true, true]);
	});

	const auth = (): Record<string, string> => ({ ...bearer(gateway), 'Content-Type': 'application/json' });
	const gatewayFolder = async (): Promise<string> => {
		const folder = await viaWeb(hs.web, '/api/folders', { method: 'POST', headers: auth(), body: JSON.stringify({ title: 'nstm3s9 gateway' }) });
		expect(folder.status).toBe(200);
		return (JSON.parse(folder.text) as { id: string }).id;
	};
	// POST /api/notes through web; the listener's connections during the call; then the note's body and resources, through web.
	const gatewayNote = async (note: Record<string, unknown>): Promise<{ status: number; connections: Connection[]; body: string; resources: number }> => {
		const parentId = await gatewayFolder();
		const mark = await settle();
		const created = await viaWeb(hs.web, '/api/notes', { method: 'POST', headers: auth(), body: JSON.stringify({ ...note, parent_id: parentId }) });
		const during = between(mark, await settle());
		if (created.status !== 200) return { status: created.status, connections: during, body: created.text.slice(0, 200), resources: -1 };
		const id = (JSON.parse(created.text) as { id: string }).id;
		const read = await viaWeb(hs.web, `/api/notes/${id}?fields=body`, { headers: bearer(gateway) });
		const resources = await viaWeb(hs.web, `/api/notes/${id}/resources`, { headers: bearer(gateway) });
		return { status: 200, connections: during, body: (JSON.parse(read.text) as { body: string }).body, resources: (JSON.parse(resources.text) as { items: unknown[] }).items.length };
	};

	test('ac10-c5 through the gateway (the production path): 200, nothing reaches the listener, no resource, the URLs kept; control: a failed download logged per attempted URL', async () => {
		const h = confined as Headless;
		const [a, b, c, d] = [http('/a.png'), https('/b.png'), http('/c.png'), https('/d.png')];
		const markdown = await gatewayNote({ title: 'nstm3s9 gateway markdown', body: `nstm3s9 c5 ![](${a}) <img src="${b}">` });
		const html = await gatewayNote({ title: 'nstm3s9 gateway html', markup_language: 2, body: `<p>nstm3s9 c5</p><img src="${c}"><img src="${d}">` });
		const attempted = Object.fromEntries([a, b, c, d].map(u => [u, downloadFailures(h, u)]));
		record('ac10-c5', { markdown, html, attempted });
		const oracle = (r: typeof markdown, urls: string[]) => ({ status: r.status, connections: r.connections, resources: r.resources, kept: urls.map(u => r.body.includes(u)) });
		expect({ markdown: oracle(markdown, [a]), html: oracle(html, [c, d]) }).toEqual({
			markdown: { status: 200, connections: [], resources: 0, kept: [true] },
			html: { status: 200, connections: [], resources: 0, kept: [true, true] },
		});
		expect({ a: attempted[a] >= 1, c: attempted[c] >= 1, d: attempted[d] >= 1 }).toEqual({ a: true, c: true, d: true });
	});

	test('ac10-c6 sensitivity: the same image NOT confined (also on front) does reach the listener from POST /notes, and the note gets a resource', async () => {
		// The headless and the watcher have fixed addresses on `back`: the confined pair stops first.
		podman(['stop', '-t', '10', (confined as Headless).name]);
		if (confinedWatch) podman(['stop', '-t', '5', confinedWatch]);
		const open = startGatewayHeadless(hs, { label: 'open', password: user.password, master: null, gateway, env: { JOPLIN_SERVER_URL: 'http://web:8089/joplin-server', JOPLIN_USERNAME: user.email, DATA_API_GATEWAY: 'true' } });
		podman(['network', 'connect', '--ip', ipOf(stack as Stack, openFrontHost), (stack as Stack).net, open.name]);
		await waitReady(startStatusWatch(hs, 'open'), open);
		const mark = await settle();
		const note = directNote(open, `nstm3s9 c6 ![](${http('/x.png')}) ![](${https('/x.png')})`);
		const after = between(mark, await settle());
		const frontIp = ipOf(stack as Stack, openFrontHost);
		record('ac10-c6', { note, after });
		const fromOpen = after.filter(c => c.remote.endsWith(frontIp));
		expect({ status: note.status, ports: [...new Set(fromOpen.map(c => c.port))].sort(), requested: fromOpen.filter(c => c.path === '/x.png').length }).toEqual({ status: 200, ports: [8080, 8443], requested: 1 });
		expect({ resources: directResources(open, note.id).length }).toEqual({ resources: 1 });
		// The gateway's HTML `<img>` path, unconfined: the web gateway now relays to `open` (alias `headless` on back).
		const html = await gatewayNote({ title: 'nstm3s9 open html', markup_language: 2, body: `<img src="${http('/open.png')}">` });
		record('ac10-c6-html', html);
		expect({ status: html.status, fromOpen: html.connections.filter(c => c.remote.endsWith(frontIp) && c.path === '/open.png').length, resources: html.resources }).toEqual({ status: 200, fromOpen: 1, resources: 1 });
	}, 30 * minute);
});
