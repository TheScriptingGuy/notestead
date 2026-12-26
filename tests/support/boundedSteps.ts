// Bounded, logged steps for harness helpers that await things which can hang (M5-H2, docs/test-plans/M5-H2.md). A Playwright CDP
// call (`newCDPSession`, `send`, `detach`) and a page evaluation have no timeout of their own, and `waitFor` cannot interrupt a probe that
// never returns; one such await held three x64 E2E jobs until the suite's 3300 s budget ran out (H-COI-HANG, the M2-AC16-03 `sw.stop()`
// hang). Every step here:
//   - logs `<scope>: <step> started`, then `… done in N ms` or `… FAILED after N ms: <reason>`, to `log` (stdout by default, so the
//     lines are in the test's stdout in the report and in junit.xml) and to the trail;
//   - must answer within its limit (`withTimeout`, the harness's one timing primitive), or fails naming the scope, the step and the
//     steps that came before it.
// `settle` is for cleanup in a `finally`: bounded and logged the same way, but it returns the failure instead of throwing, so the
// helper's own error (if any) is the one reported, as `.catch(() => undefined)` did before; it just no longer waits forever.
import { withTimeout } from './poll.ts';

export interface StepTrail {
	// every line so far, oldest first
	readonly lines: string[];
	run: <T>(step: string, limitMs: number, body: () => Promise<T>) => Promise<T>;
	settle: (step: string, limitMs: number, body: () => Promise<unknown>) => Promise<string | undefined>;
}

export interface StepTrailOptions {
	log?: (line: string) => void;
	now?: () => number;
}

const stdoutLog = (line: string): void => {
	process.stdout.write(`${new Date().toISOString()} [steps] ${line}\n`);
};

export const stepTrail = (scope: string, opts: StepTrailOptions = {}): StepTrail => {
	const log = opts.log ?? stdoutLog;
	const now = opts.now ?? Date.now;
	const lines: string[] = [];
	// `<step> (N ms)` for each finished step, for the failure message
	const finished: string[] = [];
	const record = (line: string): void => {
		lines.push(line);
		log(line);
	};
	const attempt = async <T>(step: string, limitMs: number, body: () => Promise<T>): Promise<{ value: T } | { reason: string }> => {
		const t0 = now();
		record(`${scope}: ${step} started (limit ${limitMs} ms)`);
		try {
			const value = await withTimeout(`${scope}: step "${step}"`, Promise.resolve().then(body), limitMs);
			record(`${scope}: ${step} done in ${now() - t0} ms`);
			finished.push(`${step} (${now() - t0} ms)`);
			return { value };
		} catch (error) {
			const message = error instanceof Error ? error.message : String(error);
			const reason = message.startsWith(`${scope}: step "${step}"`) ? message : `${scope}: step "${step}" failed: ${message}`;
			record(`${scope}: ${step} FAILED after ${now() - t0} ms: ${message}`);
			return { reason: `${reason}; steps done before it: ${finished.length > 0 ? finished.join(', ') : 'none'}` };
		}
	};
	return {
		lines,
		run: async (step, limitMs, body) => {
			const r = await attempt(step, limitMs, body);
			if ('reason' in r) throw new Error(r.reason);
			return r.value;
		},
		settle: async (step, limitMs, body) => {
			const r = await attempt(step, limitMs, body);
			return 'reason' in r ? r.reason : undefined;
		},
	};
};
