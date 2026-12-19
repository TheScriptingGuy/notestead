// M3-S4 M3-AC18, ADR-0003 A11 §2 (docs/test-plans/M3-S4.md): only Joplin Server's own error shape is `auth:403` (and so
// `sync-auth`): status 403 and a body that is a JSON object with a string `error` field. Any other 403 is `http:403`, a 401 is
// `http:401`; both are plain failures (A3 backoff, never `degraded`). Each case runs twice: the probe itself (probeSession with
// a scripted fetch), and the real supervisor under fake timers whose target check is that same probe on that same answer, so
// the classification reaches the state machine and the log. A marker planted in the body must appear in no result and no
// log line.
//   sp-403-html          403, text/html page (a front proxy, WAF or Access page) → http:403; never degraded; 1 s, 2 s backoff
//   sp-403-text          403, plain text `Invalid origin` (the server's invalidOrigin refusal) → http:403; the same
//   sp-403-json-noerror  403, JSON `{}` → http:403; the same
//   sp-401               401 → http:401; the same
//   sp-403-json-control  403, JSON `{"error":"Invalid authentication code"}` → auth:403 → degraded sync-auth (control)
import { afterEach, describe, expect, test } from '@jest/globals';
import * as probes from '../../../packages/headless/src/probes.ts';
import { advance, beforeChecks, makeHarness, slackMs } from '../m3-s2/support/harness.ts';
import type { Probe } from '../m3-s2/support/harness.ts';

interface FakeResponse {
	status: number;
	text: () => Promise<string>;
	headers: { get: (name: string) => string | null };
}
type ProbeSession = (serverUrl: string, credentials: { email: string; password: string }, fetchImpl?: (url: string, init: unknown) => Promise<FakeResponse>) => Promise<Probe>;
const probeSession = (probes as unknown as { probeSession: ProbeSession }).probeSession;

const h = makeHarness('m3s4-shape');
const quiet = { SYNC_INTERVAL: '3600', WRITE_DEBOUNCE: '3600' };
const marker = 'nstm3s4BODYMARKER';
const credentials = { email: 'm3s4@example.com', password: 'nstm3s4PWMARKER Δ$x!' };

const answer = (status: number, body: string, contentType: string) => async (): Promise<FakeResponse> => ({
	status,
	text: async () => body,
	headers: { get: (name: string) => (name.toLowerCase() === 'content-type' ? contentType : null) },
});

const cases: { id: string; status: number; body: string; type: string; detail: string }[] = [
	{ id: 'sp-403-html', status: 403, body: `<!doctype html><html><body><h1>403 Forbidden</h1><p>${marker}</p></body></html>`, type: 'text/html', detail: 'http:403' },
	{ id: 'sp-403-text', status: 403, body: `Invalid origin ${marker}`, type: 'text/plain', detail: 'http:403' },
	{ id: 'sp-403-json-noerror', status: 403, body: JSON.stringify({ note: marker }), type: 'application/json', detail: 'http:403' },
	{ id: 'sp-401', status: 401, body: JSON.stringify({ error: `Unauthorized ${marker}` }), type: 'application/json', detail: 'http:401' },
];

describe('ADR-0003 A11 §2: only Joplin Server\'s JSON 403 is auth:403 (fake timers)', () => {
	afterEach(async () => {
		await h.cleanup();
	});

	for (const c of cases) {
		test(`${c.id}: ${c.status} ${c.type} → ${c.detail}; never degraded; the 1 s, 2 s backoff; the body's marker in no log line`, async () => {
			const fetch = answer(c.status, c.body, c.type);
			const direct = await probeSession('http://web:8089/joplin-server', credentials, fetch);
			expect(direct).toEqual({ ok: false, detail: c.detail });
			expect(JSON.stringify(direct).includes(marker)).toBe(false);

			const ctx = await h.boot({ env: quiet, target: phase => (phase === 'before' ? probeSession('http://web:8089/joplin-server', credentials, fetch) : true) });
			const states = new Set<string>();
			for (let i = 0; i < 80; i++) {
				await advance(100);
				states.add(ctx.state());
			}
			expect(states.has('degraded')).toBe(false);
			const hz = await ctx.healthz();
			expect({ state: hz.body.state, reason: hz.body.reason }).toEqual({ state: 'starting', reason: undefined });
			expect(((await ctx.status()).body.lastSync as { error?: unknown } | undefined)?.error).toBe(`target:${c.detail}`);
			const t = beforeChecks(ctx).map(x => x.t);
			expect(t.length).toBeGreaterThanOrEqual(3);
			expect(t[1] - t[0]).toBeLessThanOrEqual(1_000 + slackMs);
			expect(t[2] - t[1]).toBeLessThanOrEqual(2_000 + slackMs);
			expect(ctx.lines.filter(l => l.includes(marker))).toEqual([]);
			expect(ctx.cli.starts('sync')).toEqual([]);
		});
	}

	test('sp-403-json-control: 403 with JSON {"error":"Invalid authentication code"} → auth:403 → degraded sync-auth; the body\'s text in no log line', async () => {
		const fetch = answer(403, JSON.stringify({ error: `Invalid authentication code ${marker}` }), 'application/json');
		expect(await probeSession('http://web:8089/joplin-server', credentials, fetch)).toEqual({ ok: false, detail: 'auth:403' });
		const ctx = await h.boot({ env: quiet, target: phase => (phase === 'before' ? probeSession('http://web:8089/joplin-server', credentials, fetch) : true) });
		await advance(1_000);
		const hz = await ctx.healthz();
		expect({ status: hz.status, state: hz.body.state, reason: hz.body.reason }).toEqual({ status: 503, state: 'degraded', reason: 'sync-auth' });
		expect(ctx.lines.filter(l => l.includes(marker))).toEqual([]);
	});
});
