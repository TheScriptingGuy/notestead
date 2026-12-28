// The default SyncStrategy (ADR-0003 Decision 2): stop-the-world cycles with a supervised lifecycle (M3-AC1, M3-AC3).
// One attempt, in order (the initial attempt has no server to stop and no drain):
//   1. the target check (A2; `pingTarget`), while the old server still serves: a failure skips the attempt, nothing stops;
//   2. drain: calls through `withApi` queue from here on; the ones in flight finish, for at most CYCLE_QUEUE_TIMEOUT (A7 §2);
//   3. stop `server start` (the outage begins: `apiUp` false, `since`);
//   4. `config --import` with the settings and secrets as JSON on stdin and a fresh 32-byte `api.token` (ADR-0008), then
//      `sync`, judged by public signals (syncOutcome.ts), because the CLI exits 0 when a sync fails;
//   5. `e2ee decrypt --force` (exit code 0 required: it exits 1 when no master key is loaded);
//   6. `server start --quiet`, 7. wait for the Data API's `/ping` on 127.0.0.1, 8. open the gate: the queued calls run.
// After the first success, an attempt that stopped the server and then fails or crashes is served back (A6 §3): decrypt (if
// `sync` ran) and `server start` before the backoff wait, so the Data API is down only inside an attempt.
// E2EE (A9 §4-§5): without an `e2ee_master_password` secret the account is taken not to use E2EE and no decrypt runs. A wrong
// or missing password (the `sync` line "Your password is needed", with the decrypt's exit 1) and a decrypt that cannot unlock
// anything are configuration failures, not crashes: `degraded` with a `reason`, one attempt per 60 s, never an exit.
// States: starting → syncing → serving ⇄ cycling → stopping, and degraded. A failed attempt is retried after 1 s, 2 s, 4 s …
// capped at 60 s (reset once serving), or after a 429's Retry-After if that is longer (A2). A *crash* (a CLI child that
// ends with a non-zero code or a signal nobody sent, or `server start` ending on its own) additionally counts: five within
// two minutes make the state `degraded` with reason `crash-loop`, where attempts continue at one per 60 s. A failure
// that is not a crash (the sync target down, a sync that reports an error) backs off but never degrades. Which reason applies and
// when it ends is ADR-0003 A13 §6: the latest degrading event decides; a configuration reason ends when its deciding step passes,
// `crash-loop` and everything else with a success (a serve-back is not one).
import { randomBytes } from 'node:crypto';
import { existsSync, truncateSync } from 'node:fs';
import { join } from 'node:path';
import { ApiGate } from './apiQueue.ts';
import type { CliExit, CliProcess } from './cliRunner.ts';
import type { SupervisorConfig } from './config.ts';
import { createResourceProbe, createSearchProbe } from './dataApiProbes.ts';
import type { ResourceProbe, SearchProbe } from './dataApiProbes.ts';
import { pingDataApi, pingSyncTarget, probeSession, waitUntilReady } from './probes.ts';
import type { ProbeResult } from './probes.ts';
import type { Redactor } from './redact.ts';
import { judgeSync } from './syncOutcome.ts';
import type { ApiAccess, AttemptRecord, SyncReason, SyncState, SyncStatus, SyncStrategy } from './syncStrategy.ts';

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
	// Replaces the default target check (A2: before = ping then session probe, after = ping only).
	pingTarget?: (phase: 'before' | 'after') => Promise<ProbeResult>;
	pingApi?: () => Promise<ProbeResult>;
	// HEALTH_STALL_AFTER in ms (A6): when to log that an outage has stalled.
	stallAfterMs?: number;
	newToken?: () => string;
	now?: () => Date;
	// A write call through `withApi` has finished (arms the write debounce).
	onWrite?: () => void;
	// A9 §2 and §1: replace the default Data API probes (unit tests).
	probeSearchIndex?: SearchProbe;
	probeResource?: ResourceProbe;
	// The Data API has just come up (after `server start`): the supervisor asks upstream's `/mcp` for its tool list. Not awaited.
	onServerStarted?: () => void;
	// An attempt has ended and its record is `/status.lastSync`.
	onAttempt?: (record: AttemptRecord) => void;
	// Called before a CLI child starts while no server runs: the CLI's temp directory is emptied (A15 §4 (a)).
	beforeCli?: () => void;
}

// A9 §2: upstream's index timer is 10 s from the CLI's start; the probe is looked at from 11 s, every 500 ms, and the flag
// turns true at 120 s whatever the probe says.
export const searchFloorMs = 11_000;
export const searchPollMs = 500;
export const searchFailOpenMs = 120_000;

// A9 §4: the `sync` line printed exactly when an enabled master key is not unlocked by the configured password.
const passwordNeededLine = /(^|\s)\/!\\ Your password is needed to decrypt some of your data\./;

// A configuration failure that degrades the state at its first occurrence (A9 §4 for the E2EE ones, A3/A4/A11 for sync-auth).
type E2eeReason = 'e2ee-password' | 'e2ee-decrypt';
type DegradedReason = E2eeReason | 'sync-auth';
// What `/healthz` and `/status` give as the reason while `degraded`: those, or a crash loop (A11 §4, A13 §6).
type StatusReason = DegradedReason | 'crash-loop';

// Joplin Server (ADR-0002: through web's internal listener).
export const joplinServerSyncTarget = 9;

// The settings `config --import` applies on every start (idempotent). `locale` is fixed so the sync report the
// supervisor reads (`Completed: …`, `Last error: …`) is in English whatever LANG the container has.
// ADR-0004 R-S2 §3: the ten tools upstream's `/mcp` may serve, and the one with its own setting that is never served. The editor tools
// have no `ai.tool.*` key (naming an unknown key fails the whole import), and no other `ai.*` key is named.
export const upstreamToolIds = ['search_notes', 'read_note', 'read_image', 'list_notebooks', 'list_tags', 'create_note', 'update_note', 'delete_note', 'manage_tags', 'create_notebook'] as const;
export const neverServedToolSettings = ['semantic_search_notes'] as const;

export const importSettings = (config: SupervisorConfig, apiToken: string, apiPort: number): Record<string, string | number | boolean> => {
	// Explicit at every start, true or false, so a profile planted with other values is corrected.
	const upstream = config.mcpEnabled && config.mcpPassthrough;
	return {
		...baseSettings(config, apiToken, apiPort),
		'mcp.enabled': upstream,
		// M5-AC22 (ADR-0006 R-M5-S4 addendum 2): never save geolocation with notes. With it on, the CLI's mknote, mktodo and cp fetch
		// https://ipwho.is/ and so send the host's IP to a third party. Owned like mcp.enabled: written false at every start.
		'trackLocation': false,
		...Object.fromEntries(upstreamToolIds.map(id => [`ai.tool.${id}.enabled`, upstream])),
		...Object.fromEntries(neverServedToolSettings.map(id => [`ai.tool.${id}.enabled`, false])),
	};
};

const baseSettings = (config: SupervisorConfig, apiToken: string, apiPort: number): Record<string, string | number> => ({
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
	// Our own classification for /status (never CLI or server text).
	label: string;
	crash: boolean;
	// A configuration failure that degrades the state at once and is retried once a minute (A9 §4).
	degraded?: DegradedReason;
	// A 429's Retry-After: the next attempt waits at least this long (A2).
	retryAfterMs?: number;
}
const ok: Outcome = { failure: null, label: '', crash: false };
const failed = (failure: string, label: string, retryAfterMs?: number): Outcome => ({ failure, label, crash: false, ...(retryAfterMs === undefined ? {} : { retryAfterMs }) });
const crashed = (failure: string, label: string): Outcome => ({ failure, label, crash: true });
const e2eeFailure = (reason: E2eeReason, failure: string): Outcome => ({ failure, label: reason === 'e2ee-password' ? 'e2ee:password' : 'e2ee:decrypt', crash: false, degraded: reason });

// A Retry-After from a hostile or broken server must not park the supervisor for days.
const maxRetryAfterMs = 3_600_000;

// `detail` of a probe result → a label made of our own words. Only known shapes pass; anything else (a server's text) is
// reduced to `unexpected`.
export const labelDetail = (detail: string): string => {
	if (/^(unreachable|http|auth|rate-limited):[A-Za-z0-9_.-]{1,40}$/.test(detail)) return detail;
	const http = /^HTTP (\d{3})$/.exec(detail);
	if (http) return `http:${http[1]}`;
	if (detail === 'timed out') return 'unreachable:timeout';
	if (/^[A-Z][A-Z0-9_]{1,40}$/.test(detail)) return `unreachable:${detail}`;
	return 'unexpected';
};

// The request of the target check that a failed `detail` belongs to, for the log line (A7 §3: method, path, status or code,
// and a 429's Retry-After; never headers or bodies).
export const describeTargetFailure = (detail: string): string => {
	const label = labelDetail(detail);
	// The session probe's classifications are lower case `kind:value`; the ping's are `HTTP <n>` or an error code.
	if (!/^(unreachable|http|auth|rate-limited):/.test(detail)) return `GET /api/ping failed (${label.replace(/^http:/, 'HTTP ').replace(/^unreachable:/, '')})`;
	const [kind, value] = label.split(/:(.*)/s);
	if (kind === 'rate-limited') return `POST /api/sessions answered 429 (${label}; Retry-After ${value} s)`;
	if (kind === 'auth' || kind === 'http') return `POST /api/sessions answered ${value} (${label})`;
	return `POST /api/sessions failed (${label})`;
};

const crashLabel = (step: string, exit: CliExit): string => {
	if (exit.error) return `crash:${step}:spawn`;
	if (exit.code === null) return `crash:${step}:${/^SIG[A-Z0-9]{1,12}$/.test(exit.signal ?? '') ? exit.signal : 'signal'}`;
	return `crash:${step}:exit-${exit.code}`;
};

class Stopped extends Error {}

// A child that ended on its own with a bad status. Only asked while the strategy isn't stopping, so a signal here is
// one nobody sent (for example the OOM killer under the container's memory limit).
const isCrash = (exit: CliExit): boolean => exit.error !== undefined || exit.code !== 0;

type TargetCheck = { ok: true } | { ok: false; reason: string; label: string; retryAfterMs?: number; degraded?: 'sync-auth' };

export class StopTheWorldStrategy implements SyncStrategy {
	private options_: StopTheWorldOptions;
	private state_: SyncState = 'starting';
	private lastSync_: string | undefined;
	private lastAttempt_: AttemptRecord | undefined;
	private cycle_ = 0;
	private stopping_ = false;
	private current_: CliProcess | null = null;
	private server_: CliProcess | null = null;
	// The api.token imported in the current attempt; the server started after it runs with it.
	private pendingToken_: string | null = null;
	// A `sync` child was started and no `e2ee decrypt --force` has exited 0 since: items it fetched may still be encrypted.
	private decryptPending_ = false;
	// This attempt has started a `server start` (a failed one is not started again in the same attempt: ADR-0003 A8 §1).
	private startedServerInAttempt_ = false;
	private failures_ = 0;
	private crashTimes_: number[] = [];
	private serverDied_ = false;
	// Why the state is `degraded`; set exactly while it is (the state follows this field). The most recent degrading event decides
	// (A13 §6). Ends with a success, when the step that decided a configuration reason passes, or never for a crash loop.
	private degradedReason_: StatusReason | undefined;
	// The deadline of the wait before the next attempt (A13 §3), while the loop waits.
	private retryAt_: number | null = null;
	// A9 §2: `searchReady`, the event cursor confirmed so far, and the watch of the current `server start`.
	private searchReady_ = false;
	private searchPingAt_: number | undefined;
	private indexedCursor_ = 0;
	private searchWatch_: { cancelled: boolean; timers: Set<ReturnType<typeof setTimeout>> } | null = null;
	private defaultSearchProbe_: SearchProbe | null = null;
	private cycleRequested_ = false;
	private idle_ = false;
	private waiters_: (() => void)[] = [];
	private wakeIdle_: (() => void) | null = null;
	private wakeUp_: AbortController = new AbortController();
	private started_: Promise<void> | null = null;
	private gate_: ApiGate;
	private apiUp_ = false;
	// When the Data API went down (ms), after the first success; null while it is up.
	private outageSince_: number | null = null;
	private stallTimer_: ReturnType<typeof setTimeout> | null = null;

	public constructor(options: StopTheWorldOptions) {
		this.options_ = options;
		this.gate_ = new ApiGate({
			baseUrl: `http://127.0.0.1:${options.dataApiPort}`,
			queueTimeoutMs: options.config.cycleQueueTimeoutS * 1000,
			log: options.log,
			outageStartedAt: () => this.outageSince_ ?? undefined,
			onWrite: options.onWrite,
			searchReady: () => this.apiUp_ && this.searchReady_,
			searchPingAt: () => this.searchPingAt_,
			probeResource: options.probeResource ?? createResourceProbe(),
		});
	}

	public status(): SyncStatus {
		const outages = this.gate_.outageStats();
		const nextSyncAt = this.stopping_ ? null : this.retryAt_ !== null ? new Date(this.retryAt_).toISOString() : this.idle_ ? undefined : null;
		return {
			state: this.state_,
			...(this.lastSync_ ? { lastSync: this.lastSync_ } : {}),
			apiUp: this.apiUp_,
			searchReady: this.apiUp_ && this.searchReady_,
			...(this.state_ === 'degraded' && this.degradedReason_ ? { degradedReason: this.degradedReason_ } : {}),
			...(this.outageSince_ !== null && this.lastSync_ ? { outageSince: new Date(this.outageSince_).toISOString() } : {}),
			...(this.lastAttempt_ ? { lastAttempt: this.lastAttempt_ } : {}),
			cycle: this.cycle_,
			// Idle: absent, the scheduler's due time applies (A13 §3).
			...(nextSyncAt === undefined ? {} : { nextSyncAt }),
			queuedRequests: this.gate_.queuedCount(),
			outageMsP50: outages?.p50 ?? null,
			outageMsP95: outages?.p95 ?? null,
		};
	}

	public busy(): boolean {
		return !this.idle_;
	}

	public withApi<T>(fn: (api: ApiAccess) => Promise<T>, options?: { write?: boolean; search?: boolean; resource?: string }): Promise<T> {
		return this.gate_.withApi(fn, options);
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
		if (this.idle_) {
			this.cycleRequested_ = true;
			this.wakeIdle_?.();
		}
		return done;
	}

	public async stop(): Promise<void> {
		this.stopping_ = true;
		this.state_ = 'stopping';
		this.clearStallTimer();
		this.cancelSearchWatch();
		this.gate_.stop();
		this.wakeUp_.abort();
		this.wakeIdle_?.();
		const grace = this.options_.stopGraceMs ?? 3_000;
		await Promise.all([this.current_?.stop(grace), this.server_?.stop(grace)]);
		this.settleWaiters();
	}

	private setState(state: SyncState): void {
		// `degraded` holds while its reason does (a success or a passed deciding step ends it); `stopping` is final.
		if (this.stopping_ || this.degradedReason_ !== undefined) return;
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
		this.enterCrashLoopIfHeld();
	}

	// A3 and A13 §6: five crashes within the window make `crash-loop`, also when a configuration reason holds (the most recent
	// degrading event decides). It ends only with a success or when a configuration failure replaces it.
	private enterCrashLoopIfHeld(): void {
		const now = Date.now();
		this.crashTimes_ = this.crashTimes_.filter(t => now - t < crashWindowMs);
		if (this.crashTimes_.length < degradedAfterCrashes || this.stopping_ || this.degradedReason_ === 'crash-loop') return;
		this.degradedReason_ = 'crash-loop';
		this.state_ = 'degraded';
		this.options_.log(`degraded: ${this.crashTimes_.length} crashes within ${crashWindowMs / 1000} s; retrying every ${degradedRetryMs / 1000} s`);
	}

	// A13 §6: the step that decided a configuration reason has passed in this attempt, so the reason is stale. The state is then
	// what remains: `crash-loop` if the window still holds five crashes, else the attempt's own state (`state`).
	private clearReason(step: string, state: SyncState): void {
		const reason = this.degradedReason_;
		if (this.stopping_ || reason === undefined || reason === 'crash-loop') return;
		this.options_.log(`degraded (${reason}) cleared: ${step} passed`);
		this.degradedReason_ = undefined;
		this.state_ = state;
		this.enterCrashLoopIfHeld();
	}

	// A9 §4: a configuration failure. Not a crash (the crash window is untouched): `degraded` with its reason at the first
	// occurrence, and from there attempts follow A3's one per 60 s.
	private noteDegraded(reason: DegradedReason): void {
		if (this.stopping_) return;
		const replacing = this.degradedReason_ === 'crash-loop';
		const wasDegraded = this.state_ === 'degraded';
		this.degradedReason_ = reason;
		if (!wasDegraded || replacing) {
			this.options_.log(reason === 'sync-auth' ?
				`degraded (sync-auth): the sync server refused the login (a configuration failure); correct the joplin_password secret, or the account's password on the server, and for an account with two-factor authentication (MFA) use an application credential; restarting will not help; the check is repeated every ${degradedRetryMs / 1000} s and no sync runs until it passes` :
				`degraded (${reason}): attempts continue every ${degradedRetryMs / 1000} s; fix the configuration and restart the container`);
		}
		this.state_ = 'degraded';
	}

	// The Data API is down (A7 §2: from step 3 of a cycle, or when `server start` ends on its own) until it answers again.
	// After the first success it is an outage: `/healthz` reads `syncing` (A6), and a stall is logged once at the limit.
	private beginOutage(): void {
		this.apiUp_ = false;
		if (this.outageSince_ !== null || this.lastSync_ === undefined) return;
		this.outageSince_ = Date.now();
		this.clearStallTimer();
		const stallAfterMs = this.options_.stallAfterMs ?? 900_000;
		this.stallTimer_ = setTimeout(() => {
			this.stallTimer_ = null;
			this.options_.log(`the Data API has been down for more than ${Math.round(stallAfterMs / 1000)} s (health: stalled); the CLI child is left running`);
		}, stallAfterMs + 1);
	}

	private clearStallTimer(): void {
		if (this.stallTimer_) clearTimeout(this.stallTimer_);
		this.stallTimer_ = null;
	}

	private async run(resolveStarted: () => void): Promise<void> {
		let kind: 'initial' | 'cycle' = 'initial';
		while (!this.stopping_) {
			if (!await this.recover(kind)) return;
			// INVARIANT: no `await` between `settleWaiters()` and `idle()`. A `requestSync` that arrives in between would see
			// `idle_` still false, treat the loop as busy and be settled by the next cycle's end (or lost). `idle()` sets
			// `idle_` and `wakeIdle_` synchronously, and `requestSync` is their only other writer, so everything from
			// `resolveStarted()` to the end of `idle()`'s executor is one synchronous stretch (u16 pins the joined retry).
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

	// The wake-up is a single slot (`wakeIdle_`), written here and cleared by itself or by stop(); see the invariant in run().
	private idle(): Promise<void> {
		return new Promise<void>(resolve => {
			if (this.stopping_ || this.serverDied_ || this.cycleRequested_) {
				this.idle_ = false;
				resolve();
				return;
			}
			this.idle_ = true;
			this.wakeIdle_ = () => {
				this.wakeIdle_ = null;
				this.idle_ = false;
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
				this.crashTimes_ = [];
				// A success ends any reason; a serve-back (a failed attempt) never does (A13 §6).
				this.degradedReason_ = undefined;
				this.setState('serving');
				return true;
			}
			this.failures_++;
			if (outcome.degraded) this.noteDegraded(outcome.degraded);
			else if (outcome.crash) this.noteCrash();
			// A2: a 429 waits max(backoff, Retry-After).
			const delay = Math.max(this.state_ === 'degraded' ? degradedRetryMs : backoffMs(this.failures_), outcome.retryAfterMs ?? 0);
			this.options_.log(`${kind === 'initial' ? 'initial cycle' : 'cycle'} ${outcome.crash ? 'crashed' : 'failed'}: ${outcome.failure}; retrying in ${Math.round(delay / 1000)} s`);
			if (!await this.wait(delay)) return false;
		}
	}

	// One attempt, recorded for /status when it ends.
	private async attempt(kind: 'initial' | 'cycle'): Promise<Outcome> {
		const now = this.options_.now ?? (() => new Date());
		const startedAt = now();
		// R-S6 §1: a number per attempt of a cycle; the initial attempt and its retries stay 0. A serve-back or a join is not an attempt.
		if (kind === 'cycle') this.cycle_++;
		const cycle = this.cycle_;
		this.startedServerInAttempt_ = false;
		let outcome = await this.runAttempt(kind);
		if (outcome.failure) outcome = await this.serveOnly(outcome);
		this.lastAttempt_ = {
			startedAt: startedAt.toISOString(),
			finishedAt: now().toISOString(),
			result: outcome.failure ? 'failed' : 'ok',
			...(outcome.failure ? { error: outcome.label } : {}),
			cycle,
		};
		this.options_.onAttempt?.(this.lastAttempt_);
		return outcome;
	}

	private async runAttempt(kind: 'initial' | 'cycle'): Promise<Outcome> {
		const { config, dataApiPort } = this.options_;
		const now = this.options_.now ?? (() => new Date());
		this.setState(kind === 'initial' ? 'starting' : this.server_ ? 'serving' : 'cycling');

		// The initial attempts import the settings once per supervisor start, before the check, and the first server runs with
		// that token. A cycle imports a fresh token of its own after the old server's exit (step 4), so none runs before the
		// check: a skipped cycle starts no CLI child.
		if (kind === 'initial') {
			if (!this.pendingToken_) {
				const imported = await this.importConfig();
				if (imported) return imported;
			}
		} else {
			this.pendingToken_ = null;
		}

		// 1. No sync is started while the target check fails (a sync against a target that drops its sync routes would run
		// for minutes and still exit 0). The check runs while the old server serves, and calls made now run at once (A7 §2).
		const before = await this.checkTarget('before');
		if (!before.ok) return { ...failed(before.reason, before.label, before.retryAfterMs), ...(before.degraded ? { degraded: before.degraded } : {}) };
		if (this.degradedReason_ === 'sync-auth') this.clearReason('the target check', kind === 'initial' ? 'starting' : this.server_ ? 'serving' : 'cycling');

		// 2-3. Stop-the-world: nothing else may touch the profile while the CLI syncs.
		let cycleOutageStart: number | undefined;
		const old = this.server_;
		if (old) {
			this.gate_.close();
			this.cancelSearchWatch();
			await this.gate_.drain(this.options_.config.cycleQueueTimeoutS * 1000);
			if (this.stopping_) throw new Stopped();
			cycleOutageStart = Date.now();
			this.beginOutage();
			// `server start` may have ended on its own during the drain; its exit handler has then run.
			this.server_ = null;
			this.setState('cycling');
			await old.stop(this.options_.stopGraceMs ?? 3_000);
		}
		this.setState(kind === 'initial' ? 'syncing' : 'cycling');

		// 4. A fresh token on stdin after the old server's exit (it saves its settings when it ends); never in argv.
		if (kind === 'cycle') {
			const imported = await this.importConfig();
			if (imported) return imported;
		}

		const main = async (): Promise<Outcome> => {
			const synced = await this.runCli(['sync']);
			if (isCrash(synced)) return crashed(`sync ${describeExit(synced)}`, crashLabel('sync', synced));
			const syncEnded = now();
			// Ping only: the login budget (A2) allows one session probe per attempt.
			const after = this.options_.pingTarget ? await this.options_.pingTarget('after') : await pingSyncTarget(config.serverUrl);
			const verdict = judgeSync({ before: { ok: true, detail: 'ok' }, run: synced, after });
			if (!verdict.ok) return failed(verdict.reason, verdict.label);

			const classified = await this.decryptStep(synced, kind);
			if (classified) return classified;

			const server = await this.startServer();
			if (server.failure) return server;

			this.lastSync_ = syncEnded.toISOString();
			if (cycleOutageStart !== undefined) this.gate_.recordOutage(Date.now() - cycleOutageStart);
			this.options_.log(`ready: Data API up on 127.0.0.1:${dataApiPort}, last sync ${this.lastSync_}`);
			return ok;
		};
		return main();
	}

	// A9 §4-§5 after a positive sync verdict: the decrypt (when a secret is set) classified together with the sync line. Returns
	// the failure, or null when the items are decrypted (or there is nothing to decrypt).
	private async decryptStep(synced: CliExit, kind: 'initial' | 'cycle'): Promise<Outcome | null> {
		const sawLine = synced.output.some(line => passwordNeededLine.test(line));
		if (this.options_.config.masterPassword === '') {
			return sawLine ? e2eeFailure('e2ee-password', 'the account uses E2EE but there is no e2ee_master_password secret; provide it and restart the container') : null;
		}
		const decrypted = await this.runCli(['e2ee', 'decrypt', '--force']);
		if (!isCrash(decrypted)) {
			if (this.degradedReason_ === 'e2ee-password' || this.degradedReason_ === 'e2ee-decrypt') this.clearReason('e2ee decrypt', kind === 'initial' ? 'syncing' : 'cycling');
			return null;
		}
		// Exit code 1 is how the CLI reports every command error; any other end is a crash (A3).
		if (decrypted.error !== undefined || decrypted.code !== 1) return crashed(`e2ee decrypt ${describeExit(decrypted)}`, crashLabel('decrypt', decrypted));
		return sawLine
			? e2eeFailure('e2ee-password', 'the master password in the e2ee_master_password secret does not unlock the account\'s master key; correct the secret and restart the container')
			: e2eeFailure('e2ee-decrypt', 'e2ee decrypt did not complete and the sync showed no password warning; if this account does not use E2EE, remove the e2ee_master_password secret and restart the container, otherwise see the CLI log');
	}

	// `config --import`: the settings and a fresh token. Returns the failure (a crash), or null.
	private async importConfig(): Promise<Outcome | null> {
		const { config, dataApiPort, redactor } = this.options_;
		const token = (this.options_.newToken ?? (() => randomBytes(32).toString('hex')))();
		redactor.addSecret(token);
		const imported = await this.runCli(['config', '--import'], JSON.stringify(importSettings(config, token, dataApiPort)));
		if (isCrash(imported)) return crashed(`config --import ${describeExit(imported)}`, crashLabel('import', imported));
		this.pendingToken_ = token;
		return null;
	}

	// ADR-0003 A6 §3 and A8 §1: after the first success the Data API is down only inside an attempt. An attempt that ends in
	// a failure or a crash (a failed target check included) with no `server start` running, and that did not start one itself,
	// brings the Data API back with the data it has, before the backoff wait: decrypt if one is pending, a fresh token unless an
	// unused one is imported, `server start`. No sync, no probe. A crash in here counts (A3); the attempt's result is unchanged.
	private async serveOnly(outcome: Outcome): Promise<Outcome> {
		if (this.lastSync_ === undefined || this.server_ || this.startedServerInAttempt_ || this.stopping_) return outcome;
		this.options_.log(`serving the last good data again: ${outcome.label}`);
		// A decrypt can only fail again in an E2EE configuration failure, and has nothing to do without a secret (A9 §4-§5).
		const configReason = this.degradedReason_ !== undefined && this.degradedReason_ !== 'crash-loop';
		const skipDecrypt = outcome.degraded !== undefined || configReason || this.options_.config.masterPassword === '';
		if (this.decryptPending_ && !skipDecrypt) {
			const decrypted = await this.runCli(['e2ee', 'decrypt', '--force']);
			if (isCrash(decrypted)) {
				this.options_.log(`serve-back: e2ee decrypt ${describeExit(decrypted)}`);
				this.noteCrash();
			}
		}
		if (!this.pendingToken_) {
			const imported = await this.importConfig();
			if (imported) {
				this.options_.log(`serve-back: ${imported.failure}`);
				this.noteCrash();
				return outcome;
			}
		}
		const server = await this.startServer();
		if (server.failure) {
			this.options_.log(`serve-back: ${server.failure}`);
			if (server.crash) this.noteCrash();
			return outcome;
		}
		this.setState('serving');
		return outcome;
	}

	// The target check of ADR-0003 A2. The failure text carries the request and the classification only (A7 §3).
	private async checkTarget(phase: 'before'): Promise<TargetCheck> {
		const { config } = this.options_;
		const injected = this.options_.pingTarget;
		const ping = injected ? await injected(phase) : await pingSyncTarget(config.serverUrl);
		if (!ping.ok) return this.targetFailure(ping.detail);
		if (!injected) {
			const session = await probeSession(config.serverUrl, { email: config.username, password: config.syncPassword });
			if (!session.ok) return this.targetFailure(session.detail);
		}
		return { ok: true };
	}

	private targetFailure(detail: string): TargetCheck {
		const limited = /^rate-limited:(\d+)$/.exec(detail);
		const retryAfterMs = limited ? Math.min(Number(limited[1]) * 1000, maxRetryAfterMs) : undefined;
		return { ok: false, reason: `the sync target check failed: ${describeTargetFailure(detail)}`, label: `target:${labelDetail(detail)}`, retryAfterMs, ...(detail === 'auth:403' ? { degraded: 'sync-auth' as const } : {}) };
	}

	private async startServer(): Promise<Outcome> {
		const { dataApiPort, profileDir } = this.options_;
		if (this.stopping_) throw new Stopped();
		// ADR-0008: the CLI logs every request URL, token included, to log-clipper.txt; start each server with an empty
		// file (the token rotates on every start, so older tokens are useless anyway).
		const clipperLog = join(profileDir, 'log-clipper.txt');
		if (existsSync(clipperLog)) truncateSync(clipperLog);

		// The token this server starts with is used up whatever happens next.
		const token = this.pendingToken_ ?? '';
		this.pendingToken_ = null;
		this.startedServerInAttempt_ = true;
		// `sync` leaves its lock file in the temp directory: no CLI process runs here, so it is emptied before the server starts too.
		this.options_.beforeCli?.();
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
			return endedOnItsOwn ? crashed(message, crashLabel('server', exit)) : failed(message, 'server:not-ready');
		}
		void server.exited.then(exit => {
			// A server we stopped (a cycle, shutdown) is not a crash; one that ends on its own is, even with code 0.
			if (this.stopping_ || this.server_ !== server) return;
			this.server_ = null;
			this.options_.log(`server start ${describeExit(exit)}; the Data API is down`);
			this.noteCrash();
			this.serverDied_ = true;
			this.cancelSearchWatch();
			this.beginOutage();
			this.gate_.close();
			this.setState('cycling');
			this.wakeIdle_?.();
		});
		// 7-8. The Data API answers: the outage ends and the queued calls run on this server with its token.
		this.apiUp_ = true;
		// A cycle that replaced a crashed server has handled its death (a leftover flag would run one more cycle).
		this.serverDied_ = false;
		this.outageSince_ = null;
		this.clearStallTimer();
		this.watchSearch(token);
		this.gate_.open(token);
		this.options_.onServerStarted?.();
		// After the first success the Data API answering again is serving; the caller's own bookkeeping follows.
		if (this.lastSync_ !== undefined) this.setState('serving');
		return ok;
	}

	private cancelSearchWatch(): void {
		const watch = this.searchWatch_;
		this.searchWatch_ = null;
		this.searchReady_ = false;
		if (!watch) return;
		watch.cancelled = true;
		for (const timer of watch.timers) clearTimeout(timer);
		watch.timers.clear();
	}

	// A9 §2: from `/ping`, `searchReady` turns true at the 11 s floor once the probe passes, polled every 500 ms, and at 120 s
	// whatever the probe says (one warning). The window advances only when the probe confirms (a start that is stopped first
	// keeps the previous one).
	private watchSearch(token: string): void {
		this.cancelSearchWatch();
		const watch = { cancelled: false, timers: new Set<ReturnType<typeof setTimeout>>() };
		this.searchWatch_ = watch;
		const pingAt = Date.now();
		this.searchPingAt_ = pingAt;
		const indexedCursor = this.indexedCursor_;
		const api = { baseUrl: `http://127.0.0.1:${this.options_.dataApiPort}`, token };
		const probe = this.options_.probeSearchIndex ?? (this.defaultSearchProbe_ ??= createSearchProbe());
		const later = (ms: number, fn: () => void): void => {
			const timer = setTimeout(() => {
				watch.timers.delete(timer);
				if (!watch.cancelled) fn();
			}, ms);
			watch.timers.add(timer);
		};
		const ready = (confirmedCursor?: number): void => {
			for (const timer of watch.timers) clearTimeout(timer);
			watch.timers.clear();
			if (confirmedCursor !== undefined) this.indexedCursor_ = confirmedCursor;
			this.searchReady_ = true;
			this.gate_.searchReadyChanged();
		};
		const poll = (): void => {
			void (async () => {
				let answer: { ready: boolean; cursorAtPing?: number };
				try {
					answer = await probe(api, { pingAt, indexedCursor });
				} catch {
					answer = { ready: false };
				}
				if (watch.cancelled) return;
				if (answer.ready) ready(answer.cursorAtPing);
				else later(searchPollMs, poll);
			})();
		};
		later(searchFloorMs, poll);
		later(searchFailOpenMs, () => {
			this.options_.log(`search readiness was not confirmed within ${searchFailOpenMs / 1000} s of the Data API answering; searches are allowed now (the index may be behind)`);
			ready();
		});
	}

	private async runCli(command: string[], input?: string): Promise<CliExit> {
		if (this.stopping_) throw new Stopped();
		if (!this.server_) this.options_.beforeCli?.();
		const child = this.options_.cli.start(command, input);
		this.current_ = child;
		if (command[0] === 'sync') this.decryptPending_ = true;
		try {
			const exit = await child.exited;
			if (this.stopping_) throw new Stopped();
			if (command[0] === 'e2ee' && !isCrash(exit)) this.decryptPending_ = false;
			return exit;
		} finally {
			this.current_ = null;
		}
	}

	// Waits between attempts; stop() ends the wait at once (false).
	private async wait(ms: number): Promise<boolean> {
		if (this.stopping_) return false;
		this.retryAt_ = Date.now() + ms;
		try {
			await new Promise<void>(resolve => {
				const timer = setTimeout(resolve, ms);
				this.wakeUp_.signal.addEventListener('abort', () => {
					clearTimeout(timer);
					resolve();
				}, { once: true });
			});
		} finally {
			this.retryAt_ = null;
		}
		return !this.stopping_;
	}
}
