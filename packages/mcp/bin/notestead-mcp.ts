#!/usr/bin/env node
// `notestead-mcp`: the MCP server over stdio (ADR-0004 R-M4 §1, R-S1b §2). Configuration (environment): NOTESTEAD_DATA_API_URL and one of
// NOTESTEAD_DATA_API_TOKEN, NOTESTEAD_DATA_API_TOKEN_FILE. A bad configuration exits 64 before stdin is read, with one stderr line that
// names the variable and never a value. stdout carries the protocol only; logs go to stderr and never hold the token. There is no start
// probe: the client may start this before Joplin runs. The token reaches the Data API only as the `?token=` query that
// data-api-client builds (desktop Joplin needs it), and it is never logged.
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { createDataApiClient } from 'data-api-client';
import { createRegistry } from '../src/registry.ts';
import { createSdkServer } from '../src/sdkServer.ts';
import type { WithApi } from '../src/sdkServer.ts';
import { loadStdioConfig, StdioConfigError } from '../src/stdioConfig.ts';
import { stdioDescribeRefusal } from '../src/stdioMapper.ts';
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
	// No supervisor and no queue: each call is one fixed ApiAccess. stdio serves the REST fallback only and never calls `/mcp` (R-S2 §4).
	const dataApi: WithApi = fn => fn({ baseUrl: config.dataApiUrl, token: config.token });
	const log = (line: string): void => {
		process.stderr.write(`notestead-mcp: ${line}\n`);
	};
	const registry = createRegistry({ client: createDataApiClient(), passthrough: false, dataApi, log, allowRemoteLinks: config.allowRemoteLinks, timezone: config.timezone, allowPermanentDelete: config.allowPermanentDelete, maxAttachmentBytes: config.maxAttachmentBytes });
	const server = createSdkServer({ tools: registry.tools(), readOnly: false, dataApi, log, describeRefusal: stdioDescribeRefusal(config.dataApiUrl) });
	const transport = new StdioServerTransport();
	await server.connect(transport);
	// stdin ends: finish the answers in flight, then leave (a client closes its pipe once it has sent its last request).
	const pending = new Set<unknown>();
	let ended = false;
	const leaveWhenDone = (): void => {
		if (ended && pending.size === 0) process.stdout.write('', () => process.exit(0));
	};
	const received = transport.onmessage;
	transport.onmessage = message => {
		if ('method' in message && 'id' in message) pending.add(message.id);
		received?.(message);
	};
	const send = transport.send.bind(transport);
	transport.send = async message => {
		await send(message);
		if (('result' in message || 'error' in message) && 'id' in message) pending.delete(message.id);
		leaveWhenDone();
	};
	process.stdin.once('end', () => {
		ended = true;
		leaveWhenDone();
	});
	process.stderr.write(`notestead-mcp: serving over stdio; Data API at ${config.dataApiUrl}\n`);
};

main().catch((error: unknown) => {
	process.stderr.write(`notestead-mcp: ${error instanceof Error ? error.name : 'error'}\n`);
	process.exit(1);
});
