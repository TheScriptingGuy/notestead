// The outside-prefix classifier of M2-AC26 (docs/test-plans/M2-S12a.md I6, ruling R8, Harness items osp-01…06). Requests under
// /tools/plugin-repack/ must be body-less GETs. Outside the prefix, only the browser's own worker update check is allowed, and only
// in a worker-controlled context: GET, no body, path = the registered worker script's path, `Service-Worker: script`. Each
// rejection is a NEG of osp-01.
import { describe, expect, test } from '@jest/globals';
import { outsidePrefixViolations } from '../../e2e/support/outsidePrefix.ts';
import type { ObservedRequest } from '../../e2e/support/outsidePrefix.ts';

const origin = 'http://127.0.0.1:8080';
const scriptPath = '/serviceWorker.bundle.js';
const updateCheck: ObservedRequest = { method: 'GET', url: scriptPath, hasBody: false, updateCheck: true };
const tool: ObservedRequest[] = [
	{ method: 'GET', url: `${origin}/tools/plugin-repack/`, hasBody: false, updateCheck: false },
	{ method: 'GET', url: '/tools/plugin-repack/repack.js', hasBody: false, updateCheck: false },
	{ method: 'GET', url: 'blob:http://127.0.0.1:8080/0b1c', hasBody: false, updateCheck: false },
	{ method: 'GET', url: 'data:image/png;base64,AAAA', hasBody: false, updateCheck: false },
];
const controlled = { mode: 'worker-controlled' as const, scriptPath, origin };

describe('outsidePrefix (M2-S12a harness, R8)', () => {
	test('osp-01 in a worker-controlled context the body-less GET of the registered script with Service-Worker: script is allowed, beside the tool\'s own GETs', () => {
		expect(outsidePrefixViolations([...tool, updateCheck], controlled)).toEqual([]);
	});

	test('osp-02 the same GET without the update-check header is rejected and named', () => {
		const v = outsidePrefixViolations([...tool, { ...updateCheck, updateCheck: false }], controlled);
		expect(v).toHaveLength(1);
		expect(v[0]).toContain('GET /serviceWorker.bundle.js');
		expect(v[0]).toContain('Service-Worker: script');
	});

	test('osp-03 a POST or a HEAD of the script path with the header is rejected', () => {
		for (const method of ['POST', 'HEAD']) {
			const v = outsidePrefixViolations([{ ...updateCheck, method }], controlled);
			expect({ method, v }).toEqual({ method, v: [expect.stringContaining(`${method} /serviceWorker.bundle.js`)] });
		}
	});

	test('osp-04 the header on any other path is rejected (another worker name, the app, the app bundle, another origin)', () => {
		for (const url of ['/serviceWorker.js', '/', '/app.bundle.js', `${origin}/serviceWorker.bundle.js/x`, 'http://evil.example/serviceWorker.bundle.js']) {
			const v = outsidePrefixViolations([{ ...updateCheck, url }], controlled);
			expect({ url, n: v.length }).toEqual({ url, n: 1 });
		}
	});

	test('osp-05 a body is rejected, outside the prefix and under it', () => {
		expect(outsidePrefixViolations([{ ...updateCheck, hasBody: true }], controlled)).toEqual([expect.stringContaining('body')]);
		expect(outsidePrefixViolations([{ ...tool[1], hasBody: true }], controlled)).toEqual([expect.stringContaining('body')]);
		expect(outsidePrefixViolations([{ ...tool[1], method: 'POST' }], controlled)).toEqual([expect.stringContaining('POST /tools/plugin-repack/repack.js')]);
	});

	test('osp-06 in a context the worker never controlled even the update check is rejected (M2-AC26-01)', () => {
		expect(outsidePrefixViolations(tool, { ...controlled, mode: 'never-controlled' })).toEqual([]);
		const v = outsidePrefixViolations([...tool, updateCheck], { ...controlled, mode: 'never-controlled' });
		expect(v).toEqual([expect.stringContaining('never-controlled')]);
	});
});
