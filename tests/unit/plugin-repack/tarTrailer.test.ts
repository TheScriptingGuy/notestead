// M2-S12b lead follow-ups LF1 and LF2 (docs/reviews/M2-S12a-r1.md code findings 1 and 2; docs/test-plans/M2-S12b.md "Lead
// follow-ups", I-b8), as regressions of M2-AC24 ("malformed or unsafe input is refused"):
// - LF1: data after the first all-zero block. node-tar (the lead's oracle) and upstream's web extractor keep reading past a lone zero
//   block, so a scan that stops there would vet one archive while the app installs another. Refused as `ambiguous-archive`, naming
//   "after the end of the archive" and the byte offset of the first non-zero byte. Zero bytes to the end are accepted (GNU tar's
//   record padding, ADR-0011 R9's extra block).
// - LF2: a pax global record ('g') carrying `size` or `path` changes how other readers read the next entries. Refused as `not-a-tar`,
//   naming the global record. A 'g' record with other keys only (`git archive` writes `comment=<commit>`) is accepted, byte-identical.
// The `h` tests characterise the hazard with node-tar 6.2.1 (the CLI's copy in packages/headless), so neither refusal test can pass
// vacuously: if node-tar stopped reading past the zero block, or stopped applying a global size, they fail for triage.
import { afterEach, beforeEach, describe, expect, test } from '@jest/globals';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { findRepoRoot } from '../../support/repoRoot.ts';
import { tarNumber, tarRecords } from '../../support/tarRecords.ts';
import { paxRecords, ustarRaw } from '../../support/ustar.ts';
import type { RawTarEntry } from '../../support/ustar.ts';
import { api, expectOk, expectRefused } from './api.ts';
import { fixtureManifest, spdx } from './fixtures.ts';

const block = 512;
const zeroBlock = (): Buffer => Buffer.alloc(block, 0);
const js = (text: string): Buffer => Buffer.from(`${spdx}${text}`, 'utf8');
const manifestData = (name: string, extra: Record<string, unknown> = {}): Buffer => Buffer.from(`${JSON.stringify(fixtureManifest(name, extra), null, 2)}\n`, 'utf8');

// A valid plugin's entries without any end-of-archive block.
const pluginBody = (name: string, first: RawTarEntry[] = []): Buffer => ustarRaw([
	...first,
	{ name: 'index.js', data: js('joplin.plugins.register({ onStart: async () => {} });\n') },
	{ name: 'manifest.json', data: manifestData(name) },
], { trailer: false });

// The first byte at or after `from` that is not zero.
const firstNonZero = (b: Buffer, from: number): number => {
	for (let i = from; i < b.length; i++) if (b[i] !== 0) return i;
	throw new Error('fixture: no non-zero byte after the offset');
};

// The library's refusal for an LF1 case, and the scan's verdict (never "no blocker found").
const expectTrailingDataRefusal = async (label: string, input: Buffer, offset: number): Promise<void> => {
	const r = expectRefused(await api.repackPlugin(new Uint8Array(input)), label);
	expect({ case: label, code: r.code }).toEqual({ case: label, code: 'ambiguous-archive' });
	expect({ case: label, namesTheEnd: r.reason.includes('after the end of the archive') }).toEqual({ case: label, namesTheEnd: true });
	expect({ case: label, namesTheOffset: new RegExp(`\\b${offset}\\b`).test(r.reason), reason: r.reason }).toEqual({ case: label, namesTheOffset: true, reason: r.reason });
	const scan = await api.scanPlugin(new Uint8Array(input));
	expect({ case: label, verdict: scan.verdict }).toEqual({ case: label, verdict: r.reason });
};

// node-tar 6.2.1 and tar-stream, from the pinned CLI's tree (packages/headless/node_modules), untyped.
const headlessRequire = createRequire(join(findRepoRoot(), 'packages', 'headless', 'package.json'));
interface NodeTarEntry { path: string; size: number; resume: () => void }
interface NodeTar { t: (opts: { file: string; sync: boolean; strict: boolean; onentry: (e: NodeTarEntry) => void; onwarn?: (code: string, message: string) => void }) => void }
const nodeTar = (): { tar: NodeTar; version: string } => ({
	tar: headlessRequire('tar') as NodeTar,
	version: (headlessRequire('tar/package.json') as { version: string }).version,
});

// node-tar's listing of `input`: every entry's path and the size node-tar uses for it.
const nodeTarList = (dir: string, input: Buffer): { path: string; size: number }[] => {
	const file = join(dir, `list-${Date.now()}-${Math.random().toString(16).slice(2)}.tar`);
	writeFileSync(file, input);
	const seen: { path: string; size: number }[] = [];
	nodeTar().tar.t({ file, sync: true, strict: false, onentry: e => seen.push({ path: e.path, size: e.size }), onwarn: () => undefined });
	return seen;
};

// tar-stream's listing (informational only: the CLI's tree has 2.2.0, upstream app-mobile uses 3.1.9).
const tarStreamList = async (input: Buffer): Promise<string[]> => {
	const tarStream = headlessRequire('tar-stream') as { extract: () => NodeJS.WritableStream & { on: (e: string, f: (...a: unknown[]) => void) => void } };
	const extract = tarStream.extract();
	const names: string[] = [];
	return new Promise((resolve, reject) => {
		extract.on('entry', (...args: unknown[]) => {
			const [header, stream, next] = args as [{ name: string }, NodeJS.ReadableStream, () => void];
			names.push(header.name);
			stream.on('end', next);
			stream.resume();
		});
		extract.on('finish', () => resolve(names));
		extract.on('error', e => reject(e instanceof Error ? e : new Error(String(e))));
		Readable.from([input]).pipe(extract);
	});
};

// GNU tar with a given record size, from files written in a temp dir.
const gnuTarWithRecordSize = (dir: string, recordSize: number | undefined): Buffer => {
	const src = mkdtempSync(join(dir, 'src-'));
	writeFileSync(join(src, 'index.js'), js('joplin.plugins.register({ onStart: async () => {} });\n'));
	writeFileSync(join(src, 'manifest.json'), manifestData(`lf1-gnu-${recordSize ?? 'default'}`));
	const out = join(dir, `gnu-${recordSize ?? 'default'}.tar`);
	const args = ['--format', 'gnu', '--mtime=@0', '--owner=0', '--group=0', '--numeric-owner', ...(recordSize === undefined ? [] : [`--record-size=${recordSize}`]), '-cf', out, 'index.js', 'manifest.json'];
	const r = spawnSync('tar', args, { cwd: src, encoding: 'utf8' });
	if (r.status !== 0) throw new Error(`tar exited ${r.status}: ${r.stderr}`);
	return readFileSync(out);
};

describe('M2-S12b LF1 and LF2: archive data the scan would not see (M2-AC24 regressions, unit)', () => {
	let dir = '';
	beforeEach(() => {
		dir = mkdtempSync(join(tmpdir(), 'nst-rpk-trailer-'));
	});
	afterEach(() => {
		rmSync(dir, { recursive: true, force: true });
	});

	// The six LF1 inputs (docs/test-plans/M2-S12b.md §LF1, (a) to (f)) and the offset of the first byte after the first zero block
	// that is not zero.
	const lf1Cases = (): { label: string; input: Buffer; offset: number }[] => {
		const base = (n: string): Buffer => pluginBody(`lf1-${n}`);
		const cases: { label: string; parts: Buffer[] }[] = [
			{ label: '(a) a child_process.js entry after one zero block', parts: [base('a'), zeroBlock(), ustarRaw([{ name: 'child_process.js', data: js('require(\'child_process\');\n') }])] },
			{ label: '(b) a second manifest.json listing mobile after one zero block', parts: [base('b'), zeroBlock(), ustarRaw([{ name: 'manifest.json', data: manifestData('lf1-b-hidden', { platforms: ['desktop', 'mobile'] }) }])] },
			{ label: '(c) build/addon.node after one zero block', parts: [base('c'), zeroBlock(), ustarRaw([{ name: 'build/addon.node', data: Buffer.from('\x7fELF native addon\n', 'latin1') }])] },
			{ label: '(d) one block of x after two zero blocks', parts: [base('d'), zeroBlock(), zeroBlock(), Buffer.alloc(block, 0x78)] },
			{ label: '(e) 100 non-zero bytes (a partial block) after two zero blocks', parts: [base('e'), zeroBlock(), zeroBlock(), Buffer.alloc(100, 0x78)] },
			{ label: '(f) one non-zero byte at the very end after one zero block', parts: [base('f'), zeroBlock(), Buffer.alloc(200, 0), Buffer.from([0x01])] },
		];
		return cases.map(c => {
			const input = Buffer.concat(c.parts);
			return { label: c.label, input, offset: firstNonZero(input, c.parts[0].length + block) };
		});
	};

	test('m2-ac24-u21 lf1 any non-zero byte after the first zero block is refused as ambiguous-archive, naming "after the end of the archive" and its byte offset; the scan gives the same reason (positive controls: GNU tar\'s default and 512-byte records, one zero block, zero padding, R9\'s own output)', async () => {
		// Positive controls: accepted, output as before.
		const gnuDefault = gnuTarWithRecordSize(dir, undefined);
		expect({ gnuDefaultPaddedToRecord: gnuDefault.length % 10_240 }).toEqual({ gnuDefaultPaddedToRecord: 0 });
		const gnu512 = gnuTarWithRecordSize(dir, 512);
		expect({ gnu512EndsWithTwoZeroBlocks: gnu512.subarray(-2 * block).every(b => b === 0) && gnu512.subarray(-3 * block, -2 * block).some(b => b !== 0) }).toEqual({ gnu512EndsWithTwoZeroBlocks: true });
		const valid = pluginBody('lf1-valid');
		const positives: { label: string; input: Buffer }[] = [
			{ label: 'GNU tar, default 10 240-byte record', input: gnuDefault },
			{ label: 'GNU tar, --record-size=512', input: gnu512 },
			{ label: 'one zero block only', input: Buffer.concat([valid, zeroBlock()]) },
			{ label: 'two zero blocks and 100 zero bytes', input: Buffer.concat([valid, zeroBlock(), zeroBlock(), Buffer.alloc(100, 0)]) },
		];
		for (const p of positives) expectOk(await api.repackPlugin(new Uint8Array(p.input)), `positive control: ${p.label}`);
		// R9's own output (an extra zero block after the end-of-archive marker) fed back: already-repacked, never ambiguous-archive.
		const once = expectOk(await api.repackPlugin(new Uint8Array(Buffer.concat([valid, zeroBlock(), zeroBlock()]))), 'R9 first repack');
		const again = expectRefused(await api.repackPlugin(once.output), 'R9 output fed back');
		expect(again.code).toBe('already-repacked');

		const cases = lf1Cases();
		expect(cases).toHaveLength(6);
		for (const c of cases) await expectTrailingDataRefusal(c.label, c.input, c.offset);
	});

	test('m2-ac24-u21h lf1 the hazard is real: node-tar 6.2.1 lists the entry after a lone zero block (fixture (a)); tar-stream\'s listing is recorded', async () => {
		const { version } = nodeTar();
		expect(version).toBe('6.2.1');
		const a = lf1Cases()[0];
		const listed = nodeTarList(dir, a.input).map(e => e.path);
		if (!listed.includes('child_process.js')) throw new Error(`LF1 hazard changed: node-tar ${version} no longer lists child_process.js after a lone zero block (it lists ${JSON.stringify(listed)}); triage, never weaken`);
		expect(listed).toEqual(['index.js', 'manifest.json', 'child_process.js']);
		const tarStreamVersion = (headlessRequire('tar-stream/package.json') as { version: string }).version;
		let streamResult: string;
		try {
			streamResult = JSON.stringify(await tarStreamList(a.input));
		} catch (error) {
			streamResult = `error: ${(error as Error).message}`;
		}
		// informational (upstream app-mobile uses tar-stream 3.1.9): recorded in the run's output, not asserted
		process.stdout.write(`[m2-ac24-u21h] tar-stream ${tarStreamVersion} lists fixture (a) as ${streamResult}\n`);
	});

	const globalRecord = (records: Record<string, string>): RawTarEntry => ({ name: 'pax_global_header', typeflag: 'g', data: paxRecords(records) });

	test('m2-ac24-u22 lf2 a pax global record carrying size or path is refused as not-a-tar naming the global record; one with only comment= or mtime= is accepted and kept byte-identical', async () => {
		// Positive controls: what `git archive` writes, and a global mtime.
		const commit = 'f'.repeat(40);
		for (const [label, records] of [['comment= (git archive)', { comment: commit }], ['mtime=0', { mtime: '0' }]] as const) {
			const input = Buffer.concat([pluginBody(`lf2-ok-${label.slice(0, 5)}`, [globalRecord(records)]), zeroBlock(), zeroBlock()]);
			const inRecords = tarRecords(input).entries;
			expect({ label, firstEntryCarriesG: inRecords[0].extKinds }).toEqual({ label, firstEntryCarriesG: ['g'] });
			const out = expectOk(await api.repackPlugin(new Uint8Array(input)), `positive control: ${label}`);
			const outRecords = tarRecords(Buffer.from(out.output)).entries;
			expect(outRecords.map(e => e.name)).toEqual(inRecords.map(e => e.name));
			for (let i = 0; i < inRecords.length; i++) {
				expect({ label, entry: inRecords[i].name, extIdentical: inRecords[i].ext.equals(outRecords[i].ext) }).toEqual({ label, entry: inRecords[i].name, extIdentical: true });
				if (inRecords[i].name !== 'manifest.json') {
					expect({ label, entry: inRecords[i].name, recordsIdentical: inRecords[i].header.equals(outRecords[i].header) && inRecords[i].data.equals(outRecords[i].data) }).toEqual({ label, entry: inRecords[i].name, recordsIdentical: true });
				}
			}
		}

		const cases: [string, Record<string, string>][] = [['(a) size=99', { size: '99' }], ['(b) path=evil.js', { path: 'evil.js' }], ['(c) size and path', { size: '99', path: 'evil.js' }]];
		for (const [label, records] of cases) {
			const input = Buffer.concat([pluginBody(`lf2-${label.slice(1, 2)}`, [globalRecord(records)]), zeroBlock(), zeroBlock()]);
			const r = expectRefused(await api.repackPlugin(new Uint8Array(input)), label);
			expect({ case: label, code: r.code }).toEqual({ case: label, code: 'not-a-tar' });
			expect({ case: label, namesGlobal: /global/i.test(r.reason), reason: r.reason }).toEqual({ case: label, namesGlobal: true, reason: r.reason });
			const scan = await api.scanPlugin(new Uint8Array(input));
			expect({ case: label, verdict: scan.verdict }).toEqual({ case: label, verdict: r.reason });
		}
	});

	test('m2-ac24-u22h lf2 the hazard is real: node-tar 6.2.1 applies a global size=99 to the next entry (its read size differs from the header\'s)', () => {
		const { version } = nodeTar();
		expect(version).toBe('6.2.1');
		const input = Buffer.concat([pluginBody('lf2-h', [globalRecord({ size: '99' })]), zeroBlock(), zeroBlock()]);
		// the size field of index.js's own header (our record reader, like node-tar, applies the global size to it)
		const indexHeader = tarRecords(input).entries.find(e => e.name === 'index.js')?.header;
		if (!indexHeader) throw new Error('fixture: no index.js header');
		const headerSize = tarNumber(indexHeader.subarray(124, 136));
		expect(headerSize).not.toBe(99);
		mkdirSync(join(dir, 'h'));
		const first = nodeTarList(join(dir, 'h'), input)[0];
		if (!first || first.path !== 'index.js' || first.size !== 99) {
			throw new Error(`LF2 hazard changed: node-tar ${version} reads the entry after a global size=99 as ${JSON.stringify(first)} (header size ${headerSize}); triage, never weaken`);
		}
		expect(first).toEqual({ path: 'index.js', size: 99 });
	});
});
