// M2-AC23 the manifest change, unit layer (docs/test-plans/M2-S12a.md §M2-AC23; ADR-0011 decision 1, R1, R7). The output differs
// from the input only in manifest.json: `platforms` gains `mobile`, `name` gains " (web repack)", the marker `notestead_repack` is
// added; every other entry is byte-identical record by record (our tar record reader, validated against GNU tar). NEGs: already
// compatible, needs Joplin (the boundary is web.appVersion, F1), already repacked, and the verdict order of R7.
import { describe, expect, test } from '@jest/globals';
import { createHash } from 'node:crypto';
import { canaryArchive } from '../../e2e/support/pluginCanary.ts';
import { tarRecords } from '../../support/tarRecords.ts';
import { ustarRaw } from '../../support/ustar.ts';
import { api, expectOk, expectRefused, manifestIn } from './api.ts';
import type { RepackOk } from './api.ts';
import { fixtureManifest, fixturePlugin, gnuVariants, pinnedAppVersionFromPin, rawPlugin, spdx, toolPackageVersion } from './fixtures.ts';

const sha256 = (b: Uint8Array): string => createHash('sha256').update(b).digest('hex');
const canary = (manifest?: Record<string, unknown>, variant: 'no-platforms' | 'desktop' | 'mobile' = 'no-platforms'): Buffer => canaryArchive({ variant, run: 'unit', manifest });
const repack = async (input: Buffer): Promise<RepackOk> => expectOk(await api.repackPlugin(new Uint8Array(input)));

// Byte identity: every entry other than manifest.json keeps its records; manifest.json's header differs only in size and chksum.
const identityProblems = (input: Buffer, output: Uint8Array): string[] => {
	const a = tarRecords(input).entries;
	const b = tarRecords(Buffer.from(output)).entries;
	const problems: string[] = [];
	if (a.map(e => e.name).join('\n') !== b.map(e => e.name).join('\n')) problems.push(`entry order changed: ${a.map(e => e.name).join(', ')} → ${b.map(e => e.name).join(', ')}`);
	for (let i = 0; i < Math.min(a.length, b.length); i++) {
		const [x, y] = [a[i], b[i]];
		if (!x.ext.equals(y.ext)) problems.push(`${x.name}: extension records differ`);
		if (x.name === 'manifest.json') {
			const mask = (h: Buffer): Buffer => Buffer.concat([h.subarray(0, 124), h.subarray(136, 148), h.subarray(156)]);
			if (!mask(x.header).equals(mask(y.header))) problems.push('manifest.json: its header differs in more than size and chksum');
			continue;
		}
		if (!x.header.equals(y.header)) problems.push(`${x.name}: header differs (mode ${x.mode.toString(8)} → ${y.mode.toString(8)})`);
		if (!x.data.equals(y.data)) problems.push(`${x.name}: data blocks differ`);
	}
	return problems;
};

describe('M2-AC23 the manifest change (unit)', () => {
	test('m2-ac23-u01 absent platforms become ["desktop", "mobile"]', async () => {
		const out = await repack(canary());
		expect(manifestIn(out.output).platforms).toEqual(['desktop', 'mobile']);
		expect(out.manifest.platforms).toEqual(['desktop', 'mobile']);
	});

	test('m2-ac23-u02 ["desktop"] becomes ["desktop", "mobile"]; another value is kept in its place, missing values are appended', async () => {
		expect(manifestIn((await repack(canary(undefined, 'desktop'))).output).platforms).toEqual(['desktop', 'mobile']);
		expect(manifestIn((await repack(canary({ platforms: ['desktop', 'x-other'] }))).output).platforms).toEqual(['desktop', 'x-other', 'mobile']);
	});

	test('m2-ac23-u03 an empty platforms list becomes ["desktop", "mobile"]', async () => {
		expect(manifestIn((await repack(canary({ platforms: [] }))).output).platforms).toEqual(['desktop', 'mobile']);
	});

	test('m2-ac23-u04 the name gains " (web repack)"', async () => {
		expect(manifestIn((await repack(canary())).output).name).toBe('Notestead test canary (web repack)');
	});

	test('m2-ac23-u05 the marker notestead_repack has exactly tool_version, input_sha256 and changes; the changes list names platforms, name and the marker', async () => {
		const input = canary();
		const out = await repack(input);
		const marker = manifestIn(out.output).notestead_repack;
		expect(marker).toEqual({ tool_version: toolPackageVersion(), input_sha256: sha256(input), changes: ['platforms'] });
		expect(api.TOOL_VERSION).toBe(toolPackageVersion());
		expect((marker as { input_sha256: string }).input_sha256).toMatch(/^[0-9a-f]{64}$/);
		expect(out.changes.map(c => c.key)).toEqual(['platforms', 'name', 'notestead_repack']);
	});

	test('m2-ac23-u06 every other field is unchanged, in its original relative order; app_min_version is never lowered', async () => {
		const input = canary();
		const before = manifestIn(input);
		const after = manifestIn((await repack(input)).output);
		const without = (m: Record<string, unknown>, keys: string[]): Record<string, unknown> => Object.fromEntries(Object.entries(m).filter(([k]) => !keys.includes(k)));
		expect(without(after, ['platforms', 'name', 'notestead_repack'])).toEqual(without(before, ['platforms', 'name']));
		const order = (m: Record<string, unknown>): string[] => Object.keys(m).filter(k => k in before && k !== 'platforms');
		expect(order(after)).toEqual(order(before));
		expect(after.app_min_version).toBe(before.app_min_version);
		expect(Object.keys(before)).toEqual(expect.arrayContaining(['homepage_url', 'repository_url', 'keywords', 'categories', 'x_notestead_fixture']));
	});

	test('m2-ac23-u07 every record of every other entry is byte-identical and in order (canary; GNU tar gnu/pax/ustar; manifest first, middle, last)', async () => {
		const cases = [{ label: 'canary (manifest last)', input: canary() }, ...gnuVariants()];
		expect(cases).toHaveLength(10);
		for (const c of cases) {
			const out = await repack(c.input);
			expect({ case: c.label, problems: identityProblems(c.input, out.output) }).toEqual({ case: c.label, problems: [] });
			const headerOf = (b: Uint8Array): Buffer => (tarRecords(Buffer.from(b)).entries.find(e => e.name === 'manifest.json') as { header: Buffer }).header;
			expect({ case: c.label, sizeChanged: !headerOf(c.input).subarray(124, 136).equals(headerOf(out.output).subarray(124, 136)) }).toEqual({ case: c.label, sizeChanged: true });
		}
	});

	// ADR-0011 R9 (D-SE-1): upstream's web installer reuses an earlier extraction when the .jpl's size and mtime are unchanged, so a
	// repack of the same size as its original would load the old manifest. The no-platforms canary is 10 240 B (9216 B before the
	// M2-S12b canary changes; recomputed there) and its manifest change stays inside its 512-byte block, so only the extra zero block
	// after the end-of-archive marker makes the output larger.
	test('m2-ac23-u11 the output is strictly larger than the input, also when the manifest change stays inside its 512-byte block (the no-platforms canary, 10 240 B); the extra bytes are zero blocks after the trailer (R9)', async () => {
		const input = canary();
		expect(input.length).toBe(10_240);
		const records = (b: Uint8Array): ReturnType<typeof tarRecords> => tarRecords(Buffer.from(b));
		const header = (b: Uint8Array): Buffer => (records(b).entries.find(e => e.name === 'manifest.json') as { header: Buffer }).header;
		const out = await repack(input);
		const before = records(input).entries.find(e => e.name === 'manifest.json') as { data: Buffer };
		const after = records(out.output).entries.find(e => e.name === 'manifest.json') as { data: Buffer };
		expect({ manifestBlocks: after.data.length / 512, sizeChanged: !header(input).subarray(124, 136).equals(header(out.output).subarray(124, 136)) }).toEqual({ manifestBlocks: before.data.length / 512, sizeChanged: true });
		expect(out.output.length).toBeGreaterThan(input.length);
		const trailer = records(out.output).trailer;
		expect({ multipleOfBlock: trailer.length % 512, allZero: trailer.every(b => b === 0), longerThanInput: trailer.length > records(input).trailer.length }).toEqual({ multipleOfBlock: 0, allZero: true, longerThanInput: true });
		for (const c of gnuVariants()) expect({ case: c.label, larger: (await repack(c.input)).output.length > c.input.length }).toEqual({ case: c.label, larger: true });
	});

	// QA verify finding F-QA-1 (docs/test-plans/M2-S12a.md, Results): a pax `size=` record overrides the header's size field for
	// every pax-aware reader (GNU tar, node-tar, our tarRecords). Rewriting only the header's size leaves the old size in force, so
	// the repacked manifest.json is cut off. node-tar writes `size=` in every pax header it emits.
	test('m2-ac23-u10 manifest.json carried with a pax size= record: refused naming manifest.json, or an output whose manifest.json, read as a pax-aware extractor reads it, is the repacked manifest (positive control: the same plugin without the record)', async () => {
		const plugin = (paxSize: boolean): Buffer => ustarRaw([
			{ name: 'index.js', data: Buffer.from(`${spdx}joplin.plugins.register({ onStart: async () => {} });\n`) },
			{ name: 'manifest.json', data: Buffer.from(`${JSON.stringify(fixtureManifest('paxsize'), null, 2)}\n`), paxSize },
		]);
		const manifestOf = (b: Uint8Array): unknown => {
			const entry = tarRecords(Buffer.from(b)).entries.find(e => e.name === 'manifest.json');
			if (!entry) throw new Error('no manifest.json');
			return JSON.parse(entry.content.toString('utf8'));
		};
		const plain = await repack(plugin(false));
		expect(manifestOf(plain.output)).toEqual(plain.manifest);
		const input = plugin(true);
		expect(tarRecords(input).entries.find(e => e.name === 'manifest.json')?.extKinds).toEqual(['x']);
		expect(manifestOf(input)).toEqual(fixtureManifest('paxsize'));
		const r = await api.repackPlugin(new Uint8Array(input));
		if (r.status === 'refused') {
			expect({ code: r.code, entry: r.entry, output: 'output' in r }).toEqual({ code: 'not-a-tar', entry: 'manifest.json', output: false });
		} else {
			expect(manifestOf(r.output)).toEqual(r.manifest);
		}
	});

	test('m2-ac23-u08 the input buffer is untouched; M2-AC23-U09 two calls give the same output', async () => {
		const input = canary();
		const before = sha256(input);
		const one = await repack(input);
		expect(sha256(input)).toBe(before);
		const two = await repack(Buffer.from(input));
		expect(sha256(two.output)).toBe(sha256(one.output));
	});

	test('m2-ac23-n01 a plugin that already lists mobile is refused as already compatible (positive control: U01)', async () => {
		for (const input of [canary(undefined, 'mobile'), canary({ platforms: ['mobile'] })]) {
			const r = expectRefused(await api.repackPlugin(new Uint8Array(input)));
			expect(r.code).toBe('already-compatible');
			expect(r.reason).toContain('already compatible');
		}
	});

	test('m2-ac23-n02 needs Joplin: app_min_version above web.appVersion is refused; web.appVersion itself is the boundary positive (F1, R1)', async () => {
		const pinned = pinnedAppVersionFromPin();
		expect(pinned).toBe('3.7.0');
		expect(api.PINNED_APP_VERSION).toBe(pinned);
		expectOk(await api.repackPlugin(new Uint8Array(canary({ app_min_version: pinned }))), `app_min_version ${pinned}`);
		for (const v of ['3.7.1', '3.7.5', '3.8.0']) {
			const r = expectRefused(await api.repackPlugin(new Uint8Array(canary({ app_min_version: v }))), `app_min_version ${v}`);
			expect({ v, code: r.code }).toEqual({ v, code: 'needs-joplin' });
			expect(r.reason).toContain(`needs Joplin ${v}`);
		}
	});

	test('m2-ac23-n03 an already repacked plugin is refused as already repacked (before already compatible, R7); never two markers', async () => {
		const once = await repack(canary());
		const again = expectRefused(await api.repackPlugin(once.output));
		expect(again.code).toBe('already-repacked');
		const handMade = fixturePlugin('repacked-desktop', undefined, { platforms: ['desktop'], notestead_repack: { tool_version: '0.0.1', input_sha256: '0'.repeat(64), changes: ['platforms'] } });
		expect(expectRefused(await api.repackPlugin(new Uint8Array(handMade))).code).toBe('already-repacked');
		expect(JSON.stringify(manifestIn(once.output)).split('notestead_repack').length - 1).toBe(1);
	});

	test('m2-ac23-n04 two verdicts at once: the earlier one in R7\'s order wins', async () => {
		const blocked = { 'index.js': 'require("child_process");\n' };
		const cases: { label: string; input: Buffer; maxBytes?: number; code: string }[] = [
			{ label: 'over the cap and not a tar', input: Buffer.alloc(4096, 0x5a), maxBytes: 1024, code: 'too-large' },
			{ label: 'unsafe entry and no manifest', input: rawPlugin('unsafe-nomanifest', [{ name: '../x.js', data: Buffer.from('x') }], { manifest: false }), code: 'unsafe-entry' },
			{ label: 'invalid manifest and a blocker', input: fixturePlugin('invalid-blocked', blocked, { id: 'short' }), code: 'invalid-manifest' },
			{ label: 'repacked and needs 3.8.0', input: fixturePlugin('repacked-new', undefined, { app_min_version: '3.8.0', notestead_repack: { tool_version: '0.0.1', input_sha256: '0'.repeat(64), changes: ['platforms'] } }), code: 'already-repacked' },
			{ label: 'lists mobile and needs 3.8.0', input: fixturePlugin('mobile-new', undefined, { app_min_version: '3.8.0', platforms: ['desktop', 'mobile'] }), code: 'already-compatible' },
			{ label: 'needs 3.8.0 and a blocker', input: fixturePlugin('new-blocked', blocked, { app_min_version: '3.8.0' }), code: 'needs-joplin' },
		];
		for (const c of cases) {
			const r = expectRefused(await api.repackPlugin(new Uint8Array(c.input), c.maxBytes === undefined ? undefined : { maxBytes: c.maxBytes }), c.label);
			expect({ case: c.label, code: r.code }).toEqual({ case: c.label, code: c.code });
		}
	});
});
