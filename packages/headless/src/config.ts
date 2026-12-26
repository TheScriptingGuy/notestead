// Supervisor configuration (ADR-0003 Decision 6, ADR-0008): non-secret values from the environment, secrets from
// files under /run/secrets (podman/docker secrets). Secret values stay in memory: they are never put in argv, in the
// environment of a child process or in a log line. Error messages name the variable or file, never a value.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { canonicalTimezone, processTimezone } from 'notestead-mcp';

export interface SupervisorConfig {
	// The Joplin Server URL the CLI syncs with (`sync.9.path`), without a trailing slash.
	serverUrl: string;
	// The Joplin Server account (`sync.9.username`).
	username: string;
	syncPassword: string;
	// The E2EE master password; '' when the e2ee_master_password secret is absent: the account is then taken not to use
	// E2EE (ADR-0003 A9 §5).
	masterPassword: string;
	// Whole seconds (ADR-0003 A7 §1, A6, M3-AC4 gate 1); see `settingRanges`.
	syncIntervalS: number;
	writeDebounceS: number;
	cycleQueueTimeoutS: number;
	healthStallAfterS: number;
	// ADR-0003 A14 §2: the opt-in Data API gateway. `gatewayToken` is '' while it is off.
	gatewayEnabled: boolean;
	gatewayToken: string;
	// GATEWAY_ALLOW_FILE_URLS (M3-S6b uses it); validated here whether or not the gateway is on.
	gatewayAllowFileUrls: boolean;
	// ADR-0004 R-S1a §2-§4: the MCP endpoint. The `mcp_token` secret turns it on; `mcpToken` is '' while it is off.
	mcpEnabled: boolean;
	mcpToken: string;
	mcpAllowedOrigins: string[];
	mcpReadOnly: boolean;
	// ADR-0008 (O20 = B), R-S7 §3: true lets MCP bodies hold https images and embeds; https links are always allowed.
	mcpAllowRemoteLinks: boolean;
	// MCP_ALLOW_PERMANENT_DELETE (ADR-0004 R-S4 §1): delete_tag, and delete_notebook with `permanent`. Default false.
	mcpAllowPermanentDelete: boolean;
	// ADR-0004 R-S3 §1: the zone a to-do's due date without an offset is read in, and whether MCP_TIMEZONE or the process's zone gave it.
	mcpTimezone: string;
	mcpTimezoneFrom: 'MCP_TIMEZONE' | 'process';
	// ADR-0004 R-S2 §1: false (MCP_PASSTHROUGH=false) serves the MCP tools through the REST fallback only; upstream's `/mcp` is off.
	mcpPassthrough: boolean;
	// Whole seconds; validated whether or not MCP is on.
	mcpSyncWaitMaxS: number;
	// MCP_MAX_ATTACHMENT_BYTES (ADR-0004 R-M4 §6, L35): decoded bytes of an attach_file; default and maximum 7 340 032 (7 MiB).
	mcpMaxAttachmentBytes: number;
	mcpRateLimitCalls: number;
	mcpRateLimitWrites: number;
}

// The timing settings: default and accepted range, in whole seconds. A value outside the range (or not a whole number)
// makes the supervisor refuse to start, naming the setting (ADR-0003 A7 §1; CYCLE_QUEUE_TIMEOUT: gate 1, a queued request
// must answer before the Cloudflare front's 125 s timeout, ADR-0006; HEALTH_STALL_AFTER: A6 §2).
export const settingRanges = {
	SYNC_INTERVAL: { default: 300, min: 30, max: 86_400 },
	WRITE_DEBOUNCE: { default: 30, min: 1, max: 3_600 },
	CYCLE_QUEUE_TIMEOUT: { default: 60, min: 1, max: 90 },
	HEALTH_STALL_AFTER: { default: 900, min: 300, max: 3_600 },
	// ADR-0004 gate 1, R-S6 §7: how long `sync_now` waits for its cycle (ADR-0006: the Cloudflare front waits 125 s).
	MCP_SYNC_WAIT_MAX: { default: 90, min: 1, max: 90 },
} as const;

export const parseSeconds = (env: NodeJS.ProcessEnv, name: keyof typeof settingRanges): number => {
	const { default: fallback, min, max } = settingRanges[name];
	const raw = env[name];
	if (raw === undefined) return fallback;
	// Digits only: refuses empty, signs, fractions, units and exponents. The message names the setting, never the value.
	if (!/^[0-9]{1,9}$/.test(raw)) throw new ConfigError(`${name} must be a whole number of seconds from ${min} to ${max}`);
	const value = Number(raw);
	if (value < min || value > max) throw new ConfigError(`${name} must be a whole number of seconds from ${min} to ${max}`);
	return value;
};

// R-M4 §6: the attachment cap of attach_file. Digits only, 1 to 7 340 032 (base64 of that fits MCP's 10 MiB request cap). The message names the setting, never the value.
export const attachmentCapBytes = { default: 7_340_032, min: 1, max: 7_340_032 } as const;
export const parseAttachmentCap = (raw: string | undefined, name: string): number => {
	if (raw === undefined) return attachmentCapBytes.default;
	const message = `${name} must be a whole number of bytes from ${attachmentCapBytes.min} to ${attachmentCapBytes.max}`;
	if (!/^[0-9]{1,9}$/.test(raw)) throw new ConfigError(message);
	const value = Number(raw);
	if (value < attachmentCapBytes.min || value > attachmentCapBytes.max) throw new ConfigError(message);
	return value;
};

export const secretNames = {
	syncPassword: 'joplin_password',
	masterPassword: 'e2ee_master_password',
	gatewayToken: 'gateway_token',
	mcpToken: 'mcp_token',
} as const;

export const defaultSecretsDir = '/run/secrets';

export class ConfigError extends Error {}

// A secret file holds the secret plus at most one trailing line break (`echo pw > file` writes one). Exactly one
// trailing "\n" or "\r\n" is removed; every other byte belongs to the secret.
export const stripOneTrailingNewline = (text: string): string => {
	if (text.endsWith('\r\n')) return text.slice(0, -2);
	if (text.endsWith('\n')) return text.slice(0, -1);
	return text;
};

export const readSecretFile = (path: string, readFile: (path: string) => string = p => readFileSync(p, 'utf8')): string => {
	let raw: string;
	try {
		raw = readFile(path);
	} catch (error) {
		throw new ConfigError(`cannot read the secret file ${path} (${(error as NodeJS.ErrnoException).code ?? 'error'})`);
	}
	const value = stripOneTrailingNewline(raw);
	if (value === '') throw new ConfigError(`the secret file ${path} is empty`);
	return value;
};

// JOPLIN_SERVER_URL must be a plain http(s) base URL: credentials belong in the secrets, and a query or fragment
// has no meaning for the sync target (and would end up in logs).
// ADR-0003 A9 §5: the master-password secret is optional. A missing file means "no E2EE" (''); an empty file, or any
// other read error, is still refused.
export const readOptionalSecretFile = (path: string, readFile: (path: string) => string = p => readFileSync(p, 'utf8')): string => {
	try {
		readFile(path);
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === 'ENOENT') return '';
	}
	return readSecretFile(path, readFile);
};

export const parseServerUrl = (value: string | undefined): string => {
	if (!value || value.trim() === '') throw new ConfigError('JOPLIN_SERVER_URL is required');
	let url: URL;
	try {
		url = new URL(value);
	} catch {
		throw new ConfigError('JOPLIN_SERVER_URL is not a valid URL');
	}
	if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new ConfigError('JOPLIN_SERVER_URL must use http or https');
	if (url.username || url.password) throw new ConfigError('JOPLIN_SERVER_URL must not contain credentials (use the joplin_password secret)');
	if (url.search || url.hash || value.includes('?') || value.includes('#')) throw new ConfigError('JOPLIN_SERVER_URL must not contain a query or a fragment');
	return url.href.replace(/\/+$/, '');
};

// R-S3 §1: MCP_TIMEZONE is an IANA zone in Intl's canonical spelling (no abbreviations, no padding); unset or empty is the process's zone.
const parseTimezone = (env: NodeJS.ProcessEnv): { mcpTimezone: string; mcpTimezoneFrom: 'MCP_TIMEZONE' | 'process' } => {
	const raw = env.MCP_TIMEZONE;
	if (raw === undefined || raw === '') return { mcpTimezone: processTimezone(), mcpTimezoneFrom: 'process' };
	const zone = canonicalTimezone(raw);
	if (zone === undefined) throw new ConfigError(`MCP_TIMEZONE must be an IANA time zone such as Europe/Amsterdam, got "${raw}" (no abbreviations, no spaces)`);
	return { mcpTimezone: zone, mcpTimezoneFrom: 'MCP_TIMEZONE' };
};

// ADR-0003 A14 §2: unset or empty is off, exactly `true` or `false` otherwise; nothing else (no case folding, no trimming).
export const parseFlag = (env: NodeJS.ProcessEnv, name: string): boolean => {
	const raw = env[name];
	if (raw === undefined || raw === '' || raw === 'false') return false;
	if (raw === 'true') return true;
	throw new ConfigError(`${name} must be true or false`);
};

// A switch that is on unless it is `false`: unset, empty and `true` are on.
export const parseSwitchDefaultOn = (env: NodeJS.ProcessEnv, name: string): boolean => {
	const raw = env[name];
	if (raw === undefined || raw === '' || raw === 'true') return true;
	if (raw === 'false') return false;
	throw new ConfigError(`${name} must be true or false`);
};

// ADR-0003 A14 §3 (ADR-0008): after one trailing line break is removed, 32 to 512 characters of `A-Za-z0-9._~-`. The message names the
// secret and the rule, never the value.
export const gatewayTokenPattern = /^[A-Za-z0-9._~-]{32,512}$/;

export const readGatewayToken = (path: string, readFile?: (path: string) => string): string => {
	const value = readSecretFile(path, readFile);
	if (!gatewayTokenPattern.test(value)) throw new ConfigError(`the ${secretNames.gatewayToken} secret must be 32 to 512 characters of A-Z a-z 0-9 . _ ~ - (for example the output of openssl rand -hex 32)`);
	return value;
};

// ADR-0004 R-S1a §2: the `mcp_token` secret is optional (absent = MCP off); present, it follows the gateway token's rule and must differ
// from it (revoking one must not revoke the other). The messages name the secrets and the rule, never a value.
export const readMcpToken = (path: string, gatewayToken: string, readFile?: (path: string) => string): string => {
	const value = readOptionalSecretFile(path, readFile);
	if (value === '') return '';
	if (!gatewayTokenPattern.test(value)) throw new ConfigError(`the ${secretNames.mcpToken} secret must be 32 to 512 characters of A-Z a-z 0-9 . _ ~ - (for example the output of openssl rand -hex 32)`);
	if (gatewayToken !== '' && value === gatewayToken) throw new ConfigError(`the ${secretNames.mcpToken} secret must differ from the ${secretNames.gatewayToken} secret (each credential must be revocable on its own)`);
	return value;
};

// MCP_ALLOWED_ORIGINS (R-S1a §4): comma-separated; each entry must be an origin exactly as WHATWG URL serialises it (lowercase, no
// default port, no path, no trailing slash). Unset or empty = none. The message names the entry's 1-based position.
export const parseOrigins = (env: NodeJS.ProcessEnv, name: string): string[] => {
	const raw = env[name];
	if (raw === undefined || raw === '') return [];
	return raw.split(',').map((entry, i) => {
		let origin: string | undefined;
		try {
			origin = new URL(entry).origin;
		} catch {
			origin = undefined;
		}
		if (origin !== entry) throw new ConfigError(`${name} entry ${i + 1} is not an origin as a browser writes it (for example https://notes.example.com: lowercase, no path, no trailing slash, no default port)`);
		return entry;
	});
};

// MCP_RATE_LIMIT_CALLS / MCP_RATE_LIMIT_WRITES (R-S1a §3): plain digits, 1 to 10000.
export const mcpRateLimitRange = { min: 1, max: 10_000 } as const;
export const parseRateLimit = (env: NodeJS.ProcessEnv, name: string, fallback: number): number => {
	const raw = env[name];
	if (raw === undefined) return fallback;
	const { min, max } = mcpRateLimitRange;
	if (!/^[0-9]{1,5}$/.test(raw) || Number(raw) < min || Number(raw) > max) throw new ConfigError(`${name} must be a whole number of calls per minute from ${min} to ${max}`);
	return Number(raw);
};

export const loadConfig = (
	env: NodeJS.ProcessEnv,
	secretsDir: string = defaultSecretsDir,
	readFile?: (path: string) => string,
): SupervisorConfig => {
	const serverUrl = parseServerUrl(env.JOPLIN_SERVER_URL);
	const username = (env.JOPLIN_USERNAME ?? '').trim();
	if (username === '') throw new ConfigError('JOPLIN_USERNAME is required');
	const gatewayEnabled = parseFlag(env, 'DATA_API_GATEWAY');
	const gatewayAllowFileUrls = parseFlag(env, 'GATEWAY_ALLOW_FILE_URLS');
	const gatewayToken = gatewayEnabled ? readGatewayToken(join(secretsDir, secretNames.gatewayToken), readFile) : '';
	const mcpToken = readMcpToken(join(secretsDir, secretNames.mcpToken), gatewayToken, readFile);
	return {
		serverUrl,
		username,
		syncPassword: readSecretFile(join(secretsDir, secretNames.syncPassword), readFile),
		masterPassword: readOptionalSecretFile(join(secretsDir, secretNames.masterPassword), readFile),
		syncIntervalS: parseSeconds(env, 'SYNC_INTERVAL'),
		writeDebounceS: parseSeconds(env, 'WRITE_DEBOUNCE'),
		cycleQueueTimeoutS: parseSeconds(env, 'CYCLE_QUEUE_TIMEOUT'),
		healthStallAfterS: parseSeconds(env, 'HEALTH_STALL_AFTER'),
		gatewayEnabled,
		gatewayToken,
		gatewayAllowFileUrls,
		mcpEnabled: mcpToken !== '',
		mcpToken,
		mcpAllowedOrigins: parseOrigins(env, 'MCP_ALLOWED_ORIGINS'),
		mcpReadOnly: parseFlag(env, 'MCP_READ_ONLY'),
		mcpAllowRemoteLinks: parseFlag(env, 'MCP_ALLOW_REMOTE_LINKS'),
		mcpAllowPermanentDelete: parseFlag(env, 'MCP_ALLOW_PERMANENT_DELETE'),
		...parseTimezone(env),
		mcpPassthrough: parseSwitchDefaultOn(env, 'MCP_PASSTHROUGH'),
		mcpSyncWaitMaxS: parseSeconds(env, 'MCP_SYNC_WAIT_MAX'),
		mcpMaxAttachmentBytes: parseAttachmentCap(env.MCP_MAX_ATTACHMENT_BYTES, 'MCP_MAX_ATTACHMENT_BYTES'),
		mcpRateLimitCalls: parseRateLimit(env, 'MCP_RATE_LIMIT_CALLS', 60),
		mcpRateLimitWrites: parseRateLimit(env, 'MCP_RATE_LIMIT_WRITES', 10),
	};
};
