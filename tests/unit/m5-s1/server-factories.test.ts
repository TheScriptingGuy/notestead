// ADR-0006 R-M5-S1 §7 (M5.md M5-AC2; C-S7-4): no fallback version exists anywhere. `createSdkServer` (`version`) and
// `createMcpServer` (`serverVersion`) require it: leaving it out is a type error, and an empty one throws when the server is made.
//   sf01  NEG createSdkServer with version '' throws. Control: version '9.9.9' makes a server.
//   sf02  NEG createMcpServer with serverVersion '' throws at creation, not at the first request. Control: '9.9.9' makes a handle.
//   sf03  the constant is gone: packages/mcp/src/sdkServer.ts exports no `serverVersion`, and no non-test source of packages/mcp
//         (src, bin) holds the literal 0.1.0.
//   sf04  type level: tsc on tests/fixtures/m5-s1 (both factories called without a version under @ts-expect-error, and with one)
//         exits 0. Today it reports TS2578 (the directive is unused: the option is optional).
import { describe, expect, jest, test } from '@jest/globals';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { shippedSources } from '../../support/importGuard.ts';
import { findRepoRoot } from '../../support/repoRoot.ts';

jest.setTimeout(180_000);

const root = findRepoRoot();
const mcpDir = join(root, 'packages', 'mcp');

type Factory = (options: Record<string, unknown>) => unknown;
const load = async (file: string): Promise<Record<string, unknown>> => (await import(join(mcpDir, 'src', file))) as Record<string, unknown>;
const dataApi = async (): Promise<never> => {
	throw new Error('M5-S1 sf: the Data API is never called');
};
const log = (): void => undefined;
const config = { token: 'm5s1-fixture-token-0123456789abcdef', allowedOrigins: [], readOnly: false, callsPerMinute: 60, writesPerMinute: 10 };
const budget = { tryReserve: () => true, release: () => undefined, inFlight: () => 0 };

const outcome = (make: () => unknown): string => {
	try {
		make();
		return 'made';
	} catch {
		return 'threw';
	}
};

describe('R-M5-S1 §7: the MCP server factories require a version; there is no fallback constant (unit)', () => {
	test('sf01 NEG createSdkServer with an empty version throws; control: a version makes a server', async () => {
		const createSdkServer = (await load('sdkServer.ts')).createSdkServer as Factory;
		const base = { tools: [], readOnly: false, dataApi, log };
		expect({ empty: outcome(() => createSdkServer({ ...base, version: '' })), control: outcome(() => createSdkServer({ ...base, version: '9.9.9' })) })
			.toEqual({ empty: 'threw', control: 'made' });
	});

	test('sf02 NEG createMcpServer with an empty serverVersion throws at creation; control: a version makes a handle', async () => {
		const createMcpServer = (await load('index.ts')).createMcpServer as Factory;
		const base = { dataApi, config, log, budget, tools: [] };
		expect({ empty: outcome(() => createMcpServer({ ...base, serverVersion: '' })), control: outcome(() => createMcpServer({ ...base, serverVersion: '9.9.9' })) })
			.toEqual({ empty: 'threw', control: 'made' });
	});

	test('sf03 the fallback constant is gone: no serverVersion export, no 0.1.0 literal in packages/mcp sources', async () => {
		const exported = Object.hasOwn(await load('sdkServer.ts'), 'serverVersion');
		const files = [...shippedSources(join(mcpDir, 'src')), ...shippedSources(join(mcpDir, 'bin'))];
		const holding = files.filter(f => /(['"`])0\.1\.0\1/.test(readFileSync(f, 'utf8'))).map(f => relative(root, f));
		expect({ scanned: files.length > 0, exported, holding }).toEqual({ scanned: true, exported: false, holding: [] });
	});

	test('sf04 type level: leaving the version out of either factory is a type error (tsc on tests/fixtures/m5-s1)', () => {
		const r = spawnSync('corepack', ['yarn', 'tsc', '-p', join('tests', 'fixtures', 'm5-s1', 'tsconfig.json')], { cwd: root, encoding: 'utf8', timeout: 170_000, killSignal: 'SIGKILL' });
		const output = `${r.stdout ?? ''}${r.stderr ?? ''}`.trim();
		expect({ status: r.status, output }).toEqual({ status: 0, output: '' });
	});
});
