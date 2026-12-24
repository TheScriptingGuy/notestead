// M4-AC3's settings and M4-AC4's snapshot gate at the unit layer (docs/test-plans/M4-S2.md; ADR-0004 Decision 2). The real
// config loader and `importSettings` of packages/headless (the JSON `config --import` applies on every start).
//   se01 with MCP on (an mcp_token secret), the import sets `mcp.enabled: true` and exactly the ten allow-listed
//        `ai.tool.<id>.enabled: true`; no other `ai.*` key is true, `ai.tool.semantic_search_notes.enabled` is not true.
//   se02 with MCP_PASSTHROUGH=false (plan Q1, the "forced false" switch of M4-AC4), `mcp.enabled` is false and no `ai.tool.*`
//        key is true; MCP itself stays on (the fallback serves). With MCP off (no mcp_token), `mcp.enabled` is false.
//   se03 MCP_PASSTHROUGH takes the switch values (unset, empty, true, false); anything else refuses the start (ConfigError naming
//        the variable).
//   se04 GUARD the snapshot gate (M4-AC4): a reviewed snapshot exists for the PINNED CLI version
//        (tests/contract/m4-s2/mcp-upstream/cli-<version>.json), it names that version, and it holds exactly the ten allow-listed
//        entries with a description (never "(Disabled tool)") and an object inputSchema. A pin bump without a reviewed snapshot
//        fails here before any contract run.
import { afterEach, beforeEach, describe, expect, test } from '@jest/globals';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { findRepoRoot } from '../../support/repoRoot.ts';
import { allowList, loadSnapshot, pinnedCliVersion, snapshotPath } from '../../support/m4s2Tools.ts';

interface HeadlessConfigModule {
	loadConfig: (env: NodeJS.ProcessEnv, secretsDir?: string) => Record<string, unknown>;
}
interface StrategyModule {
	importSettings: (config: Record<string, unknown>, apiToken: string, apiPort: number) => Record<string, unknown>;
}
const src = join(findRepoRoot(), 'packages', 'headless', 'src');
const load = async (): Promise<{ loadConfig: HeadlessConfigModule['loadConfig']; importSettings: StrategyModule['importSettings'] }> => ({
	loadConfig: ((await import(join(src, 'config.ts'))) as HeadlessConfigModule).loadConfig,
	importSettings: ((await import(join(src, 'stopTheWorldStrategy.ts'))) as StrategyModule).importSettings,
});

const aiKeys = (s: Record<string, unknown>): Record<string, unknown> => Object.fromEntries(Object.entries(s).filter(([k]) => k === 'mcp.enabled' || k.startsWith('ai.')));
const enabledTools = (s: Record<string, unknown>): string[] => Object.entries(s).filter(([k, v]) => /^ai\.tool\..+\.enabled$/.test(k) && v === true).map(([k]) => k.slice('ai.tool.'.length, -'.enabled'.length)).sort();

describe('M4-S2 upstream MCP settings and the snapshot gate (unit)', () => {
	let dir = '';
	beforeEach(() => {
		dir = mkdtempSync(join(tmpdir(), 'm4s2-settings-'));
		writeFileSync(join(dir, 'joplin_password'), 'pw\n');
	});
	afterEach(() => {
		rmSync(dir, { recursive: true, force: true });
	});
	const base = { JOPLIN_SERVER_URL: 'http://web:8089/joplin-server', JOPLIN_USERNAME: 'user@example.com' };
	const withMcp = (): void => writeFileSync(join(dir, 'mcp_token'), `${'a'.repeat(40)}\n`);

	test('se01 with MCP on, the import enables mcp.enabled and exactly the ten allow-listed ai.tool.<id>.enabled', async () => {
		const { loadConfig, importSettings } = await load();
		withMcp();
		const settings = importSettings(loadConfig(base, dir), 'b'.repeat(64), 41184);
		const ai = aiKeys(settings);
		expect({ mcpEnabled: ai['mcp.enabled'], tools: enabledTools(settings), semantic: ai['ai.tool.semantic_search_notes.enabled'] === true, otherTrue: Object.entries(ai).filter(([k, v]) => v === true && k !== 'mcp.enabled' && !allowList.some(n => k === `ai.tool.${n}.enabled`)).map(([k]) => k) })
			.toEqual({ mcpEnabled: true, tools: [...allowList].sort(), semantic: false, otherTrue: [] });
	});

	test('se02 MCP_PASSTHROUGH=false forces mcp.enabled false with no ai.tool enabled, MCP stays on; with MCP off, mcp.enabled is false', async () => {
		const { loadConfig, importSettings } = await load();
		withMcp();
		const forced = loadConfig({ ...base, MCP_PASSTHROUGH: 'false' }, dir);
		const forcedSettings = importSettings(forced, 'b'.repeat(64), 41184);
		rmSync(join(dir, 'mcp_token'));
		const offSettings = importSettings(loadConfig(base, dir), 'b'.repeat(64), 41184);
		expect({
			forced: { mcpOn: forced.mcpEnabled, mcpEnabled: forcedSettings['mcp.enabled'], tools: enabledTools(forcedSettings) },
			off: { mcpEnabled: offSettings['mcp.enabled'], tools: enabledTools(offSettings) },
		}).toEqual({ forced: { mcpOn: true, mcpEnabled: false, tools: [] }, off: { mcpEnabled: false, tools: [] } });
	});

	test('se03 MCP_PASSTHROUGH accepts unset, empty, true and false; anything else refuses the start naming the variable', async () => {
		const { loadConfig } = await load();
		withMcp();
		for (const value of [undefined, '', 'true', 'false']) expect(() => loadConfig({ ...base, ...(value === undefined ? {} : { MCP_PASSTHROUGH: value }) }, dir)).not.toThrow();
		const refused: Record<string, unknown>[] = [];
		for (const value of ['True', '1', 'yes', 'off', 'true ']) {
			let message = '';
			try {
				loadConfig({ ...base, MCP_PASSTHROUGH: value }, dir);
			} catch (error) {
				message = (error as Error).message;
			}
			refused.push({ value, named: message.includes('MCP_PASSTHROUGH') });
		}
		expect(refused).toEqual(['True', '1', 'yes', 'off', 'true '].map(value => ({ value, named: true })));
	});

	test('se04 GUARD a reviewed mcp-upstream snapshot exists for the pinned CLI version and holds exactly the ten allow-listed entries', () => {
		const version = pinnedCliVersion();
		const path = snapshotPath(version);
		if (!existsSync(path)) throw new Error(`M4-AC4: no reviewed mcp-upstream snapshot for the pinned CLI ${version} (${path}). Run the m4-s2 contract suite's ac4-snap, review upstream's tools/list changes, and commit the new snapshot.`);
		const snap = loadSnapshot(version);
		expect({
			cli: snap.cli,
			names: snap.tools.map(t => t.name),
			described: snap.tools.every(t => typeof t.description === 'string' && t.description.length > 0 && !t.description.includes('(Disabled tool)')),
			schemas: snap.tools.every(t => (t.inputSchema as { type?: string }).type === 'object'),
		}).toEqual({ cli: version, names: allowList, described: true, schemas: true });
	});
});
