// M3-AC17 unit (docs/test-plans/M3-S6.md; ADR-0013 Decision 3, L27): the gateway's re-escaping of a non-multipart POST/PUT body,
// as the pure function the gateway applies (§Seams 6: `escapeJsonBody(body: Buffer): Buffer` in packages/headless/src/gateway.ts).
// The body is decoded once as UTF-8 and every non-ASCII character is written as `\uXXXX`, lexically (no re-serialising).
//   es01 table of valid JSON: the output is all bytes < 0x80, JSON.parse gives the same value as for the input, and the output
//        is exactly the input with each non-ASCII UTF-16 code unit replaced by its `\uXXXX` escape (hex case free): whitespace,
//        key order, duplicate keys, number spellings and existing escapes are untouched. ASCII-only input comes back byte for byte.
//   es02 the same three properties over 400 seeded random JSON texts (BMP, astral, U+2028/2029, U+FEFF, U+FFFD, controls,
//        quotes, backslashes, existing escapes; four indentations).
//   es03 invalid JSON: JSON.parse of the output fails exactly when JSON.parse of the input (decoded as UTF-8) fails, and
//        otherwise gives the same value. Includes a backslash right before a non-ASCII character (`"\é"`), which a naive
//        lexical escape turns into valid JSON (`"\\u00e9"`): that would change the outcome. **NEG** for the oracle: the naive
//        escape fails es03 on that case (the test proves its own discrimination).
//   es04 the M2-AC21 1 MiB multi-line non-ASCII body as a note JSON: ASCII-only output, the parsed body's sha256 unchanged.
//   es05 bytes that are not valid UTF-8 inside a string: decoded once (U+FFFD), so the parsed value equals the input's
//        UTF-8 decoding, and the output is ASCII.
import { describe, expect, test } from '@jest/globals';
import { createHash } from 'node:crypto';
import { largeBody } from '../../e2e/support/noteBodies.ts';
import { loadGatewayModule } from '../m3-s6/support.ts';

const isAscii = (b: Buffer): boolean => b.every(x => x < 0x80);
const hex4 = (c: string): string => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`;
// The lexical rule applied to the decoded text: every UTF-16 code unit ≥ U+0080 as `\uXXXX`.
const expectedLexical = (text: string): string => text.replace(/[\u0080-\uffff]/g, hex4);
// Hex digits of every `\uXXXX` in lower case, on both sides of the comparison: the gateway may write upper-case hex.
const normHex = (s: string): string => s.replace(/\\u([0-9a-fA-F]{4})/g, (_m, h: string) => `\\u${h.toLowerCase()}`);

type Outcome = { ok: true; value: unknown } | { ok: false };
const parse = (text: string): Outcome => {
	try {
		return { ok: true, value: JSON.parse(text) as unknown };
	} catch {
		return { ok: false };
	}
};

const expectSameOutcome = (input: Buffer, output: Buffer): void => {
	const a = parse(input.toString('utf8'));
	const b = parse(output.toString('utf8'));
	expect(b.ok).toBe(a.ok);
	if (a.ok && b.ok) expect(b.value).toEqual(a.value);
};

const expectValidCase = (escape: (b: Buffer) => Buffer, text: string | Buffer): void => {
	const input = Buffer.isBuffer(text) ? text : Buffer.from(text, 'utf8');
	const output = escape(input);
	expect(Buffer.isBuffer(output)).toBe(true);
	expect(isAscii(output)).toBe(true);
	expectSameOutcome(input, output);
	expect(normHex(output.toString('latin1'))).toBe(normHex(expectedLexical(input.toString('utf8'))));
};

// mulberry32: a fixed seed, so a failure reproduces.
const prng = (seed: number): (() => number) => {
	let a = seed >>> 0;
	return () => {
		a = (a + 0x6d2b79f5) >>> 0;
		let t = a;
		t = Math.imul(t ^ (t >>> 15), t | 1);
		t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
	};
};

const pool = ['a', 'Z', '0', ' ', '"', '\\', '/', '\n', '\t', '\u0000', '\u001f', '\u007f', 'é', 'ß', 'Ω', 'Ж', 'א', 'م', '日', '語', '한',
	'\u2028', '\u2029', '\ufeff', '\ufffd', '\uffff', '😀', '\u{10ffff}', '\u{1f9d1}\u200d\u{1f680}', '\\u00e9', '\\"', 'file:'];

const randomString = (r: () => number): string => {
	let s = '';
	const n = Math.floor(r() * 12);
	for (let i = 0; i < n; i++) s += pool[Math.floor(r() * pool.length)];
	return s;
};

const randomValue = (r: () => number, depth: number): unknown => {
	const k = Math.floor(r() * (depth > 3 ? 4 : 6));
	if (k === 0) return randomString(r);
	if (k === 1) return Math.round((r() - 0.5) * 1e6) / 100;
	if (k === 2) return r() < 0.5;
	if (k === 3) return null;
	if (k === 4) return Array.from({ length: Math.floor(r() * 4) }, () => randomValue(r, depth + 1));
	const o: Record<string, unknown> = {};
	for (let i = Math.floor(r() * 4); i > 0; i--) o[randomString(r)] = randomValue(r, depth + 1);
	return o;
};

describe('M3-AC17 unit: escapeJsonBody', () => {
	test('es01 valid JSON: ASCII-only output, same parsed value, lexical (no re-serialising); ASCII input is unchanged', async () => {
		const { escapeJsonBody } = await loadGatewayModule();
		const cases = [
			'{"title":"Grüße","body":"日本語のテキスト 😀 Привет"}',
			'"Ωmega"',
			'{"a":"\u2028\u2029","b":"\ufeff\ufffd"}',
			'{"q":"\\\\é\\"ü","r":["😀",{"s":"\\u00e9é"}]}',
			'{ "a" : 1.0 , "b":[1E2,-0, 0.10] ,"a":"x é" ,\n\t"c" :{}}',
			'[\n  "a",\n  "ñandú"\n]',
		];
		for (const c of cases) expectValidCase(escapeJsonBody, c);
		// ASCII-only bodies, including existing escapes, odd spacing and duplicate keys: byte for byte.
		for (const c of ['{"a":"\\u00e9 \\uD83D\\uDE00","b":"plain"}', '{ "a" : 1.0 , "a" : 2 , "n":1E2 }', '[]', '{"t":"x"}']) {
			const input = Buffer.from(c, 'utf8');
			expect(escapeJsonBody(input).equals(input)).toBe(true);
		}
	});

	test('es02 400 seeded random JSON texts: ASCII-only, same value, lexical', async () => {
		const { escapeJsonBody } = await loadGatewayModule();
		const r = prng(0x5e6a17);
		const indents: (string | number | undefined)[] = [undefined, 1, '\t', 2];
		for (let i = 0; i < 400; i++) {
			const value = randomValue(r, 0);
			const text = JSON.stringify(value, null, indents[i % indents.length]);
			expectValidCase(escapeJsonBody, text);
		}
	});

	const invalid: [string, Buffer][] = [
		['truncated object', Buffer.from('{"a":"é"', 'utf8')],
		['backslash right before a non-ASCII character', Buffer.from('"\\é"', 'utf8')],
		['three backslashes before a non-ASCII character', Buffer.from('"\\\\\\é"', 'utf8')],
		['backslash before an astral character', Buffer.from('{"a":"\\😀"}', 'utf8')],
		['a UTF-8 byte order mark before the JSON', Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from('{"a":1}', 'utf8')])],
		['a bare non-ASCII word', Buffer.from('é', 'utf8')],
		['non-ASCII after the value', Buffer.from('{"a":1}é', 'utf8')],
		['U+2028 outside a string', Buffer.from('{"a":1}\u2028', 'utf8')],
		['form-urlencoded', Buffer.from('title=Grüße&body=x', 'utf8')],
		['an empty body', Buffer.alloc(0)],
		['a non-ASCII key without quotes', Buffer.from('{é:1}', 'utf8')],
	];

	test('es03 invalid JSON keeps its JSON.parse outcome (error or value)', async () => {
		const { escapeJsonBody } = await loadGatewayModule();
		for (const [label, input] of invalid) {
			const output = escapeJsonBody(input);
			const a = parse(input.toString('utf8'));
			const b = parse(output.toString('utf8'));
			expect({ label, parses: b.ok }).toEqual({ label, parses: a.ok });
			if (a.ok && b.ok) expect(b.value).toEqual(a.value);
		}
	});

	test('es03-neg the oracle discriminates: a naive lexical escape changes the outcome of `"\\é"` (error → value)', () => {
		const naive = (b: Buffer): Buffer => Buffer.from(expectedLexical(b.toString('utf8')), 'latin1');
		const input = Buffer.from('"\\é"', 'utf8');
		expect(parse(input.toString('utf8')).ok).toBe(false);
		expect(parse(naive(input).toString('utf8')).ok).toBe(true);
	});

	test('es04 the M2-AC21 1 MiB multi-line non-ASCII note body: ASCII-only output, the parsed body has the same sha256', async () => {
		const { escapeJsonBody } = await loadGatewayModule();
		const large = largeBody('5e6a17ac');
		const input = Buffer.from(JSON.stringify({ title: 'M3-S6 es04 Grüße', body: large.body }), 'utf8');
		const output = escapeJsonBody(input);
		expect(isAscii(output)).toBe(true);
		const parsed = JSON.parse(output.toString('latin1')) as { body: string; title: string };
		expect(parsed.title).toBe('M3-S6 es04 Grüße');
		expect(createHash('sha256').update(parsed.body, 'utf8').digest('hex')).toBe(large.sha256);
	});

	test('es05 bytes that are not valid UTF-8 inside a string are decoded once (U+FFFD) and escaped', async () => {
		const { escapeJsonBody } = await loadGatewayModule();
		const input = Buffer.concat([Buffer.from('{"a":"x', 'utf8'), Buffer.from([0xff, 0xc3]), Buffer.from('y","b":"é"}', 'utf8')]);
		const output = escapeJsonBody(input);
		expect(isAscii(output)).toBe(true);
		expect(JSON.parse(output.toString('latin1'))).toEqual(JSON.parse(input.toString('utf8')));
		expect((JSON.parse(output.toString('latin1')) as { a: string }).a).toBe('x\ufffd\ufffdy');
	});
});
