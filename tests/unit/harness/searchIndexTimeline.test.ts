// SEARCH-1 M2-AC35 (docs/test-plans/SEARCH-1.md D3, S1-35-U01 to U07): the search-index timeline of one attempt, reduced from the web app's console and
// classified `overlap` / `no-overlap` / `undetermined`. Pure functions over marker lines; nothing here reads a file but the three fixtures, which hold
// the marker lines only (grep -E of the D3 patterns) of the three CI failures of M2-AC6 (plan P1). Times are the harness's receipt timestamps (ms).
import { describe, expect, test } from '@jest/globals';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { findRepoRoot } from '../../support/repoRoot.ts';
import { classifyTimeline, reduceConsole } from '../../e2e/support/searchIndexTimeline.ts';
import type { Marker } from '../../e2e/support/searchIndexTimeline.ts';

const fixture = (run: string): string[] => readFileSync(join(findRepoRoot(), 'tests', 'fixtures', 'search-1', `${run}-markers.log`), 'utf8').split('\n').filter(l => l !== '');
const at = (iso: string): number => Date.parse(iso);

const TARGETS = {
	'47704875993': '03712db935ef4dc292dd682152e1c9e3',
	'46052023688': 'd3c2acec572e48bd81e9f0a205f06f07',
	'46481747200': 'ace0e53f6ba7425d839e40535941731d',
} as const;

const WHITELIST_TOP = ['decryptEndAfterRunEndMs', 'decryptStartInRunMs', 'decryption', 'events', 'gapMs', 'headlessCycleMs', 'passed', 'reason', 'run', 'runs', 'target', 'targetCreateLocal', 'verdict', 'webCycleMs'];
const WHITELIST_EVENT = ['deleted', 'id', 'inserted', 'kind', 'label', 'listed', 'page', 't'];

describe('search-index timeline (M2-AC35)', () => {
	test('s1-35-u01 47704875993 (arm64 CI failure): overlap; the run, its Inserted count, armedAt, the decryption and the gap are the plan\'s P1 row', () => {
		const target = TARGETS['47704875993'];
		const markers = reduceConsole(fixture('47704875993'), target);
		const t = classifyTimeline(markers, target);
		expect(t.verdict).toBe('overlap');
		expect(t.reason).toBeNull();
		expect(t.run).toEqual({ start: at('2026-12-06T22:07:53.437Z'), end: at('2026-12-06T22:07:54.016Z'), inserted: 1, deleted: 0, armedAt: at('2026-12-06T22:07:43.437Z') });
		expect(t.targetCreateLocal).toBe(at('2026-12-06T22:07:52.512Z'));
		expect(t.decryption).toEqual({ start: at('2026-12-06T22:07:53.583Z'), end: at('2026-12-06T22:07:53.888Z') });
		expect(t.gapMs).toBe(at('2026-12-06T22:07:52.512Z') - at('2026-12-06T22:07:43.378Z'));
		expect(t.decryptStartInRunMs).toBe(146);
		expect(t.decryptEndAfterRunEndMs).toBe(-128);
		// the page's own offset is kept beside the receipt time on a run marker
		expect(markers.find(m => m.kind === 'run-start' && m.t === at('2026-12-06T22:07:53.437Z'))?.page).toBeCloseTo(40.79, 2);
	});

	test('s1-35-u02 46052023688 (arm64 CI failure): overlap; run 10.766 to 11.183, armedAt 00.766, the decryption inside the run', () => {
		const target = TARGETS['46052023688'];
		const t = classifyTimeline(reduceConsole(fixture('46052023688'), target), target);
		expect(t.verdict).toBe('overlap');
		expect(t.run).toEqual({ start: at('2026-11-27T19:24:10.766Z'), end: at('2026-11-27T19:24:11.183Z'), inserted: 1, deleted: 0, armedAt: at('2026-11-27T19:24:00.766Z') });
		expect(t.decryption).toEqual({ start: at('2026-11-27T19:24:11.001Z'), end: at('2026-11-27T19:24:11.129Z') });
		expect(t.gapMs).toBe(at('2026-11-27T19:24:09.939Z') - at('2026-11-27T19:24:00.713Z'));
	});

	test('s1-35-u03 46481747200 (x64 CI failure): overlap although the decryption ends 28 ms after the run ends (it counts by intersection, not inclusion)', () => {
		const target = TARGETS['46481747200'];
		const t = classifyTimeline(reduceConsole(fixture('46481747200'), target), target);
		expect(t.verdict).toBe('overlap');
		expect(t.run).toEqual({ start: at('2026-11-30T18:45:25.561Z'), end: at('2026-11-30T18:45:25.896Z'), inserted: 1, deleted: 0, armedAt: at('2026-11-30T18:45:15.561Z') });
		expect(t.decryption).toEqual({ start: at('2026-11-30T18:45:25.801Z'), end: at('2026-11-30T18:45:25.924Z') });
		expect(t.decryptEndAfterRunEndMs).toBe(28);
	});

	test('s1-35-u04 NEG: the target downloaded and decrypted 2 s before the run starts is no-overlap', () => {
		const target = TARGETS['47704875993'];
		const markers = reduceConsole(fixture('47704875993'), target);
		const runStart = at('2026-12-06T22:07:53.437Z');
		const decryptEnd = at('2026-12-06T22:07:53.888Z');
		const delta = (runStart - 2000) - decryptEnd;
		const createLocal = at('2026-12-06T22:07:52.512Z');
		const shifted = markers.map((m): Marker => (m.t >= createLocal && m.t <= decryptEnd && (m.kind === 'create-local' ? m.id === target : m.kind.startsWith('decrypt-')) ? { ...m, t: m.t + delta } : m));
		const t = classifyTimeline(shifted, target);
		expect(t.targetCreateLocal).toBe(createLocal + delta);
		expect(t.decryption?.end).toBe(runStart - 2000);
		expect(t.verdict).toBe('no-overlap');
		expect(t.run).toBeNull();
	});

	test('s1-35-u05 NEG: a later run that starts 10 s after the decryption indexes it, so the earlier overlapping run is no-overlap', () => {
		const target = TARGETS['47704875993'];
		const markers = reduceConsole(fixture('47704875993'), target);
		const decryptEnd = at('2026-12-06T22:07:53.888Z');
		const later: Marker[] = [
			{ t: decryptEnd + 10000, kind: 'run-start' },
			{ t: decryptEnd + 10300, kind: 'fts', inserted: 1, deleted: 0 },
			{ t: decryptEnd + 10310, kind: 'run-end' },
		];
		const t = classifyTimeline([...markers, ...later], target);
		expect(t.verdict).toBe('no-overlap');
		expect(t.runs.length).toBe(markers.filter(m => m.kind === 'run-start').length + 1);
		// and the same markers without the later run are overlap, so the later run alone made the difference
		expect(classifyTimeline(markers, target).verdict).toBe('overlap');
	});

	test('s1-35-u06 the target\'s createLocal missing from the console is undetermined with its reason, never overlap or no-overlap', () => {
		const target = TARGETS['47704875993'];
		const markers = reduceConsole(fixture('47704875993'), target).filter(m => !(m.kind === 'create-local' && m.id === target));
		const t = classifyTimeline(markers, target);
		expect(t.verdict).toBe('undetermined');
		expect(t.reason).toBe('no target download');
		expect(t.run).toBeNull();
	});

	test('s1-35-u07 NEG: a token or the searched word never reaches the timeline, and its keys are exactly the D3 whitelist', () => {
		const target = TARGETS['47704875993'];
		const lines = [
			...fixture('47704875993'),
			'2026-12-06T22:07:53.440Z [info] 23:07:53: Performance: SearchEngine/syncTables: Start at 40.8s?token=abc123',
			'2026-12-06T22:07:53.441Z [info] 23:07:53: fetch http://headless/notes?token=abc123&query=abc123 done',
			'2026-12-06T22:07:53.442Z [info] 23:07:53: some other message abc123',
		];
		const markers = reduceConsole(lines, target);
		const query = { t: at('2026-12-06T22:07:56.000Z'), kind: 'query', label: 'W', listed: 0, word: 'sekretwordxyz' } as unknown as Marker;
		const t = classifyTimeline([...markers, query], target, { passed: false, headlessCycleMs: 36100, webCycleMs: 900 });
		const text = JSON.stringify(t);
		expect(text).not.toContain('abc123');
		expect(text).not.toContain('sekretwordxyz');
		expect(text).not.toContain('token');
		expect(Object.keys(t).sort()).toEqual(WHITELIST_TOP);
		for (const e of t.events) expect(Object.keys(e).filter(k => !WHITELIST_EVENT.includes(k))).toEqual([]);
		expect(t.events.some(e => e.kind === 'query' && e.label === 'W' && e.listed === 0)).toBe(true);
		expect([t.passed, t.headlessCycleMs, t.webCycleMs]).toEqual([false, 36100, 900]);
	});
});
