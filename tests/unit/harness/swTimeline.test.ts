// The classifier of upstream's service-worker self-reload (docs/test-plans/M2-S5.md RU-12, RU-13; swu-01…05): from the CDP timeline of
// the page and the container's access log it says `committed`, `race` (limitation L22: all four parts of the signature) or `unknown`.
// Synthetic timelines, so the strictness of the race matcher does not depend on the browser's luck.
import { describe, expect, test } from '@jest/globals';
import { classifyFirstVisitCache, classifyLateSelfReload, classifySelfReload, firstVisitDocuments, judgeUserReload, newDocumentStart, selfReloadSettled, updatedWorkerLine } from '../../e2e/support/swTimeline.ts';
import type { LogEntry, SwEvent } from '../../e2e/support/swTimeline.ts';

const line = 10_000;
const wv = (t: number, versionId: string, status: string, runningStatus = 'running'): SwEvent => ({ t, kind: 'workerVersionUpdated', versionId, status, runningStatus });
const requested = (t: number): SwEvent => ({ t, kind: 'frameRequestedNavigation', reason: 'reload', path: '/' });
const started = (t: number): SwEvent => ({ t, kind: 'frameStartedLoading' });
const navigated = (t: number, path = '/', main = true): SwEvent => ({ t, kind: 'frameNavigated', path, main });
const get = (ts: number, path = '/', status = 200): { method: string; path: string; status: number; ts: number } => ({ method: 'GET', path, status, ts });

const prelude = [wv(line - 3000, '0', 'activated'), wv(line - 20, '1', 'installing'), wv(line - 5, '1', 'installed')];
const raceEvents = [...prelude, requested(line + 5), started(line + 10), wv(line + 40, '0', 'activated', 'stopping'), wv(line + 60, '0', 'redundant', 'stopped'), wv(line + 65, '1', 'activating'), wv(line + 1000, '1', 'activated')];

describe('self-reload classifier', () => {
	test('swu-01 a main-frame navigation and a GET / after the line is committed', () => {
		const events = [...prelude, requested(line + 5), started(line + 10), wv(line + 40, '0', 'activated', 'stopping'), navigated(line + 120)];
		const r = classifySelfReload(events, [get(line + 40)], line);
		expect(r.outcome).toBe('committed');
	});

	test('swu-02 the full race signature (i to iv) is the race', () => {
		const r = classifySelfReload(raceEvents, [get(line - 5000), get(line + 7000, '/serviceWorker.bundle.js', 304)], line);
		expect(r.outcome).toBe('race');
		expect(r.parts.join(' ')).toMatch(/\(i\).*\(ii\).*\(iii\).*\(iv\)/);
	});

	test('swu-03 a hang without part (ii), the old version redundant and the new one activating, is unknown and names (ii)', () => {
		const r = classifySelfReload(raceEvents.filter(e => e.kind !== 'workerVersionUpdated'), [], line);
		expect(r.outcome).toBe('unknown');
		expect(r.parts.join(' ')).toMatch(/\(ii\)[^;]*missing/);
		// only the redundant event missing is also unknown
		expect(classifySelfReload(raceEvents.filter(e => !(e.kind === 'workerVersionUpdated' && e.status === 'redundant')), [], line).outcome).toBe('unknown');
	});

	test('swu-04 a hang that nevertheless has a GET / after the line is unknown and names (iv)', () => {
		const r = classifySelfReload(raceEvents, [get(line + 300)], line);
		expect(r.outcome).toBe('unknown');
		expect(r.parts.join(' ')).toMatch(/\(iv\)[^;]*missing/);
	});

	test('swu-05 a hang with no reload request is unknown and names (i); a navigation of about:blank is no commit', () => {
		const r = classifySelfReload(raceEvents.filter(e => e.kind !== 'frameRequestedNavigation'), [], line);
		expect(r.outcome).toBe('unknown');
		expect(r.parts.join(' ')).toMatch(/\(i\)[^;]*missing/);
		const blank = classifySelfReload([...raceEvents, navigated(line + 500, 'blank')], [], line);
		expect(blank.outcome).toBe('race');
	});
	// RU-15: the user's reload in the race branch is judged by the browser's commit and the server's log, not by Playwright's promise
	const t0 = 50_000;
	const ok = { state: 'resolved' } as const;
	const aborted = { state: 'rejected', message: 'page.reload: net::ERR_ABORTED; maybe frame was detached?' } as const;

	test('swu-06 a resolved reload with a main-frame commit and a GET / is committed', () => {
		const r = judgeUserReload(ok, [navigated(t0 + 100)], [get(t0 + 20)], t0);
		expect(r.committed).toBe(true);
	});

	test('swu-07 ERR_ABORTED with a commit and a GET / is committed (the reload replaced the stuck self-reload)', () => {
		const r = judgeUserReload(aborted, [navigated(t0 + 100)], [get(t0 + 20)], t0);
		expect(r.committed).toBe(true);
		expect(r.parts.join(' ')).toMatch(/ERR_ABORTED/);
	});

	test('swu-08 a GET / without a commit, or a commit without a GET /, is not committed', () => {
		expect(judgeUserReload(aborted, [], [get(t0 + 20)], t0).committed).toBe(false);
		expect(judgeUserReload(ok, [navigated(t0 + 100)], [], t0).committed).toBe(false);
		// events before t0 do not count, and neither does about:blank
		expect(judgeUserReload(ok, [navigated(t0 - 100), navigated(t0 + 10, 'blank')], [get(t0 + 20)], t0).committed).toBe(false);
	});

	test('swu-09 any other rejection fails, named, even with a commit and a GET /', () => {
		const r = judgeUserReload({ state: 'rejected', message: 'page.reload: net::ERR_FAILED' }, [navigated(t0 + 100)], [get(t0 + 20)], t0);
		expect(r.committed).toBe(false);
		expect(r.parts.join(' ')).toMatch(/ERR_FAILED/);
	});
	// RU-17: (N) the browser found the new worker at the start of the navigation, so upstream's page script never saw `updatefound`
	const load = { t: line - 5_000, previousVersionId: '0' };
	const nEvents = [wv(load.t + 10, '0', 'activated'), wv(load.t + 300, '1', 'installing'), wv(load.t + 400, '1', 'installed'), wv(load.t + 450, '1', 'activating'), wv(load.t + 600, '1', 'activated')];
	const swGet = (ts: number, status: number): { method: string; path: string; status: number; ts: number } => get(ts, '/serviceWorker.bundle.js', status);

	test('swu-10 no reload line, a new version activated, no reload navigation and a 200 for the worker script is (N)', () => {
		const r = classifySelfReload(nEvents, [get(load.t + 5), swGet(load.t + 8, 200)], undefined, 60_000, load);
		expect(r.outcome).toBe('updated-at-navigation');
		expect(r.parts.join(' ')).toMatch(/0 .* 1/);
	});

	test('swu-11 (N) without the new version activating (ii) is unknown, and names (ii)', () => {
		const r = classifySelfReload(nEvents.filter(e => !(e.versionId === '1' && (e.status === 'activating' || e.status === 'activated'))), [swGet(load.t + 8, 200)], undefined, 60_000, load);
		expect(r.outcome).toBe('unknown');
		expect(r.parts.join(' ')).toMatch(/\(N\)[^;]*activated: missing/);
	});

	test('swu-12 (N) with only a 304 for the worker script (iv) is unknown, and names (iv)', () => {
		const r = classifySelfReload(nEvents, [swGet(load.t + 8, 304)], undefined, 60_000, load);
		expect(r.outcome).toBe('unknown');
		expect(r.parts.join(' ')).toMatch(/\(iv\)[^;]*missing/);
		// a reload navigation after the load (iii) also rules (N) out
		expect(classifySelfReload([...nEvents, requested(load.t + 700)], [swGet(load.t + 8, 200)], undefined, 60_000, load).outcome).toBe('unknown');
	});

	test('swu-13 with a reload line the outcome is never (N)', () => {
		const r = classifySelfReload([...nEvents, requested(line + 5)], [swGet(load.t + 8, 200)], line, 60_000, load);
		expect(r.outcome).not.toBe('updated-at-navigation');
	});
	// RU-24: (C) is proven by the timeline, the console line is not required; (M) the update missed at this load
	const lt = { t: 100_000, previousVersionId: '0' };
	const cEvents = [wv(lt.t + 5, '0', 'activated'), wv(lt.t + 3063, '1', 'installing'), requested(lt.t + 3063), navigated(lt.t + 3064)];

	test('swu-14 a page-requested reload with a new version installing, a main-frame commit and a GET / is (C) without a console line', () => {
		const r = classifySelfReload(cEvents, [get(lt.t + 3070, '/', 304)], undefined, 60_000, lt);
		expect(r.outcome).toBe('committed');
	});

	test('swu-15 the same with the console line seen is still (C), and without the GET / it is not', () => {
		expect(classifySelfReload(cEvents, [get(lt.t + 3070, '/', 304)], lt.t + 3062, 60_000, lt).outcome).toBe('committed');
		expect(classifySelfReload(cEvents, [], undefined, 60_000, lt).outcome).toBe('unknown');
	});

	test('swu-16 no new version, no reload request, the active version unchanged and a 200 for the worker script is (M)', () => {
		const r = classifySelfReload([wv(lt.t + 5, '0', 'activated')], [get(lt.t + 4, '/', 200), swGet(lt.t + 8, 200), swGet(lt.t + 3000, 304)], undefined, 60_000, lt);
		expect(r.outcome).toBe('missed-at-load');
	});

	test('swu-17 (M) without the 200 for the worker script, or with a reload request, is unknown', () => {
		expect(classifySelfReload([wv(lt.t + 5, '0', 'activated')], [swGet(lt.t + 8, 304)], undefined, 60_000, lt).outcome).toBe('unknown');
		expect(classifySelfReload([wv(lt.t + 5, '0', 'activated'), requested(lt.t + 100)], [swGet(lt.t + 8, 200)], undefined, 60_000, lt).outcome).toBe('unknown');
	});

	// FLAKE-1 F-f, ruling R9 (FL1-U01\u2033): the access log's `ts` is the container's clock, every SwEvent's `t` is when the test process handled the message.
	// WO-FF3e's R1 stamped the reload request 251 ms AFTER the reload's own `GET /` (the test process was blocked by a synchronous `podman logs`), so a
	// comparison of the two streams missed it. The anchor is inside the access log: a navigation `GET /` at or after the browser's update check.
	describe('same-stream anchor for the reload\'s GET / (FLAKE-1 F-f, R9)', () => {
		const ld = 100_000;
		const nav = (ts: number, status = 304): LogEntry => ({ ...get(ts, '/', status), navigate: true });
		const chk = (ts: number): LogEntry => ({ ...get(ts, '/serviceWorker.bundle.js', 304), updateCheck: true });
		const r1Events = [wv(ld - 2, '0', 'activated'), navigated(ld + 441), wv(ld + 15_351, '1', 'new'), wv(ld + 15_639, '1', 'installing'), requested(ld + 15_640),
			started(ld + 15_640), wv(ld + 15_641, '1', 'installed'), navigated(ld + 15_649), wv(ld + 22_611, '0', 'redundant', 'stopped'), wv(ld + 22_611, '1', 'activating'),
			wv(ld + 22_941, '1', 'activated')];
		const r1Access = (): LogEntry[] => [get(ld - 259), nav(ld + 30, 200), get(ld + 110, '/serviceWorker.bundle.js', 200), chk(ld + 15_330), nav(ld + 15_389), get(ld + 15_672, '/serviceWorker.bundle.js', 304)];
		const call = (events: SwEvent[], access: LogEntry[]): ReturnType<typeof classifySelfReload> => classifySelfReload(events, access, ld + 15_639, 60_000, { t: ld, previousVersionId: '0' });

		test('swu-18 R1: the reload\'s navigation GET / 251 ms before the request\'s stamp, after the update check, is committed', () => {
			const r = call(r1Events, r1Access());
			expect(r.outcome).toBe('committed');
			expect(r.parts.join(' ')).toContain('a navigation GET / after the browser\'s update check (container clock)');
		});

		test('swu-19 NEG: without that GET / the outcome is unknown', () => {
			expect(call(r1Events, r1Access().filter(e => e.ts !== ld + 15_389)).outcome).toBe('unknown');
		});

		test('swu-20 NEG: the same GET / without the navigate mark is unknown', () => {
			expect(call(r1Events, r1Access().map(e => (e.ts === ld + 15_389 ? get(ld + 15_389, '/', 304) : e))).outcome).toBe('unknown');
		});

		test('swu-21 NEG: the update check after that GET / (and before the request) is unknown', () => {
			expect(call(r1Events, r1Access().map(e => (e.updateCheck ? chk(ld + 15_400) : e))).outcome).toBe('unknown');
		});

		test('swu-22 NEG, the race is tightened: no commit, but a navigation GET / after the update check, is unknown and names (iv)', () => {
			const r = call(r1Events.filter(e => e.t !== ld + 15_649), r1Access());
			expect(r.outcome).toBe('unknown');
			expect(r.parts.join('; ')).toMatch(/\(iv\)[^;]*missing/);
		});

		test('swu-23 control: the same without that GET / is the race', () => {
			expect(call(r1Events.filter(e => e.t !== ld + 15_649), r1Access().filter(e => e.ts !== ld + 15_389)).outcome).toBe('race');
		});
	});

	// FLAKE-1 F-b (docs/test-plans/FLAKE-1.md, FL1-U01): upstream's page script can fire `updatefound` seconds after the load, after the test's
	// classification of the early self-reload (CI arm64 run 47067901271: load at 0, the app synced by +4.2 s, the updated-worker line at +4.7 s,
	// then nothing: L22's stuck tab). `classifyLateSelfReload` judges the lines that come after the classification time.
	describe('late self-reload classifier', () => {
		const t0 = Date.parse('2026-12-03T09:16:10.000Z');
		const classifiedAt = t0 + 1_000;
		const consoleLine = (t: number, text = updatedWorkerLine): string => `${new Date(t).toISOString()} [log] ${text}`;
		const lateLine = t0 + 4_700;
		const lateRequest = (t: number): SwEvent => ({ t, kind: 'frameRequestedNavigation', reason: 'reload', path: '/' });
		const early = [consoleLine(t0 + 300), consoleLine(t0 + 4_200, 'Synchronizer: Operations completed')];
		const stuck = [wv(t0 - 3_000, '0', 'activated'), wv(lateLine - 30, '1', 'installing'), lateRequest(lateLine + 5), started(lateLine + 10), wv(lateLine + 60, '0', 'redundant', 'stopped'), wv(lateLine + 65, '1', 'activating'), wv(lateLine + 900, '1', 'activated')];

		test('fl1-u01-1 the F-b timeline (a late line, a reload requested, nothing committed and no GET /) is late-race', () => {
			const r = classifyLateSelfReload(stuck, [get(t0 + 5), get(t0 + 40, '/serviceWorker.bundle.js', 200)], [...early, consoleLine(lateLine)], classifiedAt, 60_000);
			expect(r.outcome).toBe('late-race');
			expect(r.parts.join(' ')).toMatch(/1 updated-worker line/);
		});

		test('fl1-u01-2 the same with a committed main-frame navigation and a GET / after the line is late-committed', () => {
			const r = classifyLateSelfReload([...stuck, navigated(lateLine + 150)], [get(t0 + 5), get(lateLine + 60)], [...early, consoleLine(lateLine)], classifiedAt, 60_000);
			expect(r.outcome).toBe('late-committed');
		});

		test('fl1-u01-3 no updated-worker line after the classification is none (an early line before it does not count)', () => {
			expect(classifyLateSelfReload(stuck, [], early, classifiedAt, 60_000).outcome).toBe('none');
			expect(classifyLateSelfReload([], [], [consoleLine(t0 + 500), ...early], classifiedAt, 60_000).outcome).toBe('none');
			expect(classifyLateSelfReload([], [], [], classifiedAt, 60_000).outcome).toBe('none');
		});

		test('fl1-u01-4 two updated-worker lines after the classification are late-twice, the outcome the test fails on', () => {
			const r = classifyLateSelfReload(stuck, [], [...early, consoleLine(lateLine), consoleLine(lateLine + 9_000)], classifiedAt, 60_000);
			expect(r.outcome).toBe('late-twice');
			expect(r.parts.join(' ')).toMatch(/2 updated-worker lines/);
		});

		test('fl1-u01-5 NEG: a navigation without a GET /, or a GET / without a navigation, is neither committed nor a race', () => {
			expect(classifyLateSelfReload([...stuck, navigated(lateLine + 150)], [], [consoleLine(lateLine)], classifiedAt, 60_000).outcome).toBe('late-unknown');
			expect(classifyLateSelfReload(stuck, [get(lateLine + 60)], [consoleLine(lateLine)], classifiedAt, 60_000).outcome).toBe('late-unknown');
		});

		test('fl1-u01-6 NEG: a navigation of about:blank, or one before the line, is no commit', () => {
			expect(classifyLateSelfReload([...stuck, navigated(lateLine + 150, 'blank')], [], [consoleLine(lateLine)], classifiedAt, 60_000).outcome).toBe('late-race');
			expect(classifyLateSelfReload([...stuck, navigated(t0 + 100)], [get(t0 + 90)], [consoleLine(lateLine)], classifiedAt, 60_000).outcome).toBe('late-race');
		});

		test('fl1-u01-7 only lines that end in the updated-worker text count: the not-controlling reload line and other messages do not', () => {
			const plain = 'Reloading page to make use of COOP/COEP Service Worker.';
			expect(classifyLateSelfReload(stuck, [], [...early, consoleLine(lateLine, plain)], classifiedAt, 60_000).outcome).toBe('none');
		});

		// FLAKE-1 F-f, ruling R9 (FL1-U01\u2033): the late form of the same lag. The update check and the reload's navigation `GET /` are on the container's clock
		// and precede the line's receipt stamp; only their order within the access log is trusted.
		describe('same-stream anchor for the late line (R9)', () => {
			const nav = (ts: number, status = 304): LogEntry => ({ ...get(ts, '/', status), navigate: true });
			const chk = (ts: number): LogEntry => ({ ...get(ts, '/serviceWorker.bundle.js', 304), updateCheck: true });
			const lagged = [wv(t0 - 3_000, '0', 'activated'), wv(lateLine - 30, '1', 'installing'), lateRequest(lateLine + 5), started(lateLine + 10), navigated(lateLine + 15)];

			test('fl1-u01-10 the late line stamped after the reload\'s navigation GET /, which followed the update check, is late-committed', () => {
				const r = classifyLateSelfReload(lagged, [get(t0 + 5), chk(lateLine - 310), nav(lateLine - 250)], [...early, consoleLine(lateLine)], classifiedAt, 60_000);
				expect(r.outcome).toBe('late-committed');
			});

			test('fl1-u01-11 NEG: a stuck tab (no commit) with that GET / is late-unknown', () => {
				const r = classifyLateSelfReload(stuck, [get(t0 + 5), chk(lateLine - 310), nav(lateLine - 250)], [...early, consoleLine(lateLine)], classifiedAt, 60_000);
				expect(r.outcome).toBe('late-unknown');
			});

			test('fl1-u01-12 NEG: fl1-u01-10 without that GET / is late-unknown', () => {
				const r = classifyLateSelfReload(lagged, [get(t0 + 5), chk(lateLine - 310)], [...early, consoleLine(lateLine)], classifiedAt, 60_000);
				expect(r.outcome).toBe('late-unknown');
			});
		});

		// FLAKE-1 F-f (CI arm64, main e2e 47813167089): the load at 0, the Sidebar at +2.4 s, the early classification just before it (+2.2 s), the browser's
		// update check at +3.8 s and the updated-worker line at +3.82 s. The classifier was never the gap (the test stopped watching at the Sidebar);
		// these two cases pin that it judges this timeline correctly, so the watch only has to keep looking.
		describe('f-f timeline', () => {
			const load = Date.parse('2026-12-07T12:21:35.200Z');
			const ffLine = load + 3_820;
			const ffEvents = [wv(load - 50, '0', 'activated'), navigated(load + 50), wv(load + 3_810, '1', 'installing'), requested(load + 3_830), started(load + 3_835),
				wv(load + 3_900, '0', 'redundant', 'stopped'), wv(load + 3_905, '1', 'activating'), wv(load + 4_700, '1', 'activated')];
			const ffAccess = [get(load + 10), get(load + 90, '/serviceWorker.bundle.js', 200), { ...get(load + 3_800, '/serviceWorker.bundle.js', 304), updateCheck: true }];
			const ffLines = [consoleLine(load + 120, 'COOP/COEP Service Worker registered http://127.0.0.1:1/'), consoleLine(load + 2_000, 'Starting application ...'),
				consoleLine(load + 3_700, 'Synchronizer: Operations completed:'), consoleLine(ffLine)];

			test('fl1-u01-8 the line 1.62 s after the early classification, a reload requested, no commit and no GET / is late-race', () => {
				const r = classifyLateSelfReload(ffEvents, ffAccess, ffLines, load + 2_200, 60_000);
				expect(r.outcome).toBe('late-race');
				expect(r.parts.join(' ')).toContain('1 updated-worker line 1620 ms after the classification');
			});

			test('fl1-u01-9 the same with a main-frame commit and a GET / after the line is late-committed', () => {
				const r = classifyLateSelfReload([...ffEvents, navigated(load + 3_950)], [...ffAccess, get(load + 3_960)], ffLines, load + 2_200, 60_000);
				expect(r.outcome).toBe('late-committed');
			});
		});
	});

	// FLAKE-1 F-d (docs/test-plans/FLAKE-1.md, FL1-U02, hypothesis H-d): M2-AC15-01 failed once on CI arm64 with the page controlled, the second
	// main-frame document fetched from the network (`N N`) and `/` never in Cache Storage `v1`; the worker version became `activated` just after the
	// last navigation started. `classifyFirstVisitCache` says whether a failed cache fill has that signature (`first-visit-claim`), is the normal
	// state (`worker-served`: the last document came from the worker and `/` is cached) or anything else (`other`: no signature, no verdict).
	describe('first-visit cache classifier', () => {
		const t0 = 500_000;
		const doc = (t: number, fromServiceWorker: boolean): { fromServiceWorker: boolean; t: number } => ({ fromServiceWorker, t });

		test('fl1-u02-1 the F-d timeline (N at 0, N at +123 ms, a version activated at +130 ms, controlled, `/` not cached) is first-visit-claim and names its parts', () => {
			const r = classifyFirstVisitCache({ documents: [doc(t0, false), doc(t0 + 123, false)], events: [wv(t0 + 40, '1', 'installing'), wv(t0 + 130, '1', 'activated')], controlled: true, rootCached: false });
			expect(r.outcome).toBe('first-visit-claim');
			const parts = r.parts.join(' ');
			expect(parts).toMatch(/last document/);
			expect(parts).toMatch(/activated/);
			expect(parts).toMatch(/7 ms/);
			expect(parts).toMatch(/controller/);
		});

		test('fl1-u02-2 the Pi\'s two normal patterns, N W and N N W, with `/` cached are worker-served', () => {
			const events = [wv(t0 + 90, '1', 'activated')];
			expect(classifyFirstVisitCache({ documents: [doc(t0, false), doc(t0 + 120, true)], events, controlled: true, rootCached: true }).outcome).toBe('worker-served');
			expect(classifyFirstVisitCache({ documents: [doc(t0, false), doc(t0 + 100, false), doc(t0 + 300, true)], events, controlled: true, rootCached: true }).outcome).toBe('worker-served');
		});

		test('fl1-u02-3 NEG: N N, controlled, `/` not cached, the version activated 500 ms before the last navigation started is other (the worker was active and did not serve)', () => {
			const r = classifyFirstVisitCache({ documents: [doc(t0, false), doc(t0 + 623, false)], events: [wv(t0 + 123, '1', 'activated')], controlled: true, rootCached: false });
			expect(r.outcome).toBe('other');
		});

		test('fl1-u02-4 NEG: N N, controlled, `/` not cached and no activated event at all is other (no signature, no verdict)', () => {
			const r = classifyFirstVisitCache({ documents: [doc(t0, false), doc(t0 + 123, false)], events: [wv(t0 + 40, '1', 'installing'), wv(t0 + 60, '1', 'installed')], controlled: true, rootCached: false });
			expect(r.outcome).toBe('other');
		});

		test('fl1-u02-5 NEG: N N with the page not controlled is other', () => {
			const r = classifyFirstVisitCache({ documents: [doc(t0, false), doc(t0 + 123, false)], events: [wv(t0 + 130, '1', 'activated')], controlled: false, rootCached: false });
			expect(r.outcome).toBe('other');
		});

		test('fl1-u02-6 NEG: a last document the worker served with `/` not cached, or no document at all, is other', () => {
			expect(classifyFirstVisitCache({ documents: [doc(t0, false), doc(t0 + 123, true)], events: [wv(t0 + 130, '1', 'activated')], controlled: true, rootCached: false }).outcome).toBe('other');
			expect(classifyFirstVisitCache({ documents: [], events: [wv(t0 + 130, '1', 'activated')], controlled: true, rootCached: false }).outcome).toBe('other');
		});

		test('fl1-u02-7 an activation within the 100 ms slack before the last navigation started still counts, one 101 ms before does not', () => {
			const input = { documents: [doc(t0, false), doc(t0 + 1_000, false)], controlled: true, rootCached: false };
			expect(classifyFirstVisitCache({ ...input, events: [wv(t0 + 1_000 - 100, '1', 'activated')] }).outcome).toBe('first-visit-claim');
			expect(classifyFirstVisitCache({ ...input, events: [wv(t0 + 1_000 - 101, '1', 'activated')] }).outcome).toBe('other');
		});

		test('fl1-u02-8 firstVisitDocuments pairs each main-frame response with the earliest start event before its commit', () => {
			const events = [started(t0 + 2), navigated(t0 + 60), requested(t0 + 120), started(t0 + 123), navigated(t0 + 200), navigated(t0 + 210, '/', false)];
			expect(firstVisitDocuments(events, [{ fromServiceWorker: false }, { fromServiceWorker: false }])).toEqual([{ fromServiceWorker: false, t: t0 + 2 }, { fromServiceWorker: false, t: t0 + 120 }]);
		});
	});

	// FLAKE-1 F-f (docs/test-plans/FLAKE-1.md, D5, FL1-U03): `selfReloadSettled` says when the page can no longer self-reload because upstream's worker update is over:
	// (i) the current document registered, (ii) no self-reload pending, (iii) a version new since the load is active, (iv) nothing else pending.
	describe('self-reload settled (FLAKE-1 F-f, FL1-U03)', () => {
		const load = Date.parse('2026-12-07T12:21:35.200Z');
		const consoleLine = (t: number, text = updatedWorkerLine): string => `${new Date(t).toISOString()} [log] ${text}`;
		const registered = (t: number): string => consoleLine(t, 'COOP/COEP Service Worker registered http://127.0.0.1:1/');
		const ffLine = load + 3_820;
		const ffEvents = [wv(load - 50, '0', 'activated'), navigated(load + 50), wv(load + 3_810, '1', 'installing'), requested(load + 3_830), started(load + 3_835),
			wv(load + 3_900, '0', 'redundant', 'stopped'), wv(load + 3_905, '1', 'activating'), wv(load + 4_700, '1', 'activated')];
		const ffLines = [registered(load + 120), consoleLine(load + 2_000, 'Starting application ...'), consoleLine(load + 3_700, 'Synchronizer: Operations completed:'), consoleLine(ffLine)];
		const cut = <T extends SwEvent | string>(items: T[], t: number): T[] => items.filter(i => (typeof i === 'string' ? Date.parse(i.split(' ')[0]) : i.t) <= t);
		const settledAt = (events: SwEvent[], lines: string[], t: number): { settled: boolean; parts: string[]; text: string } => {
			const r = selfReloadSettled({ events: cut(events, t), lines: cut(lines, t), loadT: load });
			return { ...r, text: r.parts.join('; ') };
		};

		test('fl1-u03-1 F-f at the Sidebar (+2.4 s) is not settled: no new version is active yet (the old watch ended here)', () => {
			const r = settledAt(ffEvents, ffLines, load + 2_400);
			expect(r.settled).toBe(false);
			expect(r.text).toMatch(/\(iii\)[^;]*missing/);
		});

		test('fl1-u03-2 F-f at the line (+3.84 s) is not settled: a self-reload is pending', () => {
			const r = settledAt(ffEvents, ffLines, load + 3_840);
			expect(r.settled).toBe(false);
			expect(r.text).toMatch(/\(ii\)[^;]*missing/);
		});

		test('fl1-u03-3 F-f after the user reload committed and the new document registered is settled', () => {
			const events = [...ffEvents, navigated(load + 64_000)];
			const lines = [...ffLines, registered(load + 64_100)];
			const r = settledAt(events, lines, load + 64_200);
			expect(r.text).not.toMatch(/missing/);
			expect(r.settled).toBe(true);
		});

		test('fl1-u03-4 the same without a registered line after the last commit is not settled', () => {
			const r = settledAt([...ffEvents, navigated(load + 64_000)], ffLines, load + 64_200);
			expect(r.settled).toBe(false);
			expect(r.text).toMatch(/\(i\)[^;]*missing/);
		});

		test('fl1-u03-5 the Pi path (C): the reload commits, the old version goes redundant, the new one activates', () => {
			const events = [wv(load - 50, '0', 'activated'), navigated(load + 40), wv(load + 280, '1', 'installing'), requested(load + 305), navigated(load + 500),
				wv(load + 520, '0', 'redundant', 'stopped'), wv(load + 700, '1', 'activated')];
			const lines = [registered(load + 100), consoleLine(load + 300), registered(load + 600)];
			expect(settledAt(events, lines, load + 800).settled).toBe(true);
			const early = settledAt(events, lines, load + 650);
			expect(early.settled).toBe(false);
			expect(early.text).toMatch(/\(iii\)[^;]*missing/);
		});

		test('fl1-u03-6 the N path (updated at navigation, no reload line) is settled', () => {
			const events = [wv(load + 60, '1', 'installing'), navigated(load + 50), wv(load + 150, '0', 'redundant'), wv(load + 200, '1', 'activated')];
			const r = settledAt(events, [registered(load + 120)], load + 300);
			expect(r.text).not.toMatch(/missing/);
			expect(r.settled).toBe(true);
		});

		test('fl1-u03-7 NEG, the enable-time hazard: the old version reported activated after the load is not a new version', () => {
			const r = settledAt([wv(load + 20, '0', 'activated'), navigated(load + 50)], [registered(load + 120)], load + 300);
			expect(r.settled).toBe(false);
			expect(r.text).toMatch(/\(iii\)[^;]*missing/);
		});

		test('fl1-u03-8 NEG, something else pending: another version installed, or the old version never redundant', () => {
			const n = [wv(load + 60, '1', 'installing'), navigated(load + 50), wv(load + 150, '0', 'redundant'), wv(load + 200, '1', 'activated')];
			const lines = [registered(load + 120)];
			const pending = settledAt([...n, wv(load + 900, '2', 'installed')], lines, load + 1_000);
			expect(pending.settled).toBe(false);
			expect(pending.text).toMatch(/\(iv\)[^;]*missing/);
			const never = settledAt(n.map(e => (e.status === 'redundant' ? wv(e.t, '0', 'activated') : e)), lines, load + 1_000);
			expect(never.settled).toBe(false);
			expect(never.text).toMatch(/\(iv\)[^;]*missing/);
		});

		test('fl1-u03-9 NEG, a self-reload line after the last commit (not-controlling or degrade COEP) is not settled', () => {
			const n = [wv(load + 60, '1', 'installing'), navigated(load + 50), wv(load + 150, '0', 'redundant'), wv(load + 200, '1', 'activated')];
			for (const text of ['Reloading page to make use of COOP/COEP Service Worker.', 'Reloading page to degrade COEP.']) {
				const r = settledAt(n, [registered(load + 120), consoleLine(load + 130, text)], load + 300);
				expect(r.settled).toBe(false);
				expect(r.text).toMatch(/\(ii\)[^;]*missing/);
			}
		});

		test('fl1-u03-10 NEG: the not-registered line (no secure context) does not satisfy (i)', () => {
			const n = [wv(load + 60, '1', 'installing'), navigated(load + 50), wv(load + 150, '0', 'redundant'), wv(load + 200, '1', 'activated')];
			const r = settledAt(n, [consoleLine(load + 120, 'COOP/COEP Service Worker not registered, a secure context is required.')], load + 300);
			expect(r.settled).toBe(false);
			expect(r.text).toMatch(/\(i\)[^;]*missing/);
		});

		// FLAKE-1 F-f, ruling R5 (D5'): (ii) is judged by console order. repeat4 (Pi, WO-FF3 R2) logged the updated-worker line 53 ms before the commit it
		// caused, and a time window around the commit kept (ii) missing for ever. The three events after the commit are synthetic (the recorded JSON ended at
		// the classification); the rest is repeat4's own timeline.
		describe('self-reload settled by console order (FLAKE-1 F-f, FL1-U03\u2032)', () => {
			const r4Events = [wv(load - 50, '0', 'activated'), navigated(load + 530), wv(load + 15_223, '1', 'new'), wv(load + 15_238, '1', 'installing'),
				requested(load + 15_249), started(load + 15_249), wv(load + 15_253, '1', 'installed'), navigated(load + 15_301),
				wv(load + 15_400, '0', 'redundant', 'stopped'), wv(load + 15_420, '1', 'activating'), wv(load + 15_900, '1', 'activated')];
			const r4Lines = (lineAt: number): string[] => [registered(load + 617), consoleLine(load + 2_000, 'Starting application ...'), consoleLine(lineAt), registered(load + 17_198)];

			test('fl1-u03-11 repeat4: the line 53 ms before the commit it caused, then the new document registered, is settled', () => {
				const r = settledAt(r4Events, r4Lines(load + 15_248), load + 17_300);
				expect(r.text).not.toMatch(/missing/);
				expect(r.settled).toBe(true);
			});

			test('fl1-u03-12 NEG: the same cut after the commit and before the new registered line is not settled (a commit alone does not resolve a line)', () => {
				const r = settledAt(r4Events, r4Lines(load + 15_248), load + 16_000);
				expect(r.settled).toBe(false);
				expect(r.text).toMatch(/\(i\)[^;]*missing/);
				expect(r.text).toMatch(/\(ii\)[^;]*missing/);
			});

			test('fl1-u03-13 NEG: the degrade line comes before its own document\'s registered line, so one later registered line does not resolve it', () => {
				const n = [wv(load + 60, '1', 'installing'), navigated(load + 50), wv(load + 150, '0', 'redundant'), wv(load + 200, '1', 'activated')];
				const lines = [consoleLine(load + 110, 'Reloading page to degrade COEP.'), registered(load + 120)];
				const before = settledAt(n, lines, load + 300);
				expect(before.settled).toBe(false);
				expect(before.text).toMatch(/\(ii\)[^;]*missing/);
				const after = settledAt([...n, navigated(load + 400)], [...lines, registered(load + 500)], load + 600);
				expect(after.text).not.toMatch(/missing/);
				expect(after.settled).toBe(true);
			});

			test('fl1-u03-14 the delivery-lag inversion: the line stamped 20 ms after the commit it caused, then the new registered line, is settled', () => {
				const r = settledAt(r4Events, r4Lines(load + 15_321), load + 17_300);
				expect(r.text).not.toMatch(/missing/);
				expect(r.settled).toBe(true);
			});
		});
	});

	// FLAKE-1 F-g (docs/test-plans/FLAKE-1.md, R11, FL1-U09): after upstream's self-reload commits, the new document can register its worker and then never start the
	// app (CI main e2e 47911660958, x64: `Loading...` for 180 s). `newDocumentStart` says, by console order only, whether the last document still has to start it.
	describe('new document start (FLAKE-1 F-g, FL1-U09)', () => {
		const consoleLine = (t: number, text = updatedWorkerLine): string => `${new Date(t).toISOString()} [log] ${text}`;
		const registered = (t: number): string => consoleLine(t, 'COOP/COEP Service Worker registered http://127.0.0.1:1/');
		const s = 'Starting application net.cozic.joplin-mobile';

		test('fl1-u09-1 an updated-worker line, a later registered line and no Starting application after it is pending, and names that registered line', () => {
			const lines = [registered(1), consoleLine(2, s), consoleLine(3), registered(4)];
			const r = newDocumentStart(lines);
			expect(r.pending).toBe(true);
			expect(r.registered).toBe(lines[3]);
		});

		test('fl1-u09-2 the same with a Starting application line after the registered line is not pending', () => {
			expect(newDocumentStart([registered(1), consoleLine(2, s), consoleLine(3), registered(4), consoleLine(5, s)]).pending).toBe(false);
		});

		test('fl1-u09-3 NEG: no registered line after the updated-worker line is not pending', () => {
			expect(newDocumentStart([registered(1), consoleLine(2, s), consoleLine(3)]).pending).toBe(false);
		});

		test('fl1-u09-4 NEG: a registered line and no updated-worker line is not pending', () => {
			expect(newDocumentStart([registered(1)]).pending).toBe(false);
		});

		test('fl1-u09-5 NEG: only the updated-worker line counts, the not-controlling reload line does not', () => {
			expect(newDocumentStart([registered(1), consoleLine(2, 'Reloading page to make use of COOP/COEP Service Worker.'), registered(3)]).pending).toBe(false);
		});
	});
});
