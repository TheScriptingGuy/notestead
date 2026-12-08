// FLAKE-1 F-f (docs/test-plans/FLAKE-1.md, ruling R7, FL1-U08): `watchSelfReload` is the step "the page can no longer self-reload" of M2-AC16-03
// as a function. It is driven here on a virtual clock with F-f's and repeat4's timelines, so the late branch (which has never run on the Pi: the
// browser's update check comes 15 s after the load there) has its control flow proven without a browser. No real timers, no browser.
import { describe, expect, test } from '@jest/globals';
import { watchSelfReload } from '../../e2e/support/selfReloadWatch.ts';
import type { RegistrationState, WatchDeps } from '../../e2e/support/selfReloadWatch.ts';
import { updatedWorkerLine } from '../../e2e/support/swTimeline.ts';
import type { LogEntry, SwEvent } from '../../e2e/support/swTimeline.ts';
import type { WaitOptions } from '../../support/poll.ts';

const load = Date.parse('2026-12-07T12:21:35.200Z');
const wv = (t: number, versionId: string, status: string, runningStatus = 'running'): SwEvent => ({ t, kind: 'workerVersionUpdated', versionId, status, runningStatus });
const requested = (t: number): SwEvent => ({ t, kind: 'frameRequestedNavigation', reason: 'reload', path: '/' });
const started = (t: number): SwEvent => ({ t, kind: 'frameStartedLoading' });
const navigated = (t: number, path = '/', main = true): SwEvent => ({ t, kind: 'frameNavigated', path, main });
const get = (ts: number, path = '/', status = 200): LogEntry => ({ method: 'GET', path, status, ts });
const consoleLine = (t: number, text = updatedWorkerLine): string => `${new Date(t).toISOString()} [log] ${text}`;
const registered = (t: number): string => consoleLine(t, 'COOP/COEP Service Worker registered http://127.0.0.1:1/');

// a timed item of the script: what the page, the CDP session or the container's log shows once the clock has reached `at`
interface Item { at: number; event?: SwEvent; line?: string; entry?: LogEntry }
const ev = (e: SwEvent): Item => ({ at: e.t, event: e });
const ln = (t: number, text?: string): Item => ({ at: t, line: consoleLine(t, text) });
const reg = (t: number): Item => ({ at: t, line: registered(t) });
const en = (e: LogEntry): Item => ({ at: e.ts, entry: e });

// F-f (CI arm64, run 47813167089): the stuck tab. Early classification at +2.2 s, the line at +3.82 s, no commit, no GET / after it.
const ffEvents = [wv(load - 50, '0', 'activated'), navigated(load + 50), wv(load + 3_810, '1', 'installing'), requested(load + 3_830), started(load + 3_835),
	wv(load + 3_900, '0', 'redundant', 'stopped'), wv(load + 3_905, '1', 'activating'), wv(load + 4_700, '1', 'activated')];
const ffScript = (): Item[] => [
	...ffEvents.map(ev),
	reg(load + 120), ln(load + 2_000, 'Starting application ...'), ln(load + 3_700, 'Synchronizer: Operations completed:'), ln(load + 3_820),
	en(get(load + 10)), en(get(load + 90, '/serviceWorker.bundle.js', 200)), en({ ...get(load + 3_800, '/serviceWorker.bundle.js', 304), updateCheck: true }),
];
// repeat4 (Pi arm64, WO-FF3 R2): the line 53 ms before the commit it caused, then the new document registered. The three events after the commit are synthetic.
const r4Events = [wv(load - 50, '0', 'activated'), navigated(load + 530), wv(load + 15_223, '1', 'new'), wv(load + 15_238, '1', 'installing'),
	requested(load + 15_249), started(load + 15_249), wv(load + 15_253, '1', 'installed'), navigated(load + 15_301),
	wv(load + 15_400, '0', 'redundant', 'stopped'), wv(load + 15_420, '1', 'activating'), wv(load + 15_900, '1', 'activated')];
const r4Script = (startAt = load + 17_250): Item[] => [
	...r4Events.map(ev),
	reg(load + 617), ln(load + 2_000, 'Starting application ...'), ln(load + 15_248), reg(load + 17_198), ln(startAt, 'Starting application ...'),
	en(get(load + 10)), en({ ...get(load + 15_201, '/serviceWorker.bundle.js', 304), updateCheck: true }),
];

// F-g: the same without the new document's `Starting application` line
const r4Stall = (): Item[] => r4Script().filter(i => i.at !== load + 17_250);

const okRegistration: RegistrationState = { controlled: true, active: 'activated', installing: false, waiting: false };

const setup = (script: Item[], classifiedAt: number, over: { registration?: () => RegistrationState; reloadCommitted?: boolean; startAfterReload?: boolean; reloadRegisteredAfterMs?: number | null; afterReload?: (t: number) => Item[] } = {}) => {
	const clock = { t: classifiedAt };
	const items = [...script];
	const calls = { userReload: [] as number[], registration: 0 };
	const notes: { type: string; description: string }[] = [];
	const attachments: { name: string; json: string }[] = [];
	const upTo = (): Item[] => items.filter(i => i.at <= clock.t);
	// mirrors tests/support/poll.ts on the virtual clock
	const waitFor = async <T>(what: string, probe: () => Promise<T | undefined>, opts: WaitOptions): Promise<T> => {
		const timeoutMs = opts.timeoutMs ?? 120_000;
		const deadline = clock.t + timeoutMs;
		let last: unknown = null;
		while (clock.t < deadline) {
			try {
				const value = await probe();
				if (value !== undefined) return value;
			} catch (error) {
				last = error;
			}
			const fatal = opts.failFast?.();
			if (fatal) throw new Error(`while waiting for ${what}: ${fatal}`);
			clock.t += opts.intervalMs ?? 250;
		}
		throw new Error(`timed out after ${timeoutMs} ms waiting for ${what}${last ? `; last error: ${String(last)}` : ''}`);
	};
	const deps: WatchDeps = {
		loadT: load,
		classifiedAt,
		windowMs: 60_000,
		stallMs: 60_000,
		timeoutMs: 180_000,
		intervalMs: 500,
		now: () => clock.t,
		waitFor,
		events: () => upTo().flatMap(i => (i.event ? [i.event] : [])),
		lines: () => upTo().flatMap(i => (i.line ? [i.line] : [])),
		access: async () => upTo().flatMap(i => (i.entry ? [i.entry] : [])),
		registration: async () => { calls.registration++; return over.registration ? over.registration() : okRegistration; },
		userReload: async () => {
			calls.userReload.push(clock.t);
			const regAfter = over.reloadRegisteredAfterMs === undefined ? 400 : over.reloadRegisteredAfterMs;
			items.push(ev(navigated(clock.t + 300)), ...(regAfter === null ? [] : [reg(clock.t + regAfter)]), ...(over.startAfterReload === false || regAfter === null ? [] : [ln(clock.t + regAfter + 50, 'Starting application ...')]), ...(over.afterReload?.(clock.t) ?? []));
			clock.t += 500;
			return { committed: over.reloadCommitted ?? true, parts: ['fake'], ms: 500 };
		},
		note: (type, description) => { notes.push({ type, description }); },
		attach: async (name, json) => { attachments.push({ name, json }); },
	};
	return { deps, clock, calls, notes, attachments };
};

const names = (a: { name: string }[]): string[] => a.map(x => x.name);

describe('the self-reload watch as a function (FLAKE-1 F-f, FL1-U08)', () => {
	test('wo-01 the early path: no late branch, no user reload, settled when the new document registered', async () => {
		const h = setup(r4Script(), load + 15_400);
		const r = await watchSelfReload(h.deps);
		expect(r.late).toBeNull();
		expect(h.calls.userReload).toEqual([]);
		expect(r.settledAfterMs).toBeGreaterThanOrEqual(17_198);
		expect(r.settledAfterMs).toBeLessThanOrEqual(17_698);
		expect(r.registration).toEqual(okRegistration);
		expect(h.notes.filter(n => n.type === 'sw-settled')).toHaveLength(1);
		expect(h.notes.filter(n => n.type === 'late-L22')).toEqual([]);
		expect(names(h.attachments)).toEqual(['sw-settled.json']);
	});

	test('wo-02 F-f, the stuck tab: late-race decided at the line + 60 s, one user reload, then settled', async () => {
		const h = setup(ffScript(), load + 2_200);
		const r = await watchSelfReload(h.deps);
		expect(r.late?.outcome).toBe('late-race');
		expect(h.calls.userReload).toHaveLength(1);
		expect(h.calls.userReload[0]).toBeGreaterThanOrEqual(load + 3_820 + 60_000);
		expect(r.late?.userReload?.committed).toBe(true);
		expect(h.notes.filter(n => n.type === 'late-L22')).toHaveLength(1);
		expect(h.notes.find(n => n.type === 'late-L22')?.description).toMatch(/^late self-reload, L22 race/);
		expect(h.notes.filter(n => n.type === 'sw-settled')).toHaveLength(1);
		expect(names(h.attachments)).toEqual(expect.arrayContaining(['sw-timeline-late.json', 'sw-settled.json']));
	});

	test('wo-03 F-f where the late reload committed by itself: late-committed on the commit, no user reload', async () => {
		const h = setup([...ffScript(), ev(navigated(load + 3_950)), en(get(load + 3_960)), reg(load + 5_000), ln(load + 5_100, 'Starting application ...')], load + 2_200);
		const r = await watchSelfReload(h.deps);
		expect(r.late?.outcome).toBe('late-committed');
		expect(h.calls.userReload).toEqual([]);
		expect(r.settledAfterMs).toBeLessThan(10_000);
		expect(h.notes.filter(n => n.type === 'late-L22')).toHaveLength(1);
		expect(h.notes.find(n => n.type === 'late-L22')?.description).toMatch(/^late self-reload committed by itself/);
	});

	test('wo-04 NEG: a second updated-worker line after the user reload fails at once', async () => {
		const h = setup(ffScript(), load + 2_200, { afterReload: t => [ev(wv(t + 450, '2', 'installing')), ln(t + 600)] });
		await expect(watchSelfReload(h.deps)).rejects.toThrow(/while waiting for the page can no longer self-reload after the late reload: a second updated-worker reload line/);
	});

	test('wo-05 NEG: never settled times out after 180 s with the parts', async () => {
		const script = ffScript().filter(i => i.line !== consoleLine(load + 3_820) && !(i.event?.versionId === '1' && i.event.status === 'activated'));
		const h = setup(script, load + 2_200);
		await expect(watchSelfReload(h.deps)).rejects.toThrow(/^timed out after 180000 ms waiting for the page can no longer self-reload, or a late updated-worker reload line \| settled: .*\(iii\)[^;]*missing/);
	});

	test('wo-06 NEG: a user reload that does not commit fails, after the late-L22 note and sw-timeline-late.json were recorded', async () => {
		const h = setup(ffScript(), load + 2_200, { reloadCommitted: false });
		await expect(watchSelfReload(h.deps)).rejects.toThrow(/the user's reload of the stuck tab \(late L22 race\) did not commit/);
		expect(h.notes.filter(n => n.type === 'late-L22')).toHaveLength(1);
		expect(names(h.attachments)).toContain('sw-timeline-late.json');
	});

	test('wo-07 NEG: the page cross-check (a waiting worker) keeps the step from settling, and the message carries the registration', async () => {
		const h = setup(r4Script(), load + 15_400, { registration: () => ({ ...okRegistration, waiting: true }) });
		const failure = await watchSelfReload(h.deps).then(() => '', (e: Error) => e.message);
		expect(failure).toContain('| settled: ');
		expect(failure).toContain('"waiting":true');
	});

	// FLAKE-1 F-g (R11, FL1-U09): the self-reloaded document registered and never started the app (CI x64 main e2e 47911660958; F-b and F-e had the same shape).
	// The watch also waits for the app to start; 60 s after the registered line it applies the documented user reload once.
	test('wo-08 F-g, the early C-stall: the new document never starts the app, one user reload at the registered line + 60 s, then settled', async () => {
		const h = setup(r4Stall(), load + 15_400);
		const r = await watchSelfReload(h.deps);
		expect(r.late).toBeNull();
		expect(r.stall).not.toBeNull();
		expect(r.stall?.userReload.committed).toBe(true);
		expect(h.calls.userReload).toHaveLength(1);
		expect(h.calls.userReload[0]).toBeGreaterThanOrEqual(load + 17_198 + 60_000);
		const stallNotes = h.notes.filter(n => n.type === 'C-stall');
		expect(stallNotes).toHaveLength(1);
		expect(stallNotes[0].description).toMatch(/^self-reloaded document stalled before the app started; the user's reload committed/);
		expect(names(h.attachments)).toEqual(['sw-stall.json', 'sw-settled.json']);
	});

	test('wo-09 F-b/F-e: late-committed, then the new document never starts the app: one user reload', async () => {
		const h = setup([...ffScript(), ev(navigated(load + 3_950)), en(get(load + 3_960)), reg(load + 5_000)], load + 2_200);
		const r = await watchSelfReload(h.deps);
		expect(r.late?.outcome).toBe('late-committed');
		expect(h.calls.userReload).toHaveLength(1);
		expect(h.calls.userReload[0]).toBeGreaterThanOrEqual(load + 5_000 + 60_000);
		expect(h.notes.filter(n => n.type === 'late-L22')).toHaveLength(1);
		expect(h.notes.filter(n => n.type === 'C-stall')).toHaveLength(1);
		expect(names(h.attachments)).toEqual(['sw-timeline-late.json', 'sw-stall.json', 'sw-settled.json']);
	});

	test('wo-10 NEG: the user reload of the stalled tab does not commit: fails, named, with the diagnostics kept', async () => {
		const h = setup(r4Stall(), load + 15_400, { reloadCommitted: false });
		await expect(watchSelfReload(h.deps)).rejects.toThrow(/the user's reload of the stalled tab \(C-stall\) did not commit/);
		expect(h.notes.filter(n => n.type === 'C-stall')).toHaveLength(1);
		expect(names(h.attachments)).toContain('sw-stall.json');
	});

	test('wo-11 NEG: a second stall after the user reload fails, named', async () => {
		const h = setup(r4Stall(), load + 15_400, { startAfterReload: false });
		await expect(watchSelfReload(h.deps)).rejects.toThrow(/a second stall after the user's reload \(C-stall\) \| settled: /);
	});

	test('wo-12 the boundary: the app starts 59 s after the registered line, so there is no user reload and the watch waits for it', async () => {
		const h = setup(r4Script(load + 76_198), load + 15_400);
		const r = await watchSelfReload(h.deps);
		expect(h.calls.userReload).toEqual([]);
		expect(r.stall).toBeNull();
		expect(r.settledAfterMs).toBeGreaterThanOrEqual(76_198);
	});

	// FLAKE-1 F-g (R11, FL1-U09): the code exists since 83f4b37, so wo-13 and wo-14 are pinning cases, proven by sensitivity S-f9 (remove the stall-clock delete after the user reload) instead of a RED.
	test('wo-13 the reloaded document registers 3 s after the user reload returns: it settles with no second stall', async () => {
		const h = setup(r4Stall(), load + 15_400, { reloadRegisteredAfterMs: 3_000 });
		const r = await watchSelfReload(h.deps);
		expect(r.stall?.userReload.committed).toBe(true);
		expect(h.calls.userReload).toHaveLength(1);
		expect(h.notes.filter(n => n.type === 'C-stall')).toHaveLength(1);
		expect(r.settledAfterMs).toBeGreaterThanOrEqual(h.calls.userReload[0] - load + 3_050);
	});

	test('wo-14 NEG: the reloaded document never registers: a second stall fails no earlier than the reload + 60 s', async () => {
		const h = setup(r4Stall(), load + 15_400, { reloadRegisteredAfterMs: null, startAfterReload: false });
		await expect(watchSelfReload(h.deps)).rejects.toThrow(/a second stall after the user's reload \(C-stall\)/);
		expect(h.clock.t).toBeGreaterThanOrEqual(h.calls.userReload[0] + 60_000);
	});
});
