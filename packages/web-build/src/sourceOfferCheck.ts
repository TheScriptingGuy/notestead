// The consistency check between a bundle's source.html and the commit it claims to be built from (M2-AC33; ADR-0010 F4).
// Used by `import` (against bundle-manifest.json `notestead`) and by `package` (against `ourSource`). It only reads
// source.html; the generator and template stay in sourceOffer.ts.
import type { Pin } from './pin.ts';

export interface ExpectedSource {
	commit: string;
	dirty: boolean;
}

export interface CommitLink {
	href: string;
	ref: string;
}

// File `dev-reoverlay` writes next to the files it re-generated; `package` refuses a dist that carries it.
export const devMarkerFile = 'notestead-dev-build.txt';
export const devMarkerText = 'This dist was re-overlaid for development (not by `build`). `package` refuses it: run `build` to get a releasable bundle.\n';

export const devMarkerProblem = (dist: string, hasMarker: boolean): string | null =>
	hasMarker ? `${dist} was re-overlaid for development (it carries ${devMarkerFile}); a development dist is never packaged: run \`build\` for a releasable bundle` : null;

const unescapeAttribute = (value: string): string => value.replace(/&amp;/g, '&');

// `…/tree/<ref>` and `…/blob/<ref>/…` hrefs that are not into upstream's repository (the pin's web.repo). Our own links are
// recognised without our repository URL, so an importer whose `origin` differs from the builder's sees the same links.
export const ourCommitLinks = (html: string, pin: Pin): CommitLink[] => {
	const upstream = pin.web.repo.replace(/\.git$/, '').replace(/\/+$/, '');
	const links: CommitLink[] = [];
	for (const match of html.matchAll(/\bhref\s*=\s*"([^"]*)"/gi)) {
		const href = unescapeAttribute(match[1]);
		if (href === upstream || href.startsWith(`${upstream}/`)) continue;
		const parts = /^https?:\/\/[^/]+\/.+?\/(?:tree|blob)\/([^/?#]+)(?:[/?#]|$)/.exec(href);
		if (parts) links.push({ href, ref: parts[1] });
	}
	return links;
};

export const statesDevelopmentBuild = (html: string): boolean => /development build/i.test(html);

// Every way `html` disagrees with `expected`; empty when it is consistent.
export const sourceOfferProblems = (html: string, pin: Pin, expected: ExpectedSource): string[] => {
	const problems: string[] = [];
	const links = ourCommitLinks(html, pin);
	if (links.length === 0) {
		problems.push(`source.html has no link into the Notestead repository (a /tree/<commit> or /blob/<commit>/ link); expected commit ${expected.commit}`);
	}
	for (const link of links) {
		if (link.ref !== expected.commit) problems.push(`source.html links ${link.href}, whose commit ${link.ref} is not the expected commit ${expected.commit}`);
	}
	const states = statesDevelopmentBuild(html);
	if (states !== expected.dirty) {
		problems.push(expected.dirty
			? 'dirty is true, but source.html does not state a development build (the words "Development build")'
			: 'dirty is false, but source.html states a development build ("Development build")');
	}
	return problems;
};

// Throws, naming source.html, the problems and where `expected` came from, when `html` is inconsistent.
export const checkSourceOffer = (html: string | null, pin: Pin, expected: ExpectedSource, where: string): void => {
	if (html === null) throw new Error(`${where} has no source.html; the bundle must carry the source offer, whose links name commit ${expected.commit}`);
	const problems = sourceOfferProblems(html, pin, expected);
	if (problems.length > 0) {
		throw new Error(`${where}: source.html disagrees with the expected source (commit ${expected.commit}, dirty ${expected.dirty}):\n  - ${problems.join('\n  - ')}`);
	}
};
