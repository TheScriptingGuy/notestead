// M2-AC18-07 (docs/test-plans/M2-S7.md D11): the record of the non-gating Firefox characterisation. `characterise` is pure (the CLI
// wrapper reads the files and the environment); `markdown` renders the job summary block. A skipped test is never a pass, and the
// record carries first error lines only, without query strings and cut to 300 characters.
import { describe, expect, test } from '@jest/globals';
import { characterise, markdown } from '../../harness/tools/firefox-characterisation.ts';

const T1 = 'M2-AC18 Firefox smoke › M2-AC18-01 Firefox loads the app';
const T2 = 'M2-AC18 Firefox smoke › with two seeded notes › M2-AC18-02 Firefox syncs and opens a note';
const passed = (name: string): string => `<testcase name="${name}" classname="firefox-smoke.firefox.spec.ts" time="12.3"></testcase>`;
const failed = (name: string, body: string): string => `<testcase name="${name}" classname="firefox-smoke.firefox.spec.ts" time="180.1"><failure message="firefox-smoke.firefox.spec.ts:17:2 ${name}" type="FAILURE"><![CDATA[\n  [firefox-smoke] › x\n\n    ${body}\n    at somewhere\n]]></failure></testcase>`;
const skipped = (name: string): string => `<testcase name="${name}" classname="firefox-smoke.firefox.spec.ts" time="0"><skipped/></testcase>`;
const junit = (...cases: string[]): string => `<?xml version="1.0" encoding="UTF-8"?>\n<testsuites id="" name="" tests="${cases.length}" failures="0" skipped="0" errors="0" time="1">\n<testsuite name="firefox-smoke.firefox.spec.ts" tests="${cases.length}">\n${cases.join('\n')}\n</testsuite>\n</testsuites>\n`;
const browsers = JSON.stringify({ chromium: { note: 'x' }, firefox: { enabled: true, line: 'Firefox: on (151.0)', reason: null, failure: null } });
const base = { runner: 'ubuntu-26.04', runId: '123', install: 'success', step: 'success' };

describe('Firefox characterisation record (M2-AC18-07)', () => {
	describe('characterise', () => {
		test('ffc-01 both tests passed: result passed, the Firefox version, and the flag', () => {
			const r = characterise({ ...base, junit: junit(passed(T1), passed(T2)), browsers });
			expect(r).toMatchObject({ schema: 1, runner: 'ubuntu-26.04', runId: '123', install: 'success', step: 'success', result: 'passed', firefox: '151.0', reason: null, flag: 'Firefox passes: review L11 and M2-AC18' });
			expect(r.tests.map(t => [t.id, t.status])).toEqual([['M2-AC18-01', 'passed'], ['M2-AC18-02', 'passed']]);
		});

		test('ffc-02 one test failed: result failed, its first error line, no flag', () => {
			const r = characterise({ ...base, step: 'failure', junit: junit(failed(T1, 'TimeoutError: locator.waitFor: Timeout 180000ms exceeded.'), passed(T2)), browsers });
			expect(r.result).toBe('failed');
			expect(r.flag).toBeNull();
			expect(r.tests[0]).toEqual({ id: 'M2-AC18-01', status: 'failed', firstError: 'TimeoutError: locator.waitFor: Timeout 180000ms exceeded.' });
			expect(r.tests[1]).toMatchObject({ id: 'M2-AC18-02', status: 'passed' });
		});

		test('ffc-03 both failed: both first error lines are kept, the version is read', () => {
			const r = characterise({ ...base, step: 'failure', junit: junit(failed(T1, 'TimeoutError: a'), failed(T2, 'TimeoutError: b')), browsers });
			expect(r.result).toBe('failed');
			expect(r.tests.map(t => t.firstError)).toEqual(['TimeoutError: a', 'TimeoutError: b']);
			expect(r.firefox).toBe('151.0');
		});

		test('ffc-04 NEG: a missing JUnit is not-run, with the reason', () => {
			const r = characterise({ ...base, browsers });
			expect(r.result).toBe('not-run');
			expect(r.reason).toMatch(/junit/i);
			expect(r.flag).toBeNull();
		});

		test('ffc-05 NEG: one test missing from the JUnit is not-run, and the reason names it', () => {
			const r = characterise({ ...base, junit: junit(passed(T1)), browsers });
			expect(r.result).toBe('not-run');
			expect(r.reason).toContain('M2-AC18-02');
			expect(r.tests.find(t => t.id === 'M2-AC18-02')?.status).toBe('missing');
			expect(r.flag).toBeNull();
		});

		test('ffc-06 NEG: a failed install is not-run and the reason names the install, even when a JUnit exists', () => {
			const r = characterise({ ...base, install: 'failure', step: 'skipped', junit: junit(passed(T1), passed(T2)), browsers });
			expect(r.result).toBe('not-run');
			expect(r.reason).toMatch(/install/i);
			expect(r.flag).toBeNull();
		});

		test('ffc-07 NEG: a skipped characterisation step is not-run', () => {
			const r = characterise({ ...base, step: 'skipped', browsers });
			expect(r.result).toBe('not-run');
			expect(r.reason).toMatch(/skipped/i);
		});

		test('ffc-08 NEG: a skipped test is not-run, never passed', () => {
			const r = characterise({ ...base, junit: junit(passed(T1), skipped(T2)), browsers });
			expect(r.result).toBe('not-run');
			expect(r.tests.find(t => t.id === 'M2-AC18-02')?.status).toBe('skipped');
			expect(r.flag).toBeNull();
		});

		test('ffc-09 a query string in the first error line is removed', () => {
			const r = characterise({ ...base, step: 'failure', junit: junit(failed(T1, 'Error: GET http://127.0.0.1:1/api?token=abc123&x=1 failed'), passed(T2)), browsers });
			const line = r.tests[0].firstError ?? '';
			expect(line).not.toContain('abc123');
			expect(line).not.toContain('token=');
			expect(line).toContain('http://127.0.0.1:1/api');
		});

		test('ffc-10 a 2000-character error line is cut to 300 characters', () => {
			const r = characterise({ ...base, step: 'failure', junit: junit(failed(T1, `Error: ${'x'.repeat(2000)}`), passed(T2)), browsers });
			expect((r.tests[0].firstError ?? '').length).toBe(300);
		});

		test('ffc-11 the Firefox version is null when browsers.json is absent or has none', () => {
			expect(characterise({ ...base, junit: junit(passed(T1), passed(T2)) }).firefox).toBeNull();
			expect(characterise({ ...base, junit: junit(passed(T1), passed(T2)), browsers: JSON.stringify({ firefox: { enabled: false, line: 'Firefox: off (x)' } }) }).firefox).toBeNull();
		});
	});

	describe('markdown', () => {
		test('ffc-12 the block has a heading per runner, the result, the version, a table of both tests, and the flag in bold only when passed', () => {
			const ok = markdown(characterise({ ...base, junit: junit(passed(T1), passed(T2)), browsers }));
			expect(ok).toContain('### Firefox characterisation, runner ubuntu-26.04');
			expect(ok).toContain('151.0');
			expect(ok).toContain('M2-AC18-01');
			expect(ok).toContain('M2-AC18-02');
			expect(ok).toContain('**Firefox passes: review L11 and M2-AC18**');
			const bad = markdown(characterise({ ...base, step: 'failure', junit: junit(failed(T1, 'TimeoutError: a'), failed(T2, 'TimeoutError: b')), browsers }));
			expect(bad).toContain('failed');
			expect(bad).toContain('TimeoutError: a');
			expect(bad).not.toContain('review L11');
		});
	});
});
