// M5-AC3 (docs/test-plans/M5-S1.md): the public name Notestead is used in every artifact name of ADR-0006's table, none starts
// with a bare "joplin" (M5-AC1 (d)), and the names the repository itself writes agree with that table. The gate's (d) on the real
// artifacts is in tests/integration/m5-s1 (np-real) and tests/contract/m5-s1 (rc01, rc02); the "review" half is the lead's.
//   n01  every name in ADR-0006's "Artifacts and names" table contains notestead, and none (nor its last path segment) starts with
//        joplin. Control: the table parses to the six known rows.
//   n01-ctl the parser on a synthetic table: an abbreviated example (`…-joplin3.7.21.tar.zst`, R-M5-S3 §4) is not a name, but a
//        bare-joplin name and a name without notestead beside it are still reported (the rule is not loosened).
//   n02  packages/mcp/package.json `name` and `mcpName` are the table's npm and MCP Registry names.
import { describe, expect, test } from '@jest/globals';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { findRepoRoot } from '../../support/repoRoot.ts';

const repo = findRepoRoot();
const adr = readFileSync(join(repo, 'docs', 'adr', '0006-container-topology-tls-and-artifact-versioning.md'), 'utf8');

// The rows of the table under "Artifacts and names": | Artifact | Name |.
const table = (text: string = adr): { artifact: string; names: string[] }[] => {
	const start = text.indexOf('| Artifact | Name |');
	if (start < 0) throw new Error('ADR-0006 has no "| Artifact | Name |" table');
	// The table sits in a list item, so its lines are indented; it ends at the first line that is not a two-cell row.
	const lines = text.slice(start).split('\n').slice(2).map(l => l.trim());
	const end = lines.findIndex(l => !/^\|[^|]+\|[^|]+\|$/.test(l));
	return (end < 0 ? lines : lines.slice(0, end)).map(l => {
		const [, artifact, name] = l.split('|').map(c => c.trim());
		// "(after the approved rename of `Joplin-Web-App`)" names the old repository, not an artifact. An abbreviated example that starts
		// with an ellipsis ("for example `…-joplin3.7.21.tar.zst`", R-M5-S3 §4) is a fragment of the row's full name, which is checked.
		return { artifact, names: [...name.replace(/rename of `[^`]+`/g, '').matchAll(/`([^`]+)`/g)].map(m => m[1]).filter(n => !n.startsWith('…')) };
	});
};

const startsWithJoplin = (name: string): boolean => {
	const bare = name.replace(/^npm\s+/, '');
	const last = bare.split('/').pop() ?? bare;
	return /^@?joplin/i.test(bare) || /^joplin/i.test(last);
};

describe('M5-AC3 the public name in every artifact name (unit, static)', () => {
	test('n01 every ADR-0006 artifact name contains notestead and none starts with joplin', () => {
		const rows = table();
		expect(rows.map(r => r.artifact)).toEqual([
			'`web` image (Caddy + overlaid bundle)', '`headless` image (supervisor + pinned CLI + MCP)', 'MCP stdio package', 'Web-bundle tarball', 'Repository', 'OCI label prefix',
		]);
		const names = rows.flatMap(r => r.names);
		expect(names.length).toBeGreaterThanOrEqual(8);
		expect(names.filter(n => !/notestead/i.test(n) || startsWithJoplin(n))).toEqual([]);
	});

	test('n01-ctl an ellipsis example is skipped; a bad name beside it is still caught', () => {
		const synthetic = [
			'| Artifact | Name |', '|---|---|',
			'| Tarball | `joplin-web-bundle-X.Y.Z.tar.zst` (for example `…-joplin3.7.21.tar.zst`) |',
			'| Other | `web-bundle.tar.zst` |',
		].join('\n');
		const names = table(synthetic).flatMap(r => r.names);
		expect({ names, flagged: names.filter(n => !/notestead/i.test(n) || startsWithJoplin(n)) }).toEqual({
			names: ['joplin-web-bundle-X.Y.Z.tar.zst', 'web-bundle.tar.zst'],
			flagged: ['joplin-web-bundle-X.Y.Z.tar.zst', 'web-bundle.tar.zst'],
		});
	});

	test('n02 packages/mcp/package.json name and mcpName are the table\'s', () => {
		const m = JSON.parse(readFileSync(join(repo, 'packages', 'mcp', 'package.json'), 'utf8')) as { name?: string; mcpName?: string };
		const mcpRow = table().find(r => r.artifact === 'MCP stdio package');
		expect({ name: m.name, mcpName: m.mcpName }).toEqual({ name: mcpRow?.names[0], mcpName: mcpRow?.names[1] });
	});
});
