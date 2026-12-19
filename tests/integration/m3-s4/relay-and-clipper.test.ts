// M3-S4 M3-AC8 in the running supervisor (docs/test-plans/M3-S4.md; ADR-0008 "Data API token"): every line relayed from the CLI
// has its `token=` values redacted; `log-clipper.txt` is truncated at each CLI server start; the previous token is rejected
// after the server is replaced. Real supervisor and CliRunner, the real-process fixture CLI with "echoTokens" (it prints its
// token on stdout and stderr the way upstream's request log does, and appends each request line to <profile>/log-clipper.txt, as
// upstream's ClipperServer does), the default target check against the local stand-in. Real timers.
//   rr01 a requested cycle: T1 works before it (control), T2 ≠ T1 after it, both 32 bytes; T1 now gets 403 (NEG) and T2 200;
//        log-clipper.txt held T1 before the cycle (control: the file is the CLI's) and holds no T1 after it; no supervisor line
//        contains T1, T2 or an unredacted `token=`, while the relayed request lines of `sync` and `server start` (stdout and
//        stderr) are there, redacted (control: the planted lines reached the supervisor).
//   rr02 the same when the server ends on its own and the supervisor restarts it (a crash recovery): the old token gets 403,
//        log-clipper.txt holds none of the old token.
import { afterEach, beforeEach, describe, expect, jest, test } from '@jest/globals';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { waitFor } from '../../support/poll.ts';
import { apiStatus, makeEnv } from './support.ts';
import type { Api, Env } from './support.ts';

jest.setTimeout(90_000);

const tokenBytes = (token: string): number | null => {
	if (/^[0-9a-f]{64}$/i.test(token)) return 32;
	if (/^[A-Za-z0-9_-]{43}$/.test(token)) return Buffer.from(token, 'base64url').length;
	return null;
};
const unredactedToken = /token=(?!\[redacted\])[^\s&"'<>]+/i;

describe('M3-AC8 token rotation, relay redaction and log-clipper.txt (integration, fixture CLI)', () => {
	let env: Env;

	beforeEach(async () => {
		env = await makeEnv('m3s4-relay');
		env.control({ echoTokens: true });
	});

	afterEach(async () => {
		await env.cleanup();
	});

	const clipper = (): string => {
		const file = join(env.profileDir, 'log-clipper.txt');
		return existsSync(file) ? readFileSync(file, 'utf8') : '';
	};
	const serving = async (s: { strategy: { status(): { state: string } } }, what: string): Promise<void> => {
		await waitFor(what, async () => (s.strategy.status().state === 'serving' ? true : undefined), { timeoutMs: 30_000, intervalMs: 50 })
			.catch(error => {
				throw new Error(`${(error as Error).message}; state ${s.strategy.status().state}; log tail:\n${env.lines.slice(-12).join('\n')}`);
			});
	};
	const baseUrlOf = async (s: { strategy: { withApi: <T>(fn: (api: Api) => Promise<T>) => Promise<T> } }): Promise<string> => s.strategy.withApi(async api => api.baseUrl);
	const relayed = (label: string): string[] => env.lines.filter(l => l.includes(`[joplin ${label}] Request: GET`));

	const expectLogClean = (tokens: string[]): void => {
		const log = env.lines.join('\n');
		expect(tokens.map((t, i) => ({ token: i + 1, inLog: log.includes(t) }))).toEqual(tokens.map((_, i) => ({ token: i + 1, inLog: false })));
		expect(env.lines.filter(l => unredactedToken.test(l))).toEqual([]);
	};

	test('rr01 a requested cycle rotates the token: the old one gets 403; log-clipper.txt no longer holds it; relayed lines are redacted', async () => {
		const s = await env.boot();
		await serving(s, 'serving');
		const baseUrl = await baseUrlOf(s);
		const t1 = env.importedToken();
		expect(tokenBytes(t1)).toBe(32);
		expect(await apiStatus(baseUrl, t1)).toBe(200); // control: T1 is the live token
		await waitFor('the request line relayed', async () => (relayed('server start').length >= 2 ? true : undefined), { timeoutMs: 10_000, intervalMs: 20 });
		expect(clipper().includes(t1)).toBe(true); // control: the CLI wrote T1 into log-clipper.txt

		await s.strategy.requestSync('manual');
		await serving(s, 'serving after the cycle');
		const t2 = env.importedToken();
		expect(tokenBytes(t2)).toBe(32);
		expect(t2).not.toBe(t1);
		expect(clipper().includes(t1)).toBe(false); // truncated at the new server's start
		expect(await apiStatus(baseUrl, t1)).toBe(403); // NEG: the previous token is rejected
		expect(await apiStatus(baseUrl, t2)).toBe(200);
		await waitFor('log-clipper.txt has T2', async () => (clipper().includes(t2) ? true : undefined), { timeoutMs: 10_000, intervalMs: 20 });
		await waitFor('the second server\'s request lines relayed', async () => (relayed('server start').length >= 6 ? true : undefined), { timeoutMs: 10_000, intervalMs: 20 });

		// Control: what the fixture printed with the token in it reached the supervisor, from both commands and both streams.
		expect(relayed('sync').length).toBeGreaterThanOrEqual(4); // two syncs × stdout and stderr
		expect(relayed('server start').length).toBeGreaterThanOrEqual(6);
		expectLogClean([t1, t2]);
	});

	test('rr02 the server ends on its own and is restarted (crash recovery): a fresh token; the old one gets 403; log-clipper.txt holds none of it', async () => {
		const s = await env.boot();
		await serving(s, 'serving');
		const baseUrl = await baseUrlOf(s);
		const t1 = env.importedToken();
		expect(await apiStatus(baseUrl, t1)).toBe(200);
		await waitFor('log-clipper.txt has T1', async () => (clipper().includes(t1) ? true : undefined), { timeoutMs: 10_000, intervalMs: 20 });
		writeFileSync(join(env.profileDir, 'server-exit-now'), '');
		await waitFor('a new token after the restart', async () => (env.importedToken() !== t1 ? true : undefined), { timeoutMs: 30_000, intervalMs: 50 });
		await serving(s, 'serving after the restart');
		const t2 = env.importedToken();
		expect(tokenBytes(t2)).toBe(32);
		expect(clipper().includes(t1)).toBe(false);
		expect(await apiStatus(baseUrl, t1)).toBe(403);
		expect(await apiStatus(baseUrl, t2)).toBe(200);
		expectLogClean([t1, t2]);
	});
});
