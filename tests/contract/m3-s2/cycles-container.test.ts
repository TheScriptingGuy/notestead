// M3-S2 contract suite, the headless image as run (docs/test-plans/M3-S2.md; docs/backlog/M3.md M3-AC19, M3-AC20;
// ADR-0003 A2, A6). Real containers in the M1-S5 topology (tests/contract/support/headless.ts): a throwaway joplin/server
// at the pin, the `web` image, the E2EE "other device" fixture, the headless image under test on the --internal back
// network with SYNC_INTERVAL=30 (timer cycles at the A2 minimum spacing). A peer on the back network polls /healthz
// and /status alternately (tests/fixtures/m3-s2/in-container/health-status-watch.mjs); the M1-S5 process watcher
// inside the container gives the CLI children's start and end times.
//   ac19-healthz-cycles: ≥ 3 timer cycles; after the first ready every /healthz answer is 200 with state ready or
//     syncing and arrives within 1 s; `syncing` is seen during every cycle's `sync` child (control: the poller saw the
//     outages); cycles start ≥ 30 s apart; the test stack's healthcheck (tests/stack/compose.headless.yaml: interval 2 s,
//     retries 3), run every 2 s, never fails and podman never reports `unhealthy` (control: checks ran during outages);
//     /status.apiUp is false exactly while /healthz says syncing; afterwards the Data API serves the seeded note.
//   ac20-serve-back: through a proxy that lets a cycle's A2 check pass and then resets everything, the cycle's sync
//     fails; the Data API answers again within 30 s of the `sync` child's exit and serves the seeded note; lastSync is
//     unchanged and /status.lastSync.result is "failed"; with the proxy left resetting, no further outage for 90 s (the
//     next attempts fail their check before the stop). Control: in pass mode a cycle succeeds and lastSync moves.
// M3-F4 (docs/test-plans/M3-F4.md): both tests watch the Data API port's sockets and every `server start` (pid, ppid, first
// and last seen) and write `<test>-port-evidence.json` (also when the test fails); both assert that no `server start` hit
// EADDRINUSE and that each `server start` was reaped before the next one started.
import { afterAll, beforeAll, describe, expect, test } from '@jest/globals';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse as parseYaml } from 'yaml';
import {
	cliCommand, createBack, createUser, dataApi, dataApiPort, deviceImage, execIn, headlessImage, hosts, isCli, makeSecret, removeBack, scrub,
	seedDevice, startHeadless, startStack, startWatcher, stopContainer, stopHeadless,
} from '../support/headless.ts';
import type { Back, Headless, HeadlessStack, Secret, User, WatchedProcess, Watcher, WatchReport } from '../support/headless.ts';
import { eaddrinuseTimes, portEvidence } from '../support/portEvidence.ts';
import { holdsFor } from '../../support/poll.ts';
import { containerLogs, containerName, createStack, freeSubnetPrefix, nodeImage, podman, repoRoot, runId, runLabel, teardownStack, testLabel, waitFor } from '../support/podman.ts';
import type { Stack } from '../support/podman.ts';

const m3s2InContainer = join(repoRoot, 'tests', 'fixtures', 'm3-s2', 'in-container');
const m3s2Mount = '/opt/notestead-m3s2';
const envFor = (user: User): Record<string, string> => ({ JOPLIN_SERVER_URL: 'http://web:8089/joplin-server', JOPLIN_USERNAME: user.email, SYNC_INTERVAL: '30' });

// The test stack's healthcheck, read from tests/stack/compose.headless.yaml, as `podman run` flags.
const stackHealthcheck = (): { flags: string[]; retries: number } => {
	const compose = parseYaml(readFileSync(join(repoRoot, 'tests', 'stack', 'compose.headless.yaml'), 'utf8')) as { services: { headless: { healthcheck: { test: string; interval: string; timeout: string; retries: number; start_period: string } } } };
	const hc = compose.services.headless.healthcheck;
	return { flags: ['--health-cmd', hc.test, '--health-interval', hc.interval, '--health-timeout', hc.timeout, '--health-retries', String(hc.retries), '--health-start-period', hc.start_period], retries: hc.retries };
};

interface Answer {
	n: number;
	t: number;
	path: '/healthz' | '/status';
	ms: number;
	status?: number;
	body?: string;
	error?: string;
	json?: Record<string, unknown>;
}

const startPoller = (hs: HeadlessStack, back: Back, label: string): string => {
	const name = containerName(hs.stack, `poller-${label}`);
	podman(['run', '-d', '--name', name, '--network', back.name, '--ip', `${back.prefix}.${hosts.observer}`,
		'--label', `${testLabel}=contract`, '--label', `${runLabel}=${runId()}`,
		'-v', `${m3s2InContainer}:${m3s2Mount}:ro,Z`,
		nodeImage, 'node', `${m3s2Mount}/health-status-watch.mjs`, `http://${back.prefix}.${hosts.headless}:8090`, '50']);
	hs.stack.containers.push(name);
	return name;
};

const answers = (poller: string): Answer[] => containerLogs(poller).split('\n').filter(l => l.startsWith('{')).flatMap(l => {
	try {
		const a = JSON.parse(l) as Answer;
		try {
			a.json = a.body === undefined ? undefined : JSON.parse(a.body) as Record<string, unknown>;
		} catch {
			a.json = undefined;
		}
		return [a];
	} catch {
		return [];
	}
});

const isReady = (a: Answer): boolean => a.path === '/healthz' && a.status === 200 && a.json?.state === 'ready';
const firstReady = (poller: string, h: Headless): Promise<Answer> => waitFor(`${h.name} /healthz 200 {"state":"ready"}`, async () => answers(poller).find(isReady), { timeoutMs: 15 * 60_000, intervalMs: 1_000 });
const syncChildren = (processes: WatchedProcess[], after: number): WatchedProcess[] => processes.filter(p => isCli(p) && cliCommand(p).filter(a => !a.startsWith('-'))[0] === 'sync' && p.firstSeen > after);

describe('M3-S2 cycles in the headless container', () => {
	let stack: Stack | undefined;
	let back: Back | undefined;
	let back2: Back | undefined;
	let hs: HeadlessStack;

	beforeAll(async () => {
		stack = createStack('m3s2', 'm3-s2');
		back = createBack(stack);
		hs = await startStack(stack, back);
		deviceImage();
		try {
			headlessImage();
		} catch {
			// re-thrown by each test that starts the image
		}
	}, 60 * 60_000);

	afterAll(() => {
		teardownStack(stack);
		removeBack(back2);
		removeBack(back);
	}, 5 * 60_000);

	const writeJson = (label: string, value: unknown, secrets: Secret[]): void => {
		writeFileSync(join(hs.stack.logsDir, `${label}.json`), scrub(JSON.stringify(value, null, 1), secrets));
	};

	// M3-F4: stops the watcher (if it still runs) and writes the port evidence; returns the report and the log it used.
	const finishWatch = async (label: string, watcher: Watcher, h: Headless, secrets: Secret[]): Promise<{ report: WatchReport; log: string }> => {
		const report = await watcher.stop();
		const log = containerLogs(h.name);
		writeJson(`${label}-port-evidence`, portEvidence(dataApiPort, report, log), secrets);
		return { report, log };
	};

	test('ac19-healthz-cycles: ≥ 3 timer cycles at the 30 s spacing; /healthz always 200 ready|syncing within 1 s, syncing in every cycle; the stack healthcheck never fails; /status.apiUp false exactly while syncing', async () => {
		const user = await createUser(hs.server);
		const master = makeSecret('e2ee_master_password');
		const seeded = seedDevice(hs, user, master, 'ac19');
		const { flags } = stackHealthcheck();
		let poller: string | undefined;
		let h: Headless | undefined;
		let watcher: Watcher | undefined;
		try {
			poller = startPoller(hs, hs.back, 'ac19');
			h = startHeadless(hs, { label: 'ac19', env: envFor(user), password: user.password, master, gate: true, extraArgs: flags });
			watcher = await startWatcher(h, [], { ports: [dataApiPort] });
			const ready = await firstReady(poller, h);
			const name = h.name;
			const w = watcher;
			// The stack's healthcheck, run every 2 s as podman's timer would, and podman's own status.
			const checks: { start: number; t: number; code: number | null; podmanErrors?: string[] }[] = [];
			const podmanStatus: { t: number; status: string }[] = [];
			const cyclesDone = (): boolean => {
				const syncs = syncChildren(w.gone(), ready.t);
				if (syncs.length < 3) return false;
				const thirdEnd = syncs[2].lastSeen;
				return answers(poller ?? '').some(a => a.t > thirdEnd && isReady(a));
			};
			await waitFor('three completed timer cycles', async () => {
				// `podman healthcheck run` exits 1 when the check fails and 125 when podman itself errs (not a verdict on the
				// container). A 125 is retried once at once and recorded with its stderr; a 1, or a 125 twice, fails below.
				const start = Date.now();
				let run = podman(['healthcheck', 'run', name], { allowFail: true });
				const podmanErrors: string[] = [];
				if (run.code === 125) {
					podmanErrors.push(run.stderr.trim().slice(0, 300));
					run = podman(['healthcheck', 'run', name], { allowFail: true });
				}
				checks.push({ start, t: Date.now(), code: run.code, ...(podmanErrors.length > 0 ? { podmanErrors } : {}) });
				podmanStatus.push({ t: Date.now(), status: podman(['inspect', '--format', '{{.State.Health.Status}}', name], { allowFail: true }).stdout.trim() });
				return cyclesDone() ? true : undefined;
			}, { timeoutMs: 12 * 60_000, intervalMs: 2_000 });
			const { report, log } = await finishWatch('ac19', watcher, h, [user.password, master]);
			watcher = undefined;
			const all = answers(poller);
			const after = all.filter(a => a.t >= ready.t);
			const syncs = syncChildren(report.processes, ready.t);
			writeJson('ac19-observations', { ready: ready.t, syncs: syncs.map(s => ({ first: s.firstSeen, last: s.lastSeen })), checks, podmanStatus, answers: after.map(a => ({ t: a.t, path: a.path, ms: a.ms, status: a.status, error: a.error, body: a.json })) }, [user.password, master]);
			// M3-F4: no `server start` failed with EADDRINUSE, and each was reaped before the next one started.
			const evidence = portEvidence(dataApiPort, report, log);
			expect(eaddrinuseTimes(log).map(t => new Date(t).toISOString())).toEqual([]);
			expect(evidence.overlaps).toEqual([]);
			expect(evidence.strayListeners).toEqual([]);
			expect(evidence.serverStarts.length).toBeGreaterThanOrEqual(4);
			// Control: the watcher saw the Data API's listener (the socket watch works).
			expect(evidence.sockets.filter(s => s.kind === 'listener').length).toBeGreaterThanOrEqual(1);

			// Every /healthz answer after the first ready: 200, ready or syncing, within 1 s.
			const healthz = after.filter(a => a.path === '/healthz');
			expect(healthz.filter(a => a.error !== undefined || a.status !== 200 || !['ready', 'syncing'].includes(String(a.json?.state)) || a.ms >= 1_000)
				.map(a => ({ t: a.t, status: a.status, state: a.json?.state, ms: a.ms, error: a.error }))).toEqual([]);
			// ≥ 3 cycles, each seen as syncing while its `sync` child ran (the control that the poller observed the outages).
			expect(syncs.length).toBeGreaterThanOrEqual(3);
			expect(syncs.map(s => healthz.some(a => a.json?.state === 'syncing' && a.t >= s.firstSeen && a.t <= s.lastSeen))).toEqual(syncs.map(() => true));
			// A2 spacing: cycles start ≥ 30 s apart (sync children ~equally delayed after each check; 1 s tolerance).
			const gaps = syncs.slice(1).map((s, i) => s.firstSeen - syncs[i].firstSeen);
			expect(gaps.filter(g => g < 29_000 || g > 120_000)).toEqual([]);
			// The healthcheck: every run passed, podman never said unhealthy; control: runs fell inside outages.
			expect(checks.filter(c => c.code !== 0)).toEqual([]);
			expect(podmanStatus.filter(s => s.status === 'unhealthy')).toEqual([]);
			// Control: healthcheck runs started inside Data API outages (/status apiUp false up to the next true), the windows
			// the check must survive. Not the `sync` child's lifetime: on CI a sync lasts ~1.1 s against a 2 s check period
			// (run 50329773869 arm64), so overlap with it is luck; the outage (stop → /ping) lasts ~3.3 s there.
			const outageWindows: { from: number; to: number }[] = [];
			let openFrom: number | undefined;
			for (const a of after.filter(x => x.path === '/status')) {
				if (a.json?.apiUp === false && openFrom === undefined) openFrom = a.t;
				if (a.json?.apiUp === true && openFrom !== undefined) {
					outageWindows.push({ from: openFrom, to: a.t });
					openFrom = undefined;
				}
			}
			expect(outageWindows.length).toBeGreaterThanOrEqual(3);
			expect(checks.filter(c => outageWindows.some(w => c.start >= w.from && c.start <= w.to)).length).toBeGreaterThanOrEqual(1);
			// /status.apiUp is false exactly while /healthz says syncing (sampled: answers within 300 ms of a state change are
			// not judged).
			const status = after.filter(a => a.path === '/status');
			expect(status.filter(a => a.status !== 200 || typeof a.json?.apiUp !== 'boolean').map(a => ({ t: a.t, status: a.status, body: a.json }))).toEqual([]);
			const stateAt = (t: number): string | undefined => {
				const near = healthz.filter(a => Math.abs(a.t - t) <= 300).map(a => String(a.json?.state));
				return near.length > 0 && near.every(s => s === near[0]) ? near[0] : undefined;
			};
			const mismatches = status.filter(a => {
				const s = stateAt(a.t);
				return s !== undefined && (s === 'syncing') !== (a.json?.apiUp === false);
			});
			expect(mismatches.map(a => ({ t: a.t, apiUp: a.json?.apiUp, healthz: stateAt(a.t) }))).toEqual([]);
			expect(status.filter(a => a.json?.apiUp === false).length).toBeGreaterThan(0);
			// lastSync moved with every cycle, and the Data API serves the seeded note, decrypted.
			expect(new Set(healthz.filter(isReady).map(a => a.json?.lastSync)).size).toBeGreaterThanOrEqual(4);
			// The read runs between cycles. Here a cycle takes ~25 s of the 30 s period, and a `podman exec` takes over 1 s on the Pi, so a
			// read made just after a "ready" sample can land in the next outage (M3-S6a VERIFY, 2026-12-21: ready 12:57:04.4, the timer at
			// 12:57:09.5, the read refused). Only "no HTTP answer" (the outage) is retried; any HTTP answer is judged as it is.
			const hh = h;
			const note = await waitFor('an HTTP answer from the Data API between cycles', async () => {
				const r = dataApi(hh, `/notes/${seeded.notes[0].id}?fields=id,title,body`);
				return r.status !== undefined ? r : undefined;
			}, { timeoutMs: 180_000, intervalMs: 500 });
			expect({ status: note.status, body: note.body }).toEqual({ status: 200, body: expect.objectContaining({ title: seeded.notes[0].title, body: seeded.notes[0].body }) as unknown });
		} finally {
			if (watcher && h) await finishWatch('ac19', watcher, h, [user.password, master]).catch(() => undefined);
			stopHeadless(hs, h);
			stopContainer(hs, poller);
		}
	}, 40 * 60_000);

	test('ac20-serve-back: the A2 check passes, then every route is reset; the Data API answers again within 30 s of the sync child\'s exit, serves the seeded note, lastSync unchanged, result failed; no further outage (control: pass mode moves lastSync)', async () => {
		const prefix = freeSubnetPrefix();
		back2 = { name: `nst-${hs.stack.suite}-back2-${runId()}`, prefix };
		podman(['network', 'create', '--internal', '--subnet', `${prefix}.0/24`, '--label', `${testLabel}=contract`, '--label', `${runLabel}=${runId()}`, back2.name]);
		const hs2: HeadlessStack = { ...hs, back: back2 };
		const proxy = containerName(hs.stack, 'armproxy');
		const user = await createUser(hs.server);
		const master = makeSecret('e2ee_master_password');
		const seeded = seedDevice(hs, user, master, 'ac20');
		let poller: string | undefined;
		let h: Headless | undefined;
		let watcher: Watcher | undefined;
		try {
			podman(['run', '-d', '--name', proxy, '--network', back2.name, '--ip', `${back2.prefix}.${hosts.web}`, '--network-alias', 'web',
				'--label', `${testLabel}=contract`, '--label', `${runLabel}=${runId()}`, '-v', `${m3s2InContainer}:${m3s2Mount}:ro,Z`,
				nodeImage, 'node', `${m3s2Mount}/arm-reset-proxy.mjs`, `http://${hs.webBackIp}:8089`]);
			hs.stack.containers.push(proxy);
			podman(['network', 'connect', hs.back.name, proxy]);
			await waitFor('the arm/reset proxy', async () => (containerLogs(proxy).includes('LISTENING') ? true : undefined), { timeoutMs: 60_000 });
			const proxyLog = (): { t: number; mode?: string; method?: string; path?: string; action: string }[] => containerLogs(proxy).split('\n').filter(l => l.startsWith('{'))
				.map(l => JSON.parse(l) as { t: number; mode?: string; method?: string; path?: string; action: string });

			poller = startPoller(hs2, back2, 'ac20');
			h = startHeadless(hs2, { label: 'ac20', env: envFor(user), password: user.password, master, gate: true });
			watcher = await startWatcher(h, [], { ports: [dataApiPort] });
			const ready = await firstReady(poller, h);
			const l0 = String(ready.json?.lastSync);
			// Control: in pass mode the next timer cycle succeeds and lastSync moves.
			const moved = await waitFor('a pass-mode cycle moving lastSync', async () => answers(poller ?? '').find(a => isReady(a) && a.t > ready.t && String(a.json?.lastSync) !== l0), { timeoutMs: 5 * 60_000, intervalMs: 1_000 });
			const l1 = String(moved.json?.lastSync);
			expect(Date.parse(l1)).toBeGreaterThan(Date.parse(l0));

			// Arm: the next cycle's check passes, then everything is reset.
			const armedFrom = Date.now();
			execIn(proxy, ['sh', '-c', 'echo arm > /tmp/mode']);
			const armed = await waitFor('the proxy to let one session probe pass and switch to reset', async () => proxyLog().find(e => e.action === 'armed' && e.t >= armedFrom), { timeoutMs: 3 * 60_000, intervalMs: 500 });
			const w = watcher;
			const sync = await waitFor('the failing cycle\'s sync child to end', async () => syncChildren(w.gone(), armed.t - 1_000)[0], { timeoutMs: 10 * 60_000, intervalMs: 500 });
			const backAt = await waitFor('/status.apiUp true again', async () => answers(poller ?? '').find(a => a.path === '/status' && a.t > sync.lastSeen && a.json?.apiUp === true), { timeoutMs: 2 * 60_000, intervalMs: 500 });
			expect(backAt.t - sync.lastSeen).toBeLessThanOrEqual(30_000);
			const note = dataApi(h, `/notes/${seeded.notes[0].id}?fields=id,title,body`);
			expect({ status: note.status, body: note.body }).toEqual({ status: 200, body: expect.objectContaining({ title: seeded.notes[0].title, body: seeded.notes[0].body }) as unknown });
			const latest = (path: Answer['path']): Answer | undefined => answers(poller ?? '').filter(a => a.path === path && a.t > backAt.t).pop();
			await waitFor('answers after the serve-back', async () => (latest('/healthz') && latest('/status') ? true : undefined), { timeoutMs: 30_000, intervalMs: 200 });
			expect({ status: latest('/healthz')?.status, body: latest('/healthz')?.json }).toEqual({ status: 200, body: { state: 'ready', lastSync: l1 } });
			expect((latest('/status')?.json?.lastSync as { result?: string } | undefined)?.result).toBe('failed');

			// No further outage while the proxy keeps resetting: the next attempts fail their check before the stop.
			const holdFrom = Date.now();
			await holdsFor('no further outage', async () => {
				const bad = answers(poller ?? '').find(a => a.t >= holdFrom && (a.error !== undefined || (a.path === '/status' && a.json?.apiUp !== true) || (a.path === '/healthz' && !isReady(a))));
				if (bad) return `an outage after the serve-back: ${JSON.stringify({ t: bad.t, path: bad.path, status: bad.status, body: bad.json })}`;
				return syncChildren(w.gone(), sync.lastSeen + 1).length > 0 ? 'another sync ran' : undefined;
			}, { windowMs: 90_000, intervalMs: 1_000 });
			const { report, log } = await finishWatch('ac20', watcher, h, [user.password, master]);
			watcher = undefined;
			// M3-F4: no `server start` failed with EADDRINUSE (the serve-back starts one too), each reaped before the next.
			expect(eaddrinuseTimes(log).map(t => new Date(t).toISOString())).toEqual([]);
			const evidence = portEvidence(dataApiPort, report, log);
			expect(evidence.overlaps).toEqual([]);
			expect(evidence.strayListeners).toEqual([]);
			expect(syncChildren(report.processes, sync.lastSeen + 1)).toEqual([]);
			// The following attempts did try (and were reset): controls that the hold window saw checks.
			expect(proxyLog().filter(e => e.action === 'reset' && e.t >= holdFrom).length).toBeGreaterThan(0);
			writeJson('ac20-observations', { l0, l1, armed: armed.t, sync: { first: sync.firstSeen, last: sync.lastSeen }, backAt: backAt.t, proxy: proxyLog().filter(e => e.t >= armedFrom).slice(0, 300) }, [user.password, master]);
		} finally {
			if (watcher && h) await finishWatch('ac20', watcher, h, [user.password, master]).catch(() => undefined);
			stopHeadless(hs2, h);
			stopContainer(hs2, poller);
			stopContainer(hs, proxy);
		}
	}, 40 * 60_000);
});
