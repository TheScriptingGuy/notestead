// M4-AC19 "single path" (docs/test-plans/M4-S1a.md; ADR-0013, ADR-0004 R-M4 §6), static. The gateway's `escapeJsonBody`
// (packages/headless, ADR-0003 A14 §6) is out of scope (R-M4 §6). Since ADR-0006 R-M5-S7 §12 the Data API client is a module of
// notestead-mcp (packages/mcp/src/data-api-client, exported as `notestead-mcp/data-api-client`), not a workspace of its own.
//   sp01 no module of packages/mcp outside its client sends an HTTP request itself: no fetch(), no http(s).request/get, no undici,
//        axios, got or node-fetch import, and no net/tls socket module. Its Data API requests go through the client. Control: the
//        scan finds the same patterns in a planted line, so it is not vacuous; and the client directory is not empty (it is the
//        part excluded).
//   sp02 the client has one transport: fetch is called in exactly one module, and JSON.stringify appears only in the module that
//        defines toAsciiJson (one encoder for every JSON body).
//   sp03 the dependency direction (R-M4 §1, R-M5-S7 §12): no workspace is named data-api-client; packages/mcp depends on no other
//        workspace of ours (dependencies or devDependencies) and imports nothing from packages/headless; packages/headless depends
//        on notestead-mcp; the client's modules import nothing from the rest of packages/mcp (relative imports stay in its
//        directory), so it stays one module that mcp and headless share.
//   sp04 packages/mcp never hands an AI client's raw request bytes on: no module of it outside the client passes the incoming
//        request (`req`) or a raw body buffer to the client or to fetch (pipe(), the request stream as a body).
import { describe, expect, test } from '@jest/globals';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { workspaceNames } from '../../support/npmPackage.ts';
import { clientSourceDir } from '../../support/workspaces.ts';
import { importsIn } from '../../support/importGuard.ts';
import { grepSources, repo, sourcesUnder } from './support.ts';

const mcpSrc = join(repo, 'packages', 'mcp', 'src');
const clientSrc = clientSourceDir(repo);
const inClient = (file: string): boolean => file === clientSrc || file.startsWith(`${clientSrc}${sep}`);
// fetch(); http(s).request/get; `import { request | get } from 'node:http(s)'`; an HTTP client library; a raw socket module.
// (The server side is allowed: node:http types, the SDK's server transport.)
const senders = /\bfetch\s*\(|\b(?:http|https)\.(?:request|get)\s*\(|import\s*(?:type\s*)?\{[^}]*\b(?:request|get)\b[^}]*\}\s*from\s*['"]node:https?['"]|['"](?:undici|axios|got|node-fetch)['"]|from\s+['"]node:(?:net|tls)['"]/;

const existing = (dir: string, what: string): string[] => {
	const files = sourcesUnder(dir);
	if (files.length === 0) throw new Error(`Missing seam (docs/test-plans/M4-S1a.md §Seams): ${what} has no source files`);
	return files;
};

// packages/mcp's own modules, the client excluded (sp01, sp04: the client is the one module that sends).
const mcpOwn = (): string[] => existing(mcpSrc, 'packages/mcp/src').filter(f => !inClient(f));

const manifest = (pkg: string): { name?: string; dependencies?: Record<string, string>; devDependencies?: Record<string, string> } => {
	const path = join(repo, 'packages', pkg, 'package.json');
	if (!existsSync(path)) throw new Error(`Missing seam (M4-S1a §Seams): packages/${pkg}/package.json does not exist`);
	return JSON.parse(readFileSync(path, 'utf8')) as { name?: string; dependencies?: Record<string, string>; devDependencies?: Record<string, string> };
};

describe('M4-AC19 one path for Data API requests (static)', () => {
	test('sp01 no module of packages/mcp outside its client sends an HTTP request itself; control: the pattern catches a planted sender', () => {
		existing(clientSrc, 'packages/mcp/src/data-api-client');
		expect(grepSources(mcpOwn(), senders)).toEqual([]);
		for (const planted of ['await fetch(url)', 'http.request(opts)', "import { request } from 'node:http';", "import axios from 'axios';"]) expect({ planted, caught: senders.test(planted) }).toEqual({ planted, caught: true });
	});

	test('sp02 the client (packages/mcp/src/data-api-client) calls fetch in one module and JSON.stringify only where toAsciiJson is defined', () => {
		const files = existing(clientSrc, 'packages/mcp/src/data-api-client');
		const fetchFiles = [...new Set(grepSources(files, /\bfetch\s*\(/).map(h => h.file))];
		expect(fetchFiles).toHaveLength(1);
		const encoderFiles = files.filter(f => /\b(?:export\s+(?:const|function)\s+toAsciiJson|toAsciiJson\s*=)/.test(readFileSync(f, 'utf8')));
		expect(encoderFiles).toHaveLength(1);
		const stringifyFiles = [...new Set(grepSources(files, /\bJSON\.stringify\s*\(/).map(h => h.file))];
		expect(stringifyFiles.filter(f => !encoderFiles.some(e => e.endsWith(f)))).toEqual([]);
	});

	test('sp03 dependency direction: no data-api-client workspace; mcp → no workspace, never headless; headless → mcp; the client is self-contained', () => {
		const mcp = manifest('mcp');
		const headless = manifest('headless');
		const ours = workspaceNames(repo);
		const deps = (m: { dependencies?: Record<string, string>; devDependencies?: Record<string, string> }): string[] => [...Object.keys(m.dependencies ?? {}), ...Object.keys(m.devDependencies ?? {})];
		expect({
			clientWorkspace: ours.includes('data-api-client') || existsSync(join(repo, 'packages', 'data-api-client', 'package.json')),
			mcpUsesWorkspaces: deps(mcp).filter(d => ours.includes(d)),
			headlessUsesMcp: Object.keys(headless.dependencies ?? {}).includes(String(mcp.name)),
		}).toEqual({ clientWorkspace: false, mcpUsesWorkspaces: [], headlessUsesMcp: true });
		const imports = grepSources(existing(mcpSrc, 'packages/mcp/src'), /from\s+['"][^'"]*(?:packages\/headless|\bheadless\/)|from\s+['"]headless['"]/);
		expect(imports).toEqual([]);
		// The client's relative imports stay inside its directory (it never reaches into the MCP server's modules).
		const clientFiles = existing(clientSrc, 'packages/mcp/src/data-api-client');
		const leaving = clientFiles.flatMap(file => importsIn(readFileSync(file, 'utf8')).filter(i => i.specifier.startsWith('.'))
			.filter(i => !inClient(resolve(dirname(file), i.specifier)))
			.map(i => `${relative(repo, file)}: ${i.specifier}`));
		expect(leaving).toEqual([]);
	});

	test('sp04 packages/mcp never passes the incoming request stream or its raw bytes on (no pipe of req, no req as a body)', () => {
		expect(grepSources(mcpOwn(), /\breq(?:uest)?\.pipe\s*\(|\bbody\s*:\s*req(?:uest)?\b|\bduplex\s*:/)).toEqual([]);
	});
});
