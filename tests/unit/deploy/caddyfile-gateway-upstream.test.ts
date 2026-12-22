// M3-S6 (docs/test-plans/M3-S6.md, gw-caddy01/02): static guards on the `web` proxy for the headless upstream (ADR-0003 A6 §4):
// the proxy uses no active health check on its upstreams, and any response-header timeout it sets exceeds 90 s, the largest
// CYCLE_QUEUE_TIMEOUT, so a request queued during a cycle is answered by the gateway (200 or its own 503), never by a proxy
// timeout. Both hold for every Caddy file the image ships (deploy/web/Caddyfile and the imported *.caddy snippets).
// gw-caddy03 (ADR-0003 A14 §1, §5): the `/api` upstream is the fixed `headless:8090`; its reverse_proxy sets
// `transport http { dial_timeout 10s }` (as the Joplin Server proxy, ADR-0012), strips Cookie and the Cf-Access-* headers before
// headless (ADR-0002 rule 3) and passes Authorization through (no `header_up -Authorization`).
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
		const proxies: { f: string; block: string }[] = [];
		for (const f of files) {
			const t = text(f);
			for (const m of t.matchAll(/^[ \t]*reverse_proxy[ \t]+(?:http:\/\/)?headless:8090[ \t]*\{[ \t]*$/gm)) proxies.push({ f, block: blockAt(t, (m.index ?? 0) + m[0].lastIndexOf('{')) });
		}
		if (proxies.length === 0) throw new Error('Missing feature (M3-AC11, ADR-0003 A14 §1): no Caddy file has a `reverse_proxy headless:8090 { … }` for /api');
		for (const { f, block } of proxies) {
			const transport = /^[ \t]*transport[ \t]+http[ \t]*\{[ \t]*$/m.exec(block);
			expect({ f, transport: Boolean(transport) }).toEqual({ f, transport: true });
			const tBlock = transport ? blockAt(block, transport.index + transport[0].lastIndexOf('{')) : '';
			expect({ f, dial: /^[ \t]*dial_timeout[ \t]+(\S+)[ \t]*$/m.exec(tBlock)?.[1] }).toEqual({ f, dial: '10s' });
			for (const h of ['Cookie', 'Cf-Access-Jwt-Assertion', 'Cf-Access-Authenticated-User-Email', 'Cf-Access-Client-Secret']) {
				expect({ f, h, stripped: new RegExp(`^[ \\t]*header_up[ \\t]+-${h}[ \\t]*$`, 'mi').test(block) }).toEqual({ f, h, stripped: true });
			}
			expect({ f, authorizationStripped: /^[ \t]*header_up[ \t]+-Authorization\b/mi.test(block) }).toEqual({ f, authorizationStripped: false });
		}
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

