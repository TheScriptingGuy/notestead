// The stdio bin's configuration (ADR-0004 R-S1b §2, §6). NOTESTEAD_DATA_API_URL is an absolute http(s) address, `scheme://host[:port]` with an
// optional path prefix (a trailing `/` is removed), and exactly one of NOTESTEAD_DATA_API_TOKEN or NOTESTEAD_DATA_API_TOKEN_FILE holds the Data API token. From a
// file, exactly one trailing `\n` or `\r\n` is removed (as every secret file, ADR-0003 A14 §3). The token must then be visible ASCII.
// Every message names the variable and the rule, never a value.
import { readFileSync } from 'node:fs';
import { canonicalTimezone, processTimezone } from './due.ts';

export class StdioConfigError extends Error {}

export interface StdioConfig {
	// No trailing `/`.
	dataApiUrl: string;
	token: string;
	// NOTESTEAD_ALLOW_REMOTE_LINKS (ADR-0004 R-S7 §5): true lets bodies hold https images and embeds. Default false.
	allowRemoteLinks: boolean;
	// NOTESTEAD_TIMEZONE (R-S3 §1): an IANA zone, in Intl's canonical spelling; unset or empty is the process's zone.
	timezone: string;
	// NOTESTEAD_ALLOW_PERMANENT_DELETE (R-S4 §1): true lets delete_tag and a permanent delete_notebook run. Default false.
	allowPermanentDelete: boolean;
	// NOTESTEAD_MAX_ATTACHMENT_BYTES (R-M4 §6, L35): decoded bytes of an attach_file; digits only, 1 to 7 340 032, default 7 340 032.
	maxAttachmentBytes: number;
	// NOTESTEAD_DATA_API_TIMEOUT (ADR-0006 R-M5-S7 §3): whole seconds a request may take before the call answers with the timeout text; digits only, 1 to 600, default 120.
	dataApiTimeoutSeconds: number;
}

export const maxAttachmentBytesLimit = 7_340_032;
export const defaultTimeoutSeconds = 120;
export const maxTimeoutSeconds = 600;

export const stdioEnvNames = { url: 'NOTESTEAD_DATA_API_URL', token: 'NOTESTEAD_DATA_API_TOKEN', tokenFile: 'NOTESTEAD_DATA_API_TOKEN_FILE', allowRemoteLinks: 'NOTESTEAD_ALLOW_REMOTE_LINKS', timezone: 'NOTESTEAD_TIMEZONE', allowPermanentDelete: 'NOTESTEAD_ALLOW_PERMANENT_DELETE', maxAttachmentBytes: 'NOTESTEAD_MAX_ATTACHMENT_BYTES', timeout: 'NOTESTEAD_DATA_API_TIMEOUT' } as const;

const stripOneNewline = (text: string): string => {
	if (text.endsWith('\r\n')) return text.slice(0, -2);
	if (text.endsWith('\n')) return text.slice(0, -1);
	return text;
};

const tokenRule = 'must be one or more visible ASCII characters without spaces';

// R-S1b §6: an optional path prefix, so stdio can reach the gateway through `web` (http://<web>:8080/api). Exactly one trailing `/` is removed;
// every segment is `[A-Za-z0-9._~-]+` and not `.` or `..`; no percent-encoding, no `//`, no `\`. Returns the origin plus the prefix.
export const parseDataApiUrl = (raw: string | undefined): string => {
	const name = stdioEnvNames.url;
	if (raw === undefined || raw === '') throw new StdioConfigError(`${name} is required: the Data API address, for example http://127.0.0.1:41184`);
	// A backslash anywhere in the raw value: URL would turn it into `/` and the prefix would silently change (R-S1b §6).
	if (raw.includes('\\')) throw new StdioConfigError(`${name} must not contain a backslash`);
	let url: URL;
	try {
		url = new URL(raw);
	} catch {
		throw new StdioConfigError(`${name} must be an absolute http:// or https:// URL, for example http://127.0.0.1:41184`);
	}
	if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new StdioConfigError(`${name} must be an absolute http:// or https:// URL`);
	if (url.username !== '' || url.password !== '' || raw.includes('@')) throw new StdioConfigError(`${name} must not contain user info`);
	if (url.search !== '' || url.hash !== '' || raw.includes('?') || raw.includes('#')) throw new StdioConfigError(`${name} must not contain a query or a fragment`);
	// The text after the authority, as written: URL has already folded `\` and dot segments, so the rules are applied to the raw text.
	const written = raw.replace(/^[a-z][a-z0-9+.-]*:\/\/[^/]*/i, '');
	const prefix = written.endsWith('/') ? written.slice(0, -1) : written;
	const plain = /^(?:\/[A-Za-z0-9._~-]+)*$/.test(prefix) && !prefix.split('/').some(segment => segment === '.' || segment === '..');
	if (!plain) throw new StdioConfigError(`${name} may have a path prefix of plain segments (A-Z a-z 0-9 . _ ~ -): no dot segments, percent-encoding, // or backslash`);
	return `${url.origin}${prefix}`;
};

// ADR-0003 A14 §2's flag values: unset, empty or exactly `false` is off, exactly `true` is on; anything else is refused, naming the variable only.
const parseFlag = (raw: string | undefined, name: string): boolean => {
	if (raw === undefined || raw === '' || raw === 'false') return false;
	if (raw === 'true') return true;
	throw new StdioConfigError(`${name} must be true or false`);
};

const parseTimezone = (raw: string | undefined, name: string): string => {
	if (raw === undefined || raw === '') return processTimezone();
	const zone = canonicalTimezone(raw);
	if (zone === undefined) throw new StdioConfigError(`${name} must be an IANA time zone such as Europe/Amsterdam (no abbreviations, no spaces)`);
	return zone;
};

const parseAttachmentCap = (raw: string | undefined, name: string): number => {
	if (raw === undefined) return maxAttachmentBytesLimit;
	const message = `${name} must be a whole number of bytes from 1 to ${maxAttachmentBytesLimit}`;
	if (!/^[0-9]{1,9}$/.test(raw)) throw new StdioConfigError(message);
	const value = Number(raw);
	if (value < 1 || value > maxAttachmentBytesLimit) throw new StdioConfigError(message);
	return value;
};

const parseTimeout = (raw: string | undefined, name: string): number => {
	if (raw === undefined) return defaultTimeoutSeconds;
	const message = `${name} must be a whole number of seconds from 1 to ${maxTimeoutSeconds}`;
	if (!/^[0-9]{1,4}$/.test(raw)) throw new StdioConfigError(message);
	const value = Number(raw);
	if (value < 1 || value > maxTimeoutSeconds) throw new StdioConfigError(message);
	return value;
};

export const loadStdioConfig = (env: NodeJS.ProcessEnv, readFile: (path: string) => string = p => readFileSync(p, 'utf8')): StdioConfig => {
	const { url, token, tokenFile } = stdioEnvNames;
	const dataApiUrl = parseDataApiUrl(env[url]);
	if (env[token] !== undefined && env[tokenFile] !== undefined) throw new StdioConfigError(`set only one of ${token} and ${tokenFile}`);
	let value: string;
	let source: string;
	if (env[token] !== undefined) {
		source = token;
		value = env[token];
	} else if (env[tokenFile] !== undefined) {
		source = tokenFile;
		const path = env[tokenFile];
		if (path === '') throw new StdioConfigError(`${tokenFile} must be the path of a file holding the token`);
		try {
			value = stripOneNewline(readFile(path));
		} catch (error) {
			throw new StdioConfigError(`${tokenFile} cannot be read (${(error as NodeJS.ErrnoException).code ?? 'error'})`);
		}
	} else {
		throw new StdioConfigError(`the Data API token is required: set ${token} or ${tokenFile}`);
	}
	if (!/^[\x21-\x7e]+$/.test(value)) throw new StdioConfigError(`${source} ${tokenRule}${source === tokenFile ? ' (one trailing newline is allowed)' : ''}`);
	return { dataApiUrl, token: value, allowRemoteLinks: parseFlag(env[stdioEnvNames.allowRemoteLinks], stdioEnvNames.allowRemoteLinks), timezone: parseTimezone(env[stdioEnvNames.timezone], stdioEnvNames.timezone), allowPermanentDelete: parseFlag(env[stdioEnvNames.allowPermanentDelete], stdioEnvNames.allowPermanentDelete), maxAttachmentBytes: parseAttachmentCap(env[stdioEnvNames.maxAttachmentBytes], stdioEnvNames.maxAttachmentBytes), dataApiTimeoutSeconds: parseTimeout(env[stdioEnvNames.timeout], stdioEnvNames.timeout) };
};
