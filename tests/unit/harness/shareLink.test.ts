// M2-S8-U01 (docs/test-plans/M2-S8.md D3): `shareIdFromLink` accepts exactly the link the web app shows for a published note,
// `<web origin>/joplin-server/shares/<id>`, and nothing else. Every rejection throws an Error that quotes the link.
import { shareIdFromLink } from '../../e2e/support/shareLink.ts';

const origin = 'http://127.0.0.1:34567';
const id = 'aB3dE5gH7jK9mN1pQ3sT5vW7yZ0bC2dE';
const link = `${origin}/joplin-server/shares/${id}`;

describe('M2-S8-U01 shareIdFromLink', () => {
	it('returns the id of the exact form', () => {
		expect(id).toHaveLength(32);
		expect(shareIdFromLink(link, origin)).toBe(id);
	});

	it.each([
		['a trailing slash', `${link}/`],
		['a query string', `${link}?x=1`],
		['a fragment', `${link}#f`],
		['another origin', `http://127.0.0.1:34568/joplin-server/shares/${id}`],
		['another host', `http://localhost:34567/joplin-server/shares/${id}`],
		['https for an http origin', `https://127.0.0.1:34567/joplin-server/shares/${id}`],
		['the server API path', `${origin}/joplin-server/api/shares/${id}`],
		['the server public URL (no /joplin-server prefix)', `https://joplin.example.test/shares/${id}`],
		['an empty id', `${origin}/joplin-server/shares/`],
		['an id with a dash', `${origin}/joplin-server/shares/abc-def`],
		['an id with an underscore', `${origin}/joplin-server/shares/abc_def`],
		['two links joined by a newline', `${link}\n${link}`],
		['surrounding whitespace', ` ${link} `],
		['an empty string', ''],
	])('rejects %s and quotes the link', (_what, bad) => {
		expect(() => shareIdFromLink(bad, origin)).toThrow(Error);
		expect(() => shareIdFromLink(bad, origin)).toThrow(JSON.stringify(bad));
	});
});
