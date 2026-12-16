// The SyncStrategy seam (ADR-0003 Decision 2): how the CLI is synced, decrypted and served is isolated behind this
// interface, so a future strategy (for example an upstream daemon mode) replaces it without touching the rest.
// M1-S5 delivers the minimal subset: start (initial sync + decrypt, then the Data API), status and stop. M3 adds
// requestSync (the cycle loop and its triggers) and withApi (queueing during cycles), as ADR-0003 specifies.
// M3-AC1: starting → syncing → serving ⇄ cycling → stopping, and `degraded` after repeated crashes.
export type SyncState = 'starting' | 'syncing' | 'serving' | 'cycling' | 'stopping' | 'degraded';

export interface SyncStatus {
	state: SyncState;
	// ISO-8601 UTC time of the last successful sync (Date#toISOString), once there has been one.
	lastSync?: string;
}

export type SyncReason = 'timer' | 'write' | 'manual';

export interface SyncStrategy {
	// Runs the initial cycle (sync + decrypt, then the Data API) with crash restarts and backoff. Resolves once
	// serving for the first time, or when stop() is called.
	start(): Promise<void>;
	status(): SyncStatus;
	// Runs one stop-the-world cycle now (or joins the one in progress); resolves when serving again or on stop().
	// Triggers, ordering, debounce and queueing are M3-S2.
	requestSync(reason: SyncReason): Promise<void>;
	stop(): Promise<void>;
}
