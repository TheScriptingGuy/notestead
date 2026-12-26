// The supervisor's side of the MCP sync tools (ADR-0004 R-S6 §1-§5). `sync_status` is `/status`'s body; `sync_now` goes through the
// scheduler (A2's 30 s spacing and coalescing, so a join is not a second cycle) and answers when THAT attempt ends: it listens for the
// strategy's attempt records instead of waiting on `requestSync`, which settles only after a successful cycle. Nothing here polls or sleeps.
import type { McpSync } from 'notestead-mcp';
import type { AttemptRecord, SyncStatus } from './syncStrategy.ts';
import type { Triggers } from './triggers.ts';

export interface SyncSeamOptions {
	triggers: Pick<Triggers, 'request' | 'nextDueAt'>;
	// `/status`'s snapshot (the scheduler's due time included) and its JSON body.
	status: () => SyncStatus;
	body: () => Record<string, unknown>;
	waitMaxMs: number;
}

export interface SyncSeam {
	seam: McpSync;
	// Hand every attempt record here.
	onAttempt: (record: AttemptRecord) => void;
	// Answer every waiting `sync_now` with `running` (shutdown).
	release: () => void;
}

export const createSyncSeam = (options: SyncSeamOptions): SyncSeam => {
	interface Waiter {
		cycle: number;
		resolve: (value: Record<string, unknown>) => void;
	}
	const waiters = new Set<Waiter>();

	// The cycle that satisfies a request made now: the one running (its record is not written yet), else the next one.
	const target = (status: SyncStatus): number => ((status.lastAttempt?.cycle ?? -1) < status.cycle ? status.cycle : status.cycle + 1);

	const syncNow = (wait: boolean): Promise<Record<string, unknown>> => {
		const status = options.status();
		// Before the first success the attempts (initial and retries) are all cycle 0 and no cycle can be requested yet.
		if (status.lastSync === undefined) return Promise.resolve({ state: 'running', cycle: status.cycle });
		const cycle = target(status);
		// One request per call: a call that finds a cycle running joins it, and the scheduler coalesces calls inside the spacing window.
		void options.triggers.request('manual');
		if (!wait) return Promise.resolve({ state: 'running', cycle });
		return new Promise(resolve => {
			const waiter: Waiter = { cycle, resolve: value => {
				clearTimeout(timer);
				waiters.delete(waiter);
				resolve(value);
			} };
			const timer = setTimeout(() => waiter.resolve({ state: 'running', cycle }), options.waitMaxMs);
			waiters.add(waiter);
		});
	};

	return {
		seam: {
			status: options.body,
			syncNow,
			nextSyncEta: () => {
				const due = options.triggers.nextDueAt();
				return due === null ? null : new Date(due).toISOString();
			},
		},
		onAttempt: record => {
			for (const waiter of [...waiters]) if (record.cycle >= waiter.cycle) waiter.resolve({ state: 'done', ...record });
		},
		release: () => {
			for (const waiter of [...waiters]) waiter.resolve({ state: 'running', cycle: waiter.cycle });
		},
	};
};
