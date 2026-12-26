// The one polling primitive of the harness (ADR-0007: wait for conditions, never for fixed times). Every wait in
// Jest, Playwright fixtures and harness code goes through `waitFor`, or Playwright's own `expect.poll`. The interval
// between probes is the only timer the test code may use (docs/test-plans/M1-S6.md, lint follow-up F1), which is why
// it lives here and nowhere else. Shared by Jest (CommonJS through ts-jest) and Playwright/Node (ESM): no __dirname,
// no import.meta.
import { setTimeout as pause } from 'node:timers/promises';

export interface WaitOptions {
	timeoutMs?: number;
	intervalMs?: number;
	// Called after every unsuccessful probe; a returned message aborts the wait at once (for example: the container
	// being waited on has exited).
	failFast?: () => string | undefined;
}

export const waitFor = async <T>(what: string, probe: () => Promise<T | undefined>, opts: WaitOptions = {}): Promise<T> => {
	const timeoutMs = opts.timeoutMs ?? 120_000;
	const deadline = Date.now() + timeoutMs;
	let last: unknown = null;
	while (Date.now() < deadline) {
		try {
			const value = await probe();
			if (value !== undefined) return value;
		} catch (error) {
			last = error;
		}
		const fatal = opts.failFast?.();
		if (fatal) throw new Error(`while waiting for ${what}: ${fatal}`);
		await pause(opts.intervalMs ?? 250);
	}
	throw new Error(`timed out after ${timeoutMs} ms waiting for ${what}${last ? `; last error: ${String(last)}` : ''}`);
};

// "X never happens" over a bounded window anchored to an observed event (docs/testing/strategy.md §3, "Absence over a
// window"): probes until `windowMs` has passed and fails at the first probe that returns a violation message. A probe
// that throws fails too: an absence that could not be observed is not proven. Returns the number of probes made.
export const holdsFor = async (what: string, probe: () => Promise<string | undefined>, opts: { windowMs: number; intervalMs?: number }): Promise<number> => {
	const deadline = Date.now() + opts.windowMs;
	let probes = 0;
	for (;;) {
		const violation = await probe();
		probes++;
		if (violation !== undefined) throw new Error(`${what} did not hold: ${violation} (after ${probes} probes)`);
		if (Date.now() >= deadline) return probes;
		await pause(opts.intervalMs ?? 1_000);
	}
};

// A promise that must answer within `ms`: a page evaluation in a frame stuck in a navigation never does (the L22 race, M2-S5 WO-13), and
// `waitFor` cannot interrupt a probe that never returns. The abandoned promise is left to settle by itself.
export const withTimeout = async <T>(what: string, promise: Promise<T>, ms: number): Promise<T> => {
	const stop = new AbortController();
	try {
		return await Promise.race([
			promise,
			pause(ms, undefined, { signal: stop.signal }).then(() => { throw new Error(`${what} did not answer within ${ms} ms`); }, () => new Promise<never>(() => undefined)),
		]);
	} finally {
		stop.abort();
	}
};

// A bounded retry with growing waits, for a request to a service outside the test's control that can be briefly
// unavailable (C-Q10: a 503 from an upstream host). Each attempt answers `{ value }` (done) or `{ retry: reason }`
// (wait `delaysMs[i]`, then try again); an attempt that throws ends the retry at once. After `delaysMs.length + 1`
// attempts the result is `{ exhausted: <the last reason>, attempts }`. The waits live here, next to `waitFor`'s
// interval, because this is the harness's one timing primitive; `sleep` is injectable so that rows can record them.
export type AttemptResult<T> = { value: T } | { retry: string };
export const retryWithBackoff = async <T>(attempt: () => Promise<AttemptResult<T>>, opts: { delaysMs: readonly number[]; sleep?: (ms: number) => Promise<void> }): Promise<{ value: T } | { exhausted: string; attempts: number }> => {
	const sleep = opts.sleep ?? ((ms: number) => pause(ms));
	const attempts = opts.delaysMs.length + 1;
	let last = '';
	for (let n = 1; n <= attempts; n++) {
		const r = await attempt();
		if ('value' in r) return r;
		last = r.retry;
		if (n < attempts) await sleep(opts.delaysMs[n - 1]);
	}
	return { exhausted: last, attempts };
};
