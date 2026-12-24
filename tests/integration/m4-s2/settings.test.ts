// M4-S2 R-S2 §3 with the real pinned CLI (docs/test-plans/M4-S2.md; ADR-0004 R-S2 §1, §3; M4-AC3). What the supervisor imports at
// every start (`importSettings` of packages/headless, applied with `joplin config --import` as stopTheWorldStrategy does) corrects a
// profile planted with upstream's MCP settings on. A fresh profile, no server; nothing is synced.
//   se05 control: the plant took (`mcp.enabled`, `ai.tool.semantic_search_notes.enabled`, `ai.tool.read_note.enabled` read true).
//        Off (no mcp_token) and MCP_PASSTHROUGH=false: the import exits 0, then `mcp.enabled`, every allow-listed
//        `ai.tool.<id>.enabled` and `semantic_search_notes` read false. On: the import exits 0, `mcp.enabled` and the ten read true,
//        and the planted `semantic_search_notes` reads false. (An import naming an editor tool exits non-zero with `Unknown key` and
//        saves nothing, so "exits 0" also guards that.)
import { afterAll, beforeAll, describe, expect, jest, test } from '@jest/globals';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { findRepoRoot } from '../../support/repoRoot.ts';
import { allowList, neverServedSettings } from '../../support/m4s2Tools.ts';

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

describe('M4-S2 R-S2 §3: the start\'s settings import corrects a planted profile (integration, real CLI)', () => {
	let profile = '';
	let secrets = '';
	const base = { JOPLIN_SERVER_URL: 'http://web:8089/joplin-server', JOPLIN_USERNAME: 'user@example.com' };
	const keys = ['mcp.enabled', ...[...allowList, ...neverServedSettings].map(n => `ai.tool.${n}.enabled`)];

	const cliRun = (args: string[], input = ''): { code: number | null; out: string } => {
		const r = spawnSync(process.execPath, [cli, '--profile', profile, ...args], { input, encoding: 'utf8', timeout: 60_000, killSignal: 'SIGKILL' });
		return { code: r.status, out: `${r.stdout}${r.stderr}` };
	};
	// `joplin config <key>` prints `<key> = <value>` (`joplin config` alone does not list these settings); one `joplin batch` reads all.
	const read = (): Record<string, string> => {
		const file = join(secrets, 'read-batch.txt');
		writeFileSync(file, `${keys.map(k => `config ${k}`).join('\n')}\n`);
		const lines = cliRun(['batch', file]).out.split('\n');
		return Object.fromEntries(keys.map(k => [k, lines.find(l => l.startsWith(`${k} = `))?.slice(k.length + 3).trim() ?? '<absent>']));
	};
	const plant = (): number | null => cliRun(['config', '--import'], JSON.stringify({ 'mcp.enabled': true, 'ai.tool.semantic_search_notes.enabled': true, 'ai.tool.read_note.enabled': true })).code;
	const importFor = async (env: Record<string, string>, mcpToken: boolean): Promise<number | null> => {
		const { loadConfig, importSettings } = await load();
		rmSync(join(secrets, 'mcp_token'), { force: true });
		if (mcpToken) writeFileSync(join(secrets, 'mcp_token'), `${'a'.repeat(40)}\n`);
		const settings = importSettings(loadConfig({ ...base, ...env }, secrets), 'b'.repeat(64), 20199);
		return cliRun(['config', '--import'], JSON.stringify(settings)).code;
	};
	const all = (v: string, overrides: Record<string, string> = {}): Record<string, string> => ({ ...Object.fromEntries(keys.map(k => [k, v])), ...overrides });

	beforeAll(() => {
		profile = mkdtempSync(join(tmpdir(), 'nst-m4s2-settings-'));
		secrets = mkdtempSync(join(tmpdir(), 'nst-m4s2-secrets-'));
		writeFileSync(join(secrets, 'joplin_password'), 'pw\n');
	});
	afterAll(() => {
		for (const d of [profile, secrets]) if (d) rmSync(d, { recursive: true, force: true });
	});

	test('se05 a planted profile: off and MCP_PASSTHROUGH=false import everything false; on imports the ten true and semantic_search_notes false; every import exits 0', async () => {
		const planted = { code: plant(), values: read() };
		const off = { code: await importFor({}, false), values: read() };
		plant();
		const forced = { code: await importFor({ MCP_PASSTHROUGH: 'false' }, true), values: read() };
		plant();
		const on = { code: await importFor({}, true), values: read() };
		expect(planted).toEqual({ code: 0, values: all('false', { 'mcp.enabled': 'true', 'ai.tool.semantic_search_notes.enabled': 'true', 'ai.tool.read_note.enabled': 'true' }) });
		expect({ off, forced, on }).toEqual({
			off: { code: 0, values: all('false') },
			forced: { code: 0, values: all('false') },
			on: { code: 0, values: all('true', { 'ai.tool.semantic_search_notes.enabled': 'false' }) },
		});
	});
});
