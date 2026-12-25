// M4-S5's operator setting, its stdio twin and the docs (docs/test-plans/M4-S5.md; ADR-0004 R-M4 §6 and L35: MCP_MAX_ATTACHMENT_BYTES, default and
// maximum 7 340 032 decoded bytes; R-S6 §7's digits-only rule for whole-number settings; R-S7 §5's pattern: stdio has its own NOTESTEAD_ variable
// and ignores MCP_*).
//   mx01 MCP_MAX_ATTACHMENT_BYTES (seam A2: loadConfig's mcpMaxAttachmentBytes): unset → 7340032; 1 and 7340032 are taken as given; 0, 7340033,
//        1e6, 7MiB, empty, a leading space, a sign, a fraction or a marker value refuse the start with a ConfigError naming the variable, never
//        the value.
//   mx02 the supervisor passes it to the MCP server: packages/headless/src/supervisor.ts gives createMcpServer's config `maxAttachmentBytes`
//        from mcpMaxAttachmentBytes (static; contract ac12-cap-P proves the default end to end).
//   mx03 stdio (seam A3: loadStdioConfig's maxAttachmentBytes) reads NOTESTEAD_MAX_ATTACHMENT_BYTES with the same rules, and the bin exits 64 on a
//        bad value without echoing it. NEG: MCP_MAX_ATTACHMENT_BYTES alone is not read by stdio (the default stays).
//   st-s5a over stdio the five S5 tools are listed and served from REST: attach_file reaches POST /resources (multipart) and PUT /notes/:id,
//          list_trash and list_conflicts answer; nothing reaches /mcp.
//   st-s5b over stdio NOTESTEAD_MAX_ATTACHMENT_BYTES=4 refuses 5 bytes with I4's text and sends nothing; NEG: MCP_MAX_ATTACHMENT_BYTES=4 alone
//          leaves 5 bytes accepted.
//   doc-s5a packages/mcp/README.md §Tools names the five tools, MCP_MAX_ATTACHMENT_BYTES with 7 MiB (7340032), and says restoring a revision is
//           not supported; §stdio names NOTESTEAD_MAX_ATTACHMENT_BYTES.
//   doc-s5b packages/headless/README.md §Run has one MCP_MAX_ATTACHMENT_BYTES row with the default 7340032.
import { afterEach, beforeEach, describe, expect, jest, test } from '@jest/globals';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { attachTooLargeText, attachmentCap, attachmentCapRefused, b64, revisionRestoreUnsupported, s5ToolNames } from '../../support/m4s5Tools.ts';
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

const capOutcomes = (load: Load, base: NodeJS.ProcessEnv, variable: string, key: string, dir?: string): Record<string, unknown> => ({
	unset: load(base, dir)[key],
	accepted: ['1', '7340032', '1048576'].map(raw => load({ ...base, [variable]: raw }, dir)[key]),
	refused: attachmentCapRefused.map(raw => {
		try {
			load({ ...base, [variable]: raw }, dir);
			return { raw, refused: false };
		} catch (error) {
			const message = error instanceof Error ? error.message : String(error);
			return { raw, refused: true, names: message.includes(variable), echoes: message.includes('nstbadvalue') };
		}
	}),
});
const wantCap = {
	unset: attachmentCap.defaultBytes,
	accepted: [1, 7_340_032, 1_048_576],
	refused: attachmentCapRefused.map(raw => ({ raw, refused: true, names: true, echoes: false })),
};

const note = 'a5000000000000000000000000000077';
const stdioBase = { NOTESTEAD_DATA_API_URL: 'http://127.0.0.1:41184', NOTESTEAD_DATA_API_TOKEN: 'a1b2c3d4e5f60718293a4b5c6d7e8f90' };

describe('M4-S5 MCP_MAX_ATTACHMENT_BYTES, NOTESTEAD_MAX_ATTACHMENT_BYTES, stdio and the docs', () => {
	let dir = '';
	let stub: Stub | undefined;
	beforeEach(() => {
		dir = mkdtempSync(join(tmpdir(), 'm4s5-config-'));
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
		s.notes.set(note, { id: note, title: 'st5 note', body: 'st5', parent_id: '', encryption_applied: 0, is_conflict: 0, deleted_time: 0 });
	};

	test('mx01 MCP_MAX_ATTACHMENT_BYTES: unset → 7340032; 1..7340032 as given; anything else refuses naming the variable, not the value', async () => {
		expect(capOutcomes(await loadConfig(), base, 'MCP_MAX_ATTACHMENT_BYTES', 'mcpMaxAttachmentBytes', dir)).toEqual(wantCap);
	});

	test('mx02 the supervisor passes maxAttachmentBytes to createMcpServer from mcpMaxAttachmentBytes', () => {
		const text = readFileSync(join(repo, 'packages', 'headless', 'src', 'supervisor.ts'), 'utf8');
		const at = text.indexOf('createMcpServer(');
		expect(at).toBeGreaterThan(-1);
		expect(/maxAttachmentBytes:\s*config\.mcpMaxAttachmentBytes/.test(text.slice(at, at + 1500))).toBe(true);
	});

	test('mx03 stdio: NOTESTEAD_MAX_ATTACHMENT_BYTES with the same rules, the bin exits 64 on a bad one; NEG MCP_MAX_ATTACHMENT_BYTES alone is not read', async () => {
		const load = await loadStdioConfig();
		const exit = await exitOf({ ...stdioBase, NOTESTEAD_MAX_ATTACHMENT_BYTES: 'nstbadvalue' });
		expect({
			cap: capOutcomes(load, stdioBase, 'NOTESTEAD_MAX_ATTACHMENT_BYTES', 'maxAttachmentBytes'),
			mcpVariableIgnored: load({ ...stdioBase, MCP_MAX_ATTACHMENT_BYTES: '4' }).maxAttachmentBytes,
			bin: { code: exit.code, names: exit.stderr.includes('NOTESTEAD_MAX_ATTACHMENT_BYTES'), echoes: exit.stderr.includes('nstbadvalue') },
		}).toEqual({ cap: wantCap, mcpVariableIgnored: attachmentCap.defaultBytes, bin: { code: 64, names: true, echoes: false } });
	});

	test('st-s5a over stdio the S5 tools are listed and served from REST; attach_file reaches POST /resources and PUT /notes/:id; nothing to /mcp', async () => {
		stub = await startStub({ upstream: 'up', upstreamFilters: true });
		seed(stub);
		const [list, attached, trash, conflicts] = await stdioSession(stub, [
			{ method: 'tools/list' },
			stdioCall('attach_file', { note_id: note, filename: 'st5.png', mime: 'image/png', content_base64: b64(Buffer.from('st-s5a')) }),
			stdioCall('list_trash'),
			stdioCall('list_conflicts'),
		]);
		const names = ((list?.result as { tools?: { name: string }[] } | undefined)?.tools ?? []).map(t => t.name);
		expect({
			listed: s5ToolNames.filter(n => names.includes(n)),
			attached: attached?.result?.isError === true,
			writes: stub.requests.filter(r => r.method !== 'GET').map(r => `${r.method} ${r.path.replace(/[0-9a-f]{32}/g, ':id')}`),
			file: [...stub.files.values()].map(b => b.toString('utf8')),
			body: /^st5\n\n!\[st5\.png\]\(:\/[0-9a-f]{32}\)$/.test(String(stub.notes.get(note)?.body)),
			lists: [trash?.result?.isError === true, conflicts?.result?.isError === true, stdioTexts(trash).includes('next_cursor'), stdioTexts(conflicts).includes('next_cursor')],
			mcp: stub.requests.filter(r => r.path === '/mcp').length,
		}).toEqual({ listed: s5ToolNames, attached: false, writes: ['POST /resources', 'PUT /notes/:id'], file: ['st-s5a'], body: true, lists: [false, false, true, true], mcp: 0 });
	});

	const attachOver = async (env: Record<string, string>): Promise<Record<string, unknown>> => {
		stub = await startStub({ upstream: 'up', upstreamFilters: true });
		seed(stub);
		const [a] = await stdioSession(stub, [stdioCall('attach_file', { note_id: note, filename: 'cap.bin', mime: 'application/octet-stream', content_base64: b64(Buffer.from('12345')) })], env);
		const out = { isError: a?.result?.isError === true, text: stdioTexts(a), writes: stub.requests.filter(r => r.method !== 'GET').length };
		await stub.close();
		stub = undefined;
		return out;
	};

	test('st-s5b over stdio NOTESTEAD_MAX_ATTACHMENT_BYTES=4 refuses 5 bytes, nothing sent; NEG MCP_MAX_ATTACHMENT_BYTES=4 alone changes nothing', async () => {
		const mcpOnly = await attachOver({ MCP_MAX_ATTACHMENT_BYTES: '4' });
		expect({ capped: await attachOver({ NOTESTEAD_MAX_ATTACHMENT_BYTES: '4' }), mcpOnly: { isError: mcpOnly.isError, writes: mcpOnly.writes } }).toEqual({
			capped: { isError: true, text: attachTooLargeText(5, 4), writes: 0 },
			mcpOnly: { isError: false, writes: 2 },
		});
	});

	test('doc-s5a mcp README: §Tools names the five tools, MCP_MAX_ATTACHMENT_BYTES and 7 MiB, and that a revision can\'t be restored; §stdio names the stdio variable', () => {
		const readme = read('mcp');
		const tools = section(readme, 'Tools');
		expect({
			tools: s5ToolNames.filter(n => !tools.includes(n)),
			cap: tools.includes('MCP_MAX_ATTACHMENT_BYTES') && (tools.includes('7 MiB') || tools.includes('7340032') || tools.includes('7 340 032')),
			revisions: revisionRestoreUnsupported.test(tools),
			stdioCap: section(readme, 'stdio').includes('NOTESTEAD_MAX_ATTACHMENT_BYTES'),
		}).toEqual({ tools: [], cap: true, revisions: true, stdioCap: true });
	});

	test('doc-s5b headless README §Run has one MCP_MAX_ATTACHMENT_BYTES row with the default 7340032', () => {
		const rows = read('headless').split('\n').filter(l => l.startsWith('|') && l.includes('`MCP_MAX_ATTACHMENT_BYTES`'));
		expect({ rows: rows.length, default: rows.some(r => /`7340032`/.test(r)), inRun: section(read('headless'), 'Run').includes('MCP_MAX_ATTACHMENT_BYTES') })
			.toEqual({ rows: 1, default: true, inRun: true });
	});
});
