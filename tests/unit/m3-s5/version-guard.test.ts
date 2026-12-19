// M3-AC9, the syncVersion guard's reader (docs/backlog/M3.md §M3-S5; docs/test-plans/M3-S5.md §Seams; ADR-0005 §2-§3): the
// supervisor compares the installed CLI's `syncVersion` with `upstream/joplin-version.json` before it starts. The refusal itself
// (exit 3) is tested on real processes (tests/integration/m3-s5/pin-refusal.test.ts) and in the image
// (tests/contract/m3-s5/status-container.test.ts).
//   vg01 readCliSyncVersion(<the installed joplin package>) is the constant the installed CLI's own @joplin/lib carries, and
//        equals the pin (3). How the SE reads it is open (Q-S5-1); this case holds for any method that reads the installed CLI.
import { describe, expect, test } from '@jest/globals';
import { join } from 'node:path';
import { findRepoRoot } from '../../support/repoRoot.ts';
import { installedCliDir, installedLibSyncVersion, readPin } from '../../support/statusContract.ts';

type Reader = (cliPackageDir: string) => number;

// Loaded by path so a missing module fails this test with a message naming the seam (not the type check of every project).
const loadReader = async (): Promise<Reader> => {
	const path = join(findRepoRoot(), 'packages', 'headless', 'src', 'versionGuard.ts');
	let mod: { readCliSyncVersion?: unknown };
	try {
		mod = await import(path) as { readCliSyncVersion?: unknown };
	} catch (error) {
		throw new Error(`Missing seam (docs/test-plans/M3-S5.md §Seams): packages/headless/src/versionGuard.ts could not be loaded (${(error as Error).message.split('\n')[0]})`);
	}
	if (typeof mod.readCliSyncVersion !== 'function') throw new Error('Missing seam (M3-S5 §Seams): versionGuard.ts exports no readCliSyncVersion(cliPackageDir)');
	return mod.readCliSyncVersion as Reader;
};

describe('M3-AC9 the CLI syncVersion reader (ADR-0005)', () => {
	test('vg01 readCliSyncVersion(installed joplin) = the installed @joplin/lib constant = the pin', async () => {
		const read = await loadReader();
		const oracle = installedLibSyncVersion();
		expect({ read: read(installedCliDir()), oracle, pin: readPin().syncVersion }).toEqual({ read: oracle, oracle: 3, pin: 3 });
	});
});
