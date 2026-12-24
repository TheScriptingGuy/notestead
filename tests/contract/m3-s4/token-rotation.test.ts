// M3-S4 contract suite, M3-AC8 (docs/test-plans/M3-S4.md; ADR-0008 "Data API token"): every CLI start uses a fresh random
// api.token of 32 bytes; log-clipper.txt (where the pinned CLI writes every request URL, token included, S3 evidence 10) is
// truncated at each start; the previous token is rejected (403) by the real CLI after a restart; the supervisor's output holds no
// token. A throwaway joplin/server at the pin behind `web`, an account without E2EE (no master secret, ADR-0003 A9 §5), so no
// device seeding is needed. Tokens are read from the profile's settings.json and kept in the test's memory only.
//   ac8-restart  the headless container (podman restart: a new supervisor on the same profile volume): T1 answers 200 and is in
//                log-clipper.txt before (controls); after the restart T2 ≠ T1, both 32 bytes; log-clipper.txt holds no T1 before
//                any request of ours (our T1 request is logged by the CLI too, so it is checked before it); T1 → 403 (NEG),
//                T2 → 200, and log-clipper.txt then holds T2 (control); the container's
//                stdout/stderr holds neither token and no unredacted `token=`.
//   ac8-cycle    the in-process supervisor with the real pinned CLI (the M3-S3 harness): a requested stop-the-world cycle rotates
//                the token the same way (T1 → 403 after it, T2 → 200, log-clipper.txt truncated), and no supervisor line holds
//                either token or an unredacted `token=`.
import { afterAll, beforeAll, describe, expect, test } from '@jest/globals';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
	createBack, createUser, headlessImage, healthLines, isReadyLine, removeBack, startHeadless, startObserver, startStack, stopContainer,
	stopHeadless, waitForReady,
} from '../support/headless.ts';
import type { Back, Headless, HeadlessStack, Secret } from '../support/headless.ts';
import { createStack, exitedWith, podman, teardownStack, waitFor } from '../support/podman.ts';
import type { Stack } from '../support/podman.ts';
import { bootSupervisor, stopSupervisor } from '../m3-s3/support.ts';
import type { Running } from '../m3-s3/support.ts';
import { mountArgs, readApiToken, tokenBytes, tokenCheck, unredactedToken } from './support.ts';
import { registerDataApiToken } from '../../support/dataApiTokens.ts';

describe('M3-S4 M3-AC8 token rotation and log-clipper.txt', () => {
	let stack: Stack | undefined;
	let back: Back | undefined;
	let hs: HeadlessStack;
	const running: { r: Running; secrets: Secret[] }[] = [];
	const logsDir = (): string => join(stack?.logsDir ?? '/tmp', 'm3-s4');

	beforeAll(async () => {
		stack = createStack('m3s4tok', 'm3-s4');
		back = createBack(stack);
		hs = await startStack(stack, back);
		try {
			headlessImage();
		} catch {
			// re-thrown by each test that starts the image
		}
	}, 60 * 60_000);

	afterAll(async () => {
		for (const { r, secrets } of running) await stopSupervisor(r, logsDir(), secrets);
		teardownStack(stack);
		removeBack(back);
	}, 5 * 60_000);

	test('ac8-restart: after a container restart the token is new (32 bytes), the old one gets 403 from the real CLI, log-clipper.txt no longer holds it, and no log holds either', async () => {
		const user = await createUser(hs.server);
		let observer: string | undefined;
		let h: Headless | undefined;
		try {
			observer = startObserver(hs, 'ac8r');
			h = startHeadless(hs, { label: 'ac8r', env: { JOPLIN_SERVER_URL: 'http://web:8089/joplin-server', JOPLIN_USERNAME: user.email }, password: user.password, master: null, extraArgs: mountArgs });
			await waitForReady(observer, h);
			const t1 = readApiToken(h);
			expect(tokenBytes(t1)).toBe(32);
			const before = tokenCheck(h, [t1]);
			expect({ ping: before.ping, statuses: before.statuses, clipperAfter: before.clipperAfter }).toEqual({ ping: true, statuses: [200], clipperAfter: [true] }); // controls

			const restartedAt = Date.now();
			podman(['restart', '-t', '10', h.name]);
			const obs = observer;
			const name = h.name;
			// Ready again: a ready answer after the first answer since the restart that was not ready (the old run's last ready
			// answers can still arrive just after `restartedAt`).
			await waitFor(`${name} ready again after the restart`, async () => {
				const since = healthLines(obs).filter(l => l.t > restartedAt);
				const down = since.findIndex(l => !isReadyLine(l));
				return down >= 0 && since.slice(down).some(isReadyLine) ? true : undefined;
			}, { timeoutMs: 10 * 60_000, intervalMs: 1_000, failFast: () => exitedWith(name) });
			const t2 = readApiToken(h);
			expect(tokenBytes(t2)).toBe(32);
			expect(t2).not.toBe(t1);
			const after = tokenCheck(h, [t1, t2]);
			expect(after.ping).toBe(true);
			expect(after.clipperBefore).toEqual([false, expect.any(Boolean)]); // T1 gone before any request of ours
			expect(after.statuses).toEqual([403, 200]); // NEG: the previous token is rejected
			// Control: the CLI logs into the truncated file. (Our own T1 request is logged too, so T1 is only checked before it.)
			expect(after.clipperAfter[1]).toBe(true);

			const out = podman(['logs', h.name], { allowFail: true });
			for (const [stream, text] of [['stdout', out.stdout], ['stderr', out.stderr]] as const) {
				expect({ stream, t1: text.includes(t1), t2: text.includes(t2), unredacted: text.split('\n').filter(l => unredactedToken.test(l)).length })
					.toEqual({ stream, t1: false, t2: false, unredacted: 0 });
			}
			expect(out.stdout.match(/Notestead headless for Joplin/g)?.length).toBe(2); // control: both runs' output is there
		} finally {
			stopContainer(hs, observer);
			stopHeadless(hs, h);
		}
	}, 30 * 60_000);

	test('ac8-cycle: a stop-the-world cycle with the real CLI rotates the token: the old one gets 403, log-clipper.txt is truncated, no supervisor line holds a token', async () => {
		const user = await createUser(hs.server);
		const list: Running[] = [];
		const r = await bootSupervisor(hs, { label: 'ac8c', user, master: null, secrets: [user.password], logsDir: logsDir() }, list).finally(() => {
			for (const x of list) running.push({ r: x, secrets: [user.password] });
		});
		// M4-H1: each token read is registered for redaction at once (an empty value is too short to register).
		const settings = (): string => registerDataApiToken(String((JSON.parse(readFileSync(join(r.profileDir, 'settings.json'), 'utf8')) as Record<string, unknown>)['api.token'] ?? ''), 'm3s4-ac8c');
		const clipper = (): string => (existsSync(join(r.profileDir, 'log-clipper.txt')) ? readFileSync(join(r.profileDir, 'log-clipper.txt'), 'utf8') : '');
		const status = async (token: string): Promise<number> => {
			const res = await fetch(`http://127.0.0.1:${r.port}/notes?fields=id&limit=1&token=${encodeURIComponent(token)}`, { signal: AbortSignal.timeout(30_000) });
			await res.text();
			return res.status;
		};
		const t1 = settings();
		expect(tokenBytes(t1)).toBe(32);
		expect(await status(t1)).toBe(200); // control
		await waitFor('log-clipper.txt has T1', async () => (clipper().includes(t1) ? true : undefined), { timeoutMs: 10_000, intervalMs: 100 });

		await r.sup.strategy.requestSync('manual');
		await waitFor('serving after the cycle', async () => (r.sup.strategy.status().state === 'serving' ? true : undefined), { timeoutMs: 5 * 60_000, intervalMs: 250 });
		const t2 = settings();
		expect(tokenBytes(t2)).toBe(32);
		expect(t2).not.toBe(t1);
		expect(clipper().includes(t1)).toBe(false);
		expect(await status(t1)).toBe(403); // NEG
		expect(await status(t2)).toBe(200);
		await waitFor('log-clipper.txt has T2', async () => (clipper().includes(t2) ? true : undefined), { timeoutMs: 10_000, intervalMs: 100 });

		const log = r.lines.join('\n');
		expect({ t1: log.includes(t1), t2: log.includes(t2), unredacted: r.lines.filter(l => unredactedToken.test(l)).length }).toEqual({ t1: false, t2: false, unredacted: 0 });
		expect(r.events.filter(e => e.kind === 'start' && e.name === 'server start').length).toBeGreaterThanOrEqual(2); // control: two servers
	}, 30 * 60_000);
});
