// M5-S1 pre-publish gate: its command line (docs/test-plans/M5-S1.md seam G1, G2). A usage error is exit 64 (sysexits EX_USAGE,
// as the supervisor and the stdio bin use), never 0 and never the findings exit 1, so a release script can tell "the artifact
// failed" from "the gate was called wrongly".
//   cl01  an unknown kind exits 64 and names the kinds it accepts (npm, bundle, web-image, headless-image).
//   cl02  a path that does not exist exits 64 and names the path.
//   cl03  no arguments exits 64 with the usage.
import { afterAll, describe, expect, jest, test } from '@jest/globals';
import { join } from 'node:path';
import { runGate, scratch } from '../../support/prepublish.ts';

jest.setTimeout(5 * 60_000);

const s = scratch('cli');

describe('M5-AC1 check:prepublish command line (integration)', () => {
	afterAll(() => s.cleanup());

	test('cl01 an unknown kind exits 64 and names the accepted kinds', () => {
		const g = runGate(['tarball', join(s.root, 'x.tgz')]);
		expect({ status: g.status, kinds: ['npm', 'bundle', 'web-image', 'headless-image'].map(k => g.output.includes(k)) }).toEqual({ status: 64, kinds: [true, true, true, true] });
	});

	test('cl02 a path that does not exist exits 64 and names the path', () => {
		const missing = join(s.root, 'no-such-notestead-mcp.tgz');
		const g = runGate(['npm', missing]);
		expect({ status: g.status, named: g.output.includes(missing) }).toEqual({ status: 64, named: true });
	});

	test('cl03 no arguments exits 64 with the usage', () => {
		const g = runGate([]);
		expect({ status: g.status, usage: /usage/i.test(g.output) }).toEqual({ status: 64, usage: true });
	});
});
