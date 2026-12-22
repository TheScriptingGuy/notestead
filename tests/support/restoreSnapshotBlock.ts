// The documented restore command of M3-AC14 (ADR-0005 R-S7 §1; docs/test-plans/M3-S7.md §Seams 1): exactly one fenced block with the
// info string `sh restore-snapshot` in packages/headless/README.md. POSIX sh, run with `sh -eu`, using only SNAPSHOT, DATA and PATH.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { findRepoRoot } from './repoRoot.ts';

export const headlessReadme = (): string => join(findRepoRoot(), 'packages', 'headless', 'README.md');

export const documentedRestore = (): string => {
	const text = readFileSync(headlessReadme(), 'utf8');
	const blocks = [...text.matchAll(/^```sh restore-snapshot[^\S\n]*\n([\s\S]*?)^```[^\S\n]*$/gm)].map(m => m[1]);
	if (blocks.length !== 1) throw new Error(`Missing feature (M3-AC14, ADR-0005 R-S7 §1): packages/headless/README.md has ${blocks.length} fenced blocks \`sh restore-snapshot\`, expected exactly 1 (the documented restore command)`);
	return blocks[0];
};
