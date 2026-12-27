// ADR-0004 R-S2 §7 condition 2, with the real pinned CLI (docs/test-plans/M4-S2.md §Fixtures F2): the AC22 changer's own checks hold on
// this pin. Two fresh profiles share a filesystem sync target (no server); A enables E2EE with the old password and syncs; the
// changer runs in A; A syncs; B joins with the old password.
//   fx02 the changer prints `CHANGED` with the effect as data (same key id, content changed, new password valid, old not) and exits
//        0; B, with the old password only, cannot decrypt (`e2ee decrypt --force` exits non-zero); given the new password, B decrypts
//        A's note and reads its title. A fixture self-test: it passes on a healthy pin and fails (exit 4, `upstream internals moved`)
//        when a bump moves the internals. At every CLI bump (strategy.md).
import { afterAll, beforeAll, describe, expect, jest, test } from '@jest/globals';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { findRepoRoot } from '../../support/repoRoot.ts';
import { seedCliProfile } from '../../support/cliDefaults.ts';

jest.setTimeout(300_000);

const root = findRepoRoot();
const cli = join(root, 'packages', 'headless', 'node_modules', 'joplin', 'main.js');
const changer = join(root, 'tests', 'fixtures', 'm4-s2', 'change-master-password.cjs');

describe('M4-S2 R-S2 §7 the AC22 password changer checks itself (integration, real CLI)', () => {
	let work = '';
	const run = (args: string[], input = ''): { code: number | null; out: string } => {
		const r = spawnSync(process.execPath, args, { input, encoding: 'utf8', timeout: 120_000, killSignal: 'SIGKILL' });
		return { code: r.status, out: `${r.stdout}${r.stderr}` };
	};
	const batch = (profile: string, lines: string[]): { code: number | null; out: string } => {
		const file = join(work, `batch-${Date.now()}-${Math.random().toString(16).slice(2)}.txt`);
		writeFileSync(file, `${lines.join('\n')}\n`);
		return run([cli, '--profile', profile, 'batch', file]);
	};
	beforeAll(() => {
		work = mkdtempSync(join(tmpdir(), 'nst-m4s2-fx02-'));
	});
	afterAll(() => {
		if (work) rmSync(work, { recursive: true, force: true });
	});

	test('fx02 the changer reports its effect as data; the old password no longer decrypts, the new one does', () => {
		const [a, b, target] = ['a', 'b', 'target'].map(d => join(work, d));
		// The harness default (M5-H1 C-H1-1): no geolocation lookup from mknote on either device.
		for (const p of [a, b]) seedCliProfile(p);
		const sync = [`config sync.target 2`, `config sync.2.path ${target}`];
		const setupA = batch(a, [...sync, 'e2ee enable --password nst-old-pw', 'mkbook fx02', 'mknote "fx02 title"', 'sync', 'e2ee decrypt', 'sync']);
		const change = run([changer, dirname(cli), a], JSON.stringify({ old: 'nst-old-pw', new: 'nst-new-pw' }));
		const resyncA = batch(a, ['mknote "fx02 after"', 'sync']);
		// `e2ee decrypt` ignores --password and prompts; the CLI's way (as the headless does) is `encryption.masterPassword` + --force.
		const cliB = (...args: string[]): { code: number | null; out: string } => run([cli, '--profile', b, ...args]);
		const joinB = [batch(b, [...sync, 'config encryption.masterPassword nst-old-pw', 'sync']), cliB('e2ee', 'decrypt', '--force')];
		cliB('config', 'encryption.masterPassword', 'nst-new-pw');
		const decryptNew = cliB('e2ee', 'decrypt', '--force');
		const listNew = batch(b, ['use fx02', 'ls']);
		const newB = { code: decryptNew.code === 0 ? listNew.code : decryptNew.code, out: listNew.out };
		const effect = /CHANGED (\{.*\})/.exec(change.out)?.[1];
		expect({
			setupA: setupA.code, change: change.code, effect: effect ? JSON.parse(effect) as Record<string, unknown> : change.out.slice(0, 300), resyncA: resyncA.code,
			joined: joinB[0].code, oldDecrypts: joinB[1].code === 0, newDecrypts: newB.code, titles: ['fx02 title', 'fx02 after'].map(t => newB.out.includes(t)),
		}).toEqual({
			setupA: 0, change: 0, effect: { keyId: expect.stringMatching(/^[0-9a-f]{32}$/), sameKey: true, contentChanged: true, newValid: true, oldValid: false }, resyncA: 0,
			joined: 0, oldDecrypts: false, newDecrypts: 0, titles: [true, true],
		});
	});
});
