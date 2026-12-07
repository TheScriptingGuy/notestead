// M2-AC20 at file level (docs/test-plans/M2-S10.md D7, requirement R1; limitations L5, L14, L18): the deploy guide deploy/web/README.md tells a user
// what the first login adds ("Welcome!" notebooks, sometimes more than one), how to remove them (Delete, then Empty trash, with the warning that the
// rest of the trash goes too, and the 90-day default) and the master password advice, and says no fixed number of copies anywhere. Whether the
// steps work in the browser is E03. RED until the senior engineer writes the section (SE-1).
//   U-AC20-DG-01  the guide
//   U-AC20-DG-02  the checker, run on inline fixtures (its own negative control)
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { repoRoot } from '../support/repo.mts';

const readme = join(repoRoot, 'deploy', 'web', 'README.md');
const headingPattern = /^#{2,3} First login$/m;
// A fixed count of copies (L14 as amended on 2026-11-23: "one or more").
const fixedCount = /\b(an|one|a second|another|two) (extra )?cop(y|ies) of (upstream's |the )?welcome notebook/i;

const requirements: { name: string; pattern: RegExp }[] = [
	{ name: 'the welcome notebook', pattern: /welcome/i },
	{ name: 'the notebook\'s title "Welcome!"', pattern: /Welcome!/ },
	{ name: 'a fresh-profile cause (a new or fresh browser, or cleared site data)', pattern: /(new|fresh) browser|site data/i },
	{ name: 'the Delete step', pattern: /Delete/ },
	{ name: 'the trash', pattern: /trash/i },
	{ name: 'Empty trash', pattern: /Empty trash/ },
	{ name: 'the warning that Empty trash deletes everything else in the trash too', pattern: /everything|all .{0,40}trash/i },
	{ name: 'the 90-day default of the trash', pattern: /90 days/ },
	{ name: 'the master password advice', pattern: /master password/i },
];

// The section: from the heading to the next heading of the same or a higher level, or the end of the file.
const sectionOf = (text: string): string | undefined => {
	const match = headingPattern.exec(text);
	if (!match) return undefined;
	const level = match[0].indexOf(' ');
	const rest = text.slice(match.index + match[0].length);
	const next = new RegExp(`^#{1,${level}} `, 'm').exec(rest);
	return next ? rest.slice(0, next.index) : rest;
};

// The problems of a deploy guide, one line each; empty when it is right.
export const firstLoginGuideProblems = (text: string): string[] => {
	const problems: string[] = [];
	const section = sectionOf(text);
	if (section === undefined) {
		problems.push(`no heading matching ${headingPattern} (the "First login" section, R1 of docs/test-plans/M2-S10.md)`);
	} else {
		for (const r of requirements) if (!r.pattern.test(section)) problems.push(`the "First login" section lacks ${r.name} (${r.pattern})`);
	}
	const fixed = fixedCount.exec(text);
	if (fixed) problems.push(`the file names a fixed number of welcome copies ("${fixed[0]}"; L14 says one or more)`);
	return problems;
};

const complete = [
	'# Deploy the web app',
	'',
	'## First login',
	'',
	'The first time the web app runs in a browser, it adds upstream\'s welcome notebook to your account, and it does so again in every new browser or after you clear the site data. Sometimes it adds more than one copy.',
	'',
	'To remove them: open the side menu, right-click (or long-press) each **Welcome!** notebook, choose **Delete**, then **OK**. They move to the trash, which deletes them after 90 days.',
	'',
	'To remove them now, right-click **Trash** and choose **Empty trash**. This also permanently deletes everything else in the trash.',
	'',
	'On an account with end-to-end encryption, enter the master password right after the first login: the web app syncs nothing before that.',
	'',
	'## Rolling back the web app',
	'',
	'A recovered browser profile is a fresh one, so the app adds one or more extra copies of the welcome notebook to your account.',
	'',
].join('\n');

describe('M2-AC20 the first-login section of the deploy guide', () => {
	it('U-AC20-DG-01 deploy/web/README.md has "First login": the welcome notebooks, how to remove them, Empty trash\'s warning, 90 days, the master password, and no fixed count', () => {
		assert.deepEqual(firstLoginGuideProblems(readFileSync(readme, 'utf8')), []);
	});

	it('U-AC20-DG-02 the checker passes a complete section and fails each defect (its negative control)', () => {
		assert.deepEqual(firstLoginGuideProblems(complete), [], 'the complete fixture passes');
		const defects: [string, string, RegExp][] = [
			['without the heading', complete.replace('## First login', '## Signing in'), /no heading/],
			['without Empty trash', complete.replaceAll('Empty trash', 'Clear it'), /Empty trash/],
			['without the warning about the rest of the trash', complete.replace('everything else in the trash', 'these notebooks'), /everything/],
			['without 90 days', complete.replace('90 days', 'a while'), /90-day/],
			['without the master password', complete.replace('master password', 'secret'), /master password/],
			['without a fresh-profile cause', complete.replace(' in every new browser or after you clear the site data', ''), /fresh-profile/],
			['with a fixed count anywhere in the file', complete.replace('one or more extra copies of the welcome notebook', 'an extra copy of the welcome notebook'), /fixed number/],
			['with a fixed count inside the section', complete.replace('Sometimes it adds more than one copy.', 'It adds one copy of the welcome notebook.'), /fixed number/],
			['with the section but not the Delete step', complete.replace('**Delete**', 'remove'), /Delete/],
		];
		for (const [what, text, expected] of defects) {
			const problems = firstLoginGuideProblems(text);
			assert.ok(problems.length > 0, `${what}: the checker found no problem`);
			assert.ok(problems.some(p => expected.test(p)), `${what}: no problem matches ${expected}; got ${problems.join(' | ')}`);
		}
	});
});
