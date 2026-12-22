// M3-S6 contract suite (docs/test-plans/M3-S6.md): the opt-in Data API gateway, end to end. A LAN client on the host calls `web`'s
// published :8080 at /api/*; `web` (DATA_API_GATEWAY=true) relays to the supervisor in the headless image as built, which checks the
// gateway token, swaps it for the internal api.token and forwards to the pinned CLI on 127.0.0.1:8091. A throwaway joplin/server
// at the pin; the ADR-0006 topology (tests/contract/m3-s6/support.ts). One headless container at a time (the `headless` alias):
//   B  "main": a plain account, gateway on, guard on, no cycles (SYNC_INTERVAL 3600).
//      ac11-equal     every GET route we use, with the gateway token as Bearer: status, Content-Type and body bytes equal a direct
//                     call; both have the rest-shape snapshot's shape (tests/contract/rest-shape/shapes.json). `?token=` the same.
//                     (The unknown route's direct answer is still recorded for the snapshot; through the gateway it is ac11-routes.)
//      ac11-routes    NEG (ADR-0003 A14 §4) after authentication, routes outside the allow-list (an unknown route, mcp GET and a
//                     JSON-RPC POST, MCP, %6dcp, auth/check?auth_token=…, master_keys, services) get the gateway's own 404
//                     `{"error":"Not Found"}` through web and never reach the CLI (log-clipper.txt; control: an allowed route's
//                     marker is there).
//      ac11-writes    the write routes through the gateway and directly: same status, the snapshot's shape.
//      ac11-neg       NEG the internal api.token (query, Bearer), a wrong token and none: 403 through web; the internal token's 403
//                     body equals the wrong token's; none of them reached the CLI (its log-clipper.txt, control: a request with
//                     the gateway token in the same file). Cache-Control no-store, no-transform on /api answers (ADR-0008).
//                     A14 §3/§5: every 403 is `{"error":"Invalid or missing gateway token"}` (JSON); GET /api/ping and a browser
//                     preflight OPTIONS without the token get it too; a Bearer and a `?token=` that disagree get it; a `Basic` header
//                     next to a valid `?token=` passes; no answer carries an Access-Control-* header.
//      ac11-o18       O18 = A: no path through web (/api/../status, encoded dot segments, /api/status, …) answers with the
//                     supervisor's /status or /healthz body, with or without the token. Control: the probe recognises the body
//                     at headless:8090 from the back network.
//      ac11-web-off   GUARD the same web image without DATA_API_GATEWAY answers /api/* 404 and nothing reaches the CLI; web's
//                     internal listener :8089 never serves /api/*.
//      ac12-guard     POST /api/notes referencing a harmless fixture file in the container (`body`, `body_html`, `base_url`,
//                     `image_data_url`, and A14 §7's `%20file:`, a tab inside `file`, `file&colon;`) → A14's exact 400 for the
//                     field; data: no such note and no new resource (direct). The escaped spelling (`\u0066ile:`) → the same 400
//                     body (M3-AC17). A multipart POST /api/notes → A14's 400 (guard on). Control: the same note without the
//                     reference → 200 and the note exists. Prose (`Profile: …`) → 400; the way out the 400 names (create without
//                     `body`, then PUT it) stores the text.
//      ac12-b1        (the lead's M3-S6b r1 B1) every spelling in tests/support/fileGuardBypasses.ts (backslash escapes markdown-it
//                     removes, html-minifier's attribute whitespace collapse, ADR-0003 A16's class C: HTML references HtmlToMd and
//                     markdown-it decode twice). NEG at the pin first: sent directly to the CLI, each
//                     copies the planted fixture into a new resource with its bytes. Through the gateway → A14's exact 400; data: no
//                     such note, no new resource; each twin (no file: URL, the trick kept) → 200 and stored, no new resource.
//      ac17-large     the M2-AC21 1 MiB multi-line non-ASCII body as raw UTF-8 JSON through the gateway, POST /notes and
//                     PUT /notes/:id: read back directly with an equal sha256. NEG: the same raw body sent directly to the CLI
//                     comes back changed (L27; retired with U28's fix at a pin bump, M2-AC40).
//   off  GUARD a headless container without DATA_API_GATEWAY: /api/* on its :8090 is its own 404, also through the gateway web.
//   A  CYCLE_QUEUE_TIMEOUT=1, syncing through the slow proxy, SYNC_INTERVAL 120 (the cycle comes from the timer).
//      ac11-cycle-503 a request made while the Data API is down (the slow sync) → 503 through web with Retry-After N in [5, 60],
//                     application/json and the exact body; never reached the CLI. ac11-search-503: GET /api/search right after the
//                     cycle → 503 (held for the index). Control: the same request after the index is ready → 200, equal to a
//                     direct call, and it is in log-clipper.txt while the refused ones are not.
//   C  an E2EE account, the default CYCLE_QUEUE_TIMEOUT, the slow proxy, SYNC_INTERVAL 180, GATEWAY_ALLOW_FILE_URLS=true.
//      ac11-cycle-wait a request made during the cycle waits and is answered 200, equal to a direct call.
//      ac11-search    a note and an attachment added on another device are synced in that cycle: GET /api/search made right
//                     after the cycle returns the note (one request); GET /api/resources/:id/file right after returns the
//                     original bytes.
//      ac12-neg       NEG with the guard off, POST /api/notes with the fixture file's file: URL attaches it: the resource's bytes
//                     equal the fixture's (the guard is what blocks it in B).
//   ac13-scan  no raw log of web or of any headless container holds the gateway token, a wrong token or an internal api.token, or
//              an unredacted `token=` value. A14 §9: web's logs drop the whole query of /api and /mcp requests: after
//              `GET /api/search?query=<marker>&token=…` and `GET /mcp?q=<marker>&token=…` no line holds either marker, and no /api or
//              /mcp URI in web's log has a `name=value` query. Controls: web's log has the /api/search and /mcp paths; a
//              /joplin-server request keeps its other parameter and has token=REDACTED (M1-AC10's filter unchanged); the
//              headless log has the access line of /api/nstnosuchroute.
//   ac13-variants (the lead's M3-S6a r1 C5) the same rule for every spelling Caddy's `path` matcher treats as /api or /mcp (case,
//              percent-escapes) and for `//api`: after GET `/API/search?query=<m>`, `/%61pi/notes?%74oken=<m>`, `/MCP?q=<m>`, …
//              and the dot-segment spellings (`/./api`, `/x/../api`, `/joplin-server/../api`, …; VERIFY r2) through the real web, no line
//              of web's log holds any marker. Controls: web logged a line for every one of those paths; a /joplin-server request keeps
//              its `nstkeep=` parameter. Needs only the server and web (no headless container: the proxied ones get Caddy's 502); the answers'
//              statuses are written to `ac13-variants.json` in the run's logs (where each spelling went), never asserted.
import { afterAll, beforeAll, describe, expect, test } from '@jest/globals';
import { createHash, randomBytes } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { largeBody } from '../../e2e/support/noteBodies.ts';
import { answerShape, recordShape, snapshotShape } from '../support/restShape.ts';
import { backClient, createBack, createUser, headlessImage, hosts, makeSecret, removeBack, scrub, seedDevice } from '../support/headless.ts';
import type { Back, Headless, HeadlessStack, Secret, User } from '../support/headless.ts';
import { containerLogs, createStack, podman, redact, teardownStack, waitFor } from '../support/podman.ts';
import type { Stack } from '../support/podman.ts';
import { readApiToken } from '../m3-s4/support.ts';
import { attachmentBytes, joinDevice } from '../m3-s3/support.ts';
import { fileGuardBypasses } from '../../support/fileGuardBypasses.ts';
import {
	armSlow, bearer, direct, directBody, directJson, makeGatewayToken, plantFixtureFile, proxyEvents, removeDir, startGatewayHeadless,
	rawViaWeb, startGatewayStack, startSlowProxy, startStatusWatch, startWebOff, statusSamples, stopKeepingLog, stopWatch, tempDir, viaWeb, waitReady,
} from './support.ts';
import type { DirectAnswer, GatewaySecret, Proxy, WebAnswer } from './support.ts';

const minute = 60_000;
const sha256 = (b: Buffer | string): string => createHash('sha256').update(b).digest('hex');
const tag = (): string => randomBytes(4).toString('hex');
const isAscii = (b: Buffer): boolean => b.every(x => x < 0x80);
const syncingBody = (n: number): string => JSON.stringify({ error: `Notestead is syncing with the Joplin Server; retry in ${n} s` });

// The supervisor's /status or /healthz body, recognised by its own keys (as M3-S5's ac9-status-container).
const isSupervisorBody = (text: string): boolean => {
	try {
		const v = JSON.parse(text) as Record<string, unknown>;
		return typeof v === 'object' && v !== null && ('apiUp' in v || 'cliVersion' in v || 'lastSuccessAt' in v || (typeof v.state === 'string' && ['ready', 'starting', 'syncing', 'stalled', 'degraded', 'stopping'].includes(v.state)));
	} catch {
		return false;
	}
};

// The gateway is not published yet: say so once instead of failing on a bare status.
const expectGateway = (r: WebAnswer, what: string): void => {
	if (r.status === 404 && !r.headers.get('content-type')?.includes('json')) {
		throw new Error(`Missing feature (M3-AC11, ADR-0003 Decision 5): web answered ${what} with ${r.status} (${r.text.slice(0, 80) || 'empty body'}); /api/* is not published with DATA_API_GATEWAY=true`);
	}
};

// ADR-0003 A14 §3 and §4: the gateway's one 403 body, and its own 404 for a route it does not forward.
const forbiddenBody = '{"error":"Invalid or missing gateway token"}';
const notFoundBody = '{"error":"Not Found"}';

const expectGatewayRaw = (r: { status: number; text: string; headers: Record<string, unknown> }, what: string): void => {
	if (r.status === 404 && !String(r.headers['content-type'] ?? '').includes('json')) {
		throw new Error(`Missing feature (M3-AC11, ADR-0003 Decision 5): web answered ${what} with ${r.status} (${r.text.slice(0, 80) || 'empty body'}); /api/* is not published with DATA_API_GATEWAY=true`);
	}
};

const expectSyncing503 = (r: WebAnswer, what: RegExp): number => {
	expect(r.status).toBe(503);
	const header = r.headers.get('retry-after') ?? '';
	expect(header).toMatch(/^[0-9]+$/);
	const n = Number(header);
	expect(n).toBeGreaterThanOrEqual(5);
	expect(n).toBeLessThanOrEqual(60);
	expect(r.headers.get('content-type') ?? '').toMatch(/^application\/json\b/);
	const body = JSON.parse(r.text) as Record<string, unknown>;
	expect(Object.keys(body)).toEqual(['error']);
	expect(String(body.error)).toMatch(what);
	expect(String(body.error).endsWith(`; retry in ${n} s`)).toBe(true);
	return n;
};

const expectSameAsDirect = (route: string, g: WebAnswer, d: DirectAnswer): void => {
	expect({ route, status: g.status, type: g.headers.get('content-type'), sha256: sha256(g.body) }).toEqual({ route, status: d.status, type: d.contentType, sha256: d.sha256 });
};

const multipart = (props: Record<string, unknown>, file: Buffer, fileName: string): { body: Buffer; type: string } => {
	const boundary = `----nstm3s6${randomBytes(8).toString('hex')}`;
	const body = Buffer.concat([
		Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="props"\r\n\r\n${JSON.stringify(props)}\r\n`, 'utf8'),
		Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="data"; filename="${fileName}"\r\nContent-Type: application/octet-stream\r\n\r\n`, 'utf8'),
		file,
		Buffer.from(`\r\n--${boundary}--\r\n`, 'utf8'),
	]);
	return { body, type: `multipart/form-data; boundary=${boundary}` };
};

describe('M3-S6 the Data API gateway through web', () => {
	let stack: Stack | undefined;
	let back: Back | undefined;
	let hs: HeadlessStack;
	let dir: string | undefined;
	let gw: GatewaySecret;
	let proxy: Proxy;
	const rawLogs = new Map<string, string>();
	const internalTokens: string[] = [];
	const wrongTokens: string[] = [];
	const scrubbed: Secret[] = [];

	beforeAll(async () => {
		stack = createStack('m3s6gw', 'm3-s6');
		back = createBack(stack);
		hs = await startGatewayStack(stack, back);
		dir = tempDir();
		gw = makeGatewayToken(dir);
		scrubbed.push(gw);
		proxy = await startSlowProxy(hs);
		try {
			headlessImage();
		} catch {
			// re-thrown by startHeadless in each describe
		}
	}, 90 * minute);

	afterAll(() => {
		if (stack) {
			for (const [name, log] of rawLogs) writeFileSync(join(stack.logsDir, `${name}.raw-scrubbed.log`), scrub(log, [...scrubbed]).split(gw?.value ?? '\0').join('[gateway_token]'));
		}
		teardownStack(stack);
		removeBack(back);
		removeDir(dir);
	}, 5 * minute);

	const envFor = (user: User, extra: Record<string, string> = {}): Record<string, string> => ({ JOPLIN_SERVER_URL: 'http://web:8089/joplin-server', JOPLIN_USERNAME: user.email, DATA_API_GATEWAY: 'true', ...extra });

	describe('b: gateway on, file: guard on, a plain account', () => {
		let user: User;
		let h: Headless | undefined;
		let watch: string | undefined;
		const seed: { t: string; folder: string; note: string; tag: string; resource: string; bytes: Buffer } = { t: '', folder: '', note: '', tag: '', resource: '', bytes: Buffer.alloc(0) };

		beforeAll(async () => {
			user = await createUser(hs.server);
			scrubbed.push(user.password);
			watch = startStatusWatch(hs, 'b');
			h = startGatewayHeadless(hs, { label: 'b', env: envFor(user), password: user.password, master: null, gateway: gw });
			await waitReady(watch, h);
			const hb = h;
			internalTokens.push(readApiToken(hb));
			// Seed through the CLI directly (the comparison side does not depend on the gateway).
			seed.t = tag();
			const post = (path: string, body: unknown): Record<string, unknown> => directJson(direct(hb, [{ method: 'POST', path, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }]).responses[0]);
			seed.folder = String(post('/folders', { title: `M3-S6 folder ${seed.t}` }).id);
			seed.note = String(post('/notes', { title: `M3-S6 note ${seed.t}`, parent_id: seed.folder }).id);
			seed.tag = String(post('/tags', { title: `m3s6tag${seed.t}` }).id);
			post(`/tags/${seed.tag}/notes`, { id: seed.note });
			seed.bytes = attachmentBytes();
			const mp = multipart({ title: `m3s6-${seed.t}.bin` }, seed.bytes, `m3s6-${seed.t}.bin`);
			seed.resource = String(directJson(direct(hb, [{ method: 'POST', path: '/resources', headers: { 'Content-Type': mp.type }, body: mp.body }]).responses[0]).id);
			direct(hb, [{ method: 'PUT', path: `/notes/${seed.note}`, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ body: `Body ${seed.t} zebracorn ![att](:/${seed.resource})` }) }]);
		}, 30 * minute);

		afterAll(() => {
			stopWatch(hs, watch);
			stopKeepingLog(hs, h, rawLogs);
		}, 5 * minute);

		const live = (): Headless => {
			if (!h) throw new Error('the headless container B did not start');
			return h;
		};

		test('ac11-equal: every GET route through web with the gateway token equals a direct call (status, type, bytes) and has the rest-shape snapshot\'s shape', async () => {
			const routes: [string, string][] = [
				['GET /ping', '/ping'],
				['GET /notes', '/notes?fields=id,title,parent_id&order_by=title&order_dir=ASC'],
				['GET /notes/:id', `/notes/${seed.note}?fields=id,title,body,parent_id,is_todo,todo_due`],
				['GET /notes/:id/tags', `/notes/${seed.note}/tags?fields=id,title`],
				['GET /notes/:id/resources', `/notes/${seed.note}/resources?fields=id,title,mime`],
				['GET /folders', '/folders?fields=id,title,parent_id'],
				['GET /folders/:id/notes', `/folders/${seed.folder}/notes?fields=id,title`],
				['GET /tags', '/tags?fields=id,title'],
				['GET /tags/:id/notes', `/tags/${seed.tag}/notes?fields=id,title`],
				['GET /resources', '/resources?fields=id,title,mime,size'],
				['GET /resources/:id', `/resources/${seed.resource}?fields=id,title,mime,size`],
				['GET /resources/:id/file', `/resources/${seed.resource}/file`],
				['GET /notes/:id (404)', `/notes/${'f'.repeat(32)}?fields=id`],
				['GET /<unknown route> (404)', '/nstnosuchroute'],
			];
			const d = direct(live(), routes.map(([, path]) => ({ path })));
			for (const [i, [route]] of routes.entries()) recordShape(route, answerShape(d.responses[i].status, d.responses[i].contentType, directBody(d.responses[i])));
			for (const [i, [route, path]] of routes.entries()) {
				// ADR-0003 A14 §4: an unknown route is the gateway's own 404, never forwarded (ac11-routes); only its direct answer is
				// recorded here, for the shared snapshot.
				if (route === 'GET /<unknown route> (404)') continue;
				const g = await viaWeb(hs.web, `/api${path}`, { headers: bearer(gw) });
				expectGateway(g, `GET /api${path}`);
				expectSameAsDirect(route, g, d.responses[i]);
				expect({ route, shape: answerShape(d.responses[i].status, d.responses[i].contentType, directBody(d.responses[i])) }).toEqual({ route, shape: snapshotShape(route) });
				expect({ route, shape: answerShape(g.status, g.headers.get('content-type'), g.body) }).toEqual({ route, shape: snapshotShape(route) });
			}
			// The drop-in form: ?token=<gateway token>.
			const q = await viaWeb(hs.web, `/api/notes/${seed.note}?fields=id,title,body&token=${gw.value}`);
			const dq = direct(live(), [{ path: `/notes/${seed.note}?fields=id,title,body` }]).responses[0];
			expectSameAsDirect('GET /notes/:id ?token=', q, dq);
			expect(sha256(q.body)).toBe(sha256(directBody(dq)));
			expect(directBody(dq).length).toBeGreaterThan(0);
			expect(seed.bytes.length).toBeGreaterThan(0);
			expect(sha256(Buffer.from(directBody(d.responses[11])))).toBe(sha256(seed.bytes));
		}, 10 * minute);

		test('ac11-writes: the write routes through web and directly have the same status and the snapshot\'s shape', async () => {
			const t = tag();
			const hb = live();
			// One chain of writes, run once directly (recorded first, so the snapshot never depends on the gateway) and once through web.
			type Step = { route: string; method: string; path: (ids: Record<string, string>) => string; body?: (ids: Record<string, string>, who: string) => unknown; id?: string };
			const steps: Step[] = [
				{ route: 'POST /folders', method: 'POST', path: () => '/folders', body: (_i, who) => ({ title: `M3-S6 ${who} folder ${t}` }), id: 'folder' },
				{ route: 'POST /notes', method: 'POST', path: () => '/notes', body: (i, who) => ({ title: `M3-S6 ${who} note ${t}`, parent_id: i.folder }), id: 'note' },
				{ route: 'PUT /notes/:id', method: 'PUT', path: i => `/notes/${i.note}`, body: (_i, who) => ({ body: `${who} body ${t}` }) },
				{ route: 'POST /tags', method: 'POST', path: () => '/tags', body: (_i, who) => ({ title: `m3s6${who}tag${t}` }), id: 'tag' },
				{ route: 'POST /tags/:id/notes', method: 'POST', path: i => `/tags/${i.tag}/notes`, body: i => ({ id: i.note }) },
				{ route: 'DELETE /tags/:id/notes/:noteId', method: 'DELETE', path: i => `/tags/${i.tag}/notes/${i.note}` },
				{ route: 'DELETE /notes/:id', method: 'DELETE', path: i => `/notes/${i.note}` },
			];
			const directIds: Record<string, string> = {};
			const directAnswers: DirectAnswer[] = [];
			for (const s of steps) {
				const d = direct(hb, [{ method: s.method, path: s.path(directIds), headers: { 'Content-Type': 'application/json' }, body: s.body ? JSON.stringify(s.body(directIds, 'direct')) : undefined }]).responses[0];
				recordShape(s.route, answerShape(d.status, d.contentType, directBody(d)));
				if (s.id) directIds[s.id] = String(directJson(d).id);
				directAnswers.push(d);
			}
			const gwIds: Record<string, string> = {};
			for (const [i, s] of steps.entries()) {
				const path = s.path(gwIds);
				const g = await viaWeb(hs.web, `/api${path}`, { method: s.method, headers: { ...bearer(gw), 'Content-Type': 'application/json' }, body: s.body ? JSON.stringify(s.body(gwIds, 'gw')) : undefined });
				expectGateway(g, `${s.method} /api${path}`);
				const d = directAnswers[i];
				expect({ route: s.route, status: g.status }).toEqual({ route: s.route, status: d.status });
				expect({ route: s.route, shape: answerShape(g.status, g.headers.get('content-type'), g.body) }).toEqual({ route: s.route, shape: snapshotShape(s.route) });
				expect({ route: s.route, shape: answerShape(d.status, d.contentType, directBody(d)) }).toEqual({ route: s.route, shape: snapshotShape(s.route) });
				if (s.id) gwIds[s.id] = String((JSON.parse(g.text) as { id: string }).id);
			}
			// Data level: the gateway's writes are in the CLI's database (read directly).
			const after = direct(hb, [{ path: `/notes/${gwIds.note}?fields=id,deleted_time,body` }, { path: `/folders/${gwIds.folder}?fields=id,title` }]).responses;
			expect(after[1].status).toBe(200);
			expect(directJson(after[1]).title).toBe(`M3-S6 gw folder ${t}`);
			expect(directJson(after[0]).body).toBe(`gw body ${t}`);
			expect(Number(directJson(after[0]).deleted_time)).toBeGreaterThan(0);
		}, 10 * minute);

		test('ac11-neg: the internal api.token, a wrong token and none are refused (403) through web and never reach the CLI; no-store on /api', async () => {
			const hb = live();
			const internal = readApiToken(hb);
			internalTokens.push(internal);
			const wrong = randomBytes(32).toString('hex');
			wrongTokens.push(wrong);
			const marks = { internalQ: tag(), internalB: tag(), wrongQ: tag(), wrongB: tag(), none: tag(), ok: tag() };
			const p = (m: string): string => `/api/notes?fields=id&nstq${m}=1`;
			const answers = {
				internalQ: await viaWeb(hs.web, `${p(marks.internalQ)}&token=${internal}`),
				internalB: await viaWeb(hs.web, p(marks.internalB), { headers: { Authorization: `Bearer ${internal}` } }),
				wrongQ: await viaWeb(hs.web, `${p(marks.wrongQ)}&token=${wrong}`),
				wrongB: await viaWeb(hs.web, p(marks.wrongB), { headers: { Authorization: `Bearer ${wrong}` } }),
				none: await viaWeb(hs.web, p(marks.none)),
				ok: await viaWeb(hs.web, p(marks.ok), { headers: bearer(gw) }),
			};
			expectGateway(answers.ok, 'GET /api/notes');
			expect(Object.fromEntries(Object.entries(answers).map(([k, r]) => [k, r.status]))).toEqual({ internalQ: 403, internalB: 403, wrongQ: 403, wrongB: 403, none: 403, ok: 200 });
			for (const [k, r] of Object.entries(answers)) {
				if (r.status === 403) expect({ k, type: r.headers.get('content-type') ?? '', body: r.text }).toEqual({ k, type: expect.stringMatching(/^application\/json\b/), body: forbiddenBody });
				expect({ k, cors: [...r.headers.keys()].filter(h => h.startsWith('access-control-')) }).toEqual({ k, cors: [] });
			}
			// A14 §3: /ping and a browser preflight need the token too; every credential must match; Basic next to a valid ?token= passes.
			const more = { mixed: tag(), basic: tag(), preflight: tag() };
			const ping = await rawViaWeb(hs.web, `/api/ping?nstq${tag()}=1`);
			const preflight = await rawViaWeb(hs.web, `/api/notes?nstq${more.preflight}=1`, { Origin: 'https://evil.example.test', 'Access-Control-Request-Method': 'GET', 'Access-Control-Request-Headers': 'authorization' }, 'OPTIONS');
			const mixed = await viaWeb(hs.web, `/api/notes?fields=id&nstq${more.mixed}=1&token=${wrong}`, { headers: bearer(gw) });
			const basic = await viaWeb(hs.web, `/api/notes?fields=id&nstq${more.basic}=1&token=${gw.value}`, { headers: { Authorization: 'Basic dXNlcjpwYXNz' } });
			expect({ ping: [ping.status, ping.text], preflight: [preflight.status, preflight.text], mixed: [mixed.status, mixed.text], basic: basic.status })
				.toEqual({ ping: [403, forbiddenBody], preflight: [403, forbiddenBody], mixed: [403, forbiddenBody], basic: 200 });
			expect(Object.keys(preflight.headers).filter(h => h.startsWith('access-control-'))).toEqual([]);
			expect(answers.internalQ.text).toBe(answers.wrongQ.text);
			expect(answers.internalB.text).toBe(answers.wrongB.text);
			for (const r of Object.values(answers)) {
				expect(r.text.includes(internal) || r.text.includes(wrong) || r.text.includes(gw.value)).toBe(false);
				expect(r.headers.get('cache-control')).toBe('no-store, no-transform');
			}
			const clip = direct(hb, [], { markers: [...Object.values(marks), ...Object.values(more)].map(m => `nstq${m}`), waitFor: [`nstq${marks.ok}`, `nstq${more.basic}`] }).clipper ?? {};
			expect(clip).toEqual({
				[`nstq${marks.internalQ}`]: false, [`nstq${marks.internalB}`]: false, [`nstq${marks.wrongQ}`]: false, [`nstq${marks.wrongB}`]: false, [`nstq${marks.none}`]: false, [`nstq${marks.ok}`]: true,
				[`nstq${more.mixed}`]: false, [`nstq${more.preflight}`]: false, [`nstq${more.basic}`]: true,
			});
		}, 10 * minute);

		test('ac11-routes: NEG routes outside the allow-list get the gateway\'s own 404 through web and never reach the CLI; control: an allowed route does', async () => {
			const hb = live();
			const internal = readApiToken(hb);
			internalTokens.push(internal);
			const marks = { unknown: tag(), mcp: tag(), mcpPost: tag(), mcpUpper: tag(), mcpEncoded: tag(), auth: tag(), keys: tag(), services: tag(), ok: tag() };
			const refused: [keyof typeof marks, string, string, string | undefined][] = [
				['unknown', 'GET', `/api/nstnosuchroute?nstq${marks.unknown}=1`, undefined],
				['mcp', 'GET', `/api/mcp?nstq${marks.mcp}=1`, undefined],
				['mcpPost', 'POST', `/api/mcp?nstq${marks.mcpPost}=1`, '{"jsonrpc":"2.0","id":1,"method":"tools/list"}'],
				['mcpUpper', 'GET', `/api/MCP?nstq${marks.mcpUpper}=1`, undefined],
				['mcpEncoded', 'GET', `/api/%6dcp?nstq${marks.mcpEncoded}=1`, undefined],
				['auth', 'GET', `/api/auth/check?auth_token=${internal}&nstq${marks.auth}=1`, undefined],
				['keys', 'GET', `/api/master_keys?nstq${marks.keys}=1`, undefined],
				['services', 'GET', `/api/services?nstq${marks.services}=1`, undefined],
			];
			for (const [k, method, path, body] of refused) {
				const r = await rawViaWeb(hs.web, path, { ...bearer(gw), ...(body ? { 'Content-Type': 'application/json', 'Content-Length': String(Buffer.byteLength(body)) } : {}) }, method);
				expectGatewayRaw(r, `${method} ${path}`);
				expect({ k, status: r.status, type: String(r.headers['content-type'] ?? ''), body: r.text }).toEqual({ k, status: 404, type: expect.stringMatching(/^application\/json\b/), body: notFoundBody });
			}
			const ok = await viaWeb(hs.web, `/api/notes?fields=id&nstq${marks.ok}=1`, { headers: bearer(gw) });
			expect(ok.status).toBe(200);
			const clip = direct(hb, [], { markers: Object.values(marks).map(m => `nstq${m}`), waitFor: [`nstq${marks.ok}`] }).clipper ?? {};
			expect(clip).toEqual(Object.fromEntries(Object.entries(marks).map(([k, m]) => [`nstq${m}`, k === 'ok'])));
		}, 10 * minute);

		test('ac11-o18: no path through web answers with the supervisor\'s /status or /healthz body; control at headless:8090', async () => {
			const control = backClient(hs, [{ url: `http://${hs.back.prefix}.${hosts.headless}:8090/status` }, { url: `http://${hs.back.prefix}.${hosts.headless}:8090/healthz` }]);
			expect(control.map(r => isSupervisorBody(r.body))).toEqual([true, true]);
			const paths = ['/api/../status', '/api/../healthz', '/api/%2e%2e/status', '/api/%2E%2E/healthz', '/api/.%2e/status', '/api/..%2fstatus', '/api/%2e%2e%2fstatus', '/api/status', '/api/healthz',
				'/api//status', '/api/./status', '/api/%2fstatus', '/status', '/healthz', '/api', '/api/'];
			const leaks: string[] = [];
			for (const path of paths) {
				for (const headers of [{}, bearer(gw)]) {
					const r = await rawViaWeb(hs.web, path, headers);
					if (isSupervisorBody(r.text)) leaks.push(`${path} ${Object.keys(headers).length ? 'with' : 'without'} token → ${r.status} ${r.text.slice(0, 120)}`);
				}
			}
			expect(leaks).toEqual([]);
		}, 10 * minute);

		test('ac11-web-off GUARD: the web image without DATA_API_GATEWAY answers /api/* 404 and nothing reaches the CLI; :8089 never serves /api/*', async () => {
			const off = await startWebOff(hs);
			try {
				const m = tag();
				const r = await viaWeb(off, `/api/notes?fields=id&nstq${m}=1`, { headers: bearer(gw) });
				const rq = await viaWeb(off, `/api/notes?fields=id&nstq${m}=2&token=${gw.value}`);
				expect([r.status, rq.status]).toEqual([404, 404]);
				const internalListener = backClient(hs, [{ url: `http://${hs.webBackIp}:8089/api/notes?fields=id&nstq${m}=3`, headers: bearer(gw) }, { url: `http://${hs.webBackIp}:8089/api/ping?nstq${m}=4&token=${gw.value}` }]);
				expect(internalListener.map(x => x.status)).toEqual([404, 404]);
				// Control: the same marker through the gateway-on web does reach the CLI (the probe can see a forwarded request).
				const ok = await viaWeb(hs.web, `/api/notes?fields=id&nstq${m}=5`, { headers: bearer(gw) });
				expectGateway(ok, 'GET /api/notes');
				const clip = direct(live(), [], { markers: [1, 2, 3, 4, 5].map(i => `nstq${m}=${i}`), waitFor: [`nstq${m}=5`] }).clipper ?? {};
				expect(clip).toEqual({ [`nstq${m}=1`]: false, [`nstq${m}=2`]: false, [`nstq${m}=3`]: false, [`nstq${m}=4`]: false, [`nstq${m}=5`]: true });
			} finally {
				rawLogs.set(off.name, containerLogs(off.name));
				podman(['rm', '-f', '-t', '0', off.name], { allowFail: true });
			}
		}, 10 * minute);

		test('ac12-guard: POST /api/notes referencing file: → 400 naming the field; no note and no resource are created; the escaped form gives the same 400; control without the reference', async () => {
			const hb = live();
			const fixturePath = `/tmp/nst-m3s6-${tag()}.txt`;
			plantFixtureFile(hb, fixturePath, randomBytes(24).toString('hex'));
			const t = tag();
			const cases: { field: string; note: Record<string, string>; raw?: string }[] = [
				{ field: 'body', note: { title: `M3-S6 guard body ${t}`, body: `![x](file://${fixturePath})` } },
				{ field: 'body_html', note: { title: `M3-S6 guard html ${t}`, body_html: `<p>x</p><img src="file://${fixturePath}">` } },
				{ field: 'base_url', note: { title: `M3-S6 guard base ${t}`, base_url: 'file:///tmp/', body_html: `<img src="${fixturePath.slice('/tmp/'.length)}">` } },
				{ field: 'image_data_url', note: { title: `M3-S6 guard data ${t}`, image_data_url: `file://${fixturePath}` } },
				// A14 §7: spellings upstream still downloads (WHATWG strips the leading space and drops tab/LF/CR; HTML decodes &colon;).
				{ field: 'body', note: { title: `M3-S6 guard pct20 ${t}`, body: `![x](%20file://${fixturePath})` } },
				{ field: 'body', note: { title: `M3-S6 guard tab ${t}`, body: `![x](fi\tle://${fixturePath})` } },
				{ field: 'body_html', note: { title: `M3-S6 guard colon ${t}`, body_html: `<p>x</p><img src="file&colon;//${fixturePath}">` } },
			];
			const guardError = (field: string): unknown => ({ error: `POST /notes: ${field} contains "file:"; the gateway refuses it because POST /notes copies file: URLs into the note. Create the note without ${field}, then set it with PUT /notes/:id, which never downloads files (or set GATEWAY_ALLOW_FILE_URLS=true)` });
			const resourcesBefore = directJson(direct(hb, [{ path: '/resources?fields=id&limit=100' }]).responses[0]);
			const answers: WebAnswer[] = [];
			for (const c of cases) {
				const r = await viaWeb(hs.web, '/api/notes', { method: 'POST', headers: { ...bearer(gw), 'Content-Type': 'application/json' }, body: JSON.stringify(c.note) });
				expectGateway(r, 'POST /api/notes');
				expect({ title: c.note.title, status: r.status, body: r.status === 400 ? JSON.parse(r.text) as unknown : r.text.slice(0, 200) }).toEqual({ title: c.note.title, status: 400, body: guardError(c.field) });
				answers.push(r);
			}
			// M3-AC17: the reference spelled with JSON escapes is rejected exactly as the plain one.
			const escaped = await viaWeb(hs.web, '/api/notes', { method: 'POST', headers: { ...bearer(gw), 'Content-Type': 'application/json' }, body: JSON.stringify(cases[0].note).replace('file:', '\\u0066ile:') });
			expect(escaped.status).toBe(answers[0].status);
			expect(escaped.text).toBe(answers[0].text);
			// A14 §7: a multipart POST /notes is refused while the guard is on, even without a reference.
			const boundary = `----nstm3s6${t}`;
			const mp = await viaWeb(hs.web, '/api/notes', { method: 'POST', headers: { ...bearer(gw), 'Content-Type': `multipart/form-data; boundary=${boundary}` }, body: `--${boundary}\r\nContent-Disposition: form-data; name="props"\r\n\r\n${JSON.stringify({ title: `M3-S6 guard multipart ${t}` })}\r\n--${boundary}--\r\n` });
			expect({ status: mp.status, body: mp.status === 400 ? JSON.parse(mp.text) as unknown : mp.text.slice(0, 200) }).toEqual({ status: 400, body: { error: 'POST /notes through the gateway takes a JSON body' } });
			// Data level: no note with any of these titles, no new resource.
			const notes = directJson(direct(hb, [{ path: '/notes?fields=id,title&limit=100' }]).responses[0]);
			const titles = (notes.items as { title: string }[]).map(n => n.title);
			expect(titles.filter(x => x.includes(t))).toEqual([]);
			expect(directJson(direct(hb, [{ path: '/resources?fields=id&limit=100' }]).responses[0])).toEqual(resourcesBefore);
			// Control: the same note without the reference.
			const clean = await viaWeb(hs.web, '/api/notes', { method: 'POST', headers: { ...bearer(gw), 'Content-Type': 'application/json' }, body: JSON.stringify({ title: `M3-S6 guard clean ${t}`, body: 'no reference' }) });
			expect(clean.status).toBe(200);
			const id = String((JSON.parse(clean.text) as { id: string }).id);
			expect(directJson(direct(hb, [{ path: `/notes/${id}?fields=id,title,body` }]).responses[0])).toMatchObject({ title: `M3-S6 guard clean ${t}`, body: 'no reference' });
			// A14 §7: prose is a false positive (400); the way out the 400 names (create without the field, then PUT it) stores the text.
			const prose = `Profile: ${t}`;
			const refused = await viaWeb(hs.web, '/api/notes', { method: 'POST', headers: { ...bearer(gw), 'Content-Type': 'application/json' }, body: JSON.stringify({ title: `M3-S6 guard prose ${t}`, body: prose }) });
			expect({ status: refused.status, body: refused.status === 400 ? JSON.parse(refused.text) as unknown : refused.text.slice(0, 200) }).toEqual({ status: 400, body: guardError('body') });
			const created = await viaWeb(hs.web, '/api/notes', { method: 'POST', headers: { ...bearer(gw), 'Content-Type': 'application/json' }, body: JSON.stringify({ title: `M3-S6 guard prose ${t}` }) });
			expect(created.status).toBe(200);
			const proseId = String((JSON.parse(created.text) as { id: string }).id);
			const put = await viaWeb(hs.web, `/api/notes/${proseId}`, { method: 'PUT', headers: { ...bearer(gw), 'Content-Type': 'application/json' }, body: JSON.stringify({ body: prose }) });
			expect(put.status).toBe(200);
			expect(directJson(direct(hb, [{ path: `/notes/${proseId}?fields=id,body` }]).responses[0])).toMatchObject({ body: prose });
		}, 10 * minute);

		test('ac12-b1: the spellings upstream still copies (backslash escapes, html-minifier whitespace collapse, double HTML decoding): NEG at the pin, sent directly each copies the fixture; through the gateway → A14\'s 400, no note, no resource; twins → 200', async () => {
			// The lead's M3-S6b r1 B1 (docs/test-plans/M3-S6.md §M3-S6b r1); the list is tests/support/fileGuardBypasses.ts.
			const hb = live();
			const t = tag();
			const names = { dir: '/tmp', txtName: `nst-m3s6-b1-${t}.txt`, pdfName: `nst-m3s6-b1-${t}.pdf` };
			const content = new Map([[`/tmp/${names.txtName}`, randomBytes(24).toString('hex')], [`/tmp/${names.pdfName}`, randomBytes(24).toString('hex')]]);
			for (const [path, text] of content) plantFixtureFile(hb, path, text);
			const list = fileGuardBypasses(names).map(v => ({ ...v, note: { ...v.note, title: `${String(v.note.title)} ${t}` }, clean: { ...v.clean, title: `${String(v.clean.title)} twin ${t}` } }));
			const listResources = { path: '/resources?fields=id&limit=100' };
			const ids = (a: DirectAnswer): string[] => {
				const page = directJson(a) as { items: { id: string }[]; has_more: boolean };
				if (page.has_more) throw new Error('more than 100 resources: the resource diff needs paging');
				return page.items.map(r => r.id);
			};
			const added = (before: string[], after: string[]): string[] => after.filter(id => !before.includes(id));
			const bytesOf = (rids: string[]): string[] => (rids.length ? direct(hb, rids.map(rid => ({ path: `/resources/${rid}/file` }))).responses.map(f => f.sha256) : []);
			// NEG control at the pin (upstream behaviour, what the guard has to stop): each note sent straight to the CLI copies the planted
			// fixture into a new resource with its bytes. Upstream only rewrites URLs found literally in the body, so for a backslash spelling
			// the resource exists but the note does not point at it: the check is the resource list, not the note body. ASCII-only JSON, as
			// the gateway sends it (L27).
			const ascii = (value: unknown): string => JSON.stringify(value).replace(/[\u007f-\uffff]/g, c => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`);
			const batch = direct(hb, [listResources, ...list.flatMap(v => [{ method: 'POST', path: '/notes', headers: { 'Content-Type': 'application/json' }, body: ascii({ ...v.note, title: `${String(v.note.title)} direct` }) }, listResources])]).responses;
			const copied = list.map((v, i) => {
				const rids = added(ids(batch[2 * i]), ids(batch[2 * i + 2]));
				return { id: v.id, created: batch[2 * i + 1].status, copies: bytesOf(rids) };
			});
			expect(copied).toEqual(list.map(v => ({ id: v.id, created: 200, copies: [sha256(content.get(v.copies) ?? '')] })));
			// Through the gateway: A14's 400 for each; data level, no note with these titles and no new resource.
			const guardError = (field: string): unknown => ({ error: `POST /notes: ${field} contains "file:"; the gateway refuses it because POST /notes copies file: URLs into the note. Create the note without ${field}, then set it with PUT /notes/:id, which never downloads files (or set GATEWAY_ALLOW_FILE_URLS=true)` });
			const before = ids(direct(hb, [listResources]).responses[0]);
			const refused: { id: string; status: number; body: unknown }[] = [];
			for (const v of list) {
				const r = await viaWeb(hs.web, '/api/notes', { method: 'POST', headers: { ...bearer(gw), 'Content-Type': 'application/json' }, body: JSON.stringify(v.note) });
				expectGateway(r, 'POST /api/notes');
				refused.push({ id: v.id, status: r.status, body: r.status === 400 ? JSON.parse(r.text) as unknown : r.text.slice(0, 120) });
			}
			const exfiltrated = bytesOf(added(before, ids(direct(hb, [listResources]).responses[0])));
			expect({ refused, exfiltrated }).toEqual({ refused: list.map(v => ({ id: v.id, status: 400, body: guardError(v.field) })), exfiltrated: [] });
			// NEG control for the gateway rows: each twin (no file: URL, the trick kept) is stored, and copies nothing.
			const twins: { id: string; status: number }[] = [];
			for (const v of list) {
				const r = await viaWeb(hs.web, '/api/notes', { method: 'POST', headers: { ...bearer(gw), 'Content-Type': 'application/json' }, body: JSON.stringify(v.clean) });
				twins.push({ id: v.id, status: r.status });
			}
			expect(twins).toEqual(list.map(v => ({ id: v.id, status: 200 })));
			const titles = (directJson(direct(hb, [{ path: '/notes?fields=id,title&limit=100&order_by=title' }]).responses[0]).items as { title: string }[]).map(n => n.title).filter(x => x.endsWith(` ${t}`));
			expect(titles.sort()).toEqual(list.map(v => String(v.clean.title)).sort());
			expect(added(before, ids(direct(hb, [listResources]).responses[0]))).toEqual([]);
		}, 15 * minute);

		test('ac17-large: the 1 MiB raw UTF-8 note through the gateway (POST, PUT) is stored exactly; NEG: the same raw body sent directly is changed', async () => {
			const hb = live();
			const run1 = randomBytes(4).toString('hex');
			const run2 = randomBytes(4).toString('hex');
			const created = largeBody(run1);
			const replaced = largeBody(run2);
			const raw = (value: unknown): Buffer => Buffer.from(JSON.stringify(value), 'utf8');
			const postBody = raw({ title: `M3-S6 ac17 ${run1} Grüße`, parent_id: seed.folder, body: created.body });
			expect(isAscii(postBody)).toBe(false);
			const p = await viaWeb(hs.web, '/api/notes', { method: 'POST', headers: { ...bearer(gw), 'Content-Type': 'application/json' }, body: postBody });
			expectGateway(p, 'POST /api/notes');
			expect(p.status).toBe(200);
			const id = String((JSON.parse(p.text) as { id: string }).id);
			const readBack = (): DirectAnswer => direct(hb, [{ path: `/notes/${id}?fields=id,title,body`, digestField: 'body' }]).responses[0];
			expect(readBack().digest).toEqual({ bytes: created.bytes, lines: created.lines, sha256: created.sha256 });
			const u = await viaWeb(hs.web, `/api/notes/${id}`, { method: 'PUT', headers: { ...bearer(gw), 'Content-Type': 'application/json' }, body: raw({ body: replaced.body }) });
			expect(u.status).toBe(200);
			expect(readBack().digest).toEqual({ bytes: replaced.bytes, lines: replaced.lines, sha256: replaced.sha256 });
			// NEG (L27): the same raw bytes straight to the CLI come back changed.
			const neg = direct(hb, [{ method: 'POST', path: '/notes', headers: { 'Content-Type': 'application/json' }, body: postBody }]).responses[0];
			expect(neg.status).toBe(200);
			const negId = String(directJson(neg).id);
			const negBack = direct(hb, [{ path: `/notes/${negId}?fields=id,body`, digestField: 'body' }]).responses[0];
			expect(negBack.digest?.sha256).not.toBe(created.sha256);
		}, 15 * minute);
	});

	describe('off: a headless container without DATA_API_GATEWAY', () => {
		test('ac11-headless-off GUARD: /api/* on the supervisor\'s :8090 is its own 404, also through the gateway web', async () => {
			const user = await createUser(hs.server);
			scrubbed.push(user.password);
			let h: Headless | undefined;
			try {
				h = startGatewayHeadless(hs, { label: 'off', env: { JOPLIN_SERVER_URL: 'http://web:8089/joplin-server', JOPLIN_USERNAME: user.email }, password: user.password, master: null, gateway: gw });
				const url = `http://${hs.back.prefix}.${hosts.headless}:8090`;
				await waitFor('the supervisor endpoint of the gateway-off container', async () => (backClient(hs, [{ url: `${url}/healthz` }])[0].status > 0 ? true : undefined), { timeoutMs: 5 * minute, intervalMs: 2_000 });
				const direct404 = backClient(hs, [{ url: `${url}/api/ping`, headers: bearer(gw) }, { url: `${url}/api/notes?token=${gw.value}` }]);
				expect(direct404.map(r => [r.status, r.body])).toEqual([[404, '{"error":"not found"}'], [404, '{"error":"not found"}']]);
				const through = await viaWeb(hs.web, '/api/ping', { headers: bearer(gw) });
				expect(through.status).toBe(404);
				expect(through.text).not.toContain('JoplinClipperServer');
			} finally {
				stopKeepingLog(hs, h, rawLogs);
			}
		}, 15 * minute);
	});

	describe('a: CYCLE_QUEUE_TIMEOUT=1, a slow sync through the proxy', () => {
		let user: User;
		let h: Headless | undefined;
		let watch: string | undefined;

		beforeAll(async () => {
			user = await createUser(hs.server);
			scrubbed.push(user.password);
			watch = startStatusWatch(hs, 'a');
			h = startGatewayHeadless(hs, { label: 'a', env: envFor(user, { JOPLIN_SERVER_URL: `http://${proxy.ip}:8089/joplin-server`, CYCLE_QUEUE_TIMEOUT: '1', SYNC_INTERVAL: '120' }), password: user.password, master: null, gateway: gw });
			await waitReady(watch, h);
			internalTokens.push(readApiToken(h)); // the first server's token; the test adds the one after its cycle
		}, 30 * minute);

		afterAll(() => {
			stopWatch(hs, watch);
			stopKeepingLog(hs, h, rawLogs);
		}, 5 * minute);

		test('ac11-cycle-503 / ac11-search-503: refused during the cycle and while the index catches up, never reaching the CLI; control 200 = direct', async () => {
			if (!h || !watch) throw new Error('the headless container A did not start');
			const ha = h;
			const w = watch;
			const armedAt = Date.now();
			armSlow(proxy, 25_000);
			const delayed = await waitFor('the slow proxy holding the next sync request', async () => proxyEvents(proxy).find(e => e.action === 'delayed' && e.t >= armedAt), { timeoutMs: 5 * minute, intervalMs: 500 });
			const m = { during: tag(), search: tag(), after: tag() };
			const during = await viaWeb(hs.web, `/api/notes?fields=id,title&nstq${m.during}=1`, { headers: bearer(gw) });
			expectGateway(during, 'GET /api/notes');
			// The request was made while the Data API was down (the watcher's /status around it).
			const down = statusSamples(w).filter(s => s.path === '/status' && s.t >= delayed.t && s.t <= Date.now());
			expect(down.some(s => s.body?.apiUp === false)).toBe(true);
			const n = expectSyncing503(during, /^Notestead is syncing with the Joplin Server; retry in \d+ s$/);
			expect(during.text).toBe(syncingBody(n));
			expect(during.ms).toBeLessThan(5_000);
			expect(during.headers.get('cache-control')).toBe('no-store, no-transform');
			// Right after the cycle: the search is held for the index (A9 §2's 11 s floor) and refused after 1 s.
			const backAt = await waitFor('the Data API back after the slow cycle', async () => statusSamples(w).find(s => s.path === '/status' && s.t > delayed.t && s.body?.apiUp === true)?.t, { timeoutMs: 5 * minute, intervalMs: 200 });
			const search = await viaWeb(hs.web, `/api/search?query=zebracorn&nstq${m.search}=1`, { headers: bearer(gw) });
			expect(Date.now() - backAt).toBeLessThan(11_000);
			expectSyncing503(search, /search index/);
			// Control: once the index is ready, the same request is answered 200 and equals a direct call.
			await waitFor('searchReady after the cycle', async () => (statusSamples(w).some(s => s.path === '/status' && s.t > backAt && s.body?.searchReady === true) ? true : undefined), { timeoutMs: 3 * minute, intervalMs: 500 });
			const after = await viaWeb(hs.web, `/api/notes?fields=id,title&nstq${m.after}=1`, { headers: bearer(gw) });
			expect(after.status).toBe(200);
			const d = direct(ha, [{ path: `/notes?fields=id,title&nstq${m.after}=1` }], { markers: [`nstq${m.during}`, `nstq${m.search}`, `nstq${m.after}`], waitFor: [`nstq${m.after}`] });
			expectSameAsDirect('GET /notes after the cycle', after, d.responses[0]);
			expect(d.clipper).toEqual({ [`nstq${m.during}`]: false, [`nstq${m.search}`]: false, [`nstq${m.after}`]: true });
			internalTokens.push(readApiToken(ha));
		}, 15 * minute);
	});

	describe('c: an E2EE account, the default CYCLE_QUEUE_TIMEOUT, GATEWAY_ALLOW_FILE_URLS=true', () => {
		let user: User;
		let master: Secret;
		let h: Headless | undefined;
		let watch: string | undefined;

		beforeAll(async () => {
			user = await createUser(hs.server);
			master = makeSecret('e2ee_master_password');
			scrubbed.push(user.password, master);
			seedDevice(hs, user, master, 'm3s6-c');
			watch = startStatusWatch(hs, 'c');
			h = startGatewayHeadless(hs, { label: 'c', env: envFor(user, { JOPLIN_SERVER_URL: `http://${proxy.ip}:8089/joplin-server`, SYNC_INTERVAL: '180', GATEWAY_ALLOW_FILE_URLS: 'true' }), password: user.password, master, gateway: gw });
			await waitReady(watch, h);
			internalTokens.push(readApiToken(h)); // the first server's token; the test adds the one after its cycle
		}, 30 * minute);

		afterAll(() => {
			stopWatch(hs, watch);
			stopKeepingLog(hs, h, rawLogs);
		}, 5 * minute);

		test('ac11-cycle-wait / ac11-search: a request during the cycle waits (200 = direct); right after it, search finds the note synced in it and the attachment\'s bytes are read', async () => {
			if (!h || !watch || !stack) throw new Error('the headless container C did not start');
			const hc = h;
			const w = watch;
			const t = tag();
			const word = `m3s6word${randomBytes(6).toString('hex')}`;
			const bytes = attachmentBytes();
			const added = joinDevice(hs, user, master, 'm3s6-c', {
				add: { folder: `M3-S6 C folder ${t}`, notes: [{ title: `M3-S6 C note ${t}`, body: `C body ${t} ${word}` }], tag: { title: `m3s6ctag${t}`, note: `M3-S6 C note ${t}` }, attachment: { note: `M3-S6 C attachment ${t}`, fileName: `m3s6c-${t}.bin`, bytes } },
			}, stack.logsDir).added;
			if (!added) throw new Error('the joining device reported nothing added');
			const noteId = added.notes[0].id;
			// Precondition: not synced yet (else an earlier timer cycle took it, and "synced in the cycle" would not be tested).
			expect(direct(hc, [{ path: `/notes/${noteId}?fields=id` }]).responses[0].status).toBe(404);
			const armedAt = Date.now();
			armSlow(proxy, 25_000);
			const delayed = await waitFor('the slow proxy holding the next sync request', async () => proxyEvents(proxy).find(e => e.action === 'delayed' && e.t >= armedAt), { timeoutMs: 6 * minute, intervalMs: 500 });
			const m = tag();
			const waiting = viaWeb(hs.web, `/api/notes?fields=id,title&order_by=title&nstq${m}=1`, { headers: bearer(gw) });
			await waitFor('the Data API back after the slow cycle', async () => statusSamples(w).find(s => s.path === '/status' && s.t > delayed.t && s.body?.apiUp === true)?.t, { timeoutMs: 5 * minute, intervalMs: 200 });
			// Right after the cycle: one search, and the attachment file.
			const search = await viaWeb(hs.web, `/api/search?query=${word}&fields=id,title`, { headers: bearer(gw) });
			expectGateway(search, 'GET /api/search');
			expect(search.status).toBe(200);
			expect((JSON.parse(search.text) as { items: { id: string }[] }).items.map(i => i.id)).toEqual([noteId]);
			const attachmentNote = await viaWeb(hs.web, `/api/notes/${added.attachmentNote.id}?fields=id,body`, { headers: bearer(gw) });
			expect(attachmentNote.status).toBe(200);
			const rid = /:\/([0-9a-f]{32})/.exec(String((JSON.parse(attachmentNote.text) as { body?: string }).body ?? ''))?.[1];
			expect(rid).toBeDefined();
			const file = await viaWeb(hs.web, `/api/resources/${rid}/file`, { headers: bearer(gw) });
			expect(file.status).toBe(200);
			expect(sha256(file.body)).toBe(sha256(bytes));
			// The request made during the cycle waited and was answered by the new server: equal to a direct call now.
			const waited = await waiting;
			expect(waited.status).toBe(200);
			expect(waited.ms).toBeGreaterThanOrEqual(5_000);
			expectSameAsDirect('GET /notes during the cycle', waited, direct(hc, [{ path: `/notes?fields=id,title&order_by=title&nstq${m}=1` }]).responses[0]);
			internalTokens.push(readApiToken(hc));
		}, 20 * minute);

		test('ac12-neg: with GATEWAY_ALLOW_FILE_URLS=true, POST /api/notes with the fixture file\'s file: URL attaches it (upstream behaviour)', async () => {
			if (!h) throw new Error('the headless container C did not start');
			const hc = h;
			const fixturePath = `/tmp/nst-m3s6-${tag()}.txt`;
			const content = randomBytes(24).toString('hex');
			plantFixtureFile(hc, fixturePath, content);
			const t = tag();
			const r = await viaWeb(hs.web, '/api/notes', { method: 'POST', headers: { ...bearer(gw), 'Content-Type': 'application/json' }, body: JSON.stringify({ title: `M3-S6 neg ${t}`, body: `![x](file://${fixturePath})` }) });
			expectGateway(r, 'POST /api/notes');
			expect(r.status).toBe(200);
			const id = String((JSON.parse(r.text) as { id: string }).id);
			const body = String(directJson(direct(hc, [{ path: `/notes/${id}?fields=id,body` }]).responses[0]).body ?? '');
			const rid = /:\/([0-9a-f]{32})/.exec(body)?.[1];
			expect(rid).toBeDefined();
			const f = direct(hc, [{ path: `/resources/${rid}/file` }]).responses[0];
			expect(f.status).toBe(200);
			expect(f.sha256).toBe(sha256(content));
		}, 10 * minute);
	});

	test('ac13-scan: no log of web or of any headless container holds a token value, and web drops /api and /mcp queries; controls', async () => {
		// A14 §9: web's logs drop the whole query of /api and /mcp. These requests need no headless container (web logs them whatever
		// the upstream answers); the /joplin-server one is the control that M1-AC10's filter (only `token` redacted) is unchanged.
		const marks = { search: `nstsearch${tag()}`, mcp: `nstmcp${tag()}`, keep: `nstkeep${tag()}` };
		const scanWrong = randomBytes(32).toString('hex');
		wrongTokens.push(scanWrong);
		await viaWeb(hs.web, `/api/search?query=${marks.search}&token=${gw.value}`);
		await viaWeb(hs.web, `/mcp?q=${marks.mcp}&token=${gw.value}`);
		await viaWeb(hs.web, `/joplin-server/api/ping?nstkeep=${marks.keep}&token=${scanWrong}`);
		const webLog = await waitFor('web to log the scan\'s requests', async () => {
			const log = containerLogs(hs.web.name);
			return log.includes('/joplin-server/api/ping') && log.includes(marks.keep) ? log : undefined;
		}, { timeoutMs: minute, intervalMs: 500 });
		const logs = new Map<string, string>([[hs.web.name, webLog], ...rawLogs]);
		expect(rawLogs.size).toBeGreaterThanOrEqual(4);
		const needles: Record<string, string> = { gateway: gw.value, searchQuery: marks.search, mcpQuery: marks.mcp };
		for (const [i, v] of internalTokens.entries()) needles[`internal${i}`] = v;
		for (const [i, v] of wrongTokens.entries()) needles[`wrong${i}`] = v;
		expect(internalTokens.length).toBeGreaterThanOrEqual(3);
		const hits: string[] = [];
		for (const [name, text] of logs) {
			for (const [label, value] of Object.entries(needles)) if (text.includes(value)) hits.push(`${label} in ${name}`);
			for (const line of text.split('\n')) if (/token=(?!REDACTED|\[redacted\])[^\s&"'<>\\]+/i.test(line)) hits.push(`unredacted token= in ${name}: ${redact(line).slice(0, 160)}`);
		}
		expect(hits).toEqual([]);
		// No /api or /mcp URI in web's log keeps a `name=value` query.
		expect(webLog.split('\n').filter(l => /\/(?:api|mcp)(?:\/[^\s"?]*)?\?[^\s"]*=/.test(l) && !l.includes('/joplin-server/')).map(l => redact(l).slice(0, 200))).toEqual([]);
		// Controls: the scan sees the requests it should.
		const webLines = webLog.split('\n');
		expect(webLines.some(l => l.includes('/api/search'))).toBe(true);
		expect(webLines.some(l => /"\/mcp\b/.test(l) || l.includes(' /mcp'))).toBe(true);
		expect(webLines.some(l => l.includes('/joplin-server/api/ping') && l.includes(`nstkeep=${marks.keep}`) && l.includes('token=REDACTED'))).toBe(true);
		const bLog = [...rawLogs.entries()].find(([name]) => name.includes('headless-b'))?.[1] ?? '';
		expect(bLog.split('\n').filter(l => l.includes('/nstnosuchroute')).length).toBeGreaterThanOrEqual(1);
	}, 10 * minute);

	test('ac13-variants: web logs no query of /api or /mcp in any case or percent-escaped spelling (r1 C5); control: each path is logged', async () => {
		const variants = [
			'/API/search?query=', '/Api/notes?token=', '/%61pi/notes?%74oken=', '/%41%50%49/search?query=', '/MCP?q=', '/%6Dcp?q=', '//api/search?query=',
			// Dot segments (VERIFY r2): Caddy cleans them before matching, so the /api ones reach the gateway.
			'/./api/search?query=', '/%2e/api/notes?q=', '/x/../api/search?query=', '/x/%2E%2E/API?q=', '/joplin-server/../api/notes?q=', '/x/../mcp?q=',
		];
		const sent = variants.map((v, i) => ({ path: v.slice(0, v.indexOf('?')), target: `${v}nstvariant${i}${tag()}` }));
		const statuses: Record<string, number> = {};
		for (const { path, target } of sent) statuses[path] = (await rawViaWeb(hs.web, target)).status;
		if (stack) writeFileSync(join(stack.logsDir, 'ac13-variants.json'), `${JSON.stringify(statuses, null, '\t')}\n`);
		const marks = sent.map(x => x.target.slice(x.target.lastIndexOf('=') + 1));
		// Control: a /joplin-server request keeps its other parameter (M1-AC10), so the rule is not "drop every query".
		const keep = `nstkeep${tag()}`;
		await rawViaWeb(hs.web, `/joplin-server/api/ping?nstkeep=${keep}`);
		const webLog = await waitFor('web to log every variant and the control', async () => {
			const log = containerLogs(hs.web.name);
			return sent.every(({ path }) => log.includes(`"uri":"${path}`)) && log.includes(`nstkeep=${keep}`) ? log : undefined;
		}, { timeoutMs: minute, intervalMs: 500 });
		// Each leaking line as `<logger> <uri>` (the markers are the only query values sent).
		const where = (l: string): string => {
			try {
				const e = JSON.parse(l) as { logger?: string; request?: { uri?: string } };
				return `${e.logger ?? '?'} ${e.request?.uri ?? '?'}`;
			} catch {
				return redact(l).slice(0, 200);
			}
		};
		expect(webLog.split('\n').filter(l => marks.some(m => l.includes(m))).map(where)).toEqual([]);
	}, 10 * minute);
});

