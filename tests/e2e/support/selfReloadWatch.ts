// FLAKE-1 F-f (docs/test-plans/FLAKE-1.md, ruling R7, FL1-U08): the step "the page can no longer self-reload" of M2-AC16-03 as a function, so its
// control flow (the early path, the late branch, the second-line fail-fast, the timeouts) can be driven deterministically on a virtual clock.
// Pure harness code: no Playwright import, and no clock or timer of its own; everything it touches is injected.
import type { WaitOptions } from '../../support/poll.ts';
import type { LateSelfReloadOutcome, LogEntry, SwEvent } from './swTimeline.ts';

export interface RegistrationState { controlled: boolean; active: string | null; installing: boolean; waiting: boolean }

export interface WatchDeps {
	loadT: number;
	// when the early step ended
	classifiedAt: number;
	// 60_000
	windowMs: number;
	// appStartTimeoutMs
	timeoutMs: number;
	// 500
	intervalMs: number;
	now: () => number;
	waitFor: <T>(what: string, probe: () => Promise<T | undefined>, opts: WaitOptions) => Promise<T>;
	events: () => SwEvent[];
	// ctx.console.slice(consoleMark)
	lines: () => string[];
	access: () => Promise<LogEntry[]>;
	registration: () => Promise<RegistrationState>;
	userReload: () => Promise<{ committed: boolean; parts: string[]; ms: number }>;
	note: (type: string, description: string) => void;
	attach: (name: string, json: string) => Promise<void>;
}

export interface WatchResult {
	settledAfterMs: number;
	parts: string[];
	registration: RegistrationState | null;
	late: { outcome: LateSelfReloadOutcome; parts: string[]; userReload: { committed: boolean; parts: string[]; ms: number } | null } | null;
}

export const watchSelfReload = async (_deps: WatchDeps): Promise<WatchResult> => {
	throw new Error('watchSelfReload: not implemented (FL1-U08 RED)');
};
