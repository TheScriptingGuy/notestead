// M3-AC22's docs bullet and M3-AC9's documented contract (docs/backlog/M3.md §M3-S5; docs/test-plans/M3-S5.md I-S5-6; ADR-0003
// A10 §2): the `/status` documentation is packages/headless/README.md §Endpoints. It states that `degraded` does not stop the Data
// API after the first success, and that a consumer treats an item reading `encryption_applied: 1` as not readable content; it
// names every /status field; §Exit codes names 3 for the syncVersion refusal. (The M5 deploy guide's copy is M5's.)
//   doc01 the two A10 §2 statements, each in one sentence of §Endpoints
//   doc02 every M3-AC9 field is named in §Endpoints; §Exit codes has 3 with syncVersion
import { describe, expect, test } from '@jest/globals';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { findRepoRoot } from '../../support/repoRoot.ts';
import { alwaysKeys, optionalKeys } from '../../support/statusContract.ts';

const readme = readFileSync(join(findRepoRoot(), 'packages', 'headless', 'README.md'), 'utf8');

// The text of `## <title>` up to the next `## ` heading, with whitespace runs (line breaks) collapsed.
const section = (title: string): string => {
	const start = readme.indexOf(`\n## ${title}\n`);
	if (start < 0) throw new Error(`packages/headless/README.md has no "## ${title}" section`);
	const rest = readme.slice(start + title.length + 5);
	const end = rest.search(/\n## /);
	return (end < 0 ? rest : rest.slice(0, end)).replace(/\s+/g, ' ');
};

const sentences = (text: string): string[] => text.split(/(?<=[.;])\s+(?=[A-Z`(])/);

describe('M3-S5 /status documentation (packages/headless/README.md)', () => {
	test('doc01 §Endpoints: degraded does not stop the Data API after the first success; encryption_applied: 1 is not readable content', () => {
		const s = sentences(section('Endpoints'));
		const keepsServing = s.filter(x => /degraded/.test(x) && /Data API/.test(x) && /first success/.test(x) && /(does not|doesn't) stop|keeps serving|still serves|continues to serve/.test(x));
		const encrypted = s.filter(x => /encryption_applied["`]?\s*[:=]\s*1/.test(x) && /not (readable|content)|isn't (readable|content)|unreadable/.test(x));
		expect({ keepsServing: keepsServing.length > 0, encrypted: encrypted.length > 0 }).toEqual({ keepsServing: true, encrypted: true });
	});

	test('doc02 §Endpoints names every /status field; §Exit codes has 3 for the syncVersion refusal', () => {
		const endpoints = section('Endpoints');
		expect([...alwaysKeys, ...optionalKeys].filter(k => !endpoints.includes(k))).toEqual([]);
		expect(sentences(section('Exit codes')).some(x => /`3`/.test(x) && /syncVersion/.test(x))).toBe(true);
	});
});
