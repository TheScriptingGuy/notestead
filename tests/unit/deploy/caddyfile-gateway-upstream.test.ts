// M3-S6 (docs/test-plans/M3-S6.md, gw-caddy01/02): static guards on the `web` proxy for the headless upstream (ADR-0003 A6 §4):
// the proxy uses no active health check on its upstreams, and any response-header timeout it sets exceeds 90 s, the largest
// CYCLE_QUEUE_TIMEOUT, so a request queued during a cycle is answered by the gateway (200 or its own 503), never by a proxy
// timeout. Both hold for every Caddy file the image ships (deploy/web/Caddyfile and the imported *.caddy snippets).
import { describe, expect, test } from '@jest/globals';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { findRepoRoot } from '../../support/repoRoot.ts';

const dir = join(findRepoRoot(), 'deploy', 'web');
const files = ['Caddyfile', ...readdirSync(dir).filter(f => f.endsWith('.caddy'))];
const text = (f: string): string => readFileSync(join(dir, f), 'utf8').split('\n').filter(l => !/^\s*#/.test(l)).join('\n');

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
});
