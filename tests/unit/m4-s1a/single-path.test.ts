// M4-AC19 "single path" (docs/test-plans/M4-S1a.md; ADR-0013, ADR-0004 R-M4 §6), static. The gateway's `escapeJsonBody`
// (packages/headless, ADR-0003 A14 §6) is out of scope (R-M4 §6).
//   sp01 no module of packages/mcp sends an HTTP request itself: no fetch(), no http(s).request/get, no undici, axios, got or
//        node-fetch import, and no net/tls socket module. Its Data API requests go through packages/data-api-client. Control: the scan finds the
//        same patterns in a planted line, so it is not vacuous.
//   sp02 packages/data-api-client has one transport: fetch is called in exactly one module, and JSON.stringify appears only in the
//        module that defines toAsciiJson (one encoder for every JSON body).
//   sp03 packages/mcp depends on packages/data-api-client and never on packages/headless; packages/headless depends on both
//        (R-M4 §1, the dependency direction).
//   sp04 packages/mcp never hands an AI client's raw request bytes on: no module of it passes the incoming request (`req`) or
//        a raw body buffer to the client or to fetch (pipe(), the request stream as a body).
import { describe, expect, test } from '@jest/globals';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { grepSources, repo, sourcesUnder } from './support.ts';

const mcpSrc = join(repo, 'packages', 'mcp', 'src');
const clientSrc = join(repo, 'packages', 'data-api-client', 'src');
// fetch(); http(s).request/get; `import { request | get } from 'node:http(s)'`; an HTTP client library; a raw socket module.
// (The server side is allowed: node:http types, the SDK's server transport.)
const senders = /\bfetch\s*\(|\b(?:http|https)\.(?:request|get)\s*\(|import\s*(?:type\s*)?\{[^}]*\b(?:request|get)\b[^}]*\}\s*from\s*['"]node:https?['"]|['"](?:undici|axios|got|node-fetch)['"]|from\s+['"]node:(?:net|tls)['"]/;

const existing = (dir: string, what: string): string[] => {
	const files = sourcesUnder(dir);
	if (files.length === 0) throw new Error(`Missing seam (docs/test-plans/M4-S1a.md §Seams): ${what} has no source files`);
	return files;
};

const manifest = (pkg: string): { name?: string; dependencies?: Record<string, string>; devDependencies?: Record<string, string> } => {
	const path = join(repo, 'packages', pkg, 'package.json');
	if (!existsSync(path)) throw new Error(`Missing seam (M4-S1a §Seams): packages/${pkg}/package.json does not exist`);
	return JSON.parse(readFileSync(path, 'utf8')) as { name?: string; dependencies?: Record<string, string>; devDependencies?: Record<string, string> };
};

describe('M4-AC19 one path for Data API requests (static)', () => {
	test('sp01 no module of packages/mcp sends an HTTP request itself; control: the pattern catches a planted sender', () => {
		const files = existing(mcpSrc, 'packages/mcp/src');
		expect(grepSources(files, senders)).toEqual([]);
		for (const planted of ['await fetch(url)', 'http.request(opts)', "import { request } from 'node:http';", "import axios from 'axios';"]) expect({ planted, caught: senders.test(planted) }).toEqual({ planted, caught: true });
	});

	test('sp02 packages/data-api-client calls fetch in one module and JSON.stringify only where toAsciiJson is defined', () => {
		const files = existing(clientSrc, 'packages/data-api-client/src');
		const fetchFiles = [...new Set(grepSources(files, /\bfetch\s*\(/).map(h => h.file))];
		expect(fetchFiles).toHaveLength(1);
		const encoderFiles = files.filter(f => /\b(?:export\s+(?:const|function)\s+toAsciiJson|toAsciiJson\s*=)/.test(readFileSync(f, 'utf8')));
		expect(encoderFiles).toHaveLength(1);
		const stringifyFiles = [...new Set(grepSources(files, /\bJSON\.stringify\s*\(/).map(h => h.file))];
		expect(stringifyFiles.filter(f => !encoderFiles.some(e => e.endsWith(f)))).toEqual([]);
	});

	test('sp03 dependency direction: mcp → data-api-client, never → headless; headless → mcp and data-api-client', () => {
		const mcp = manifest('mcp');
		const client = manifest('data-api-client');
		const headless = manifest('headless');
		// M5-S7 (docs/test-plans/M5-S7.md Q4): a published notestead-mcp may bundle data-api-client into its build and list it under
		// devDependencies, so the direction counts both lists. "Never → headless" is checked over both too.
		const deps = (m: { dependencies?: Record<string, string>; devDependencies?: Record<string, string> }): string[] => [...Object.keys(m.dependencies ?? {}), ...Object.keys(m.devDependencies ?? {})];
		expect({
			mcpUsesClient: deps(mcp).includes(String(client.name)),
			mcpUsesHeadless: deps(mcp).includes(String(headless.name)),
			clientUsesHeadless: deps(client).includes(String(headless.name)),
			headlessUsesMcp: deps(headless).includes(String(mcp.name)),
			headlessUsesClient: deps(headless).includes(String(client.name)),
		}).toEqual({ mcpUsesClient: true, mcpUsesHeadless: false, clientUsesHeadless: false, headlessUsesMcp: true, headlessUsesClient: true });
		const imports = grepSources([...existing(mcpSrc, 'packages/mcp/src'), ...existing(clientSrc, 'packages/data-api-client/src')], /from\s+['"][^'"]*(?:packages\/headless|\bheadless\/)/);
		expect(imports).toEqual([]);
	});

	test('sp04 packages/mcp never passes the incoming request stream or its raw bytes on (no pipe of req, no req as a body)', () => {
		const files = existing(mcpSrc, 'packages/mcp/src');
		expect(grepSources(files, /\breq(?:uest)?\.pipe\s*\(|\bbody\s*:\s*req(?:uest)?\b|\bduplex\s*:/)).toEqual([]);
	});
});
