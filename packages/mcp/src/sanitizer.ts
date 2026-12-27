// The body sanitizer (ADR-0008 "Body sanitizer", ADR-0004 R-M4 §6, §7 (O20 = B), R-S7 §1, §3). A note body that an MCP client writes may only
// point at things that are safe to display:
//   - `:/<32 hex>` (a Joplin resource or note) and `#anchors`, always;
//   - `https:`, as a LINK always, and as an IMAGE or EMBED (anything the renderer fetches when the note is shown) only with MCP_ALLOW_REMOTE_LINKS;
//   - nothing else: `file:`, `data:`, `http:`, `javascript:`, `//`, relative paths, other schemes. `mailto:` and `joplin://` stay refused until
//     the user decides O21.
// It checks TARGETS, not the whole text (a sentence that says "file:" is fine), and every target goes through ADR-0003 A16 §2's normaliser,
// which `data-api-client` shares with the gateway's `file:` guard. The scan is a superset of what a renderer reads (it does not exempt code
// spans, and it reads a destination even where a renderer would not): over-refusal is accepted, a missed target is not.
import { decodeHtmlReferences, normaliseText } from './data-api-client/urlNormaliser.ts';

export interface SanitizerOptions {
	allowRemoteLinks: boolean;
}

// What a target is for. Only `href` on `<a>`/`<area>`, Markdown links and autolinks are links; every URL the renderer may fetch is an embed.
// `unused`: a reference definition no link or image is known to use. It is judged as an embed (a use the scan can't tie to it must not load
// anything), except that a target without a scheme loads nothing. Its kind differs from `embed`, so a later edit that uses it is a new target.
type Kind = 'link' | 'embed' | 'unused';

interface Target {
	raw: string;
	kind: Kind;
	// The scan could not read it (too long, nested too deeply): refused as it is.
	unreadable?: boolean;
	// Where the text goes on after `raw`, so an error can show a destination with its closing parenthesis.
	tail?: { text: string; end: number };
}

export interface Refusal {
	// The target as written, quoted and shortened, for the error text.
	shown: string;
	// true: an `https:` image or embed that MCP_ALLOW_REMOTE_LINKS would allow. false: never allowed.
	remote: boolean;
}

type Emit = (target: Target) => void;

// A destination or CSS value longer than this is refused unread: it bounds the work of a hostile body (a quadratic scan), and no real link is longer.
const maxTargetChars = 4096;
const maxSrcdocDepth = 3;
const shownChars = 200;

const isSpace = (c: string): boolean => c === ' ' || c === '\t' || c === '\n' || c === '\r' || c === '\f';

// ---- Finding the next stop character in linear time ----

// The first index at or after `from` whose character code `stop` accepts (the text's length if none). Queries come in rising order, so the last answer
// is kept: a run of openers that share one stop costs one scan, not one scan each (a hostile body of `](` would otherwise be quadratic).
const createFinder = (text: string, stop: (code: number) => boolean): (from: number) => number => {
	let first = -1;
	let found = -1;
	return from => {
		if (first >= 0 && from >= first && from <= found) return found;
		let q = from;
		while (q < text.length && !stop(text.charCodeAt(q))) q++;
		first = from;
		found = q;
		return q;
	};
};

const isSpaceCode = (c: number): boolean => c === 32 || c === 9 || c === 10 || c === 13 || c === 12;
const stopSpaceOrParen = (c: number): boolean => isSpaceCode(c) || c === 41;

// ---- HTML ----

const embedAttributes = new Set(['href', 'xlink:href', 'src', 'data', 'poster', 'background', 'action', 'formaction', 'ping', 'manifest', 'codebase', 'lowsrc', 'dynsrc']);
const srcsetAttributes = new Set(['srcset', 'imagesrcset']);

// The URLs of a `srcset` value, as a browser reads it: whitespace-separated, each followed by an optional descriptor, candidates split by commas.
const srcsetUrls = (value: string): string[] => {
	const urls: string[] = [];
	const n = value.length;
	let i = 0;
	while (i < n) {
		while (i < n && (isSpace(value[i]) || value[i] === ',')) i++;
		const start = i;
		while (i < n && !isSpace(value[i])) i++;
		const url = value.slice(start, i);
		if (url === '') break;
		urls.push(url.replace(/,+$/, ''));
		if (url.endsWith(',')) continue;
		let depth = 0;
		while (i < n) {
			const c = value[i++];
			if (c === '(') depth++;
			else if (c === ')') depth--;
			else if (c === ',' && depth <= 0) break;
		}
	}
	return urls;
};

// ---- CSS (a `style` attribute, a `<style>` element) ----

// CSS escapes: `\75 ` and `\000075` are `u`, `\r` is `r`. A browser reads `\75 rl(` as `url(`.
const cssUnescape = (css: string): string => css.replace(/\\([0-9a-fA-F]{1,6})[ \t\n\r\f]?|\\([^\n])/g, (_m, hex: string | undefined, other: string | undefined) => {
	if (other !== undefined) return other;
	const code = parseInt(hex as string, 16);
	return code === 0 || code > 0x10ffff || (code >= 0xd800 && code <= 0xdfff) ? '�' : String.fromCodePoint(code);
});

const unreadableTarget = (raw: string): Target => ({ raw: raw.slice(0, 80), kind: 'embed', unreadable: true });

const scanCss = (source: string, emit: Emit): void => {
	const css = cssUnescape(source);
	const n = css.length;
	const unquoted = createFinder(css, stopSpaceOrParen);
	const doubleQuote = createFinder(css, c => c === 34);
	const singleQuote = createFinder(css, c => c === 39);
	// url(value) and @import "value": the value is quoted, or runs to whitespace or `)`.
	const value = (from: number): void => {
		let i = from;
		while (i < n && isSpaceCode(css.charCodeAt(i))) i++;
		const q = css.charCodeAt(i);
		const quoted = q === 34 || q === 39;
		const start = quoted ? i + 1 : i;
		const end = quoted ? (q === 34 ? doubleQuote(start) : singleQuote(start)) : unquoted(start);
		if (end - start > maxTargetChars) emit(unreadableTarget(css.slice(start)));
		else emit({ raw: css.slice(start, end), kind: 'embed' });
	};
	for (const m of css.matchAll(/url\(/gi)) value((m.index as number) + m[0].length);
	for (const m of css.matchAll(/@import\s*(?=["'])/gi)) value((m.index as number) + m[0].length);
	// image-set("a.png" 1x, "b.png" 2x): bare strings load too. A window ends at its `)` or at the next image-set(, so windows never overlap.
	const starts = [...css.matchAll(/image-set\(/gi)].map(m => (m.index as number) + m[0].length);
	const paren = createFinder(css, c => c === 41);
	starts.forEach((from, k) => {
		const inside = css.slice(from, Math.min(paren(from), k + 1 < starts.length ? starts[k + 1] : n));
		for (const m of inside.matchAll(/"([^"]*)"|'([^']*)'/g)) emit({ raw: m[1] ?? m[2], kind: 'embed' });
	});
};

// ---- HTML tags and their attributes ----

const handleAttribute = (tag: string, name: string, value: string, emit: Emit, depth: number): void => {
	const isAnchor = tag === 'a' || tag === 'area';
	if (name === 'style') {
		scanCss(decodeHtmlReferences(value), emit);
	} else if (srcsetAttributes.has(name)) {
		for (const url of srcsetUrls(decodeHtmlReferences(value))) emit({ raw: url, kind: 'embed' });
	} else if (name === 'srcdoc') {
		// An iframe's document is markup of its own.
		if (depth >= maxSrcdocDepth) emit(unreadableTarget('srcdoc nested too deeply'));
		else scanHtml(decodeHtmlReferences(value), emit, depth + 1);
	} else if (isAnchor && (name === 'href' || name === 'xlink:href')) {
		emit({ raw: value, kind: 'link' });
	} else if (embedAttributes.has(name)) {
		emit({ raw: value, kind: 'embed' });
	}
};

// Every tag of `text`, read as an HTML tokenizer reads it (`/` and whitespace separate attributes; a value is quoted or runs to whitespace or `>`).
// A tag that is never closed ends the scan: a browser drops it.
const scanHtml = (text: string, emit: Emit, depth = 0): void => {
	const n = text.length;
	let i = 0;
	while (i < n) {
		i = text.indexOf('<', i);
		if (i < 0) return;
		let j = i + 1;
		if (j >= n || !/[A-Za-z]/.test(text[j])) {
			i = j;
			continue;
		}
		while (j < n && !isSpace(text[j]) && text[j] !== '/' && text[j] !== '>') j++;
		const tag = text.slice(i + 1, j).toLowerCase();
		for (;;) {
			while (j < n && (isSpace(text[j]) || text[j] === '/')) j++;
			if (j >= n) return;
			if (text[j] === '>') {
				j++;
				break;
			}
			const nameStart = j;
			if (text[j] === '=') j++;
			while (j < n && !isSpace(text[j]) && text[j] !== '/' && text[j] !== '>' && text[j] !== '=') j++;
			const name = text.slice(nameStart, j).toLowerCase();
			while (j < n && isSpace(text[j])) j++;
			if (text[j] !== '=') continue;
			j++;
			while (j < n && isSpace(text[j])) j++;
			let value: string;
			if (text[j] === '"' || text[j] === '\'') {
				const end = text.indexOf(text[j], j + 1);
				if (end < 0) return;
				value = text.slice(j + 1, end);
				j = end + 1;
			} else {
				const valueStart = j;
				while (j < n && !isSpace(text[j]) && text[j] !== '>') j++;
				value = text.slice(valueStart, j);
			}
			handleAttribute(tag, name, value, emit, depth);
		}
		i = j;
		if (tag === 'style') {
			const close = /<\/style/gi;
			close.lastIndex = i;
			const found = close.exec(text);
			scanCss(text.slice(i, found ? found.index : n), emit);
			if (!found) return;
			i = found.index;
		}
	}
};

// ---- Markdown ----

const maxLabelChars = 999;
// markdown-it's normalizeReference: trim, collapse whitespace, then `toLowerCase().toUpperCase()` (CommonMark's Unicode case fold: ẞ and SS agree).
const labelKey = (label: string): string => label.trim().replace(/\s+/g, ' ').toLowerCase().toUpperCase();

interface Definition {
	key: string;
	target: Target;
}

interface Labels {
	// Labels some image uses, and some link uses.
	image: Set<string>;
	used: Set<string>;
}

// One left-to-right pass over the brackets of `text` (linear: every opener is pushed once, every destination is found with a finder).
// `codeAware`: backtick code spans are skipped, as a renderer reads them. The caller runs the pass both ways and judges the union.
const scanBrackets = (text: string, codeAware: boolean, emit: Emit, labels: Labels, defs: Definition[] | undefined): void => {
	const n = text.length;
	const wsOrParen = createFinder(text, stopSpaceOrParen);
	const ws = createFinder(text, isSpaceCode);
	const angle = createFinder(text, c => c === 62);
	// Openers as numbers (`position * 2`, plus 1 for an image): millions of `[` stay cheap.
	const open: number[] = [];

	// Backtick runs and, for each, the next run of the same length (its closer).
	const runs: { pos: number; len: number; closer: number }[] = [];
	if (codeAware) {
		const last = new Map<number, number>();
		for (let p = 0; p < n; p++) {
			if (text.charCodeAt(p) !== 96) continue;
			let q = p;
			while (q < n && text.charCodeAt(q) === 96) q++;
			runs.push({ pos: p, len: q - p, closer: -1 });
			p = q - 1;
		}
		for (let r = runs.length - 1; r >= 0; r--) {
			runs[r].closer = last.get(runs[r].len) ?? -1;
			last.set(runs[r].len, r);
		}
	}
	let run = 0;

	// The destination after `](` at `from`: `<angle>` or bare (to whitespace or the first `)`), a `)` or a title must follow. Too long: unreadable.
	const destination = (from: number): { target: Target; end: number } | undefined => {
		let i = from;
		while (i < n && isSpaceCode(text.charCodeAt(i))) i++;
		const continues = (end: number): boolean => {
			let k = end;
			while (k < n && isSpaceCode(text.charCodeAt(k))) k++;
			const c = text[k];
			return c === ')' || c === '"' || c === '\'' || c === '(';
		};
		if (text[i] === '<') {
			const close = angle(i + 1);
			if (close - i > maxTargetChars) return { target: unreadableTarget(text.slice(i + 1)), end: i + 1 };
			if (close >= n) return undefined;
			return continues(close + 1) ? { target: { raw: text.slice(i + 1, close), kind: 'link' }, end: close + 1 } : undefined;
		}
		const end = wsOrParen(i);
		if (end - i > maxTargetChars) return { target: unreadableTarget(text.slice(i)), end: i + 1 };
		return continues(end) ? { target: { raw: text.slice(i, end), kind: 'link', tail: { text, end } }, end } : undefined;
	};

	// The destination of a reference definition after `]:` at `from`: on this line or a later one (a container's `>` and indentation are skipped).
	const definitionTarget = (from: number): Target | undefined => {
		let i = from;
		while (i < n && (isSpaceCode(text.charCodeAt(i)) || text[i] === '>')) i++;
		if (i >= n) return undefined;
		if (text[i] === '<') {
			const close = angle(i + 1);
			if (close - i > maxTargetChars) return unreadableTarget(text.slice(i + 1));
			return close >= n ? undefined : { raw: text.slice(i + 1, close), kind: 'unused' };
		}
		const end = ws(i);
		return end - i > maxTargetChars ? unreadableTarget(text.slice(i)) : { raw: text.slice(i, end), kind: 'unused' };
	};

	let i = 0;
	while (i < n) {
		const c = text.charCodeAt(i);
		if (c === 92) {
			i += 2;
			continue;
		}
		if (c === 96 && codeAware) {
			while (run < runs.length && runs[run].pos + runs[run].len <= i) run++;
			const current = runs[run];
			if (current.pos === i && current.closer >= 0) {
				const closer = runs[current.closer];
				i = closer.pos + closer.len;
			} else {
				i = current.pos + current.len;
			}
			continue;
		}
		if (c === 91) {
			open.push(i * 2 + (i > 0 && text.charCodeAt(i - 1) === 33 ? 1 : 0));
			i++;
			continue;
		}
		if (c !== 93) {
			i++;
			continue;
		}
		const popped = open.pop();
		const opener = popped === undefined ? undefined : { pos: Math.floor(popped / 2) };
		const image = popped !== undefined && popped % 2 === 1;
		const next = text[i + 1];
		if (next === '(') {
			const found = destination(i + 2);
			if (found) {
				emit({ ...found.target, kind: image ? 'embed' : 'link' });
				i = found.end;
				continue;
			}
		} else if (next === '[') {
			const close = text.indexOf(']', i + 2);
			if (close >= 0 && close - i <= maxLabelChars) {
				const written = text.slice(i + 2, close);
				const label = written.trim() === '' && opener ? text.slice(opener.pos + 1, i) : written;
				(image ? labels.image : labels.used).add(labelKey(label));
				i = close + 1;
				continue;
			}
		} else if (opener && i - opener.pos <= maxLabelChars) {
			const key = labelKey(text.slice(opener.pos + 1, i));
			if (next === ':') {
				// `[label]: destination`, anywhere: a container (blockquote, list item) or a line break does not hide it.
				const target = definitionTarget(i + 2);
				if (target && defs && !key.startsWith('^')) defs.push({ key, target });
			} else {
				(image ? labels.image : labels.used).add(key);
			}
		}
		i++;
	}
};

const scanMarkdown = (text: string, emit: Emit): void => {
	const labels: Labels = { image: new Set(), used: new Set() };
	const defs: Definition[] = [];
	scanBrackets(text, false, emit, labels, defs);
	scanBrackets(text, true, emit, labels, undefined);
	// A definition is an image target when an image uses its label, a link target when only links do, and `unused` when none is known to.
	for (const { key, target } of defs) emit({ ...target, kind: labels.image.has(key) ? 'embed' : labels.used.has(key) ? 'link' : 'unused' });
	// Autolinks `<scheme:...>`, and bare http(s)/ftp URLs (a renderer linkifies them). Links.
	for (const m of text.matchAll(/<([A-Za-z][A-Za-z0-9+.-]{1,31}:[^\s<>]*)>/g)) emit({ raw: m[1], kind: 'link' });
	for (const m of text.matchAll(/\b(?:https?|ftp):\/\/[^\s<>"'`)\]]*/gi)) emit({ raw: m[0], kind: 'link' });
};

const scanTargets = (text: string, emit: Emit): void => {
	scanMarkdown(text, emit);
	scanHtml(text, emit);
};

// ---- Judging ----

const resourceTarget = /^:\/[0-9a-f]{32}(?:#.*)?$/;
const resourcePrefix = /^(?::(?:\/[0-9a-f]{0,32})?)?$/;
const hasScheme = /^[a-z][a-z0-9+.-]*:/i;
const windows = [48, 256, 1024, 4096];

interface Normal {
	// The normalised target, or its start when `complete` is false (the rest was not needed to decide).
	text: string;
	complete: boolean;
}

// The normalised form of a target (A16 §2), read through growing windows: a decision needs only the start, so a hostile run of openers costs a
// small window each, not the whole text each. undefined: it can't be shown settled.
const normalOf = (target: Target): Normal | undefined => {
	if (target.unreadable === true) return undefined;
	const raw = target.raw;
	// The common cases without a normaliser run: a literal `#`, or `https://`, can't be changed into anything else.
	if (raw.charCodeAt(0) === 35 || /^https:\/\//i.test(raw)) return { text: raw.slice(0, 64), complete: raw.length <= 64 };
	for (const window of windows) {
		const part = raw.length <= window ? raw : raw.slice(0, window);
		const result = normaliseText(part);
		if (!result.settled) return undefined;
		if (part.length === raw.length) return { text: result.text, complete: true };
		// Decided by the start unless it is still empty or a start of `:/<32 hex>`.
		if (result.text !== '' && !resourcePrefix.test(result.text)) return { text: result.text, complete: false };
	}
	const result = normaliseText(raw);
	return result.settled ? { text: result.text, complete: true } : undefined;
};

const shownOf = (target: Target): string => {
	let raw = target.raw;
	// A destination ends at its first `)`; show the balanced end of one that holds `(`.
	if (target.tail) {
		let depth = 0;
		for (const c of raw) depth += c === '(' ? 1 : c === ')' ? -1 : 0;
		for (let k = target.tail.end; depth > 0 && k < target.tail.end + shownChars && k < target.tail.text.length && !isSpace(target.tail.text[k]); k++) {
			const c = target.tail.text[k];
			raw += c;
			depth += c === '(' ? 1 : c === ')' ? -1 : 0;
		}
	}
	return JSON.stringify(raw.length > shownChars ? `${raw.slice(0, shownChars)}...` : raw);
};

// null: allowed. Otherwise the refusal.
const judge = (target: Target, options: SanitizerOptions): Refusal | null => {
	const normal = normalOf(target);
	if (normal === undefined) return { shown: shownOf(target), remote: false };
	const { text, complete } = normal;
	if (text.startsWith('#') || (complete && text === '')) return null;
	if (/^https:/i.test(text)) return target.kind === 'link' || options.allowRemoteLinks ? null : { shown: shownOf(target), remote: true };
	if (complete ? resourceTarget.test(text) : /^:\/[0-9a-f]{32}#/.test(text)) return null;
	if (target.kind === 'unused' && complete && !hasScheme.test(text)) return null;
	return { shown: shownOf(target), remote: false };
};

class Found extends Error {
	public readonly refusal: Refusal;

	public constructor(refusal: Refusal) {
		super('refused');
		this.refusal = refusal;
	}
}

// The first target of `text` the sanitizer refuses, or undefined when the body is accepted. The scan stops at the first refusal.
export const findRefusal = (text: string, options: SanitizerOptions): Refusal | undefined => {
	try {
		scanTargets(text, target => {
			const refusal = judge(target, options);
			if (refusal) throw new Found(refusal);
		});
	} catch (error) {
		if (error instanceof Found) return error.refusal;
		throw error;
	}
	return undefined;
};

// ADR-0008, Z1: a string that names the first refused target, or undefined.
export const refusedTarget = (text: string, options: SanitizerOptions): string | undefined => findRefusal(text, options)?.shown;

const keyOf = (target: Target): string => {
	const normal = normalOf(target);
	return `${target.kind}\u0000${normal ? `${normal.text.slice(0, 64)}${normal.complete ? '$' : ''}` : `unreadable:${target.raw}`}`;
};

// R-S7 §1: the first refused target of `computed` that `stored` does not already hold (by normalised target and kind). A note the user wrote in
// their own apps may hold targets the sanitizer would refuse; leaving them in place adds no exposure.
export const findNewRefusal = (stored: string, computed: string, options: SanitizerOptions): Refusal | undefined => {
	const known = new Set<string>();
	scanTargets(stored, target => {
		known.add(keyOf(target));
	});
	try {
		scanTargets(computed, target => {
			if (known.has(keyOf(target))) return;
			const refusal = judge(target, options);
			if (refusal) throw new Found(refusal);
		});
	} catch (error) {
		if (error instanceof Found) return error.refusal;
		throw error;
	}
	return undefined;
};

// The text of a refusal as the tool answers it. `field` is the argument ("body", "append", ...).
export const refusalText = (refusal: Refusal, field: string): string => (refusal.remote
	? `Refused: ${field} has an image or embed that loads ${refusal.shown} when the note is displayed. Remote https: images and embeds are off on this Notestead server (the operator setting MCP_ALLOW_REMOTE_LINKS, or NOTESTEAD_ALLOW_REMOTE_LINKS for stdio); use a :/<resource id> image, or an https: link instead.`
	: `Refused: ${field} has the target ${refusal.shown}. A note body may only point at :/<resource id> items, #anchors and https: links (https: images and embeds need MCP_ALLOW_REMOTE_LINKS=true); file:, data:, http:, javascript: and relative targets are never allowed.`);
