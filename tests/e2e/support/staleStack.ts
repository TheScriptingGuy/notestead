// Q-H1 (docs/test-plans/M2-S12b.md, fixed in M2-S13; docs/testing/strategy.md "Local E2E runs move earlier stack logs aside first"):
// globalSetup writes the stack logs to <results root>/stack and Playwright clears only its output folder, so a second local run would
// add to the first run's logs and a later L20 scan would read stale lines. Before the stack starts, an existing non-empty stack logs
// directory moves to <results root>/stale-stack/<epoch ms>/. tests/harness/tools/scan-l20.ts never reads a `stale-stack` path.
// In CI the checkout is fresh, so nothing moves. Shared by Playwright and Jest (CommonJS): no import.meta.
import { existsSync, mkdirSync, readdirSync, renameSync } from 'node:fs';
import { join } from 'node:path';

export const staleStackSegment = 'stale-stack';

// Moves `stackDir` aside into `<staleRoot>/<now in ms>` (a suffix keeps two moves in one millisecond apart). Returns the new path, or
// null when there was nothing to move (absent or empty).
export const moveStaleStackLogs = (stackDir: string, staleRoot: string, now: Date = new Date()): string | null => {
	if (!existsSync(stackDir) || readdirSync(stackDir).length === 0) return null;
	mkdirSync(staleRoot, { recursive: true });
	let target = join(staleRoot, String(now.getTime()));
	for (let n = 1; existsSync(target); n++) target = join(staleRoot, `${now.getTime()}-${n}`);
	renameSync(stackDir, target);
	return target;
};
