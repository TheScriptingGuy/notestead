// M4-S4's operator setting, its stdio twin and the docs (docs/test-plans/M4-S4.md; ADR-0008 "Destructive tools"; CLAUDE.md "Permanent delete sits
// behind a config flag"; R-S7 §5's pattern: stdio has its own NOTESTEAD_ variable and ignores MCP_*).
//   pf01 MCP_ALLOW_PERMANENT_DELETE (seam P2: loadConfig's mcpAllowPermanentDelete) takes ADR-0003 A14 §2's flag values: unset, empty and
//        `false` are off, `true` is on; anything else refuses the start with a ConfigError naming the variable and never the value.
//   pf02 the supervisor hands it to the MCP server: packages/headless/src/supervisor.ts passes `allowPermanentDelete` in createMcpServer's
//        config from mcpAllowPermanentDelete (static; the contract rows ac9-perm-F and ac10-del-F prove it end to end).
//   pf03 stdio (seam P3: loadStdioConfig's allowPermanentDelete) reads NOTESTEAD_ALLOW_PERMANENT_DELETE with the same values; anything else is a
//        StdioConfigError naming it, never the value, and the bin exits 64. NEG: MCP_ALLOW_PERMANENT_DELETE=true alone is not read by stdio.
//   st-s4a over stdio, the S4 tools are served from REST (M4-AC9, M4-AC10): rename_notebook and list_all_tags work and nothing reaches /mcp.
//   st-s4b over stdio, delete_tag is refused with the flag text and nothing sent; with NOTESTEAD_ALLOW_PERMANENT_DELETE=true it is DELETE
//          /tags/:id. NEG: MCP_ALLOW_PERMANENT_DELETE=true alone leaves it refused. The same for delete_notebook {permanent: true}.
//   doc-s4a packages/mcp/README.md §Tools names the seven tools, MCP_ALLOW_PERMANENT_DELETE and the difference between list_tags and
//           list_all_tags (ADR-0004 Consequences); §stdio names NOTESTEAD_ALLOW_PERMANENT_DELETE.
//   doc-s4b packages/headless/README.md §Run has one MCP_ALLOW_PERMANENT_DELETE row naming its default `false`.
import { afterEach, beforeEach, describe, expect, jest, test } from '@jest/globals';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { folderTagToolNames, notebookPermanentOffText, tagDeleteOffText } from '../../support/m4s4FolderTagTools.ts';
import { startStub } from '../m4-s2/support.ts';
import type { Stub } from '../m4-s2/support.ts';
import { exitOf, repo, stdioCall, stdioSession, stdioTexts } from '../m4-s7/support.ts';

jest.setTimeout(120_000);

type Load = (env: NodeJS.ProcessEnv, secretsDir?: string) => Record<string, unknown>;
const loadConfig = async (): Promise<Load> => ((await import(join(repo, 'packages', 'headless', 'src', 'config.ts'))) as { loadConfig: Load }).loadConfig;
const loadStdioConfig = async (): Promise<Load> => ((await import(join(repo, 'packages', 'mcp', 'src', 'stdioConfig.ts'))) as { loadStdioConfig: Load }).loadStdioConfig;

const read = (pkg: string): string => readFileSync(join(repo, 'packages', pkg, 'README.md'), 'utf8');
const section = (text: string, title: string): string => {
	const start = text.indexOf(`\n## ${title}`);
	if (start < 0) throw new Error(`README has no "## ${title}" section`);
	const rest = text.slice(start + title.length + 4);
	const end = rest.search(/\n## /);
	return (end < 0 ? rest : rest.slice(0, end)).replace(/\s+/g, ' ');
};

const accepted = [undefined, '', 'false', 'true'];
const refused = ['True', '1', 'yes', 'on', 'true ', 'nstbadvalue'];
const flagOutcomes = (load: Load, base: NodeJS.ProcessEnv, variable: string, key: string, dir?: string): Record<string, unknown> => ({
	accepted: accepted.map(raw => ({ raw: raw ?? '(unset)', value: load({ ...base, ...(raw === undefined ? {} : { [variable]: raw }) }, dir)[key] })),
	refused: refused.map(raw => {
		try {
			load({ ...base, [variable]: raw }, dir);
			return { raw, refused: false };
		} catch (error) {
			const message = error instanceof Error ? error.message : String(error);
			return { raw, refused: true, names: message.includes(variable), echoes: message.includes('nstbadvalue') };
		}
	}),
});
const wantFlag = {
	accepted: [{ raw: '(unset)', value: false }, { raw: '', value: false }, { raw: 'false', value: false }, { raw: 'true', value: true }],
	refused: refused.map(raw => ({ raw, refused: true, names: true, echoes: false })),
};

const folder = 'f4000000000000000000000000000077';
const tag = 'b4000000000000000000000000000077';
const stdioBase = { NOTESTEAD_DATA_API_URL: 'http://127.0.0.1:41184', NOTESTEAD_DATA_API_TOKEN: 'a1b2c3d4e5f60718293a4b5c6d7e8f90' };

describe('M4-S4 MCP_ALLOW_PERMANENT_DELETE, NOTESTEAD_ALLOW_PERMANENT_DELETE, stdio and the docs', () => {
	let dir = '';
	let stub: Stub | undefined;
	beforeEach(() => {
		dir = mkdtempSync(join(tmpdir(), 'm4s4-config-'));
		writeFileSync(join(dir, 'joplin_password'), 'pw\n');
		writeFileSync(join(dir, 'mcp_token'), `${'a'.repeat(40)}\n`);
	});
	afterEach(async () => {
		rmSync(dir, { recursive: true, force: true });
		await stub?.close();
		stub = undefined;
	});
	const base = { JOPLIN_SERVER_URL: 'http://web:8089/joplin-server', JOPLIN_USERNAME: 'user@example.com' };
	const seed = (s: Stub): void => {
		s.folders.set(folder, { id: folder, title: 'st4 notebook', parent_id: '', encryption_applied: 0 });
		s.tags.set(tag, { id: tag, title: 'st4 tag', encryption_applied: 0 });
	};

	test('pf01 MCP_ALLOW_PERMANENT_DELETE: unset, empty, false → off; true → on; anything else refuses naming the variable, not the value', async () => {
		expect(flagOutcomes(await loadConfig(), base, 'MCP_ALLOW_PERMANENT_DELETE', 'mcpAllowPermanentDelete', dir)).toEqual(wantFlag);
	});

	test('pf02 the supervisor passes allowPermanentDelete to createMcpServer from mcpAllowPermanentDelete', () => {
		const text = readFileSync(join(repo, 'packages', 'headless', 'src', 'supervisor.ts'), 'utf8');
		const at = text.indexOf('createMcpServer(');
		expect(at).toBeGreaterThan(-1);
		expect(/allowPermanentDelete:\s*config\.mcpAllowPermanentDelete/.test(text.slice(at, at + 1500))).toBe(true);
	});

	test('pf03 stdio: NOTESTEAD_ALLOW_PERMANENT_DELETE with the same values, the bin exits 64 on a bad one; NEG MCP_ALLOW_PERMANENT_DELETE alone is not read', async () => {
		const load = await loadStdioConfig();
		const exit = await exitOf({ ...stdioBase, NOTESTEAD_ALLOW_PERMANENT_DELETE: 'nstbadvalue' });
		expect({
			flag: flagOutcomes(load, stdioBase, 'NOTESTEAD_ALLOW_PERMANENT_DELETE', 'allowPermanentDelete'),
			mcpVariableIgnored: load({ ...stdioBase, MCP_ALLOW_PERMANENT_DELETE: 'true' }).allowPermanentDelete,
			bin: { code: exit.code, names: exit.stderr.includes('NOTESTEAD_ALLOW_PERMANENT_DELETE'), echoes: exit.stderr.includes('nstbadvalue') },
		}).toEqual({ flag: wantFlag, mcpVariableIgnored: false, bin: { code: 64, names: true, echoes: false } });
	});

	test('st-s4a over stdio the S4 tools are served from REST: rename_notebook and list_all_tags work; nothing reaches /mcp', async () => {
		stub = await startStub({ upstream: 'up' });
		seed(stub);
		const [list, renamed, tags] = await stdioSession(stub, [{ method: 'tools/list' }, stdioCall('rename_notebook', { notebook_id: folder, title: 'st4 renamed' }), stdioCall('list_all_tags')]);
		const names = ((list?.result as { tools?: { name: string }[] } | undefined)?.tools ?? []).map(t => t.name);
		expect({
			listed: folderTagToolNames.filter(n => names.includes(n)), renamed: renamed?.result?.isError === true, title: stub.folders.get(folder)?.title,
			tags: stdioTexts(tags).includes(tag), mcp: stub.requests.filter(r => r.path === '/mcp').length,
		}).toEqual({ listed: folderTagToolNames, renamed: false, title: 'st4 renamed', tags: true, mcp: 0 });
	});

	const deletes = async (env: Record<string, string>): Promise<Record<string, unknown>> => {
		stub = await startStub({ upstream: 'up' });
		seed(stub);
		const [t, n] = await stdioSession(stub, [stdioCall('delete_tag', { tag_id: tag }), stdioCall('delete_notebook', { notebook_id: folder, permanent: true })], env);
		const out = {
			tag: { isError: t?.result?.isError === true, text: stdioTexts(t) }, folderDelete: { isError: n?.result?.isError === true, text: stdioTexts(n) },
			writes: stub.requests.filter(r => r.method !== 'GET').map(r => `${r.method} ${r.path.replace(/[0-9a-f]{32}/g, ':id')}${r.query.permanent ? `?permanent=${r.query.permanent}` : ''}`),
		};
		await stub.close();
		stub = undefined;
		return out;
	};

	test('st-s4b over stdio delete_tag and a permanent delete_notebook are refused without NOTESTEAD_ALLOW_PERMANENT_DELETE; NEG MCP_* alone changes nothing', async () => {
		const off = { tag: { isError: true, text: tagDeleteOffText }, folderDelete: { isError: true, text: notebookPermanentOffText }, writes: [] };
		expect({
			unset: await deletes({}),
			mcpOnly: await deletes({ MCP_ALLOW_PERMANENT_DELETE: 'true' }),
			on: await deletes({ NOTESTEAD_ALLOW_PERMANENT_DELETE: 'true' }),
		}).toEqual({
			unset: off, mcpOnly: off,
			on: { tag: { isError: false, text: expect.any(String) }, folderDelete: { isError: false, text: expect.any(String) }, writes: ['DELETE /tags/:id', 'DELETE /folders/:id?permanent=1'] },
		});
	});

	test('doc-s4a mcp README: §Tools names the seven tools, MCP_ALLOW_PERMANENT_DELETE and list_tags vs list_all_tags; §stdio names NOTESTEAD_ALLOW_PERMANENT_DELETE', () => {
		const readme = read('mcp');
		const tools = section(readme, 'Tools');
		expect({
			tools: folderTagToolNames.filter(n => !tools.includes(n)),
			flag: tools.includes('MCP_ALLOW_PERMANENT_DELETE'),
			bothListings: tools.includes('list_tags') && tools.includes('list_all_tags'),
			stdioFlag: section(readme, 'stdio').includes('NOTESTEAD_ALLOW_PERMANENT_DELETE'),
		}).toEqual({ tools: [], flag: true, bothListings: true, stdioFlag: true });
	});

	test('doc-s4b headless README §Run has one MCP_ALLOW_PERMANENT_DELETE row with the default false', () => {
		const rows = read('headless').split('\n').filter(l => l.startsWith('|') && l.includes('`MCP_ALLOW_PERMANENT_DELETE`'));
		expect({ rows: rows.length, default: rows.some(r => /`false`/.test(r)), inRun: section(read('headless'), 'Run').includes('MCP_ALLOW_PERMANENT_DELETE') })
			.toEqual({ rows: 1, default: true, inRun: true });
	});
});
