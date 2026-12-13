// M2-S11-U01 (docs/test-plans/M2-S11.md D2): the 1 MiB non-ASCII note body of M2-AC21 and its expected digest.
import { createHash } from 'node:crypto';
import { describe, expect, test } from '@jest/globals';
import { MiB, bodyDigest, largeBody } from '../../e2e/support/noteBodies.ts';

const run = 'a1b2c3d4';
const sha = (s: string): string => createHash('sha256').update(s, 'utf8').digest('hex');

describe('M2-S11-U01 note bodies', () => {
	describe('largeBody', () => {
		const spec = largeBody(run);
		const lines = spec.body.split('\n');

		test('is exactly 1 MiB of UTF-8 and reports its own digest', () => {
			expect(Buffer.byteLength(spec.body, 'utf8')).toBe(MiB);
			expect(spec.bytes).toBe(MiB);
			expect(spec.sha256).toBe(sha(spec.body));
			expect(spec.utf16Length).toBe(spec.body.length);
			expect(spec.lines).toBe(lines.length);
			expect(spec.firstLine).toBe(lines[0]);
			expect(spec.lastLine).toBe(lines[lines.length - 1]);
		});

		test('is multi-line, and every line splitter counts the same lines', () => {
			expect(spec.lines).toBeGreaterThan(5_000);
			expect(spec.body).not.toMatch(/[\r\u2028\u2029]/);
			expect(spec.body.endsWith('\n')).toBe(false);
			expect(lines.filter(l => l === '').length).toBeGreaterThan(10);
		});

		test('is mostly non-ASCII text, with a 4-byte character', () => {
			const asciiBytes = [...spec.body].filter(c => c.charCodeAt(0) < 0x80).length;
			expect(asciiBytes).toBeLessThan(MiB / 2);
			expect([...spec.body].some(c => Buffer.byteLength(c, 'utf8') === 4)).toBe(true);
		});

		test('carries the run tag on every non-blank line', () => {
			expect(lines.filter(l => l !== '' && !l.startsWith(`${run} `))).toEqual([]);
		});

		test('is deterministic per run and different per run', () => {
			expect(largeBody(run).sha256).toBe(spec.sha256);
			expect(largeBody('0f0f0f0f').sha256).not.toBe(spec.sha256);
		});

		test('hits a small target exactly too', () => {
			for (const target of [4096, 4097, 4098, 4099]) {
				const small = largeBody(run, target);
				expect(Buffer.byteLength(small.body, 'utf8')).toBe(target);
				expect(small.bytes).toBe(target);
			}
		});

		test('refuses a bad run tag or a target too small', () => {
			expect(() => largeBody('XYZ')).toThrow(/run tag/);
			expect(() => largeBody(run, 100)).toThrow(/too small/);
		});
	});

	describe('bodyDigest', () => {
		test('of the empty body', () => {
			expect(bodyDigest('')).toEqual({ bytes: 0, lines: 1, sha256: sha('') });
		});

		test('counts UTF-8 bytes, not characters', () => {
			expect(bodyDigest('é\n😀')).toEqual({ bytes: 7, lines: 2, sha256: sha('é\n😀') });
		});
	});
});
