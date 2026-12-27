// M5-S1 sf04 (docs/test-plans/M5-S1.md; ADR-0006 R-M5-S1 §7): `version` is required by both server factories, so leaving it out is a
// type error. Each `@ts-expect-error` line must carry an error (tsc reports TS2578 for one that does not); the calls with a version
// must compile, which proves every other option here is well-typed. Checked by tests/unit/m5-s1/server-factories.test.ts.
import { createMcpServer } from '../../../packages/mcp/src/index.ts';
import type { InFlightBudget, McpConfig, WithApi } from '../../../packages/mcp/src/index.ts';
import { createSdkServer } from '../../../packages/mcp/src/sdkServer.ts';

const dataApi: WithApi = async () => {
	throw new Error('M5-S1 fixture: never called');
};
const log = (_line: string): void => undefined;
const config: McpConfig = { token: 'm5s1-fixture-token-0123456789abcdef', allowedOrigins: [], readOnly: false, callsPerMinute: 60, writesPerMinute: 10 };
const budget: InFlightBudget = { tryReserve: () => true, release: () => undefined, inFlight: () => 0 };

export const withVersion = [
	createSdkServer({ version: '9.9.9', tools: [], readOnly: false, dataApi, log }),
	createMcpServer({ serverVersion: '9.9.9', dataApi, config, log, budget }),
];

export const withoutVersion = [
	// @ts-expect-error R-M5-S1 §7: createSdkServer requires `version` (no fallback constant).
	createSdkServer({ tools: [], readOnly: false, dataApi, log }),
	// @ts-expect-error R-M5-S1 §7: createMcpServer requires `serverVersion` (no fallback constant).
	createMcpServer({ dataApi, config, log, budget }),
];
