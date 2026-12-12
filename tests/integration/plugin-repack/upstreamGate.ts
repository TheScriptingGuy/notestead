// The gate functions of the pinned `@joplin/lib` (docs/test-plans/M2-S12a.md F2, R3, WO-0): the CLI's copy in
// packages/headless/node_modules (3.7.1), whose gate code equals v3.7.21's. Loaded with createRequire, untyped.
import { jest } from '@jest/globals';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { findRepoRoot } from '../../support/repoRoot.ts';

const req = createRequire(join(findRepoRoot(), 'packages', 'headless', 'package.json'));
// Jest's registry cannot load nanoid 5 (ESM only), which `@joplin/lib/uuid` imports through models/Setting (the gate's
// minVersionForPlatform needs Setting's AppType). The gate never calls it: a mock that throws if it ever does (as SEARCH-1's upstreamLib.ts).
for (const specifier of ['nanoid/non-secure', 'nanoid']) {
	jest.doMock(req.resolve(specifier), () => ({
		customAlphabet: () => () => { throw new Error('nanoid customAlphabet is not available in the M2-S12a gate contract'); },
		nanoid: () => { throw new Error('nanoid is not available in the M2-S12a gate contract'); },
	}));
}
export type Manifest = Record<string, unknown>;
export const manifestFromObject = (req('@joplin/lib/services/plugins/utils/manifestFromObject') as { default: (o: unknown) => Manifest }).default;
const isCompatible = (req('@joplin/lib/services/plugins/utils/isCompatible') as { default: (version: string, appType: string, manifest: Manifest) => boolean }).default;
export const { AppType } = req('@joplin/lib/models/Setting') as { AppType: { Mobile: string } };
export const libVersion = (req('@joplin/lib/package.json') as { version: string }).version;

// isCompatible for the mobile app type (the web app is app-mobile), on upstream's parsed manifest.
export const upstreamCompatible = (manifest: Manifest, version: string): boolean => isCompatible(version, AppType.Mobile, manifestFromObject(manifest));
