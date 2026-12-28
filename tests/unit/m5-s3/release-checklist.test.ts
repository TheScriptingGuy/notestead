// M5-S3 release checklist (docs/test-plans/M5-S3.md dc rows; docs/reviews/M5-S4-r1.md C2: "Add 're-pin cloudflared (tag and digest)'
// to the release checklist"; the M5-S3 dispatch: approvals A1, A2 and A5-A8 come before any real run, ADR-0006 R-M5 §5). The
// checklist is ci-cd's (docs/delivery/release-checklist.md, seam R9). Items are Markdown list items ("- " or "- [ ] ").
//   dc01 an item re-pins cloudflared by tag and digest and names deploy/compose.yaml, where the pin lives (still tag@sha256 there).
//   dc02 the approvals before the first real run are listed: A1, A2, A5, A6, A7, A8, and A9 for the first rc run.
//   dc03 the dry run is documented: workflow_dispatch with dry_run (default true), and that it publishes nothing.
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
const items = (): string[] => text().split('\n').filter(l => /^\s*[-*] (\[[ x]\] )?\S/.test(l));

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
});
