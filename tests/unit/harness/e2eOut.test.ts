// M2-AC18-08 (docs/test-plans/M2-S7.md D10): NOTESTEAD_E2E_OUT moves every path of a Playwright run under one directory inside
// test-results/, so the Firefox characterisation does not overwrite the gated run's results. Unset keeps today's paths exactly.
import { describe, expect, test } from '@jest/globals';
import { e2ePaths } from '../../e2e/support/e2eOut.ts';

describe('e2ePaths', () => {
	test('e2eout-01 unset: today\'s paths exactly', () => {
		const p = e2ePaths({});
		expect(p.outputDir).toBe('test-results/e2e/output');
		expect(p.junit).toBe('test-results/e2e/junit.xml');
		expect(p.htmlReport).toBe('playwright-report');
		expect(p.notRun).toBe('test-results/e2e/not-run.json');
		expect(p.browsers).toBe('test-results/e2e/browsers.json');
		expect(p.stack).toBe('test-results/e2e/stack');
		expect(e2ePaths({ NOTESTEAD_E2E_OUT: '' })).toEqual(p);
	});

	test('e2eout-02 test-results/e2e-firefox: all six under it, the HTML report inside it', () => {
		const p = e2ePaths({ NOTESTEAD_E2E_OUT: 'test-results/e2e-firefox' });
		expect(p.outputDir).toBe('test-results/e2e-firefox/output');
		expect(p.junit).toBe('test-results/e2e-firefox/junit.xml');
		expect(p.htmlReport).toBe('test-results/e2e-firefox/playwright-report');
		expect(p.notRun).toBe('test-results/e2e-firefox/not-run.json');
		expect(p.browsers).toBe('test-results/e2e-firefox/browsers.json');
		expect(p.stack).toBe('test-results/e2e-firefox/stack');
	});

	test('e2eout-03 a trailing slash is the same directory', () => {
		expect(e2ePaths({ NOTESTEAD_E2E_OUT: 'test-results/e2e-firefox/' })).toEqual(e2ePaths({ NOTESTEAD_E2E_OUT: 'test-results/e2e-firefox' }));
	});

	test('e2eout-04 NEG: an absolute path, a path outside test-results/ and a path with .. are refused, naming the variable', () => {
		for (const bad of ['/tmp/x', '../x', 'test-results/../x', 'x', 'test-results', 'test-results/e2e/../../x']) {
			expect(() => e2ePaths({ NOTESTEAD_E2E_OUT: bad })).toThrow(/NOTESTEAD_E2E_OUT/);
		}
	});
});
