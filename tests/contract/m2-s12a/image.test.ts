// M2-AC28 at the image (docs/test-plans/M2-S12a.md §M2-AC28; ADR-0011 "No redistribution", ADR-0010):
// - C01: no plugin archive anywhere in the `web` image's filesystem (`podman create` + `podman export`, sniffed by content and by
//   .jpl name with tests/support/pluginArchiveScan.ts, the same code as M2-AC28-R01/R02, whose NEGs are pas-01…04). The allow-list
//   is not consulted: its exception covers the git repository only (R2). Passes before the feature too (a guard);
// - C02: no upstream icon is served under /tools/plugin-repack/ in either mode (M2-AC11's hash map, read at test time);
// - C03: upstream's index.html is unchanged: `/` is byte-identical on and off and to the bundle's index.html, and never mentions
//   plugin-repack (ADR-0010).
import { afterAll, beforeAll, describe, expect, test } from '@jest/globals';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createStack, podman, repoRoot, runId, runLabel, teardownStack, testLabel, webImageInfo } from '../support/podman.ts';
import type { Stack } from '../support/podman.ts';
import type { Web } from '../support/services.ts';
import { scanTarMembers } from '../../support/pluginArchiveScan.ts';
import { fetchPath, startMode, toolAssetPaths, toolPrefix } from './repackSupport.ts';
import type { Mode } from './repackSupport.ts';

const minute = 60_000;

// sha256 → upstream path of upstream's six icons at the pin, from the acceptance helper (ESM, so in a Node subprocess).
const upstreamIconHashes = (): Map<string, string> => {
	const script = `import('${join(repoRoot, 'tests', 'acceptance', 'support', 'upstream.mts')}').then(m => { const h = new Map(); for (const [p, c] of m.upstreamIcons()) h.set(m.sha256(c), p); process.stdout.write(JSON.stringify([...h])); })`;
	const r = spawnSync(process.execPath, ['--input-type=module', '-e', script], { cwd: repoRoot, encoding: 'utf8', timeout: 10 * minute, killSignal: 'SIGKILL' });
	if (r.status !== 0) throw new Error(`reading upstream's icons failed: ${r.stderr}`);
	const map = new Map(JSON.parse(r.stdout) as [string, string][]);
	if (map.size !== 6) throw new Error(`upstream has ${map.size} distinct icons at the pin, expected 6 (M2-S6)`);
	return map;
};

describe('M2-AC28 the web image carries no plugin and no upstream icon under the tool (contract)', () => {
	let stack: Stack | undefined;
	const webs = new Map<Mode, Web>();

	beforeAll(async () => {
		stack = createStack('rpk-image', 'm2-s12a');
		webs.set('on', await startMode(stack, 'on', 40));
		webs.set('off', await startMode(stack, 'off', 41));
	}, 10 * minute);

	afterAll(() => {
		teardownStack(stack);
	});

	test('m2-ac28-c01 no plugin archive anywhere in the image filesystem (no exception for the allow-listed fixture)', () => {
		if (!stack) throw new Error('no stack');
		const { image } = webImageInfo();
		const name = `nst-rpk-export-${runId()}`;
		const dir = mkdtempSync(join(tmpdir(), 'nst-rpk-export-'));
		try {
			podman(['create', '--name', name, '--label', `${testLabel}=contract`, '--label', `${runLabel}=${runId()}`, image]);
			stack.containers.push(name);
			const tar = join(dir, 'fs.tar');
			podman(['export', '-o', tar, name], { timeoutMs: 10 * minute });
			const exported = readFileSync(tar);
			expect(exported.length).toBeGreaterThan(1024 * 1024);
			expect(scanTarMembers(exported)).toEqual([]);
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	}, 15 * minute);

	test('m2-ac28-c02 nothing served under /tools/plugin-repack/, on or off, is an upstream icon', async () => {
		const icons = upstreamIconHashes();
		const page = await fetchPath(webs.get('on') as Web, toolPrefix);
		expect(page.status).toBe(200);
		const paths = [toolPrefix, ...toolAssetPaths(page.text)];
		const hits: string[] = [];
		for (const mode of ['on', 'off'] as Mode[]) {
			for (const path of paths) {
				const f = await fetchPath(webs.get(mode) as Web, path);
				if (icons.has(f.sha256)) hits.push(`${mode} ${path} = upstream ${icons.get(f.sha256)}`);
			}
		}
		expect(hits).toEqual([]);
	}, 15 * minute);

	test('m2-ac28-c03 / is byte-identical on and off and to the bundle\'s index.html, and never mentions plugin-repack', async () => {
		const { dist } = webImageInfo();
		const bundle = readFileSync(join(dist, 'index.html'));
		const sum = (b: Buffer): string => createHash('sha256').update(b).digest('hex');
		const on = await fetchPath(webs.get('on') as Web, '/');
		const off = await fetchPath(webs.get('off') as Web, '/');
		expect({ on: on.sha256, off: off.sha256 }).toEqual({ on: sum(bundle), off: sum(bundle) });
		expect(bundle.toString('utf8')).not.toContain('plugin-repack');
	});
});
