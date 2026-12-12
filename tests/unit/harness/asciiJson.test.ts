// M2-S11-U02 (docs/test-plans/M2-S11.md D9; ADR-0013 point 4): the harness's ASCII-only JSON encoder. Every request body the
// M2-S11 tests send to the CLI's Data API as "escaped" goes through `toAsciiJson`. Per row: the exact output, every character
// below U+0080, and JSON.parse returns the input. The negative control: plain JSON.stringify fails the same ASCII-only
// expectation on every non-ASCII row, so the expectation discriminates and the encoder is what makes it pass.
import { describe, expect, test } from '@jest/globals';
import { isAsciiOnly, toAsciiJson } from '../../support/asciiJson.ts';

interface Row { name: string; input: unknown; expected: string; nonAscii: boolean }

const rows: Row[] = [
	{ name: 'plain ASCII', input: 'Hello, world 123', expected: '"Hello, world 123"', nonAscii: false },
	{ name: 'U+007F stays as is (ASCII)', input: 'a\u007fb', expected: '"a\u007fb"', nonAscii: false },
	{ name: 'control characters (JSON.stringify escapes them already)', input: '\u0000\u0001\t\n\r\u001f', expected: '"\\u0000\\u0001\\t\\n\\r\\u001f"', nonAscii: false },
	{ name: 'quotes and backslashes', input: 'say "hi" \\ path\\to\\file', expected: '"say \\"hi\\" \\\\ path\\\\to\\\\file"', nonAscii: false },
	{ name: 'text that already looks escaped stays literal', input: 'caf\\u00e9', expected: '"caf\\\\u00e9"', nonAscii: false },
	{ name: 'U+0080, the first escaped code unit', input: '\u0080', expected: '"\\u0080"', nonAscii: true },
	{ name: 'Latin-1 with diacritics', input: 'Ünïcödé', expected: '"\\u00dcn\\u00efc\\u00f6d\\u00e9"', nonAscii: true },
	{ name: 'Greek and Cyrillic', input: 'Δέλτα Привет', expected: '"\\u0394\\u03ad\\u03bb\\u03c4\\u03b1 \\u041f\\u0440\\u0438\\u0432\\u0435\\u0442"', nonAscii: true },
	{ name: 'Hebrew and Arabic', input: 'שלום سلام', expected: '"\\u05e9\\u05dc\\u05d5\\u05dd \\u0633\\u0644\\u0627\\u0645"', nonAscii: true },
	{ name: 'CJK and a 3-byte check mark', input: '日本語 ✓', expected: '"\\u65e5\\u672c\\u8a9e \\u2713"', nonAscii: true },
	{ name: 'U+FFFF, the last escaped code unit', input: '\uffff', expected: '"\\uffff"', nonAscii: true },
	{ name: 'astral: an emoji as a surrogate pair', input: '😀', expected: '"\\ud83d\\ude00"', nonAscii: true },
	{ name: 'astral: U+10FFFF', input: '\u{10ffff}', expected: '"\\udbff\\udfff"', nonAscii: true },
	{ name: 'a ZWJ sequence (family emoji)', input: '👨‍👩‍👧', expected: '"\\ud83d\\udc68\\u200d\\ud83d\\udc69\\u200d\\ud83d\\udc67"', nonAscii: true },
	{ name: 'an emoji with a skin tone and a variation selector', input: '👍🏽 ❤️', expected: '"\\ud83d\\udc4d\\ud83c\\udffd \\u2764\\ufe0f"', nonAscii: true },
	{ name: 'U+2028 and U+2029 (JSON.stringify leaves them raw)', input: 'a\u2028b\u2029c', expected: '"a\\u2028b\\u2029c"', nonAscii: true },
	{ name: 'a lone high surrogate (JSON.stringify escapes it)', input: 'x\ud800y', expected: '"x\\ud800y"', nonAscii: false },
	{ name: 'a lone low surrogate (JSON.stringify escapes it)', input: 'x\udc00y', expected: '"x\\udc00y"', nonAscii: false },
	{ name: 'quotes and backslashes next to non-ASCII', input: '"é"\\ü', expected: '"\\"\\u00e9\\"\\\\\\u00fc"', nonAscii: true },
	{ name: 'a note object with non-ASCII keys, values and a nested array', input: { title: 'Ω', body: 'a\nб', ключ: ['✓', 1, null, true] }, expected: '{"title":"\\u03a9","body":"a\\n\\u0431","\\u043a\\u043b\\u044e\\u0447":["\\u2713",1,null,true]}', nonAscii: true },
	{ name: 'numbers, booleans and null are unchanged', input: { a: 1.5, b: false, c: null }, expected: '{"a":1.5,"b":false,"c":null}', nonAscii: false },
];

describe('M2-S11-U02 toAsciiJson (the harness encoder, ADR-0013)', () => {
	test.each(rows)('$name: the exact output', ({ input, expected }) => {
		expect(toAsciiJson(input)).toBe(expected);
	});

	test.each(rows)('$name: every character is below U+0080', ({ input }) => {
		const out = toAsciiJson(input);
		expect(isAsciiOnly(out)).toBe(true);
		expect([...Buffer.from(out, 'utf8')].every(b => b < 0x80)).toBe(true);
	});

	test.each(rows)('$name: JSON.parse returns the input', ({ input }) => {
		expect(JSON.parse(toAsciiJson(input))).toEqual(input);
	});

	test.each(rows.filter(r => r.nonAscii))('negative control, $name: plain JSON.stringify is not ASCII-only', ({ input }) => {
		const plain = JSON.stringify(input);
		expect(isAsciiOnly(plain)).toBe(false);
		expect([...Buffer.from(plain, 'utf8')].some(b => b >= 0x80)).toBe(true);
	});

	test.each(rows.filter(r => !r.nonAscii))('$name: an input JSON.stringify already writes as ASCII is unchanged', ({ input }) => {
		expect(toAsciiJson(input)).toBe(JSON.stringify(input));
	});

	test('the hex digits are lowercase', () => {
		expect(toAsciiJson('\u00ff\u0abc\uabcd')).toBe('"\\u00ff\\u0abc\\uabcd"');
	});

	test('a value JSON.stringify can\'t serialise throws instead of sending "undefined"', () => {
		expect(() => toAsciiJson(undefined)).toThrow(/not serialisable/);
		expect(() => toAsciiJson(() => 1)).toThrow(/not serialisable/);
	});

	test('isAsciiOnly: the empty string is ASCII, U+0080 is not, U+007F is', () => {
		expect(isAsciiOnly('')).toBe(true);
		expect(isAsciiOnly('\u007f')).toBe(true);
		expect(isAsciiOnly('\u0080')).toBe(false);
	});
});
