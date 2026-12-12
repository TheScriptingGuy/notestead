// M2-AC24 malformed or unsafe input, unit layer (docs/test-plans/M2-S12a.md §M2-AC24, I1, R6, R7). Each case is refused with a
// code and a reason naming the problem (and the entry, where there is one), and no output. The size cap is 128 MiB, checked before
// parsing. Positive control: the GNU tar variants (long names, pax records, directories) are accepted.
import { describe, expect, test } from '@jest/globals';
import { gzipSync } from 'node:zlib';
import { ustar, ustarRaw } from '../../support/ustar.ts';
import { writeZip } from '../../support/zip.ts';
import { api, expectOk, expectRefused } from './api.ts';
import type { RefusalCode } from './api.ts';
import { fixtureManifest, fixturePlugin, gnuVariants, pluginWithManifestText, rawPlugin, spdx } from './fixtures.ts';

interface Case { label: string; input: Buffer; code: RefusalCode; names?: string }

const refusedAs = async (c: Case): Promise<void> => {
	const r = expectRefused(await api.repackPlugin(new Uint8Array(c.input)), c.label);
	expect({ case: c.label, code: r.code }).toEqual({ case: c.label, code: c.code });
	expect({ case: c.label, reasonGiven: r.reason.length > 0 }).toEqual({ case: c.label, reasonGiven: true });
	if (c.names !== undefined) {
		expect({ case: c.label, namesEntry: r.reason.includes(c.names) }).toEqual({ case: c.label, namesEntry: true });
		expect({ case: c.label, entry: r.entry }).toEqual({ case: c.label, entry: c.names });
	}
};

const manifestEntry = (name: string, extra: Record<string, unknown> = {}): { name: string; data: Buffer } => ({ name: 'manifest.json', data: Buffer.from(JSON.stringify(fixtureManifest(name, extra))) });
const js = (text = '// x\n'): Buffer => Buffer.from(`${spdx}${text}`);

describe('M2-AC24 malformed or unsafe input (unit)', () => {
	test('m2-ac24-u10 not a tar: random bytes, a zip, empty, truncated, a bad header checksum, a declared size past the end', async () => {
		const good = fixturePlugin('nottar');
		const cases: Case[] = [
			{ label: 'random bytes', input: Buffer.from(Array.from({ length: 3000 }, (_, i) => (i * 7919) % 251)), code: 'not-a-tar' },
			{ label: 'a zip', input: writeZip([{ name: 'manifest.json', data: Buffer.from('{}') }]), code: 'not-a-tar' },
			{ label: 'a gzipped plugin', input: gzipSync(good), code: 'not-a-tar' },
			{ label: 'empty', input: Buffer.alloc(0), code: 'not-a-tar' },
			{ label: 'truncated', input: good.subarray(0, 700), code: 'not-a-tar' },
			{ label: 'bad checksum', input: rawPlugin('badsum', [{ name: 'index.js', data: js(), badChecksum: true }]), code: 'not-a-tar' },
			{ label: 'size past the end', input: ustarRaw([manifestEntry('pastend'), { name: 'index.js', data: js(), declaredSize: 9000 }], { trailer: false }), code: 'not-a-tar' },
		];
		for (const c of cases) await refusedAs(c);
	});

	test('m2-ac24-u11 no root manifest.json (none at all, or only sub/manifest.json)', async () => {
		await refusedAs({ label: 'none', input: ustar([{ name: 'index.js', data: js() }]), code: 'no-manifest' });
		await refusedAs({ label: 'only sub/', input: ustar([{ name: 'index.js', data: js() }, { name: 'sub/manifest.json', data: Buffer.from(JSON.stringify(fixtureManifest('sub'))) }]), code: 'no-manifest' });
	});

	test('m2-ac24-u12 manifest.json is not JSON (invalid-json), or JSON that is not an object (invalid-manifest)', async () => {
		await refusedAs({ label: 'invalid JSON', input: pluginWithManifestText('{"manifest_version": 1,'), code: 'invalid-json' });
		await refusedAs({ label: 'an array', input: pluginWithManifestText('[]'), code: 'invalid-manifest' });
		await refusedAs({ label: 'a string', input: pluginWithManifestText('"x"'), code: 'invalid-manifest' });
	});

	test('m2-ac24-u13 unsafe names, in the name field, in a GNU long-name record and in a pax path= record', async () => {
		const unsafe = ['/abs.js', '../x.js', 'a/../../x.js', '..\\x.js'];
		let n = 0;
		for (const name of unsafe) {
			for (const carrier of ['plain', 'longName', 'paxPath'] as const) {
				n++;
				const entry = { name, data: js(), ...(carrier === 'plain' ? {} : { [carrier]: true, headerName: `safe-${n}.js` }) };
				await refusedAs({ label: `${name} (${carrier})`, input: rawPlugin(`unsafe-${n}`, [{ name: 'index.js', data: js() }, entry]), code: 'unsafe-entry', names: name });
			}
		}
	});

	test('m2-ac24-u14 links and devices: symlink, hard link (link-entry); character device, block device, FIFO (device-entry)', async () => {
		const cases: [string, RefusalCode, string][] = [['2', 'link-entry', 'ln-sym'], ['1', 'link-entry', 'ln-hard'], ['3', 'device-entry', 'dev-chr'], ['4', 'device-entry', 'dev-blk'], ['6', 'device-entry', 'dev-fifo']];
		for (const [typeflag, code, name] of cases) {
			await refusedAs({ label: `typeflag ${typeflag}`, input: rawPlugin(name, [{ name: 'index.js', data: js() }, { name, typeflag, linkname: typeflag <= '2' ? 'index.js' : '' }]), code, names: name });
		}
	});

	test('m2-ac24-u15 the size cap is 128 MiB: one byte more is refused before parsing, naming the cap; exactly the cap is not (R6, D6)', async () => {
		expect(api.MAX_INPUT_BYTES).toBe(134_217_728);
		const over = expectRefused(await api.repackPlugin(new Uint8Array(api.MAX_INPUT_BYTES + 1)), 'cap + 1');
		expect(over.code).toBe('too-large');
		expect(over.reason).toContain('128 MiB');
		// exactly the cap, and a valid plugin: a padding entry fills it (header 512 + data + the 1024-byte trailer)
		const head = ustar([{ name: 'index.js', data: js() }, manifestEntry('cap')]).subarray(0, -1024);
		const padData = api.MAX_INPUT_BYTES - head.length - 512 - 1024;
		expect(padData % 512).toBe(0);
		const exact = Buffer.concat([head, ustar([{ name: 'assets/padding.bin', data: Buffer.alloc(padData, 0) }])]);
		expect(exact.length).toBe(api.MAX_INPUT_BYTES);
		const r = await api.repackPlugin(new Uint8Array(exact.buffer, exact.byteOffset, exact.length));
		expect(r.status === 'refused' ? r.code : 'ok').toBe('ok');
	}, 120_000);

	test('m2-ac24-u16 duplicate entry names are ambiguous (R7: upstream\'s web extractor throws "would overwrite"), also through a pax path=', async () => {
		await refusedAs({ label: 'index.js twice', input: rawPlugin('dup-index', [{ name: 'index.js', data: js() }, { name: 'index.js', data: js('// two\n') }]), code: 'ambiguous-archive', names: 'index.js' });
		await refusedAs({ label: 'manifest.json twice', input: ustar([manifestEntry('dup-m1'), { name: 'index.js', data: js() }, manifestEntry('dup-m2')]), code: 'ambiguous-archive', names: 'manifest.json' });
		await refusedAs({ label: 'plain and pax', input: rawPlugin('dup-pax', [{ name: 'index.js', data: js() }, { name: 'index.js', data: js('// pax\n'), paxPath: true, headerName: 'other.js' }]), code: 'ambiguous-archive', names: 'index.js' });
	});

	test('m2-ac24-u17 manifests that upstream\'s manifestFromObject would reject are invalid-manifest (I1)', async () => {
		const missing = ['manifest_version', 'id', 'name', 'version', 'app_min_version'];
		for (const key of missing) {
			const manifest = fixtureManifest(`missing-${key.replace(/_/g, '-')}`);
			delete manifest[key];
			await refusedAs({ label: `no ${key}`, input: ustar([{ name: 'index.js', data: js() }, { name: 'manifest.json', data: Buffer.from(JSON.stringify(manifest)) }]), code: 'invalid-manifest' });
		}
		const badIds = ['org.notestead', 'org.notestead.test.scan-bad!', '.org.notestead.test.scan', 'org.notestead.test.scan-'];
		for (const id of badIds) await refusedAs({ label: `id ${id}`, input: fixturePlugin('badid', undefined, { id }), code: 'invalid-manifest' });
		await refusedAs({ label: 'platforms not a string array', input: fixturePlugin('badplatforms', undefined, { platforms: ['desktop', 1] }), code: 'invalid-manifest' });
		await refusedAs({ label: 'platforms a string', input: fixturePlugin('badplatforms2', undefined, { platforms: 'desktop' }), code: 'invalid-manifest' });
	});

	test('m2-ac24-u17b positive control: GNU tar archives with long names, pax records and directory entries are accepted', async () => {
		for (const v of gnuVariants()) expectOk(await api.repackPlugin(new Uint8Array(v.input)), v.label);
	});
});
