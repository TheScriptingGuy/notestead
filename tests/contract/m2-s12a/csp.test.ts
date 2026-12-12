// M2-AC26 local only, at the container (docs/test-plans/M2-S12a.md §M2-AC26; ADR-0011 "The page's own security"):
// - C01: every response under /tools/plugin-repack/, on and off (page, every asset, unknown paths, HEAD), carries exactly one
//   Content-Security-Policy equal to ADR-0011's string (tests/support/repackHeaders.ts, whose rpk-h-01 shows it can fail);
// - C02: the tool page has no inline script, style, style= or on*= attribute (the CSP would block them), and every src/href is under
//   the prefix or data:, its icon included (so the browser never fetches /favicon.ico).
import { afterAll, beforeAll, describe, expect, test } from '@jest/globals';
import { createStack, teardownStack } from '../support/podman.ts';
import type { Stack } from '../support/podman.ts';
import type { Web } from '../support/services.ts';
import { repackHeaderProblems } from '../../support/repackHeaders.ts';
import { fetchPath, references, resolvedPath, startMode, toolAssetPaths, toolPrefix } from './repackSupport.ts';
import type { Mode } from './repackSupport.ts';

const minute = 60_000;

describe('M2-AC26 the tool\'s CSP and references (contract)', () => {
	let stack: Stack | undefined;
	const webs = new Map<Mode, Web>();

	beforeAll(async () => {
		stack = createStack('rpk-csp', 'm2-s12a');
		webs.set('on', await startMode(stack, 'on', 30));
		webs.set('off', await startMode(stack, 'off', 31));
	}, 10 * minute);

	afterAll(() => {
		teardownStack(stack);
	});

	test('m2-ac26-c01 every response under the prefix, in both modes and for GET and HEAD, has exactly ADR-0011\'s CSP', async () => {
		const page = await fetchPath(webs.get('on') as Web, toolPrefix);
		expect(page.status).toBe(200);
		const paths = [toolPrefix, `${toolPrefix}index.html`, `${toolPrefix}nope.js`, `${toolPrefix}a/b/c`, '/tools/plugin-repack', ...toolAssetPaths(page.text)];
		const seen = [];
		for (const mode of ['on', 'off'] as Mode[]) {
			for (const path of paths) {
				for (const method of ['GET', 'HEAD']) {
					const f = await fetchPath(webs.get(mode) as Web, path, method);
					seen.push({ label: `${mode} ${method} ${path} (${f.status})`, headers: f.res.headers });
				}
			}
		}
		expect(repackHeaderProblems(seen)).toEqual([]);
	});

	test('m2-ac26-c02 the tool page has no inline script, style or handler, and references only its own prefix or data: (an icon included)', async () => {
		const page = await fetchPath(webs.get('on') as Web, toolPrefix);
		expect({ status: page.status, tool: page.text.includes('Plugin file (.jpl)') }).toEqual({ status: 200, tool: true });
		const html = page.text;
		const inlineScripts = [...html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)].filter(m => !/\ssrc\s*=/.test(m[1]) || m[2].trim() !== '').map(m => m[0].slice(0, 80));
		expect(inlineScripts).toEqual([]);
		expect(html.match(/<style\b/gi) ?? []).toEqual([]);
		expect(html.match(/\sstyle\s*=/gi) ?? []).toEqual([]);
		expect(html.match(/\son[a-z]+\s*=/gi) ?? []).toEqual([]);
		const outside = references(html).filter(r => {
			const p = resolvedPath(r.value);
			return p.origin === 'other' || (p.origin === 'same' && !(p.path as string).startsWith(toolPrefix));
		});
		expect(outside).toEqual([]);
		const icons = [...html.matchAll(/<link\b[^>]*\srel\s*=\s*["'][^"']*\bicon\b[^"']*["'][^>]*>/gi)].map(m => m[0]);
		expect(icons.length).toBeGreaterThan(0);
	});
});
