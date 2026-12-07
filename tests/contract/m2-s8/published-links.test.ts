// M2-AC14 and its NEG at the contract layer (docs/test-plans/M2-S8.md D5), against a real throwaway joplin/server (JOPLIN_IS_TESTING=1)
// behind the `web` image under test, over real HTTP:
//   M2-AC14-C01  /joplin-server/shares/<id> redirects (302) to <JOPLIN_SERVER_PUBLIC_URL>/shares/<id> for every accepted form of the
//                variable (plain, trailing slash, a path), for GET and HEAD, a real and a made-up id, with Cache-Control no-store, no-transform
//   M2-AC14-C02  the app origin never returns the published note for any spelling of the path (raw requests, no redirect following)
//   M2-AC14-C03  the committed negative control of C02's detector: a web whose Caddyfile serves the share through the server proxy
//                (rule 6 replaced) does return the note, and the detector reports it
import { randomBytes, randomUUID } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseAccessRequests } from '../support/accessRequests.ts';
import { cacheDirectives, headerValue, request } from '../support/http.ts';
import type { HttpResponse } from '../support/http.ts';
import { containerLogs, createStack, repoRoot, teardownStack, waitFor, webImageInfo } from '../support/podman.ts';
import type { Stack } from '../support/podman.ts';
import { direct, publicUrl, startJoplinServer, startWeb, user1, webEnvFor } from '../support/services.ts';
import type { JoplinServer, Web } from '../support/services.ts';

// A note item in Joplin's sync format (as M1-AC10 C6 uploads it), so the server can share it.
const noteItem = (id: string, title: string, body: string): string => [
	title, '', body, '',
	`id: ${id}`, 'parent_id: ', 'created_time: 2026-12-06T00:00:00.000Z', 'updated_time: 2026-12-06T00:00:00.000Z',
	'is_conflict: 0', 'latitude: 0.00000000', 'longitude: 0.00000000', 'altitude: 0.0000', 'author: ', 'source_url: ',
	'is_todo: 0', 'todo_due: 0', 'todo_completed: 0', 'source: joplin', 'source_application: net.cozic.joplin-desktop',
	'application_data: ', 'order: 0', 'user_created_time: 2026-12-06T00:00:00.000Z', 'user_updated_time: 2026-12-06T00:00:00.000Z',
	'encryption_cipher_text: ', 'encryption_applied: 0', 'markup_language: 1', 'is_shared: 0', 'share_id: ',
	'conflict_original_id: ', 'master_key_id: ', 'user_data: ', 'deleted_time: 0', 'type_: 1',
].join('\n');

// The rule-6 line of deploy/web/Caddyfile that C03's mutant replaces.
const redirLine = 'redir {$JOPLIN_SERVER_PUBLIC_URL}/shares/{re.share.1} 302';

interface Published {
	noteId: string;
	shareId: string;
	marker: string;
	title: string;
	session: string;
}

// D5's invariant for one answer of the app origin: no part of the published note in the body, and no 200 unless the variant is the server's
// own API route (whose JSON is share metadata). Returns the violations, empty when the answer is safe.
const leaks = (res: HttpResponse, pub: Published, opts: { apiMetadata?: boolean } = {}): string[] => {
	const found: string[] = [];
	if (res.text.includes(pub.marker)) found.push('the body contains the note marker');
	if (res.text.includes(pub.title)) found.push('the body contains the note title');
	if (res.status === 200 && !opts.apiMetadata) found.push('status 200 on a path that must redirect or be 404');
	return found;
};

const alnum32 = (): string => randomBytes(24).toString('base64').replace(/[^A-Za-z0-9]/g, '').padEnd(32, 'x').slice(0, 32);

describe('M2-S8 published-note links through the web proxy (M2-AC14, ADR-0002 rule 6)', () => {
	let stack: Stack | undefined;
	let server: JoplinServer;
	let web: Web;
	let webSlash: Web;
	let webSubPath: Web;
	let mutant: Web;
	let pub: Published;

	const login = async (port: number): Promise<string> => {
		const res = await request({ port, path: '/joplin-server/api/sessions', method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(user1) });
		expect(res.status).toBe(200);
		return (JSON.parse(res.text) as { id: string }).id;
	};

	beforeAll(async () => {
		webImageInfo(); // fail fast, before any container starts
		stack = createStack('m2s8', 'm2-s8');
		server = await startJoplinServer(stack, { role: 'server', host: 30, testing: true });
		web = await startWeb(stack, { role: 'web', host: 20, env: webEnvFor(server.url) });
		webSlash = await startWeb(stack, { role: 'web-slash', host: 21, env: webEnvFor(server.url, { JOPLIN_SERVER_PUBLIC_URL: `${publicUrl}/` }) });
		webSubPath = await startWeb(stack, { role: 'web-subpath', host: 22, env: webEnvFor(server.url, { JOPLIN_SERVER_PUBLIC_URL: `${publicUrl}/joplin/` }) });
		// C03's mutant: the image's own Caddyfile with rule 6's redirect replaced by the server proxy. Exactly one replacement, so a drift
		// of deploy/web/Caddyfile fails here, loudly, instead of leaving a mutant that equals the original.
		const original = readFileSync(join(repoRoot, 'deploy', 'web', 'Caddyfile'), 'utf8');
		const occurrences = original.split(redirLine).length - 1;
		if (occurrences !== 1) throw new Error(`deploy/web/Caddyfile has ${occurrences} occurrences of the rule 6 line \`${redirLine}\`; C03's mutant needs exactly one`);
		const mutantFile = join(stack.logsDir, 'Caddyfile.mutant');
		writeFileSync(mutantFile, original.replace(redirLine, 'import joplin_server_proxy'));
		mutant = await startWeb(stack, { role: 'web-mutant', host: 23, env: webEnvFor(server.url), caddyfile: mutantFile });
		// The published note, made as M1-AC10 C6 makes it: the item through the proxy, then a share through the proxy.
		const session = await login(web.port);
		const noteId = randomUUID().replace(/-/g, '');
		const marker = `M2-S8 published marker ${randomUUID()}`;
		const title = `M2-S8 published title ${randomUUID()}`;
		const put = await request({ port: web.port, path: `/joplin-server/api/items/root:/${noteId}.md:/content`, method: 'PUT',
			headers: { 'X-API-AUTH': session, 'Content-Type': 'application/octet-stream' }, body: noteItem(noteId, title, marker) });
		expect(put.status).toBe(200);
		const share = await request({ port: web.port, path: '/joplin-server/api/shares', method: 'POST',
			headers: { 'X-API-AUTH': session, 'Content-Type': 'application/json' }, body: JSON.stringify({ note_id: noteId }) });
		expect(share.status).toBe(200);
		pub = { noteId, shareId: (JSON.parse(share.text) as { id: string }).id, marker, title, session };
	}, 900_000);

	afterAll(() => teardownStack(stack));

	it('m2-ac14-c01: /joplin-server/shares/<id> is a 302 to <JOPLIN_SERVER_PUBLIC_URL>/shares/<id> for every accepted form of the variable, GET and HEAD, a real and a made-up id', async () => {
		// Positive control: the target of the default row is the real published note, rendered by the server itself.
		const rendered = await direct(server, `/shares/${pub.shareId}`);
		expect(rendered.status).toBe(200);
		expect(rendered.text).toContain(pub.marker);
		const madeUp = alnum32();
		const rows: { label: string; web: Web; base: string }[] = [
			{ label: 'default', web, base: 'https://joplin.example.test' },
			{ label: 'trailing slash', web: webSlash, base: 'https://joplin.example.test' },
			{ label: 'sub-path', web: webSubPath, base: 'https://joplin.example.test/joplin' },
		];
		const observed: unknown[] = [];
		for (const row of rows) {
			for (const [which, id] of [['real', pub.shareId], ['made-up', madeUp]] as const) {
				for (const method of ['GET', 'HEAD']) {
					const res = await request({ port: row.web.port, path: `/joplin-server/shares/${id}`, method });
					const directives = cacheDirectives(headerValue(res.headers, 'cache-control'));
					observed.push({ row: row.label, id: which, method, status: res.status, location: headerValue(res.headers, 'location') });
					expect({ row: row.label, id: which, method, status: res.status, location: headerValue(res.headers, 'location') })
						.toEqual({ row: row.label, id: which, method, status: 302, location: `${row.base}/shares/${id}` });
					expect({ row: row.label, id: which, method, noStore: directives.has('no-store'), noTransform: directives.has('no-transform') })
						.toEqual({ row: row.label, id: which, method, noStore: true, noTransform: true });
				}
			}
		}
		writeFileSync(join((stack as Stack).logsDir, 'c01-redirects.json'), `${JSON.stringify(observed, null, 2)}\n`);
	});

	interface Variant {
		name: string;
		path: string;
		method?: string;
		// default: the public listener of the default web
		on?: 'public' | 'internal';
		// the server's own API route: sent with the user's session; 200 JSON metadata is its allowed answer
		apiMetadata?: boolean;
		// the canonical GET and HEAD are pinned to 302 with the exact Location
		pinnedRedirect?: boolean;
	}

	const variants = (id: string, noteId: string): Variant[] => [
		{ name: 'canonical GET', path: `/joplin-server/shares/${id}`, pinnedRedirect: true },
		{ name: 'canonical HEAD', path: `/joplin-server/shares/${id}`, method: 'HEAD', pinnedRedirect: true },
		{ name: 'query ?note_id=<noteId>', path: `/joplin-server/shares/${id}?note_id=${noteId}` },
		{ name: 'trailing slash', path: `/joplin-server/shares/${id}/` },
		{ name: '.html suffix', path: `/joplin-server/shares/${id}.html` },
		{ name: 'upper-case SHARES', path: `/joplin-server/SHARES/${id}` },
		{ name: 'double slash after the prefix', path: `/joplin-server//shares/${id}` },
		{ name: 'dot segment', path: `/joplin-server/./shares/${id}` },
		{ name: 'api dot-dot segment', path: `/joplin-server/api/../shares/${id}` },
		{ name: 'api encoded dot-dot segment', path: `/joplin-server/api/%2e%2e/shares/${id}` },
		{ name: 'api dot-dot with encoded slash', path: `/joplin-server/api/..%2fshares/${id}` },
		{ name: 'percent-encoded s in shares', path: `/joplin-server/%73hares/${id}` },
		{ name: 'server API /api/shares/<id>', path: `/joplin-server/api/shares/${id}`, apiMetadata: true },
		{ name: 'the id without the prefix (static root)', path: `/shares/${id}` },
		{ name: 'canonical path on the internal listener :8089', path: `/joplin-server/shares/${id}`, on: 'internal' },
	];

	it('m2-ac14-c02 NEG: the app origin never returns the published note, whatever the spelling of the path', async () => {
		const rows: Record<string, unknown>[] = [];
		const violations: string[] = [];
		const statusProblems: string[] = [];
		const sweepStart = Date.now();
		for (const v of variants(pub.shareId, pub.noteId)) {
			// S4 sensitivity edit (never committed) replaces `web` by `mutant` on the next line for the canonical variant.
			const target = web;
			const port = v.on === 'internal' ? target.internalPort : target.port;
			const res = await request({ port, path: v.path, method: v.method, headers: v.apiMetadata ? { 'X-API-AUTH': pub.session } : {} });
			const location = headerValue(res.headers, 'location');
			rows.push({ variant: v.name, method: v.method ?? 'GET', path: v.path, status: res.status, location, contentType: headerValue(res.headers, 'content-type'), bodyLength: res.body.length });
			const found = leaks(res, pub, { apiMetadata: v.apiMetadata });
			if (found.length > 0) violations.push(`${v.name}: ${found.join('; ')}`);
			const redirectOk = res.status === 302 && location === `${publicUrl}/shares/${pub.shareId}`;
			if (v.pinnedRedirect) {
				if (!redirectOk) statusProblems.push(`${v.name}: pinned to 302 with Location ${publicUrl}/shares/${pub.shareId}, got ${res.status} ${location ?? '(no Location)'}`);
			} else if (v.apiMetadata) {
				if (![200, 401, 403, 404].includes(res.status)) statusProblems.push(`${v.name}: expected 200, 401, 403 or 404, got ${res.status}`);
			} else if (!redirectOk && res.status !== 404) {
				statusProblems.push(`${v.name}: expected the 302 to the public URL or 404, got ${res.status} ${location ?? '(no Location)'}`);
			}
		}
		writeFileSync(join((stack as Stack).logsDir, 'c02-statuses.json'), `${JSON.stringify(rows, null, 2)}\n`);
		// Node sent every path verbatim: the web container's access log holds each variant's exact request line (method and raw URI,
		// query included). Both listeners log, so the canonical GET path appears twice: the log must hold at least as many matching
		// entries as there are variants with that (method, uri) pair.
		const all = variants(pub.shareId, pub.noteId);
		const key = (method: string, uri: string): string => `${method} ${uri}`;
		const wanted = new Map<string, number>();
		for (const v of all) wanted.set(key(v.method ?? 'GET', v.path), (wanted.get(key(v.method ?? 'GET', v.path)) ?? 0) + 1);
		const missingIn = (text: string): string[] => {
			const seen = new Map<string, number>();
			for (const e of parseAccessRequests(text)) if (e.ts >= sweepStart - 1_000) seen.set(key(e.method, e.uri), (seen.get(key(e.method, e.uri)) ?? 0) + 1);
			return all.filter(v => (seen.get(key(v.method ?? 'GET', v.path)) ?? 0) < (wanted.get(key(v.method ?? 'GET', v.path)) ?? 0)).map(v => v.name);
		};
		await waitFor('the access log to hold every variant', async () => {
			const missing = missingIn(containerLogs(web.name));
			if (missing.length > 0) throw new Error(`not in the access log: ${missing.join(', ')}`);
			return true;
		}, { timeoutMs: 30_000 });
		// every raw request reached the web container as sent (not normalised by Node)
		expect({ notInAccessLog: missingIn(containerLogs(web.name)) }).toEqual({ notInAccessLog: [] });
		// the body never contains the marker or the title, and no 200 outside the API route
		expect({ violations }).toEqual({ violations: [] });
		// the status table (c02-statuses.json): the canonical rows are pinned, every other spelling is the redirect or 404
		expect({ statusProblems }).toEqual({ statusProblems: [] });
	});

	it('m2-ac14-c03 NEG control: a web whose Caddyfile serves the share through the proxy returns the note on the canonical path, and the detector reports it', async () => {
		const res = await request({ port: mutant.port, path: `/joplin-server/shares/${pub.shareId}` });
		expect(res.status).toBe(200);
		expect(res.text).toContain(pub.marker);
		const found = leaks(res, pub);
		// C02's detector reports the leak
		expect(found.length).toBeGreaterThan(0);
		expect(found.join('; ')).toContain('the body contains the note marker');
	});
});
