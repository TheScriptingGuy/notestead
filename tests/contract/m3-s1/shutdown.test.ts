// M3-S1 contract suite (docs/test-plans/M3-S1.md; docs/backlog/M3.md M3-AC2, and the M3-AC1 contract case of ADR-0003
// Amendment A1). Real containers in the M1-S5 topology (tests/contract/support/headless.ts): a throwaway joplin/server
// at the pin, the `web` image, the E2EE "other device" fixture and the headless image under test on the --internal
// back network. A tracer inside the headless container (tests/fixtures/m3-s1/in-container/proc-trace.mjs) streams
// every process event from /proc, so what happened survives the container's end.
//   ac2-sigterm-serving / ac2-sigterm-syncing: `podman kill --signal TERM` (what `podman stop` sends first) while the
//     Data API serves / while the initial `joplin sync` runs → exit code 0 within 10 s; every CLI child was the
//     supervisor's own child, none stayed a zombie, every one ended before the container did; then `joplin version`
//     exits 0 on the same profile and the next start serves the seeded note decrypted.
//   ac2-init: PID 1 of the container as run is a reaping init; an orphan re-parented to it is reaped.
//   ac2-init-control (harness control): the same orphan in a container without an init stays a zombie, so the
//     tracer does see zombies.
//   ac1-ping-only (ADR-0003 A1, A2): a sync target whose /api/ping answers while every sync route is reset never makes the
//     supervisor report ready, and no `joplin sync` starts, because the supervisor's session probe fails first
//     (positive control: the same proxy in pass mode lets it reach ready first).
import { afterAll, beforeAll, describe, expect, test } from '@jest/globals';
import { spawn } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
	backClient, cliCommand, createBack, createUser, dataApi, deviceImage, execIn, gateFile, headlessImage, healthLines, hosts,
	isCli, makeSecret, removeBack, scrub, seedDevice, startHeadless, startObserver, startStack, stopContainer, stopHeadless,
	waitForReady,
} from '../support/headless.ts';
import type { Back, Headless, HeadlessStack, Secret, User, WatchedProcess } from '../support/headless.ts';
import { containerLogs, containerName, createStack, freeSubnetPrefix, nodeImage, podman, redact, repoRoot, runId, runLabel, teardownStack, testLabel, waitFor } from '../support/podman.ts';
import type { Stack } from '../support/podman.ts';

const m3Fixtures = join(repoRoot, 'tests', 'fixtures', 'm3-s1', 'in-container');
const m3Mount = '/opt/notestead-m3s1';
const m3Args = ['-v', `${m3Fixtures}:${m3Mount}:ro,Z`];
const supervisorScript = '/app/packages/headless/bin/supervisor.ts';
// AC: "exit 0 within 10 s" of SIGTERM (podman's default stop timeout is 10 s, after which it sends SIGKILL).
const shutdownBudgetMs = 10_000;
// A child that exited is reaped by its parent at once; a zombie that lasts longer than this was not reaped.
const zombieToleranceMs = 100;

const envFor = (user: User, serverUrl = 'http://web:8089/joplin-server'): Record<string, string> => ({ JOPLIN_SERVER_URL: serverUrl, JOPLIN_USERNAME: user.email });

// ---- the tracer ----

interface TraceEvent {
	e: 'P' | 'G' | 'S' | 'E' | 'F';
	t: number;
	pid: number;
	ppid?: number;
	state?: string;
	argv?: string[];
	// host tracer, on "G": the last read that found the process running (not a zombie)
	lastAlive?: number;
	// host tracer, on "G", from the process's last read (CPU ticks): its own and its reaped children's (cpu), its reaped
	// children's only (ccpu), and ccpu when the shutdown mode began (ccpuAtFast)
	cpu?: number;
	ccpu?: number;
	ccpuAtFast?: number;
}

interface Trace {
	events: () => TraceEvent[];
	isClosed: () => boolean;
	stop: () => void;
}

interface HostTrace extends Trace {
	// the host PID of the container's init (its PID 1)
	rootPid: number;
	// switches to the shutdown mode (known processes re-read in a tight loop) and resolves once the tracer has done its
	// first pass in it, so every process's reap baseline (ccpuAtFast) is from before the signal
	fast: () => Promise<void>;
}

const startTrace = async (container: string, readyFile: string | null): Promise<Trace> => {
	const child = spawn('podman', ['exec', '-i', container, 'node', `${m3Mount}/proc-trace.mjs`], { stdio: ['pipe', 'pipe', 'pipe'] });
	let out = '';
	let errText = '';
	child.stdout.on('data', (chunk: Buffer) => {
		out += chunk.toString('utf8');
	});
	child.stderr.on('data', (chunk: Buffer) => {
		errText += chunk.toString('utf8');
	});
	let isClosed = false;
	child.on('close', () => {
		isClosed = true;
	});
	child.stdin.write(`${JSON.stringify({ readyFile, intervalMs: 10 })}\n`);
	await waitFor(`the tracer in ${container}`, async () => (out.includes('WATCHING') ? true : undefined), {
		timeoutMs: 60_000,
		failFast: () => (child.exitCode !== null ? `tracer exited ${child.exitCode}: ${errText.slice(-1000)}` : undefined),
	});
	const events = (): TraceEvent[] => out.split('\n').flatMap(line => {
		if (!line.startsWith('{')) return [];
		try {
			return [JSON.parse(line) as TraceEvent];
		} catch {
			return []; // the last line can be cut when the container ends
		}
	});
	return { events, isClosed: () => isClosed, stop: () => child.stdin.end() };
};

// The SIGTERM cases watch from the host (finding F1 in the test plan): an in-container tracer is killed with the
// container's PID namespace when the init exits, which can be before its next sample reports the last CLI child's
// exit. From the host every exit is seen, in host PIDs. Once `fast()` has resolved, each process is re-read in a tight
// loop, children before parents, and the kernel's reap record (the parent's cutime/cstime) is read with every read.
const hostTracer = join(repoRoot, 'tests', 'fixtures', 'm3-s1', 'host-trace.mjs');

const startHostTrace = async (container: string): Promise<HostTrace> => {
	const rootPid = Number(podman(['inspect', '--format', '{{.State.Pid}}', container]).stdout.trim());
	if (!Number.isInteger(rootPid) || rootPid <= 0) throw new Error(`${container} has no host PID (${rootPid})`);
	const child = spawn(process.execPath, [hostTracer], { stdio: ['pipe', 'pipe', 'pipe'] });
	let out = '';
	let errText = '';
	child.stdout.on('data', (chunk: Buffer) => {
		out += chunk.toString('utf8');
	});
	child.stderr.on('data', (chunk: Buffer) => {
		errText += chunk.toString('utf8');
	});
	let isClosed = false;
	child.on('close', () => {
		isClosed = true;
	});
	child.stdin.write(`${JSON.stringify({ rootPid, intervalMs: 20 })}\n`);
	await waitFor(`the host tracer for ${container}`, async () => (out.includes('WATCHING') ? true : undefined), {
		timeoutMs: 60_000,
		failFast: () => (child.exitCode !== null ? `host tracer exited ${child.exitCode}: ${errText.slice(-1000)}` : undefined),
	});
	const events = (): TraceEvent[] => out.split('\n').flatMap(line => {
		if (!line.startsWith('{')) return [];
		try {
			return [JSON.parse(line) as TraceEvent];
		} catch {
			return []; // a line still being written
		}
	});
	return {
		rootPid,
		events,
		// closed after its "E" event: the init and every process it saw are gone
		isClosed: () => isClosed,
		stop: () => child.stdin.end(),
		fast: async () => {
			child.stdin.write('fast\n');
			await waitFor('the host tracer in its shutdown mode', async () => (events().some(ev => ev.e === 'F') ? true : undefined), { timeoutMs: 10_000, intervalMs: 5 });
		},
	};
};

interface Lifetime {
	pid: number;
	argv: string[];
	ppids: number[];
	first: number;
	gone?: number;
	zombieFrom?: number;
	lastAlive?: number;
	cpu?: number;
	ccpu?: number;
	ccpuAtFast?: number;
}

const lifetimes = (events: TraceEvent[]): Lifetime[] => {
	const all: Lifetime[] = [];
	const live = new Map<number, Lifetime>();
	for (const ev of events) {
		if (ev.e === 'P') {
			let l = live.get(ev.pid);
			if (!l) {
				l = { pid: ev.pid, argv: ev.argv ?? [], ppids: [], first: ev.t };
				live.set(ev.pid, l);
				all.push(l);
			}
			if ((ev.argv ?? []).length > 0) l.argv = ev.argv ?? l.argv;
			if (ev.ppid !== undefined && !l.ppids.includes(ev.ppid)) l.ppids.push(ev.ppid);
			if (ev.state === 'Z' && l.zombieFrom === undefined) l.zombieFrom = ev.t;
		} else if (ev.e === 'G') {
			const l = live.get(ev.pid);
			if (l) {
				l.gone = ev.t;
				l.lastAlive = ev.lastAlive;
				l.cpu = ev.cpu;
				l.ccpu = ev.ccpu;
				l.ccpuAtFast = ev.ccpuAtFast;
				live.delete(ev.pid);
			}
		}
	}
	return all;
};

const asWatched = (l: Lifetime): WatchedProcess => ({ pid: l.pid, starttime: '', argv: l.argv, firstSeen: l.first, lastSeen: l.gone ?? l.first, states: [] });
const isCliLife = (l: Lifetime): boolean => isCli(asWatched(l));
const commandOf = (l: Lifetime): string => cliCommand(asWatched(l)).filter(a => !a.startsWith('-')).join(' ');

// ---- helpers ----

const writeJson = (hs: HeadlessStack, label: string, value: unknown, secrets: Secret[]): void => {
	writeFileSync(join(hs.stack.logsDir, `${label}.json`), scrub(JSON.stringify(value, null, 1), secrets));
};

// Removes the container (log written) but keeps its profile volume for the next start.
const removeKeepVolume = (hs: HeadlessStack, h: Headless): void => {
	writeFileSync(join(hs.stack.logsDir, `${h.name}.log`), scrub(containerLogs(h.name), h.secrets));
	podman(['rm', '-f', '-t', '0', h.name], { allowFail: true });
	hs.stack.containers = hs.stack.containers.filter(c => c !== h.name);
};

const finished = (name: string): { exitCode: number; finishedAtMs: number } => {
	const [code, ms] = podman(['inspect', '--format', '{{.State.ExitCode}} {{.State.FinishedAt.UnixMilli}}', name]).stdout.trim().split(' ');
	return { exitCode: Number(code), finishedAtMs: Number(ms) };
};

// `joplin version` on the profile volume, with the image's own CLI, no network (M3-AC2 "the profile opens cleanly").
const versionOnProfile = (image: string, volume: string): { code: number | null; out: string } => {
	const r = podman(['run', '--rm', '--init', '--read-only', '--tmpfs', '/tmp', '--cap-drop=ALL', '--security-opt', 'no-new-privileges', '--network', 'none',
		'--label', `${testLabel}=contract`, '--label', `${runLabel}=${runId()}`, '-v', `${volume}:/data`, '--entrypoint', '/bin/sh', image,
		'-c', 'cd /app/packages/headless && exec node "$(node -p "require.resolve(\'joplin/main.js\')")" --profile /data/profile version'], { allowFail: true, timeoutMs: 120_000 });
	return { code: r.code, out: redact(`${r.stdout}${r.stderr}`) };
};

describe('M3-S1 supervisor process management (containers)', () => {
	let stack: Stack | undefined;
	let back: Back | undefined;
	let back2: Back | undefined;
	let hs: HeadlessStack;

	beforeAll(async () => {
		stack = createStack('m3s1', 'm3-s1');
		back = createBack(stack);
		hs = await startStack(stack, back);
		const [ping] = backClient(hs, [{ url: `http://${hs.webBackIp}:8089/joplin-server/api/ping` }]);
		if (ping.status !== 200 || !ping.body.includes('"status":"ok"')) throw new Error(`web :8089 on the back network answered ${ping.status}: ${ping.body.slice(0, 200)}`);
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

	// SIGTERM at the moment `when` says, then the AC2 checks. Returns the analysis for the report.
	const sigtermCase = async (label: string, when: (trace: Trace, observer: string, h: Headless) => Promise<void>): Promise<void> => {
		const user = await createUser(hs.server);
		const master = makeSecret('e2ee_master_password');
		const seeded = seedDevice(hs, user, master, label);
		let observer: string | undefined;
		let h: Headless | undefined;
		let h2: Headless | undefined;
		let volume: string | undefined;
		let trace: HostTrace | undefined;
		try {
			observer = startObserver(hs, label);
			h = startHeadless(hs, { label, env: envFor(user), password: user.password, master, gate: true, extraArgs: m3Args });
			volume = h.volume;
			const tr = await startHostTrace(h.name);
			trace = tr;
			// Open the gate only now: the tracer has seen the init and the gate shell, so it sees every CLI child from its start.
			const opened = execIn(h.name, ['/bin/sh', '-c', `: > ${gateFile}`]);
			if (opened.code !== 0) throw new Error(`cannot open the gate in ${h.name}: ${opened.stderr}`);
			await when(tr, observer, h);

			const before = lifetimes(tr.events());
			const pid1 = before.find(l => l.pid === tr.rootPid);
			const sup = before.filter(l => l.argv.includes(supervisorScript) && l.gone === undefined).pop();
			const cliAlive = before.filter(l => isCliLife(l) && l.gone === undefined);
			// Controls: the tracer sees the init, the supervisor and at least one live CLI child at signal time.
			expect(pid1?.argv[0] ?? '').toMatch(/(podman-init|catatonit|tini)/);
			expect(sup).toBeDefined();
			expect(cliAlive.length).toBeGreaterThanOrEqual(1);

			const target = h.name;
			await tr.fast();
			const t0 = Date.now();
			podman(['kill', '--signal', 'TERM', target]);
			await waitFor(`${target} to exit after SIGTERM`, async () => (podman(['inspect', '--format', '{{.State.Status}}', target]).stdout.trim() === 'running' ? undefined : true), { timeoutMs: 60_000, intervalMs: 100 });
			// The host tracer ends once the init and every process it saw are gone; its record is then complete.
			await waitFor('the host tracer to see every process of the container gone', async () => (tr.isClosed() ? true : undefined), { timeoutMs: 30_000, intervalMs: 100 });
			const { exitCode, finishedAtMs } = finished(h.name);
			const after = lifetimes(tr.events());
			const cli = after.filter(isCliLife);
			const supLife = after.find(l => l.pid === sup?.pid);
			const supEnd = supLife?.gone;
			const supLastAlive = supLife?.lastAlive;
			// The kernel's reap record (F1 follow-up): the supervisor's reaped-children CPU ticks grew after the signal by at least
			// the ticks of the CLI children that were running at signal time.
			const runningAtSignal = after.filter(l => isCliLife(l) && cliAlive.some(c => c.pid === l.pid));
			const childTicks = runningAtSignal.reduce((sum, l) => sum + (l.cpu ?? 0), 0);
			const supReapedTicks = (supLife?.ccpu ?? 0) - (supLife?.ccpuAtFast ?? Number.POSITIVE_INFINITY);
			const initEnd = after.find(l => l.pid === tr.rootPid)?.gone;
			const report = {
				signalledAt: t0, finishedAtMs, exitCode, stopMs: finishedAtMs - t0, observer: 'host', initPid: tr.rootPid, supervisorPid: sup?.pid, supervisorLastAlive: supLastAlive, supervisorGone: supEnd, initGone: initEnd,
				supervisorReapedTicks: supReapedTicks, runningAtSignalTicks: childTicks,
				cli: cli.map(l => ({ pid: l.pid, command: commandOf(l), ppids: l.ppids, first: l.first, gone: l.gone, zombieFrom: l.zombieFrom, cpu: l.cpu })),
			};
			writeJson(hs, `${label}-trace`, report, [user.password, master]);

			expect(exitCode).toBe(0);
			expect(finishedAtMs - t0).toBeLessThan(shutdownBudgetMs);
			// Every CLI process was a direct child of the supervisor (no orphan re-parented to PID 1) …
			expect(cli.filter(l => l.ppids.some(p => p !== sup?.pid)).map(l => ({ pid: l.pid, command: commandOf(l), ppids: l.ppids }))).toEqual([]);
			// … none was left a zombie …
			expect(cli.filter(l => l.zombieFrom !== undefined && (l.gone ?? Number.POSITIVE_INFINITY) - l.zombieFrom > zombieToleranceMs).map(l => ({ pid: l.pid, command: commandOf(l), zombieFrom: l.zombieFrom, gone: l.gone }))).toEqual([]);
			// … and the supervisor reaped every one; the init and the namespace's end did not. Two sound proofs, either suffices
			// (finding F1 and its follow-up in the test plan):
			//   order: every child was read as gone, then the supervisor was read as running (not a zombie): a child can only
			//     disappear while its parent lives if that parent reaped it. It needs a read inside the 1-5 ms between the reap
			//     and the supervisor's exit, which a stalled tracer can miss (CI run 50284505336: margins of 1.3-4.5 ms);
			//   reap record: the supervisor's cutime + cstime (its reaped children's CPU ticks, readable while it is a zombie)
			//     grew after the signal by at least the ticks of the children running at the signal (2 ticks of slack for
			//     their last read). Nothing but reaping them makes it grow. Control: those children used ≥ 5 ticks.
			// The host tracer outlives the container, so it sees the supervisor's and the init's ends too.
			expect(supEnd).toBeDefined();
			expect(initEnd).toBeDefined();
			expect(runningAtSignal.map(l => ({ command: commandOf(l), enoughTicks: (l.cpu ?? 0) >= 5 }))).toEqual(runningAtSignal.map(l => ({ command: commandOf(l), enoughTicks: true })));
			const reapedByRecord = supReapedTicks >= childTicks - 2;
			const notOrdered = cli.filter(l => l.gone === undefined || !(l.gone < (supLastAlive ?? Number.NEGATIVE_INFINITY)));
			const verdict = {
				supervisorReapedEveryChild: reapedByRecord || notOrdered.length === 0,
				reapRecord: { supReapedTicks, childTicks },
				notOrdered: notOrdered.map(l => ({ pid: l.pid, command: commandOf(l), gone: l.gone, supervisorLastAlive: supLastAlive })),
			};
			expect(verdict).toMatchObject({ supervisorReapedEveryChild: true });

			// The profile opens cleanly on the next start.
			removeKeepVolume(hs, h);
			h = undefined;
			const version = versionOnProfile(headlessImage(), volume);
			writeFileSync(join(hs.stack.logsDir, `${label}-version.log`), version.out);
			expect({ code: version.code, version: /joplin \d+\.\d+\.\d+/.test(version.out) }).toEqual({ code: 0, version: true });

			stopContainer(hs, observer);
			observer = startObserver(hs, `${label}-2`);
			h2 = startHeadless(hs, { label: `${label}-2`, env: envFor(user), password: user.password, master, volume, extraArgs: m3Args });
			await waitForReady(observer, h2);
			const note = dataApi(h2, `/notes/${seeded.notes[0].id}?fields=id,title,body,encryption_applied`);
			expect(note.status).toBe(200);
			expect(note.body).toMatchObject({ title: seeded.notes[0].title, body: seeded.notes[0].body, encryption_applied: 0 });
		} finally {
			trace?.stop();
			if (h) stopHeadless(hs, h);
			if (h2) stopHeadless(hs, h2);
			stopContainer(hs, observer);
			if (volume) podman(['volume', 'rm', '-f', volume], { allowFail: true });
		}
	};

	test('ac2-sigterm-serving: SIGTERM while serving → exit 0 within 10 s, CLI children stopped by the supervisor (no orphan, no zombie); the profile opens and serves on the next start', async () => {
		await sigtermCase('ac2-serving', async (_trace, observer, h) => {
			await waitForReady(observer, h); // ready = serving (the M1-AC15 /healthz contract)
		});
	}, 15 * 60_000);

	test('ac2-sigterm-syncing: SIGTERM while the initial `joplin sync` runs → the same checks', async () => {
		await sigtermCase('ac2-syncing', async trace => {
			// Mid-sync, not at its first instruction: the CLI process alone takes ~4.5 s to start on the Pi (spike S3) and > 1 s
			// on x64, so 1 s after it appears it is still loading or already talking to the server.
			await waitFor('a CLI `sync` process that has run for 1 s', async () => (lifetimes(trace.events()).some(l => isCliLife(l) && commandOf(l) === 'sync' && l.gone === undefined && Date.now() - l.first >= 1_000) ? true : undefined), { timeoutMs: 5 * 60_000, intervalMs: 20 });
		});
	}, 15 * 60_000);

	test('ac2-init: PID 1 of the headless container as run is a reaping init; an orphan re-parented to it is reaped', async () => {
		const user = await createUser(hs.server);
		const master = makeSecret('e2ee_master_password');
		let h: Headless | undefined;
		try {
			// No other device: the supervisor may stay in a non-ready state; only the process tree matters here.
			h = startHeadless(hs, { label: 'ac2-init', env: envFor(user), password: user.password, master, extraArgs: m3Args });
			await waitFor(`${h.name} running`, async () => (podman(['inspect', '--format', '{{.State.Status}}', h?.name ?? '']).stdout.trim() === 'running' ? true : undefined), { timeoutMs: 60_000 });
			const trace = await startTrace(h.name, null);
			const pid1 = lifetimes(trace.events()).find(l => l.pid === 1);
			expect(pid1?.argv[0] ?? '').toMatch(/(podman-init|catatonit|tini)/);
			const orphan = await reapCheck(h.name, trace);
			trace.stop();
			writeJson(hs, 'ac2-init-orphan', orphan, []);
			expect(orphan.reparentedTo).toBe(1);
			expect(orphan.gone).toBe(true);
			expect(orphan.zombieMs).toBeLessThanOrEqual(500);
		} finally {
			stopHeadless(hs, h);
		}
	}, 10 * 60_000);

	test('ac2-init-control (harness): the same orphan in a container without an init stays a zombie, so the tracer sees zombies', async () => {
		const name = containerName(hs.stack, 'noinit');
		try {
			podman(['run', '-d', '--name', name, '--label', `${testLabel}=contract`, '--label', `${runLabel}=${runId()}`, '--network', 'none', ...m3Args,
				nodeImage, 'node', '-e', 'setInterval(() => {}, 1 << 30)']);
			hs.stack.containers.push(name);
			const trace = await startTrace(name, null);
			const orphan = await reapCheck(name, trace);
			trace.stop();
			writeJson(hs, 'ac2-init-control-orphan', orphan, []);
			expect(orphan.reparentedTo).toBe(1);
			expect(orphan.gone).toBe(false);
			expect(orphan.zombieMs).toBeGreaterThanOrEqual(2_000);
		} finally {
			stopContainer(hs, name);
		}
	}, 5 * 60_000);

	// Makes an orphan that lives 300 ms, then watches it for 3 s after it should have exited.
	const reapCheck = async (container: string, trace: Trace): Promise<{ pid: number; reparentedTo?: number; gone: boolean; zombieMs: number }> => {
		const r = execIn(container, ['node', `${m3Mount}/orphan.mjs`, '300']);
		const pid = Number(/ORPHAN (\d+)/.exec(r.stdout)?.[1] ?? Number.NaN);
		if (!Number.isFinite(pid)) throw new Error(`orphan.mjs printed no pid (exit ${r.code}): ${r.stdout}${r.stderr}`);
		const exitedBy = Date.now() + 300;
		await waitFor('the orphan window', async () => (Date.now() > exitedBy + 3_000 ? true : undefined), { timeoutMs: 10_000, intervalMs: 100 });
		const l = lifetimes(trace.events()).find(x => x.pid === pid);
		const last = trace.events().filter(e => e.e !== 'G').map(e => e.t).pop() ?? Date.now();
		return {
			pid,
			reparentedTo: l?.ppids[l.ppids.length - 1],
			gone: l?.gone !== undefined,
			zombieMs: l?.zombieFrom === undefined ? 0 : (l.gone ?? last) - l.zombieFrom,
		};
	};

	test('ac1-ping-only (ADR-0003 A1): /api/ping answers but every sync route is reset → the supervisor never reports ready (control: ready through the same proxy in pass mode)', async () => {
		// A second --internal network, where the proxy (not web) answers as `web` (createBack names one per run).
		const prefix = freeSubnetPrefix();
		back2 = { name: `nst-${hs.stack.suite}-back2-${runId()}`, prefix };
		podman(['network', 'create', '--internal', '--subnet', `${prefix}.0/24`, '--label', `${testLabel}=contract`, '--label', `${runLabel}=${runId()}`, back2.name]);
		const hs2: HeadlessStack = { ...hs, back: back2 };
		const proxy = containerName(hs.stack, 'pingonly');
		const user = await createUser(hs.server);
		const master = makeSecret('e2ee_master_password');
		seedDevice(hs, user, master, 'ac1-ping-only');
		let observer: string | undefined;
		let h: Headless | undefined;
		let h2: Headless | undefined;
		let volume: string | undefined;
		try {
			podman(['run', '-d', '--name', proxy, '--network', back2.name, '--ip', `${back2.prefix}.${hosts.web}`, '--network-alias', 'web',
				'--label', `${testLabel}=contract`, '--label', `${runLabel}=${runId()}`, ...m3Args,
				nodeImage, 'node', `${m3Mount}/ping-only-proxy.mjs`, `http://${hs.webBackIp}:8089`]);
			hs.stack.containers.push(proxy);
			podman(['network', 'connect', hs.back.name, proxy]);
			await waitFor('the ping-only proxy', async () => (containerLogs(proxy).includes('LISTENING') ? true : undefined), { timeoutMs: 60_000 });

			// Positive control: through the proxy in pass mode the headless reaches ready.
			observer = startObserver(hs2, 'ac1-pingonly-pass');
			h = startHeadless(hs2, { label: 'ac1-pingonly-pass', env: envFor(user), password: user.password, master, extraArgs: m3Args });
			volume = h.volume;
			await waitForReady(observer, h);
			podman(['stop', '-t', '20', h.name], { allowFail: true });
			removeKeepVolume(hs2, h);
			h = undefined;
			stopContainer(hs2, observer);

			execIn(proxy, ['sh', '-c', 'echo ping-only > /tmp/mode']);
			observer = startObserver(hs2, 'ac1-pingonly');
			h2 = startHeadless(hs2, { label: 'ac1-pingonly', env: envFor(user), password: user.password, master, volume, gate: true, extraArgs: m3Args });
			const trace = await startTrace(h2.name, gateFile);
			const started = Date.now();
			// Absence window (strategy §3), fails at the first 200. ADR-0003 A2: the supervisor's own session probe is reset, so
			// no `joplin sync` should start; the window runs until the 4th reset session login + 60 s (backoff 1, 2, 4 s: the
			// supervisor has refused four times by then). If a sync does run (the pre-A2 product), it runs until that sync
			// has ended + 60 s, bounded by the 15 min wait (≥ 4× decrypt + server start on the Pi). 300 s after start if neither anchor is seen.
			const proxyEvents = (): { t: number; mode: string; method: string; path: string; action: string }[] => containerLogs(proxy).split('\n')
				.filter(l => l.startsWith('{')).map(l => JSON.parse(l) as { t: number; mode: string; method: string; path: string; action: string });
			const sessionResets = (): number[] => proxyEvents().filter(l => l.mode === 'ping-only' && l.method === 'POST' && /\/api\/sessions$/.test(l.path) && l.action === 'reset').map(l => l.t);
			let syncEnded: number | undefined;
			const violation = await waitFor('the end of the absence window', async () => {
				const ok = healthLines(observer ?? '').find(l => l.status === 200);
				if (ok) return `reported ready while every sync route was reset: ${JSON.stringify(ok)}`;
				const syncLives = lifetimes(trace.events()).filter(l => isCliLife(l) && commandOf(l) === 'sync');
				syncEnded ??= syncLives.find(l => l.gone !== undefined)?.gone;
				// The CLI's own sync also logs in through the proxy, so reset logins anchor the window only while no sync ran.
				const fourth = sessionResets()[3];
				const end = syncLives.length > 0
					? (syncEnded !== undefined ? syncEnded + 60_000 : Number.POSITIVE_INFINITY)
					: fourth !== undefined ? fourth + 60_000 : started + 300_000;
				return Date.now() > end ? 'none' : undefined;
			}, { timeoutMs: 15 * 60_000, intervalMs: 1_000 });
			const syncs = lifetimes(trace.events()).filter(l => isCliLife(l) && commandOf(l) === 'sync');
			trace.stop();
			const pingOnly = proxyEvents().filter(l => l.mode === 'ping-only');
			writeJson(hs, 'ac1-ping-only', { syncEnded: syncEnded ?? null, started, syncs: syncs.length, health: healthLines(observer).slice(-50), proxy: pingOnly.slice(0, 200) }, [user.password, master]);
			expect(violation).toBe('none');
			// ADR-0003 A2: the session probe failed, so no `joplin sync` was started at all.
			expect(syncs.map(l => ({ pid: l.pid, first: l.first }))).toEqual([]);
			// Controls: the observer got answers; in ping-only mode pings were forwarded and session logins were attempted
			// (≥ 2: it retried) and reset.
			expect(healthLines(observer).filter(l => l.status === 503).length).toBeGreaterThan(0);
			expect(pingOnly.some(l => l.action === 'forward' && /\/api\/ping$/.test(l.path))).toBe(true);
			expect(sessionResets().length).toBeGreaterThanOrEqual(2);
		} finally {
			if (h) stopHeadless(hs2, h);
			if (h2) stopHeadless(hs2, h2);
			stopContainer(hs2, observer);
			stopContainer(hs, proxy);
			if (volume) podman(['volume', 'rm', '-f', volume], { allowFail: true });
		}
	}, 20 * 60_000);
});
