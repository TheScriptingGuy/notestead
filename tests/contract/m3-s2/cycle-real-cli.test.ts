// M3-S2 with the REAL pinned CLI (docs/test-plans/M3-S2.md; docs/backlog/M3.md M3-AC3 "integration with the real CLI",
// M3-AC4 contract). Real components over real HTTP: a throwaway joplin/server at the pin and the `web` image (its
// internal listener :8089, published on 127.0.0.1), an E2EE account seeded by the "other device" fixture, and the real
// supervisor (runSupervisor) driving the real CLI (packages/headless/node_modules/joplin) as child processes. The
// supervisor runs in this process because M3-S2 has no HTTP Data API surface yet (the gateway is M3-S6, MCP is M4):
// Data API calls go through strategy.withApi, which is what those surfaces will use (§Interpretations I3).
// The CLI runner is wrapped to record every start, signal and exit (it is the supervisor's own CliRunner otherwise).
//   c01 (AC3) one cycle, real CLI: 1 mutex → check → 2 drain (an in-flight call holds the stop) → 3 stop → 4 sync →
//       5 decrypt → 6 server start with a new token (one `config --import` after the stop) → 7 /ping → 8 release; a note
//       written before the cycle is on the server after it (and was not before: control).
//   c02 (AC3) triggers with the real CLI (SYNC_INTERVAL=60): the timer starts a cycle; a write starts one WRITE_DEBOUNCE
//       (30 s) later and its note reaches the server; sync_now during a cycle joins it, no second cycle.
//   c03 (AC4) ten cycles: the Data API's outage per cycle has p95 ≤ 34 s (Pi bound, S3 fixture: small delta); calls made
//       all along (three readers) are never failed, and in every outage ≥ 1 call issued while the API was down was
//       queued and answered after it with the seeded note (D1).
//   c04 (AC4 NEG) CYCLE_QUEUE_TIMEOUT=1 and an artificially slow sync (tests/fixtures/m3-s2/slow-cli.mjs): a queued
//       call is refused with 503, an integer Retry-After in [5, 60] and the "Notestead is syncing" body; its function
//       never ran. Control: after the cycle the same call returns 200.
import { afterAll, beforeAll, describe, expect, test } from '@jest/globals';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import type { Server } from 'node:http';
import { createServer } from 'node:net';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CliRunner } from '../../../packages/headless/src/cliRunner.ts';
import type { CliProcess } from '../../../packages/headless/src/cliRunner.ts';
import { Redactor } from '../../../packages/headless/src/redact.ts';
import * as supervisorModule from '../../../packages/headless/src/supervisor.ts';
import { holdsFor } from '../../support/poll.ts';
import { createBack, createUser, deviceImage, makeSecret, removeBack, scrub, seedDevice, serverItem, startStack } from '../support/headless.ts';
import type { Back, HeadlessStack, Secret, Seeded, User } from '../support/headless.ts';
import { createStack, repoRoot, teardownStack, waitFor } from '../support/podman.ts';
import type { Stack } from '../support/podman.ts';

const realCli = join(repoRoot, 'packages', 'headless', 'node_modules', 'joplin', 'main.js');
const slowCli = join(repoRoot, 'tests', 'fixtures', 'm3-s2', 'slow-cli.mjs');
// M3-AC4: 2 × the S3 median outage on the Pi (~16.6 s).
const outageP95BoundMs = 34_000;

interface Api {
	baseUrl: string;
	token: string;
}

interface Rejection {
	status?: number;
	retryAfter?: number;
	body?: { error?: string };
}

interface ExpectedSupervisor {
	strategy: {
		status(): { state: string; lastSync?: string };
		requestSync(reason: 'timer' | 'write' | 'manual'): Promise<unknown>;
		withApi?: <T>(fn: (api: Api) => Promise<T>, options?: { write?: boolean }) => Promise<T>;
	};
	health: Server;
	shutdown: (code?: number) => Promise<void>;
	triggers?: { request: (reason: 'timer' | 'write' | 'manual') => Promise<unknown> };
}

const runSupervisor = supervisorModule.runSupervisor as unknown as (options: Record<string, unknown>) => Promise<ExpectedSupervisor | null>;

interface Ev {
	t: number;
	kind: 'start' | 'exit' | 'signal';
	name: string;
	pid?: number;
	code?: number | null;
	signal?: string | null;
}

const commandName = (command: string[]): string => command.filter(a => !a.startsWith('-')).join(' ');

// The supervisor's CliRunner, recording every start, stop request and exit (exit recorded before the supervisor's own
// continuation runs: this .then is registered first).
const recording = (runner: CliRunner, events: Ev[]): { start: (command: string[], input?: string) => CliProcess } => ({
	start: (command, input) => {
		const name = commandName(command);
		const p = runner.start(command, input);
		events.push({ t: Date.now(), kind: 'start', name, pid: p.pid });
		void p.exited.then(e => events.push({ t: Date.now(), kind: 'exit', name, pid: p.pid, code: e.code, signal: e.signal }));
		return { ...p, stop: (graceMs?: number) => {
			if (p.isRunning()) events.push({ t: Date.now(), kind: 'signal', name, pid: p.pid });
			return p.stop(graceMs);
		} };
	},
});

const freePort = (): Promise<number> => new Promise((resolve, reject) => {
	const srv = createServer();
	srv.once('error', reject);
	srv.listen(0, '127.0.0.1', () => {
		const { port } = srv.address() as AddressInfo;
		srv.close(() => resolve(port));
	});
});

interface Running {
	sup: ExpectedSupervisor;
	events: Ev[];
	lines: string[];
	dir: string;
	port: number;
	withApi: <T>(fn: (api: Api) => Promise<T>, options?: { write?: boolean }) => Promise<T>;
}

describe('M3-S2 cycles with the real CLI and a throwaway server (in-process supervisor)', () => {
	let stack: Stack | undefined;
	let back: Back | undefined;
	let hs: HeadlessStack;
	let user: User;
	let master: Secret;
	let seeded: Seeded;
	const running: Running[] = [];

	beforeAll(async () => {
		stack = createStack('m3s2cli', 'm3-s2');
		back = createBack(stack);
		hs = await startStack(stack, back);
		deviceImage();
		user = await createUser(hs.server);
		master = makeSecret('e2ee_master_password');
		seeded = seedDevice(hs, user, master, 'm3s2-cli');
	}, 60 * 60_000);

	afterAll(async () => {
		for (const r of running) {
			await r.sup.shutdown(0).catch(() => undefined);
			if (stack) writeFileSync(join(stack.logsDir, `supervisor-${running.indexOf(r)}.log`), scrub(r.lines.join('\n'), [user.password, master]));
			rmSync(r.dir, { recursive: true, force: true });
		}
		teardownStack(stack);
		removeBack(back);
	}, 5 * 60_000);

	const boot = async (label: string, env: Record<string, string>, binPath = realCli): Promise<Running> => {
		const dir = mkdtempSync(join(tmpdir(), `m3s2-${label}-`));
		const profileDir = join(dir, 'profile');
		const secretsDir = join(dir, 'secrets');
		mkdirSync(secretsDir);
		writeFileSync(join(secretsDir, 'joplin_password'), `${user.password.value}\n`);
		writeFileSync(join(secretsDir, 'e2ee_master_password'), master.value);
		const events: Ev[] = [];
		const lines: string[] = [];
		const redactor = new Redactor();
		redactor.addSecret(user.password.value);
		redactor.addSecret(master.value);
		mkdirSync(profileDir, { recursive: true, mode: 0o700 });
		const runner = new CliRunner({ nodePath: process.execPath, binPath, profileDir, redactor, log: line => lines.push(`${new Date().toISOString()} ${line}`), env: process.env });
		const port = await freePort();
		const sup = await runSupervisor({
			env: { JOPLIN_SERVER_URL: `http://127.0.0.1:${hs.web.internalPort}/joplin-server`, JOPLIN_USERNAME: user.email, PATH: process.env.PATH, HOME: process.env.HOME, ...env },
			cliBinPath: binPath,
			cli: recording(runner, events),
			secretsDir,
			profileDir,
			healthHost: '127.0.0.1',
			healthPort: 0,
			dataApiPort: port,
			pid: 4242,
			write: (line: string) => lines.push(line),
			exit: () => undefined,
		});
		if (!sup) throw new Error(`runSupervisor returned null; log:\n${lines.join('\n')}`);
		const r: Running = {
			sup, events, lines, dir, port,
			withApi: (fn, options) => {
				if (typeof sup.strategy.withApi !== 'function') throw new Error('Missing feature (M3-S2 test plan §Seams): strategy.withApi(fn, { write? }) does not exist');
				return sup.strategy.withApi(fn, options);
			},
		};
		running.push(r);
		await waitFor(`${label}: the supervisor serving (initial sync and decrypt with the real CLI)`, async () => (sup.strategy.status().state === 'serving' ? true : undefined), { timeoutMs: 10 * 60_000, intervalMs: 500 })
			.catch(error => {
				throw new Error(`${(error as Error).message}; state ${sup.strategy.status().state}; log tail:\n${scrub(lines.slice(-20).join('\n'), [user.password, master])}`);
			});
		return r;
	};

	const getNote = (r: Running, id: string): Promise<{ status: number; title?: string; token: string }> => r.withApi(async api => {
		const res = await fetch(`${api.baseUrl}/notes/${id}?fields=id,title&token=${encodeURIComponent(api.token)}`, { signal: AbortSignal.timeout(30_000) });
		const body = await res.json() as { title?: string };
		return { status: res.status, title: body.title, token: api.token };
	});

	const createNote = (r: Running, title: string): Promise<string> => r.withApi(async api => {
		const folders = await (await fetch(`${api.baseUrl}/folders?token=${encodeURIComponent(api.token)}`, { signal: AbortSignal.timeout(30_000) })).json() as { items: { id: string; title: string }[] };
		const folder = folders.items.find(f => f.title === seeded.folder);
		if (!folder) throw new Error(`the seeded folder is not in the Data API: ${JSON.stringify(folders.items.map(f => f.title))}`);
		const res = await fetch(`${api.baseUrl}/notes?token=${encodeURIComponent(api.token)}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ title, parent_id: folder.id, body: 'M3-S2 write' }), signal: AbortSignal.timeout(30_000) });
		const note = await res.json() as { id?: string };
		if (res.status !== 200 || !note.id) throw new Error(`POST /notes returned ${res.status}`);
		return note.id;
	}, { write: true });

	const onServer = async (id: string): Promise<boolean> => (await serverItem(hs.server, user, id)).status === 200;

	test('c01 (M3-AC3) one cycle with the real CLI runs strictly 1–8; a note written before it reaches the server', async () => {
		const r = await boot('c01', { SYNC_INTERVAL: '3600' });
		const written = await createNote(r, 'M3-S2 c01 note');
		expect(await onServer(written)).toBe(false); // control: not on the server before the cycle
		const before = await getNote(r, seeded.notes[0].id);
		expect({ status: before.status, title: before.title }).toEqual({ status: 200, title: seeded.notes[0].title });

		let release: () => void = () => {};
		const held = new Promise<void>(resolve => {
			release = resolve;
		});
		let inflightToken = '';
		const inflight = r.withApi(async api => {
			inflightToken = api.token;
			await held;
		});
		const m = r.events.length;
		void r.sup.strategy.requestSync('manual');
		// The mutex is taken and the drain waits for the in-flight call: for 3 s the server is not stopped, and a call made
		// 1 s in (the cycle has started: its check takes well under a second) is queued.
		const noStop = async (): Promise<string | undefined> => (r.events.slice(m).some(e => e.kind === 'signal') ? 'the server was signalled during the drain' : undefined);
		await holdsFor('no stop while a call is in flight', noStop, { windowMs: 1_000, intervalMs: 50 });
		const queued = getNote(r, seeded.notes[0].id);
		await holdsFor('no stop while a call is in flight', noStop, { windowMs: 2_000, intervalMs: 50 });
		const releasedAt = Date.now();
		release();
		await inflight;
		const after = await queued;
		await waitFor('serving again', async () => (r.sup.strategy.status().state === 'serving' ? true : undefined), { timeoutMs: 5 * 60_000, intervalMs: 200 });

		const cycle = r.events.slice(m).map(e => `${e.kind} ${e.name}`);
		expect(cycle.filter(e => !e.endsWith(' config'))).toEqual([
			'signal server start', 'exit server start',
			'start sync', 'exit sync',
			'start e2ee decrypt', 'exit e2ee decrypt',
			'start server start',
		]);
		const importAt = cycle.indexOf('start config');
		expect({ imports: cycle.filter(e => e === 'start config').length, afterOldExit: importAt > cycle.indexOf('exit server start'), beforeNewStart: importAt < cycle.indexOf('start server start') })
			.toEqual({ imports: 1, afterOldExit: true, beforeNewStart: true });
		const signalled = r.events.slice(m).find(e => e.kind === 'signal');
		expect((signalled?.t ?? 0) >= releasedAt).toBe(true);
		// 6-8: the queued call ran on the new server (a new token the server accepted) with the seeded note, decrypted.
		expect({ status: after.status, title: after.title, newToken: after.token !== inflightToken }).toEqual({ status: 200, title: seeded.notes[0].title, newToken: true });
		const exits = r.events.slice(m).filter(e => e.kind === 'exit' && e.name !== 'server start');
		expect(exits.map(e => ({ name: e.name, code: e.code }))).toEqual(exits.map(e => ({ name: e.name, code: 0 })));
		// The sync really ran: the note written before the cycle is on the server now.
		expect(await onServer(written)).toBe(true);
	}, 30 * 60_000);

	test('c02 (M3-AC3) triggers with the real CLI: the timer (120 s) starts a cycle; sync_now during a cycle joins it; a write starts one 30 s later and reaches the server', async () => {
		// 120 s: the next timer cycle is due after the write's debounce has fired, whichever end of a cycle the timer counts from.
		const r = await boot('c02', { SYNC_INTERVAL: '120', WRITE_DEBOUNCE: '30' });
		if (!r.sup.triggers) throw new Error('Missing feature (M3-S2 test plan §Seams): supervisor.triggers.request(reason) does not exist');
		const servedAt = Date.now();
		const syncStarts = (since: number): Ev[] => r.events.filter(e => e.kind === 'start' && e.name === 'sync' && e.t >= since);
		// The timer.
		const timerSync = await waitFor('a timer cycle', async () => syncStarts(servedAt)[0], { timeoutMs: 3 * 60_000, intervalMs: 200 });
		expect(timerSync.t - servedAt).toBeGreaterThanOrEqual(120_000 - 1_000);
		expect(timerSync.t - servedAt).toBeLessThanOrEqual(120_000 + 15_000);
		// sync_now during that cycle joins it: both requests resolve when it ends, and no other cycle follows within 25 s.
		const joined = [r.sup.triggers.request('manual'), r.sup.triggers.request('manual')];
		await Promise.all(joined);
		expect(r.sup.strategy.status().state).toBe('serving');
		await holdsFor('no second cycle for the joined sync_now', async () => (syncStarts(timerSync.t + 1).length > 0 ? 'another sync started' : undefined), { windowMs: 25_000, intervalMs: 200 });
		// A write: a cycle 30 s after it (the timer is due later), and the note reaches the server.
		const wroteAt = Date.now();
		const written = await createNote(r, 'M3-S2 c02 note');
		const writeSync = await waitFor('the write-debounced cycle', async () => syncStarts(wroteAt)[0], { timeoutMs: 3 * 60_000, intervalMs: 200 });
		expect(writeSync.t - wroteAt).toBeGreaterThanOrEqual(30_000 - 1_000);
		expect(writeSync.t - wroteAt).toBeLessThanOrEqual(30_000 + 15_000);
		await waitFor('the written note on the server', async () => (await onServer(written) ? true : undefined), { timeoutMs: 3 * 60_000, intervalMs: 2_000 });
	}, 30 * 60_000);

	test('c03 (M3-AC4) ten cycles: outage per cycle p95 ≤ 34 s; calls made all along are queued, none lost, each returns the seeded note', async () => {
		const r = await boot('c03', { SYNC_INTERVAL: '3600' });
		const probe = await getNote(r, seeded.notes[0].id); // the seam exists before the long part starts
		expect(probe.status).toBe(200);
		let done = false;
		const samples: { t: number; up: boolean }[] = [];
		const pinger = waitFor('the /ping sampler', async () => {
			let up = false;
			try {
				up = (await (await fetch(`http://127.0.0.1:${r.port}/ping`, { signal: AbortSignal.timeout(1_000) })).text()) === 'JoplinClipperServer';
			} catch {
				up = false;
			}
			samples.push({ t: Date.now(), up });
			return done ? true : undefined;
		}, { timeoutMs: 40 * 60_000, intervalMs: 100 });
		// Three readers, each one call at a time with 250 ms between its calls (D1: a single serial reader spends a whole
		// outage inside its one queued call, so a call count measures the reader, not the queue).
		const calls: { issuedAt: number; returnedAt: number; status?: number; title?: string; error?: string }[] = [];
		const readers = [0, 1, 2].map(k => waitFor(`reader ${k}`, async () => {
			const issuedAt = Date.now();
			try {
				const n = await getNote(r, seeded.notes[0].id);
				calls.push({ issuedAt, returnedAt: Date.now(), status: n.status, title: n.title });
			} catch (error) {
				calls.push({ issuedAt, returnedAt: Date.now(), error: String(error) });
			}
			return done ? true : undefined;
		}, { timeoutMs: 40 * 60_000, intervalMs: 250 + 80 * k }));
		// Ten back-to-back cycles. After each one resolves, wait until the sampler has seen /ping up before requesting the
		// next: the up window between two chained cycles is only the next one's target check (~100 ms on x64), about the
		// sampler interval, so without this two outages can merge into one (x64 CI run 50437287910: 9 outages, the first
		// 9 313 ms = two cycles). The wait is a condition, not a sleep, and it changes nothing the assertions measure.
		const sm = r.events.length;
		for (let i = 0; i < 10; i++) {
			await r.sup.strategy.requestSync('manual');
			const resolvedAt = Date.now();
			await waitFor(`the sampler sees /ping up after cycle ${i + 1}`, async () => (samples.some(x => x.up && x.t > resolvedAt) ? true : undefined), { timeoutMs: 10_000, intervalMs: 20 });
		}
		// Cross-check from the CLI's own events: exactly ten new servers were started by these cycles.
		const serversStarted = r.events.slice(sm).filter(e => e.kind === 'start' && e.name === 'server start').length;
		done = true;
		await Promise.all([pinger, ...readers]);

		// Outages from the /ping samples: [first down sample, last down sample], and the up samples around them.
		const outages: { lastUp: number; firstDown: number; lastDown: number; firstUp: number }[] = [];
		let lastUp = samples[0]?.t ?? 0;
		let open: { lastUp: number; firstDown: number; lastDown: number } | undefined;
		for (const s of samples) {
			if (!s.up) {
				if (open) open.lastDown = s.t;
				else open = { lastUp, firstDown: s.t, lastDown: s.t };
			} else {
				if (open) outages.push({ ...open, firstUp: s.t });
				open = undefined;
				lastUp = s.t;
			}
		}
		const durations = outages.map(o => o.firstUp - o.lastUp);
		const sorted = [...durations].sort((x, y) => x - y);
		const p95 = sorted[Math.ceil(0.95 * sorted.length) - 1];
		// Queued, not failed: per outage, the calls issued while the Data API was down (between two down samples) that
		// returned after its last down sample, i.e. that waited for the cycle and were then answered.
		const queuedPerOutage = outages.map(o => calls.filter(c => c.issuedAt >= o.firstDown && c.issuedAt <= o.lastDown && c.returnedAt > o.lastDown && c.status === 200 && c.title === seeded.notes[0].title).length);
		if (stack) writeFileSync(join(stack.logsDir, 'c03-outages.json'), JSON.stringify({ outages, durations, p95, queuedPerOutage, calls: calls.length, failures: calls.filter(c => c.status !== 200 || c.title !== seeded.notes[0].title) }, null, 1));
		expect({ outages: outages.length, serversStarted }).toEqual({ outages: 10, serversStarted: 10 });
		expect(p95).toBeLessThanOrEqual(outageP95BoundMs);
		expect(queuedPerOutage.filter(n => n < 1)).toEqual([]);
		expect(calls.filter(c => c.status !== 200 || c.title !== seeded.notes[0].title)).toEqual([]);
	}, 40 * 60_000);

	test('c04 (M3-AC4 NEG) CYCLE_QUEUE_TIMEOUT=1 and an artificially slow sync: a queued call is refused with 503 and Retry-After, its function never runs; control: 200 after the cycle', async () => {
		const r = await boot('c04', { SYNC_INTERVAL: '3600', CYCLE_QUEUE_TIMEOUT: '1' }, slowCli);
		writeFileSync(join(r.dir, 'slow-cli.json'), JSON.stringify({ syncDelayMs: 15_000 }));
		const m = r.events.length;
		const cycle = r.sup.strategy.requestSync('manual');
		await waitFor('the old server stopped', async () => (r.events.slice(m).some(e => e.kind === 'exit' && e.name === 'server start') ? true : undefined), { timeoutMs: 60_000, intervalMs: 50 });
		let ran = false;
		const t0 = Date.now();
		const outcome = await r.withApi(async () => {
			ran = true;
			return 'ran';
		}).then(value => ({ value, rejection: undefined as Rejection | undefined }), (error: unknown) => ({ value: undefined, rejection: error as Rejection }));
		const waitedMs = Date.now() - t0;
		expect(ran).toBe(false);
		expect(outcome.rejection).toBeDefined();
		expect(waitedMs).toBeGreaterThanOrEqual(1_000 - 50);
		expect(waitedMs).toBeLessThanOrEqual(1_000 + 2_000);
		const ra = outcome.rejection?.retryAfter ?? Number.NaN;
		expect({ status: outcome.rejection?.status, integer: Number.isInteger(ra), inRange: ra >= 5 && ra <= 60 }).toEqual({ status: 503, integer: true, inRange: true });
		expect(outcome.rejection?.body?.error).toMatch(/Notestead is syncing/);
		expect(outcome.rejection?.body?.error).toContain(`retry in ${ra} s`);
		writeFileSync(join(r.dir, 'slow-cli.json'), JSON.stringify({ syncDelayMs: 0 }));
		await cycle;
		const control = await getNote(r, seeded.notes[0].id);
		expect({ status: control.status, title: control.title }).toEqual({ status: 200, title: seeded.notes[0].title });
	}, 30 * 60_000);
});
