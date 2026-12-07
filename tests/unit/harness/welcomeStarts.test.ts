// M2-S10-U01: `startsIn` parses a context's console (AppContext.console: `<ISO time> [<type>] <text>`) into app starts
// (docs/test-plans/M2-S10.md D4). One start per `Starting application <appId> v... (<env>)` line (the `Performance: Starting application at`
// line is not a start), the outcome of the welcome task per start, and the upstream service-worker reload lines that follow it.
// `reloadsBeforeFirstStart` returns the reload lines that came before any start. The line shapes are those of
// test-results/verify/m2-s5/diag/swu-default-output/.../browser-console-swu.log.
import { describe, expect, test } from '@jest/globals';
import { reloadsBeforeFirstStart, startsIn } from '../../e2e/support/welcome.ts';

const at = (iso: string): number => Date.parse(iso);
const perf = (iso: string, text: string): string => `${iso} [info] 12:00:00: Performance: ${text}`;
const starting = (iso: string): string => `${iso} [info] 12:00:00: Starting application net.cozic.joplin-mobile vundefined (prod)`;
const welcomeStart = (iso: string): string => perf(iso, 'buildStartupTasks/set up welcome utils: Start at 16.57s');
const welcomeEnd = (iso: string, took: string): string => perf(iso, `buildStartupTasks/set up welcome utils: End at 17.72s (took ${took})`);
const updatedReload = (iso: string): string => `${iso} [log] Reloading page to make use of updated COOP/COEP Service Worker.`;
const notControllingReload = (iso: string): string => `${iso} [log] Reloading page to make use of COOP/COEP Service Worker.`;

const t0 = '2026-11-23T11:22:55.974Z';
const t1 = '2026-11-23T11:22:56.029Z';
const t2 = '2026-11-23T11:23:07.022Z';
const t3 = '2026-11-23T11:23:08.185Z';
const t4 = '2026-11-23T11:23:22.981Z';
const t5 = '2026-11-23T11:23:23.036Z';
const t6 = '2026-11-23T11:23:24.110Z';
const t7 = '2026-11-23T11:23:25.478Z';
const t8 = '2026-11-23T11:23:28.354Z';

describe('M2-S10-U01 startsIn', () => {
	test('one start that built the welcome items (took [[ 1.25s ]])', () => {
		const starts = startsIn([perf(t0, 'Starting application at 4.17s'), starting(t1), welcomeStart(t2), welcomeEnd(t3, '[[ 1.25s ]]')]);
		expect(starts).toEqual([{ t: at(t1), welcome: 'built', welcomeMs: 1250, reloads: [] }]);
	});

	test('one start that skipped the welcome items (took 1.25ms)', () => {
		const starts = startsIn([starting(t1), welcomeStart(t2), welcomeEnd(t3, '1.25ms')]);
		expect(starts).toEqual([{ t: at(t1), welcome: 'skipped', welcomeMs: 1.25, reloads: [] }]);
	});

	test('two starts with an updated reload line between them', () => {
		const starts = startsIn([
			starting(t1), welcomeStart(t2), welcomeEnd(t3, '[[ 1.15s ]]'),
			updatedReload(t4),
			starting(t5), welcomeStart(t6), welcomeEnd(t7, '1.17ms'),
		]);
		expect(starts).toEqual([
			{ t: at(t1), welcome: 'built', welcomeMs: 1150, reloads: [{ t: at(t4), kind: 'updated' }] },
			{ t: at(t5), welcome: 'skipped', welcomeMs: 1.17, reloads: [] },
		]);
	});

	test('a welcome Start with no End before the next start is interrupted (no duration)', () => {
		const starts = startsIn([starting(t1), welcomeStart(t2), updatedReload(t3), starting(t5), welcomeStart(t6), welcomeEnd(t7, '[[ 1.38s ]]')]);
		expect(starts.map(s => s.welcome)).toEqual(['interrupted', 'built']);
		expect(starts[0].welcomeMs).toBeUndefined();
		expect(starts[0].reloads).toEqual([{ t: at(t3), kind: 'updated' }]);
	});

	test('a start without any welcome lines has the outcome none', () => {
		expect(startsIn([starting(t1)])).toEqual([{ t: at(t1), welcome: 'none', reloads: [] }]);
	});

	test('the "Performance: Starting application at <t>" line is not a start (negative control)', () => {
		expect(startsIn([perf(t0, 'Starting application at 3.83s')])).toEqual([]);
		expect(startsIn([perf(t0, 'Starting application at 3.83s'), starting(t1), perf(t4, 'Starting application at 3.82s'), starting(t5)])).toHaveLength(2);
	});

	test('a not-controlling reload line has its own kind', () => {
		const starts = startsIn([starting(t1), notControllingReload(t8)]);
		expect(starts[0].reloads).toEqual([{ t: at(t8), kind: 'not-controlling' }]);
	});

	test('both reload kinds in one start keep their order', () => {
		const starts = startsIn([starting(t1), notControllingReload(t2), updatedReload(t3)]);
		expect(starts[0].reloads.map(r => r.kind)).toEqual(['not-controlling', 'updated']);
	});

	test('reload lines before any start are not attached to a start and are returned by reloadsBeforeFirstStart', () => {
		const lines = [updatedReload('2026-11-23T11:22:46.304Z'), perf(t0, 'Starting application at 4.17s'), starting(t1)];
		expect(startsIn(lines)).toEqual([{ t: at(t1), welcome: 'none', reloads: [] }]);
		expect(reloadsBeforeFirstStart(lines)).toEqual([{ t: at('2026-11-23T11:22:46.304Z'), kind: 'updated' }]);
		expect(reloadsBeforeFirstStart([starting(t1), updatedReload(t3)])).toEqual([]);
	});

	test('welcome durations: 99 ms is skipped and 100 ms is built (the heuristic threshold)', () => {
		expect(startsIn([starting(t1), welcomeStart(t2), welcomeEnd(t3, '99ms')])[0].welcome).toBe('skipped');
		expect(startsIn([starting(t1), welcomeStart(t2), welcomeEnd(t3, '100ms')])[0].welcome).toBe('built');
	});

	test('an empty console has no starts', () => {
		expect(startsIn([])).toEqual([]);
		expect(reloadsBeforeFirstStart([])).toEqual([]);
	});
});
