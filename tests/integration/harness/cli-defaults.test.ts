// M5-H1 C-H1-1: the harness default reaches the pinned CLI (integration, real CLI, no network).
//   cd-i01 a seeded profile: `config trackLocation` reads false, and a batch with mknote logs no geolocation lookup.
//   cd-i01 NEG an unseeded profile reads true (upstream's default the seed overrides); no note is made on it, so nothing calls out.
import { afterAll, beforeAll, describe, expect, test } from '@jest/globals';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { seedCliProfile } from '../../support/cliDefaults.ts';
import { findRepoRoot } from '../../support/repoRoot.ts';

const realCli = join(findRepoRoot(), 'packages', 'headless', 'node_modules', 'joplin', 'main.js');

describe('M5-H1 C-H1-1 the CLI profile default with the pinned CLI (integration)', () => {
	let dir = '';
	beforeAll(() => {
		dir = mkdtempSync(join(tmpdir(), 'nst-cd-i01-'));
		for (const d of ['home', 'tmp']) mkdirSync(join(dir, d));
	});
	afterAll(() => {
		if (dir) rmSync(dir, { recursive: true, force: true });
	});
	const cli = (profile: string, args: string[]): { code: number | null; out: string } => {
		const r = spawnSync(process.execPath, [realCli, '--profile', profile, ...args], { encoding: 'utf8', timeout: 120_000, killSignal: 'SIGKILL', env: { PATH: process.env.PATH, HOME: join(dir, 'home'), TMPDIR: join(dir, 'tmp'), LANG: 'C.UTF-8', LC_ALL: 'C.UTF-8' } });
		return { code: r.status, out: `${r.stdout}${r.stderr}` };
	};

	test('cd-i01 a seeded profile has trackLocation off and its mknote makes no lookup; NEG an unseeded profile reads true', () => {
		const seeded = join(dir, 'seeded');
		seedCliProfile(seeded);
		const batch = join(dir, 'batch.txt');
		writeFileSync(batch, 'mkbook nstcd\nuse nstcd\nmknote "nstcd note"\nls\n');
		const made = cli(seeded, ['batch', batch]);
		const log = join(seeded, 'log.txt');
		const unseeded = join(dir, 'unseeded');
		mkdirSync(unseeded, { mode: 0o700 });
		expect({
			made: made.code,
			listed: made.out.includes('nstcd note'),
			seeded: cli(seeded, ['config', 'trackLocation']).out.trim(),
			lookups: existsSync(log) ? readFileSync(log, 'utf8').split('\n').filter(l => /geolocation|lat\/long/i.test(l)) : 'no log.txt',
			unseeded: cli(unseeded, ['config', 'trackLocation']).out.trim(),
		}).toEqual({ made: 0, listed: true, seeded: 'trackLocation = false', lookups: [], unseeded: 'trackLocation = true' });
	});
});
