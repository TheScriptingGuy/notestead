// M5-AC22 (docs/test-plans/M5-S4.md; ADR-0006 R-M5-S4 addendum 2): the supervisor's settings import, the one it applies with
// `joplin config --import` at every start (stopTheWorldStrategy importSettings), owns `trackLocation` and writes it false, so the CLI
// in the container never calls ipwho.is. The real pinned CLI on a fresh profile, no server, no network (as M4-S2's se05).
//   tl01  control: a planted `trackLocation` true reads `true`. After the start's import (MCP off, and again MCP on) it reads `false`,
//         each import exits 0, and the import object itself carries trackLocation false. "Through cycles" is M3-AC16's contract row
//         (tests/contract/m3-s8/settings-integrity.test.ts ac16-c1, trackLocation among the owned keys).
import { afterAll, beforeAll, describe, expect, jest, test } from '@jest/globals';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { findRepoRoot } from '../../support/repoRoot.ts';

jest.setTimeout(240_000);

const root = findRepoRoot();
const cli = join(root, 'packages', 'headless', 'node_modules', 'joplin', 'main.js');
const src = join(root, 'packages', 'headless', 'src');

interface Loaded {
	loadConfig: (env: NodeJS.ProcessEnv, secretsDir?: string) => Record<string, unknown>;
	importSettings: (config: Record<string, unknown>, apiToken: string, apiPort: number) => Record<string, unknown>;
}
const load = async (): Promise<Loaded> => ({
	loadConfig: ((await import(join(src, 'config.ts'))) as Pick<Loaded, 'loadConfig'>).loadConfig,
	importSettings: ((await import(join(src, 'stopTheWorldStrategy.ts'))) as Pick<Loaded, 'importSettings'>).importSettings,
});

describe('M5-AC22 the start\'s settings import turns trackLocation off (integration, real CLI)', () => {
	let profile = '';
	let secrets = '';
	const base = { JOPLIN_SERVER_URL: 'http://web:8089/joplin-server', JOPLIN_USERNAME: 'user@example.com' };
	const cliRun = (args: string[], input = ''): { code: number | null; out: string } => {
		const r = spawnSync(process.execPath, [cli, '--profile', profile, ...args], { input, encoding: 'utf8', timeout: 60_000, killSignal: 'SIGKILL' });
		return { code: r.status, out: `${r.stdout}${r.stderr}` };
	};
	const read = (): string => cliRun(['config', 'trackLocation']).out.trim();
	const plant = (): number | null => cliRun(['config', '--import'], JSON.stringify({ trackLocation: true })).code;
	const startImport = async (mcpToken: boolean): Promise<{ code: number | null; imported: unknown }> => {
		const { loadConfig, importSettings } = await load();
		rmSync(join(secrets, 'mcp_token'), { force: true });
		if (mcpToken) writeFileSync(join(secrets, 'mcp_token'), `${'a'.repeat(40)}\n`);
		const settings = importSettings(loadConfig(base, secrets), 'b'.repeat(64), 20199);
		return { code: cliRun(['config', '--import'], JSON.stringify(settings)).code, imported: settings.trackLocation };
	};

	beforeAll(() => {
		profile = mkdtempSync(join(tmpdir(), 'nst-m5s4-tl-'));
		secrets = mkdtempSync(join(tmpdir(), 'nst-m5s4-tl-secrets-'));
		writeFileSync(join(secrets, 'joplin_password'), 'pw\n');
	});
	afterAll(() => {
		for (const d of [profile, secrets]) if (d) rmSync(d, { recursive: true, force: true });
	});

	test('tl01 a planted trackLocation true reads false after the start\'s import, with MCP off and on', async () => {
		const planted = { code: plant(), value: read() };
		const off = { ...(await startImport(false)), value: read() };
		plant();
		const on = { ...(await startImport(true)), value: read() };
		expect({ planted, off, on }).toEqual({
			planted: { code: 0, value: 'trackLocation = true' },
			off: { code: 0, imported: false, value: 'trackLocation = false' },
			on: { code: 0, imported: false, value: 'trackLocation = false' },
		});
	});
});
