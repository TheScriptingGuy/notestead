// The default SyncStrategy (ADR-0003 Decision 2): stop-the-world cycles with a supervised lifecycle (M3-AC1).
//   1. `config --import` with the settings and secrets as JSON on stdin, and a fresh 32-byte `api.token` (ADR-0008),
//      once per supervisor start;
//   2. `sync`, judged by public signals (syncOutcome.ts), because the CLI exits 0 when a sync fails;
//   3. `e2ee decrypt --force` (exit code 0 required: it exits 1 when no master key is loaded);
//   4. `server start --quiet`, then wait for the Data API's `/ping` on 127.0.0.1.
// States: starting → syncing → serving ⇄ cycling → stopping, and degraded. A cycle first stops the server, then runs
// 2-4. An attempt that fails is retried after 1 s, 2 s, 4 s … capped at 60 s (reset once serving). A *crash* (a CLI child
// that ends with a non-zero code or a signal nobody sent, or `server start` ending on its own) additionally counts: five
// within two minutes make the state `degraded`, where attempts continue at one per 60 s (and a success serves again).
// A failure that is not a crash (the sync target down, a sync that reports an error) backs off but never degrades.
import { randomBytes } from 'node:crypto';
import { existsSync, truncateSync } from 'node:fs';
import { join } from 'node:path';
import type { CliExit, CliProcess } from './cliRunner.ts';
import type { SupervisorConfig } from './config.ts';
import { pingDataApi, pingSyncTarget, waitUntilReady } from './probes.ts';
import type { ProbeResult } from './probes.ts';
import type { Redactor } from './redact.ts';
import { judgeSync } from './syncOutcome.ts';
import type { SyncReason, SyncState, SyncStatus, SyncStrategy } from './syncStrategy.ts';

export interface CliLike {
	start(command: string[], input?: string): CliProcess;
}

export interface StopTheWorldOptions {
	cli: CliLike;
	config: SupervisorConfig;
	profileDir: string;
	dataApiPort: number;
	redactor: Redactor;
	log: (line: string) => void;
	// SIGKILL follows SIGTERM after this grace; shutdown must end well inside podman's 10 s stop timeout.
	stopGraceMs?: number;
	apiReadyTimeoutMs?: number;
	pingTarget?: () => Promise<ProbeResult>;
	pingApi?: () => Promise<ProbeResult>;
	newToken?: () => string;
	now?: () => Date;
}

// Joplin Server (ADR-0002: through web's internal listener).
export const joplinServerSyncTarget = 9;

// The settings `config --import` applies on every start (idempotent). `locale` is fixed so the sync report the
// supervisor reads (`Completed: …`, `Last error: …`) is in English whatever LANG the container has.
export const importSettings = (config: SupervisorConfig, apiToken: string, apiPort: number): Record<string, string | number> => ({
	'sync.target': joplinServerSyncTarget,
	'sync.9.path': config.serverUrl,
	'sync.9.username': config.username,
	'sync.9.password': config.syncPassword,
	'encryption.masterPassword': config.masterPassword,
	'api.token': apiToken,
	'api.port': apiPort,
	'locale': 'en_GB',
});

const describeExit = (exit: CliExit): string => (exit.error ? `could not be started (${exit.error})` : exit.code === null ? `ended by signal ${exit.signal}` : `exited with code ${exit.code}`);

// Backoff (M3-AC1): 1 s, doubling, capped at 60 s.
export const backoffMs = (failures: number): number => Math.min(1_000 * 2 ** Math.max(0, failures - 1), 60_000);
export const degradedAfterCrashes = 5;
export const crashWindowMs = 120_000;
export const degradedRetryMs = 60_000;

interface Outcome {
	// null: the attempt succeeded.
	failure: string | null;
	crash: boolean;
}
const ok: Outcome = { failure: null, crash: false };
const failed = (failure: string): Outcome => ({ failure, crash: false });
const crashed = (failure: string): Outcome => ({ failure, crash: true });

class Stopped extends Error {}

// A child that ended on its own with a bad status. Only asked while the strategy isn't stopping, so a signal here is
// one nobody sent (for example the OOM killer under the container's memory limit).
const isCrash = (exit: CliExit): boolean => exit.error !== undefined || exit.code !== 0;

export class StopTheWorldStrategy implements SyncStrategy {
	private options_: StopTheWorldOptions;
	private state_: SyncState = 'starting';
	private lastSync_: string | undefined;
	private stopping_ = false;
	private imported_ = false;
	private current_: CliProcess | null = null;
	private server_: CliProcess | null = null;
	private failures_ = 0;
	private crashTimes_: number[] = [];
	private serverDied_ = false;
	private cycleRequested_ = false;
	private waiters_: (() => void)[] = [];
	private wakeIdle_: (() => void) | null = null;
	private wakeUp_: AbortController = new AbortController();
	private started_: Promise<void> | null = null;

	public constructor(options: StopTheWorldOptions) {
		this.options_ = options;
	}

	public status(): SyncStatus {
		return { state: this.state_, ...(this.lastSync_ ? { lastSync: this.lastSync_ } : {}) };
	}

	public start(): Promise<void> {
		if (!this.started_) {
			let resolveStarted: () => void = () => {};
			this.started_ = new Promise<void>(resolve => {
				resolveStarted = resolve;
			});
			this.run(resolveStarted).catch((error: unknown) => {
				this.options_.log(`supervisor loop failed: ${(error as Error).message}`);
			}).finally(resolveStarted);
		}
		return this.started_;
	}

	public requestSync(reason: SyncReason): Promise<void> {
		if (this.stopping_) return Promise.resolve();
		this.options_.log(`sync requested (${reason})`);
		const done = new Promise<void>(resolve => this.waiters_.push(resolve));
		// While the loop isn't idle (initial cycle, a cycle, a recovery) the request joins what is running.
		if (this.state_ === 'serving') {
			this.cycleRequested_ = true;
			this.wakeIdle_?.();
		}
		return done;
	}

	public async stop(): Promise<void> {
		this.stopping_ = true;
		this.state_ = 'stopping';
		this.wakeUp_.abort();
		this.wakeIdle_?.();
		const grace = this.options_.stopGraceMs ?? 3_000;
		await Promise.all([this.current_?.stop(grace), this.server_?.stop(grace)]);
		this.settleWaiters();
	}

	private setState(state: SyncState): void {
		// `degraded` lasts until an attempt succeeds; `stopping` is final.
		if (this.stopping_ || (this.state_ === 'degraded' && state !== 'serving')) return;
		this.state_ = state;
	}

	private settleWaiters(): void {
		const waiters = this.waiters_;
		this.waiters_ = [];
		for (const resolve of waiters) resolve();
	}

	private noteCrash(): void {
		const now = Date.now();
		this.crashTimes_ = [...this.crashTimes_.filter(t => now - t < crashWindowMs), now];
		if (this.crashTimes_.length >= degradedAfterCrashes && !this.stopping_ && this.state_ !== 'degraded') {
			this.state_ = 'degraded';
			this.options_.log(`degraded: ${this.crashTimes_.length} crashes within ${crashWindowMs / 1000} s; retrying every ${degradedRetryMs / 1000} s`);
		}
	}

	private async run(resolveStarted: () => void): Promise<void> {
		let kind: 'initial' | 'cycle' = 'initial';
		while (!this.stopping_) {
			if (!await this.recover(kind)) return;
			resolveStarted();
			this.settleWaiters();
			kind = 'cycle';
			await this.idle();
			if (this.stopping_) return;
			this.cycleRequested_ = false;
			if (this.serverDied_) {
				// The server crashed on its own: the first attempt waits out the first backoff step.
				this.serverDied_ = false;
				this.failures_ = 1;
				if (!await this.wait(this.state_ === 'degraded' ? degradedRetryMs : backoffMs(this.failures_))) return;
			}
		}
	}

	private idle(): Promise<void> {
		return new Promise<void>(resolve => {
			if (this.stopping_ || this.serverDied_ || this.cycleRequested_) {
				resolve();
				return;
			}
			this.wakeIdle_ = () => {
				this.wakeIdle_ = null;
				resolve();
			};
		});
	}

	// Attempts until one succeeds (true) or the strategy is stopped (false).
	private async recover(kind: 'initial' | 'cycle'): Promise<boolean> {
		for (;;) {
			if (this.stopping_) return false;
			let outcome: Outcome;
			try {
				outcome = await this.attempt(kind);
			} catch (error) {
				if (error instanceof Stopped || this.stopping_) return false;
				throw error;
			}
			if (this.stopping_) return false;
			if (!outcome.failure) {
				this.failures_ = 0;
				this.setState('serving');
				return true;
			}
			this.failures_++;
			if (outcome.crash) this.noteCrash();
			const delay = this.state_ === 'degraded' ? degradedRetryMs : backoffMs(this.failures_);
			this.options_.log(`${kind === 'initial' ? 'initial cycle' : 'cycle'} ${outcome.crash ? 'crashed' : 'failed'}: ${outcome.failure}; retrying in ${Math.round(delay / 1000)} s`);
			if (!await this.wait(delay)) return false;
		}
	}

	// One attempt: (stop the server,) import once, ping, sync, decrypt, serve.
	private async attempt(kind: 'initial' | 'cycle'): Promise<Outcome> {
		const { config, dataApiPort, redactor } = this.options_;
		const pingTarget = this.options_.pingTarget ?? (() => pingSyncTarget(config.serverUrl));
		const now = this.options_.now ?? (() => new Date());
		this.setState(kind === 'initial' ? 'starting' : 'cycling');

		// Stop-the-world: nothing else may touch the profile while the CLI syncs.
		const old = this.server_;
		if (old) {
			this.server_ = null;
			await old.stop(this.options_.stopGraceMs ?? 3_000);
		}

		if (!this.imported_) {
			const token = (this.options_.newToken ?? (() => randomBytes(32).toString('hex')))();
			redactor.addSecret(token);
			const imported = await this.runCli(['config', '--import'], JSON.stringify(importSettings(config, token, dataApiPort)));
			if (isCrash(imported)) return crashed(`config --import ${describeExit(imported)}`);
			this.imported_ = true;
		}

		// No sync is started while the target doesn't answer (it would retry for minutes and still exit 0).
		const before = await pingTarget();
		if (!before.ok) return failed(`the sync target did not answer /api/ping before the sync (${before.detail})`);
		this.setState(kind === 'initial' ? 'syncing' : 'cycling');
		const synced = await this.runCli(['sync']);
		if (isCrash(synced)) return crashed(`sync ${describeExit(synced)}`);
		const syncEnded = now();
		const after = await pingTarget();
		const verdict = judgeSync({ before, run: synced, after });
		if (!verdict.ok) return failed(verdict.reason);

		const decrypted = await this.runCli(['e2ee', 'decrypt', '--force']);
		if (isCrash(decrypted)) return crashed(`e2ee decrypt ${describeExit(decrypted)}`);

		const server = await this.startServer();
		if (server.failure) return server;

		this.lastSync_ = syncEnded.toISOString();
		this.options_.log(`ready: Data API up on 127.0.0.1:${dataApiPort}, last sync ${this.lastSync_}`);
		return ok;
	}

	private async startServer(): Promise<Outcome> {
		const { dataApiPort, profileDir } = this.options_;
		if (this.stopping_) throw new Stopped();
		// ADR-0008: the CLI logs every request URL, token included, to log-clipper.txt; start each server with an empty
		// file (the token rotates on every start, so older tokens are useless anyway).
		const clipperLog = join(profileDir, 'log-clipper.txt');
		if (existsSync(clipperLog)) truncateSync(clipperLog);

		const server = this.options_.cli.start(['server', 'start', '--quiet']);
		this.server_ = server;
		try {
			await waitUntilReady(this.options_.pingApi ?? (() => pingDataApi(dataApiPort)), {
				timeoutMs: this.options_.apiReadyTimeoutMs ?? 120_000,
				abortIf: () => {
					if (this.stopping_) return 'stopping';
					return server.isRunning() ? undefined : 'server start exited before the Data API answered';
				},
			});
		} catch (error) {
			if (this.stopping_) throw new Stopped();
			const endedOnItsOwn = !server.isRunning();
			const exit = await server.stop(this.options_.stopGraceMs ?? 3_000);
			if (this.server_ === server) this.server_ = null;
			const message = `Data API: ${(error as Error).message}${endedOnItsOwn ? ` (${describeExit(exit)})` : ''}`;
			// `server start` ending before it answered, whatever its status, is a crash; a timeout we cut short is a failure.
			return endedOnItsOwn ? crashed(message) : failed(message);
		}
		void server.exited.then(exit => {
			// A server we stopped (a cycle, shutdown) is not a crash; one that ends on its own is, even with code 0.
			if (this.stopping_ || this.server_ !== server) return;
			this.server_ = null;
			this.options_.log(`server start ${describeExit(exit)}; the Data API is down`);
			this.noteCrash();
			this.serverDied_ = true;
			this.setState('cycling');
			this.wakeIdle_?.();
		});
		return ok;
	}

	private async runCli(command: string[], input?: string): Promise<CliExit> {
		if (this.stopping_) throw new Stopped();
		const child = this.options_.cli.start(command, input);
		this.current_ = child;
		try {
			const exit = await child.exited;
			if (this.stopping_) throw new Stopped();
			return exit;
		} finally {
			this.current_ = null;
		}
	}

	// Waits between attempts; stop() ends the wait at once (false).
	private async wait(ms: number): Promise<boolean> {
		if (this.stopping_) return false;
		await new Promise<void>(resolve => {
			const timer = setTimeout(resolve, ms);
			this.wakeUp_.signal.addEventListener('abort', () => {
				clearTimeout(timer);
				resolve();
			}, { once: true });
		});
		return !this.stopping_;
	}
}
