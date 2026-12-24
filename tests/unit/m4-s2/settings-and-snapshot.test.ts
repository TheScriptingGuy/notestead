// M4-AC3's settings and M4-AC4's snapshot gate at the unit layer (docs/test-plans/M4-S2.md; ADR-0004 Decision 2). The real
// config loader and `importSettings` of packages/headless (the JSON `config --import` applies on every start).
//   se01 with MCP on (an mcp_token secret), the import's `mcp.enabled`/`ai.*` part is exactly: `mcp.enabled: true`, the ten
//        allow-listed `ai.tool.<id>.enabled: true`, `ai.tool.semantic_search_notes.enabled: false` (R-S2 §3); and no key names an
//        editor tool (the CLI has no such setting: naming one makes the whole import fail).
//   se02 (R-S2 §1, §3) with MCP_PASSTHROUGH=false, and with MCP off (no mcp_token): `mcp.enabled: false`, every allow-listed
//        `ai.tool.<id>.enabled: false` explicitly, `semantic_search_notes` false, no editor key; with the switch, MCP itself stays
//        on (the fallback serves). The planted-profile half (a profile with them true is corrected) is integration `se05`.
//   se03 MCP_PASSTHROUGH takes the switch values (unset, empty, true, false); anything else refuses the start (ConfigError naming
//        the variable).
//   se04 GUARD the snapshot gate (M4-AC4): a reviewed snapshot exists for the PINNED CLI version
//        (tests/contract/m4-s2/mcp-upstream/cli-<version>.json), it names that version, and it holds exactly the ten allow-listed
//        entries with a description (never "(Disabled tool)") and an object inputSchema. A pin bump without a reviewed snapshot
//        fails here before any contract run.
//   kg00 GUARD the ai.tool key gate (ADR-0004 R-S2 §11): a reviewed classification of the pinned CLI's `ai.tool.<id>.enabled` keys
//        exists (tests/contract/m4-s2/mcp-upstream/ai-tool-keys-cli-<version>.json), names that version, and agrees with the tool
//        table (allow-listed = the ten, never-served = neverServedSettings, every class known). NEG: a synthetic new key is reported
//        unclassified, a dropped one as gone. The live comparison with the CLI is integration `kg01`.
import { afterEach, beforeEach, describe, expect, test } from '@jest/globals';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { findRepoRoot } from '../../support/repoRoot.ts';
import { aiToolKeyProblems, aiToolKeysPath, allowList, loadAiToolKeys, loadSnapshot, neverServedSettings, noSettingKeys, pinnedCliVersion, snapshotPath } from '../../support/m4s2Tools.ts';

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

	// R-S2 §3: the exact `mcp.enabled` / `ai.*` part of an import, for a mode. Explicit values, true or false.
	const aiPart = (on: boolean): Record<string, boolean> => ({
		'mcp.enabled': on,
		...Object.fromEntries(allowList.map(n => [`ai.tool.${n}.enabled`, on])),
		...Object.fromEntries(neverServedSettings.map(n => [`ai.tool.${n}.enabled`, false])),
	});

	test('se01 with MCP on, the import sets mcp.enabled and the ten allow-listed ai.tool.<id>.enabled true, semantic_search_notes false, no editor-tool key', async () => {
		const { loadConfig, importSettings } = await load();
		withMcp();
		const settings = importSettings(loadConfig(base, dir), 'b'.repeat(64), 41184);
		expect({ ai: aiKeys(settings), editorKeys: Object.keys(settings).filter(k => noSettingKeys.some(n => k.includes(n))) }).toEqual({ ai: aiPart(true), editorKeys: [] });
	});

	test('se02 (R-S2 §3) MCP_PASSTHROUGH=false, and MCP off: the import sets mcp.enabled and every allow-listed ai.tool.<id>.enabled explicitly false, semantic_search_notes false, no editor-tool key; MCP stays on with the switch', async () => {
		const { loadConfig, importSettings } = await load();
		withMcp();
		const forced = loadConfig({ ...base, MCP_PASSTHROUGH: 'false' }, dir);
		const forcedSettings = importSettings(forced, 'b'.repeat(64), 41184);
		rmSync(join(dir, 'mcp_token'));
		const offSettings = importSettings(loadConfig(base, dir), 'b'.repeat(64), 41184);
		const editor = (x: Record<string, unknown>): string[] => Object.keys(x).filter(k => noSettingKeys.some(n => k.includes(n)));
		expect({
			forced: { mcpOn: forced.mcpEnabled, ai: aiKeys(forcedSettings), editorKeys: editor(forcedSettings) },
			off: { ai: aiKeys(offSettings), editorKeys: editor(offSettings) },
		}).toEqual({ forced: { mcpOn: true, ai: aiPart(false), editorKeys: [] }, off: { ai: aiPart(false), editorKeys: [] } });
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

	test('kg00 GUARD a reviewed ai.tool key classification exists for the pinned CLI version and agrees with the tool table; NEG a new or dropped key is reported', () => {
		const version = pinnedCliVersion();
		const path = aiToolKeysPath(version);
		if (!existsSync(path)) throw new Error(`ADR-0004 R-S2 §11: no reviewed ai.tool key classification for the pinned CLI ${version} (${path}). Run integration kg01, classify every key (allow-listed, never-served or not-mcp), and commit the list.`);
		const committed = loadAiToolKeys(version);
		const keys = Object.keys(committed.keys);
		expect({
			cli: committed.cli,
			problems: aiToolKeyProblems(keys, committed),
			newKey: aiToolKeyProblems([...keys, 'ai.tool.nst_new_tool.enabled'], committed),
			dropped: aiToolKeyProblems(keys.slice(1), committed),
		}).toEqual({
			cli: version,
			problems: [],
			newKey: ['unclassified (new in the CLI; a reviewer must classify it): ai.tool.nst_new_tool.enabled'],
			dropped: [`classified but gone from the CLI: ${keys[0]}`],
		});
	});
});
