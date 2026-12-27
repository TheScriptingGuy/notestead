#!/usr/bin/env node
// `notestead-mcp`: the MCP server over stdio (ADR-0004 R-M4 §1, R-S1b §2). Configuration (environment): NOTESTEAD_DATA_API_URL and one of
// NOTESTEAD_DATA_API_TOKEN, NOTESTEAD_DATA_API_TOKEN_FILE. A bad configuration exits 64 before stdin is read, with one stderr line that
// names the variable and never a value. stdout carries the protocol only; logs go to stderr and never hold the token. There is no start
// probe: the client may start this before Joplin runs. The token reaches the Data API only as the `?token=` query that
// data-api-client builds (desktop Joplin needs it), and it is never logged.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { createDataApiClient } from '../src/data-api-client/index.ts';
import { createRegistry } from '../src/registry.ts';
import { createSdkServer } from '../src/sdkServer.ts';
import type { WithApi } from '../src/sdkServer.ts';
import { loadStdioConfig, StdioConfigError } from '../src/stdioConfig.ts';
import { stdioDescribeRefusal } from '../src/stdioMapper.ts';
import type { StdioConfig } from '../src/stdioConfig.ts';

const exitConfig = 64;

// ADR-0006 R-M5-S7 §7: the version is the package's own, read at run time (`../package.json` is the package's manifest from `src`-level `bin/` and from `dist/`).
// R-M5-S1 §7: no fallback. A manifest without a usable `version` ends the process with exit 64, naming the path. (One that is not JSON never
// gets here: Node refuses the package scope before this code runs, plan Q12.)
const packageVersion = (): string => {
	const path = fileURLToPath(new URL('../package.json', import.meta.url));
	let version: unknown;
	try {
		version = (JSON.parse(readFileSync(path, 'utf8')) as { version?: unknown }).version;
	} catch (error) {
		process.stderr.write(`notestead-mcp: cannot read a version from ${path} (${(error as NodeJS.ErrnoException).code ?? 'unreadable'}). Reinstall the package.\n`);
		return process.exit(exitConfig);
	}
	if (typeof version !== 'string' || version === '') {
		process.stderr.write(`notestead-mcp: ${path} has no "version" (a non-empty string). Reinstall the package.\n`);
		return process.exit(exitConfig);
	}
	return version;
};

const usage = `notestead-mcp: the Notestead MCP server over stdio (unofficial; not affiliated with Joplin or JOPLIN SAS).

Usage: notestead-mcp [--help | --version]

It serves MCP over stdin and stdout for a Joplin Data API you already have (desktop Joplin's, or a Notestead gateway).
Configuration, by environment variable:
  NOTESTEAD_DATA_API_URL               required: the Data API address, for example http://127.0.0.1:41184
  NOTESTEAD_DATA_API_TOKEN             the Data API token (exactly one of this and the file variable)
  NOTESTEAD_DATA_API_TOKEN_FILE        a file holding the token
  NOTESTEAD_DATA_API_TIMEOUT           whole seconds a request may take, 1 to 600 (default 120)
  NOTESTEAD_TIMEZONE                   the IANA zone a due date without an offset is read in (default: the process's zone)
  NOTESTEAD_ALLOW_REMOTE_LINKS         true lets note bodies hold https images and embeds (default false)
  NOTESTEAD_ALLOW_PERMANENT_DELETE     true lets delete_tag and a permanent delete_notebook run (default false)
`;

// Arguments are settled before the configuration is read: --help and --version need none, anything else is refused (exit 64).
const handleArguments = (args: string[]): boolean => {
	if (args.length === 0) return false;
	if (args.length === 1 && args[0] === '--help') {
		process.stdout.write(usage, () => process.exit(0));
		return true;
	}
	if (args.length === 1 && args[0] === '--version') {
		process.stdout.write(`${packageVersion()}\n`, () => process.exit(0));
		return true;
	}
	process.stderr.write(`notestead-mcp: unknown argument; see --help.\n${usage}`, () => process.exit(exitConfig));
	return true;
};

const main = async (): Promise<void> => {
	// --help, --version and a refused argument end the process once their output is flushed; the configuration is not read.
	if (handleArguments(process.argv.slice(2))) return;
	const version = packageVersion();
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
	const registry = createRegistry({ client: createDataApiClient({ timeoutMs: config.dataApiTimeoutSeconds * 1000 }), passthrough: false, dataApi, log, allowRemoteLinks: config.allowRemoteLinks, timezone: config.timezone, allowPermanentDelete: config.allowPermanentDelete, maxAttachmentBytes: config.maxAttachmentBytes });
	const server = createSdkServer({ tools: registry.tools(), readOnly: false, dataApi, log, describeRefusal: stdioDescribeRefusal(config.dataApiUrl, config.dataApiTimeoutSeconds), version });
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
