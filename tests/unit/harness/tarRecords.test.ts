// The tar record reader (docs/test-plans/M2-S12a.md, Harness items, D2): the oracle of M2-AC23-U07's byte identity. It splits an
// archive into entries with their raw records (extension headers, header block, data blocks). The independent oracle is the
// system's GNU tar, on archives GNU tar itself wrote in its three formats (gnu, pax, ustar), with long names, directories, modes
// 0755 and 0600, LICENSE and NOTICE: what real .jpl producers emit.
import { afterAll, beforeAll, describe, expect, test } from '@jest/globals';
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { joinRecords, tarRecords } from '../../support/tarRecords.ts';

const formats = ['gnu', 'pax', 'ustar'] as const;
const longDir = `assets/${'d'.repeat(60)}/${'e'.repeat(40)}`;
const longFile = `${longDir}/very-long-file-name-${'f'.repeat(30)}.js`;

const tar = (args: string[], cwd?: string): Buffer => {
	const r = spawnSync('tar', args, { cwd });
	if (r.status !== 0) throw new Error(`tar ${args.join(' ')} exited ${r.status}: ${r.stderr.toString()}`);
	return r.stdout;
};

describe('tarRecords (M2-S12a harness, GNU tar is the oracle)', () => {
	let dir = '';
	const archives = new Map<string, Buffer>();

	beforeAll(() => {
		dir = mkdtempSync(join(tmpdir(), 'nst-tarr-'));
		const src = join(dir, 'src');
		mkdirSync(join(src, longDir), { recursive: true });
		mkdirSync(join(src, 'lib'), { recursive: true });
		const files: [string, string | Buffer, number][] = [
			['index.js', 'console.warn("index");\n', 0o644],
			['manifest.json', '{"manifest_version":1}\n', 0o644],
			['lib/run.sh', '#!/bin/sh\necho run\n', 0o755],
			['lib/secret.txt', 'private\n', 0o600],
			['LICENSE', 'MIT\n', 0o644],
			['NOTICE', 'notice\n', 0o644],
			[longFile, Buffer.alloc(1500, 7), 0o644],
		];
		for (const [name, data, mode] of files) {
			writeFileSync(join(src, name), data);
			chmodSync(join(src, name), mode);
		}
		for (const format of formats) {
			const out = join(dir, `${format}.tar`);
			tar(['--format', format, '--sort=name', '--mtime=@0', '--owner=0', '--group=0', '--numeric-owner', '-cf', out, '.'], src);
			archives.set(format, readFileSync(out));
		}
	});

	afterAll(() => {
		rmSync(dir, { recursive: true, force: true });
	});

	test('tar-r-01 effective names (GNU long names, pax path=, ustar prefix) equal `tar -tf`, in order', () => {
		for (const format of formats) {
			const file = join(dir, `${format}.tar`);
			const listed = tar(['-tf', file]).toString('utf8').split('\n').filter(l => l !== '');
			const ours = tarRecords(archives.get(format) as Buffer).entries.map(e => e.name);
			expect({ format, names: ours }).toEqual({ format, names: listed });
		}
		// The formats really differ in how the long name is carried (else the test proves nothing about extension records).
		const kinds = (format: string): string[] => tarRecords(archives.get(format) as Buffer).entries.flatMap(e => e.extKinds);
		expect(kinds('gnu')).toContain('L');
		expect(kinds('pax')).toContain('x');
		expect(kinds('ustar')).toEqual([]);
	});

	test('tar-r-02 the data of every file equals `tar -xOf`, and modes and typeflags are read', () => {
		for (const format of formats) {
			const file = join(dir, `${format}.tar`);
			const entries = tarRecords(archives.get(format) as Buffer).entries;
			for (const e of entries.filter(x => x.typeflag === '0')) {
				expect({ format, name: e.name, same: Buffer.compare(e.content, tar(['-xOf', file, e.name])) === 0 }).toEqual({ format, name: e.name, same: true });
			}
			const byName = new Map(entries.map(e => [e.name.replace(/^\.\//, ''), e]));
			expect({ format, mode: byName.get('lib/run.sh')?.mode }).toEqual({ format, mode: 0o755 });
			expect({ format, mode: byName.get('lib/secret.txt')?.mode }).toEqual({ format, mode: 0o600 });
			expect({ format, type: byName.get('lib/')?.typeflag }).toEqual({ format, type: '5' });
			expect(entries.every(e => e.checksumOk)).toBe(true);
		}
	});

	test('tar-r-03 concatenating the records gives the input back, byte for byte', () => {
		for (const format of formats) {
			const input = archives.get(format) as Buffer;
			const parsed = tarRecords(input);
			expect({ format, same: Buffer.compare(joinRecords(parsed), input) === 0 }).toEqual({ format, same: true });
			for (const e of parsed.entries) {
				expect(e.header.length).toBe(512);
				expect(e.data.length % 512).toBe(0);
				expect(e.data.subarray(0, e.content.length).equals(e.content)).toBe(true);
				expect(input.subarray(e.offset, e.offset + e.ext.length + 512 + e.data.length).equals(Buffer.concat([e.ext, e.header, e.data]))).toBe(true);
			}
		}
	});

	test('tar-r-04 a bad header checksum is reported, a truncated archive and a size past the end throw (each with a NEG on the intact archive)', () => {
		const input = Buffer.from(archives.get('ustar') as Buffer);
		expect(tarRecords(input).entries.every(e => e.checksumOk)).toBe(true);
		const corrupt = Buffer.from(input);
		corrupt[10] = corrupt[10] === 0x41 ? 0x42 : 0x41; // inside the first entry's name field
		expect(tarRecords(corrupt).entries[0].checksumOk).toBe(false);

		const lastFile = tarRecords(input).entries.filter(e => e.typeflag === '0').pop();
		if (!lastFile) throw new Error('no file entry');
		expect(() => tarRecords(input.subarray(0, lastFile.offset + lastFile.ext.length + 512 + 10))).toThrow(/past the end|truncated/);
		expect(() => tarRecords(input.subarray(0, 300))).toThrow(/truncated/);
	});
});
