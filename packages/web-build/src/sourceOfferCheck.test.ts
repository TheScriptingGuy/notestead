import { renderSourceOffer } from './sourceOffer.ts';
import { checkSourceOffer, devMarkerProblem, ourCommitLinks, sourceOfferProblems } from './sourceOfferCheck.ts';
import { pinFor } from './testing/fixtures.ts';

const pin = pinFor('https://example.org/upstream.git', 'a'.repeat(40), 'v1.2.3');
const commit = 'b'.repeat(40);
const other = 'c'.repeat(40);

const page = (dirty = false, ourCommit = commit): string =>
	renderSourceOffer({ pin, ourRepo: 'https://example.org/ours', ourCommit, ourDirty: dirty, licenseFiles: [] });

describe('sourceOfferCheck', () => {
	test('a clean page and a development page are consistent with their own state', () => {
		expect(sourceOfferProblems(page(false), pin, { commit, dirty: false })).toEqual([]);
		expect(sourceOfferProblems(page(true), pin, { commit, dirty: true })).toEqual([]);
	});

	test('our links are those into any repository but upstream, whatever our repository URL is', () => {
		const links = ourCommitLinks(page(), pin);
		expect(links.length).toBeGreaterThanOrEqual(3);
		expect(links.every(link => link.ref === commit && link.href.startsWith('https://example.org/ours/'))).toBe(true);
	});

	test('"under upstream" is the repo URL followed by a slash: a repository whose name only starts with upstream\'s is ours', () => {
		const html = `<a href="https://example.org/upstream/tree/${other}">u</a><a href="https://example.org/upstream-fork/tree/${commit}">f</a><a href="https://example.org/upstream.git/blob/${other}/LICENSE">g</a>`;
		expect(ourCommitLinks(html, pin).map(link => link.ref)).toEqual([commit, other]);
	});

	test('a tree link or a LICENSE blob link at another commit is reported with both commits', () => {
		const tree = page().replace(`/tree/${commit}"`, `/tree/${other}"`);
		expect(sourceOfferProblems(tree, pin, { commit, dirty: false })).toEqual([expect.stringContaining(other)]);
		expect(sourceOfferProblems(tree, pin, { commit, dirty: false })[0]).toContain(commit);
		const blob = page().replace(`/blob/${commit}/LICENSE`, `/blob/${other}/LICENSE`);
		expect(sourceOfferProblems(blob, pin, { commit, dirty: false })[0]).toMatch(/LICENSE/);
	});

	test('a short SHA is a mismatch', () => {
		const short = page().replaceAll(`/tree/${commit}`, `/tree/${commit.slice(0, 12)}`);
		expect(sourceOfferProblems(short, pin, { commit, dirty: false }).join('\n')).toContain(commit.slice(0, 12));
	});

	test('no link into our repository is reported', () => {
		const unlinked = page().replace(/<a\b[^>]*href="https:\/\/example\.org\/ours[^"]*"[^>]*>([\s\S]*?)<\/a>/g, '$1');
		expect(sourceOfferProblems(unlinked, pin, { commit, dirty: false })).toEqual([expect.stringMatching(/no link[\s\S]*b{40}/)]);
	});

	test('the development statement must be there iff dirty, in both directions', () => {
		expect(sourceOfferProblems(page(false), pin, { commit, dirty: true })[0]).toMatch(/dirty is true.*development build/i);
		expect(sourceOfferProblems(page(true), pin, { commit, dirty: false })[0]).toMatch(/dirty is false.*development build/i);
	});

	test('checkSourceOffer names source.html and refuses a missing page', () => {
		expect(() => checkSourceOffer(null, pin, { commit, dirty: false }, '/x/dist')).toThrow(/\/x\/dist has no source\.html/);
		expect(() => checkSourceOffer(page(false, other), pin, { commit, dirty: false }, '/x/dist')).toThrow(/\/x\/dist: source\.html disagrees[\s\S]*c{40}[\s\S]*b{40}/);
		expect(() => checkSourceOffer(page(), pin, { commit, dirty: false }, '/x/dist')).not.toThrow();
	});

	test('the development marker problem says re-overlaid for development and run `build`', () => {
		expect(devMarkerProblem('/x/dist', false)).toBeNull();
		expect(devMarkerProblem('/x/dist', true)).toMatch(/\/x\/dist was re-overlaid for development[\s\S]*run `build`/);
	});
});
