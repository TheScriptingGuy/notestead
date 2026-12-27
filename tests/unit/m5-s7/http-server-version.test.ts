// M5-S7 carry-over C-S7-1 (docs/test-plans/M5-S7.md; ADR-0006 R-M5-S7 §7 and §12): the HTTP MCP server the headless supervisor
// mounts at /mcp reports `serverInfo.version` equal to notestead-mcp's package.json `version`, not a constant, so the image and the
// npm package report the same lockstep version from the second release on. The real supervisor (runSupervisor) under the M3-S6
// harness (tests/unit/m3-s6/support.ts: the scripted CLI, a stub Data API, real HTTP to the health port), as mo01 runs it.
// Seam W8 (the plan's §Seams): SupervisorOptions.mcpPackageJsonPath, the package.json whose `version` the supervisor reads once at
// start; by default notestead-mcp's own (the supervisor resolves it; the SE picks how, R-M5-S7 §12).
//   ht-sv01 by default, initialize through the supervisor's /mcp answers serverInfo.version equal to packages/mcp/package.json's
//           version (read by this test from the file, not from the product).
//   ht-sv02 control (a rewritten version): with mcpPackageJsonPath pointing at a copy whose version is 9.8.7-htsv.2, initialize
//           answers 9.8.7-htsv.2. A constant, or a version read from anywhere else, fails this row.
import { afterEach, describe, expect, jest, test } from '@jest/globals';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { findRepoRoot } from '../../support/repoRoot.ts';
import { bootServing, call, makeGatewayHarness } from '../m3-s6/support.ts';
import type { GatewayBoot, GwResponse } from '../m3-s6/support.ts';
import { initializeParams, mcpHeaders, newToken, rpc, rpcResult } from '../m4-s1a/support.ts';

jest.setTimeout(120_000);

const g = makeGatewayHarness('m5s7-htsv');
const manifestVersion = (JSON.parse(readFileSync(join(findRepoRoot(), 'packages', 'mcp', 'package.json'), 'utf8')) as { version: string }).version;
const rewritten = '9.8.7-htsv.2';

const initialize = async (b: GatewayBoot, token: string): Promise<GwResponse> =>
	call(b.ctx, { method: 'POST', path: '/mcp', headers: mcpHeaders(token), body: rpc('initialize', initializeParams) });

const serverVersion = (r: GwResponse): unknown => {
	if (r.status !== 200) throw new Error(`initialize through the supervisor's /mcp answered HTTP ${r.status}: ${r.text.slice(0, 300)}`);
	return (rpcResult(r).serverInfo as { version?: unknown } | undefined)?.version;
};

describe('M5-S7 C-S7-1: the supervisor\'s HTTP MCP reports notestead-mcp\'s package.json version (unit)', () => {
	const dirs: string[] = [];
	afterEach(async () => {
		await g.cleanup();
		for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
	});

	test('ht-sv01 by default, serverInfo.version equals packages/mcp/package.json\'s version', async () => {
		const token = newToken();
		const b = await bootServing(g, { secrets: { mcp_token: `${token}\n` } });
		const version = serverVersion(await initialize(b, token));
		if (version === '0.1.0' && manifestVersion !== '0.1.0') throw new Error('Missing feature (C-S7-1, R-M5-S7 §12): the supervisor\'s /mcp still reports the constant 0.1.0, not notestead-mcp\'s package.json version');
		expect(version).toBe(manifestVersion);
	});

	test('ht-sv02 control: a package.json with a rewritten version (W8 mcpPackageJsonPath) is what initialize reports', async () => {
		const dir = mkdtempSync(join(tmpdir(), 'm5s7-htsv-'));
		dirs.push(dir);
		const path = join(dir, 'package.json');
		writeFileSync(path, `${JSON.stringify({ name: 'notestead-mcp', version: rewritten, type: 'module' }, null, 2)}\n`);
		const token = newToken();
		const b = await bootServing(g, { secrets: { mcp_token: `${token}\n` }, options: { mcpPackageJsonPath: path } });
		const version = serverVersion(await initialize(b, token));
		if (version !== rewritten) throw new Error(`Missing feature (C-S7-1, seam W8): with mcpPackageJsonPath set to a package.json whose version is ${rewritten}, the supervisor's /mcp reported ${JSON.stringify(version)}`);
		expect(version).toBe(rewritten);
	});
});
