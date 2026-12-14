// SPDX-License-Identifier: AGPL-3.0-or-later
// A strict, read-only tar reader for plugin archives (.jpl): ustar, GNU long names (L, K) and pax records (x, g), without
// copying entry data (an entry's data is a view on the input). It records the byte range of every entry so the writer can keep
// everything outside manifest.json byte for byte. It never extracts, evaluates or follows anything: an entry is a name, a type
// and some bytes. Browser-compatible: no Node API.
const blockSize = 512;

export type RefusalCode =
	| 'too-large' | 'not-a-tar' | 'unsafe-entry' | 'link-entry' | 'device-entry' | 'ambiguous-archive' | 'no-manifest' | 'invalid-json'
	| 'invalid-manifest' | 'already-repacked' | 'already-compatible' | 'needs-joplin' | 'blocked';

// What manifest.json says about the plugin, for display (never markup).
export interface PluginInfo { id: string; name: string; version: string; description: string }

export class ArchiveError extends Error {
	public readonly code: RefusalCode;
	public readonly entry?: string;
	// Set once manifest.json was read and valid, so a later refusal can still say which plugin it is about.
	public plugin?: PluginInfo;

	public constructor(code: RefusalCode, message: string, entry?: string) {
		super(message);
		this.code = code;
		this.entry = entry;
	}
}

export interface TarEntry {
	// The effective name: a pax path, else a GNU long name, else the ustar prefix and name, with leading "./" removed.
	name: string;
	isDirectory: boolean;
	// The entry's data, a view on the input.
	data: Uint8Array;
	// Byte offset of the entry's own header block (its extension records, if any, come before it).
	headerStart: number;
	// Byte offset just after the entry's last data block (padding included).
	end: number;
	// A pax `size=` record came with the entry (a pax-aware reader takes its size from there, not from the header).
	hasPaxSize: boolean;
}

const decoder = (): { decode: (b: Uint8Array) => string } => new TextDecoder('utf-8');

const isZeroBlock = (input: Uint8Array, offset: number): boolean => {
	for (let i = offset; i < offset + blockSize; i++) if (input[i] !== 0) return false;
	return true;
};

const cString = (input: Uint8Array, start: number, length: number): Uint8Array => {
	let end = start;
	while (end < start + length && input[end] !== 0) end++;
	return input.subarray(start, end);
};

// An octal number field: digits 0-7 between optional leading and trailing spaces or NULs.
const parseOctal = (input: Uint8Array, start: number, length: number): number | undefined => {
	let value = 0;
	let digits = 0;
	let i = start;
	const end = start + length;
	while (i < end && (input[i] === 0x20 || input[i] === 0)) i++;
	for (; i < end; i++) {
		const c = input[i];
		if (c === 0x20 || c === 0) break;
		if (c < 0x30 || c > 0x37) return undefined;
		value = value * 8 + (c - 0x30);
		digits++;
	}
	for (; i < end; i++) if (input[i] !== 0x20 && input[i] !== 0) return undefined;
	return digits === 0 ? undefined : value;
};

const checksumMatches = (input: Uint8Array, offset: number): boolean => {
	const stored = parseOctal(input, offset + 148, 8);
	if (stored === undefined) return false;
	let unsigned = 0;
	let signed = 0;
	for (let i = 0; i < blockSize; i++) {
		const byte = i >= 148 && i < 156 ? 0x20 : input[offset + i];
		unsigned += byte;
		signed += byte > 127 ? byte - 256 : byte;
	}
	return stored === unsigned || stored === signed;
};

// pax records: "<length> <key>=<value>\n", the length counting the whole record in bytes.
const parsePax = (data: Uint8Array): Map<string, string> => {
	const records = new Map<string, string>();
	let pos = 0;
	while (pos < data.length) {
		let space = pos;
		while (space < data.length && data[space] !== 0x20) space++;
		const length = Number(decoder().decode(data.subarray(pos, space)));
		if (!Number.isInteger(length) || length <= space - pos + 1 || pos + length > data.length) {
			throw new ArchiveError('not-a-tar', 'The archive is not a valid tar file (a pax record is malformed).');
		}
		const body = decoder().decode(data.subarray(space + 1, pos + length - 1));
		const eq = body.indexOf('=');
		if (eq > 0) records.set(body.slice(0, eq), body.slice(eq + 1));
		pos += length;
	}
	return records;
};

const stripDotSlash = (name: string): string => {
	let n = name;
	while (n.startsWith('./')) n = n.slice(2);
	return n;
};

// The reasons an effective name is unsafe, or undefined when it is fine.
export const unsafeNameReason = (name: string): string | undefined => {
	if (name === '') return 'an empty name';
	if (name.startsWith('/') || name.startsWith('\\') || /^[A-Za-z]:/.test(name)) return 'an absolute path';
	if (name.split(/[/\\]/).includes('..')) return 'a ".." path segment';
	return undefined;
};

const typeNames: Record<string, string> = { 1: 'a hard link', 2: 'a symbolic link', 3: 'a character device', 4: 'a block device', 6: 'a FIFO' };

// Reads every entry of the archive, refusing anything that is not a plain file or directory. Throws ArchiveError.
export const readTar = (input: Uint8Array): TarEntry[] => {
	if (input.length === 0) throw new ArchiveError('not-a-tar', 'The file is empty, so it is not a tar archive.');
	const entries: TarEntry[] = [];
	const seen = new Set<string>();
	let offset = 0;
	let pendingLongName: string | undefined;
	let pendingPax: Map<string, string> | undefined;
	while (offset < input.length) {
		if (input.length - offset < blockSize) {
			throw new ArchiveError('not-a-tar', 'The archive is not a valid tar file (it ends inside a header block).');
		}
		if (isZeroBlock(input, offset)) {
			// Other readers (node-tar, upstream's extractor) keep reading after a lone zero block, so anything but zeros after it is
			// data this scan would not have seen.
			for (let i = offset + blockSize; i < input.length; i++) {
				if (input[i] !== 0) throw new ArchiveError('ambiguous-archive', `The archive has data after the end of the archive (a non-zero byte at offset ${i}); the plugin would be ambiguous.`);
			}
			break;
		}
		if (!checksumMatches(input, offset)) {
			throw new ArchiveError('not-a-tar', offset === 0 ? 'This file is not a tar archive (the first header has a bad checksum).' : 'The archive is not a valid tar file (a header has a bad checksum).');
		}
		const headerStart = offset;
		const size = parseOctal(input, offset + 124, 12);
		if (size === undefined) throw new ArchiveError('not-a-tar', 'The archive is not a valid tar file (a header has an unreadable size).');
		const typeflag = String.fromCharCode(input[offset + 156] === 0 ? 0x30 : input[offset + 156]);
		const dataStart = offset + blockSize;
		const dataEnd = dataStart + size;
		const end = dataStart + Math.ceil(size / blockSize) * blockSize;
		if (dataEnd > input.length) throw new ArchiveError('not-a-tar', 'The archive is not a valid tar file (an entry runs past the end of the file).');
		const data = input.subarray(dataStart, dataEnd);
		offset = Math.min(end, input.length);

		if (typeflag === 'L') {
			pendingLongName = decoder().decode(cString(data, 0, data.length));
			continue;
		}
		if (typeflag === 'g') {
			// A global size or path changes how other readers read the entries after it; other keys (comment, mtime) are harmless.
			const global = parsePax(data);
			if (global.has('size') || global.has('path')) throw new ArchiveError('not-a-tar', 'The archive has a pax global record with a size or path, which changes how every later entry is read, so the file is refused.');
			continue;
		}
		if (typeflag === 'K') continue;
		if (typeflag === 'x') {
			pendingPax = parsePax(data);
			continue;
		}

		const magic = decoder().decode(input.subarray(headerStart + 257, headerStart + 263));
		const prefix = magic === 'ustar\0' ? decoder().decode(cString(input, headerStart + 345, 155)) : '';
		const base = decoder().decode(cString(input, headerStart, 100));
		const fromHeader = prefix === '' ? base : `${prefix}/${base}`;
		const rawName = pendingPax?.get('path') ?? pendingLongName ?? fromHeader;
		const paxSizeText = pendingPax?.get('size');
		pendingLongName = undefined;
		pendingPax = undefined;
		const name = stripDotSlash(rawName);
		const shown = rawName;
		const looksLikeDirectory = typeflag === '5' || (typeflag === '0' && name.endsWith('/'));
		// The root directory entry of `tar -cf x.tar .` ("./").
		if (looksLikeDirectory && (name === '' || name === '.')) continue;

		const unsafe = unsafeNameReason(name);
		if (unsafe !== undefined) throw new ArchiveError('unsafe-entry', `The archive has an entry with ${unsafe}: ${shown}`, shown);
		if (typeflag === '1' || typeflag === '2') throw new ArchiveError('link-entry', `The archive has ${typeNames[typeflag]} (${shown}); links are not allowed in a plugin.`, shown);
		if (typeNames[typeflag] !== undefined) throw new ArchiveError('device-entry', `The archive has ${typeNames[typeflag]} (${shown}); only files and directories are allowed in a plugin.`, shown);
		const isDirectory = looksLikeDirectory;
		if (!isDirectory && typeflag !== '0' && typeflag !== '7') {
			throw new ArchiveError('device-entry', `The archive has an entry of unsupported type "${typeflag}" (${shown}); only files and directories are allowed in a plugin.`, shown);
		}
		if (paxSizeText !== undefined && Number(paxSizeText) !== size) {
			throw new ArchiveError('not-a-tar', `The archive uses a pax size record that this tool does not support (${shown}).`, shown);
		}
		if (!isDirectory) {
			if (seen.has(name)) throw new ArchiveError('ambiguous-archive', `The archive has two entries named ${name}; the plugin would be ambiguous.`, name);
			seen.add(name);
		}
		entries.push({ name: isDirectory ? name.replace(/\/+$/, '') : name, isDirectory, data, headerStart, end: Math.min(end, input.length), hasPaxSize: paxSizeText !== undefined });
	}
	return entries;
};

// A header block with a new size and checksum, everything else copied.
export const headerWithSize = (header: Uint8Array, size: number): Uint8Array => {
	const out = new Uint8Array(blockSize);
	out.set(header.subarray(0, blockSize));
	const sizeText = `${size.toString(8).padStart(11, '0')}\0`;
	if (sizeText.length > 12) throw new ArchiveError('not-a-tar', 'The manifest is too large for a tar header.');
	for (let i = 0; i < 12; i++) out[124 + i] = sizeText.charCodeAt(i);
	for (let i = 148; i < 156; i++) out[i] = 0x20;
	let sum = 0;
	for (let i = 0; i < blockSize; i++) sum += out[i];
	const sumText = `${sum.toString(8).padStart(6, '0')}\0 `;
	for (let i = 0; i < 8; i++) out[148 + i] = sumText.charCodeAt(i);
	return out;
};

export interface Replacement { entry: TarEntry; header: Uint8Array; data: Uint8Array }

// `input` with each entry [headerStart, end) replaced by its `header`, `data` and zero padding to a whole block, and one extra zero
// block at the very end (ADR-0011 R9): the output is always larger than the input. Upstream reuses an earlier extraction of
// the same plugin id when the file's size and mtime are unchanged, so a same-size repack would never replace the original.
export const replaceEntries = (input: Uint8Array, replacements: Replacement[]): Uint8Array => {
	const sorted = [...replacements].sort((a, b) => a.entry.headerStart - b.entry.headerStart);
	const padded = (r: Replacement): number => Math.ceil(r.data.length / blockSize) * blockSize;
	let total = input.length + blockSize;
	for (const r of sorted) total += blockSize + padded(r) - (r.entry.end - r.entry.headerStart);
	const out = new Uint8Array(total);
	let from = 0;
	let to = 0;
	for (const r of sorted) {
		out.set(input.subarray(from, r.entry.headerStart), to);
		to += r.entry.headerStart - from;
		out.set(r.header, to);
		out.set(r.data, to + blockSize);
		to += blockSize + padded(r);
		from = r.entry.end;
	}
	out.set(input.subarray(from), to);
	return out;
};

export const replaceEntry = (input: Uint8Array, entry: TarEntry, header: Uint8Array, data: Uint8Array): Uint8Array =>
	replaceEntries(input, [{ entry, header, data }]);
