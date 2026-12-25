import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ConfigError, loadConfig, parseServerUrl, readOptionalSecretFile, readSecretFile, stripOneTrailingNewline } from './config.ts';

const syncPassword = 'pw with space Δ$x!';
const masterPassword = 'master Δ$x!';

describe('config', () => {
	let dir: string;

	beforeEach(() => {
		dir = mkdtempSync(join(tmpdir(), 'headless-config-'));
	});

	afterEach(() => {
		rmSync(dir, { recursive: true, force: true });
	});

	const writeSecrets = (password = `${syncPassword}\n`, master = masterPassword): void => {
		writeFileSync(join(dir, 'joplin_password'), password);
		writeFileSync(join(dir, 'e2ee_master_password'), master);
	};

	test('strips exactly one trailing line break from a secret', () => {
		expect(stripOneTrailingNewline('a\n')).toBe('a');
		expect(stripOneTrailingNewline('a\r\n')).toBe('a');
		expect(stripOneTrailingNewline('a\n\n')).toBe('a\n');
		expect(stripOneTrailingNewline(' a ')).toBe(' a ');
		expect(stripOneTrailingNewline('a')).toBe('a');
	});

	test('reads the env and both secret files; every other byte of a secret is kept', () => {
		writeSecrets();
		expect(loadConfig({ JOPLIN_SERVER_URL: 'http://web:8089/joplin-server/', JOPLIN_USERNAME: ' user@example.com ' }, dir)).toEqual({
			serverUrl: 'http://web:8089/joplin-server',
			username: 'user@example.com',
			syncPassword,
			masterPassword,
			syncIntervalS: 300,
			writeDebounceS: 30,
			cycleQueueTimeoutS: 60,
			healthStallAfterS: 900,
			gatewayEnabled: false,
			gatewayToken: '',
			gatewayAllowFileUrls: false,
			mcpEnabled: false,
			mcpToken: '',
			mcpAllowedOrigins: [],
			mcpReadOnly: false,
			mcpAllowRemoteLinks: false,
			mcpAllowPermanentDelete: false,
			mcpTimezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
			mcpTimezoneFrom: 'process',
			mcpPassthrough: true,
			mcpSyncWaitMaxS: 90,
			mcpMaxAttachmentBytes: 7_340_032,
			mcpRateLimitCalls: 60,
			mcpRateLimitWrites: 10,
		});
	});

	test('the passthrough switch: unset, empty and true are on; false is off; anything else refuses the start naming the variable', () => {
		writeSecrets();
		const env = { JOPLIN_SERVER_URL: 'http://web:8089/joplin-server', JOPLIN_USERNAME: 'u' };
		expect([undefined, '', 'true', 'false'].map(v => loadConfig({ ...env, ...(v === undefined ? {} : { MCP_PASSTHROUGH: v }) }, dir).mcpPassthrough)).toEqual([true, true, true, false]);
		expect(() => loadConfig({ ...env, MCP_PASSTHROUGH: 'yes' }, dir)).toThrow(/MCP_PASSTHROUGH/);
	});

	test('mCP_SYNC_WAIT_MAX takes whole seconds from 1 to 90 and refuses anything else', () => {
		writeSecrets();
		const env = { JOPLIN_SERVER_URL: 'http://web:8089/joplin-server', JOPLIN_USERNAME: 'u' };
		expect([undefined, '1', '90'].map(v => loadConfig({ ...env, ...(v === undefined ? {} : { MCP_SYNC_WAIT_MAX: v }) }, dir).mcpSyncWaitMaxS)).toEqual([90, 1, 90]);
		for (const bad of ['0', '91', '1.5', '2s', '']) expect(() => loadConfig({ ...env, MCP_SYNC_WAIT_MAX: bad }, dir)).toThrow(/MCP_SYNC_WAIT_MAX/);
	});

	test('the MCP endpoint: the mcp_token secret turns it on; its settings are validated', () => {
		writeSecrets();
		const env = { JOPLIN_SERVER_URL: 'http://web:8089/joplin-server', JOPLIN_USERNAME: 'u' };
		const token = 'a'.repeat(32);
		writeFileSync(join(dir, 'mcp_token'), `${token}\n`);
		expect(loadConfig({ ...env, MCP_ALLOWED_ORIGINS: 'https://a.example,http://localhost:8080', MCP_READ_ONLY: 'true', MCP_RATE_LIMIT_CALLS: '5' }, dir)).toMatchObject({
			mcpEnabled: true, mcpToken: token, mcpAllowedOrigins: ['https://a.example', 'http://localhost:8080'], mcpReadOnly: true, mcpRateLimitCalls: 5, mcpRateLimitWrites: 10,
		});
		for (const bad of [{ MCP_ALLOWED_ORIGINS: 'https://A.example/' }, { MCP_RATE_LIMIT_WRITES: '0' }, { MCP_RATE_LIMIT_CALLS: '' }, { MCP_READ_ONLY: 'yes' }]) expect(() => loadConfig({ ...env, ...bad }, dir)).toThrow(ConfigError);
		writeFileSync(join(dir, 'mcp_token'), 'short\n');
		expect(() => loadConfig(env, dir)).toThrow(/mcp_token/);
	});

	test('the gateway: exact flag values; with it on, the gateway_token secret must match the token format', () => {
		writeSecrets();
		const env = { JOPLIN_SERVER_URL: 'http://web:8089/joplin-server', JOPLIN_USERNAME: 'u' };
		writeFileSync(join(dir, 'gateway_token'), `${'a1._~-'.repeat(6)}\n`);
		expect(loadConfig({ ...env, DATA_API_GATEWAY: 'true' }, dir)).toMatchObject({ gatewayEnabled: true, gatewayToken: 'a1._~-'.repeat(6) });
		for (const value of [undefined, '', 'false']) expect(loadConfig({ ...env, DATA_API_GATEWAY: value }, dir)).toMatchObject({ gatewayEnabled: false, gatewayToken: '' });
		for (const value of ['True', '1', 'true ']) expect(() => loadConfig({ ...env, DATA_API_GATEWAY: value }, dir)).toThrow('DATA_API_GATEWAY must be true or false');
		writeFileSync(join(dir, 'gateway_token'), 'short-secret-value\n');
		expect(() => loadConfig({ ...env, DATA_API_GATEWAY: 'true' }, dir)).toThrow(/gateway_token.*32/);
		try {
			loadConfig({ ...env, DATA_API_GATEWAY: 'true' }, dir);
		} catch (error) {
			expect((error as Error).message).not.toContain('short-secret-value');
		}
	});

	test.each([
		['SYNC_INTERVAL', ['29', '86401', '0', '-30', '30.5', '5m', ''], ['30', '86400']],
		['WRITE_DEBOUNCE', ['0', '3601', '-1', '1.5', 'x'], ['1', '3600']],
		['CYCLE_QUEUE_TIMEOUT', ['0', '91', '1.5', '60s'], ['1', '90']],
		['HEALTH_STALL_AFTER', ['299', '3601', ''], ['300', '3600']],
	] as const)('%s: whole seconds in range; the error names the setting, never the value', (name, refused, accepted) => {
		writeSecrets();
		const env = { JOPLIN_SERVER_URL: 'http://web:8089/joplin-server', JOPLIN_USERNAME: 'u@example.com' };
		for (const value of refused) {
			expect(() => loadConfig({ ...env, [name]: value }, dir)).toThrow(new RegExp(`^${name} must be a whole number of seconds`));
		}
		for (const value of accepted) expect(() => loadConfig({ ...env, [name]: value }, dir)).not.toThrow();
	});

	test('names the missing or empty secret file, never a value', () => {
		writeSecrets('\n');
		expect(() => readSecretFile(join(dir, 'joplin_password'))).toThrow(`the secret file ${join(dir, 'joplin_password')} is empty`);
		expect(() => readSecretFile(join(dir, 'missing'))).toThrow(`cannot read the secret file ${join(dir, 'missing')} (ENOENT)`);
	});

	test('the master-password secret is optional (A9 §5): absent means \'\'; an empty file is still refused', () => {
		const env = { JOPLIN_SERVER_URL: 'http://web:8089/joplin-server', JOPLIN_USERNAME: 'u@example.com' };
		writeFileSync(join(dir, 'joplin_password'), 'pw');
		expect(loadConfig(env, dir).masterPassword).toBe('');
		writeFileSync(join(dir, 'e2ee_master_password'), '\n');
		expect(() => loadConfig(env, dir)).toThrow('e2ee_master_password is empty');
		writeFileSync(join(dir, 'e2ee_master_password'), 'm\n');
		expect(loadConfig(env, dir).masterPassword).toBe('m');
		expect(readOptionalSecretFile(join(dir, 'missing'))).toBe('');
	});

	test.each([
		[undefined, 'JOPLIN_SERVER_URL is required'],
		['web:8089', 'must use http or https'],
		['not a url', 'not a valid URL'],
		['ftp://web/joplin', 'must use http or https'],
		['http://user:secretvalue@web:8089', 'must not contain credentials'],
		['http://web:8089/joplin-server?token=abc', 'must not contain a query or a fragment'],
		['http://web:8089/joplin-server#x', 'must not contain a query or a fragment'],
	])('rejects JOPLIN_SERVER_URL=%s', (value, message) => {
		let error: unknown;
		try {
			parseServerUrl(value);
		} catch (caught) {
			error = caught;
		}
		expect(error).toBeInstanceOf(ConfigError);
		expect((error as Error).message).toContain(message);
		expect((error as Error).message).not.toContain('secretvalue');
	});

	test('requires JOPLIN_USERNAME', () => {
		writeSecrets();
		expect(() => loadConfig({ JOPLIN_SERVER_URL: 'http://web:8089/joplin-server', JOPLIN_USERNAME: ' ' }, dir)).toThrow('JOPLIN_USERNAME is required');
	});
});
