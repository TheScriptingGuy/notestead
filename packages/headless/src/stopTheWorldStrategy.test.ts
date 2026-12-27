import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { CliExit, CliProcess } from './cliRunner.ts';
import type { SupervisorConfig } from './config.ts';
import type { ProbeResult } from './probes.ts';
import { Redactor } from './redact.ts';
import { StopTheWorldStrategy } from './stopTheWorldStrategy.ts';
import type { StopTheWorldOptions } from './stopTheWorldStrategy.ts';

const config: SupervisorConfig = { serverUrl: 'http://web:8089/joplin-server', username: 'u@example.com', syncPassword: 'sync pw Δ', masterPassword: 'master pw Δ', syncIntervalS: 300, writeDebounceS: 30, cycleQueueTimeoutS: 60, healthStallAfterS: 900, gatewayEnabled: false, gatewayToken: '', gatewayAllowFileUrls: false, mcpEnabled: false, mcpToken: '', mcpAllowedOrigins: [], mcpReadOnly: false, mcpAllowRemoteLinks: false, mcpAllowPermanentDelete: false, mcpTimezone: 'UTC', mcpTimezoneFrom: 'process', mcpPassthrough: true, mcpSyncWaitMaxS: 90, mcpMaxAttachmentBytes: 7_340_032, mcpRateLimitCalls: 60, mcpRateLimitWrites: 10 };
const completed = ['Starting synchronisation...', 'Completed: 05/10/2026 18:15 (6s)'];
const up: ProbeResult = { ok: true, detail: 'ok' };
const refused: ProbeResult = { ok: false, detail: 'ECONNREFUSED' };

interface Call {
	command: string;
	input?: string;
}

// A scripted CLI: `exits` maps a command to the exits of its successive runs (the last one repeats). `server start`
// stays running until stopped unless its scripted exit says otherwise.
class FakeCli {
	public calls: Call[] = [];
	public server: { exit: (e: CliExit) => void; running: boolean } | null = null;
	private exits_: Record<string, CliExit[]>;

	public constructor(exits: Record<string, CliExit[]> = {}) {
		this.exits_ = exits;
	}

	public start(command: string[], input?: string): CliProcess {
		const name = command.join(' ');
		this.calls.push({ command: name, ...(input === undefined ? {} : { input }) });
		const scripted = this.exits_[name] ?? [];
		const next = scripted.length > 1 ? scripted.shift() as CliExit : scripted[0];
		if (name === 'server start --quiet' && !next) {
			let resolveExit: (e: CliExit) => void = () => {};
			const exited = new Promise<CliExit>(resolve => {
				resolveExit = resolve;
			});
			const handle = { running: true, exit: (e: CliExit) => {
				handle.running = false;
				resolveExit(e);
			} };
			this.server = handle;
			return { pid: 1, exited, isRunning: () => handle.running, stop: async () => {
				handle.exit({ code: null, signal: 'SIGTERM', output: [] });
				return exited;
			} };
		}
		const exit = next ?? { code: 0, signal: null, output: name === 'sync' ? completed : [] };
		return { pid: 1, exited: Promise.resolve(exit), isRunning: () => false, stop: async () => exit };
	}
}

describe('StopTheWorldStrategy (initial cycle, backoff, crashes)', () => {
	let profile: string;
	let logged: string[];

	beforeEach(() => {
		jest.useFakeTimers({ now: new Date('2026-12-16T08:00:00.000Z'), doNotFake: ['nextTick', 'setImmediate', 'queueMicrotask'] });
		profile = mkdtempSync(join(tmpdir(), 'headless-stw-'));
		logged = [];
	});

	afterEach(() => {
		jest.useRealTimers();
		rmSync(profile, { recursive: true, force: true });
	});

	// Runs the fake clock until `promise` settles (backoff waits are fake time).
	const settle = async (promise: Promise<unknown>): Promise<void> => {
		let done = false;
		void promise.then(() => {
			done = true;
		});
		for (let i = 0; i < 2000 && !done; i++) await jest.advanceTimersByTimeAsync(500);
		expect(done).toBe(true);
	};

	const make = (cli: FakeCli, extra: Partial<StopTheWorldOptions> = {}): { strategy: StopTheWorldStrategy; redactor: Redactor } => {
		const redactor = new Redactor();
		const strategy = new StopTheWorldStrategy({
			cli,
			config,
			profileDir: profile,
			dataApiPort: 41184,
			redactor,
			log: line => logged.push(line),
			pingTarget: async () => up,
			pingApi: async () => (cli.server?.running ? up : refused),
			newToken: () => 'a'.repeat(64),
			now: () => new Date('2026-10-05T18:15:07.000Z'),
			...extra,
		});
		return { strategy, redactor };
	};

	test('imports the settings on stdin, syncs, decrypts, serves, then reports ready with lastSync', async () => {
		const cli = new FakeCli();
		const { strategy, redactor } = make(cli);
		expect(strategy.status()).toEqual({ state: 'starting', apiUp: false, searchReady: false, cycle: 0, nextSyncAt: null, queuedRequests: 0, outageMsP50: null, outageMsP95: null });
		await settle(strategy.start());
		expect(cli.calls.map(c => c.command)).toEqual(['config --import', 'sync', 'e2ee decrypt --force', 'server start --quiet']);
		expect(JSON.parse(cli.calls[0].input as string)).toEqual({
			'sync.target': 9,
			'sync.9.path': 'http://web:8089/joplin-server',
			'sync.9.username': 'u@example.com',
			'sync.9.password': 'sync pw Δ',
			'encryption.masterPassword': 'master pw Δ',
			'api.token': 'a'.repeat(64),
			'api.port': 41184,
			'locale': 'en_GB',
			// MCP is off in this config: upstream's `/mcp` and the ten allow-listed tools are set off explicitly (ADR-0004 R-S2 §3).
			'mcp.enabled': false,
			// M5-AC22: never save geolocation with notes.
			'trackLocation': false,
			...Object.fromEntries(['search_notes', 'read_note', 'read_image', 'list_notebooks', 'list_tags', 'create_note', 'update_note', 'delete_note', 'manage_tags', 'create_notebook', 'semantic_search_notes'].map(id => [`ai.tool.${id}.enabled`, false])),
		});
		expect(cli.calls.slice(1).every(c => c.input === undefined)).toBe(true);
		expect(strategy.status()).toMatchObject({ state: 'serving', lastSync: '2026-10-05T18:15:07.000Z', apiUp: true, lastAttempt: { result: 'ok' } });
		expect(strategy.status().outageSince).toBeUndefined();
		expect(redactor.redact(`token ${'a'.repeat(64)}`)).toBe('token [redacted]');
		await strategy.stop();
		expect(cli.server?.running).toBe(false);
		expect(strategy.status().state).toBe('stopping');
	});

	test('the default token is 32 random bytes, fresh per strategy', async () => {
		const tokens: string[] = [];
		for (let i = 0; i < 2; i++) {
			const cli = new FakeCli();
			const { strategy } = make(cli, { newToken: undefined });
			await settle(strategy.start());
			tokens.push(JSON.parse(cli.calls[0].input as string)['api.token']);
			await strategy.stop();
		}
		expect(tokens[0]).toMatch(/^[0-9a-f]{64}$/);
		expect(tokens[1]).not.toBe(tokens[0]);
	});

	test('negative control: while the sync target refuses connections no sync runs and the state stays "starting"', async () => {
		const cli = new FakeCli();
		let pings = 0;
		const { strategy } = make(cli, { pingTarget: async () => {
			pings++;
			if (pings >= 3) void strategy.stop();
			return refused;
		} });
		await settle(strategy.start());
		expect(cli.calls.map(c => c.command)).toEqual(['config --import']);
		expect(strategy.status().state).not.toBe('serving');
		expect(logged.filter(l => l.startsWith('initial cycle failed: the sync target check failed: GET /api/ping failed (ECONNREFUSED); retrying in'))).toHaveLength(2);
	});

	test('a sync that exits 0 but reports an error, or whose target vanished, is retried; ready only after a good one', async () => {
		const cli = new FakeCli({
			sync: [
				{ code: 0, signal: null, output: ['Completed: x (1s) Last error: Error: 403 Forbidden'] },
				{ code: 0, signal: null, output: ['Completed: x (112s)'] },
				{ code: 0, signal: null, output: completed },
			],
		});
		const probes = [up, up, up, refused, up, up];
		const { strategy } = make(cli, { pingTarget: async () => probes.shift() ?? up });
		await settle(strategy.start());
		expect(cli.calls.map(c => c.command)).toEqual(['config --import', 'sync', 'sync', 'sync', 'e2ee decrypt --force', 'server start --quiet']);
		expect(logged.filter(l => l.startsWith('initial cycle failed'))).toEqual([
			'initial cycle failed: sync reported an error: Error: 403 Forbidden; retrying in 1 s',
			'initial cycle failed: the sync target did not answer /api/ping after the sync (ECONNREFUSED); retrying in 2 s',
		]);
		expect(strategy.status().state).toBe('serving');
		await strategy.stop();
	});

	test('a decrypt that cannot unlock a key is a configuration failure (A9 §4): degraded e2ee-decrypt, retried after 60 s, not a crash', async () => {
		const cli = new FakeCli({ 'e2ee decrypt --force': [{ code: 1, signal: null, output: ['DecryptionWorker: cannot start because no master key is currently loaded.'] }, { code: 0, signal: null, output: [] }] });
		const { strategy } = make(cli);
		await settle(strategy.start());
		expect(logged.some(l => l.startsWith('degraded (e2ee-decrypt)'))).toBe(true);
		expect(logged).toContainEqual(expect.stringMatching(/^initial cycle failed: .*remove the e2ee_master_password secret.*retrying in 60 s$/));
		expect(logged.some(l => l.includes('crashed'))).toBe(false);
		expect(cli.calls.map(c => c.command)).toEqual(['config --import', 'sync', 'e2ee decrypt --force', 'sync', 'e2ee decrypt --force', 'server start --quiet']);
		// The next success leaves `degraded` and clears the reason.
		expect(strategy.status()).toMatchObject({ state: 'serving', lastAttempt: { result: 'ok' } });
		expect(strategy.status().degradedReason).toBeUndefined();
		await strategy.stop();
	});

	test('a decrypt killed by a signal is still a crash (retried after 1 s)', async () => {
		const cli = new FakeCli({ 'e2ee decrypt --force': [{ code: null, signal: 'SIGKILL', output: [] }, { code: 0, signal: null, output: [] }] });
		const { strategy } = make(cli);
		await settle(strategy.start());
		expect(logged).toContain('initial cycle crashed: e2ee decrypt ended by signal SIGKILL; retrying in 1 s');
		await strategy.stop();
	});

	test('no e2ee_master_password secret: no decrypt, serving; the sync line "password is needed" then degrades with e2ee-password', async () => {
		const cli = new FakeCli();
		const { strategy } = make(cli, { config: { ...config, masterPassword: '' } });
		await settle(strategy.start());
		expect(cli.calls.map(c => c.command)).toEqual(['config --import', 'sync', 'server start --quiet']);
		expect(JSON.parse(cli.calls[0].input as string)['encryption.masterPassword']).toBe('');
		await strategy.stop();

		const cli2 = new FakeCli({ sync: [{ code: 0, signal: null, output: [...completed, '/!\\ Your password is needed to decrypt some of your data. Type `:e2ee decrypt` to set it.'] }] });
		const second = make(cli2, { config: { ...config, masterPassword: '' } });
		void second.strategy.start();
		await jest.advanceTimersByTimeAsync(130_000);
		expect(second.strategy.status()).toMatchObject({ state: 'degraded', degradedReason: 'e2ee-password', lastAttempt: { result: 'failed', error: 'e2ee:password' } });
		expect(cli2.calls.some(c => c.command.startsWith('e2ee'))).toBe(false);
		await second.strategy.stop();
	});

	test('a server that dies during a cycle\'s target check is replaced by that cycle, which then does not run again (M3-S2 review minor)', async () => {
		const cli = new FakeCli();
		let checks = 0;
		const { strategy } = make(cli, {
			pingTarget: async phase => {
				// The 2nd 'before' check is the cycle's own: the serving `server start` ends on its own while it runs.
				if (phase === 'before' && ++checks === 2) cli.server?.exit({ code: 1, signal: null, output: [] });
				return up;
			},
		});
		await settle(strategy.start());
		void strategy.requestSync('manual');
		await jest.advanceTimersByTimeAsync(20_000);
		expect(cli.calls.filter(c => c.command === 'sync')).toHaveLength(2);
		expect(strategy.status()).toMatchObject({ state: 'serving', apiUp: true });
		await strategy.stop();
	});

	test('a failed import is retried before any sync', async () => {
		const cli = new FakeCli({ 'config --import': [{ code: 1, signal: null, output: [] }, { code: 0, signal: null, output: [] }] });
		const { strategy } = make(cli);
		await settle(strategy.start());
		expect(cli.calls.map(c => c.command)).toEqual(['config --import', 'config --import', 'sync', 'e2ee decrypt --force', 'server start --quiet']);
		await strategy.stop();
	});

	test('a server that exits before the Data API answers is not ready, and is retried', async () => {
		const cli = new FakeCli({ 'server start --quiet': [{ code: 3, signal: null, output: [] }, undefined as unknown as CliExit] });
		const { strategy } = make(cli);
		await settle(strategy.start());
		expect(logged).toContain('initial cycle crashed: Data API: server start exited before the Data API answered (exited with code 3); retrying in 1 s');
		expect(strategy.status().state).toBe('serving');
		await strategy.stop();
	});

	test('when the server exits on its own after serving, the state drops to cycling and a new cycle restarts it after 1 s', async () => {
		const cli = new FakeCli();
		const { strategy } = make(cli);
		await settle(strategy.start());
		const first = cli.server;
		cli.server?.exit({ code: 1, signal: null, output: [] });
		await jest.advanceTimersByTimeAsync(0);
		expect(strategy.status().state).toBe('cycling');
		expect(logged).toContain('server start exited with code 1; the Data API is down');
		await jest.advanceTimersByTimeAsync(999);
		expect(cli.calls.filter(c => c.command === 'sync')).toHaveLength(1);
		await jest.advanceTimersByTimeAsync(2);
		expect(strategy.status().state).toBe('serving');
		expect(cli.calls.filter(c => c.command === 'sync')).toHaveLength(2);
		expect(cli.server).not.toBe(first);
		await strategy.stop();
	});

	test('requestSync stops the server, syncs again and resolves when serving; a request after stop() resolves at once', async () => {
		const cli = new FakeCli();
		const { strategy } = make(cli);
		await settle(strategy.start());
		const first = cli.server;
		const cycle = strategy.requestSync('manual');
		await jest.advanceTimersByTimeAsync(0);
		await settle(cycle);
		expect(first?.running).toBe(false);
		expect(cli.server?.running).toBe(true);
		expect(strategy.status().state).toBe('serving');
		await strategy.stop();
		await strategy.requestSync('timer');
	});

	test('five crashes within two minutes degrade (still retrying once a minute); a good attempt serves again', async () => {
		let syncs = 0;
		const cli = new FakeCli();
		const start = cli.start.bind(cli);
		cli.start = (command, input) => {
			if (command[0] === 'sync' && ++syncs <= 6) return { pid: 1, exited: Promise.resolve({ code: null, signal: 'SIGKILL', output: [] }), isRunning: () => false, stop: async () => ({ code: null, signal: 'SIGKILL', output: [] }) };
			return start(command, input);
		};
		const { strategy } = make(cli);
		const started = strategy.start();
		await jest.advanceTimersByTimeAsync(20_000);
		expect(syncs).toBe(5);
		expect(strategy.status().state).toBe('degraded');
		await jest.advanceTimersByTimeAsync(50_000);
		expect(syncs).toBe(5);
		await jest.advanceTimersByTimeAsync(10_000);
		expect(syncs).toBe(6);
		expect(strategy.status().state).toBe('degraded');
		await jest.advanceTimersByTimeAsync(60_000);
		await started;
		expect(strategy.status().state).toBe('serving');
		await strategy.stop();
	});

	test('log-clipper.txt is emptied before the server starts (ADR-0008)', async () => {
		writeFileSync(join(profile, 'log-clipper.txt'), 'Request: GET /notes?token=old\n');
		const cli = new FakeCli();
		const { strategy } = make(cli);
		await settle(strategy.start());
		expect(readFileSync(join(profile, 'log-clipper.txt'), 'utf8')).toBe('');
		await strategy.stop();
	});
});
