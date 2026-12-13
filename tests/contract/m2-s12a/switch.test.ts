// M2-AC22 off by default, at the container (docs/test-plans/M2-S12a.md §M2-AC22, I4, ruling R4; ADR-0011 decision 1). Own `web`
// containers of the image under test (the M1-AC34 pattern), one per PLUGIN_REPACKAGER mode:
// - C01 unset, C02 `off` and empty: every path under /tools/plugin-repack/ answers 200 with one fixed "turned off" page (one
//   sha256, text/html, no <script>, names PLUGIN_REPACKAGER), also every asset path the `on` tool page references, by GET and HEAD;
//   the bare /tools/plugin-repack answers the off page or a redirect to the slash path;
// - C03 `on` (the positive control): the tool page, whose scripts all lie under the prefix and are JavaScript; `/` is unchanged;
// - C04 any other non-empty value, compared exactly (case-sensitive, untrimmed): exit 64 naming the variable and the value, before
//   Caddy starts; the positive controls are C02/C03 on the same image;
// - C05 no response under the prefix, in any mode, carries Clear-Site-Data.
import { afterAll, beforeAll, describe, expect, test } from '@jest/globals';
import { request } from '../support/http.ts';
import { containerLogs, containerName, containerState, createStack, hostPort, podman, runId, runLabel, teardownStack, testLabel, waitFor, webImageInfo } from '../support/podman.ts';
import type { Stack } from '../support/podman.ts';
import { hardening, webEnvFor } from '../support/services.ts';
import type { Web } from '../support/services.ts';
import { fetchPath, scriptSrcs, startMode, toolAssetPaths, toolPrefix, unusedServerUrl } from './repackSupport.ts';
import type { Fetched, Mode } from './repackSupport.ts';

const minute = 60_000;
const offModes: Mode[] = ['unset', 'off', 'empty'];

// A Caddy log line: JSON with a level (as M1-AC34).
const caddyLines = (log: string): string[] => log.split('\n').filter(l => {
	try {
		return typeof (JSON.parse(l) as { level?: unknown }).level === 'string';
	} catch {
		return false;
	}
});

describe('M2-AC22 the PLUGIN_REPACKAGER switch (contract)', () => {
	let stack: Stack | undefined;
	const webs = new Map<Mode, Web>();
	// The `on` container's tool page and the asset paths it references ([] while the page is missing).
	const onTool = async (): Promise<{ page: Fetched; paths: string[] }> => {
		const page = await fetchPath(webs.get('on') as Web, toolPrefix);
		return { page, paths: page.status === 200 ? toolAssetPaths(page.text) : [] };
	};

	const get = async (mode: Mode, path: string, method = 'GET'): Promise<Fetched> => {
		return fetchPath(webs.get(mode) as Web, path, method);
	};

	beforeAll(async () => {
		stack = createStack('rpk-switch', 'm2-s12a');
		let host = 20;
		for (const mode of ['on', ...offModes] as Mode[]) webs.set(mode, await startMode(stack, mode, host++));
	}, 10 * minute);

	afterAll(() => {
		teardownStack(stack);
	});

	test('m2-ac22-c03 on: /tools/plugin-repack/ is the tool page; its scripts lie under the prefix and are JavaScript; / is upstream\'s page (positive control)', async () => {
		const page = await get('on', toolPrefix);
		expect({ status: page.status, html: page.contentType.startsWith('text/html') }).toEqual({ status: 200, html: true });
		expect(page.text).toContain('Plugin file (.jpl)');
		const scripts = scriptSrcs(page.text);
		expect(scripts.length).toBeGreaterThan(0);
		for (const src of scripts) {
			const path = new URL(src, `http://web.test${toolPrefix}`).pathname;
			expect({ src, underPrefix: path.startsWith(toolPrefix) }).toEqual({ src, underPrefix: true });
			const js = await get('on', path);
			expect({ path, status: js.status, javascript: /javascript/.test(js.contentType) }).toEqual({ path, status: 200, javascript: true });
		}
		const rootOn = await fetchPath(webs.get('on') as Web, '/');
		const rootOff = await fetchPath(webs.get('unset') as Web, '/');
		expect(rootOn.status).toBe(200);
		expect(rootOn.sha256).toBe(rootOff.sha256);
	});

	for (const mode of offModes) {
		const id = mode === 'unset' ? 'm2-ac22-c01' : 'm2-ac22-c02';
		test(`${id} ${mode}: every path under the prefix (the tool's own asset paths too) answers the one fixed off page, by GET and HEAD`, async () => {
			const tool = await onTool();
			const probes = [toolPrefix, `${toolPrefix}index.html`, `${toolPrefix}nope.js`, `${toolPrefix}a/b/c`, `${toolPrefix}?x=1`, ...tool.paths];
			const digests = new Set<string>();
			for (const path of probes) {
				const g = await get(mode, path);
				expect({ mode, path, status: g.status, html: g.contentType.startsWith('text/html') }).toEqual({ mode, path, status: 200, html: true });
				digests.add(g.sha256);
				const h = await get(mode, path, 'HEAD');
				expect({ mode, path, method: 'HEAD', status: h.status, html: h.contentType.startsWith('text/html') }).toEqual({ mode, path, method: 'HEAD', status: 200, html: true });
			}
			expect({ mode, distinctBodies: digests.size }).toEqual({ mode, distinctBodies: 1 });
			const off = await get(mode, toolPrefix);
			expect(off.text).not.toMatch(/<script/i);
			expect(off.text).toContain('turned off');
			expect(off.text).toContain('PLUGIN_REPACKAGER');
			expect(off.sha256).not.toBe(tool.page.sha256);

			const bare = await get(mode, '/tools/plugin-repack');
			if (bare.status >= 300 && bare.status < 400) {
				expect(new URL(String(bare.res.headers.location ?? ''), 'http://web.test').pathname).toBe(toolPrefix);
			} else {
				expect({ status: bare.status, sameAsOffPage: bare.sha256 === off.sha256 }).toEqual({ status: 200, sameAsOffPage: true });
			}
		});
	}

	test('m2-ac22-c04 any other non-empty value (case, whitespace, other words) stops the container with 64, naming the variable and the value, before Caddy starts', async () => {
		if (!stack) throw new Error('no stack');
		const values = ['ON', 'On', 'OFF', 'on ', ' on', ' off', 'off\t', ' ', 'true', '1', 'yes', 'enabled', 'of', 'on,off'];
		const { image } = webImageInfo();
		let n = 0;
		for (const value of values) {
			n++;
			const name = containerName(stack, `bad-${n}`);
			const args = ['run', '-d', '--name', name, '--network', stack.net, '--label', `${testLabel}=contract`, '--label', `${runLabel}=${runId()}`, '-p', '127.0.0.1::8080', ...hardening];
			for (const [k, v] of Object.entries({ ...webEnvFor(unusedServerUrl), PLUGIN_REPACKAGER: value })) args.push('-e', `${k}=${v}`);
			stack.containers.push(name);
			podman([...args, image]);
			// Exited, or running and serving `/` (the value was accepted: a RED or a regression, reported at once instead of waiting).
			const outcome = await waitFor(`${name} to exit or serve`, async () => {
				const s = containerState(name);
				if (s.status === 'exited' || s.status === 'stopped') return { exitCode: s.exitCode };
				if (s.status !== 'running') return undefined;
				try {
					if ((await request({ port: hostPort(name, 8080), path: '/', timeoutMs: 2_000 })).status === 200) return { serving: true };
				} catch {
					return undefined;
				}
				return undefined;
			}, { timeoutMs: minute, intervalMs: 200 });
			const log = containerLogs(name);
			const shown = JSON.stringify(value);
			expect({ value: shown, outcome }).toEqual({ value: shown, outcome: { exitCode: 64 } });
			expect({ value: shown, message: log.includes(`notestead-web: PLUGIN_REPACKAGER must be on or off (got '${value}')`) }).toEqual({ value: shown, message: true });
			expect({ value: shown, caddyLogged: caddyLines(log) }).toEqual({ value: shown, caddyLogged: [] });
		}
	}, 20 * minute);

	test('m2-ac22-c05 no response under the prefix, in any mode, carries Clear-Site-Data', async () => {
		const tool = await onTool();
		const probes = ['/tools/plugin-repack', toolPrefix, `${toolPrefix}index.html`, `${toolPrefix}nope.js`, ...tool.paths];
		const carrying: string[] = [];
		for (const mode of ['on', ...offModes] as Mode[]) {
			for (const path of probes) {
				for (const method of ['GET', 'HEAD']) {
					const f = await get(mode, path, method);
					if (f.res.headers['clear-site-data'] !== undefined) carrying.push(`${mode} ${method} ${path}`);
				}
			}
		}
		expect(carrying).toEqual([]);
	});
});
