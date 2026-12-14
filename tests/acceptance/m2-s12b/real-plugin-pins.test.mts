// rp-01 (docs/test-plans/M2-S12b.md, Harness items; ADR-0011 R14): tests/fixtures/plugins/real-plugins.json is well formed: exactly
// M2-AC32's three ids, each with version, sha256, the matching publish hash and a full joplin/plugins commit, a role with what it
// needs, and no URL other than the official repository's. Metadata only: the archives themselves are never in the repository
// (M2-AC28-R01). NEG: scratch copies with a short sha256, a missing commit and a URL to another repository fail, naming the problem.
import assert from 'node:assert/strict';
import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { pinProblems, pinUrl, readPins } from '../../support/realPluginPins.ts';
import type { PinFile } from '../../support/realPluginPins.ts';
import { repoRoot } from '../support/repo.mts';

describe('rp-01 the real-plugin pins (M2-AC32)', () => {
	it('rp-01 the pin file is well formed, and holds no plugin archive next to it', () => {
		const pins = readPins();
		assert.deepEqual(pinProblems(pins), []);
		for (const p of pins.plugins) assert.match(pinUrl(p), /^https:\/\/raw\.githubusercontent\.com\/joplin\/plugins\/[0-9a-f]{40}\/plugins\/[^/]+\/plugin\.jpl$/);
		const dir = join(repoRoot, 'tests', 'fixtures', 'plugins');
		const archives = readdirSync(dir, { recursive: true }).map(String).filter(f => f.endsWith('.jpl') && !f.startsWith('repeating-todos'));
		assert.deepEqual(archives, []);
	});

	it('rp-01 NEG scratch copies: a short sha256, a missing commit, a URL to another repository, a missing id each fail naming the problem', () => {
		const pins = readPins();
		const copy = (): PinFile => JSON.parse(JSON.stringify(pins)) as PinFile;
		const short = copy();
		short.plugins[0].sha256 = short.plugins[0].sha256.slice(0, 40);
		assert.ok(pinProblems(short).some(p => p.includes('sha256 must be 64')));
		const noCommit = copy();
		delete (noCommit.plugins[1] as { commit?: string }).commit;
		assert.ok(pinProblems(noCommit).some(p => p.includes('commit must be a full')));
		const foreign = copy();
		foreign.plugins[2].url = `https://raw.githubusercontent.com/someone/plugins/${foreign.plugins[2].commit}/plugins/${foreign.plugins[2].id}/plugin.jpl`;
		assert.ok(pinProblems(foreign).some(p => p.includes('a url other than the official repository')));
		const missing = copy();
		missing.plugins.pop();
		assert.ok(pinProblems(missing).some(p => p.includes('the pinned ids must be exactly')));
	});
});
