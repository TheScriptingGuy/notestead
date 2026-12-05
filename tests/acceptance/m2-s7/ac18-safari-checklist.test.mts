// M2-AC18-05 (docs/test-plans/M2-S7.md D7): Safari is a documented manual checklist, docs/testing/manual/safari.md. It has the
// prerequisites (an HTTPS origin and which COEP), the steps (load, sync, unlock, open a note, an external image without CORP and one
// with it), the expected result per step (Safari has no `credentialless`), and a results table the user fills in. Running it is
// M2-AC18-06 (manual). The checker runs first on inline samples, then on the real file.
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { repoRoot } from '../support/repo.mts';

const checklistPath = join(repoRoot, 'docs', 'testing', 'manual', 'safari.md');

interface Section { heading: string; body: string }

const sectionsOf = (markdown: string): Section[] => {
	const found: Section[] = [];
	for (const line of markdown.split('\n')) {
		const m = /^#{1,6}\s+(.*)$/.exec(line);
		if (m) found.push({ heading: m[1], body: '' });
		else if (found.length > 0) found[found.length - 1].body += `${line}\n`;
	}
	return found;
};

const bodyOf = (markdown: string, heading: RegExp): string | undefined => sectionsOf(markdown).find(s => heading.test(s.heading))?.body;

const stepRequirements: { what: string; pattern: RegExp }[] = [
	{ what: 'load the app', pattern: /\bload/i },
	{ what: 'sync', pattern: /\bsync/i },
	{ what: 'unlock (the master password)', pattern: /\bunlock/i },
	{ what: 'open a note', pattern: /\bopen(?:s|ing)? a note/i },
	{ what: 'an external image without CORP', pattern: /\bwithout\s+(?:a\s+)?(?:CORP|Cross-Origin-Resource-Policy)/i },
	{ what: 'an external image with CORP', pattern: /\bwith\s+(?:a\s+)?(?:CORP|Cross-Origin-Resource-Policy)\b/i },
];

export const checklistProblems = (md: string): string[] => {
	const problems: string[] = [];
	const prerequisites = bodyOf(md, /^Prerequisites$/i);
	if (prerequisites === undefined) problems.push('no "Prerequisites" heading');
	else {
		if (!/\bHTTPS\b/i.test(prerequisites)) problems.push('Prerequisites do not name an HTTPS origin');
		if (!/\bCOEP\b/.test(prerequisites)) problems.push('Prerequisites do not say which COEP value');
	}
	const steps = bodyOf(md, /^Steps$/i);
	if (steps === undefined) problems.push('no "Steps" heading');
	else {
		const items = steps.split('\n').filter(l => /^\s*\d+\.\s/.test(l));
		for (const r of stepRequirements) if (!items.some(i => r.pattern.test(i))) problems.push(`Steps have no numbered step for: ${r.what}`);
	}
	const expected = bodyOf(md, /^Expected results$/i);
	if (expected === undefined) problems.push('no "Expected results" heading');
	else {
		if (!/credentialless/.test(expected)) problems.push('Expected results do not say Safari has no `credentialless`');
		if (!/require-corp/.test(expected)) problems.push('Expected results do not cover `require-corp`');
		if (!/Cross-Origin-Resource-Policy|\bCORP\b/.test(expected)) problems.push('Expected results do not cover CORP');
		if (!/crossOriginIsolated/.test(expected)) problems.push('Expected results do not cover crossOriginIsolated');
	}
	// D13 (docs/test-plans/M2-S7.md, ADR-0007 A6.3): the stock-Firefox check (U24), by hand on a released Firefox, not Playwright's build.
	const firefox = bodyOf(md, /^Stock Firefox \(U24\)$/i);
	if (firefox === undefined) problems.push('no "Stock Firefox (U24)" heading');
	else {
		if (!/\bversion\b/i.test(firefox)) problems.push('Stock Firefox (U24) does not ask for the Firefox version');
		if (!/sync wizard/i.test(firefox)) problems.push('Stock Firefox (U24) does not ask for the sync-wizard outcome');
		// RU-17: both architectures, because Playwright's Firefox passed on x64 CI and failed on arm64 (CI and the Pi); each has its own results row.
		if (!/\bPi\b/.test(firefox) || !/\barm64\b/.test(firefox)) problems.push('Stock Firefox (U24) does not ask for the check on the Pi (Linux arm64, the distribution\'s Firefox)');
		if (!/\bx64\b/.test(firefox)) problems.push('Stock Firefox (U24) does not ask for the check on an x64 machine');
		const rows = firefox.split('\n').filter(l => /^\|/.test(l));
		if (!rows.some(l => /\barm64\b/.test(l))) problems.push('Stock Firefox (U24) has no results row for arm64 (the Pi)');
		if (!rows.some(l => /\bx64\b/.test(l))) problems.push('Stock Firefox (U24) has no results row for x64');
		if (!/sqlite3_step\(\) rc=/.test(firefox)) problems.push('Stock Firefox (U24) does not ask for the console\'s first `sqlite3_step() rc=` line');
	}
	const results = bodyOf(md, /^Results$/i);
	if (results === undefined) problems.push('no "Results" heading');
	else {
		const header = results.split('\n').find(l => /^\|/.test(l)) ?? '';
		const cells = header.split('|').map(c => c.trim());
		for (const c of ['Date', 'Safari', 'OS', 'COEP', 'Result']) if (!cells.some(x => x === c || x.startsWith(`${c} `) || x.startsWith(`${c}(`))) problems.push(`the results table has no "${c}" column`);
	}
	return problems;
};

const good = [
	'# Safari',
	'## Prerequisites',
	'An HTTPS origin. Set COEP to credentialless, then to require-corp.',
	'## Steps',
	'1. Load the app.',
	'2. Sync.',
	'3. Unlock with the master password.',
	'4. Open a note.',
	'5. Open the note with an external image without CORP.',
	'6. Open the note with an external image with CORP.',
	'## Expected results',
	'Safari has no credentialless: crossOriginIsolated is true after the app degrades to require-corp. Images need Cross-Origin-Resource-Policy.',
	'## Stock Firefox (U24)',
	'On a released Firefox, not Playwright\'s build: note the version, whether the sync wizard shows, and the first `sqlite3_step() rc=` line of the console if any.',
	'Run it on the Pi (Linux arm64, the distribution\'s Firefox) and on an x64 machine.',
	'| Machine | Release | Wizard | Console |',
	'|---|---|---|---|',
	'| arm64 (the Pi) | | | |',
	'| x64 | | | |',
	'## Results',
	'| Date | Safari | OS | COEP | Result |',
	'|---|---|---|---|---|',
].join('\n');

describe('M2-AC18-05 the checker on inline samples', () => {
	it('M2-AC18-05-00 positive control: a complete checklist passes', () => {
		assert.deepEqual(checklistProblems(good), []);
	});

	it('M2-AC18-05-01 NEG: a checklist missing a section is flagged, each by name', () => {
		for (const [heading, what] of [['## Prerequisites', /Prerequisites/], ['## Steps', /Steps/], ['## Expected results', /Expected results/], ['## Results', /"Results"/]] as const) {
			assert.ok(checklistProblems(good.replace(heading, '## Other')).some(p => what.test(p)), `without ${heading}`);
		}
	});

	it('M2-AC18-05-02 NEG: a missing step, a missing prerequisite or a missing results column is flagged', () => {
		assert.ok(checklistProblems(good.replace('4. Open a note.', '4. Look around.')).some(p => /open a note/.test(p)));
		assert.ok(checklistProblems(good.replace('without CORP', 'with a header')).some(p => /without CORP/.test(p)));
		assert.ok(checklistProblems(good.replace('with CORP.', 'with a header.')).some(p => /with CORP/.test(p)));
		assert.ok(checklistProblems(good.replace('An HTTPS origin.', 'An origin.')).some(p => /HTTPS/.test(p)));
		assert.ok(checklistProblems(good.replace('| COEP |', '| Mode |')).some(p => /"COEP" column/.test(p)));
		assert.ok(checklistProblems(good.replace('Safari has no credentialless', 'Safari')).some(p => /credentialless/.test(p)));
	});
});

describe('M2-AC18-05 the stock-Firefox section on inline samples', () => {
	it('M2-AC18-05-04 NEG: a checklist without the Stock Firefox (U24) section, or one that misses the version, the sync wizard or the console line, is flagged', () => {
		assert.ok(checklistProblems(good.replace('## Stock Firefox (U24)', '## Firefox')).some(p => /Stock Firefox \(U24\)" heading/.test(p)));
		assert.ok(checklistProblems(good.replace('note the version, ', 'note ')).some(p => /Firefox version/.test(p)));
		assert.ok(checklistProblems(good.replace('whether the sync wizard shows, ', '')).some(p => /sync-wizard/.test(p)));
		assert.ok(checklistProblems(good.replace('the first `sqlite3_step() rc=` line', 'the console')).some(p => /sqlite3_step/.test(p)));
	});

	it('M2-AC18-05-05 NEG (RU-17): a stock-Firefox section that asks for one architecture only, or has no results row for arm64 or for x64, is flagged', () => {
		assert.ok(checklistProblems(good.replace('Run it on the Pi (Linux arm64, the distribution\'s Firefox) and on an x64 machine.', 'Run it on an x64 machine.').replace('| arm64 (the Pi) | | | |\n', '')).some(p => /does not ask for the check on the Pi/.test(p)));
		assert.ok(checklistProblems(good.replace(' and on an x64 machine', '').replace('| x64 | | | |', '')).some(p => /ask for the check on an x64 machine/.test(p)));
		assert.ok(checklistProblems(good.replace('| arm64 (the Pi) | | | |', '| (the Pi) | | | |')).some(p => /no results row for arm64/.test(p)));
		assert.ok(checklistProblems(good.replace('| x64 | | | |', '| other | | | |')).some(p => /no results row for x64/.test(p)));
	});
});

describe('M2-AC18-05 docs/testing/manual/safari.md', () => {
	it('M2-AC18-05-03 the checklist exists and has prerequisites, steps, expected results and a results table', () => {
		assert.ok(existsSync(checklistPath), 'docs/testing/manual/safari.md does not exist');
		assert.deepEqual(checklistProblems(readFileSync(checklistPath, 'utf8')), []);
	});
});
