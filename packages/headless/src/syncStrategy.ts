// The SyncStrategy seam (ADR-0003 Decision 2): how the CLI is synced, decrypted and served is isolated behind this
// interface, so a future strategy (for example an upstream daemon mode) replaces it without touching the rest.
// M1-S5 delivers the minimal subset: start (initial sync + decrypt, then the Data API), status and stop. M3 adds
// requestSync (the cycle loop) and, with M3-S2, the triggers (triggers.ts) and withApi (queueing during cycles), as
// ADR-0003 specifies.
// M3-AC1: starting → syncing → serving ⇄ cycling → stopping, and `degraded` after repeated crashes.
export type SyncState = 'starting' | 'syncing' | 'serving' | 'cycling' | 'stopping' | 'degraded';

// The last attempt (a cycle, a retry, the initial attempt; a cycle skipped by the target check counts as failed). `error` is
// our own classification label (`target:auth:403`, `verdict:no-completed`, `crash:sync:exit-1`, ...), never CLI or server text
// (ADR-0003 A7 §5).
export interface AttemptRecord {
	startedAt: string;
	finishedAt: string;
	result: 'ok' | 'failed';
	error?: string;
	// ADR-0004 R-S6 §2: the strategy's `cycle` counter when this attempt started. Cycle N is done when `lastSync.cycle >= N`.
	cycle: number;
}

export interface SyncStatus {
	state: SyncState;
	// ISO-8601 UTC time of the last successful sync (Date#toISOString), once there has been one.
	lastSync?: string;
	// ADR-0003 A9 §2: upstream's search index has caught up with the data this `server start` serves. False whenever `apiUp`
	// is false and from every start until the 11 s floor and the probe have passed (or 120 s, fail-open).
	searchReady: boolean;
	// Why the state is `degraded`: a configuration failure (A9 §4, A11) or a crash loop (A11 §4, A13 §6). Set exactly while degraded.
	degradedReason?: 'crash-loop' | 'e2ee-password' | 'e2ee-decrypt' | 'sync-auth';
	// True exactly while `server start` answers /ping (false before the first success and from step 3 of a cycle to step 7).
	apiUp: boolean;
	// When the Data API went down, only while it is down after the first success (A6: the /healthz `since`).
	outageSince?: string;
	lastAttempt?: AttemptRecord;
	// ADR-0004 R-M4 §2, R-S6 §1: the number of the last cycle started since the supervisor started, from 0. One per attempt that writes an
	// `AttemptRecord` after the first success (a scheduled cycle, a retry, a cycle the target check skips); the initial attempts are 0.
	cycle: number;
	// ADR-0003 A13 §3: when the next attempt of any kind starts, while the strategy itself knows it (the deadline of the wait before
	// a retry): an ISO-8601 time; null while an attempt runs (serve-back included) and when stopping; absent while the strategy is
	// idle, where the scheduler's due time applies.
	nextSyncAt?: string | null;
	// A13 §4: `withApi` calls that have arrived and whose `fn` has not started.
	queuedRequests: number;
	// A13 §5: p50 and p95 of the last 25 measured outages (integer ms), null before the first.
	outageMsP50: number | null;
	outageMsP95: number | null;
}

// What `withApi` hands to the call: the Data API on 127.0.0.1 inside the container and the current token (ADR-0008).
export interface ApiAccess {
	baseUrl: string;
	token: string;
}

export type SyncReason = 'timer' | 'write' | 'manual';

export interface SyncStrategy {
	// Runs the initial cycle (sync + decrypt, then the Data API) with crash restarts and backoff. Resolves once
	// serving for the first time, or when stop() is called.
	start(): Promise<void>;
	status(): SyncStatus;
	// Runs one stop-the-world cycle now (or joins the one in progress); resolves when serving again or on stop().
	// Not throttled: the 30 s spacing and the coalescing are the scheduler's (triggers.ts).
	requestSync(reason: SyncReason): Promise<void>;
	// True while a cycle, a recovery or the initial attempt is running (a requestSync then joins it).
	busy(): boolean;
	// Runs `fn` against the Data API at once while it is up, and queues it from a cycle's drain until the new server
	// answers; after CYCLE_QUEUE_TIMEOUT a queued call is refused with a SyncingError (503) and `fn` never runs.
	// `search` holds the call until `searchReady` (A9 §3); `resource` holds it while that resource's blob is still encrypted
	// (A9 §1); both inside the one CYCLE_QUEUE_TIMEOUT.
	withApi<T>(fn: (api: ApiAccess) => Promise<T>, options?: { write?: boolean; search?: boolean; resource?: string }): Promise<T>;
	stop(): Promise<void>;
}
