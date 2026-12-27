// A small streaming tar reader for the pre-publish gate (M5-S1; ADR-0006 R-M5-S1 §1): ustar, pax (`x`, `g`) and GNU long-name headers,
// regular files, directories, links. It reads npm tarballs (gzip), the web bundle (zstd), the OCI archives of images and their layers,
// without extracting to disk. Node's type stripping runs it: erasable syntax only.
import { createHash } from 'node:crypto';
import type { Hash } from 'node:crypto';
import { closeSync, createReadStream, openSync, readSync } from 'node:fs';
import { createGunzip, createZstdDecompress } from 'node:zlib';

export type EntryType = 'file' | 'dir' | 'symlink' | 'link' | 'other';

export interface TarEntry {
	// POSIX path without a leading `./` or `/` and without a trailing `/`.
	path: string;
	type: EntryType;
	size: number;
	linkname: string;
}

export interface Sink {
	write: (chunk: Buffer) => void;
	end: () => void;
}

const blockSize = 512;
const text = (b: Buffer, from: number, length: number): string => {
	const slice = b.subarray(from, from + length);
	const nul = slice.indexOf(0);
	return slice.subarray(0, nul < 0 ? slice.length : nul).toString('utf8');
};

const number = (b: Buffer, from: number, length: number): number => {
	if ((b[from] & 0x80) !== 0) {
		// base-256 (GNU): big-endian, the top bit is a marker.
		let value = b[from] & 0x7f;
		for (let i = 1; i < length; i++) value = value * 256 + b[from + i];
		return value;
	}
	const raw = text(b, from, length).trim();
	return raw === '' ? 0 : parseInt(raw, 8);
};

const normalise = (path: string): string => path.replace(/^(?:\.\/)+/, '').replace(/^\/+/, '').replace(/\/+$/, '');

interface Header {
	name: string;
	size: number;
	typeflag: string;
	linkname: string;
}

const parseHeader = (b: Buffer): Header => {
	const ustar = text(b, 257, 5) === 'ustar';
	const name = text(b, 0, 100);
	const prefix = ustar ? text(b, 345, 155) : '';
	return { name: prefix ? `${prefix}/${name}` : name, size: number(b, 124, 12), typeflag: text(b, 156, 1) || '0', linkname: text(b, 157, 100) };
};

// pax records: "<length> <key>=<value>\n", the length counting the whole record.
const paxRecords = (data: Buffer): Record<string, string> => {
	const out: Record<string, string> = {};
	let at = 0;
	while (at < data.length) {
		const space = data.indexOf(0x20, at);
		if (space < 0) break;
		const length = parseInt(data.subarray(at, space).toString('utf8'), 10);
		if (!Number.isFinite(length) || length <= 0) break;
		const record = data.subarray(space + 1, at + length - 1).toString('utf8');
		const eq = record.indexOf('=');
		if (eq > 0) out[record.slice(0, eq)] = record.slice(eq + 1);
		at += length;
	}
	return out;
};

const typeOf = (flag: string): EntryType => {
	if (flag === '0' || flag === '\0' || flag === '7') return 'file';
	if (flag === '5') return 'dir';
	if (flag === '2') return 'symlink';
	if (flag === '1') return 'link';
	return 'other';
};

type Meta = { path?: string; linkname?: string; size?: number };

// Reads `source` as a tar stream. `onEntry` returns a Sink to receive a regular file's bytes, or undefined to skip them.
export const readTar = async (source: AsyncIterable<Buffer | Uint8Array>, onEntry: (entry: TarEntry) => Sink | undefined): Promise<void> => {
	let buf: Buffer = Buffer.alloc(0);
	let state: 'header' | 'body' | 'padding' | 'meta' = 'header';
	let remaining = 0;
	let padding = 0;
	let sink: Sink | undefined;
	let metaKind = '';
	let metaChunks: Buffer[] = [];
	let pending: Meta = {};
	const global: Meta = {};
	for await (const chunk of source) {
		buf = buf.length === 0 ? Buffer.from(chunk) : Buffer.concat([buf, chunk]);
		for (;;) {
			if (state === 'header') {
				if (buf.length < blockSize) break;
				const block = buf.subarray(0, blockSize);
				buf = buf.subarray(blockSize);
				if (block.every(x => x === 0)) continue;
				const h = parseHeader(block);
				if (h.typeflag === 'x' || h.typeflag === 'g' || h.typeflag === 'L' || h.typeflag === 'K') {
					state = 'meta';
					metaKind = h.typeflag;
					metaChunks = [];
					remaining = h.size;
					padding = (blockSize - (h.size % blockSize)) % blockSize;
					continue;
				}
				const size = pending.size ?? global.size ?? h.size;
				const entry: TarEntry = { path: normalise(pending.path ?? global.path ?? h.name), type: typeOf(h.typeflag), size, linkname: pending.linkname ?? h.linkname };
				pending = {};
				const received = onEntry(entry);
				sink = entry.type === 'file' ? received : undefined;
				remaining = entry.type === 'file' ? size : 0;
				padding = (blockSize - (remaining % blockSize)) % blockSize;
				if (remaining > 0) state = 'body';
				else {
					sink?.end();
					sink = undefined;
					state = 'padding';
				}
				continue;
			}
			if (state === 'body' || state === 'meta') {
				if (remaining > 0) {
					if (buf.length === 0) break;
					const take = Math.min(remaining, buf.length);
					const part = buf.subarray(0, take);
					buf = buf.subarray(take);
					remaining -= take;
					if (state === 'body') sink?.write(part);
					else metaChunks.push(Buffer.from(part));
				}
				if (remaining === 0) {
					if (state === 'body') {
						sink?.end();
						sink = undefined;
					} else {
						const data = Buffer.concat(metaChunks);
						if (metaKind === 'L') pending.path = data.toString('utf8').replace(/\0.*$/s, '');
						else if (metaKind === 'K') pending.linkname = data.toString('utf8').replace(/\0.*$/s, '');
						else {
							const records = paxRecords(data);
							const target = metaKind === 'g' ? global : pending;
							if (records.path !== undefined) target.path = records.path;
							if (records.linkpath !== undefined) target.linkname = records.linkpath;
							if (records.size !== undefined) target.size = parseInt(records.size, 10);
						}
					}
					state = 'padding';
				}
				continue;
			}
			// padding
			if (padding > 0) {
				if (buf.length === 0) break;
				const skip = Math.min(padding, buf.length);
				buf = buf.subarray(skip);
				padding -= skip;
			}
			if (padding === 0) state = 'header';
		}
	}
};

export const gunzipped = (file: string, range?: { start: number; end: number }): AsyncIterable<Buffer> => createReadStream(file, range).pipe(createGunzip());
export const zstdDecompressed = (file: string): AsyncIterable<Buffer> => createReadStream(file).pipe(createZstdDecompress());

// A (possibly compressed) layer or tar blob in `file` at `range`, decompressed by its magic bytes: gzip, zstd or a plain tar.
export const decodedBlob = (file: string, range?: { start: number; end: number }): AsyncIterable<Buffer> => {
	const fd = openSync(file, 'r');
	const head = Buffer.alloc(4);
	try {
		readSync(fd, head, 0, 4, range?.start ?? 0);
	} finally {
		closeSync(fd);
	}
	if (head[0] === 0x1f && head[1] === 0x8b) return gunzipped(file, range);
	if (head[0] === 0x28 && head[1] === 0xb5 && head[2] === 0x2f && head[3] === 0xfd) return createReadStream(file, range).pipe(createZstdDecompress());
	return createReadStream(file, range);
};

export interface FileSummary {
	path: string;
	size: number;
	sha256: string;
	// The bytes, only when `keep` asked for them.
	content?: Buffer;
}

// Every regular file of a tar stream, hashed; `keep(path, size)` says which files' bytes are kept in memory.
export const summarise = async (source: AsyncIterable<Buffer | Uint8Array>, keep: (path: string, size: number) => boolean, onFile?: (f: FileSummary, entry: TarEntry) => void): Promise<{ files: FileSummary[]; entries: TarEntry[] }> => {
	const files: FileSummary[] = [];
	const entries: TarEntry[] = [];
	await readTar(source, entry => {
		entries.push(entry);
		if (entry.type !== 'file') return undefined;
		const hash: Hash = createHash('sha256');
		const parts: Buffer[] | undefined = keep(entry.path, entry.size) ? [] : undefined;
		return {
			write: chunk => {
				hash.update(chunk);
				parts?.push(Buffer.from(chunk));
			},
			end: () => {
				const file: FileSummary = { path: entry.path, size: entry.size, sha256: hash.digest('hex'), ...(parts ? { content: Buffer.concat(parts) } : {}) };
				files.push(file);
				onFile?.(file, entry);
			},
		};
	});
	return { files, entries };
};

// ---- Random access to the members of an uncompressed tar file (the outer OCI archive), without reading their bytes ----

export interface Member {
	path: string;
	type: EntryType;
	size: number;
	// The byte offset of the member's data in the file.
	offset: number;
}

export const listMembers = (file: string): Member[] => {
	const fd = openSync(file, 'r');
	const members: Member[] = [];
	const block = Buffer.alloc(blockSize);
	let at = 0;
	let pending: Meta = {};
	try {
		for (;;) {
			if (readSync(fd, block, 0, blockSize, at) < blockSize) break;
			at += blockSize;
			if (block.every(x => x === 0)) continue;
			const h = parseHeader(block);
			const padded = h.size + ((blockSize - (h.size % blockSize)) % blockSize);
			if (h.typeflag === 'x' || h.typeflag === 'L') {
				const data = Buffer.alloc(h.size);
				readSync(fd, data, 0, h.size, at);
				if (h.typeflag === 'L') pending.path = data.toString('utf8').replace(/\0.*$/s, '');
				else {
					const records = paxRecords(data);
					if (records.path !== undefined) pending.path = records.path;
					if (records.size !== undefined) pending.size = parseInt(records.size, 10);
				}
				at += padded;
				continue;
			}
			if (h.typeflag === 'g' || h.typeflag === 'K') {
				at += padded;
				continue;
			}
			const size = pending.size ?? h.size;
			members.push({ path: normalise(pending.path ?? h.name), type: typeOf(h.typeflag), size, offset: at });
			pending = {};
			at += size + ((blockSize - (size % blockSize)) % blockSize);
		}
	} finally {
		closeSync(fd);
	}
	return members;
};

export const readMember = (file: string, member: Member): Buffer => {
	const fd = openSync(file, 'r');
	try {
		const data = Buffer.alloc(member.size);
		readSync(fd, data, 0, member.size, member.offset);
		return data;
	} finally {
		closeSync(fd);
	}
};
