// M2-AC23-A01 (docs/test-plans/M2-S12a.md F1, ruling R1): `web.appVersion` in upstream/joplin-version.json is the web app's reported
// version, `version` of packages/app-mobile/package.json at web.commit (3.7.0 at v3.7.21, not the tag's 3.7.21), and the library's
// PINNED_APP_VERSION equals it. Read from the upstream tree at the pin (blobs fetched lazily, tests/acceptance/support/upstream.mts);
// it matters at every bump and runs on every commit. S-N02 and S-A02 are its sensitivity runs.
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { describe, it } from 'node:test';
import { readJson, repoRoot, pinPath } from '../support/repo.mts';
import { upstreamFileAt } from '../support/upstream.mts';

const libraryEntry = join(repoRoot, 'packages', 'plugin-repack', 'src', 'index.ts');

describe('M2-AC23-A01 web.appVersion is app-mobile\'s package.json version at web.commit', () => {
	it('M2-AC23-A01 the pin field equals upstream\'s app-mobile version, and PINNED_APP_VERSION equals the pin field', async () => {
		const pin = readJson<{ web: { tag: string; appVersion?: unknown } }>(pinPath);
		const upstream = (JSON.parse(upstreamFileAt('packages/app-mobile/package.json').toString('utf8')) as { version: string }).version;
		assert.match(upstream, /^\d+\.\d+\.\d+$/, 'fixture sanity: upstream app-mobile/package.json has a version');
		assert.equal(pin.web.appVersion, upstream, `web.appVersion must be ${upstream} (app-mobile's package.json at web.commit; the tag is ${pin.web.tag}, F1)`);
		assert.ok(existsSync(libraryEntry), 'package missing: packages/plugin-repack/src/index.ts (docs/test-plans/M2-S12a.md D5)');
		const lib = await import(pathToFileURL(libraryEntry).href) as { PINNED_APP_VERSION?: unknown };
		assert.equal(lib.PINNED_APP_VERSION, pin.web.appVersion, 'PINNED_APP_VERSION must be the pin file\'s web.appVersion (R1)');
	});
});
