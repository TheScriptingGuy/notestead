// FLAKE-1 F-f (docs/test-plans/FLAKE-1.md, ruling R7, FL1-U08): the step "the page can no longer self-reload" of M2-AC16-03 as a function, so its
// control flow (the early path, the late branch, the second-line fail-fast, the timeouts) can be driven deterministically on a virtual clock.
// Pure harness code: no Playwright import, and no clock or timer of its own; everything it touches is injected.
import type { WaitOptions } from '../../support/poll.ts';
import { classifyLateSelfReload, selfReloadSettled, updatedWorkerLine } from './swTimeline.ts';
import type { LateSelfReloadOutcome, LogEntry, SwEvent } from './swTimeline.ts';

export interface RegistrationState { controlled: boolean; active: string | null; installing: boolean; waiting: boolean }

export interface WatchDeps {
	loadT: number;
	// when the early step ended
	classifiedAt: number;
	// 60_000
	windowMs: number;
	// 60_000: how long the self-reloaded document may take to start the app after its registered line (R11)
	stallMs: number;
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
	stall: { parts: string[]; userReload: { committed: boolean; parts: string[]; ms: number } } | null;
}

// FLAKE-1 F-f (D5, D6): the tab is watched until upstream's worker update is over (`selfReloadSettled`, cross-checked in the page), and a late
// updated-worker line takes the documented L22 handling once. Every wait decides: it returns on its verdict or the window's end, and a timeout is
// a failure that carries the last parts and the registration state. The late-L22 note and sw-timeline-late.json are recorded before any throw.
export const watchSelfReload = async (deps: WatchDeps): Promise<WatchResult> => {
	const { loadT, classifiedAt, windowMs, timeoutMs, intervalMs } = deps;
	const updatedLines = (): string[] => deps.lines().filter(l => l.endsWith(updatedWorkerLine));
	const lateLines = (): string[] => updatedLines().filter(l => Date.parse(l.split(' ')[0]) > classifiedAt);
	let settledParts: string[] = [];
	let registration: RegistrationState | null = null;
	const settledNow = async (): Promise<true | undefined> => {
		const r = selfReloadSettled({ events: deps.events(), lines: deps.lines(), loadT });
		settledParts = r.parts;
		if (!r.settled) return undefined;
		const reg = await deps.registration();
		registration = reg;
		return reg.controlled && reg.active === 'activated' && !reg.installing && !reg.waiting ? true : undefined;
	};
	const rethrowWith = (error: unknown): never => {
		throw new Error(`${(error as Error).message} | settled: ${settledParts.join('; ')}; registration: ${registration === null ? 'not read' : JSON.stringify(registration)}`);
	};
	let late: WatchResult['late'] = null;
	const first = await deps.waitFor<'late' | 'settled'>('the page can no longer self-reload, or a late updated-worker reload line', async () => {
		if (lateLines().length > 0) return 'late';
		return (await settledNow()) ? 'settled' : undefined;
	}, { timeoutMs, intervalMs }).catch(rethrowWith);
	if (first === 'late') {
		const lateAt = Date.parse(lateLines()[0].split(' ')[0]);
		const classifyLate = async (): Promise<ReturnType<typeof classifyLateSelfReload>> => classifyLateSelfReload(deps.events(), await deps.access(), deps.lines(), classifiedAt, windowMs);
		await deps.waitFor('the late self-reload to commit, or its classification window to elapse', async () => {
			if ((await classifyLate()).outcome === 'late-committed') return true;
			return deps.now() >= lateAt + windowMs ? true : undefined;
		}, { timeoutMs, intervalMs });
		const result = await classifyLate();
		let userReload: { committed: boolean; parts: string[]; ms: number } | null = null;
		if (result.outcome === 'late-committed') {
			deps.note('late-L22', `late self-reload committed by itself (${result.parts.join('; ')})`);
		} else if (result.outcome === 'late-race') {
			userReload = await deps.userReload();
			deps.note('late-L22', `late self-reload, L22 race; the user's reload committed in ${userReload.ms} ms (${result.parts.join('; ')}; ${userReload.parts.join('; ')})`);
		} else {
			deps.note('late-L22', `late self-reload ${result.outcome} (${result.parts.join('; ')})`);
		}
		late = { outcome: result.outcome, parts: result.parts, userReload };
		await deps.attach('sw-timeline-late.json', JSON.stringify({ outcome: result.outcome, parts: result.parts, timeline: deps.events().filter(e => e.t >= classifiedAt).map(e => ({ ...e, t: e.t - loadT })) }, null, 2));
		if (result.outcome !== 'late-race' && result.outcome !== 'late-committed') throw new Error(`the late self-reload is not late-race or late-committed: ${result.outcome}, ${result.parts.join('; ')}`);
		if (userReload && !userReload.committed) throw new Error(`the user's reload of the stuck tab (late L22 race) did not commit: ${userReload.parts.join('; ')}`);
		await deps.waitFor('the page can no longer self-reload after the late reload', settledNow, {
			timeoutMs,
			intervalMs,
			failFast: () => (updatedLines().length > 1 ? 'a second updated-worker reload line' : undefined),
		}).catch(rethrowWith);
	}
	const settledAfterMs = deps.now() - loadT;
	const check = (await deps.access()).find(e => e.updateCheck === true);
	const checkNote = check ? `+${check.ts - loadT} ms` : 'not seen';
	const registrationText = registration === null ? 'not read' : JSON.stringify(registration);
	deps.note('sw-settled', `settled ${settledAfterMs} ms after the load (${settledParts.join('; ')}; registration ${registrationText}; update check at ${checkNote}${late ? `; late ${late.outcome}` : ''})`);
	await deps.attach('sw-settled.json', JSON.stringify({ settledAfterMs, parts: settledParts, registration, lateOutcome: late?.outcome ?? null, updateCheckMs: check ? check.ts - loadT : null, timeline: deps.events().map(e => ({ ...e, t: e.t - loadT })) }, null, 2));
	return { settledAfterMs, parts: settledParts, registration, late, stall: null };
};
