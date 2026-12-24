#!/usr/bin/env node
// `notestead-mcp`: the MCP server over stdio (ADR-0004 R-M4 §1, R-S1b §2). Configuration (environment): NOTESTEAD_DATA_API_URL and one of
// NOTESTEAD_DATA_API_TOKEN, NOTESTEAD_DATA_API_TOKEN_FILE. A bad configuration exits 64 before stdin is read, with one stderr line that
// names the variable and never a value. stdout carries the protocol only; logs go to stderr and never hold the token. There is no start
// probe: the client may start this before Joplin runs. The token reaches the Data API only as the `?token=` query that
// data-api-client builds (desktop Joplin needs it), and it is never logged.
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { createSdkServer } from '../src/sdkServer.ts';
import { loadStdioConfig, StdioConfigError } from '../src/stdioConfig.ts';
import type { StdioConfig } from '../src/stdioConfig.ts';

const exitConfig = 64;

const main = async (): Promise<void> => {
	let config: StdioConfig;
	try {
		config = loadStdioConfig(process.env);
	} catch (error) {
		if (!(error instanceof StdioConfigError)) throw error;
		process.stderr.write(`notestead-mcp: ${error.message}\n`);
		process.exit(exitConfig);
	}
	// No tools yet (M4-S2): each call would be one fixed ApiAccess, with no queue (there is no supervisor).
	const server = createSdkServer({
		tools: [],
		readOnly: false,
		dataApi: fn => fn({ baseUrl: config.dataApiUrl, token: config.token }),
		log: line => process.stderr.write(`notestead-mcp: ${line}\n`),
	});
	await server.connect(new StdioServerTransport());
	process.stdin.once('end', () => process.exit(0));
	process.stderr.write(`notestead-mcp: serving over stdio; Data API at ${config.dataApiUrl}\n`);
};

main().catch((error: unknown) => {
	process.stderr.write(`notestead-mcp: ${error instanceof Error ? error.name : 'error'}\n`);
	process.exit(1);
});
