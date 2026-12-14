// A minimal POSIX ustar writer, used to build the synthetic probe plugins (.jpl is a tar archive;
// docs/test-plans/M2-S4.md D7). Deterministic: mode 0644, uid/gid 0, mtime 0, no owner names. The independent oracle in the
// unit tests is the system's GNU tar.
export interface TarEntry { name: string; data: Buffer }

const block = 512;

const octal = (value: number, digits: number): string => value.toString(8).padStart(digits, '0');

const header = (entry: TarEntry): Buffer => {
	const name = Buffer.from(entry.name, 'utf8');
	if (entry.name === '') throw new Error('tar entry has an empty name');
	if (name.length > 100) throw new Error(`tar entry name is longer than 100 bytes: ${entry.name}`);
	if (entry.name.startsWith('/')) throw new Error(`tar entry name is an absolute path: ${entry.name}`);
	if (entry.name.split('/').includes('..')) throw new Error(`tar entry name has a ".." segment: ${entry.name}`);

	const h = Buffer.alloc(block, 0);
	const put = (text: string, at: number): void => {
		h.write(text, at, 'latin1');
	};
	name.copy(h, 0);
	put('0000644\0', 100);
	put('0000000\0', 108);
	put('0000000\0', 116);
	put(`${octal(entry.data.length, 11)}\0`, 124);
	put('00000000000\0', 136);
	put('        ', 148); // the checksum field counts as spaces while it is computed
	put('0', 156);
	put('ustar\0', 257);
	put('00', 263);
	let sum = 0;
	for (const byte of h) sum += byte;
	put(`${octal(sum, 6)}\0 `, 148);
	return h;
};

export const ustar = (entries: TarEntry[]): Buffer => {
	const parts: Buffer[] = [];
	for (const entry of entries) {
		parts.push(header(entry));
		parts.push(entry.data);
		const pad = (block - (entry.data.length % block)) % block;
		if (pad) parts.push(Buffer.alloc(pad, 0));
	}
	parts.push(Buffer.alloc(2 * block, 0));
	return Buffer.concat(parts);
};

// ---- The raw writer, for refusal fixtures only (docs/test-plans/M2-S12a.md, Harness items jpl-07…10) ----
// Writes what `ustar` refuses: any typeflag and link name, any mode, unsafe names, a name carried in a GNU long-name record ('L')
// or a pax extended header ('x', `path=`), a declared size that differs from the data, a wrong header checksum, and no trailer.
export interface RawTarEntry {
	name: string;
	data?: Buffer;
	// '0' file (default), '1' hard link, '2' symlink, '3' character device, '4' block device, '5' directory, '6' FIFO
	typeflag?: string;
	linkname?: string;
	mode?: number;
	// carry `name` in a GNU long-name record before the header
	longName?: boolean;
	// carry `name` in a pax `path=` record before the header
	paxPath?: boolean;
	// add a pax `size=` record (the data's length, or `declaredSize`) before the header, as node-tar writes with every pax header
	paxSize?: boolean;
	// the header's own name field when `longName` or `paxPath` carries the name (default: the name's first 100 bytes)
	headerName?: string;
	// the size field, when it must differ from the data's length (the data written is still `data`)
	declaredSize?: number;
	badChecksum?: boolean;
}

const rawHeader = (fields: { name: Buffer; typeflag: string; linkname: string; mode: number; size: number; badChecksum?: boolean }): Buffer => {
	const h = Buffer.alloc(block, 0);
	const put = (text: string, at: number): void => {
		h.write(text, at, 'latin1');
	};
	fields.name.subarray(0, 100).copy(h, 0);
	put(`${octal(fields.mode, 7)}\0`, 100);
	put('0000000\0', 108);
	put('0000000\0', 116);
	put(`${octal(fields.size, 11)}\0`, 124);
	put('00000000000\0', 136);
	put('        ', 148);
	put(fields.typeflag, 156);
	Buffer.from(fields.linkname, 'utf8').subarray(0, 100).copy(h, 157);
	put('ustar\0', 257);
	put('00', 263);
	let sum = 0;
	for (const byte of h) sum += byte;
	if (fields.badChecksum) sum += 1;
	put(`${octal(sum, 6)}\0 `, 148);
	return h;
};

const padded = (data: Buffer): Buffer[] => {
	const pad = (block - (data.length % block)) % block;
	return pad ? [data, Buffer.alloc(pad, 0)] : [data];
};

const paxRecord = (key: string, value: string): Buffer => {
	const body = ` ${key}=${value}\n`;
	let len = Buffer.byteLength(body, 'utf8') + 1;
	while (String(len).length + Buffer.byteLength(body, 'utf8') !== len) len = String(len).length + Buffer.byteLength(body, 'utf8');
	return Buffer.from(`${len}${body}`, 'utf8');
};

// The data of a pax extended header: one record per key, in the given order (for a pax global header, typeflag 'g', M2-S12b LF2).
export const paxRecords = (records: Record<string, string>): Buffer => Buffer.concat(Object.entries(records).map(([k, v]) => paxRecord(k, v)));

export const ustarRaw = (entries: RawTarEntry[], opts: { trailer?: boolean } = {}): Buffer => {
	const parts: Buffer[] = [];
	for (const entry of entries) {
		const data = entry.data ?? Buffer.alloc(0);
		const name = Buffer.from(entry.name, 'utf8');
		if (entry.longName) {
			const payload = Buffer.concat([name, Buffer.from([0])]);
			parts.push(rawHeader({ name: Buffer.from('././@LongLink'), typeflag: 'L', linkname: '', mode: 0o644, size: payload.length }), ...padded(payload));
		}
		if (entry.paxPath || entry.paxSize) {
			const payload = Buffer.concat([
				...(entry.paxPath ? [paxRecord('path', entry.name)] : []),
				...(entry.paxSize ? [paxRecord('size', String(entry.declaredSize ?? data.length))] : []),
			]);
			parts.push(rawHeader({ name: Buffer.from(`PaxHeaders/${entry.headerName ?? 'entry'}`.slice(0, 100)), typeflag: 'x', linkname: '', mode: 0o644, size: payload.length }), ...padded(payload));
		}
		const headerName = entry.longName || entry.paxPath ? Buffer.from(entry.headerName ?? entry.name, 'utf8') : name;
		parts.push(rawHeader({ name: headerName, typeflag: entry.typeflag ?? '0', linkname: entry.linkname ?? '', mode: entry.mode ?? 0o644, size: entry.declaredSize ?? data.length, badChecksum: entry.badChecksum }));
		if (data.length > 0) parts.push(...padded(data));
	}
	if (opts.trailer !== false) parts.push(Buffer.alloc(2 * block, 0));
	return Buffer.concat(parts);
};
