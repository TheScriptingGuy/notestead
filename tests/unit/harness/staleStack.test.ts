// Q-H1 (docs/test-plans/M2-S13.md §Harness): a local E2E run moves the previous run's stack logs aside before its stack starts.
import { afterEach, describe, expect, test } from '@jest/globals';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { join, resolve } from 'node:path';
import { moveStaleStackLogs } from '../../e2e/support/staleStack.ts';

const dirs: string[] = [];
const temp = (): string => {
	const dir = mkdtempSync(join(tmpdir(), 'stale-stack-'));
	dirs.push(dir);
	return dir;
};

describe('moveStaleStackLogs', () => {
	afterEach(() => {
		for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
	});
	const now = new Date('2026-12-14T10:00:00.000Z');

	test('stale-01 moves a non-empty stack dir to <staleRoot>/<epoch ms> with its content, leaving no stack dir behind', () => {
		const root = temp();
		const stack = join(root, 'stack');
		mkdirSync(stack);
		writeFileSync(join(stack, 'web.log'), 'INSERT logs (stale)\n');
		const moved = moveStaleStackLogs(stack, join(root, 'stale-stack'), now);
		expect(moved).toBe(join(root, 'stale-stack', String(now.getTime())));
		expect(existsSync(stack)).toBe(false);
		expect(readFileSync(join(moved ?? '', 'web.log'), 'utf8')).toBe('INSERT logs (stale)\n');
	});

	test('stale-02 (NEG) an absent or empty stack dir is not moved and nothing is created', () => {
		const root = temp();
		expect(moveStaleStackLogs(join(root, 'stack'), join(root, 'stale-stack'), now)).toBeNull();
		mkdirSync(join(root, 'stack'));
		expect(moveStaleStackLogs(join(root, 'stack'), join(root, 'stale-stack'), now)).toBeNull();
		expect(readdirSync(root)).toEqual(['stack']);
	});

	test('stale-03 two moves in the same millisecond keep both runs', () => {
		const root = temp();
		for (const run of ['first', 'second']) {
			mkdirSync(join(root, 'stack'));
			writeFileSync(join(root, 'stack', 'run.txt'), run);
			moveStaleStackLogs(join(root, 'stack'), join(root, 'stale-stack'), now);
		}
		const moved = readdirSync(join(root, 'stale-stack')).sort();
		expect(moved).toEqual([String(now.getTime()), `${now.getTime()}-1`]);
		expect(moved.map(m => readFileSync(join(root, 'stale-stack', m, 'run.txt'), 'utf8'))).toEqual(['first', 'second']);
	});

	test('stale-04 the L20 scan reads the live stack logs and never a stale-stack path (positive control: the same file under stack/)', () => {
		const root = temp();
		const record = JSON.stringify({ failures: [], args: [], storage: {}, records: [{ rc: -1, statement: 'INSERT logs', db: 'main', startupFailed: false, qualifies: true }] });
		const scan = (): string => {
			const r = spawnSync(process.execPath, [resolve(__dirname, '..', '..', 'harness', 'tools', 'scan-l20.ts'), join(root, 'e2e')], { cwd: root, encoding: 'utf8' });
			expect(r.status).toBe(0);
			return r.stdout;
		};
		mkdirSync(join(root, 'e2e', 'stale-stack', '1'), { recursive: true });
		writeFileSync(join(root, 'e2e', 'stale-stack', '1', 'nst-e2e-1-web-sqlite.json'), record);
		expect(scan()).toMatch(/L20 occurrences \(qualifying\): 0;/);
		mkdirSync(join(root, 'e2e', 'stack'), { recursive: true });
		writeFileSync(join(root, 'e2e', 'stack', 'nst-e2e-2-web-sqlite.json'), record);
		expect(scan()).toMatch(/L20 occurrences \(qualifying\): 1;/);
	});
});
