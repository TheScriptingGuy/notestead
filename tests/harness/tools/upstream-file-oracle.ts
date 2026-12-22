// The lead's M3-S6b r1 B1 (docs/reviews/M3-S6b-r1.md; docs/test-plans/M3-S6.md §M3-S6b r1 B1): which files the pinned CLI's
// `POST /notes` would copy from the disk for a request note, decided by upstream's own code at the pin. Plain Node (run by
// tests/unit/m3-s6b/upstreamOracle.ts with spawnSync): the modules are required from the headless package's node_modules (the
// `joplin` CLI at upstream/joplin-version.json's pin and its `@joplin/lib`) exactly as the CLI requires them, and never copied.
// Jest cannot load them (its require hook does not take @joplin/lib's ESM dependencies), hence the child process.
//
// Upstream's route (`upstream:packages/lib/services/rest/routes/notes.ts`, cli-v3.7.1), for a POST:
//   requestNoteToNote: `body`, or `body_html` → html-minifier (convert_to "html", then htmlUtils.prependBaseUrl) or HtmlToMd (with
//   `base_url`); `markup_language` from the request; extractMediaUrls (markupLanguageUtils image and PDF URLs, each list unique);
//   then per URL, downloadMediaFile: markdownUtils.unescapeLinkUrl, urlUtils.urlProtocol, and for `file:` fileUriToPath + copy.
// The dispatch between those calls is restated here (no logic of ours); every parser and URL function is upstream's.
//
// stdin: a JSON array of request notes. stdout: {"libVersion": "...", "results": [["/copied/path", ...] | {"error": "..."}, ...]}.
// An error is upstream throwing before any download (the route answers an error and copies nothing).
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { findRepoRoot } from '../../support/repoRoot.ts';

type Lib = Record<string, unknown>;

const headless = createRequire(join(findRepoRoot(), 'packages', 'headless', 'package.json'));
const lib = createRequire(headless.resolve('@joplin/lib/package.json'));
const defaultOf = (name: string): Lib => {
	const m = lib(name) as Lib;
	return (m.default ?? m) as Lib;
};

const markdownUtils = defaultOf('./markdownUtils') as unknown as { unescapeLinkUrl: (url: string) => string };
const markupLanguageUtils = defaultOf('./markupLanguageUtils') as unknown as { extractImageUrls: (l: number, t: string) => string[]; extractPdfUrls: (l: number, t: string) => string[] };
const htmlUtils = defaultOf('./htmlUtils') as unknown as { prependBaseUrl: (html: string, baseUrl: string) => string };
const { urlProtocol } = lib('./urlUtils') as { urlProtocol: (url: string) => string | null };
const { fileUriToPath } = lib('@joplin/utils/url') as { fileUriToPath: (url: string) => string };
const HtmlToMd = defaultOf('./HtmlToMd') as unknown as new () => { parse: (html: string, options: Record<string, unknown>) => Promise<string> };
// The route loads it with shim.requireDynamic from @joplin/lib, so it resolves from there.
const { minify } = lib('html-minifier') as { minify: (html: string, options: Record<string, unknown>) => string };
const libVersion = String((lib('./package.json') as Lib).version);

// MarkupToHtml.MARKUP_LANGUAGE_MARKDOWN and _HTML.
const markdown = 1;
const html = 2;

const filesUpstreamCopies = async (note: Record<string, unknown>): Promise<string[]> => {
	let body = (note.body ? note.body : '') as string;
	let language = markdown;
	const baseUrl = (note.base_url ? note.base_url : '') as string;
	if (note.body_html) {
		if (note.convert_to === 'html') {
			let minified: string;
			try {
				minified = minify(note.body_html as string, { customAttrCollapse: /.*/, collapseWhitespace: true, minifyCSS: true, maxLineLength: 300 });
			} catch {
				minified = note.body_html as string;
			}
			body = htmlUtils.prependBaseUrl(minified, baseUrl);
			language = html;
		} else {
			body = await new HtmlToMd().parse(`<div>${String(note.body_html)}</div>`, { baseUrl, anchorNames: [], convertEmbeddedPdfsToLinks: true });
		}
	}
	if ('markup_language' in note) language = Number(note.markup_language);
	const urls = [...new Set(markupLanguageUtils.extractImageUrls(language, body)), ...new Set(markupLanguageUtils.extractPdfUrls(language, body))];
	const copied: string[] = [];
	for (const extracted of urls) {
		const url = markdownUtils.unescapeLinkUrl(extracted);
		if (urlProtocol(url)?.toLowerCase() !== 'file:') continue;
		try {
			copied.push(fileUriToPath(url));
		} catch {
			// downloadMediaFile catches it too: nothing is copied.
		}
	}
	return copied;
};

const notes = JSON.parse(readFileSync(0, 'utf8')) as Record<string, unknown>[];
const results: (string[] | { error: string })[] = [];
for (const note of notes) {
	try {
		results.push(await filesUpstreamCopies(note));
	} catch (error) {
		results.push({ error: String((error as Error).message ?? error).slice(0, 200) });
	}
}
process.stdout.write(JSON.stringify({ libVersion, results }));
