// M4-H1 (docs/test-plans/M4-S1a.md; ADR-0004 R-M4 §5; review M1-S6a-r1 C1-R6): every real Data API token a test reads from a
// headless container is registered with the harness's secret registry (tests/support/secrets.ts) the moment it is read, so the
// redaction of whatever the test writes next (the Playwright worker's stdout and stderr, the redacting reporter, the contract
// layer's `scrub`) already knows it. Since M3 the CLI's token rotates at every cycle (M3-AC8), not only at a restart the harness
// causes, so registering at fixed points (a service's start, its teardown) misses the tokens of the cycles in between.
// Every reader of a container's token goes through here; tests/unit/harness/data-api-tokens.test.ts checks that statically.
import { registerSecrets } from './secrets.ts';

// Registers `token` at once and returns it. `where` names the container or service (the label in redacted text).
export const registerDataApiToken = (token: string, where: string): string => {
	registerSecrets([{ label: `data_api_token_${where.replace(/[^A-Za-z0-9_-]/g, '_')}`, value: token }]);
	return token;
};
