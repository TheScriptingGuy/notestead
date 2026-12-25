// M4-AC7, the sanitizer itself, table-driven (docs/test-plans/M4-S7.md §Rows; ADR-0008 "Body sanitizer"; ADR-0004 R-M4 §6, §7 O20 = B;
// ADR-0003 A16 §2). The seam is Z1: refusedTarget(text, { allowRemoteLinks }) returns undefined for an accepted body, or the target it
// refuses (a string that names it). Every row of tests/support/bodySanitizerRows.ts runs with the flag unset (false) and set (true):
//   sz-safe    `:/<32hex>`, `#anchor`, plain text (and scheme-like words in prose): accepted, both settings.
//   sz-link    O20 = B: https LINKS (inline, reference-style, autolink, bare text, <a href>, case variants): accepted, both settings.
//   sz-remote  NEG of sz-link: https IMAGES and EMBEDS (![](), reference image, <img>, <source>, srcset, <embed>, <iframe>, <object>,
//              <video>, <audio>, <link>): refused with the flag unset, the result naming the target; accepted with the flag true.
//   sz-never   file:, data:, http:, javascript:, // and anything not on ADR-0008's list, in Markdown and HTML, with case, whitespace,
//              percent-encoding, HTML references, and A16's three classes (backslash escapes, whitespace/control/format characters
//              inside the scheme, double HTML encoding): refused with and without the flag, naming the target.
//   sz-a16     every A16 bypass text of tests/support/fileGuardBypasses.ts that is a body (Markdown, or HTML as a body), used as an MCP
//              body: refused (the gateway's list, through the same normaliser).
//   sz-perf    (VERIFY) a 2 MiB hostile body is judged within 5 s: the scan is linear with a small constant.
//   sz-big     M2-AC21's 1 MiB multi-line non-ASCII body (no target) is accepted (the contract ac19 rows send it through the sanitizer).
//   sz-cover   GUARD: the table holds at least one row of every class the AC and R-M4 §6 name, so a class can't be dropped silently.
import { describe, expect, test } from '@jest/globals';
import { acceptedWith, sanitizerRows } from '../../support/bodySanitizerRows.ts';
import type { SanitizerRow } from '../../support/bodySanitizerRows.ts';
import { fileGuardBypasses } from '../../support/fileGuardBypasses.ts';
import { largeBody } from '../../e2e/support/noteBodies.ts';
import { loadSanitizer } from './support.ts';

const outcome = (target: string | undefined, r: SanitizerRow): Record<string, unknown> => (target === undefined
	? { accepted: true }
	: { accepted: false, names: r.names === undefined ? 'no names in the row' : String(target).includes(r.names) });
const expected = (r: SanitizerRow, allow: boolean): Record<string, unknown> => (acceptedWith(r, allow) ? { accepted: true } : { accepted: false, names: true });

const label = (r: SanitizerRow): string => `${r.id} ${r.cls}`;

describe('M4-AC7 the body sanitizer (unit, table-driven)', () => {
	for (const allow of [false, true]) {
		const flag = allow ? 'MCP_ALLOW_REMOTE_LINKS=true' : 'MCP_ALLOW_REMOTE_LINKS unset';
		for (const expect_ of ['safe', 'link', 'remote', 'never'] as const) {
			const rows = sanitizerRows.filter(r => r.expect === expect_);
			test.each(rows.map(r => [label(r), r] as const))(`sz-${expect_} (${flag}) %s`, async (_name, r) => {
				const refusedTarget = await loadSanitizer();
				expect(outcome(refusedTarget(r.text, { allowRemoteLinks: allow }), r)).toEqual(expected(r, allow));
			});
		}
	}

	test('sz-a16 every A16 bypass body of the gateway list (Markdown, and HTML used as a body) is refused, with and without the flag', async () => {
		const refusedTarget = await loadSanitizer();
		const bypasses = fileGuardBypasses({ dir: '/etc/nst-s7', txtName: 'hostname.txt', pdfName: 'doc.pdf' });
		const bodies = bypasses.flatMap(b => {
			const value = b.field === 'body' ? b.note.body : b.field === 'body_html' ? b.note.body_html : undefined;
			return typeof value === 'string' ? [{ id: b.id, text: value }] : [];
		});
		// Control: the list really holds Markdown and HTML bodies of all three classes.
		expect(bodies.length).toBeGreaterThanOrEqual(20);
		const out = bodies.flatMap(b => [false, true].map(allow => ({ id: b.id, allow, refused: refusedTarget(b.text, { allowRemoteLinks: allow }) !== undefined })));
		expect(out).toEqual(bodies.flatMap(b => [false, true].map(allow => ({ id: b.id, allow, refused: true }))));
	});

	test('sz-big the 1 MiB multi-line non-ASCII body of M2-AC21 (no target) is accepted', async () => {
		const refusedTarget = await loadSanitizer();
		expect(refusedTarget(largeBody('5a7b1c9d').body, { allowRemoteLinks: false })).toBeUndefined();
	});

	// VERIFY (2026-12-25, follow-up (c)): the work per body must stay linear with a small constant. The first build re-scans up to 4096
	// characters at every `](`, `![x](` and CSS `url(`, so a 10 MiB body of them holds the supervisor's event loop for about 224 s on the Pi
	// (MCP runs in the supervisor's process, R-M4 §1: /healthz and sync stall with it). ADR-0003 A16 §7 measured the normaliser's worst
	// 10 MiB at 2.1 s. The bound here is 5 s for 2 MiB, ten times what a linear scan needs on the Pi; the first build takes about 40 s.
	test('sz-perf a 2 MiB hostile body (repeated `](`, `![x](`, CSS `url(`) is judged within 5 s', async () => {
		const refusedTarget = await loadSanitizer();
		const size = 2 * 1024 * 1024;
		const bodies: Record<string, string> = {
			closeParen: ']('.repeat(size / 2),
			imageOpen: '![x]('.repeat(Math.floor(size / 5)),
			cssUrl: `<p style="${'url('.repeat(Math.floor(size / 4))}">x</p>`,
			// round 2: the shapes the every-`]:` definition reading made the slowest (about 1.3 s each at 2 MiB on the Pi)
			definitions: '[a]: x\n'.repeat(Math.floor(size / 7)),
			quotedDefinitions: '> [a]:\n'.repeat(Math.floor(size / 7)),
		};
		const out: Record<string, string> = {};
		for (const [name, body] of Object.entries(bodies)) {
			const started = Date.now();
			refusedTarget(body, { allowRemoteLinks: false });
			const ms = Date.now() - started;
			out[name] = ms < 5_000 ? 'within 5 s' : `${ms} ms`;
		}
		expect(out).toEqual({ closeParen: 'within 5 s', imageOpen: 'within 5 s', cssUrl: 'within 5 s', definitions: 'within 5 s', quotedDefinitions: 'within 5 s' });
	}, 600_000);

	test('sz-cover GUARD the table covers every class M4-AC7 and R-M4 §6 name', () => {
		const has = (pattern: RegExp, expect_: string): boolean => sanitizerRows.some(r => r.expect === expect_ && pattern.test(r.text));
		const classes: Record<string, boolean> = {
			// accepted
			resource: has(/\(:\/[0-9a-f]{32}\)/, 'safe'), anchor: has(/\(#/, 'safe'), plain: sanitizerRows.some(r => r.expect === 'safe' && !/[[<]/.test(r.text)),
			// O20 = B: the must-accept link forms
			linkInline: has(/\[[^\]]*\]\(https:/, 'link'), linkRef: has(/^\[r\]: https:/m, 'link'), autolink: has(/<https:/, 'link'), bare: has(/ https:\/\//, 'link'),
			aHref: has(/<a href="https:/, 'link'), linkCase: has(/HTTPS:/, 'link'),
			// their NEG: https images and embeds
			...Object.fromEntries(['!\\[\\]\\(https:', '<img src="https:', '<source src="https:', 'srcset="https:', '<embed ', '<iframe ', '<object ', '<video src', '<audio ', '<link '].map(p => [`remote ${p}`, has(new RegExp(p), 'remote')])),
			remoteRef: has(/^\[r\]: https:/m, 'remote'),
			// the refused schemes, in Markdown and HTML
			...Object.fromEntries(['file:', 'data:', 'http:', 'javascript:', '\\(//', '"//'].map(p => [`never ${p}`, has(new RegExp(p), 'never')])),
			refRefused: has(/^\[r\]: (javascript|file):/m, 'never'), htmlImg: has(/<img src="file:/, 'never'), htmlA: has(/<a href="javascript:/, 'never'), htmlSource: has(/<source src="file:/, 'never'),
			autolinkRefused: has(/<file:|<javascript:|<http:/, 'never'),
			// the variants and A16's three classes
			upper: has(/FILE:/, 'never'), percent: has(/%3A|%66|%09/, 'never'), backslash: has(/file\\:/, 'never'), control: sanitizerRows.some(r => r.expect === 'never' && [...r.text].some(ch => { const c = ch.charCodeAt(0); return (c < 0x20 && c !== 0x0a) || (c >= 0x80 && c < 0xa0); })),
			format: has(/[\u200b\u00ad\ufeff]/, 'never'), double: has(/&amp;(colon|#58|#x3a);/, 'never'),
			// R-S7 §3: every render-time load, in both outcomes, and its NEG
			...Object.fromEntries([['style url', /style="[^"]*url\(/], ['<style> url', /<style>[^<]*url\(/], ['@import', /@import/], ['css escape', /\\75 rl\(|u\\rl\(/], ['svg image href', /<image href=/],
				['use xlink:href', /xlink:href=/], ['input image', /<input type="image"/], ['body background', /<body background=/], ['poster', /poster=/], ['ping', /ping=/]]
				.flatMap(([k, p]) => [[`remote ${String(k)}`, has(p as RegExp, 'remote')], [`never ${String(k)}`, has(p as RegExp, 'never')]])),
			embeddedPdfLink: has(/^\[embedded_pdf\]\(https:/, 'link'), embeddedPdfFile: has(/^\[embedded_pdf\]\(file:/, 'never'),
			styleNoUrl: sanitizerRows.some(r => r.expect === 'safe' && /style="/.test(r.text) && !/url\(/.test(r.text)), styleResource: has(/url\(:\/[0-9a-f]{32}\)/, 'safe'),
		};
		expect(Object.entries(classes).filter(([, ok]) => !ok).map(([k]) => k)).toEqual([]);
		// Every refused or flag-dependent row names its target; ids are unique.
		expect(sanitizerRows.filter(r => (r.expect === 'remote' || r.expect === 'never') && !r.names).map(r => r.id)).toEqual([]);
		expect(new Set(sanitizerRows.map(r => r.id)).size).toBe(sanitizerRows.length);
	});
});
