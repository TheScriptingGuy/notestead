// M3-S6 (docs/test-plans/M3-S6.md, gw-caddy01/02): static guards on the `web` proxy for the headless upstream (ADR-0003 A6 §4):
// the proxy uses no active health check on its upstreams, and any response-header timeout it sets exceeds 90 s, the largest
// CYCLE_QUEUE_TIMEOUT, so a request queued during a cycle is answered by the gateway (200 or its own 503), never by a proxy
// timeout. Both hold for every Caddy file the image ships (deploy/web/Caddyfile and the imported *.caddy snippets).
// gw-caddy03 (ADR-0003 A14 §1, §5): the `/api` upstream is the fixed `headless:8090`; its reverse_proxy sets
// `transport http { dial_timeout 10s }` (as the Joplin Server proxy, ADR-0012), strips Cookie and the Cf-Access-* headers before
// headless (ADR-0002 rule 3) and passes Authorization through (no `header_up -Authorization`).
//   M5-S4 (docs/test-plans/M5-S4.md, gw-caddy03 snippet resolution): the block is read with its `import <snippet>` lines expanded from
//   the `(name) { … }` snippets of the same files, recursively, so stripping can live in one shared snippet (strip_access_headers, M5-AC18,
//   which also drops Cf-Access-Client-Id). An undefined snippet or a cycle is an error, never a pass. gw-caddy03-sn00 and
//   gw-caddy03-n1..n5 prove the resolution on inline files: inlined and imported pass; NEG the import removed, a header missing from
//   the snippet, an undefined snippet, a cycle, Authorization stripped through a snippet.
// gw-caddy04 (ADR-0003 A14 §9; the lead's M3-S6a r1 finding C5): every `request>uri` log filter of every Caddy file drops the query
// of /api and /mcp whatever the spelling of the path: Caddy's `path` matcher compares case-insensitively and on the unescaped path
// (so `/API/…` and `/%61pi/…` reach the gateway with the gateway token), and the token can be in the query under any route. The
// filter's regexps are applied in order with Caddy's semantics (Go RE2, replace all, `$1`), here emulated in JS: a leading `(?i)`
// becomes the `i` flag. Dot-segment spellings (`/./api`, `/x/../api`, `/joplin-server/%2e%2e/api`, …) are in the list too (VERIFY r2):
// Caddy cleans them before matching. **Control:** the plain spellings lose their query too, and a /joplin-server URI keeps its non-token query.
import { describe, expect, test } from '@jest/globals';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { findRepoRoot } from '../../support/repoRoot.ts';

const dir = join(findRepoRoot(), 'deploy', 'web');
const files = ['Caddyfile', ...readdirSync(dir).filter(f => f.endsWith('.caddy'))];
const text = (f: string): string => readFileSync(join(dir, f), 'utf8').split('\n').filter(l => !/^\s*#/.test(l)).join('\n');

// The text of the `{ … }` block that opens at `open` (index of the `{`), braces matched.
const blockAt = (body: string, open: number): string => {
	let depth = 0;
	for (let i = open; i < body.length; i++) {
		if (body[i] === '{') depth++;
		else if (body[i] === '}' && --depth === 0) return body.slice(open + 1, i);
	}
	throw new Error('unbalanced braces');
};

// `(name) { … }` snippets at the top level of the given files.
const snippetsOf = (texts: string[]): Map<string, string> => {
	const m = new Map<string, string>();
	for (const t of texts) {
		for (const s of t.matchAll(/^\(([A-Za-z0-9_-]+)\)[ \t]*\{[ \t]*$/gm)) m.set(s[1], blockAt(t, (s.index ?? 0) + s[0].lastIndexOf('{')));
	}
	return m;
};

// A block with every `import <snippet>` line replaced by the snippet's body, recursively. File imports (`import x.caddy`) are not snippets
// and stay as they are; a bare name that is no snippet, or a cycle, throws.
const expandImports = (block: string, snippets: Map<string, string>, seen: string[] = []): string => block.replace(/^[ \t]*import[ \t]+([A-Za-z0-9_-]+)[ \t]*$/gm, (_line, name: string) => {
	const body = snippets.get(name);
	if (body === undefined) throw new Error(`import of an undefined snippet ${JSON.stringify(name)}`);
	if (seen.includes(name)) throw new Error(`snippet import cycle ${[...seen, name].join(' -> ')}`);
	return expandImports(body, snippets, [...seen, name]);
});

const stripped = ['Cookie', 'Cf-Access-Jwt-Assertion', 'Cf-Access-Authenticated-User-Email', 'Cf-Access-Client-Id', 'Cf-Access-Client-Secret'];

// gw-caddy03 over {f, text} pairs: one finding per broken rule of each `reverse_proxy headless:8090 { … }`.
const headlessProxyFindings = (sources: { f: string; t: string }[]): string[] => {
	const snippets = snippetsOf(sources.map(s => s.t));
	const out: string[] = [];
	let proxies = 0;
	for (const { f, t } of sources) {
		for (const m of t.matchAll(/^[ \t]*reverse_proxy[ \t]+(?:http:\/\/)?headless:8090[ \t]*\{[ \t]*$/gm)) {
			proxies++;
			let block: string;
			try {
				block = expandImports(blockAt(t, (m.index ?? 0) + m[0].lastIndexOf('{')), snippets);
			} catch (e) {
				out.push(`${f}: ${(e as Error).message}`);
				continue;
			}
			const transport = /^[ \t]*transport[ \t]+http[ \t]*\{[ \t]*$/m.exec(block);
			const tBlock = transport ? blockAt(block, transport.index + transport[0].lastIndexOf('{')) : '';
			if (!transport) out.push(`${f}: no transport http block`);
			const dial = /^[ \t]*dial_timeout[ \t]+(\S+)[ \t]*$/m.exec(tBlock)?.[1];
			if (dial !== '10s') out.push(`${f}: dial_timeout ${String(dial)}, not 10s`);
			for (const h of stripped) if (!new RegExp(`^[ \\t]*header_up[ \\t]+-${h}[ \\t]*$`, 'mi').test(block)) out.push(`${f}: ${h} not stripped`);
			if (/^[ \t]*header_up[ \t]+-Authorization\b/mi.test(block)) out.push(`${f}: Authorization stripped`);
		}
	}
	if (proxies === 0) out.push('Missing feature (M3-AC11, ADR-0003 A14 §1): no Caddy file has a `reverse_proxy headless:8090 { … }` for /api');
	return out;
};

const seconds = (value: string): number => {
	const m = /^(\d+(?:\.\d+)?)(ms|s|m|h)$/.exec(value);
	if (!m) throw new Error(`unsupported duration ${JSON.stringify(value)}`);
	return Number(m[1]) * ({ ms: 0.001, s: 1, m: 60, h: 3600 } as Record<string, number>)[m[2]];
};

describe('deploy/web Caddy files: the headless upstream (ADR-0003 A6 §4)', () => {
	test('gw-caddy01 GUARD no active health check on any reverse_proxy (health_uri, health_path, health_interval …)', () => {
		expect(files).toContain('Caddyfile');
		for (const f of files) expect({ f, active: /^\s*health_(uri|path|port|interval|timeout|status|body|headers|passes|fails|method|request_body|follow_redirects)\b/m.test(text(f)) }).toEqual({ f, active: false });
	});

	test('gw-caddy02 GUARD every response_header_timeout exceeds 90 s', () => {
		for (const f of files) {
			for (const m of text(f).matchAll(/^\s*response_header_timeout\s+(\S+)\s*$/gm)) expect({ f, seconds: seconds(m[1]) > 90 }).toEqual({ f, seconds: true });
		}
	});

	test('gw-caddy03 the /api upstream: reverse_proxy headless:8090 with dial_timeout 10s, Cookie and Cf-Access-* stripped, Authorization kept', () => {
		expect(headlessProxyFindings(files.map(f => ({ f, t: text(f) })))).toEqual([]);
	});

	const snippet = (lines: string[]): string => ['(strip) {', ...lines.map(l => `\t${l}`), '}'].join('\n');
	const proxy = (inner: string[]): string => [':8080 {', '\treverse_proxy headless:8090 {', ...inner.map(l => `\t\t${l}`), '\t\ttransport http {', '\t\t\tdial_timeout 10s', '\t\t}', '\t}', '}'].join('\n');
	const strips = stripped.map(h => `header_up -${h}`);

	test('gw-caddy03-sn00 the stripping inlined, or imported from a snippet (also nested), passes', () => {
		expect({
			inlined: headlessProxyFindings([{ f: 'C', t: proxy(strips) }]),
			imported: headlessProxyFindings([{ f: 'C', t: `${snippet(strips)}\n${proxy(['import strip'])}` }]),
			nested: headlessProxyFindings([{ f: 'C', t: `(inner) {\n\t${strips.join('\n\t')}\n}\n${snippet(['import inner'])}\n${proxy(['import strip'])}` }]),
		}).toEqual({ inlined: [], imported: [], nested: [] });
	});

	test.each([
		['gw-caddy03-n1 NEG the /api block no longer imports the snippet', `${snippet(strips)}\n${proxy([])}`, /Cookie not stripped/],
		['gw-caddy03-n2 NEG the snippet lost a header', `${snippet(strips.filter(l => !l.endsWith('Client-Id')))}\n${proxy(['import strip'])}`, /Cf-Access-Client-Id not stripped/],
		['gw-caddy03-n3 NEG an import of an undefined snippet', proxy(['import nosuch', ...strips]), /undefined snippet "nosuch"/],
		['gw-caddy03-n4 NEG a snippet import cycle', `(a) {\n\timport b\n}\n(b) {\n\timport a\n}\n${proxy(['import a', ...strips])}`, /cycle a -> b -> a/],
		['gw-caddy03-n5 NEG Authorization stripped through a snippet', `${snippet([...strips, 'header_up -Authorization'])}\n${proxy(['import strip'])}`, /Authorization stripped/],
	] as [string, string, RegExp][])('%s', (_what, caddy, finding) => {
		const f = headlessProxyFindings([{ f: 'C', t: caddy }]);
		expect({ found: f.some(x => finding.test(x)), f }).toEqual({ found: true, f: expect.any(Array) });
	});

	test('gw-caddy04 C5 every request>uri log filter drops the query of /api and /mcp in any case or percent-escaped spelling; control', () => {
		// Caddyfile tokens: whitespace-separated, a "…" or `…` token kept whole.
		const tokens = (line: string): string[] => [...line.matchAll(/"((?:[^"\\]|\\.)*)"|`([^`]*)`|(\S+)/g)].map(m => m[1] !== undefined ? m[1].replace(/\\(.)/g, '$1') : m[2] ?? m[3]);
		const filters: { f: string; steps: { re: RegExp; to: string }[] }[] = [];
		for (const f of files) {
			const t = text(f);
			for (const m of t.matchAll(/^[ \t]*request>uri[ \t]+(\S+)(.*)$/gm)) {
				const kind = m[1];
				const steps: { re: RegExp; to: string }[] = [];
				const lines = kind === 'multi_regexp' ? blockAt(t, (m.index ?? 0) + m[0].lastIndexOf('{')).split('\n').map(l => l.trim()).filter(Boolean).map(l => tokens(l)) : [[kind, ...tokens(m[2])]];
				for (const parts of lines) {
					if (parts[0] === 'query') continue;
					if (parts[0] !== 'regexp' || parts.length !== 3) throw new Error(`gw-caddy04 cannot read the request>uri filter line ${JSON.stringify(parts.join(' '))} in ${f}`);
					const lead = /^\(\?([imsU]+)\)/.exec(parts[1]);
					const flags = lead ? lead[1] : '';
					if (/[U]/.test(flags)) throw new Error(`gw-caddy04 does not emulate the RE2 flag U (${f})`);
					steps.push({ re: new RegExp(lead ? parts[1].slice(lead[0].length) : parts[1], `g${flags}`), to: parts[2] });
				}
				filters.push({ f, steps });
			}
		}
		expect(filters.length).toBeGreaterThanOrEqual(2);
		const secret = 'nstc5secret0123456789abcdef';
		const apply = (steps: { re: RegExp; to: string }[], uri: string): string => steps.reduce((u, { re, to }) => u.replace(re, to), uri);
		const mustDrop = [
			`/api/search?query=${secret}`, `/api?token=${secret}`, `/mcp?q=${secret}`,
			`/API/search?query=${secret}`, `/Api/notes?token=${secret}`, `/aPI?q=${secret}`, `/%61pi/notes?%74oken=${secret}`,
			`/%61PI/search?query=${secret}`, `/%41%50%49/notes?q=${secret}`, `/MCP?q=${secret}`, `/%6Dcp?q=${secret}`, `/%6dCP?q=${secret}`,
			`//api/search?query=${secret}`, `/api/../api/notes?q=${secret}`,
			// Dot segments (VERIFY r2): Caddy 2.11.6's path matcher cleans them, so each of these reaches the gateway (QA probe on the
			// pinned base image, docs/test-plans/M3-S6.md §Results r2).
			`/./api/notes?q=${secret}`, `/%2e/api/notes?q=${secret}`, `/%2E/API?q=${secret}`, `/x/../api/notes?q=${secret}`,
			`/x/%2e%2e/api/search?query=${secret}`, `/x/%2E%2E/API?q=${secret}`, `/x/./../api?q=${secret}`, `/%2e%2e/api/notes?q=${secret}`,
			`/joplin-server/../api/notes?token=${secret}`, `/joplin-server/%2e%2e/api/notes?q=${secret}`, `/x/../mcp?q=${secret}`, `/./MCP?q=${secret}`,
		];
		for (const { f, steps } of filters) {
			const leaks = mustDrop.filter(uri => {
				const out = apply(steps, uri);
				return out.includes('?') || out.includes(secret);
			});
			expect({ f, leaks }).toEqual({ f, leaks: [] });
			// Control: a /joplin-server URI keeps its query, only the token's value redacted (M1-AC10).
			expect({ f, out: apply(steps, `/joplin-server/api/ping?keep=1&token=${secret}`) }).toEqual({ f, out: '/joplin-server/api/ping?keep=1&token=REDACTED' });
		}
	});
});

