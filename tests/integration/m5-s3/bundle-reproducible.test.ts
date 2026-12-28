// M5-AC6 reproducible bundle tarball (docs/test-plans/M5-S3.md rb rows; M5.md M5-AC6 "a reproducible bundle tarball (sorted
// entries, fixed mtimes, uid/gid 0, no xattrs; NEG: a changed file mtime gives the same bytes)"; ADR-0006 R-M5 §1: what is built,
// verified and reproduced is web-build package's web-bundle-<web tag>.tar.zst). The product is packageBundle
// (packages/web-build/src/packageBundle.ts, SE), called here as `web-build package` calls it, on two copies of one small dist that
// differ only in what a reproducible build must ignore: file mtimes (whole and sub-second), creation order and the dist's path.
// The tar is read record by record (tests/support/tarRecords.ts, validated against GNU tar), not extracted.
//   rb01 two packagings of the same content give byte-identical tarballs and identical SHA256SUMS and bundle-manifest.json.
//   rb-n1 NEG (the AC's): one file's mtime changed, nothing else: the same bytes.
//   rb-c1 control: one byte of one file changed gives different bytes (the equality above is not vacuous).
//   rb03 (R-M5-S3 §6) with SOURCE_DATE_EPOCH=1767225600 (the release sets it to the commit's committer time), every entry's mtime is
//        1767225600; rb03-u with it unset (a dev build), every mtime is 0, never the clock.
//   rb02 the tar: regular files only, names in byte order, one mtime for every entry, uid and gid 0, empty uname and gname, modes
//        0644/0755, no pax global header and no pax key but path/linkpath/size (so no atime, ctime, mtime, xattr or sparse key).
import { afterAll, afterEach, beforeEach, describe, expect, test } from '@jest/globals';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { zstdDecompressSync } from 'node:zlib';
import { packageBundle } from '../../../packages/web-build/src/packageBundle.ts';
import type { Pin } from '../../../packages/web-build/src/pin.ts';
import { paxRecords, tarNumber, tarRecords } from '../../support/tarRecords.ts';
import { findRepoRoot } from '../../support/repoRoot.ts';

const root = findRepoRoot();
const pin = JSON.parse(readFileSync(join(root, 'upstream', 'joplin-version.json'), 'utf8')) as Pin;
const ours = { commit: 'c0ffee0000000000000000000000000000000003', dirty: false };
const base = mkdtempSync(join(tmpdir(), 'nst-m5s3-repro-'));

const files: Record<string, string> = {
	'index.html': '<!doctype html><title>Notestead fixture</title>\n',
	'B-upper.txt': 'sorted before a- in byte order\n',
	'a-lower.js': 'export const a = 1;\n',
	'sub/b.css': 'body { margin: 0 }\n',
	'sub/deep/c.json': '{"c":true}\n',
	'bin/run.sh': '#!/bin/sh\necho fixture\n',
};
const executable = new Set(['bin/run.sh']);

let n = 0;
const makeDist = (opts: { reverse?: boolean; mtime: (path: string) => number; change?: Record<string, string> }): string => {
	const dist = join(base, `dist-${n++}`, 'deeper', 'dist');
	const content = { ...files, ...(opts.change ?? {}) };
	const order = Object.keys(content).sort();
	if (opts.reverse) order.reverse();
	for (const p of order) {
		const target = join(dist, ...p.split('/'));
		mkdirSync(dirname(target), { recursive: true });
		writeFileSync(target, content[p]);
		chmodSync(target, executable.has(p) ? 0o755 : 0o644);
	}
	for (const p of order) {
		const t = opts.mtime(p);
		utimesSync(join(dist, ...p.split('/')), t, t);
	}
	return dist;
};
const pack = async (dist: string): Promise<{ tar: Buffer; zst: Buffer; sums: string; manifest: string }> => {
	const out = join(base, `out-${n++}`);
	const r = await packageBundle(dist, out, pin, ours);
	const zst = readFileSync(r.tarball);
	return { zst, tar: zstdDecompressSync(zst), sums: readFileSync(join(out, 'SHA256SUMS'), 'utf8'), manifest: readFileSync(join(out, 'bundle-manifest.json'), 'utf8') };
};
const y2001 = Date.UTC(2001, 0, 1) / 1000;
const recent = Math.floor(Date.now() / 1000) - 3600;

describe('M5-AC6 reproducible bundle tarball', () => {
	// Each row decides SOURCE_DATE_EPOCH itself: unset unless it sets it, restored afterwards.
	const saved = process.env.SOURCE_DATE_EPOCH;
	beforeEach(() => { delete process.env.SOURCE_DATE_EPOCH; });
	afterEach(() => {
		if (saved === undefined) delete process.env.SOURCE_DATE_EPOCH;
		else process.env.SOURCE_DATE_EPOCH = saved;
	});
	afterAll(() => rmSync(base, { recursive: true, force: true }));
	test('rb01 the same content packaged twice gives the same bytes', async () => {
		const a = await pack(makeDist({ mtime: () => y2001 }));
		const b = await pack(makeDist({ reverse: true, mtime: p => recent + p.length + 0.123456 }));
		expect({ zst: b.zst.equals(a.zst), tar: b.tar.equals(a.tar), sums: b.sums === a.sums, manifest: b.manifest === a.manifest }).toEqual({ zst: true, tar: true, sums: true, manifest: true });
	});

	test('rb-n1 NEG one file\'s mtime changed gives the same bytes', async () => {
		const a = await pack(makeDist({ mtime: () => y2001 }));
		const b = await pack(makeDist({ mtime: p => (p === 'sub/b.css' ? recent + 0.5 : y2001) }));
		expect(b.zst.equals(a.zst)).toBe(true);
	});

	test('rb-c1 control: one changed byte gives different bytes', async () => {
		const a = await pack(makeDist({ mtime: () => y2001 }));
		const b = await pack(makeDist({ mtime: () => y2001, change: { 'sub/b.css': 'body { margin: 1 }\n' } }));
		expect(b.zst.equals(a.zst)).toBe(false);
	});

	test('rb02 sorted regular entries, one mtime, owner 0:0 with no names, fixed modes, no time or xattr metadata', async () => {
		const { tar } = await pack(makeDist({ mtime: p => recent + p.length + 0.25 }));
		const entries = tarRecords(tar).entries;
		const field = (h: Buffer, off: number, len: number): Buffer => h.subarray(off, off + len);
		const text = (b: Buffer): string => b.toString('latin1').replace(/\0+$/, '').replace(/\0/g, '');
		const paxKeys = new Set<string>();
		for (const e of entries) {
			let off = 0;
			while (off < e.ext.length) {
				const h = e.ext.subarray(off, off + 512);
				const size = tarNumber(field(h, 124, 12));
				const data = e.ext.subarray(off + 512, off + 512 + size);
				if (String.fromCharCode(h[156]) === 'x') for (const k of paxRecords(data).keys()) paxKeys.add(k);
				off += 512 + Math.ceil(size / 512) * 512;
			}
		}
		const names = entries.map(e => e.name);
		const byteSorted = [...names].sort((x, y) => Buffer.compare(Buffer.from(x), Buffer.from(y)));
		expect({
			names,
			types: [...new Set(entries.map(e => e.typeflag === '\0' ? '0' : e.typeflag))],
			mtimes: new Set(entries.map(e => tarNumber(field(e.header, 136, 12)))).size,
			owners: [...new Set(entries.map(e => `${tarNumber(field(e.header, 108, 8))}:${tarNumber(field(e.header, 116, 8))}:${text(field(e.header, 265, 32))}:${text(field(e.header, 297, 32))}`))],
			modes: Object.fromEntries(entries.map(e => [e.name, (e.mode & 0o7777).toString(8)])),
			globalHeaders: entries.filter(e => e.extKinds.includes('g')).length,
			paxKeys: [...paxKeys].filter(k => !['path', 'linkpath', 'size'].includes(k)).sort(),
		}).toEqual({
			names: byteSorted,
			types: ['0'],
			mtimes: 1,
			owners: ['0:0::'],
			modes: Object.fromEntries(Object.keys(files).map(p => [p, executable.has(p) ? '755' : '644'])),
			globalHeaders: 0,
			paxKeys: [],
		});
	});

	const mtimesOf = (tar: Buffer): number[] => [...new Set(tarRecords(tar).entries.map(e => tarNumber(e.header.subarray(136, 148))))];
	test('rb03 every mtime is SOURCE_DATE_EPOCH', async () => {
		process.env.SOURCE_DATE_EPOCH = '1767225600';
		const { tar } = await pack(makeDist({ mtime: p => recent + p.length + 0.25 }));
		expect(mtimesOf(tar)).toEqual([1767225600]);
	});

	test('rb03-u without SOURCE_DATE_EPOCH every mtime is 0, never the clock', async () => {
		const { tar } = await pack(makeDist({ mtime: p => recent + p.length + 0.25 }));
		expect(mtimesOf(tar)).toEqual([0]);
	});
});
