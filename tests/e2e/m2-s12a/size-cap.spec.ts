// M2-S12a / M2-AC24-NET01 (@network; docs/test-plans/M2-S12a.md D6, F7): the library's MAX_INPUT_BYTES still holds the largest
// plugin of the official repository. Reads tree metadata only (blob sizes), never a plugin: the repository's root tree, then the
// `plugins` subtree, read-only, with GH_TOKEN when set. An outage fails the test with what was seen; it is never retried or skipped
// (strategy §5).
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { expect, test } from '../support/fixtures.ts';
import { findRepoRoot } from '../../support/repoRoot.ts';

interface TreeEntry { path: string; type: string; size?: number; sha: string }
interface Tree { tree: TreeEntry[]; truncated: boolean }

const getTree = async (url: string): Promise<Tree> => {
	const headers: Record<string, string> = { 'Accept': 'application/vnd.github+json', 'User-Agent': 'notestead-tests' };
	if (process.env.GH_TOKEN) headers.Authorization = `Bearer ${process.env.GH_TOKEN}`;
	const r = await fetch(url, { headers });
	if (r.status !== 200) throw new Error(`outage: GET ${url} answered ${r.status}`);
	return await r.json() as Tree;
};

test('M2-AC24-NET01 MAX_INPUT_BYTES is at least the largest plugins/*/plugin.jpl of joplin/plugins@master', { tag: '@network' }, async () => {
	const lib = await import(pathToFileURL(join(findRepoRoot(), 'packages', 'plugin-repack', 'src', 'index.ts')).href) as { MAX_INPUT_BYTES?: unknown };
	expect(lib.MAX_INPUT_BYTES).toBe(134_217_728);
	const root = await getTree('https://api.github.com/repos/joplin/plugins/git/trees/master');
	const pluginsDir = root.tree.find(e => e.path === 'plugins' && e.type === 'tree');
	if (!pluginsDir) throw new Error('joplin/plugins@master has no plugins/ tree');
	const plugins = await getTree(`https://api.github.com/repos/joplin/plugins/git/trees/${pluginsDir.sha}?recursive=1`);
	expect(plugins.truncated, 'the plugins tree listing is complete').toBe(false);
	const jpls = plugins.tree.filter(e => e.type === 'blob' && /^[^/]+\/plugin\.jpl$/.test(e.path));
	expect(jpls.length, 'positive control: the listing has plugins').toBeGreaterThan(100);
	const largest = jpls.reduce((a, b) => ((b.size ?? 0) > (a.size ?? 0) ? b : a));
	test.info().annotations.push({ type: 'largest', description: `${largest.path} ${largest.size ?? 0} bytes of ${jpls.length}` });
	expect(largest.size ?? 0).toBeLessThanOrEqual(lib.MAX_INPUT_BYTES as number);
});
