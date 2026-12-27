// M4-AC19 encoder (docs/test-plans/M4-S1a.md; ADR-0013, L27): `toAsciiJson` of notestead-mcp/data-api-client, table-driven. For every
// row the output has only bytes below 0x80 and JSON.parse of it deep-equals the input.
//   aj01-aj10 the rows of M4-AC19: BMP and astral text, lone surrogates, control characters, `"`, `\`, U+2028/U+2029, already
//             escaped input, plain ASCII, non-ASCII object keys and nesting.
//   aj11      plain ASCII input encodes exactly as JSON.stringify does (no needless escaping).
//   aj-neg    NEG (sensitivity of the oracle): plain JSON.stringify fails the byte check on the non-ASCII rows, so the table can fail.
import { describe, expect, test } from '@jest/globals';
import { isAscii, loadClientModule } from './support.ts';

const rows: [string, unknown][] = [
	['aj01 BMP text (Latin-1, Greek, CJK)', { title: 'Grüße Δ 中文 naïve', body: 'éÿĀ￯' }],
	['aj02 astral text (emoji, musical symbol, a surrogate pair at a string end)', { body: '😀 𝄞 x', t: 'end 𐍈' }],
	['aj03 lone surrogates (high, low, reversed pair)', { a: '\ud800', b: 'x\udc00y', c: '\udc00\ud800' }],
	['aj04 control characters U+0000-U+001F and U+007F', { body: `${Array.from({ length: 32 }, (_, i) => String.fromCharCode(i)).join('')}\u007f` }],
	['aj05 quote and backslash', { body: 'say "hi" \\ path\\to\\file \\"' }],
	['aj06 U+2028 and U+2029', { body: 'line\u2028sep\u2029para' }],
	['aj07 already escaped text stays text', { body: '\\u00e9 is not é; \\n is not a newline; \\\\u0041' }],
	['aj08 plain ASCII', { title: 'Plain ASCII 123', tags: ['a', 'b'], n: 42, ok: true, none: null }],
	['aj09 non-ASCII keys and nesting', { 'clé': { 'ключ': ['值', { '😀': 'x' }] } }],
	['aj10 a 1 MiB multi-line non-ASCII body (the M2-AC21 shape)', { body: 'Zeile Grüße 中文 😀\n'.repeat(40_000) }],
];

describe('M4-AC19 toAsciiJson (ADR-0013)', () => {
	for (const [name, value] of rows) {
		test(`${name}: only bytes below 0x80, and JSON.parse returns the input`, async () => {
			const { toAsciiJson } = await loadClientModule();
			const out = toAsciiJson(value);
			expect(typeof out).toBe('string');
			const bytes = Buffer.from(out, 'utf8');
			expect({ ascii: isAscii(bytes), firstNonAscii: bytes.findIndex(b => b >= 0x80) }).toEqual({ ascii: true, firstNonAscii: -1 });
			expect(JSON.parse(out)).toEqual(value);
		});
	}

	test('aj11 plain ASCII input is encoded exactly as JSON.stringify encodes it', async () => {
		const { toAsciiJson } = await loadClientModule();
		const value = rows[7][1];
		expect(toAsciiJson(value)).toBe(JSON.stringify(value));
	});

	test('aj-neg NEG plain JSON.stringify fails the byte check on every non-ASCII row (the oracle can fail)', () => {
		const failing = rows.filter(([name]) => !/^aj0[3-5]|^aj0[78]/.test(name)).map(([name, value]) => [name, isAscii(Buffer.from(JSON.stringify(value), 'utf8'))]);
		expect(failing.every(([, ascii]) => ascii === false)).toBe(true);
		expect(failing.length).toBeGreaterThanOrEqual(5);
	});
});
