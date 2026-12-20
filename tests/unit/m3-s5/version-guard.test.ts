// M3-AC9, the syncVersion guard's reader (docs/backlog/M3.md §M3-S5; docs/test-plans/M3-S5.md §Seams; ADR-0005 §2-§3): the
// supervisor compares the installed CLI's `syncVersion` with `upstream/joplin-version.json` before it starts. The refusal itself
// (exit 3) is tested on real processes (tests/integration/m3-s5/pin-refusal.test.ts) and in the image
// (tests/contract/m3-s5/status-container.test.ts).
//   vg01 readCliSyncVersion(<the installed joplin package>) is the constant the installed CLI's own @joplin/lib carries, and
//        equals the pin (3).
//   ADR-0003 A13 §1 (ruling on Q-S5-1): the reader resolves @joplin/lib FROM the joplin package directory and reads
//   models/Setting.js as text; it returns the integer of the single line matching ^\s*syncVersion:\s*(\d+),?\s*$ and throws on
//   zero matches, several, or a file it can't read. Fixture package trees (tests/support/cliPackageFixture.ts):
//   vg02 a fixture whose Setting.js says `syncVersion: 4,` → 4 (the value comes from the given package, not the installed one);
//        the file's first line throws if it is ever required (the reader never loads upstream code).
//   vg03 the line without its trailing comma (the last key of an object) → 4; a commented `// syncVersion: 9,` is not a match.
//   vg04 NEG no matching line (the constant moved or was renamed; `syncVersion: 4, other: 1` on one line) → throws.
//   vg05 NEG two matching lines (ambiguous) → throws.
//   vg06 NEG the lib resolves but models/Setting.js is missing → throws.
//   vg07 NEG a joplin package with no resolvable @joplin/lib → throws (precondition: Node can't resolve it from there either).
import { describe, expect, test } from '@jest/globals';
import { createRequire } from 'node:module';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { makeCliPackage, settingJsWith } from '../../support/cliPackageFixture.ts';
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

	const withTree = async (opts: Parameters<typeof makeCliPackage>[1], check: (dir: string, read: Reader) => void): Promise<void> => {
		const read = await loadReader();
		const root = mkdtempSync(join(tmpdir(), 'm3s5-vg-'));
		try {
			check(makeCliPackage(root, opts).dir, read);
		} finally {
			rmSync(root, { recursive: true, force: true });
		}
	};

	const outcome = (read: Reader, dir: string): { value?: number; threw?: true } => {
		try {
			return { value: read(dir) };
		} catch {
			return { threw: true };
		}
	};

	test('vg02 a fixture joplin package whose @joplin/lib Setting.js says `syncVersion: 4,` → 4, read as text (the file throws if required)', async () => {
		await withTree({ settingJs: settingJsWith(['    syncVersion: 4,']) }, (dir, read) => {
			expect(outcome(read, dir)).toEqual({ value: 4 });
		});
	});

	test('vg03 the line without a trailing comma → 4; a commented-out `// syncVersion: 9,` is not a match', async () => {
		await withTree({ settingJs: settingJsWith(['    // syncVersion: 9,', '    syncVersion: 4']) }, (dir, read) => {
			expect(outcome(read, dir)).toEqual({ value: 4 });
		});
	});

	test('vg04 NEG no line matching ^\\s*syncVersion:\\s*(\\d+),?\\s*$ → throws', async () => {
		await withTree({ settingJs: settingJsWith(['    syncVersion: 4, other: 1,', '    syncVersionX: 4,', '    syncVersion: \'4\',']) }, (dir, read) => {
			expect(outcome(read, dir)).toEqual({ threw: true });
		});
	});

	test('vg05 NEG two matching lines → throws (ambiguous)', async () => {
		await withTree({ settingJs: settingJsWith(['    syncVersion: 3,', '    syncVersion: 4,']) }, (dir, read) => {
			expect(outcome(read, dir)).toEqual({ threw: true });
		});
	});

	test('vg06 NEG the lib resolves but models/Setting.js is missing → throws', async () => {
		await withTree({ settingJs: null }, (dir, read) => {
			expect(outcome(read, dir)).toEqual({ threw: true });
		});
	});

	test('vg07 NEG a joplin package without a resolvable @joplin/lib → throws', async () => {
		await withTree({ lib: false }, (dir, read) => {
			let resolvable = true;
			try {
				createRequire(join(dir, 'package.json')).resolve('@joplin/lib/package.json');
			} catch {
				resolvable = false;
			}
			expect({ precondition: resolvable ? 'Node resolves @joplin/lib from the fixture (a hoisted copy above tmpdir?)' : 'unresolvable', ...outcome(read, dir) })
				.toEqual({ precondition: 'unresolvable', threw: true });
		});
	});
});
