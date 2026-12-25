// The Data API gate (ADR-0003 Decision 2 steps 1-2 and 7-8, A6 §4, A7 §2): `withApi(fn)` runs `fn` at once while the
// CLI's Data API is up, and queues it from the start of a cycle's drain until the new `server start` answers `/ping`.
// A queued call that waits longer than CYCLE_QUEUE_TIMEOUT is refused with a 503-shaped error and never runs.
// Only calls made through `withApi` can reach the CLI's Data API (the token never leaves the supervisor), so the gate
// is the one place that knows how many are in flight.

export interface Api {
	baseUrl: string;
	token: string;
}

export interface ApiCallOptions {
	// A call that changes data: its completion arms the write debounce (M3-AC3).
	write?: boolean;
	// Hold the call until `/status.searchReady` is true (ADR-0003 A9 §3): searches.
	search?: boolean;
	// Hold the call while this resource's blob is still encrypted (A9 §1, O16 = A): file reads.
	resource?: string;
}

// What a refused call rejects with. `status`, `retryAfter` and `body` are what the gateway (M3-S6) sends as the HTTP
// 503 with `Retry-After` and the JSON body; MCP (M4) turns the same facts into an `isError` tool result.
export class SyncingError extends Error {
	public readonly status = 503;
	public readonly retryAfter: number;
	public readonly body: { error: string };

	// `what` is our own text for a hold that outlasted CYCLE_QUEUE_TIMEOUT (never CLI or server text).
	public constructor(retryAfter: number, what = 'Notestead is syncing with the Joplin Server') {
		const error = `${what}; retry in ${retryAfter} s`;
		super(error);
		this.retryAfter = retryAfter;
		this.body = { error };
	}
}

// What a call is refused with once the supervisor is stopping. The gateway tells it from other errors by type, not by text.
export class ShuttingDownError extends Error {
	public constructor() {
		super('Notestead is shutting down');
	}
}

// ADR-0004 R-S2 §5: what the MCP server tells a client about a refusal of ours. Recognised by class, never by shape; the first part of
// R-M4 §2's text (`mcp` adds ` Nothing was changed.`). Anything else is undefined, and the client is told `Internal error`.
export const describeRefusal = (error: unknown): string | undefined => {
	if (error instanceof SyncingError || error instanceof ShuttingDownError) return error.message;
	return undefined;
};

export const defaultOutageMs = 20_000;
export const retryAfterBounds = { min: 5, max: 60 };
const maxOutageSamples = 25;

// A6 §4: clamp(ceil((outageMsP50 − elapsed) / 1000), 5, 60).
export const retryAfterSeconds = (p50Ms: number, elapsedMs: number): number =>
	Math.min(retryAfterBounds.max, Math.max(retryAfterBounds.min, Math.ceil((p50Ms - elapsedMs) / 1000)));

const median = (values: number[]): number => {
	const sorted = [...values].sort((a, b) => a - b);
	const mid = Math.floor(sorted.length / 2);
	return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
};

interface Queued {
	start: () => void;
	reject: (error: unknown) => void;
	timer: ReturnType<typeof setTimeout>;
}

export interface ApiGateOptions {
	baseUrl: string;
	queueTimeoutMs: number;
	log: (line: string) => void;
	// When the Data API went down (ms since the epoch), for the Retry-After estimate; undefined outside an outage.
	outageStartedAt: () => number | undefined;
	// Called when a write call has finished.
	onWrite?: () => void;
	// A9 §3: `/status.searchReady`, and when `/ping` last answered (ms), for the search hold's Retry-After.
	searchReady?: () => boolean;
	searchPingAt?: () => number | undefined;
	// A9 §1: the resource's encryption state, read through the Data API with the current token.
	probeResource?: (api: Api, id: string) => Promise<{ encryption_applied: number; encryption_blob_encrypted: number }>;
	// How often a held file read looks at its resource (default 1 s).
	resourcePollMs?: number;
}

// A call held by `search` and/or `resource` (A9 §1 and §3): one CYCLE_QUEUE_TIMEOUT timer from its arrival covers the queue
// while the gate is closed, the index wait and the blob wait.
interface Hold {
	// Looks at the conditions now; starts the call when they are met. A no-op while the gate is closed.
	check: () => void;
	options: ApiCallOptions;
	cancel: (error: unknown) => void;
}

export class ApiGate {
	private options_: ApiGateOptions;
	private open_ = false;
	private stopped_ = false;
	private token_ = '';
	private createdAt_ = Date.now();
	private inFlight_ = new Set<object>();
	private queue_: Queued[] = [];
	private drainDone_: (() => void) | null = null;
	private outages_: number[] = [];
	private holds_ = new Set<Hold>();

	public constructor(options: ApiGateOptions) {
		this.options_ = options;
	}

	public withApi<T>(fn: (api: Api) => Promise<T>, options: ApiCallOptions = {}): Promise<T> {
		if (this.stopped_) return Promise.reject(new ShuttingDownError());
		const write = options.write === true;
		if (options.search || options.resource) return this.hold(fn, options);
		if (this.open_) return this.run(fn, write);
		return new Promise<T>((resolve, reject) => {
			const entry: Queued = {
				start: () => {
					this.run(fn, write).then(resolve, reject);
				},
				reject,
				timer: setTimeout(() => {
					this.queue_ = this.queue_.filter(e => e !== entry);
					reject(this.refusal());
				}, this.options_.queueTimeoutMs),
			};
			this.queue_.push(entry);
		});
	}

	// The Data API answers again with `token`: queued calls start, in the order they arrived.
	public open(token: string): void {
		if (this.stopped_) return;
		this.token_ = token;
		this.open_ = true;
		const queued = this.queue_;
		this.queue_ = [];
		for (const entry of queued) {
			clearTimeout(entry.timer);
			entry.start();
		}
		for (const hold of [...this.holds_]) hold.check();
	}

	// `searchReady` has turned true: the held searches look again.
	public searchReadyChanged(): void {
		for (const hold of [...this.holds_]) if (hold.options.search) hold.check();
	}

	// From here on calls queue; calls already running continue (see `drain`).
	public close(): void {
		this.open_ = false;
	}

	// Waits for the calls in flight, at most `timeoutMs` (A7 §2: counted from now). On expiry it logs one warning and gives
	// up on them: they are not retried (they may already have had effects), and a later drain doesn't wait for them again.
	public drain(timeoutMs: number): Promise<void> {
		if (this.inFlight_.size === 0 || this.stopped_) return Promise.resolve();
		return new Promise<void>(resolve => {
			const timer = setTimeout(() => {
				this.drainDone_ = null;
				this.options_.log(`drain: ${this.inFlight_.size} Data API call(s) still running after ${Math.round(timeoutMs / 1000)} s; stopping the Data API anyway`);
				this.inFlight_.clear();
				resolve();
			}, timeoutMs);
			this.drainDone_ = () => {
				clearTimeout(timer);
				this.drainDone_ = null;
				resolve();
			};
		});
	}

	// A cycle's outage ended `ms` after it began (SIGTERM to `server start`, to its `/ping`): the Retry-After estimate.
	public recordOutage(ms: number): void {
		this.outages_ = [...this.outages_, ms].slice(-maxOutageSamples);
	}

	// ADR-0003 A13 §4: the calls that have arrived and whose `fn` has not started: the closed-gate queue and every search or
	// resource hold. Running, refused and cancelled calls are not in either.
	public queuedCount(): number {
		return this.queue_.length + this.holds_.size;
	}

	// ADR-0003 A13 §5: p50 (the median, rounded) and p95 (nearest rank, always an observed value) of the last 25 measured outages;
	// null before the first one.
	public outageStats(): { p50: number; p95: number } | null {
		if (this.outages_.length === 0) return null;
		const sorted = [...this.outages_].sort((a, b) => a - b);
		return { p50: Math.round(median(sorted)), p95: sorted[Math.ceil(0.95 * sorted.length) - 1] };
	}

	// Shutdown: refuse everything queued and release a drain.
	public stop(): void {
		this.stopped_ = true;
		this.open_ = false;
		for (const entry of this.queue_) {
			clearTimeout(entry.timer);
			entry.reject(new ShuttingDownError());
		}
		this.queue_ = [];
		for (const hold of [...this.holds_]) hold.cancel(new ShuttingDownError());
		this.drainDone_?.();
	}

	private hold<T>(fn: (api: Api) => Promise<T>, options: ApiCallOptions): Promise<T> {
		return new Promise<T>((resolve, reject) => {
			let finished = false;
			let seq = 0;
			let poll: ReturnType<typeof setTimeout> | null = null;
			const finish = (): void => {
				finished = true;
				clearTimeout(timer);
				if (poll) clearTimeout(poll);
				this.holds_.delete(entry);
			};
			const timer = setTimeout(() => {
				if (finished) return;
				finish();
				reject(this.holdRefusal(options));
			}, this.options_.queueTimeoutMs);
			const entry: Hold = {
				options,
				cancel: error => {
					if (finished) return;
					finish();
					reject(error);
				},
				check: () => {
					if (finished || !this.open_) return;
					if (poll) clearTimeout(poll);
					poll = null;
					const mine = ++seq;
					void this.holdSatisfied(options).then(satisfied => {
						// A newer look, a refusal or a closed gate (a cycle began) supersedes this answer: `open()` looks again.
						if (finished || mine !== seq || !this.open_) return;
						if (satisfied) {
							finish();
							this.run(fn, options.write === true).then(resolve, reject);
						} else if (options.resource) {
							poll = setTimeout(entry.check, this.options_.resourcePollMs ?? 1_000);
						}
					});
				},
			};
			this.holds_.add(entry);
			entry.check();
		});
	}

	// Search: the index has caught up. Resource: its blob is not waiting for decryption. A probe that fails counts as "not yet"
	// (the bound still applies).
	private async holdSatisfied(options: ApiCallOptions): Promise<boolean> {
		if (options.search && !(this.options_.searchReady?.() ?? true)) return false;
		if (options.resource && this.options_.probeResource) {
			try {
				const state = await this.options_.probeResource({ baseUrl: this.options_.baseUrl, token: this.token_ }, options.resource);
				if (state.encryption_applied === 0 && state.encryption_blob_encrypted === 1) return false;
			} catch {
				return false;
			}
		}
		return true;
	}

	private holdRefusal(options: ApiCallOptions): SyncingError {
		// The gate closed again or never opened: the cycle's own estimate. Otherwise a hold on the index or the blob.
		if (!this.open_) return this.refusal();
		if (options.resource && !options.search) return new SyncingError(retryAfterBounds.min, 'The attachment is still being downloaded');
		const pingAt = this.options_.searchPingAt?.();
		const retryAfter = pingAt === undefined ? retryAfterBounds.min : retryAfterSeconds(15_000, Date.now() - pingAt);
		return new SyncingError(retryAfter, 'The search index is still catching up after the sync');
	}

	private run<T>(fn: (api: Api) => Promise<T>, write: boolean): Promise<T> {
		const id = {};
		this.inFlight_.add(id);
		let call: Promise<T>;
		try {
			call = Promise.resolve(fn({ baseUrl: this.options_.baseUrl, token: this.token_ }));
		} catch (error) {
			call = Promise.reject(error);
		}
		return call.finally(() => {
			this.inFlight_.delete(id);
			if (this.inFlight_.size === 0) this.drainDone_?.();
			if (write) this.options_.onWrite?.();
		});
	}

	private refusal(): SyncingError {
		const since = this.options_.outageStartedAt() ?? this.createdAt_;
		const p50 = this.outages_.length > 0 ? median(this.outages_) : defaultOutageMs;
		return new SyncingError(retryAfterSeconds(p50, Date.now() - since));
	}
}
