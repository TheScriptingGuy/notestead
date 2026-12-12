// The note bodies of M2-AC21 (docs/test-plans/M2-S11.md D2): an exact-size, multi-line, mostly non-ASCII body made from
// the test's run tag, and the digest that both the test and the in-container probe compute (bytes, lines, sha256).
// Pure: no Playwright import (M2-S11-U01).
import { createHash } from 'node:crypto';

export const MiB = 1024 * 1024;

export interface BodyDigest { bytes: number; lines: number; sha256: string }

export interface LargeBody extends BodyDigest {
	body: string;
	// JavaScript string length (UTF-16 code units), which is what CodeMirror's document length counts
	utf16Length: number;
	firstLine: string;
	lastLine: string;
}

// Lines are split on '\n' only: the bodies never hold '\r', U+2028 or U+2029, so every splitter agrees.
export const bodyDigest = (body: string): BodyDigest => ({
	bytes: Buffer.byteLength(body, 'utf8'),
	lines: body.split('\n').length,
	sha256: createHash('sha256').update(body, 'utf8').digest('hex'),
});

// Latin with diacritics, Greek, Cyrillic, Hebrew, Arabic, CJK, symbols and a 4-byte emoji (a UTF-16 surrogate pair).
const words = ['Ünïcödé', 'Grüße', 'Ærøskøbing', 'ñandú', 'Δέλτα', 'λόγος', 'Привет', 'мир', 'שלום', 'مرحبا', '日本語のテキスト', '中文字符', '한국어', '✓', '€', '😀', 'Ωmega', 'çédille'];

const lineFor = (run: string, i: number): string => {
	const parts = [run, String(i).padStart(5, '0')];
	for (let k = 0; k < 7; k++) parts.push(words[(i * 7 + k) % words.length]);
	return parts.join(' ');
};

// The longest a generated line can be, in UTF-8 bytes (a generous bound: 7 words of at most 24 bytes, plus the prefix).
const maxLineBytes = 256;
// What the last line needs at least: its prefix and room for the padding below.
const lastLineMin = 64;

// Pads with 3-byte '✓' and 2-byte 'é' to exactly `n` bytes (n >= 4 is always reachable).
const pad = (n: number): string => {
	const twos = n % 3 === 0 ? 0 : n % 3 === 2 ? 1 : 2;
	return 'é'.repeat(twos) + '✓'.repeat((n - 2 * twos) / 3);
};

export const largeBody = (run: string, targetBytes = MiB): LargeBody => {
	if (!/^[0-9a-f]{8}$/.test(run)) throw new Error(`largeBody: the run tag must be 8 hex characters (${JSON.stringify(run)})`);
	if (targetBytes < maxLineBytes + lastLineMin) throw new Error(`largeBody: a target of ${targetBytes} bytes is too small`);
	const lines: string[] = [];
	let bytes = 0;
	for (let i = 0; ; i++) {
		const line = i % 64 === 63 ? '' : lineFor(run, i);
		const add = Buffer.byteLength(line, 'utf8') + (lines.length ? 1 : 0);
		// keep room for one more full line's worth before the last line, so the last line is never too short
		if (bytes + add + 1 + lastLineMin + maxLineBytes > targetBytes) break;
		lines.push(line);
		bytes += add;
	}
	const prefix = `${run} end `;
	const remaining = targetBytes - bytes - (lines.length ? 1 : 0) - Buffer.byteLength(prefix, 'utf8');
	lines.push(prefix + pad(remaining));
	const body = lines.join('\n');
	const digest = bodyDigest(body);
	if (digest.bytes !== targetBytes) throw new Error(`largeBody: made ${digest.bytes} bytes, not ${targetBytes}`);
	return { body, ...digest, utf16Length: body.length, firstLine: lines[0], lastLine: lines[lines.length - 1] };
};
