// The header check of the M2-S12a contract tests (docs/test-plans/M2-S12a.md, Harness items, rpk-h-01): every response under
// /tools/plugin-repack/ carries exactly one Content-Security-Policy equal to ADR-0011's string and no Clear-Site-Data (M2-AC22-C05,
// M2-AC26-C01). Shown here to see a planted Clear-Site-Data, a CSP with one extra space, a missing CSP and a duplicated one.
import { describe, expect, test } from '@jest/globals';
import { repackCsp, repackHeaderProblems } from '../../support/repackHeaders.ts';

describe('repackHeaders (M2-S12a harness)', () => {
	test('rpk-h-01 a clean response passes; a planted Clear-Site-Data, a CSP with one extra space, a missing and a duplicated CSP are each reported', () => {
		expect(repackCsp).toBe('default-src \'none\'; script-src \'self\'; style-src \'self\'; img-src \'self\' data: blob:; connect-src \'none\'; form-action \'none\'; frame-ancestors \'none\'; base-uri \'none\'');
		expect(repackHeaderProblems([{ label: 'GET /tools/plugin-repack/', headers: { 'content-security-policy': repackCsp, 'content-type': 'text/html' } }])).toEqual([]);

		const problems = repackHeaderProblems([
			{ label: 'csd', headers: { 'Content-Security-Policy': repackCsp, 'Clear-Site-Data': '"cache"' } },
			{ label: 'space', headers: { 'content-security-policy': repackCsp.replace('; script-src', ';  script-src') } },
			{ label: 'missing', headers: {} },
			{ label: 'joined', headers: { 'content-security-policy': `${repackCsp}, ${repackCsp}` } },
			{ label: 'array', headers: { 'content-security-policy': [repackCsp, repackCsp] } },
		]);
		expect(problems).toHaveLength(5);
		expect(problems[0]).toMatch(/^csd: .*Clear-Site-Data/);
		expect(problems[1]).toMatch(/^space: .*Content-Security-Policy/);
		expect(problems[2]).toMatch(/^missing: .*no Content-Security-Policy/);
		expect(problems[3]).toMatch(/^joined: .*Content-Security-Policy/);
		expect(problems[4]).toMatch(/^array: .*2 Content-Security-Policy headers/);
	});
});
