// M4-S3's operator settings and documentation (docs/test-plans/M4-S3.md; ADR-0004 Decision 3 `create_todo`: "Without an offset it is
// resolved in MCP_TIMEZONE"; R-S7 §5's pattern: stdio has its own NOTESTEAD_ variable and ignores MCP_*).
//   (M4-S3-r1 M1) tz01 and tz03 refuse legacy abbreviations and links without `/` (EST, CET, PST, PST8PDT, MST, …) and accept UTC, GMT and
//   Area/Location names (the control), per QA's rule I10.
//   tz01 MCP_TIMEZONE (seam T3: loadConfig's mcpTimezone): an IANA zone the runtime knows is accepted, in its canonical spelling
//        (`europe/amsterdam` → `Europe/Amsterdam`); a name it doesn't know, an abbreviation that is no zone, and a value with spaces
//        refuse the start with a ConfigError naming MCP_TIMEZONE (the supervisor's exit 64). The default (unset, empty) is Q1, not here.
//   tz02 the supervisor hands it to the MCP server: packages/headless/src/supervisor.ts passes `timezone` in createMcpServer's config from
//        mcpTimezone (static; the contract rows ac5-* prove it end to end).
//   tz03 stdio (seam T4: loadStdioConfig's timezone) reads NOTESTEAD_TIMEZONE with the same rule; anything else is a StdioConfigError
//        naming NOTESTEAD_TIMEZONE, and the bin exits 64 before stdin is read. NEG: MCP_TIMEZONE set alone is not read by stdio (the
//        value stdio resolves with MCP_TIMEZONE=Asia/Tokyo only is the one it resolves with nothing set).
//   tz04 (R-S3 §1) the default: MCP_TIMEZONE unset or empty is the process's zone (Intl's resolved zone, which follows TZ): with
//        process.env.TZ=America/New_York, mcpTimezone is America/New_York, and stdio's timezone too. Control: MCP_TIMEZONE (and
//        NOTESTEAD_TIMEZONE) set wins. (A Kolkata row would read Asia/Calcutta: V8's ICU canonical name; no row depends on it.)
//   doc-s3a packages/mcp/README.md §Tools names create_todo, set_todo_due and set_todo_completed and MCP_TIMEZONE; §stdio names
//           NOTESTEAD_TIMEZONE.
//   doc-s3b packages/headless/README.md §Run has one MCP_TIMEZONE row.
import { afterEach, beforeEach, describe, expect, jest, test } from '@jest/globals';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { exitOf } from '../m4-s7/support.ts';
import { repo } from './support.ts';

jest.setTimeout(60_000);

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

// R-S3 §1 plus the lead's M4-S3-r1 M1 (QA's rule I10): a zone is accepted only when it names an Area/Location (contains `/`) or is exactly
// UTC or GMT in any case, and Intl knows it. Legacy abbreviations and links without `/` are refused even though Intl maps them: `EST` would
// be America/Panama (no DST), `CET` Europe/Brussels, `PST`/`PST8PDT` America/Los_Angeles, `MST` America/Phoenix.
const refusedZones = [
	'Mars/Olympus', 'CEST', 'Europe/Amsterdam ', ' UTC', 'Europe/Nstnowhere',
	'EST', 'CET', 'PST', 'PST8PDT', 'MST', 'EST5EDT', 'CST6CDT', 'MST7MDT', 'HST', 'EET', 'MET', 'WET', 'Japan', 'GB', 'Zulu', 'UCT', 'Universal',
];
// The control: these stay accepted, stored as Intl spells them.
const acceptedZones = ['UTC', 'GMT', 'utc', 'Etc/UTC', 'Europe/Amsterdam', 'europe/amsterdam', 'America/New_York', 'US/Eastern', 'Etc/GMT+5'];
const intlName = (z: string): string => new Intl.DateTimeFormat('en-US', { timeZone: z }).resolvedOptions().timeZone;
const outcomeOf = (load: Load, env: NodeJS.ProcessEnv, variable: string, key: string, dir?: string): Record<string, unknown> => {
	try {
		return { value: load(env, dir)[key] };
	} catch (error) {
		return { refused: true, names: (error instanceof Error ? error.message : String(error)).includes(variable) };
	}
};

describe('M4-S3 MCP_TIMEZONE, NOTESTEAD_TIMEZONE and the docs', () => {
	let dir = '';
	beforeEach(() => {
		dir = mkdtempSync(join(tmpdir(), 'm4s3-config-'));
		writeFileSync(join(dir, 'joplin_password'), 'pw\n');
		writeFileSync(join(dir, 'mcp_token'), `${'a'.repeat(40)}\n`);
	});
	afterEach(() => {
		rmSync(dir, { recursive: true, force: true });
	});
	const base = { JOPLIN_SERVER_URL: 'http://web:8089/joplin-server', JOPLIN_USERNAME: 'user@example.com' };
	const stdioBase = { NOTESTEAD_DATA_API_URL: 'http://127.0.0.1:41184', NOTESTEAD_DATA_API_TOKEN: 'a1b2c3d4e5f60718293a4b5c6d7e8f90' };

	test('tz01 MCP_TIMEZONE: known IANA zones accepted in canonical spelling; unknown names, abbreviations and padded values refused naming it', async () => {
		const load = await loadConfig();
		const of = (raw: string): Record<string, unknown> => outcomeOf(load, { ...base, MCP_TIMEZONE: raw }, 'MCP_TIMEZONE', 'mcpTimezone', dir);
		expect({
			accepted: acceptedZones.map(of),
			refused: refusedZones.map(of),
		}).toEqual({
			accepted: acceptedZones.map(z => ({ value: intlName(z) })),
			refused: refusedZones.map(() => ({ refused: true, names: true })),
		});
	});

	test('tz02 the supervisor passes timezone to createMcpServer from mcpTimezone', () => {
		const text = readFileSync(join(repo, 'packages', 'headless', 'src', 'supervisor.ts'), 'utf8');
		const at = text.indexOf('createMcpServer(');
		expect(at).toBeGreaterThan(-1);
		expect(/timezone:\s*config\.mcpTimezone/.test(text.slice(at, at + 1500))).toBe(true);
	});

	test('tz03 stdio: NOTESTEAD_TIMEZONE with the same rule, the bin exits 64 on a bad one; NEG MCP_TIMEZONE alone is not read', async () => {
		const load = await loadStdioConfig();
		const of = (env: NodeJS.ProcessEnv): Record<string, unknown> => outcomeOf(load, { ...stdioBase, ...env }, 'NOTESTEAD_TIMEZONE', 'timezone');
		const exit = await exitOf({ ...stdioBase, NOTESTEAD_TIMEZONE: 'Mars/Olympus' });
		expect({
			accepted: acceptedZones.map(z => of({ NOTESTEAD_TIMEZONE: z })),
			refused: refusedZones.map(z => of({ NOTESTEAD_TIMEZONE: z })),
			mcpVariableIgnored: JSON.stringify(of({ MCP_TIMEZONE: 'Asia/Tokyo' })) === JSON.stringify(of({})),
			bin: { code: exit.code, names: exit.stderr.includes('NOTESTEAD_TIMEZONE') },
		}).toEqual({
			accepted: acceptedZones.map(z => ({ value: intlName(z) })),
			refused: refusedZones.map(() => ({ refused: true, names: true })),
			mcpVariableIgnored: true,
			bin: { code: 64, names: true },
		});
		// The NEG is only meaningful if stdio's own value is a zone (not Asia/Tokyo by accident).
		expect(of({}).value).not.toBe('Asia/Tokyo');
	});

	test('tz04 (R-S3 §1) unset or empty means the process\'s zone (TZ); the variable set wins; the same for stdio', async () => {
		const load = await loadConfig();
		const loadStdio = await loadStdioConfig();
		const before = process.env.TZ;
		process.env.TZ = 'America/New_York';
		try {
			const sup = (env: NodeJS.ProcessEnv): unknown => load({ ...base, ...env }, dir).mcpTimezone;
			const std = (env: NodeJS.ProcessEnv): unknown => loadStdio({ ...stdioBase, ...env }).timezone;
			expect({
				supervisor: { unset: sup({}), empty: sup({ MCP_TIMEZONE: '' }), set: sup({ MCP_TIMEZONE: 'Europe/Amsterdam' }) },
				stdio: { unset: std({}), empty: std({ NOTESTEAD_TIMEZONE: '' }), set: std({ NOTESTEAD_TIMEZONE: 'Europe/Amsterdam' }) },
			}).toEqual({
				supervisor: { unset: 'America/New_York', empty: 'America/New_York', set: 'Europe/Amsterdam' },
				stdio: { unset: 'America/New_York', empty: 'America/New_York', set: 'Europe/Amsterdam' },
			});
		} finally {
			if (before === undefined) delete process.env.TZ;
			else process.env.TZ = before;
		}
	});

	test('doc-s3a mcp README: §Tools names the three to-do tools and MCP_TIMEZONE; §stdio names NOTESTEAD_TIMEZONE', () => {
		const readme = read('mcp');
		const tools = section(readme, 'Tools');
		const stdio = section(readme, 'stdio');
		expect({
			tools: ['create_todo', 'set_todo_due', 'set_todo_completed'].map(n => tools.includes(n)),
			zone: tools.includes('MCP_TIMEZONE'),
			stdioZone: stdio.includes('NOTESTEAD_TIMEZONE'),
		}).toEqual({ tools: [true, true, true], zone: true, stdioZone: true });
	});

	test('doc-s3b headless README §Run has one MCP_TIMEZONE row', () => {
		const rows = read('headless').split('\n').filter(l => l.startsWith('|') && l.includes('`MCP_TIMEZONE`'));
		expect({ rows: rows.length, inRun: section(read('headless'), 'Run').includes('MCP_TIMEZONE') }).toEqual({ rows: 1, inRun: true });
	});
});
