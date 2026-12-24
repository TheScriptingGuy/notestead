// M4-S1b (docs/test-plans/M4-S1b.md, mcp-entry01..04; ADR-0004 R-M4 §6, R-S1b §1, §3): `web`'s entrypoint accepts MCP_ENABLED and
// MCP_PUBLIC unset, empty, exactly `true` or exactly `false`, as DATA_API_GATEWAY (ADR-0003 A14 §2); any other value stops the
// container with exit 64 and one line naming the variable, before Caddy starts. MCP_PUBLIC=true needs MCP_ENABLED=true (R-S1b §3).
// The real entrypoint runs under /bin/sh with a stand-in `caddy` first on PATH that only records it was started; the other variables
// are valid throwaway values.
//   mcp-entry01 GUARD every accepted value of MCP_ENABLED, and MCP_PUBLIC unset/empty/false, start Caddy (they do today); the control
//               of mcp-entry04: MCP_PUBLIC=true with MCP_ENABLED=true starts Caddy.
//   mcp-entry02 every other value of MCP_ENABLED → 64, one line names MCP_ENABLED, Caddy never started.
//   mcp-entry03 every other value of MCP_PUBLIC (with MCP_ENABLED=true) → 64, one line names MCP_PUBLIC, Caddy never started.
//   mcp-entry04 MCP_PUBLIC=true with MCP_ENABLED unset, empty or false → 64 with the line `MCP_PUBLIC=true needs MCP_ENABLED=true`,
//               Caddy never started.
import { afterAll, beforeAll, describe, expect, test } from '@jest/globals';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { findRepoRoot } from '../../support/repoRoot.ts';

const entrypoint = join(findRepoRoot(), 'deploy', 'web', 'notestead-web-entrypoint.sh');
const rejected = ['True', 'TRUE', '1', 'yes', 'on', 'true ', ' true', 'false '];
let dir = '';

const run = (vars: Record<string, string>): { code: number | null; stderr: string; caddyStarted: boolean } => {
	const started = join(dir, `started-${Math.random().toString(16).slice(2)}`);
	const env: Record<string, string> = {
		PATH: `${dir}:${process.env.PATH ?? '/usr/bin:/bin'}`,
		NST_CADDY_STARTED: started,
		JOPLIN_SERVER_URL: 'http://joplin-server.invalid:22300',
		JOPLIN_SERVER_PUBLIC_URL: 'https://notes.example.test',
		...vars,
	};
	const r = spawnSync('/bin/sh', [entrypoint], { env, encoding: 'utf8', timeout: 30_000, killSignal: 'SIGKILL' });
	return { code: r.status, stderr: r.stderr, caddyStarted: existsSync(started) };
};

describe('web entrypoint: MCP_ENABLED and MCP_PUBLIC values (ADR-0004 R-M4 §6)', () => {
	beforeAll(() => {
		dir = mkdtempSync(join(tmpdir(), 'm4s1b-entry-'));
		const caddy = join(dir, 'caddy');
		writeFileSync(caddy, '#!/bin/sh\nprintf "%s\\n" "$*" > "$NST_CADDY_STARTED"\nexit 0\n');
		chmodSync(caddy, 0o755);
	});

	afterAll(() => {
		if (dir) rmSync(dir, { recursive: true, force: true });
	});

	test('mcp-entry01 GUARD MCP_ENABLED unset/empty/true/false, MCP_PUBLIC unset/empty/false start Caddy; control: both true starts Caddy', () => {
		const accepted: Record<string, string>[] = [
			{}, { MCP_ENABLED: '' }, { MCP_ENABLED: 'true' }, { MCP_ENABLED: 'false' },
			{ MCP_PUBLIC: '' }, { MCP_PUBLIC: 'false' }, { MCP_ENABLED: 'true', MCP_PUBLIC: 'false' }, { MCP_ENABLED: 'false', MCP_PUBLIC: 'false' },
		];
		for (const vars of accepted) {
			const r = run(vars);
			expect({ vars, code: r.code, caddyStarted: r.caddyStarted }).toEqual({ vars, code: 0, caddyStarted: true });
		}
		const both = run({ MCP_ENABLED: 'true', MCP_PUBLIC: 'true' });
		expect({ code: both.code, caddyStarted: both.caddyStarted }).toEqual({ code: 0, caddyStarted: true });
		expect(readFileSync(join(dir, 'caddy'), 'utf8')).toContain('NST_CADDY_STARTED');
	});

	const expectRejected = (name: string, extra: Record<string, string> = {}): void => {
		for (const value of rejected) {
			const r = run({ ...extra, [name]: value });
			expect({ value, code: r.code, caddyStarted: r.caddyStarted }).toEqual({ value, code: 64, caddyStarted: false });
			expect({ value, named: r.stderr.split('\n').filter(l => l.includes(name)).length }).toEqual({ value, named: 1 });
		}
	};

	test('mcp-entry02 any other value of MCP_ENABLED exits 64 with one line naming it; Caddy never started', () => {
		expectRejected('MCP_ENABLED');
	});

	test('mcp-entry03 any other value of MCP_PUBLIC (MCP_ENABLED=true) exits 64 with one line naming it; Caddy never started', () => {
		expectRejected('MCP_PUBLIC', { MCP_ENABLED: 'true' });
	});

	test('mcp-entry04 MCP_PUBLIC=true with MCP_ENABLED unset, empty or false exits 64 with "MCP_PUBLIC=true needs MCP_ENABLED=true"; Caddy never started', () => {
		const cases: Record<string, string>[] = [{ MCP_PUBLIC: 'true' }, { MCP_PUBLIC: 'true', MCP_ENABLED: '' }, { MCP_PUBLIC: 'true', MCP_ENABLED: 'false' }];
		for (const vars of cases) {
			const r = run(vars);
			expect({ vars, code: r.code, caddyStarted: r.caddyStarted, line: r.stderr.split('\n').filter(l => l.includes('MCP_PUBLIC=true needs MCP_ENABLED=true')).length })
				.toEqual({ vars, code: 64, caddyStarted: false, line: 1 });
		}
	});
});
