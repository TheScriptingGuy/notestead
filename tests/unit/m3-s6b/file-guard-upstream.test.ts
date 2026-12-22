// The lead's M3-S6b r1 B1 (docs/reviews/M3-S6b-r1.md; docs/test-plans/M3-S6.md §M3-S6b r1 B1, M3-AC12, M3-AC17's last bullet):
// spellings of a `file:` URL that the pinned CLI's `POST /notes` still copies from the disk but A14 §7's normalisation (entities,
// %20/%28/%29, tab/LF/CR, then "contains file:") lets through. Found by probing upstream's own code at the pin (tests/harness/tools/upstream-file-oracle.ts)
// and confirmed against the real CLI in the headless image (contract ac12-b1). Two classes:
//   A  backslash escapes: CommonMark backslash escapes of ASCII punctuation in a link destination or reference definition are
//      removed by markdown-it (markdownUtils.extractFileUrls), so `file\:` reads as `file:`. Reached through `body` (inline, `<…>`,
//      reference definitions, with a title, `[embedded_pdf](…)` links), through `body_html` (HtmlToMd keeps the backslash in the
//      Markdown it writes; an HTML reference `&#92;`, `&bsol;` or `&#x5c` makes one), through `base_url` (HtmlToMd joins it into the
//      Markdown), and through a non-string `body_html` (the route interpolates the array into a string).
//   B  whitespace collapse: with `convert_to: "html"` the route runs html-minifier with `customAttrCollapse: /.*/`, which removes
//      every run of two or more whitespace characters (JS `\s`: space, NBSP, U+3000, U+2028, BOM, FF, VT, …) and every LF or CR
//      from attributes that are not URL-typed; `<embed src>` is one, and its `.pdf` URL is extracted and copied. So
//      `<embed src="fi  le:///….pdf">` reads as `file:///….pdf`.
// Rows:
//   fg08 each bypass → A14 §7's exact 400 for the field; nothing reaches the CLI.
//   fg09 **NEG control** the twin of each bypass without the `file:` URL (one scheme letter changed, the trick kept) is forwarded.
//   fg10 oracle (tests/harness/tools/upstream-file-oracle.ts, plain Node): the pinned upstream code copies the fixture for every fg08 note and copies nothing for its fg09 twin; and for the
//        spellings we probed that upstream does not copy (recorded as controls in the plan) it copies nothing. Green before the fix:
//        it is the evidence the rows rest on, and it fails if a pin bump changes what upstream copies.
//   fg11 (the lead's minor M1) an unexpected throw while the body is read (readBody's listeners), or after it (a synchronous throw from
//        withApi), is answered 500 `{"error":"Internal error"}` and logged; no unhandled rejection; the gateway serves the next
//        request. Seams: `IncomingMessage.prototype.on` (every way of reading a request body registers a listener through it, `once`
//        and async iteration included) throws once, at the first body listener registered for the marked request; `strategy.withApi`
//        is replaced as in er01 (read at call time).
import { afterEach, describe, expect, jest, test } from '@jest/globals';
import { IncomingMessage } from 'node:http';
import { bootServing, call, expectGateway, json, makeGatewayHarness, marker } from '../m3-s6/support.ts';
import type { GatewayBoot, GwResponse } from '../m3-s6/support.ts';
import { readVersionPin } from '../../support/repoRoot.ts';
import { fileGuardBypasses } from '../../support/fileGuardBypasses.ts';
import { upstreamCopies } from './upstreamOracle.ts';

const g = makeGatewayHarness('m3s6-guard-b1');

const bearer = (b: GatewayBoot): Record<string, string> => ({ Authorization: `Bearer ${b.token}` });
const txt = '/tmp/nst-m3s6-fixture.txt';
const pdf = '/tmp/nst-m3s6-fixture.pdf';
const bs = '\\';
const bypasses = fileGuardBypasses({ dir: '/tmp', txtName: 'nst-m3s6-fixture.txt', pdfName: 'nst-m3s6-fixture.pdf' });

// Probed (docs/test-plans/M3-S6.md §B1 probe), upstream copies nothing for these: the controls, recorded, not asserted on the guard.
const upstreamControls: { id: string; note: Record<string, unknown> }[] = [
	{ id: 'md-bs-letter', note: { body: `![x](f${bs}ile://${txt})` } },
	{ id: 'md-double-bs', note: { body: `![x](file${bs}${bs}://${txt})` } },
	{ id: 'md-bs-first', note: { body: `![x](${bs}file://${txt})` } },
	{ id: 'md-entity-bs', note: { body: `![x](file&#92;://${txt})` } },
	{ id: 'md-pct-e', note: { body: `![x](fil%65://${txt})` } },
	{ id: 'md-pct-colon', note: { body: `![x](file%3A//${txt})` } },
	{ id: 'md-pct-f', note: { body: `![x](%66ile://${txt})` } },
	{ id: 'md-nul', note: { body: `![x](fi\u0000le://${txt})` } },
	{ id: 'md-upper', note: { body: `![x](FILE://${txt})` } },
	{ id: 'html-pct-colon', note: { body_html: `<img src="file%3A//${txt}">` } },
	{ id: 'html-nul', note: { body_html: `<img src="fi\u0000le://${txt}">` } },
	{ id: 'html-2-spaces', note: { body_html: `<img src="fi  le://${txt}">` } },
	{ id: 'convert-img-2-spaces', note: { body_html: `<img src="fi  le://${txt}">`, convert_to: 'html' } },
	{ id: 'convert-object-2-spaces', note: { body_html: `<object data="fi  le://${pdf}"></object>`, convert_to: 'html' } },
	{ id: 'convert-embed-1-space', note: { body_html: `<embed src="fi le://${pdf}">`, convert_to: 'html' } },
	{ id: 'convert-embed-lf-space', note: { body_html: `<embed src="fi\n le://${pdf}">`, convert_to: 'html' } },
	{ id: 'convert-img-bs', note: { body_html: `<img src="file${bs}://${txt}">`, convert_to: 'html' } },
	{ id: 'markup-html-bs', note: { body: `<img src="file${bs}://${txt}">`, markup_language: 2 } },
	{ id: 'base-entity-bs', note: { base_url: 'file&#92;:///tmp/', body_html: '<img src="nst-m3s6-fixture.txt">' } },
	{ id: 'base-split-scheme', note: { base_url: 'file', body_html: `<img src=":///${txt.slice(1)}">` } },
	{ id: 'base-protocol-relative-bs', note: { base_url: `file${bs}://x`, body_html: `<img src="/${txt}">` } },
	{ id: 'md-base-relative-bs', note: { base_url: `file${bs}:///tmp/`, body: '![x](nst-m3s6-fixture.txt)' } },
];

// ADR-0003 A14 §7: the one 400 text, for the first offending field.
const guardError = (field: string): { error: string } => ({ error: `POST /notes: ${field} contains "file:"; the gateway refuses it because POST /notes copies file: URLs into the note. Create the note without ${field}, then set it with PUT /notes/:id, which never downloads files (or set GATEWAY_ALLOW_FILE_URLS=true)` });

const post = (b: GatewayBoot, m: string, tag: string, body: string): Promise<GwResponse> =>
	call(b.ctx, { method: 'POST', path: `/api/notes?${m}=${tag}`, headers: { ...bearer(b), 'Content-Type': 'application/json' }, body });

describe('M3-S6b r1 (docs/reviews/M3-S6b-r1.md): B1 and M1', () => {
	describe('b1 (blocker): file: spellings upstream copies that A14 §7 let through', () => {
		afterEach(async () => {
			jest.restoreAllMocks();
			await g.cleanup();
		});

		test('fg08 each bypass (class A backslash escapes, class B html-minifier whitespace collapse) → A14\'s 400 for the field; nothing forwarded', async () => {
			const b = await bootServing(g);
			const m = marker('fg08');
			const answers: { id: string; status: number; type: string; body: unknown }[] = [];
			for (const v of bypasses) {
				const r = await post(b, m, v.id, JSON.stringify(v.note));
				expectGateway(r);
				answers.push({ id: v.id, status: r.status, type: String(r.headers['content-type'] ?? ''), body: r.status === 400 ? json(r) : r.text.slice(0, 120) });
			}
			expect(answers).toEqual(bypasses.map(v => ({ id: v.id, status: 400, type: expect.stringMatching(/^application\/json\b/), body: guardError(v.field) })));
			expect(b.stub.with(m).map(s => s.query.get(m))).toEqual([]);
		});

		test('fg09 NEG control: the twin of each bypass with no file: URL (a scheme letter changed, the trick kept) is forwarded', async () => {
			const b = await bootServing(g);
			const m = marker('fg09');
			const statuses: { id: string; status: number }[] = [];
			for (const v of bypasses) {
				const r = await post(b, m, v.id, JSON.stringify(v.clean));
				expectGateway(r);
				statuses.push({ id: v.id, status: r.status });
			}
			expect(statuses).toEqual(bypasses.map(v => ({ id: v.id, status: 200 })));
			expect(b.stub.with(m).map(s => s.query.get(m))).toEqual(bypasses.map(v => v.id));
		});

		test('fg10 oracle at the pin: upstream copies the fixture for every fg08 note, nothing for its fg09 twin, nothing for the probed controls', () => {
			const plain = { body: `![x](file://${txt})` };
			const o = upstreamCopies([...bypasses.map(v => v.note), ...bypasses.map(v => v.clean), ...upstreamControls.map(c => c.note), plain]);
			expect(o.libVersion).toBe(readVersionPin().cli.version);
			const n = bypasses.length;
			const nothing = (r: string[] | { error: string }): string[] => (Array.isArray(r) ? r : []);
			expect(bypasses.map((v, i) => ({ id: v.id, bypass: o.results[i], twin: nothing(o.results[n + i]) })))
				.toEqual(bypasses.map(v => ({ id: v.id, bypass: [v.copies], twin: [] })));
			// An error is upstream throwing before any download (e.g. new URL() of an unparsable base_url): nothing is copied either.
			expect(upstreamControls.map((c, i) => ({ id: c.id, copies: nothing(o.results[2 * n + i]) }))).toEqual(upstreamControls.map(c => ({ id: c.id, copies: [] })));
			// The oracle sees the plain spelling (A14's first row), so the empty answers above are not a broken oracle.
			expect(o.results[o.results.length - 1]).toEqual([txt]);
		});
	});

	describe('m1 (minor): an unexpected throw around the body read never kills the supervisor', () => {
		const rejections: unknown[] = [];
		const onRejection = (reason: unknown): void => {
			rejections.push(reason);
		};

		afterEach(async () => {
			process.off('unhandledRejection', onRejection);
			rejections.length = 0;
			jest.restoreAllMocks();
			await g.cleanup();
		});

		const expectInternalError = (b: GatewayBoot, r: GwResponse, m: string): void => {
			expect({
				status: r.status,
				type: String(r.headers['content-type'] ?? ''),
				body: r.text,
				logged: b.ctx.lines.some(l => l.includes('Data API gateway: unexpected error') && l.includes(m)),
				unhandled: rejections.map(e => String(e).slice(0, 120)),
			}).toEqual({ status: 500, type: expect.stringMatching(/^application\/json\b/), body: '{"error":"Internal error"}', logged: true, unhandled: [] });
		};

		test('fg11a readBody throws (a body listener throws for this request) → 500 Internal error, logged, no unhandled rejection; the next request is served', async () => {
			process.on('unhandledRejection', onRejection);
			const b = await bootServing(g);
			const m = marker('fg11a');
			const original = IncomingMessage.prototype.on;
			// Once: the first body listener the gateway registers for the marked request. Node's server registers its own later (to drain
			// an unread body after the answer); those must work.
			let thrown = false;
			jest.spyOn(IncomingMessage.prototype, 'on').mockImplementation(function(this: IncomingMessage, event: string | symbol, listener: (...args: unknown[]) => void) {
				if (!thrown && String(this.url ?? '').includes(m) && ['data', 'end', 'readable'].includes(String(event))) {
					thrown = true;
					throw new TypeError(`${m} body listener failed`);
				}
				return original.call(this, event, listener);
			});
			const r = await call(b.ctx, { method: 'POST', path: `/api/notes?${m}=1`, headers: { ...bearer(b), 'Content-Type': 'application/json' }, body: '{"title":"fg11a"}' });
			expectGateway(r);
			expectInternalError(b, r, m);
			jest.restoreAllMocks();
			const next = await call(b.ctx, { method: 'GET', path: `/api/notes?fields=id&${m}=next`, headers: bearer(b) });
			expect(next.status).toBe(200);
			expect(b.stub.with(m).map(s => s.query.get(m))).toEqual(['next']);
		});

		test('fg11b the code after the body read throws (withApi throws synchronously) → 500 Internal error, logged, no unhandled rejection; the next request is served', async () => {
			process.on('unhandledRejection', onRejection);
			const b = await bootServing(g);
			const m = marker('fg11b');
			const strategy = b.ctx.sup.strategy as unknown as { withApi: (...args: unknown[]) => Promise<unknown> };
			const real = strategy.withApi;
			strategy.withApi = (() => {
				throw new TypeError(`${m} withApi threw synchronously`);
			}) as unknown as typeof strategy.withApi;
			const r = await call(b.ctx, { method: 'GET', path: `/api/notes?fields=id&${m}=1`, headers: bearer(b) });
			expectGateway(r);
			expectInternalError(b, r, m);
			strategy.withApi = real;
			const next = await call(b.ctx, { method: 'GET', path: `/api/notes?fields=id&${m}=next`, headers: bearer(b) });
			expect(next.status).toBe(200);
			expect(b.stub.with(m).map(s => s.query.get(m))).toEqual(['next']);
		});
	});
});
