// M4-S7's operator setting and documentation (docs/test-plans/M4-S7.md; ADR-0008; O20 = B; ADR-0004 R-S2 §6, the release gate S7 lifts).
//   cf01 MCP_ALLOW_REMOTE_LINKS (seam Z4: loadConfig's mcpAllowRemoteLinks) takes ADR-0003 A14 §2's flag values: unset, empty and
//        `false` are off, `true` is on; anything else refuses the start with a ConfigError naming the variable and never the value.
//   cf02 the supervisor hands it to the MCP server: packages/headless/src/supervisor.ts passes `allowRemoteLinks` in createMcpServer's
//        config from mcpAllowRemoteLinks (static; the contract row ac7-flag proves it end to end).
//   doc-s7a packages/mcp/README.md no longer says "Not yet checked (M4-S7)" (R-S2 §6: the gate's README line goes when S7 lands); §Tools
//           states the body rule: `:/` resources, `#` anchors and https links are allowed, images and embeds load only with
//           MCP_ALLOW_REMOTE_LINKS, and file:, data:, http: and javascript: are refused with the target named.
//   doc-s7b packages/headless/README.md §Run has one MCP_ALLOW_REMOTE_LINKS row naming its default `false`.
import { afterEach, beforeEach, describe, expect, test } from '@jest/globals';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { repo } from './support.ts';

type LoadConfig = (env: NodeJS.ProcessEnv, secretsDir?: string) => Record<string, unknown>;
const loadConfig = async (): Promise<LoadConfig> => ((await import(join(repo, 'packages', 'headless', 'src', 'config.ts'))) as { loadConfig: LoadConfig }).loadConfig;

const read = (pkg: string): string => readFileSync(join(repo, 'packages', pkg, 'README.md'), 'utf8');
const section = (text: string, title: string): string => {
	const start = text.indexOf(`\n## ${title}\n`);
	if (start < 0) throw new Error(`README has no "## ${title}" section`);
	const rest = text.slice(start + title.length + 5);
	const end = rest.search(/\n## /);
	return (end < 0 ? rest : rest.slice(0, end)).replace(/\s+/g, ' ');
};

describe('M4-S7 MCP_ALLOW_REMOTE_LINKS and the docs', () => {
	let dir = '';
	beforeEach(() => {
		dir = mkdtempSync(join(tmpdir(), 'm4s7-config-'));
		writeFileSync(join(dir, 'joplin_password'), 'pw\n');
		writeFileSync(join(dir, 'mcp_token'), `${'a'.repeat(40)}\n`);
	});
	afterEach(() => {
		rmSync(dir, { recursive: true, force: true });
	});
	const base = { JOPLIN_SERVER_URL: 'http://web:8089/joplin-server', JOPLIN_USERNAME: 'user@example.com' };

	test('cf01 MCP_ALLOW_REMOTE_LINKS: unset, empty, false → off; true → on; anything else refuses naming the variable, not the value', async () => {
		const load = await loadConfig();
		const value = (raw: string | undefined): unknown => load({ ...base, ...(raw === undefined ? {} : { MCP_ALLOW_REMOTE_LINKS: raw }) }, dir).mcpAllowRemoteLinks;
		const accepted = [undefined, '', 'false', 'true'].map(raw => ({ raw: raw ?? '(unset)', value: value(raw) }));
		const refused = ['True', '1', 'yes', 'on', 'true ', 'nstbadvalue'].map(raw => {
			try {
				load({ ...base, MCP_ALLOW_REMOTE_LINKS: raw }, dir);
				return { raw, refused: false };
			} catch (error) {
				const message = error instanceof Error ? error.message : String(error);
				return { raw, refused: true, names: message.includes('MCP_ALLOW_REMOTE_LINKS'), echoes: message.includes('nstbadvalue') };
			}
		});
		expect({ accepted, refused }).toEqual({
			accepted: [{ raw: '(unset)', value: false }, { raw: '', value: false }, { raw: 'false', value: false }, { raw: 'true', value: true }],
			refused: ['True', '1', 'yes', 'on', 'true ', 'nstbadvalue'].map(raw => ({ raw, refused: true, names: true, echoes: false })),
		});
	});

	test('cf02 the supervisor passes allowRemoteLinks to createMcpServer from mcpAllowRemoteLinks', () => {
		const text = readFileSync(join(repo, 'packages', 'headless', 'src', 'supervisor.ts'), 'utf8');
		const call = text.slice(text.indexOf('createMcpServer('), text.indexOf('createMcpServer(') + 1200);
		expect(/allowRemoteLinks:\s*config\.mcpAllowRemoteLinks/.test(call)).toBe(true);
	});

	test('doc-s7a mcp README: the "Not yet checked (M4-S7)" gate line is gone; §Tools states the body rule and names MCP_ALLOW_REMOTE_LINKS', () => {
		const readme = read('mcp');
		const tools = section(readme, 'Tools');
		expect({
			gateLine: /Not yet checked \(M4-S7\)/.test(readme),
			flag: tools.includes('MCP_ALLOW_REMOTE_LINKS'),
			resource: tools.includes(':/'),
			https: /https:/.test(tools),
			refused: ['file:', 'data:', 'http:', 'javascript:'].every(s => tools.includes(s)),
		}).toEqual({ gateLine: false, flag: true, resource: true, https: true, refused: true });
	});

	test('doc-s7b headless README §Run has one MCP_ALLOW_REMOTE_LINKS row with the default false', () => {
		const rows = read('headless').split('\n').filter(l => l.startsWith('|') && l.includes('`MCP_ALLOW_REMOTE_LINKS`'));
		expect({ rows: rows.length, default: rows.some(r => /`false`/.test(r)), inRun: section(read('headless'), 'Run').includes('MCP_ALLOW_REMOTE_LINKS') })
			.toEqual({ rows: 1, default: true, inRun: true });
	});
});
