// Unit harness for M3-S2 (docs/test-plans/M3-S2.md): the real supervisor (runSupervisor) under Jest's fake timers with a
// pinned clock, the scripted FakeCli of M3-S1 (tests/unit/m3-s1/support/fakeCli.ts; no process is spawned) and the
// supervisor's own health server read over real HTTP (/healthz, /status).
// The seams M3-S2 adds (test plan §Seams) are declared here and the module is cast to them, so a missing seam fails each
// test with a message naming it instead of failing the type check:
//   - env SYNC_INTERVAL, WRITE_DEBOUNCE, CYCLE_QUEUE_TIMEOUT, HEALTH_STALL_AFTER (whole seconds);
//   - strategy.withApi(fn, { write? }) → fn(api) with api.baseUrl and api.token; queues while the Data API is down;
//     after CYCLE_QUEUE_TIMEOUT it rejects with { status: 503, retryAfter, body: { error } };
//   - supervisor.triggers.request(reason): the trigger scheduler (timer, write debounce, sync_now = 'manual'), cycles
//     at least 30 s apart (ADR-0003 A2); strategy.requestSync stays unthrottled;
//   - GET /status on the health server: { apiUp, outageSince?, lastSync: { startedAt, finishedAt, result, error? } } (A7 §5).
import { expect, jest } from '@jest/globals';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { get } from 'node:http';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as supervisorModule from '../../../../packages/headless/src/supervisor.ts';
import { FakeCli, healthy, syncCompleted } from '../../m3-s1/support/fakeCli.ts';
import type { Behaviour, CliEvent, FakeProcess } from '../../m3-s1/support/fakeCli.ts';

export { FakeCli, healthy, syncCompleted };
export type { Behaviour, CliEvent, FakeProcess };

export interface Probe {
	ok: boolean;
	detail: string;
}

export interface Api {
	baseUrl: string;
	token: string;
}

export interface SyncingRejection {
	status: number;
	retryAfter: number;
	body: { error: string };
	message: string;
}

export type Reason = 'timer' | 'write' | 'manual';

export interface ExpectedStrategy {
	status(): { state: string; lastSync?: string };
	requestSync(reason: Reason): Promise<unknown>;
	withApi?: <T>(fn: (api: Api) => Promise<T>, options?: { write?: boolean }) => Promise<T>;
}

export interface ExpectedSupervisor {
	strategy: ExpectedStrategy;
	health: Server;
	started: Promise<void>;
	shutdown: (code?: number) => Promise<void>;
	triggers?: { request: (reason: Reason) => Promise<unknown> };
}

interface ExpectedOptions {
	env: NodeJS.ProcessEnv;
	cliBinPath: string;
	cli: FakeCli;
	pingApi: () => Promise<Probe>;
	pingTarget: (phase?: 'before' | 'after') => Promise<Probe>;
	secretsDir: string;
	profileDir: string;
	healthHost: string;
	healthPort: number;
	dataApiPort: number;
	pid: number;
	write: (line: string) => void;
	exit: (code: number) => void;
}

const runSupervisor = supervisorModule.runSupervisor as unknown as (options: ExpectedOptions) => Promise<ExpectedSupervisor | null>;

export const pinned = new Date('2026-12-18T08:00:00.000Z');
// Allowed lateness of a timer-driven step (the nominal delay is a lower bound).
export const slackMs = 250;

export const advance = async (ms: number): Promise<void> => {
	await jest.advanceTimersByTimeAsync(ms);
};

export interface HttpAnswer {
	status: number;
	headers: Record<string, string | string[] | undefined>;
	body: Record<string, unknown>;
}

export const getJson = (server: Server, path: string): Promise<HttpAnswer> => new Promise((resolve, reject) => {
	const { port } = server.address() as AddressInfo;
	const req = get({ host: '127.0.0.1', port, path, agent: false }, res => {
		let text = '';
		res.setEncoding('utf8');
		res.on('data', chunk => {
			text += chunk;
		});
		res.on('end', () => {
			try {
				resolve({ status: res.statusCode ?? 0, headers: res.headers, body: JSON.parse(text) as Record<string, unknown> });
			} catch (error) {
				reject(new Error(`${path} answered ${res.statusCode} with a body that is not JSON: ${text.slice(0, 200)} (${String(error)})`));
			}
		});
	});
	req.on('error', reject);
});

export interface CheckCall {
	t: number;
	phase: string;
	state: string;
}

export interface Ctx {
	sup: ExpectedSupervisor;
	cli: FakeCli;
	lines: string[];
	exits: { code: number; t: number }[];
	// Every target check (the injected pingTarget): its time, phase and the supervisor's state at that moment.
	checks: CheckCall[];
	state: () => string;
	healthz: () => Promise<HttpAnswer>;
	status: () => Promise<HttpAnswer>;
	untilState: (wanted: string, withinMs: number) => Promise<number>;
	withApi: <T>(fn: (api: Api) => Promise<T>, options?: { write?: boolean }) => Promise<T>;
	trigger: (reason: Reason) => Promise<unknown>;
	mark: () => number;
	startsSince: (m: number) => CliEvent[];
	// The api.token of each `config --import` (in order) and the token each `server start` was started with.
	importedTokens: () => string[];
	serverTokens: () => string[];
	// M3-S4: the CLI profile directory the supervisor was given, and the secret values written to the secret files.
	profileDir: string;
	secretValues: { syncPassword: string; masterPassword: string | null };
}

export interface BootOptions {
	script?: (name: string, n: number) => Behaviour;
	env?: Record<string, string>;
	// The target check; true = passes; may be async (a slow check, ADR-0003 A7 §2). Default: always passes.
	target?: (phase: string) => Probe | boolean | Promise<Probe | boolean>;
	// M3-S3: extra runSupervisor options (seams such as probeSearchIndex, probeResource), passed through as given.
	options?: Record<string, unknown>;
	// M3-S3 (ADR-0003 A9 §5): the e2ee_master_password secret file's content; null = no file. Default: a value.
	masterSecret?: string | null;
	// M3-S4 (M3-AC7): runs before runSupervisor with the profile path (for example to pre-create it with another mode).
	prepareProfile?: (profileDir: string) => void;
	// M3-S6: further secret files (name → content) in the secrets directory, for example `gateway_token`.
	secrets?: Record<string, string>;
}

export interface Harness {
	boot: (options?: BootOptions) => Promise<Ctx>;
	// For afterEach.
	cleanup: () => Promise<void>;
	// Boots expecting a refusal (configuration error): returns the exit codes, log and whether a CLI command ran.
	// `options`: extra runSupervisor options (seams), as BootOptions.options (M5-S1: mcpPackageJsonPath).
	bootRefused: (env: Record<string, string>, masterSecret?: string | null, secrets?: Record<string, string>, options?: Record<string, unknown>) => Promise<{ exits: number[]; lines: string[]; cliStarts: number; returned: boolean }>;
}

// The secret files' values (the sync password file ends with one newline, which the supervisor strips).
const syncPasswordValue = 'nstm3s2syncpw Δ$x!';
const defaultMasterSecret = 'nstm3s2masterpw Δ$x!';

export const makeHarness = (prefix: string): Harness => {
	let dir = '';
	let sup: ExpectedSupervisor | null = null;

	const prepare = (masterSecret: string | null = defaultMasterSecret, secrets: Record<string, string> = {}): { secretsDir: string; profileDir: string } => {
		jest.useFakeTimers({ now: pinned, doNotFake: ['nextTick', 'setImmediate', 'queueMicrotask'] });
		dir = mkdtempSync(join(tmpdir(), `${prefix}-`));
		const secretsDir = join(dir, 'secrets');
		const profileDir = join(dir, 'data', 'profile');
		mkdirSync(secretsDir);
		writeFileSync(join(secretsDir, 'joplin_password'), `${syncPasswordValue}\n`);
		if (masterSecret !== null) writeFileSync(join(secretsDir, 'e2ee_master_password'), masterSecret);
		for (const [name, content] of Object.entries(secrets)) writeFileSync(join(secretsDir, name), content);
		return { secretsDir, profileDir };
	};

	const baseEnv = { JOPLIN_SERVER_URL: 'http://web:8089/joplin-server', JOPLIN_USERNAME: 'm3s2@example.com', PATH: process.env.PATH };

	const boot = async (options: BootOptions = {}): Promise<Ctx> => {
		const { secretsDir, profileDir } = prepare(options.masterSecret, options.secrets);
		options.prepareProfile?.(profileDir);
		const lines: string[] = [];
		const exits: { code: number; t: number }[] = [];
		const checks: CheckCall[] = [];
		const cli = new FakeCli(options.script ?? healthy);
		const target = options.target ?? (() => true);
		const s = await runSupervisor({
			env: { ...baseEnv, ...(options.env ?? {}) },
			cliBinPath: join(dir, 'no-such-joplin-the-cli-seam-was-ignored.mjs'),
			cli,
			pingApi: cli.pingApi,
			pingTarget: async (phase?: 'before' | 'after') => {
				checks.push({ t: Date.now(), phase: phase ?? 'unknown', state: sup?.strategy.status().state ?? 'none' });
				const r = await target(phase ?? 'unknown');
				return typeof r === 'boolean' ? (r ? { ok: true, detail: 'ok' } : { ok: false, detail: 'ECONNREFUSED' }) : r;
			},
			secretsDir,
			profileDir,
			healthHost: '127.0.0.1',
			healthPort: 0,
			dataApiPort: 41184,
			pid: 4242,
			write: line => lines.push(line),
			exit: code => exits.push({ code, t: Date.now() }),
			...(options.options ?? {}),
		} as ExpectedOptions);
		if (!s) throw new Error(`runSupervisor returned null (refused to start?); log:\n${lines.join('\n')}`);
		sup = s;
		await advance(0);
		if (cli.events.length === 0) throw new Error(`Seam missing (M3-S1 §Seams): runSupervisor did not use the injected cli; log:\n${lines.join('\n')}`);

		const state = (): string => s.strategy.status().state;
		const ctx: Ctx = {
			sup: s,
			profileDir,
			secretValues: { syncPassword: syncPasswordValue, masterPassword: options.masterSecret === undefined ? defaultMasterSecret : options.masterSecret },
			cli,
			lines,
			exits,
			checks,
			state,
			healthz: () => getJson(s.health, '/healthz'),
			status: () => getJson(s.health, '/status'),
			untilState: async (wanted, withinMs) => {
				const deadline = Date.now() + withinMs;
				while (Date.now() <= deadline) {
					if (state() === wanted) return Date.now();
					await advance(50);
				}
				throw new Error(`state did not become ${wanted} within ${withinMs} ms (fake clock); it is ${state()}; CLI events: ${JSON.stringify(cli.events.slice(-12))}; log tail:\n${lines.slice(-15).join('\n')}`);
			},
			withApi: (fn, opts) => {
				if (typeof s.strategy.withApi !== 'function') {
					throw new Error('Missing feature (ADR-0003 Decision 2; M3-S2 test plan §Seams): strategy.withApi(fn, { write? }) does not exist, so no Data API call can be queued');
				}
				return s.strategy.withApi(fn, opts);
			},
			trigger: reason => {
				if (!s.triggers || typeof s.triggers.request !== 'function') {
					throw new Error('Missing feature (ADR-0003 Decision 2 triggers, A2 spacing; M3-S2 test plan §Seams): supervisor.triggers.request(reason) does not exist');
				}
				return s.triggers.request(reason);
			},
			mark: () => cli.events.length,
			startsSince: m => cli.events.slice(m).filter(e => e.kind === 'start'),
			importedTokens: () => cli.processes.filter(p => p.name === 'config').map(p => {
				try {
					return String((JSON.parse(p.input ?? '{}') as Record<string, unknown>)['api.token'] ?? '');
				} catch {
					return '';
				}
			}),
			serverTokens: () => {
				const out: string[] = [];
				let current = '';
				for (const p of [...cli.processes].sort((a, b) => a.pid - b.pid)) {
					if (p.name === 'config') {
						try {
							const token = (JSON.parse(p.input ?? '{}') as Record<string, unknown>)['api.token'];
							if (typeof token === 'string') current = token;
						} catch {
							// not an import
						}
					}
					if (p.name === 'server start') out.push(current);
				}
				return out;
			},
		};
		return ctx;
	};

	const bootRefused = async (env: Record<string, string>, masterSecret?: string | null, secrets?: Record<string, string>, options: Record<string, unknown> = {}): Promise<{ exits: number[]; lines: string[]; cliStarts: number; returned: boolean }> => {
		const { secretsDir, profileDir } = prepare(masterSecret, secrets);
		const lines: string[] = [];
		const exits: number[] = [];
		const cli = new FakeCli(healthy);
		const s = await runSupervisor({
			env: { ...baseEnv, ...env },
			cliBinPath: join(dir, 'no-such-joplin.mjs'),
			cli,
			pingApi: cli.pingApi,
			pingTarget: async () => ({ ok: true, detail: 'ok' }),
			secretsDir,
			profileDir,
			healthHost: '127.0.0.1',
			healthPort: 0,
			dataApiPort: 41184,
			pid: 4242,
			write: line => lines.push(line),
			exit: code => exits.push(code),
			...options,
		} as ExpectedOptions);
		if (s) sup = s;
		await advance(1_000);
		return { exits, lines, cliStarts: cli.starts().length, returned: s !== null };
	};

	const cleanup = async (): Promise<void> => {
		if (sup) {
			const s = sup;
			sup = null;
			void s.shutdown(0);
			await advance(30_000);
			s.health.closeAllConnections?.();
			s.health.close();
		}
		jest.useRealTimers();
		if (dir) rmSync(dir, { recursive: true, force: true });
		dir = '';
	};

	return { boot, bootRefused, cleanup };
};

// The checks of phase 'before' (one per attempt: the session login budget of ADR-0003 A2).
export const beforeChecks = (ctx: Ctx, since = 0): CheckCall[] => ctx.checks.filter(c => c.phase === 'before' && c.t >= since);

// Expect every pair of consecutive times to be at least `minMs` apart.
export const expectSpacedAtLeast = (times: number[], minMs: number): void => {
	const gaps = times.slice(1).map((t, i) => t - times[i]);
	expect(gaps.filter(g => g < minMs)).toEqual([]);
};
