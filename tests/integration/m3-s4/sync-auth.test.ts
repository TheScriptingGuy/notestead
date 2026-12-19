// M3-S4 M3-AC18 in the running supervisor (docs/test-plans/M3-S4.md; ADR-0003 A2, A4): the default target check (ping, then
// `POST /api/sessions`) against a local stand-in that answers the session request with the real server's 403 for a wrong
// password. Real supervisor, CliRunner and fixture CLI; real timers. The 60 s cadence and the recovery are measured under fake
// timers (tests/unit/m3-s4/sync-auth.test.ts) and against the real server (tests/contract/m3-s4/sync-auth.test.ts).
//   ai01 403 → /healthz 503 {"state":"degraded","reason":"sync-auth"} within 5 s of the session request; /status lastSync.error
//        target:auth:403; no `sync` child; no second session request for 10 s (the crash backoff would make three more:
//        1 s, 2 s, 4 s); no exit; neither the password nor the session id in any log line (control: the password was sent).
//   ai02 NEG the probe passes and `sync` reports "Last error: Error: Invalid email or password": never degraded, no reason,
//        lastSync.error verdict:last-error, the next attempt after the 1 s backoff (a second session request within 5 s).
//   ai04 NEG (ADR-0003 A11 §2) a front proxy's HTML 403 (`proxy-403`) is http:403, a plain failure: never degraded, no reason,
//        attempts back off 1 s, 2 s, 4 s; the page's marker in no log line. Control: `forbidden` (the server's JSON 403) is ai01.
//   ai03 NEG a 429 with Retry-After 2, and a reset: failures, never degraded or sync-auth; labels target:rate-limited:2 and
//        target:unreachable:<code>.
import { afterEach, beforeEach, describe, expect, jest, test } from '@jest/globals';
import { holdsFor, waitFor } from '../../support/poll.ts';
import { email, makeEnv, password, proxyMarker } from './support.ts';
import type { Env } from './support.ts';

jest.setTimeout(90_000);

describe('M3-AC18 sync-auth from the session probe\'s 403 (integration, default target check)', () => {
	let env: Env;

	beforeEach(async () => {
		env = await makeEnv('m3s4-auth');
	});

	afterEach(async () => {
		await env.cleanup();
	});

	const lastError = async (): Promise<unknown> => ((await env.getJson('/status')).body.lastSync as { error?: unknown } | undefined)?.error;
	const expectNoSecretLogged = (): void => {
		const log = env.lines.join('\n');
		expect({ password: log.includes('PWMARKER'), session: log.includes('SESSIONIDMARKER') }).toEqual({ password: false, session: false });
	};

	test('ai01 a 403 from the session probe → degraded sync-auth (503) within 5 s; target:auth:403; no sync; no second attempt for 10 s; nothing secret logged', async () => {
		env.setMode('forbidden');
		await env.boot();
		await waitFor('the first session request', async () => (env.posts.length >= 1 ? true : undefined), { timeoutMs: 15_000, intervalMs: 20 });
		const first = env.posts[0].t;
		expect(JSON.parse(env.posts[0].body)).toEqual({ email, password }); // control: the marker travelled
		const degraded = await waitFor('/healthz 503 degraded sync-auth', async () => {
			const hz = await env.getJson('/healthz');
			return hz.status === 503 && hz.body.state === 'degraded' && hz.body.reason === 'sync-auth' ? Date.now() : undefined;
		}, { timeoutMs: 5_000, intervalMs: 50 }).catch(async error => {
			const hz = await env.getJson('/healthz');
			throw new Error(`${(error as Error).message}; /healthz ${hz.status} ${JSON.stringify(hz.body)}; session requests ${env.posts.length}; log tail:\n${env.lines.slice(-8).join('\n')}`);
		});
		expect(degraded - first).toBeLessThanOrEqual(5_000);
		expect(await lastError()).toBe('target:auth:403');
		await holdsFor('one session request per 60 s', async () => (env.posts.length > 1 ? `a second session request ${env.posts[1].t - first} ms after the first` : undefined),
			{ windowMs: first + 10_000 - Date.now(), intervalMs: 100 });
		expect(env.syncStarts()).toBe(0);
		expect(env.exits).toEqual([]);
		expectNoSecretLogged();
	});

	test('ai02 NEG the probe passes and sync prints "Last error: Error: Invalid email or password": never degraded, verdict:last-error, retried after the 1 s backoff', async () => {
		env.control({ sync: 'auth-error' });
		const s = await env.boot();
		await waitFor('two session requests', async () => (env.posts.length >= 2 ? true : undefined), { timeoutMs: 5_000, intervalMs: 20 });
		expect(env.posts[1].t - env.posts[0].t).toBeLessThan(3_000);
		expect(env.syncStarts()).toBeGreaterThanOrEqual(1);
		expect(s.strategy.status().state).not.toBe('degraded');
		const hz = await env.getJson('/healthz');
		expect({ status: hz.status, state: hz.body.state, reason: hz.body.reason }).toEqual({ status: 503, state: 'starting', reason: undefined });
		expect(await lastError()).toBe('verdict:last-error');
	});

	test('ai03 NEG a 429 (Retry-After 2) and a reset are failures, never sync-auth: never degraded; labels target:rate-limited:2 and target:unreachable:<code>', async () => {
		env.setMode('limited', 2);
		const s = await env.boot();
		await waitFor('two session requests', async () => (env.posts.length >= 2 ? true : undefined), { timeoutMs: 10_000, intervalMs: 20 });
		expect(env.posts[1].t - env.posts[0].t).toBeGreaterThanOrEqual(2_000);
		expect(await lastError()).toBe('target:rate-limited:2');
		expect(s.strategy.status().state).not.toBe('degraded');
		expect((await env.getJson('/healthz')).body.reason).toBeUndefined();
		env.setMode('reset');
		const n = env.posts.length;
		await waitFor('two more session requests (reset)', async () => (env.posts.length >= n + 2 ? true : undefined), { timeoutMs: 15_000, intervalMs: 20 });
		expect(String(await lastError())).toMatch(/^target:unreachable:[A-Za-z0-9_.-]+$/);
		expect(s.strategy.status().state).not.toBe('degraded');
		expect((await env.getJson('/healthz')).body.reason).toBeUndefined();
		expect(env.syncStarts()).toBe(0);
	});

	test('ai04 NEG a front proxy\'s HTML 403 is http:403: never degraded, the 1, 2, 4 s backoff, the page in no log line (control: ai01, the JSON 403)', async () => {
		env.setMode('proxy-403');
		const s = await env.boot();
		const states = new Set<string>();
		await waitFor('four session requests', async () => {
			states.add(s.strategy.status().state);
			return env.posts.length >= 4 ? true : undefined;
		}, { timeoutMs: 15_000, intervalMs: 20 });
		const gaps = env.posts.slice(1, 4).map((p, i) => p.t - env.posts[i].t);
		expect(gaps.every(g => g < 6_000)).toBe(true);
		expect(states.has('degraded')).toBe(false);
		const hz = await env.getJson('/healthz');
		expect({ status: hz.status, state: hz.body.state, reason: hz.body.reason }).toEqual({ status: 503, state: 'starting', reason: undefined });
		expect(await lastError()).toBe('target:http:403');
		expect(env.lines.filter(l => l.includes(proxyMarker))).toEqual([]);
		expect(env.syncStarts()).toBe(0);
	});
});
