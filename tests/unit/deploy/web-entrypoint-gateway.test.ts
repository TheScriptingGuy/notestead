// M3-S6a (docs/test-plans/M3-S6.md, gw-entry01/02; ADR-0003 A14 §2): `web`'s entrypoint accepts DATA_API_GATEWAY unset, empty,
// exactly `true` or exactly `false`; any other value stops the container with exit 64 and one line naming the variable, before
// Caddy starts (compared exactly, as PLUGIN_REPACKAGER). The real entrypoint script runs under /bin/sh with a stand-in `caddy` first
// on PATH that only records that it was started; the other variables are valid throwaway values.
//   gw-entry01 GUARD the accepted values start Caddy (they do today, and must keep doing so).
//   gw-entry02 every other value (`True`, `TRUE`, `1`, `yes`, `on`, `true `, ` true`, `false `) → 64, the line names DATA_API_GATEWAY,
//              Caddy never started.
import { afterAll, beforeAll, describe, expect, test } from '@jest/globals';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { findRepoRoot } from '../../support/repoRoot.ts';

const entrypoint = join(findRepoRoot(), 'deploy', 'web', 'notestead-web-entrypoint.sh');
let dir = '';

const run = (value: string | undefined): { code: number | null; stderr: string; caddyStarted: boolean } => {
	const started = join(dir, `started-${Math.random().toString(16).slice(2)}`);
	const env: Record<string, string> = {
		PATH: `${dir}:${process.env.PATH ?? '/usr/bin:/bin'}`,
		NST_CADDY_STARTED: started,
		JOPLIN_SERVER_URL: 'http://joplin-server.invalid:22300',
		JOPLIN_SERVER_PUBLIC_URL: 'https://notes.example.test',
	};
	if (value !== undefined) env.DATA_API_GATEWAY = value;
	const r = spawnSync('/bin/sh', [entrypoint], { env, encoding: 'utf8', timeout: 30_000, killSignal: 'SIGKILL' });
	return { code: r.status, stderr: r.stderr, caddyStarted: existsSync(started) };
};

describe('web entrypoint: DATA_API_GATEWAY values (ADR-0003 A14 §2)', () => {
	beforeAll(() => {
		dir = mkdtempSync(join(tmpdir(), 'm3s6-entry-'));
		const caddy = join(dir, 'caddy');
		writeFileSync(caddy, '#!/bin/sh\nprintf "%s\\n" "$*" > "$NST_CADDY_STARTED"\nexit 0\n');
		chmodSync(caddy, 0o755);
	});

	afterAll(() => {
		if (dir) rmSync(dir, { recursive: true, force: true });
	});

	test('gw-entry01 GUARD unset, empty, true and false start Caddy', () => {
		for (const value of [undefined, '', 'true', 'false']) {
			const r = run(value);
			expect({ value, code: r.code, caddyStarted: r.caddyStarted }).toEqual({ value, code: 0, caddyStarted: true });
		}
		// The stand-in really is what the entrypoint execs (control for gw-entry02's "never started").
		expect(readFileSync(join(dir, 'caddy'), 'utf8')).toContain('NST_CADDY_STARTED');
	});

	test('gw-entry02 any other value exits 64 with one line naming DATA_API_GATEWAY; Caddy never started', () => {
		for (const value of ['True', 'TRUE', '1', 'yes', 'on', 'true ', ' true', 'false ']) {
			const r = run(value);
			expect({ value, code: r.code, caddyStarted: r.caddyStarted }).toEqual({ value, code: 64, caddyStarted: false });
			expect({ value, named: r.stderr.split('\n').filter(l => l.includes('DATA_API_GATEWAY')).length }).toEqual({ value, named: 1 });
		}
	});
});
