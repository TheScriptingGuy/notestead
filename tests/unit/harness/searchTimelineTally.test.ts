// SEARCH-1 M2-AC35 (docs/test-plans/SEARCH-1.md D8, S1-35-U08): the tally of the timelines of many e2e runs. Three synthetic timeline files on two
// runners (the runner comes from the artifact folder name `test-results-e2e-<runner>`); counts per runner x verdict x pass/fail, and D8's two counts.
import { afterAll, describe, expect, test } from '@jest/globals';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { tallyTimelines } from '../../harness/tools/search-timeline-tally.ts';

const dirs: string[] = [];

const write = (root: string, runner: string, name: string, verdict: string, passed: boolean | null): string => {
	const dir = join(root, `test-results-e2e-${runner}`, 'test-results', 'e2e', 'output', name);
	mkdirSync(dir, { recursive: true });
	const file = join(dir, 'search-index-timeline.json');
	writeFileSync(file, JSON.stringify({ target: 'x', verdict, reason: null, passed, runs: [], run: null, targetCreateLocal: null, decryption: null, gapMs: null, headlessCycleMs: null, webCycleMs: null, decryptStartInRunMs: null, decryptEndAfterRunEndMs: null, events: [] }));
	return file;
};

describe('search timeline tally (M2-AC35)', () => {
	afterAll(() => {
		for (const d of dirs) rmSync(d, { recursive: true, force: true });
	});

	test('s1-35-u08 counts per runner, verdict and outcome, and both D8 counts are printed', () => {
		const root = mkdtempSync(join(tmpdir(), 'notestead-tally-'));
		dirs.push(root);
		const files = [
			write(root, 'ubuntu-24.04-arm', 'a', 'overlap', true),
			write(root, 'ubuntu-24.04-arm', 'b', 'overlap', false),
			write(root, 'ubuntu-26.04', 'c', 'no-overlap', false),
		];
		const tally = tallyTimelines(files);
		expect(tally.cells).toEqual({
			'ubuntu-24.04-arm': { overlap: { pass: 1, fail: 1 } },
			'ubuntu-26.04': { 'no-overlap': { pass: 0, fail: 1 } },
		});
		// D8: the story's literal rule (a pass with overlap) and the applied rule (a failure with no-overlap)
		expect(tally.literalPassWithOverlap).toBe(1);
		expect(tally.failWithNoOverlap).toBe(1);
		expect(tally.table).toContain('ubuntu-24.04-arm');
		expect(tally.table).toContain('ubuntu-26.04');
		expect(tally.table).toMatch(/pass with overlap \(story rule\): 1/);
		expect(tally.table).toMatch(/fail with no-overlap \(applied rule\): 1/);
	});
});
