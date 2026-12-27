// ADR-0006 R-M5-S2 §9 (M5.md M5-AC5's R-M5-S2 bullet: "both images run with --read-only plus their declared writable paths"),
// static: each Containerfile declares, in its final stage, exactly the paths that must stay writable, as VOLUMEs or a documented
// tmpfs list (`# notestead:writable <path> …`, seam I6). ru01 (tests/contract/m5-s2) runs each image with --read-only plus exactly
// these, and M5-S4's compose file uses the same list.
//   wp00  the parser's controls: VOLUME as JSON and as words, the comment list, ${VAR} expansion from the final stage's ENV, an
//         earlier stage's VOLUME ignored.
//   wp01  packages/headless/Containerfile declares exactly /data and /tmp.
//   wp02  deploy/web/Containerfile declares exactly its final ENV XDG_DATA_HOME, XDG_CONFIG_HOME, and /tmp.
import { describe, expect, test } from '@jest/globals';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { declaredWritable, finalEnv } from '../../support/m5s2.ts';
import { findRepoRoot } from '../../support/repoRoot.ts';

const root = findRepoRoot();
const read = (rel: string): string => readFileSync(join(root, rel), 'utf8');

describe('R-M5-S2 §9: each Containerfile declares exactly its writable paths (unit, static)', () => {
	test('wp00 the parser\'s controls', () => {
		const text = 'FROM a AS build\nVOLUME /ignored\nFROM b\nENV XDG_DATA_HOME=/tmp/c/data \\\n\tHOME=/tmp\nVOLUME ["/data"]\nVOLUME /v1 /v2\n# notestead:writable ${XDG_DATA_HOME} /tmp\n';
		expect(declaredWritable(text)).toEqual(['/data', '/tmp', '/tmp/c/data', '/v1', '/v2']);
	});

	test('wp01 headless declares exactly /data and /tmp', () => {
		expect(declaredWritable(read('packages/headless/Containerfile'))).toEqual(['/data', '/tmp']);
	});

	test('wp02 web declares exactly Caddy\'s XDG_DATA_HOME, XDG_CONFIG_HOME and /tmp', () => {
		const text = read('deploy/web/Containerfile');
		const expected = [finalEnv(text, 'XDG_DATA_HOME'), finalEnv(text, 'XDG_CONFIG_HOME'), '/tmp'];
		expect({ xdgSet: expected.every(p => typeof p === 'string' && p.startsWith('/')), declared: declaredWritable(text) }).toEqual({ xdgSet: true, declared: [...new Set(expected as string[])].sort() });
	});
});
