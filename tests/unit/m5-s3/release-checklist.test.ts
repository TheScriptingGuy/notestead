// M5-S3 release checklist (docs/test-plans/M5-S3.md dc rows; docs/reviews/M5-S4-r1.md C2: "Add 're-pin cloudflared (tag and digest)'
// to the release checklist"; the M5-S3 dispatch: approvals A1, A2 and A5-A8 come before any real run, ADR-0006 R-M5 §5). The
// checklist is ci-cd's (docs/delivery/release-checklist.md, seam R9). Items are Markdown list items ("- " or "- [ ] ").
//   dc01 an item re-pins cloudflared by tag and digest and names deploy/compose.yaml, where the pin lives (still tag@sha256 there).
//   dc02 the approvals before the first real run are listed: A1, A2, A5, A6, A7, A8, and A9 for the first rc run.
//   dc03 the dry run is documented: workflow_dispatch with dry_run (default true), and that it publishes nothing.
//   dc04 (review M5-S3-r1 C1) NOTESTEAD_RELEASES=on is set only after A8 creates the `release` environment with its required reviewer:
//        the A8 item names the required reviewer; every item that sets NOTESTEAD_RELEASES (to on) is the A8 item or comes after it;
//        the Switches table row for NOTESTEAD_RELEASES names A8. Before that, a merged release PR would run publish with no reviewer.
//        dc04-n: the same check on synthetic checklists (the variable set in A6; no setter; the row without A8; no reviewer in A8).
import { describe, expect, test } from '@jest/globals';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { findRepoRoot } from '../../support/repoRoot.ts';

const root = findRepoRoot();
const path = join(root, 'docs', 'delivery', 'release-checklist.md');
const text = (): string => {
	if (!existsSync(path)) throw new Error('Missing feature (M5-S3, review M5-S4 C2): docs/delivery/release-checklist.md does not exist');
	return readFileSync(path, 'utf8');
};
const itemsOf = (t: string): string[] => t.split('\n').filter(l => /^\s*[-*] (\[[ x]\] )?\S/.test(l));
const items = (): string[] => itemsOf(text());
const dc04Findings = (t: string): string[] => {
	const out: string[] = [];
	const list = itemsOf(t);
	const a8 = list.findIndex(l => /^\s*[-*] (\[[ x]\] )?A8\b/.test(l));
	if (a8 < 0) return ['no A8 item'];
	if (!/required reviewer/i.test(list[a8])) out.push('the A8 item does not name the required reviewer');
	const setters = list.map((l, i) => [l, i] as const).filter(([l]) => /NOTESTEAD_RELEASES/.test(l) && /\bset\b/i.test(l) && /\bon\b/.test(l));
	if (setters.length === 0) out.push('no item sets NOTESTEAD_RELEASES to on');
	for (const [l, i] of setters) if (i < a8) out.push(`sets NOTESTEAD_RELEASES before A8: ${l.trim().slice(0, 120)}`);
	const row = t.split('\n').find(l => /^\s*\|/.test(l) && /NOTESTEAD_RELEASES/.test(l));
	if (!row) out.push('no Switches table row for NOTESTEAD_RELEASES');
	else if (!/\bA8\b/.test(row)) out.push('the Switches table row for NOTESTEAD_RELEASES does not name A8');
	return out;
};

describe('M5-S3 release checklist', () => {
	test('dc01 re-pin cloudflared by tag and digest in deploy/compose.yaml', () => {
		const compose = readFileSync(join(root, 'deploy', 'compose.yaml'), 'utf8');
		expect(compose).toMatch(/image:\s*docker\.io\/cloudflare\/cloudflared:\d[\w.]*@sha256:[0-9a-f]{64}/);
		const item = items().find(l => /cloudflared/i.test(l) && /digest/i.test(l) && /\btag\b/i.test(l) && l.includes('deploy/compose.yaml'));
		expect({ item: item !== undefined, items: item ? [] : items() }).toEqual({ item: true, items: [] });
	});

	test('dc02 the approvals before the first real run', () => {
		const t = text();
		expect(['A1', 'A2', 'A5', 'A6', 'A7', 'A8', 'A9'].filter(a => !new RegExp(`\\b${a}\\b`).test(t))).toEqual([]);
	});

	test('dc03 the dry run is documented', () => {
		const t = text();
		expect({ dispatch: /workflow_dispatch/.test(t), input: /\bdry_run\b/.test(t), nothing: /publish(es)? nothing|nothing (is )?publish/i.test(t) }).toEqual({ dispatch: true, input: true, nothing: true });
	});
	test('dc04 NOTESTEAD_RELEASES=on is set only after A8 creates the release environment with its required reviewer', () => {
		expect(dc04Findings(text())).toEqual([]);
	});

	const a6 = '- [ ] A6: Actions settings.\n';
	const a8 = '- [ ] A8: the `release` environment (required reviewer: the user).\n';
	const a6set = '- [ ] A6: Actions settings. Then the repository variable `NOTESTEAD_RELEASES` is set to `on`.\n';
	const after = '- [ ] After A8: the repository variable `NOTESTEAD_RELEASES` is set to `on`.\n';
	const row = (a: string): string => `| \`NOTESTEAD_RELEASES\` | \`on\` | release-please runs (${a}). |\n`;
	test.each([
		['control: set after A8', a6 + a8 + after + row('set after A8'), []],
		['control: set in the A8 item', `${a6}- [ ] A8: the \`release\` environment (required reviewer: the user). Then \`NOTESTEAD_RELEASES\` is set to \`on\`.\n${row('A8')}`, []],
		['the variable set in A6', a6set + a8 + row('A8'), ['sets NOTESTEAD_RELEASES before A8']],
		['no item sets it', a6 + a8 + row('A8'), ['no item sets NOTESTEAD_RELEASES to on']],
		['the table row names A6 only', a6 + a8 + after + row('A6'), ['does not name A8']],
		['A8 without the reviewer', `${a6}- [ ] A8: the \`release\` environment.\n${after}${row('A8')}`, ['does not name the required reviewer']],
	] as [string, string, string[]][])('dc04-n %s', (_what, t, want) => {
		const f = dc04Findings(t);
		expect({ count: f.length, hits: want.map(w => f.some(x => x.includes(w))) }).toEqual({ count: want.length, hits: want.map(() => true) });
	});
});
