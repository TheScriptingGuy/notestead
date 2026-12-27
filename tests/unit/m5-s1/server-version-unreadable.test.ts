// C-S7-4 (M5-S7's observation O1; docs/test-plans/M5-S1.md Q7): when the supervisor cannot read notestead-mcp's package.json
// (seam W8 `mcpPackageJsonPath`, R-M5-S7 §12), today it silently keeps the constant serverInfo.version. Provisional assumption,
// until the architect/SE rule (log versus exit 64): it says so in exactly one start line that names the path and the word
// "version", keeps serving /mcp, and logs no secret. If the ruling is exit 64, these rows change to that.
// The real supervisor under the M3-S6 harness, as ht-sv01/ht-sv02 (tests/unit/m5-s7/http-server-version.test.ts).
//   ht-sv03  a path that does not exist: one start line names it and says the version could not be read; initialize still 200.
//   ht-sv04  a package.json without a string `version` (and one that is not JSON): the same.
//   ht-sv05  control: a readable package.json logs no such warning.
import { afterEach, describe, expect, jest, test } from '@jest/globals';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { bootServing, call, makeGatewayHarness } from '../m3-s6/support.ts';
import type { GatewayBoot } from '../m3-s6/support.ts';
import { initializeParams, mcpHeaders, newToken, rpc } from '../m4-s1a/support.ts';

jest.setTimeout(120_000);

const g = makeGatewayHarness('m5s1-htsv');
const dirs: string[] = [];

const tempFile = (content: string): string => {
	const dir = mkdtempSync(join(tmpdir(), 'm5s1-htsv-'));
	dirs.push(dir);
	const path = join(dir, 'package.json');
	writeFileSync(path, content);
	return path;
};

// The warning: a line naming the path, the version, and that it could not be read. A healthy start may log the version it read
// (with the path); that is not a warning.
const versionLines = (b: GatewayBoot, path: string): string[] => b.ctx.lines.filter(l => l.includes(path) && /version/i.test(l) && /cannot|can't|could not|not read|unreadable|warning/i.test(l));

const boot = async (path: string): Promise<{ b: GatewayBoot; token: string; status: number }> => {
	const token = newToken();
	const b = await bootServing(g, { secrets: { mcp_token: `${token}\n` }, options: { mcpPackageJsonPath: path } });
	const r = await call(b.ctx, { method: 'POST', path: '/mcp', headers: mcpHeaders(token), body: rpc('initialize', initializeParams) });
	return { b, token, status: r.status };
};

describe('C-S7-4: an unreadable notestead-mcp package.json is said once, and /mcp keeps serving (unit; provisional, Q7)', () => {
	afterEach(async () => {
		await g.cleanup();
		for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
	});

	test('ht-sv03 a missing package.json: one start line names the path; initialize still answers 200', async () => {
		const path = join(tmpdir(), `nst-m5s1-no-such-dir-${process.pid}`, 'package.json');
		const { b, token, status } = await boot(path);
		const lines = versionLines(b, path);
		expect({ status, lines: lines.length, exits: b.ctx.exits.length, leaksToken: b.ctx.lines.some(l => l.includes(token)) }).toEqual({ status: 200, lines: 1, exits: 0, leaksToken: false });
	});

	test.each([
		['no version field', '{"name":"notestead-mcp"}\n'],
		['a number for version', '{"name":"notestead-mcp","version":1}\n'],
		['not JSON', 'not json\n'],
	])('ht-sv04 a package.json with %s: one start line names the path; initialize still answers 200', async (_what, content) => {
		const path = tempFile(content);
		const { b, status } = await boot(path);
		expect({ status, lines: versionLines(b, path).length, exits: b.ctx.exits.length }).toEqual({ status: 200, lines: 1, exits: 0 });
	});

	test('ht-sv05 control: a readable package.json logs no such warning', async () => {
		const path = tempFile('{"name":"notestead-mcp","version":"9.8.7-m5s1"}\n');
		const { b, status } = await boot(path);
		expect({ status, lines: versionLines(b, path) }).toEqual({ status: 200, lines: [] });
	});
});
