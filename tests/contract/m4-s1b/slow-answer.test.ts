// M4-S1b VERIFY addition (docs/test-plans/M4-S1b.md §read_body_idle; ADR-0003 A21, A6 §4, A14 §1; ADR-0004 R-M4 §6): web keeps waiting for
// a slow answer on every proxied API route. The gap: Caddy 2.11's default `read_body_idle` (1 min) cut a proxied request at 60 s
// (the SE's finding, fixed in 683d086 with `read_body_idle 150s`). A gateway call queued behind a sync cycle may wait up to
// CYCLE_QUEUE_TIMEOUT (90 s at most) before it runs, and M3's gateway rows never held a call past 60 s (ac11-cycle-wait asserts >= 5 s).
// Topology: two `web` containers of the image under test, both with DATA_API_GATEWAY=true and MCP_ENABLED=true, on a network of
// their own where `headless:8090` is the upstream recorder (tests/fixtures/m4-s1b/upstream-recorder.mjs), which answers after
// X-Nst-Delay-S seconds. Clients at the LAN peer.
//   web       the image's own Caddyfile
//   web-neg   the same image with the same Caddyfile minus its `timeouts { read_body_idle … }` block (Caddy's defaults)
//   sa-static   the image's Caddyfile has the block with read_body_idle >= 120 s (ADR-0003 A21), and removing it changes the file (so
//               the NEG differs by that block only).
//   sa-gateway  through web, at the same time: GET /api/notes, POST /api/notes (a JSON body), PUT /api/notes/:id, and POST /mcp, each
//               answered after 95 s (more than CYCLE_QUEUE_TIMEOUT's 90 s ceiling) → 200 after at least 95 s, and the recorder saw
//               each request once with its method and path.
//   sa-neg      NEG through web-neg, the same four at the same time: POST and PUT /api/* and POST /mcp (each with a body) → 499 between
//               55 and 80 s (Caddy's body-idle abort); the bodyless GET → 200 after 95 s (not cut: the abort needs an unread body).
import { afterAll, beforeAll, describe, expect, test } from '@jest/globals';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { createStack, repoRoot, teardownStack } from '../support/podman.ts';
import type { Stack } from '../support/podman.ts';
import { startWeb, webEnvFor } from '../support/services.ts';
import type { Web } from '../support/services.ts';
import { removeDir, tempDir } from '../m3-s6/support.ts';
import { clientAt, connectToRecorder, initializeParams, lanPeer, mcpHeaders, removeRecorderNet, rpc, startRecorder, urlOf } from './support.ts';
import type { HttpResult, Recorder, Step } from './support.ts';

const minute = 60_000;
const delayS = 95;
const caddyfile = join(repoRoot, 'deploy', 'web', 'Caddyfile');
const timeoutsBlock = /\n[ \t]*timeouts \{\n[ \t]*read_body_idle [^\n]+\n[ \t]*\}/;

describe('M4-S1b web waits for a slow answer on /api and /mcp (read_body_idle; contract)', () => {
	let stack: Stack | undefined;
	let rec: Recorder | undefined;
	let dir: string | undefined;
	let web: Web;
	let webNeg: Web;
	const token = randomBytes(32).toString('hex');

	beforeAll(async () => {
		stack = createStack('m4s1bslow', 'm4-s1b');
		dir = tempDir();
		const original = readFileSync(caddyfile, 'utf8');
		const negFile = join(dir, 'Caddyfile');
		writeFileSync(negFile, original.replace(timeoutsBlock, ''));
		rec = await startRecorder(stack);
		const env = webEnvFor('http://joplin-server.invalid:22300', { DATA_API_GATEWAY: 'true', MCP_ENABLED: 'true' });
		web = await startWeb(stack, { role: 'web', host: 20, env });
		webNeg = await startWeb(stack, { role: 'web-neg', host: 21, env, caddyfile: negFile });
		connectToRecorder(web, rec, 20);
		connectToRecorder(webNeg, rec, 21);
	}, 30 * minute);

	afterAll(() => {
		teardownStack(stack);
		removeRecorderNet(rec);
		removeDir(dir);
	}, 5 * minute);

	const slow = (target: Web): Step[] => {
		const delay = { 'X-Nst-Delay-S': String(delayS) };
		const api = (method: string, path: string, body?: string): Step => ({
			op: 'http', method, url: urlOf(target, path), body, timeoutMs: (delayS + 60) * 1000,
			headers: { Authorization: `Bearer ${token}`, ...delay, ...(body ? { 'Content-Type': 'application/json' } : {}) },
		});
		return [
			api('GET', '/api/notes?fields=id'),
			api('POST', '/api/notes', JSON.stringify({ title: 'slow answer' })),
			api('PUT', '/api/notes/0123456789abcdef0123456789abcdef', JSON.stringify({ title: 'slow answer again' })),
			{ op: 'http', method: 'POST', url: urlOf(target, '/mcp'), body: rpc('initialize', initializeParams), headers: mcpHeaders(token, delay), timeoutMs: (delayS + 60) * 1000 },
		];
	};
	const together = (target: Web): HttpResult[] => {
		if (!stack) throw new Error('no stack');
		const [all] = clientAt(stack, lanPeer, [{ op: 'all', steps: slow(target) } as unknown as Step], 10 * minute) as unknown as HttpResult[][];
		return all;
	};
	const ids = ['GET /api/notes', 'POST /api/notes', 'PUT /api/notes/:id', 'POST /mcp'];

	test('sa-static: the image\'s Caddyfile sets read_body_idle >= 120 s in a timeouts block (A21); the NEG file differs by that block only', () => {
		const original = readFileSync(caddyfile, 'utf8');
		const match = timeoutsBlock.exec(original);
		// ADR-0003 A21: a timeout on the web→headless path that can expire while a request waits for its answer is at least 120 s.
		const value = /read_body_idle (\d+)(s|m)\b/.exec(match?.[0] ?? '');
		const seconds = value ? Number(value[1]) * (value[2] === 'm' ? 60 : 1) : 0;
		expect({ found: Boolean(match), atLeast120s: seconds >= 120 }).toEqual({ found: true, atLeast120s: true });
		expect(original.replace(timeoutsBlock, '')).not.toEqual(original);
	});

	test('sa-gateway: GET, POST and PUT /api/* and POST /mcp answered after 95 s arrive through web (200, >= 95 s); the recorder saw each', () => {
		const r = together(web);
		expect(ids.map((id, i) => ({ id, status: r[i].status, error: r[i].error, slow: (r[i].elapsedMs ?? 0) >= delayS * 1000 })))
			.toEqual(ids.map(id => ({ id, status: 200, error: undefined, slow: true })));
		const seen = r.map(x => JSON.parse(x.body ?? '{}') as { method?: string; url?: string });
		expect(seen.map(x => `${x.method} ${x.url}`)).toEqual(['GET /api/notes?fields=id', 'POST /api/notes', 'PUT /api/notes/0123456789abcdef0123456789abcdef', 'POST /mcp']);
	}, 10 * minute);

	test('sa-neg: NEG without the timeouts block, every request with a body gets 499 at about 60 s; a bodyless GET is not cut', () => {
		const r = together(webNeg);
		const row = (i: number): Record<string, unknown> => ({ id: ids[i], status: r[i].status, elapsedS: Math.round((r[i].elapsedMs ?? 0) / 1000) });
		// Recorded for the plan (what Caddy's defaults do to each request).
		process.stdout.write(`sa-neg observed: ${JSON.stringify(ids.map((_, i) => row(i)))}\n`);
		// Caddy's body-idle abort: a request with a body is answered 499 at about 60 s; a GET without a body is not cut (it gets the
		// upstream's 200 after 95 s). Recorded on arm64, 2026-12-24 (the plan's read_body_idle section).
		const shape = (i: number): Record<string, unknown> => {
			const ms = r[i].elapsedMs ?? 0;
			return { id: ids[i], status: r[i].status, window: ms >= 95_000 ? '>=95s' : ms >= 55_000 && ms <= 80_000 ? '55-80s' : `${Math.round(ms / 1000)}s` };
		};
		expect(ids.map((_, i) => shape(i))).toEqual([
			{ id: 'GET /api/notes', status: 200, window: '>=95s' },
			{ id: 'POST /api/notes', status: 499, window: '55-80s' },
			{ id: 'PUT /api/notes/:id', status: 499, window: '55-80s' },
			{ id: 'POST /mcp', status: 499, window: '55-80s' },
		]);
	}, 10 * minute);
});
