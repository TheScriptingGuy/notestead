// Shared helpers of the M2-S12a contract tests (docs/test-plans/M2-S12a.md §M2-AC22, §M2-AC26, §M2-AC28): `web` containers of the
// image under test in each PLUGIN_REPACKAGER mode, the tool page's references, and fetches with their headers and digests.
import { createHash } from 'node:crypto';
import { request } from '../support/http.ts';
import type { HttpResponse } from '../support/http.ts';
import type { Stack } from '../support/podman.ts';
import { startWeb, webEnvFor } from '../support/services.ts';
import type { Web } from '../support/services.ts';

export const toolPrefix = '/tools/plugin-repack/';
// Static only: Caddy never reaches this address while serving files, and the entrypoint only checks its form.
export const unusedServerUrl = 'http://server.invalid:22300';

export type Mode = 'unset' | 'off' | 'empty' | 'on';
export const modeValue: Record<Mode, string | undefined> = { unset: undefined, off: 'off', empty: '', on: 'on' };

export const startMode = async (stack: Stack, mode: Mode, host: number): Promise<Web> =>
	startWeb(stack, { role: `web-${mode}`, host, env: webEnvFor(unusedServerUrl, mode === 'unset' ? {} : { PLUGIN_REPACKAGER: modeValue[mode] }) });

export interface Fetched { path: string; method: string; status: number; contentType: string; sha256: string; text: string; res: HttpResponse }

export const fetchPath = async (web: Web, path: string, method = 'GET'): Promise<Fetched> => {
	const res = await request({ port: web.port, path, method });
	return {
		path,
		method,
		status: res.status,
		contentType: String(res.headers['content-type'] ?? ''),
		sha256: createHash('sha256').update(res.body).digest('hex'),
		text: res.text,
		res,
	};
};

// Every src= and href= value of an HTML page, in document order.
export const references = (html: string): { attr: string; value: string }[] =>
	[...html.matchAll(/\s(src|href)\s*=\s*("([^"]*)"|'([^']*)')/gi)].map(m => ({ attr: m[1].toLowerCase(), value: m[3] ?? m[4] ?? '' }));

// The script src values of a page.
export const scriptSrcs = (html: string): string[] =>
	[...html.matchAll(/<script\b[^>]*\ssrc\s*=\s*("([^"]*)"|'([^']*)')/gi)].map(m => m[2] ?? m[3] ?? '');

// The path a reference resolves to from the tool page, or undefined for data: (and anything off-origin, which the tests reject).
export const resolvedPath = (value: string): { path?: string; origin: 'same' | 'data' | 'other' } => {
	if (value.startsWith('data:')) return { origin: 'data' };
	const url = new URL(value, `http://web.test${toolPrefix}`);
	return url.origin === 'http://web.test' ? { path: `${url.pathname}${url.search}`, origin: 'same' } : { origin: 'other' };
};

// The same-origin asset paths the tool page references (scripts, styles, icons, images).
export const toolAssetPaths = (html: string): string[] =>
	[...new Set(references(html).map(r => resolvedPath(r.value)).filter(r => r.origin === 'same' && r.path).map(r => r.path as string))]
		.filter(p => p !== toolPrefix).sort();
