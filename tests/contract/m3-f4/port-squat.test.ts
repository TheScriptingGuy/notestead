// M3-F4 contract suite (docs/test-plans/M3-F4.md): `joplin server start` failed with EADDRINUSE on 127.0.0.1:41184 after a
// stop-the-world cycle (CI arm64 e2e 50498295859, m3-s2 ac19). The holder is not a listener: the CLI's own pre-check
// (tcp-port-used, a connect() to the port) found nothing listening, and listen() still failed. It is a client socket in the
// container's network namespace that the kernel bound to 41184 as its source port: 41184 lies inside Linux's default
// ephemeral range (32768-60999), so any loopback client may get it while no server holds it (between a cycle's stop and
// the next `server start`). Two such clients exist in the container: the stack's healthcheck (`node -e fetch(…:8090)`,
// closes first → TIME_WAIT 60 s) and the supervisor's own readiness ping to 127.0.0.1:41184 (a self-connect when the
// kernel picks 41184 as source port). Client sockets carry no SO_REUSEADDR, so the server's SO_REUSEADDR doesn't help.
//   f4-k01-*: the mechanism on this kernel and runtime, in a bare Node container with a narrowed range (both ways take the
//     port and listen() fails with EADDRINUSE); the negative control: the same with the port in ip_local_reserved_ports
//     (nothing takes it, listen() succeeds). Passes before and after the fix; it proves what f4-c02 relies on.
//   f4-c01: the headless image as run: the port the Data API listens on is not one the kernel can hand to a client
//     (outside ip_local_port_range, or reserved). Control: that listener is the Data API (/ping answers JoplinClipperServer).
//   f4-c02: the same image with the range narrowed to a window around 41184 (a magnified piece of the default range) and a
//     loopback client sweep doing what the healthcheck does, faster: the initial start and two timer cycles reach
//     `ready`, no `server start` fails with EADDRINUSE, no crash, each `server start` is reaped before the next one, and
//     the Data API serves the seeded note. Controls: the sweep's source ports all fell in the window, covered ≥ 20 of its
//     ports, and took the Data API port whenever the kernel could hand it out.
//   f4-c03 (negative control of f4-c02): the same sweep in a window that does not contain the Data API port: passes today,
//     so f4-c02's failure is the port being taken, not the narrowed range or the sweep's load.
// Every headless test writes `<id>-port-evidence.json` (sockets on the port with owners, every `server start` with pid,
// ppid, first and last seen, the holders at each EADDRINUSE) through the same scrub as every other artifact.
import { afterAll, beforeAll, describe, expect, test } from '@jest/globals';
import { spawn } from 'node:child_process';
import type { ChildProcessWithoutNullStreams } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
	createBack, createUser, dataApi, dataApiPort, deviceImage, execIn, headlessImage, makeSecret, removeBack, scrub, seedDevice,
	startHeadless, startStack, startWatcher, stopHeadless,
} from '../support/headless.ts';
import type { Back, Headless, HeadlessStack, Secret, User, Watcher, WatchReport } from '../support/headless.ts';
import { autobindable, crashLines, eaddrinuseTimes, linuxDefaultEphemeralRange, parseReservedPorts, portEvidence, readyLines } from '../support/portEvidence.ts';
import { containerLogs, createStack, exitedWith, nodeImage, podman, repoRoot, runId, runLabel, teardownStack, testLabel, waitFor } from '../support/podman.ts';
import type { Stack } from '../support/podman.ts';

const m3f4InContainer = join(repoRoot, 'tests', 'fixtures', 'm3-f4', 'in-container');
const m3f4Mount = '/opt/notestead-m3f4';
const mount = ['-v', `${m3f4InContainer}:${m3f4Mount}:ro,Z`];
const rangeFlag = (range: [number, number]): string[] => ['--sysctl', `net.ipv4.ip_local_port_range=${range[0]} ${range[1]}`];

// f4-c02's window: 200 ports of the default range around 41184 (upstream's api.port default, the port the CI run lost).
// Wide enough for the CLI's own outgoing connections to web:8089 (non-loopback TIME_WAITs are not reused), narrow enough
// that a 20 ms loopback sweep revisits every port in seconds. f4-c03's window is the next 200 ports, without 41184.
const squatWindow: [number, number] = [41084, 41283];
const controlWindow: [number, number] = [41300, 41499];

interface MechanismResult {
	range: [number, number];
	reserved: string;
	mode: string;
	client: { result: string; localPort?: number };
	tcp: { local: string; remote: string; st: string }[];
	listen: string;
}

const mechanism = (mode: 'self-connect' | 'client-time-wait', range: [number, number], reserved?: number): MechanismResult => {
	const r = podman(['run', '--rm', '--label', `${testLabel}=contract`, '--label', `${runLabel}=${runId()}`, ...rangeFlag(range),
		...(reserved === undefined ? [] : ['--sysctl', `net.ipv4.ip_local_reserved_ports=${reserved}`]), ...mount,
		nodeImage, 'node', `${m3f4Mount}/squat-mechanism.mjs`, String(dataApiPort), mode], { allowFail: true, timeoutMs: 120_000 });
	const line = r.stdout.trim().split('\n').pop() ?? '';
	if (r.code !== 0 || !line.startsWith('{')) throw new Error(`squat-mechanism ${mode} failed (exit ${r.code}): ${r.stdout}\n${r.stderr}`.slice(-2000));
	return JSON.parse(line) as MechanismResult;
};

const hexPort = (port: number): string => port.toString(16).toUpperCase().padStart(4, '0');

describe('M3-F4 the Data API port held by a client socket', () => {

	describe('the mechanism: a client socket without bind() takes the port, listen() then fails', () => {
		test('f4-k01-self-connect: connect to 127.0.0.1:41184 with nothing listening and 41184 the only even source port → the socket connects to itself, TIME_WAIT, listen EADDRINUSE', () => {
			const r = mechanism('self-connect', [dataApiPort, dataApiPort + 1]);
			expect(r.range).toEqual([dataApiPort, dataApiPort + 1]);
			expect(r.client).toEqual({ result: 'connected', localPort: dataApiPort });
			expect(r.tcp).toEqual(expect.arrayContaining([{ local: `0100007F:${hexPort(dataApiPort)}`, remote: `0100007F:${hexPort(dataApiPort)}`, st: '06' }]));
			expect(r.listen).toBe('EADDRINUSE');
		});

		test('f4-k01-client-time-wait: a healthcheck-style client process (fetch 127.0.0.1:8090, exit) gets source port 41184 → TIME_WAIT on it, listen EADDRINUSE', () => {
			const r = mechanism('client-time-wait', [dataApiPort, dataApiPort + 1]);
			expect(r.client).toEqual({ result: 'fetched', localPort: dataApiPort });
			expect(r.tcp).toEqual(expect.arrayContaining([{ local: `0100007F:${hexPort(dataApiPort)}`, remote: `0100007F:${hexPort(8090)}`, st: '06' }]));
			expect(r.listen).toBe('EADDRINUSE');
		});

		test('f4-k01-reserved (negative control): the same two clients with the port in ip_local_reserved_ports never get it, and listen succeeds', () => {
			const self = mechanism('self-connect', [dataApiPort, dataApiPort + 3], dataApiPort);
			expect(self.reserved).toBe(String(dataApiPort));
			expect(self.client).toEqual({ result: 'ECONNREFUSED' });
			expect(self.tcp).toEqual([]);
			expect(self.listen).toBe('ok');
			const tw = mechanism('client-time-wait', [dataApiPort, dataApiPort + 3], dataApiPort);
			expect(tw.client.result).toBe('fetched');
			expect(tw.client.localPort).not.toBe(dataApiPort);
			expect(tw.tcp).toEqual([]);
			expect(tw.listen).toBe('ok');
		});
	});

	interface PortFacts {
		range: [number, number];
		reserved: string;
		listeners: { family: string; address: string; port: number; inode: number; pids: number[]; argv: string[] }[];
		pings: Record<string, { status?: number; text?: string; error?: string }>;
	}

	const portFacts = (h: Headless): PortFacts => {
		const r = execIn(h.name, ['node', `${m3f4Mount}/port-facts.mjs`]);
		const line = r.stdout.trim().split('\n').pop() ?? '';
		if (r.code !== 0 || !line.startsWith('{')) throw new Error(`port-facts failed (exit ${r.code}): ${r.stdout}\n${r.stderr}`.slice(-2000));
		return JSON.parse(line) as PortFacts;
	};

	// The Data API's listener: the LISTEN socket held by a `joplin … server start` process.
	const dataApiListener = (facts: PortFacts): PortFacts['listeners'][number] | undefined => facts.listeners.find(l => {
		const i = l.argv.findIndex(a => /(^|\/)joplin(\/main\.js)?$/.test(a));
		return i >= 0 && l.argv.slice(i + 1).filter(a => !a.startsWith('-') && !a.startsWith('/')).slice(0, 2).join(' ') === 'server start';
	});

	interface SweepReport {
		connections: number;
		errors: Record<string, number>;
		localPorts: number[];
		first: number;
		last: number;
	}

	interface Sweeper {
		child: ChildProcessWithoutNullStreams;
		stop: () => Promise<SweepReport>;
	}

	const startSweeper = async (h: Headless): Promise<Sweeper> => {
		const child = spawn('podman', ['exec', '-i', h.name, 'node', `${m3f4Mount}/loopback-sweep.mjs`, '127.0.0.1', '8090', '20'], { stdio: ['pipe', 'pipe', 'pipe'] });
		let out = '';
		let errorOutput = '';
		child.stdout.on('data', (chunk: Buffer) => {
			out += chunk.toString('utf8');
		});
		child.stderr.on('data', (chunk: Buffer) => {
			errorOutput += chunk.toString('utf8');
		});
		const closed = new Promise<number | null>(resolve => child.on('close', resolve));
		await waitFor(`the loopback sweep in ${h.name}`, async () => (out.includes('SWEEPING') ? true : undefined), {
			timeoutMs: 60_000,
			failFast: () => (child.exitCode !== null ? `sweeper exited ${child.exitCode}: ${errorOutput.slice(-1000)}` : exitedWith(h.name)),
		});
		return {
			child,
			stop: async () => {
				child.stdin.end();
				const code = await closed;
				const line = out.split('\n').filter(l => l.startsWith('REPORT ')).pop();
				if (!line) throw new Error(`the sweep printed no report (exit ${code}): ${errorOutput.slice(-1000)}`);
				return JSON.parse(line.slice('REPORT '.length)) as SweepReport;
			},
		};
	};

	describe('the headless image: the Data API port can not be taken by a client in the container', () => {
		let stack: Stack | undefined;
		let back: Back | undefined;
		let hs: HeadlessStack;

		beforeAll(async () => {
			stack = createStack('m3f4', 'm3-f4');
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
			removeBack(back);
		}, 5 * 60_000);

		const envFor = (user: User): Record<string, string> => ({ JOPLIN_SERVER_URL: 'http://web:8089/joplin-server', JOPLIN_USERNAME: user.email, SYNC_INTERVAL: '30' });
		const writeJson = (label: string, value: unknown, secrets: Secret[]): void => {
			writeFileSync(join(hs.stack.logsDir, `${label}.json`), scrub(JSON.stringify(value, null, 1), secrets));
		};
		const finishWatch = async (label: string, watcher: Watcher, h: Headless, secrets: Secret[]): Promise<{ report: WatchReport; log: string }> => {
			const report = await watcher.stop();
			const log = containerLogs(h.name);
			writeJson(`${label}-port-evidence`, portEvidence(dataApiPort, report, log), secrets);
			return { report, log };
		};
		// Waits for `count` Data API starts; fails at once on EADDRINUSE, a crash, `degraded` or the container ending.
		const waitForReadies = (h: Headless, count: number): Promise<true> => waitFor(`${count} × "ready: Data API up" in ${h.name}`, async () => (readyLines(containerLogs(h.name)).length >= count ? true : undefined), {
			timeoutMs: 12 * 60_000,
			intervalMs: 1_000,
			failFast: () => {
				const log = containerLogs(h.name);
				const busy = eaddrinuseTimes(log);
				if (busy.length > 0) return `\`server start\` failed with EADDRINUSE at ${busy.map(t => new Date(t).toISOString()).join(', ')}; ${crashLines(log).slice(0, 3).join(' | ')}`;
				const crashes = crashLines(log);
				if (crashes.length > 0) return `the supervisor logged: ${crashes.slice(0, 3).join(' | ')}`;
				return exitedWith(h.name);
			},
		});

		test('f4-c01: the Data API listens on a port outside the container\'s ip_local_port_range or in ip_local_reserved_ports (control: it is the Data API)', async () => {
			const user = await createUser(hs.server);
			let h: Headless | undefined;
			try {
				h = startHeadless(hs, { label: 'f4c01', env: envFor(user), password: user.password, master: null, extraArgs: mount });
				await waitForReadies(h, 1);
				const facts = portFacts(h);
				writeJson('f4-c01-port-facts', facts, [user.password]);
				const listener = dataApiListener(facts);
				expect(listener).toBeDefined();
				const port = listener?.port ?? -1;
				// Control: the listener held by `server start` on 127.0.0.1 is the Data API.
				expect({ address: listener?.address, ping: facts.pings[String(port)] }).toEqual({ address: '127.0.0.1', ping: { status: 200, text: 'JoplinClipperServer' } });
				// The container runs with the kernel's default range (no sysctl from the test): the case every deployment has.
				expect(facts.range).toEqual(linuxDefaultEphemeralRange);
				const reserved = parseReservedPorts(facts.reserved);
				expect({ port, range: facts.range, reserved: facts.reserved, autobindable: autobindable(port, facts.range, reserved) })
					.toEqual({ port, range: facts.range, reserved: facts.reserved, autobindable: false });
			} finally {
				stopHeadless(hs, h);
			}
		}, 30 * 60_000);

		interface SweepRun {
			facts: PortFacts;
			sweep: SweepReport;
			report: WatchReport;
			log: string;
			note: ReturnType<typeof dataApi>;
			seededNote: { title: string; body: string };
		}

		// The initial start and two timer cycles with the range narrowed to `window` and the loopback sweep running throughout.
		const sweepRun = async (id: string, window: [number, number]): Promise<SweepRun> => {
			const user = await createUser(hs.server);
			const master = makeSecret('e2ee_master_password');
			const seeded = seedDevice(hs, user, master, id);
			const secrets = [user.password, master];
			let h: Headless | undefined;
			let watcher: Watcher | undefined;
			let sweeper: Sweeper | undefined;
			try {
				h = startHeadless(hs, { label: id, env: envFor(user), password: user.password, master, gate: true, extraArgs: [...rangeFlag(window), ...mount] });
				watcher = await startWatcher(h, [], { ports: [dataApiPort] });
				sweeper = await startSweeper(h);
				await waitForReadies(h, 3);
				const sweep = await sweeper.stop();
				sweeper = undefined;
				const facts = portFacts(h);
				const { report, log } = await finishWatch(id, watcher, h, secrets);
				watcher = undefined;
				const note = dataApi(h, `/notes/${seeded.notes[0].id}?fields=id,title,body`);
				writeJson(`${id}-sweep`, { window, sweep, facts }, secrets);
				return { facts, sweep, report, log, note, seededNote: seeded.notes[0] };
			} finally {
				if (sweeper) await sweeper.stop().then(sweep => writeJson(`${id}-sweep`, { window, sweep }, secrets)).catch(() => undefined);
				if (watcher && h) await finishWatch(id, watcher, h, secrets).catch(() => undefined);
				stopHeadless(hs, h);
			}
		};

		const expectHealthyRun = (run: SweepRun): void => {
			const evidence = portEvidence(dataApiPort, run.report, run.log);
			expect(eaddrinuseTimes(run.log).map(t => new Date(t).toISOString())).toEqual([]);
			expect(crashLines(run.log)).toEqual([]);
			expect(readyLines(run.log).length).toBeGreaterThanOrEqual(3);
			// Each `server start` was reaped before the next started, and the supervisor (one parent) started all of them.
			expect(evidence.overlaps).toEqual([]);
			expect(evidence.strayListeners).toEqual([]);
			expect(evidence.serverStarts.length).toBeGreaterThanOrEqual(3);
			// Control: the watcher saw the Data API's listener (the socket watch works).
			expect(evidence.sockets.filter(s => s.kind === 'listener').length).toBeGreaterThanOrEqual(1);
			expect(new Set(evidence.serverStarts.map(s => s.ppid)).size).toBe(1);
			// Data level: the Data API serves the seeded E2EE note, decrypted.
			expect({ status: run.note.status, body: run.note.body }).toEqual({ status: 200, body: expect.objectContaining({ title: run.seededNote.title, body: run.seededNote.body }) as unknown });
		};

		const expectSweepCovered = (run: SweepRun, window: [number, number]): void => {
		// Controls: the narrowed range applied, the sweep's source ports all came from it and covered a good part of it.
			expect(run.facts.range).toEqual(window);
			expect(run.sweep.connections).toBeGreaterThanOrEqual(500);
			expect(run.sweep.localPorts.filter(p => p < window[0] || p > window[1])).toEqual([]);
			expect(run.sweep.localPorts.length).toBeGreaterThanOrEqual(20);
		};

		test('f4-c02: with the range narrowed around 41184 and a loopback client sweep, the initial start and two cycles reach ready; no EADDRINUSE, no crash; each server start reaped before the next; the seeded note is served', async () => {
			expect(squatWindow[0] >= linuxDefaultEphemeralRange[0] && squatWindow[1] <= linuxDefaultEphemeralRange[1] && squatWindow[0] <= dataApiPort && dataApiPort <= squatWindow[1]).toBe(true);
			const run = await sweepRun('f4-c02', squatWindow);
			expectHealthyRun(run);
			expectSweepCovered(run, squatWindow);
			// Control: whenever the kernel could hand out the Data API port, the sweep did take it (the squat was exercised).
			const port = dataApiListener(run.facts)?.port ?? -1;
			if (autobindable(port, run.facts.range, parseReservedPorts(run.facts.reserved))) expect(run.sweep.localPorts).toContain(port);
		}, 40 * 60_000);

		test('f4-c03 (negative control): the same sweep in a window without the Data API port: ready three times, no EADDRINUSE, no crash, the note is served', async () => {
			expect(controlWindow[0] > dataApiPort || controlWindow[1] < dataApiPort).toBe(true);
			const run = await sweepRun('f4-c03', controlWindow);
			expectHealthyRun(run);
			expectSweepCovered(run, controlWindow);
			expect(run.sweep.localPorts).not.toContain(dataApiListener(run.facts)?.port ?? -1);
		}, 40 * 60_000);
	});

});
