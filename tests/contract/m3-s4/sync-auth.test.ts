// M3-S4 contract suite, M3-AC18 (docs/test-plans/M3-S4.md; ADR-0003 A2, A3, A4): a wrong `joplin_password` secret against the
// throwaway joplin/server at the pin (JOPLIN_IS_TESTING=1: the login limiter is off, so every refusal is the real 403 "Invalid
// email or password", never a 429). The headless image as run, behind the start gate with the M1-S5 process watcher; a peer on
// the back network polls /healthz every 100 ms.
//   ac18-wrong-password  The account's password is P (the other device seeds an E2EE note with it); the headless gets Q ≠ P.
//     1. /healthz reaches 503 {"state":"degraded","reason":"sync-auth"} (fails fast if two refused attempts come < 59 s apart: the
//        crash backoff of M3-S1/S2 is exactly what A3 rules out here).
//     2. For 130 s from the first refused attempt (the supervisor's log line `POST /api/sessions … 403`, A7 §3): 2 or 3 refused
//        attempts, each ≥ 59 s after the previous; /healthz stays exactly that 503 body; no `joplin sync` child starts.
//     3. The test sets the account's password on the server to Q. Without a restart (the same container start time, one start
//        banner in the log) the supervisor reaches 200 {"state":"ready"} within 60 s of the change plus the initial sync's
//        time, and the Data API returns the seeded note decrypted.
//     Throughout: neither P nor Q nor the master password (values or cores) in any /proc/*/cmdline or environ (watcher), nor
//     in the container's stdout/stderr. NEG (probe control): a marker planted in a process's argv is found.
import { afterAll, beforeAll, describe, expect, test } from '@jest/globals';
import { randomBytes } from 'node:crypto';
import { join } from 'node:path';
import {
	cliCommand, createBack, createUser, dataApi, deviceImage, headlessImage, healthLines, isCli, isReadyLine, makeSecret, parseBody,
	removeBack, scrub, seedDevice, startHeadless, startObserver, startStack, startWatcher, stopContainer, stopHeadless,
} from '../support/headless.ts';
import type { Back, Headless, HeadlessStack, HealthLine, Secret, User, Watcher } from '../support/headless.ts';
import { containerLogs, createStack, exitedWith, podman, teardownStack, waitFor } from '../support/podman.ts';
import type { Stack } from '../support/podman.ts';
import { lineTime, needlesOf, setServerPassword, settingsFile, writeJson } from './support.ts';

const envFor = (user: User): Record<string, string> => ({ JOPLIN_SERVER_URL: 'http://web:8089/joplin-server', JOPLIN_USERNAME: user.email });
const refusedLine = /POST \/api\/sessions\b.*\b403\b/;
const isSyncAuth = (l: HealthLine): boolean => l.status === 503 && parseBody(l)?.state === 'degraded' && parseBody(l)?.reason === 'sync-auth';

describe('M3-S4 M3-AC18 a wrong joplin_password secret against the real server', () => {
	let stack: Stack | undefined;
	let back: Back | undefined;
	let hs: HeadlessStack;
	const logsDir = (): string => join(stack?.logsDir ?? '/tmp', 'm3-s4');

	beforeAll(async () => {
		stack = createStack('m3s4auth', 'm3-s4');
		back = createBack(stack);
		hs = await startStack(stack, back);
		deviceImage();
		try {
			headlessImage();
		} catch {
			// re-thrown by the test
		}
	}, 60 * 60_000);

	afterAll(() => {
		teardownStack(stack);
		removeBack(back);
	}, 5 * 60_000);

	test('ac18-wrong-password: degraded sync-auth (503), no sync, ≤ 1 attempt per 60 s; recovery without a restart once the server password equals the secret; no password in /proc or the logs', async () => {
		const user = await createUser(hs.server);
		const master = makeSecret('e2ee_master_password');
		const seeded = seedDevice(hs, user, master, 'ac18');
		const wrong = makeSecret('wrong_joplin_password');
		const secrets: Secret[] = [user.password, wrong, master];
		let observer: string | undefined;
		let h: Headless | undefined;
		let watcher: Watcher | undefined;
		try {
			observer = startObserver(hs, 'ac18');
			h = startHeadless(hs, { label: 'ac18', env: envFor(user), password: wrong, master, gate: true });
			h.secrets.push(user.password);
			const argvMarker = `nstargvmarker${randomBytes(8).toString('hex')}`;
			watcher = await startWatcher(h, [...needlesOf(user.password, wrong, master), { label: 'argv-marker', value: argvMarker }], { tokenFile: settingsFile });
			podman(['exec', '-d', h.name, 'node', '-e', 'setInterval(() => {}, 1000)', argvMarker]);
			const name = h.name;
			const obs = observer;
			const startedAt = podman(['inspect', '--format', '{{.State.StartedAt}}', name]).stdout.trim();
			const refused = (): number[] => containerLogs(name).split('\n').filter(l => refusedLine.test(l)).map(l => lineTime(l) ?? Number.NaN);
			const tooFast = (): string | undefined => {
				const t = refused();
				const i = t.findIndex((x, k) => k > 0 && x - t[k - 1] < 59_000);
				return i > 0 ? `two refused session attempts ${t[i] - t[i - 1]} ms apart (attempts must stay ≤ 1 per 60 s)` : undefined;
			};

			// 1. degraded sync-auth.
			const firstDegraded = await waitFor('/healthz 503 {"state":"degraded","reason":"sync-auth"}', async () => healthLines(obs).find(isSyncAuth),
				{ timeoutMs: 10 * 60_000, intervalMs: 1_000, failFast: () => exitedWith(name) ?? tooFast() });

			// 2. 130 s from the first refused attempt: the cadence, the health body, no sync.
			const first = refused()[0];
			expect(Number.isFinite(first)).toBe(true);
			// A `sync` child that has already ended (the watcher reports ends live; the final report has every start).
			const syncStarted = (): string | undefined => (watcher?.gone().some(p => isCli(p) && cliCommand(p)[0] === 'sync') ? 'a joplin sync child ran while the session probe was refused' : undefined);
			await waitFor('130 s of observation from the first refused attempt', async () => (Date.now() >= first + 130_000 ? true : undefined),
				{ timeoutMs: first + 140_000 - Date.now(), intervalMs: 1_000, failFast: () => exitedWith(name) ?? tooFast() ?? syncStarted() });
			const attempts = refused().filter(t => t <= first + 130_000);
			expect(attempts.length).toBeGreaterThanOrEqual(2);
			expect(attempts.length).toBeLessThanOrEqual(3);
			const window = healthLines(obs).filter(l => l.n >= firstDegraded.n && l.t <= first + 130_000);
			expect(window.filter(l => !isSyncAuth(l)).map(l => ({ status: l.status, body: l.body, error: l.error }))).toEqual([]);

			// 3. Fix it on the server; recovery without a restart.
			const fixedAt = Date.now();
			await setServerPassword(hs.server, user, wrong.value);
			await waitFor('/healthz 200 {"state":"ready"} after the fix', async () => (healthLines(obs).some(l => l.t > fixedAt && isReadyLine(l)) ? true : undefined),
				{ timeoutMs: 10 * 60_000, intervalMs: 1_000, failFast: () => exitedWith(name) });
			expect(podman(['inspect', '--format', '{{.State.StartedAt}}', name]).stdout.trim()).toBe(startedAt);
			expect(containerLogs(name).match(/Notestead headless for Joplin/g)?.length).toBe(1);
			const got = dataApi(h, `/notes/${seeded.notes[0].id}?fields=id,title,body,encryption_applied`);
			expect(got).toMatchObject({ status: 200, body: { id: seeded.notes[0].id, title: seeded.notes[0].title, encryption_applied: 0 } });

			const report = await watcher.stop();
			watcher = undefined;
			const kept = { ...report, tokens: undefined };
			writeJson(logsDir(), 'ac18-watch-report', kept, text => scrub(text, secrets));
			writeJson(logsDir(), 'ac18-health', healthLines(obs), text => scrub(text, secrets));
			// No `sync` before the fix; the first one came within 60 s of it (the next once-a-minute attempt).
			const syncs = report.processes.filter(p => isCli(p) && cliCommand(p).filter(a => !a.startsWith('-'))[0] === 'sync');
			expect(syncs.filter(p => p.firstSeen < fixedAt)).toEqual([]);
			expect(syncs.length).toBeGreaterThan(0);
			expect(Math.min(...syncs.map(p => p.firstSeen)) - fixedAt).toBeLessThanOrEqual(65_000);
			// /proc: the probe control, then no secret anywhere.
			expect(report.hits.filter(x => x.label === 'argv-marker').map(x => x.where)).toContain('cmdline');
			expect(report.unreadable).toEqual([]);
			expect(report.hits.filter(x => x.label !== 'argv-marker')).toEqual([]);
			// stdout/stderr.
			const out = podman(['logs', name], { allowFail: true });
			const found = secrets.flatMap(s => [[s.label, s.value], [`${s.label}(core)`, s.core]])
				.filter(([, v]) => out.stdout.includes(v) || out.stderr.includes(v)).map(([l]) => l);
			expect(found).toEqual([]);
		} finally {
			if (watcher) await watcher.stop().catch(() => undefined);
			stopContainer(hs, observer);
			stopHeadless(hs, h);
		}
	}, 45 * 60_000);
});
