// The cycle triggers (ADR-0003 Decision 2, A2, M3-AC3): a timer every SYNC_INTERVAL, a debounce WRITE_DEBOUNCE after the
// last write, and `sync_now` ('manual'). Concurrent triggers coalesce into one cycle, and cycles that triggers start are at
// least 30 s apart (A2: that keeps the session logins of the target check at <= 4 a minute); a trigger inside the window is
// deferred to the end of it. `strategy.requestSync` itself is not throttled; this scheduler is the only caller that is.
//   - A request that arrives while a cycle is running joins it (ADR-0004) and resolves when it ends.
//   - A pending trigger is satisfied by any cycle that starts after it was raised: a cycle start clears the write debounce.
//   - One timer serves all three; it is armed for the earliest due time, never earlier than the spacing allows.
// Timers are the global setTimeout (fake timers drive them in tests); nothing here sleeps to wait for a condition.
import type { SyncReason, SyncStrategy } from './syncStrategy.ts';

// A2: the minimum distance between the starts of two triggered cycles.
export const cycleSpacingMs = 30_000;

export interface TriggersOptions {
	strategy: Pick<SyncStrategy, 'requestSync' | 'busy'>;
	intervalMs: number;
	debounceMs: number;
	spacingMs?: number;
}

export class Triggers {
	private options_: TriggersOptions;
	private timer_: ReturnType<typeof setTimeout> | null = null;
	private lastStart_: number | null = null;
	// Null until the first success (the timer runs from there) / until a write.
	private intervalDue_: number | null = null;
	private writeDue_: number | null = null;
	// Resolvers of requests waiting for a cycle that has yet to start.
	private pending_: (() => void)[] | null = null;
	private stopped_ = false;

	public constructor(options: TriggersOptions) {
		this.options_ = options;
	}

	// Called once the Data API is serving for the first time: the timer runs from here.
	public start(): void {
		if (this.stopped_) return;
		this.intervalDue_ = Date.now() + this.options_.intervalMs;
		this.schedule();
	}

	// A write call through `withApi` has finished: the debounce counts from the last write.
	public noteWrite(): void {
		if (this.stopped_) return;
		this.writeDue_ = Date.now() + this.options_.debounceMs;
		this.schedule();
	}

	// `sync_now` and friends. Resolves when the cycle that satisfies the request has ended (or at shutdown).
	public request(reason: SyncReason): Promise<void> {
		if (this.stopped_) return Promise.resolve();
		if (this.options_.strategy.busy()) return this.options_.strategy.requestSync(reason);
		return new Promise<void>(resolve => {
			(this.pending_ ??= []).push(resolve);
			this.schedule();
		});
	}

	// When the scheduler will next start a cycle (ms since the epoch): the earliest due time, never earlier than the spacing
	// allows; null when nothing is due or armed (ADR-0003 A13 §3).
	public nextDueAt(): number | null {
		if (this.stopped_) return null;
		return this.dueAt(Date.now());
	}

	public stop(): void {
		this.stopped_ = true;
		if (this.timer_) clearTimeout(this.timer_);
		this.timer_ = null;
		const pending = this.pending_;
		this.pending_ = null;
		for (const resolve of pending ?? []) resolve();
	}

	private schedule(): void {
		if (this.timer_) clearTimeout(this.timer_);
		this.timer_ = null;
		if (this.stopped_) return;
		const now = Date.now();
		const at = this.dueAt(now);
		if (at === null) return;
		this.timer_ = setTimeout(() => this.tick(), Math.max(0, at - now));
	}

	private dueAt(now: number): number | null {
		const due = [this.pending_ ? now : null, this.intervalDue_, this.writeDue_].filter((t): t is number => t !== null);
		if (due.length === 0) return null;
		let at = Math.min(...due);
		if (this.lastStart_ !== null) at = Math.max(at, this.lastStart_ + (this.options_.spacingMs ?? cycleSpacingMs));
		return at;
	}

	private tick(): void {
		this.timer_ = null;
		if (this.stopped_) return;
		const now = Date.now();
		const spaced = this.lastStart_ === null || now >= this.lastStart_ + (this.options_.spacingMs ?? cycleSpacingMs);
		const writeDue = this.writeDue_ !== null && now >= this.writeDue_;
		const intervalDue = this.intervalDue_ !== null && now >= this.intervalDue_;
		if (!spaced || !(this.pending_ || writeDue || intervalDue)) {
			this.schedule();
			return;
		}
		const resolvers = this.pending_;
		this.pending_ = null;
		// A timer or a debounce that falls due while a cycle is running is covered by it (nothing to join, nothing to log).
		if (!resolvers && this.options_.strategy.busy()) {
			this.writeDue_ = null;
			this.intervalDue_ = now + this.options_.intervalMs;
			this.schedule();
			return;
		}
		const reason: SyncReason = resolvers ? 'manual' : writeDue ? 'write' : 'timer';
		// Every trigger raised so far is satisfied by this cycle.
		this.writeDue_ = null;
		this.intervalDue_ = now + this.options_.intervalMs;
		// A request that finds a cycle running joins it, and a join is not a start.
		if (!this.options_.strategy.busy()) this.lastStart_ = now;
		const done = this.options_.strategy.requestSync(reason);
		if (resolvers) {
			void done.then(() => {
				for (const resolve of resolvers) resolve();
			});
		}
		this.schedule();
	}
}
