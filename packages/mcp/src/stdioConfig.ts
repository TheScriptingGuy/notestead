// The stdio bin's configuration (ADR-0004 R-S1b §2). NOTESTEAD_DATA_API_URL is an absolute http(s) address, `scheme://host[:port]` (a
// trailing `/` is removed), and exactly one of NOTESTEAD_DATA_API_TOKEN or NOTESTEAD_DATA_API_TOKEN_FILE holds the Data API token. From a
// file, exactly one trailing `\n` or `\r\n` is removed (as every secret file, ADR-0003 A14 §3). The token must then be visible ASCII.
// Every message names the variable and the rule, never a value.
import { readFileSync } from 'node:fs';

export class StdioConfigError extends Error {}

export interface StdioConfig {
	// No trailing `/`.
	dataApiUrl: string;
	token: string;
}

export const stdioEnvNames = { url: 'NOTESTEAD_DATA_API_URL', token: 'NOTESTEAD_DATA_API_TOKEN', tokenFile: 'NOTESTEAD_DATA_API_TOKEN_FILE' } as const;

const stripOneNewline = (text: string): string => {
	if (text.endsWith('\r\n')) return text.slice(0, -2);
	if (text.endsWith('\n')) return text.slice(0, -1);
	return text;
};

const tokenRule = 'must be one or more visible ASCII characters without spaces';

export const parseDataApiUrl = (raw: string | undefined): string => {
	const name = stdioEnvNames.url;
	if (raw === undefined || raw === '') throw new StdioConfigError(`${name} is required: the Data API address, for example http://127.0.0.1:41184`);
	let url: URL;
	try {
		url = new URL(raw);
	} catch {
		throw new StdioConfigError(`${name} must be an absolute http:// or https:// URL, for example http://127.0.0.1:41184`);
	}
	if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new StdioConfigError(`${name} must be an absolute http:// or https:// URL`);
	if (url.username !== '' || url.password !== '' || raw.includes('@')) throw new StdioConfigError(`${name} must not contain user info`);
	if (url.search !== '' || url.hash !== '' || raw.includes('?') || raw.includes('#')) throw new StdioConfigError(`${name} must not contain a query or a fragment`);
	if (url.pathname !== '/') throw new StdioConfigError(`${name} must be scheme://host[:port] without a path`);
	return url.origin;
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
	return { dataApiUrl, token: value };
};
