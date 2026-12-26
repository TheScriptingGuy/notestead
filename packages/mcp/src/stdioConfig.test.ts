import { loadStdioConfig, parseDataApiUrl, StdioConfigError } from './stdioConfig.ts';

const token = 'a1b2c3d4e5f60718293a4b5c6d7e8f90';
const url = 'http://127.0.0.1:41184';

describe('stdio configuration', () => {
	test('a URL and an environment token; a trailing slash is removed', () => {
		expect(loadStdioConfig({ NOTESTEAD_DATA_API_URL: `${url}/`, NOTESTEAD_DATA_API_TOKEN: token })).toEqual({ dataApiUrl: url, token, allowRemoteLinks: false, allowPermanentDelete: false, maxAttachmentBytes: 7_340_032, dataApiTimeoutSeconds: 120, timezone: Intl.DateTimeFormat().resolvedOptions().timeZone });
	});

	test('a token file loses exactly one trailing newline (LF or CRLF), not two', () => {
		const read = (content: string) => (): string => content;
		const env = { NOTESTEAD_DATA_API_URL: url, NOTESTEAD_DATA_API_TOKEN_FILE: '/run/secrets/t' };
		expect(loadStdioConfig(env, read(`${token}\n`)).token).toBe(token);
		expect(loadStdioConfig(env, read(`${token}\r\n`)).token).toBe(token);
		expect(() => loadStdioConfig(env, read(`${token}\n\n`))).toThrow(/NOTESTEAD_DATA_API_TOKEN_FILE/);
		expect(() => loadStdioConfig(env, read(`${token} \n`))).toThrow(/NOTESTEAD_DATA_API_TOKEN_FILE/);
		expect(() => loadStdioConfig(env, read('\n'))).toThrow(/NOTESTEAD_DATA_API_TOKEN_FILE/);
	});

	test('an unreadable token file is refused, naming the variable and the error code only', () => {
		const env = { NOTESTEAD_DATA_API_URL: url, NOTESTEAD_DATA_API_TOKEN_FILE: '/nope/secret-path' };
		const read = (): string => {
			throw Object.assign(new Error('ENOENT: /nope/secret-path'), { code: 'ENOENT' });
		};
		expect(() => loadStdioConfig(env, read)).toThrow('NOTESTEAD_DATA_API_TOKEN_FILE cannot be read (ENOENT)');
	});

	test('missing, both, empty and spaced tokens are refused without echoing the value', () => {
		const base = { NOTESTEAD_DATA_API_URL: url };
		const bad: Record<string, string>[] = [{}, { NOTESTEAD_DATA_API_TOKEN: '' }, { NOTESTEAD_DATA_API_TOKEN: 'ab cd' }, { NOTESTEAD_DATA_API_TOKEN: 'ab\tcd' }, { NOTESTEAD_DATA_API_TOKEN: token, NOTESTEAD_DATA_API_TOKEN_FILE: '/x' }];
		for (const extra of bad) {
			let message = '';
			try {
				loadStdioConfig({ ...base, ...extra }, () => token);
			} catch (error) {
				expect(error).toBeInstanceOf(StdioConfigError);
				message = (error as Error).message;
			}
			expect({ extra, refused: message !== '', named: message.includes('NOTESTEAD_DATA_API_TOKEN'), echoed: message.includes(token) || message.includes('ab cd') }).toEqual({ extra, refused: true, named: true, echoed: false });
		}
	});

	test('the URL must be an absolute http(s) address without user info, query, fragment or path', () => {
		for (const bad of [undefined, '', '127.0.0.1:41184', 'file:///tmp/x', 'ftp://h', 'http://u:p@h:1', 'http://h:1/?a=1', 'http://h:1/#f', 'http://h:1?']) {
			expect(() => parseDataApiUrl(bad)).toThrow(/NOTESTEAD_DATA_API_URL/);
		}
		expect(parseDataApiUrl('https://notes.example.test:8443/')).toBe('https://notes.example.test:8443');
	});

	test('a path prefix of plain segments is kept, with one trailing slash removed', () => {
		expect(parseDataApiUrl('http://h:8080/api')).toBe('http://h:8080/api');
		expect(parseDataApiUrl('http://h:8080/api/')).toBe('http://h:8080/api');
		expect(parseDataApiUrl('https://n.example.test/a/b-c_d~e.f/')).toBe('https://n.example.test/a/b-c_d~e.f');
	});

	test('a bad prefix is refused, naming the variable and not echoing it', () => {
		for (const bad of ['http://h:8080/api/../x', 'http://h:8080/a%2Fb', 'http://h:8080/%61pi', 'http://h:8080//api', 'http://h:8080/api//', 'http://h:8080/./api', 'http://h:8080/api\\x', 'http://h:8080/a b', 'http://h:8080/..']) {
			let message = '';
			try {
				parseDataApiUrl(bad);
			} catch (error) {
				message = (error as Error).message;
			}
			expect({ bad, named: message.includes('NOTESTEAD_DATA_API_URL'), echoed: message.includes('/api') || message.includes('%2F') }).toEqual({ bad, named: true, echoed: false });
		}
	});
});
