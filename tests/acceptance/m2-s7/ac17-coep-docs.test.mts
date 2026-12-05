// M2-AC17-05 (docs/test-plans/M2-S7.md; M2-AC17's last bullet, Proposed wording of 2026-12-01 in docs/backlog/M2.md): the deploy guide
// documents the behaviour and the default stays `credentialless`. `deploy/web/README.md`'s COEP row keeps the default, and a section
// about COEP says what the setting governs (the first load and browsers without a service worker), that upstream's service worker
// decides afterwards (a freshly started worker `require-corp`, a running one `credentialless`), that an external image without
// Cross-Origin-Resource-Policy may need a reload, and which limitation describes it. The limitation id is read from
// docs/architecture/ARCHITECTURE.md (the entry about an external image without a CORP header), never hard-coded.
// The checker runs first on inline samples (a README with the section and one without), then on the real file.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { repoRoot } from '../support/repo.mts';

// The limitation of ARCHITECTURE §9 about external images without CORP (L24 at the time of writing).
export const limitationId = (architecture: string): string | undefined => /^- \*\*(L\d+)\b[^\n]*\bexternal image without a CORP header\b/m.exec(architecture)?.[1];

interface Section { heading: string; level: number; body: string }

export const sections = (markdown: string): Section[] => {
	const found: Section[] = [];
	let current: Section | undefined;
	let fenced = false;
	for (const line of markdown.split('\n')) {
		if (/^```/.test(line)) fenced = !fenced;
		const m = fenced ? null : /^(#{1,6})\s+(.*)$/.exec(line);
		if (m) {
			current = { heading: m[2], level: m[1].length, body: '' };
			found.push(current);
		} else if (current) {
			current.body += `${line}\n`;
		}
	}
	// a section includes its subsections
	return found.map((s, i) => {
		let body = s.body;
		for (let j = i + 1; j < found.length && found[j].level > s.level; j++) body += `# ${found[j].heading}\n${found[j].body}`;
		return { ...s, body };
	});
};

const terms: { what: string; pattern: (id: string) => RegExp }[] = [
	{ what: 'the service worker', pattern: () => /service worker/i },
	{ what: '`require-corp`', pattern: () => /require-corp/i },
	{ what: '`credentialless`', pattern: () => /credentialless/i },
	{ what: 'Cross-Origin-Resource-Policy', pattern: () => /Cross-Origin-Resource-Policy/i },
	{ what: 'a reload', pattern: () => /\breload/i },
	{ what: 'the limitation id', pattern: id => new RegExp(`\\b${id}\\b`) },
];

export const coepDocProblems = (readme: string, id: string): string[] => {
	const problems: string[] = [];
	const row = readme.split('\n').find(l => /^\|\s*`COEP`\s*\|/.test(l));
	if (!row) problems.push('the settings table has no `COEP` row');
	else if (row.split('|')[2]?.trim() !== '`credentialless`') problems.push(`the COEP row's default is not \`credentialless\` (row: ${row})`);
	const candidates = sections(readme).filter(s => /COEP|cross-origin isolation/i.test(s.heading));
	if (candidates.length === 0) {
		problems.push('no section whose heading contains "COEP" or "cross-origin isolation"');
		return problems;
	}
	const text = candidates.map(s => s.body).join('\n');
	for (const t of terms) if (!t.pattern(id).test(text)) problems.push(`the COEP section does not mention ${t.what}`);
	return problems;
};

const goodReadme = [
	'# web',
	'| Variable | Default | Meaning |',
	'|---|---|---|',
	'| `COEP` | `credentialless` | `Cross-Origin-Embedder-Policy`. |',
	'## Cross-origin isolation (COEP)',
	'`COEP` governs the first load and browsers without a service worker. Upstream\'s service worker then decides: a worker that has just started',
	'serves `require-corp`, a running one `credentialless`. An external image without Cross-Origin-Resource-Policy may need a reload (L24).',
	'## Next',
	'nothing about it',
].join('\n');

describe('M2-AC17-05 the checker on inline samples', () => {
	it('M2-AC17-05-00 positive control: a README with the row and the section passes', () => {
		assert.deepEqual(coepDocProblems(goodReadme, 'L24'), []);
	});

	it('M2-AC17-05-01 NEG: a README without the section is flagged', () => {
		const without = goodReadme.split('\n').filter((_, i) => i < 4).join('\n');
		assert.ok(coepDocProblems(without, 'L24').some(p => /no section/.test(p)));
	});

	it('M2-AC17-05-02 NEG: a section that misses a required term, or names another limitation, is flagged', () => {
		for (const [drop, what] of [['service worker', /service worker/], ['require-corp', /require-corp/], ['Cross-Origin-Resource-Policy', /Cross-Origin-Resource-Policy/], ['reload', /reload/], ['(L24)', /limitation id/]] as const) {
			const without = goodReadme.replaceAll(drop, 'x');
			assert.ok(coepDocProblems(without, 'L24').some(p => what.test(p)), `dropping "${drop}" is not flagged`);
		}
		assert.ok(coepDocProblems(goodReadme, 'L25').some(p => /limitation id/.test(p)));
	});

	it('M2-AC17-05-03 NEG: text under another heading does not count, and a changed default is flagged', () => {
		const elsewhere = goodReadme.replace('## Cross-origin isolation (COEP)', '## Something else');
		assert.ok(coepDocProblems(elsewhere, 'L24').some(p => /no section/.test(p)));
		assert.ok(coepDocProblems(goodReadme.replace('| `COEP` | `credentialless` |', '| `COEP` | `require-corp` |'), 'L24').some(p => /default is not/.test(p)));
		assert.ok(coepDocProblems(goodReadme.replace('| `COEP` | `credentialless` | `Cross-Origin-Embedder-Policy`. |\n', ''), 'L24').some(p => /no `COEP` row/.test(p)));
	});

	it('M2-AC17-05-04 the limitation id is found in the architecture entry about external images without CORP, and in no other', () => {
		assert.equal(limitationId('- **L23 (x). Something else.** text\n- **L24 (PROPOSED). An external image without a CORP header may not show.** text'), 'L24');
		assert.equal(limitationId('- **L23 (x). Something else.**'), undefined);
	});
});

describe('M2-AC17-05 deploy/web/README.md', () => {
	it('M2-AC17-05-05 the README keeps the default `credentialless` and has a COEP section that names the worker, both modes, CORP, the reload and the limitation', () => {
		const architecture = readFileSync(join(repoRoot, 'docs', 'architecture', 'ARCHITECTURE.md'), 'utf8');
		const id = limitationId(architecture);
		assert.ok(id, 'docs/architecture/ARCHITECTURE.md has no limitation entry about an external image without a CORP header');
		assert.deepEqual(coepDocProblems(readFileSync(join(repoRoot, 'deploy', 'web', 'README.md'), 'utf8'), id), []);
	});
});
