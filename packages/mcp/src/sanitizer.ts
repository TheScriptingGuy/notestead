// The body sanitizer (ADR-0008 "Body sanitizer", ADR-0004 R-M4 §6, §7 (O20 = B), R-S7 §1, §3). A note body that an MCP client writes may only
// point at things that are safe to display:
//   - `:/<32 hex>` (a Joplin resource or note) and `#anchors`, always;
//   - `https:`, as a LINK always, and as an IMAGE or EMBED (anything the renderer fetches when the note is shown) only with MCP_ALLOW_REMOTE_LINKS;
//   - nothing else: `file:`, `data:`, `http:`, `javascript:`, `//`, relative paths, other schemes. `mailto:` and `joplin://` stay refused until
//     the user decides O21.
// It checks TARGETS, not the whole text (a sentence that says "file:" is fine), and every target goes through ADR-0003 A16 §2's normaliser,
// which `data-api-client` shares with the gateway's `file:` guard. The scan is a superset of what a renderer reads (it does not exempt code
// spans, and it reads a destination even where a renderer would not): over-refusal is accepted, a missed target is not.
import { decodeHtmlReferences, normaliseText } from 'data-api-client';

export interface SanitizerOptions {
	allowRemoteLinks: boolean;
}

// What a target is for. Only `href` on `<a>`/`<area>`, Markdown links and autolinks are links; every URL the renderer may fetch is an embed.
type Kind = 'link' | 'embed';

interface Target {
	raw: string;
	kind: Kind;
	// A reference definition nothing uses yet: a target without a scheme loads nothing, and is judged when something uses it.
	lenient?: boolean;
	// The scan could not read it (too long, nested too deeply): refused as it is.
	unreadable?: boolean;
}

export interface Refusal {
	// The target as written, quoted and shortened, for the error text.
	shown: string;
	// true: an `https:` image or embed that MCP_ALLOW_REMOTE_LINKS would allow. false: never allowed.
	remote: boolean;
}

// A destination or CSS value longer than this is refused unread: it bounds the work of a hostile body (a quadratic scan), and no real link is longer.
const maxTargetChars = 4096;
const maxSrcdocDepth = 3;
const shownChars = 200;

const isSpace = (c: string): boolean => c === ' ' || c === '\t' || c === '\n' || c === '\r' || c === '\f';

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

// The value that starts at `from`: up to `stop` (a character), unquoted up to whitespace or `)`; or up to the closing quote. Bounded.
const cssValue = (css: string, from: number, out: Target[]): void => {
	let i = from;
	while (i < css.length && isSpace(css[i])) i++;
	const quote = css[i] === '"' || css[i] === '\'' ? css[i] : '';
	const start = quote === '' ? i : i + 1;
	let j = start;
	while (j < css.length && j - start <= maxTargetChars) {
		const c = css[j];
		if (quote !== '' ? c === quote : (c === ')' || isSpace(c))) break;
		j++;
	}
	out.push({ raw: css.slice(start, j), kind: 'embed', ...(j - start > maxTargetChars ? { unreadable: true } : {}) });
};

const scanCss = (source: string, out: Target[]): void => {
	const css = cssUnescape(source);
	for (const m of css.matchAll(/url\(/gi)) cssValue(css, (m.index as number) + m[0].length, out);
	for (const m of css.matchAll(/@import\s*(?=["'])/gi)) cssValue(css, (m.index as number) + m[0].length, out);
	// image-set("a.png" 1x, "b.png" 2x): bare strings load too.
	for (const m of css.matchAll(/image-set\(/gi)) {
		const from = (m.index as number) + m[0].length;
		const window = css.slice(from, from + maxTargetChars);
		const close = window.indexOf(')');
		const inside = close < 0 ? window : window.slice(0, close);
		for (const s of inside.matchAll(/"([^"]*)"|'([^']*)'/g)) out.push({ raw: s[1] ?? s[2], kind: 'embed' });
	}
};

// ---- HTML tags and their attributes ----

const handleAttribute = (tag: string, name: string, value: string, out: Target[], depth: number): void => {
	const isAnchor = tag === 'a' || tag === 'area';
	if (name === 'style') {
		scanCss(decodeHtmlReferences(value), out);
	} else if (srcsetAttributes.has(name)) {
		for (const url of srcsetUrls(decodeHtmlReferences(value))) out.push({ raw: url, kind: 'embed' });
	} else if (name === 'srcdoc') {
		// An iframe's document is markup of its own.
		if (depth >= maxSrcdocDepth) out.push({ raw: 'srcdoc nested too deeply', kind: 'embed', unreadable: true });
		else scanHtml(decodeHtmlReferences(value), out, depth + 1);
	} else if (isAnchor && (name === 'href' || name === 'xlink:href')) {
		out.push({ raw: value, kind: 'link' });
	} else if (embedAttributes.has(name)) {
		out.push({ raw: value, kind: 'embed' });
	}
};

// Every tag of `text`, read as an HTML tokenizer reads it (`/` and whitespace separate attributes; a value is quoted or runs to whitespace or `>`).
// A tag that is never closed ends the scan: a browser drops it.
const scanHtml = (text: string, out: Target[], depth = 0): void => {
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
			handleAttribute(tag, name, value, out, depth);
		}
		i = j;
		if (tag === 'style') {
			const close = /<\/style/gi;
			close.lastIndex = i;
			const found = close.exec(text);
			scanCss(text.slice(i, found ? found.index : n), out);
			if (!found) return;
			i = found.index;
		}
	}
};

// ---- Markdown ----

// A link destination at `from` (just after `](`): `<angle>` (any characters) or bare (balanced parentheses, ends at whitespace). The title that
// may follow is not read, but the link must go on to a `)` or a title: `![x](fi` is text, not a link (a renderer reads it so, and the join of two
// calls is judged on the body they make, R-S7 §1). `end` is where the scan goes on. undefined: no link here.
const readDestination = (text: string, from: number): { target: Target; end: number } | undefined => {
	const n = text.length;
	let i = from;
	while (i < n && isSpace(text[i])) i++;
	const continues = (end: number): boolean => {
		let k = end;
		while (k < n && isSpace(text[k])) k++;
		return text[k] === ')' || text[k] === '"' || text[k] === '\'' || text[k] === '(';
	};
	if (text[i] === '<') {
		const close = text.slice(i + 1, i + 1 + maxTargetChars).indexOf('>');
		if (close >= 0) return continues(i + 2 + close) ? { target: { raw: text.slice(i + 1, i + 1 + close), kind: 'link' }, end: i + 2 + close } : undefined;
		if (i + 1 + maxTargetChars < n) return { target: { raw: text.slice(i + 1, i + 81), kind: 'link', unreadable: true }, end: i + 1 };
		return undefined;
	}
	let depth = 0;
	let j = i;
	while (j < n && j - i <= maxTargetChars) {
		const c = text[j];
		if (c === '\\') {
			j += 2;
			continue;
		}
		if (isSpace(c)) break;
		if (c === '(') depth++;
		else if (c === ')') {
			if (depth === 0) break;
			depth--;
		}
		j++;
	}
	if (j > n) j = n;
	if (j - i > maxTargetChars) return { target: { raw: text.slice(i, i + 81), kind: 'link', unreadable: true }, end: i + 1 };
	return continues(j) ? { target: { raw: text.slice(i, j), kind: 'link' }, end: j } : undefined;
};

const maxLabelChars = 999;
const labelKey = (label: string): string => label.trim().replace(/\s+/g, ' ').toLowerCase();

const scanMarkdown = (text: string, out: Target[]): void => {
	const n = text.length;
	const open: { pos: number; image: boolean }[] = [];
	const imageLabels = new Set<string>();
	const usedLabels = new Set<string>();
	let i = 0;
	while (i < n) {
		const c = text.charCodeAt(i);
		if (c === 92) {
			i += 2;
			continue;
		}
		if (c === 91) {
			open.push({ pos: i, image: i > 0 && text[i - 1] === '!' });
			i++;
			continue;
		}
		if (c !== 93) {
			i++;
			continue;
		}
		const opener = open.pop();
		const image = opener?.image === true;
		const next = text[i + 1];
		if (next === '(') {
			const found = readDestination(text, i + 2);
			if (found) {
				out.push({ ...found.target, kind: image ? 'embed' : 'link' });
				i = found.end;
				continue;
			}
		} else if (next === '[') {
			const close = text.indexOf(']', i + 2);
			if (close >= 0 && close - i <= maxLabelChars) {
				const written = text.slice(i + 2, close);
				const label = written.trim() === '' && opener ? text.slice(opener.pos + 1, i) : written;
				(image ? imageLabels : usedLabels).add(labelKey(label));
				i = close + 1;
				continue;
			}
		} else if (opener && next !== ':' && i - opener.pos <= maxLabelChars) {
			(image ? imageLabels : usedLabels).add(labelKey(text.slice(opener.pos + 1, i)));
		}
		i++;
	}
	// Reference definitions: `[label]: destination`. Used by an image, they are image targets.
	for (const line of text.split('\n')) {
		const m = /^ {0,3}\[((?:[^\]\\]|\\.){1,999})\]:[ \t]*(<[^>]*>|\S*)/.exec(line);
		if (!m || m[1].startsWith('^')) continue;
		const key = labelKey(m[1]);
		const raw = m[2].startsWith('<') ? m[2].slice(1, -1) : m[2];
		if (raw.length > maxTargetChars) out.push({ raw: raw.slice(0, 80), kind: 'link', unreadable: true });
		else if (imageLabels.has(key)) out.push({ raw, kind: 'embed' });
		else out.push({ raw, kind: 'link', ...(usedLabels.has(key) ? {} : { lenient: true }) });
	}
	// Autolinks `<scheme:...>`, and bare http(s)/ftp URLs (a renderer linkifies them). Links.
	for (const m of text.matchAll(/<([A-Za-z][A-Za-z0-9+.-]{1,31}:[^\s<>]*)>/g)) out.push({ raw: m[1], kind: 'link' });
	for (const m of text.matchAll(/\b(?:https?|ftp):\/\/[^\s<>"'`)\]]*/gi)) out.push({ raw: m[0], kind: 'link' });
};

export const extractTargets = (text: string): Target[] => {
	const targets: Target[] = [];
	scanMarkdown(text, targets);
	scanHtml(text, targets);
	return targets;
};

// ---- Judging ----

const resourceTarget = /^:\/[0-9a-f]{32}(?:#.*)?$/;
const hasScheme = /^[a-z][a-z0-9+.-]*:/i;

// The normalised form of a target (A16 §2), or undefined when it can't be shown settled.
const normalised = (target: Target): string | undefined => {
	if (target.unreadable === true) return undefined;
	const result = normaliseText(target.raw);
	return result.settled ? result.text : undefined;
};

const quote = (raw: string): string => JSON.stringify(raw.length > shownChars ? `${raw.slice(0, shownChars)}...` : raw);

// null: allowed. Otherwise the refusal.
const judge = (target: Target, options: SanitizerOptions): Refusal | null => {
	const text = normalised(target);
	if (text === undefined) return { shown: quote(target.raw), remote: false };
	if (text === '' || text.startsWith('#') || resourceTarget.test(text)) return null;
	if (/^https:/i.test(text)) return target.kind === 'link' || options.allowRemoteLinks ? null : { shown: quote(target.raw), remote: true };
	if (target.lenient === true && !hasScheme.test(text)) return null;
	return { shown: quote(target.raw), remote: false };
};

// The first target of `text` the sanitizer refuses, or undefined when the body is accepted.
export const findRefusal = (text: string, options: SanitizerOptions): Refusal | undefined => {
	for (const target of extractTargets(text)) {
		const refusal = judge(target, options);
		if (refusal) return refusal;
	}
	return undefined;
};

// ADR-0008, Z1: a string that names the first refused target, or undefined.
export const refusedTarget = (text: string, options: SanitizerOptions): string | undefined => findRefusal(text, options)?.shown;

const keyOf = (target: Target): string => `${target.kind}\u0000${normalised(target) ?? `unreadable:${target.raw}`}`;

// R-S7 §1: the first refused target of `computed` that `stored` does not already hold (by normalised target and kind). A note the user wrote in
// their own apps may hold targets the sanitizer would refuse; leaving them in place adds no exposure.
export const findNewRefusal = (stored: string, computed: string, options: SanitizerOptions): Refusal | undefined => {
	const known = new Set(extractTargets(stored).map(keyOf));
	for (const target of extractTargets(computed)) {
		if (known.has(keyOf(target))) continue;
		const refusal = judge(target, options);
		if (refusal) return refusal;
	}
	return undefined;
};

// The text of a refusal as the tool answers it. `field` is the argument ("body", "append", ...).
export const refusalText = (refusal: Refusal, field: string): string => (refusal.remote
	? `Refused: ${field} has an image or embed that loads ${refusal.shown} when the note is displayed. Remote https: images and embeds are off on this Notestead server (the operator setting MCP_ALLOW_REMOTE_LINKS, or NOTESTEAD_ALLOW_REMOTE_LINKS for stdio); use a :/<resource id> image, or an https: link instead.`
	: `Refused: ${field} has the target ${refusal.shown}. A note body may only point at :/<resource id> items, #anchors and https: links (https: images and embeds need MCP_ALLOW_REMOTE_LINKS=true); file:, data:, http: and javascript: targets are never allowed.`);
