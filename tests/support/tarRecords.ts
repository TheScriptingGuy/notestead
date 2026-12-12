// The tar record reader (docs/test-plans/M2-S12a.md D2, Harness items tar-r-01…04): splits an archive into entries with their raw
// records, so a test can compare bytes record by record (M2-AC23-U07) instead of extracted files, which would miss modes, order,
// extension headers and padding. An entry's records are its extension headers (GNU long name/link 'L'/'K', pax 'x'/'g', each with
// its data blocks), its header block and its data blocks. The effective name is the pax `path=`, else the GNU long name, else the
// ustar prefix + name, else the name field, which is what GNU tar lists. Concatenating every entry's records and the trailer gives
// the input back. Validated against GNU tar; no dependency. Shared by Jest (CommonJS) and Playwright (ESM).
export interface TarRecord {
	// the effective name
	name: string;
	// the 100-byte name field as written in the header
	rawName: string;
	typeflag: string;
	mode: number;
	size: number;
	linkname: string;
	checksumOk: boolean;
	// where the entry's first record starts in the input
	offset: number;
	// the kinds of the extension records before the header ('L', 'K', 'x', 'g'), in order
	extKinds: string[];
	// the raw extension records (headers and data blocks), the header block, the data blocks (with padding)
	ext: Buffer;
	header: Buffer;
	data: Buffer;
	// the entry's data without padding (a view into the input)
	content: Buffer;
}

export interface TarParse {
	entries: TarRecord[];
	// everything after the last entry: the end-of-archive blocks and any padding
	trailer: Buffer;
}

const block = 512;
const extensionTypes = new Set(['L', 'K', 'x', 'g']);

const cString = (b: Buffer): string => {
	const end = b.indexOf(0);
	return b.subarray(0, end < 0 ? b.length : end).toString('utf8');
};

// A numeric field: octal digits (NUL/space terminated), or GNU's base-256 form (high bit of the first byte set).
export const tarNumber = (field: Buffer): number => {
	if (field.length > 0 && (field[0] & 0x80) !== 0) {
		let n = field[0] & 0x7f;
		for (let i = 1; i < field.length; i++) n = n * 256 + field[i];
		return n;
	}
	const text = field.toString('latin1').replace(/[\0 ]+$/g, '').replace(/^[\0 ]+/g, '');
	if (text === '') return 0;
	if (!/^[0-7]+$/.test(text)) throw new Error(`tar: not an octal number: ${JSON.stringify(text)}`);
	return Number.parseInt(text, 8);
};

// The header checksum: the sum of the block's bytes with the checksum field counted as spaces.
export const headerChecksumOk = (h: Buffer): boolean => {
	let stored: number;
	try {
		stored = tarNumber(h.subarray(148, 156));
	} catch {
		return false;
	}
	let sum = 0;
	for (let i = 0; i < block; i++) sum += i >= 148 && i < 156 ? 0x20 : h[i];
	return sum === stored;
};

const isZeroBlock = (b: Buffer): boolean => b.every(x => x === 0);

// pax records: "<len> <key>=<value>\n", the length counting the whole record.
export const paxRecords = (data: Buffer): Map<string, string> => {
	const out = new Map<string, string>();
	let p = 0;
	while (p < data.length) {
		const space = data.indexOf(0x20, p);
		if (space < 0) break;
		const len = Number.parseInt(data.subarray(p, space).toString('latin1'), 10);
		if (!Number.isInteger(len) || len <= 0 || p + len > data.length) throw new Error('tar: malformed pax record');
		const record = data.subarray(space + 1, p + len - 1).toString('utf8');
		const eq = record.indexOf('=');
		if (eq > 0) out.set(record.slice(0, eq), record.slice(eq + 1));
		p += len;
	}
	return out;
};

export const tarRecords = (input: Buffer): TarParse => {
	const entries: TarRecord[] = [];
	let p = 0;
	let start = 0;
	let extKinds: string[] = [];
	let longName: string | undefined;
	let longLink: string | undefined;
	let paxPath: string | undefined;
	let paxLink: string | undefined;
	let paxSize: number | undefined;
	for (;;) {
		if (p === input.length && extKinds.length === 0) return { entries, trailer: input.subarray(p) };
		if (p + block > input.length) throw new Error(`tar: truncated header at byte ${p}`);
		const header = input.subarray(p, p + block);
		if (extKinds.length === 0 && isZeroBlock(header)) return { entries, trailer: input.subarray(p) };
		const typeflag = header[156] === 0 ? '0' : String.fromCharCode(header[156]);
		const size = paxSize !== undefined && !extensionTypes.has(typeflag) ? paxSize : tarNumber(header.subarray(124, 136));
		const dataStart = p + block;
		const dataBlocks = Math.ceil(size / block) * block;
		if (dataStart + size > input.length) throw new Error(`tar: the data of the entry at byte ${p} runs past the end (declared size ${size}, ${input.length - dataStart} bytes left)`);
		const end = Math.min(dataStart + dataBlocks, input.length);
		const content = input.subarray(dataStart, dataStart + size);
		if (extensionTypes.has(typeflag)) {
			if (extKinds.length === 0) start = p;
			extKinds.push(typeflag);
			if (typeflag === 'L') longName = cString(content);
			else if (typeflag === 'K') longLink = cString(content);
			else {
				const records = paxRecords(content);
				if (records.has('path')) paxPath = records.get('path');
				if (records.has('linkpath')) paxLink = records.get('linkpath');
				if (records.has('size')) paxSize = Number.parseInt(records.get('size') as string, 10);
			}
			p = end;
			continue;
		}
		if (extKinds.length === 0) start = p;
		const rawName = cString(header.subarray(0, 100));
		const ustarMagic = header.subarray(257, 262).toString('latin1') === 'ustar';
		const gnuMagic = header.subarray(257, 265).toString('latin1') === 'ustar  \0';
		const prefix = ustarMagic && !gnuMagic ? cString(header.subarray(345, 500)) : '';
		const name = paxPath ?? longName ?? (prefix ? `${prefix}/${rawName}` : rawName);
		entries.push({
			name,
			rawName,
			typeflag,
			mode: tarNumber(header.subarray(100, 108)),
			size,
			linkname: paxLink ?? longLink ?? cString(header.subarray(157, 257)),
			checksumOk: headerChecksumOk(header),
			offset: start,
			extKinds,
			ext: input.subarray(start, p),
			header,
			data: input.subarray(dataStart, end),
			content,
		});
		p = end;
		extKinds = [];
		longName = longLink = paxPath = paxLink = undefined;
		paxSize = undefined;
	}
};

export const joinRecords = (parsed: TarParse): Buffer => Buffer.concat([...parsed.entries.flatMap(e => [e.ext, e.header, e.data]), parsed.trailer]);
