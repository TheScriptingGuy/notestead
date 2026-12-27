// C-S7-4 (M5-S7's observation O1), as ruled by ADR-0006 R-M5-S1 §7 (M5.md M5-AC2): when the supervisor cannot read a valid
// `version` from notestead-mcp's package.json (seam W8 `mcpPackageJsonPath`, R-M5-S7 §12), it exits 64 before any CLI start, the
// line naming the path. "Invalid": no file, not JSON, or a `version` that is not a non-empty string. There is no fallback version.
// The real supervisor under the M3-S6 harness (bootRefused for the refusals, as mo04/mo07; bootServing for the control). The
// MCP endpoint is on (an `mcp_token` secret) in every row but ht-sv06.
//   ht-sv03  NEG a path that does not exist: exit 64, no CLI start, runSupervisor returns no supervisor (no /mcp listener); a line
//            names the path; no line holds the mcp_token.
//   ht-sv04  NEG a package.json without `version`, with a number, with an empty string, and one that is not JSON: the same.
//   ht-sv05  control: a readable package.json serves; initialize reports exactly its version; no exit.
//   ht-sv06  control (R-M5-S1 addendum Q13): MCP off (no mcp_token), the same broken manifests (missing, not JSON): the supervisor
//            never reads it, starts, reaches serving and answers /healthz 200; no exit.
// ht-sv-c (tests/contract/m4-s1a/mcp-http.test.ts) is the image-level proof.
import { afterEach, describe, expect, jest, test } from '@jest/globals';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { bootServing, call, makeGatewayHarness } from '../m3-s6/support.ts';
import { initializeParams, mcpHeaders, newToken, rpc, rpcResult } from '../m4-s1a/support.ts';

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

const refused = async (path: string): Promise<Record<string, unknown>> => {
	const token = newToken();
	const r = await g.h.bootRefused({}, undefined, { mcp_token: `${token}\n` }, { mcpPackageJsonPath: path });
	return { exits: r.exits, cliStarts: r.cliStarts, returned: r.returned, namesPath: r.lines.some(l => l.includes(path)), leaksToken: r.lines.some(l => l.includes(token)) };
};
const expectedRefusal = { exits: [64], cliStarts: 0, returned: false, namesPath: true, leaksToken: false };

describe('C-S7-4 R-M5-S1 §7: an unreadable or invalid notestead-mcp package.json stops the supervisor (exit 64, no CLI) (unit)', () => {
	afterEach(async () => {
		await g.cleanup();
		for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
	});

	test('ht-sv03 NEG a missing package.json: exit 64 before any CLI start, the line naming the path', async () => {
		const path = join(tmpdir(), `nst-m5s1-no-such-dir-${process.pid}`, 'package.json');
		expect(await refused(path)).toEqual(expectedRefusal);
	});

	test.each([
		['no version field', '{"name":"notestead-mcp"}\n'],
		['a number for version', '{"name":"notestead-mcp","version":1}\n'],
		['an empty version', '{"name":"notestead-mcp","version":""}\n'],
		['not JSON', 'not json\n'],
	])('ht-sv04 NEG a package.json with %s: exit 64 before any CLI start, the line naming the path', async (_what, content) => {
		expect(await refused(tempFile(content))).toEqual(expectedRefusal);
	});

	test('ht-sv05 control: a readable package.json serves, and initialize reports its version', async () => {
		const path = tempFile('{"name":"notestead-mcp","version":"9.8.7-m5s1"}\n');
		const token = newToken();
		const b = await bootServing(g, { secrets: { mcp_token: `${token}\n` }, options: { mcpPackageJsonPath: path } });
		const r = await call(b.ctx, { method: 'POST', path: '/mcp', headers: mcpHeaders(token), body: rpc('initialize', initializeParams) });
		const version = r.status === 200 ? (rpcResult(r).serverInfo as { version?: unknown } | undefined)?.version : r.text.slice(0, 300);
		expect({ status: r.status, version, exits: b.ctx.exits.length }).toEqual({ status: 200, version: '9.8.7-m5s1', exits: 0 });
	});

	test.each([
		['missing', null],
		['not JSON', 'not json\n'],
	])('ht-sv06 control: with MCP off, a %s package.json is never read; the supervisor serves /healthz', async (_what, content) => {
		const path = content === null ? join(tmpdir(), `nst-m5s1-no-such-dir-${process.pid}`, 'package.json') : tempFile(content);
		const b = await bootServing(g, { options: { mcpPackageJsonPath: path } });
		const health = await b.ctx.healthz();
		expect({ state: b.ctx.state(), healthz: health.status, exits: b.ctx.exits.length }).toEqual({ state: 'serving', healthz: 200, exits: 0 });
	});
});
