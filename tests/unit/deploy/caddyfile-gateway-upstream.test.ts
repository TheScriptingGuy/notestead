// M3-S6 (docs/test-plans/M3-S6.md, gw-caddy01/02): static guards on the `web` proxy for the headless upstream (ADR-0003 A6 §4):
// the proxy uses no active health check on its upstreams, and any response-header timeout it sets exceeds 90 s, the largest
// CYCLE_QUEUE_TIMEOUT, so a request queued during a cycle is answered by the gateway (200 or its own 503), never by a proxy
// timeout. Both hold for every Caddy file the image ships (deploy/web/Caddyfile and the imported *.caddy snippets).
// gw-caddy03 (ADR-0003 A14 §1, §5): the `/api` upstream is the fixed `headless:8090`; its reverse_proxy sets
// `transport http { dial_timeout 10s }` (as the Joplin Server proxy, ADR-0012), strips Cookie and the Cf-Access-* headers before
// headless (ADR-0002 rule 3) and passes Authorization through (no `header_up -Authorization`).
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
});
