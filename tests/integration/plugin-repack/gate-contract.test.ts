// M2-AC23 the gate contract, in process (docs/test-plans/M2-S12a.md M2-AC23-C01, C02, F2, ruling R3): upstream's own
// `manifestFromObject` and `isCompatible` from the pinned `@joplin/lib` (the CLI's copy in packages/headless/node_modules, 3.7.1,
// whose gate code equals v3.7.21's: F2), run with the version the web app reports (PINNED_APP_VERSION = web.appVersion, never the
// CLI's version). The browser (M2-AC23-E01) stays the authority; M2-AC23-A03 keeps the lockfile's major.minor on the pin's minor.
import { describe, expect, test } from '@jest/globals';
import { canaryArchive } from '../../e2e/support/pluginCanary.ts';
import { api, manifestIn } from '../../unit/plugin-repack/api.ts';
import { manifestFromObject, upstreamCompatible } from './upstreamGate.ts';
import type { Manifest } from './upstreamGate.ts';
const canary = (manifest?: Manifest): Buffer => canaryArchive({ variant: 'no-platforms', run: 'unit', manifest });

describe('M2-AC23 gate contract with upstream\'s own functions (in process)', () => {
	test('m2-ac23-c01 at PINNED_APP_VERSION the original fails isCompatible; the output passes manifestFromObject and isCompatible', async () => {
		const version = api.PINNED_APP_VERSION;
		expect(version).toMatch(/^\d+\.\d+\.\d+$/);
		const input = canary();
		expect(upstreamCompatible(manifestIn(input), version)).toBe(false);
		const r = await api.repackPlugin(new Uint8Array(input));
		if (r.status !== 'ok') throw new Error(`the canary was refused: ${r.code}: ${r.reason}`);
		const output = manifestIn(r.output);
		expect(() => manifestFromObject(output)).not.toThrow();
		expect(upstreamCompatible(output, version)).toBe(true);
	});

	test('m2-ac23-c02 differential: the library\'s verdict agrees with upstream\'s gate on every manifest of the table', async () => {
		const version = api.PINNED_APP_VERSION;
		const table: { label: string; manifest?: Manifest }[] = [
			{ label: 'no platforms' },
			{ label: '["desktop"]', manifest: { platforms: ['desktop'] } },
			{ label: '[]', manifest: { platforms: [] } },
			{ label: 'app_min_version = PINNED_APP_VERSION', manifest: { app_min_version: version } },
			{ label: 'app_min_version 3.7.1', manifest: { app_min_version: '3.7.1' } },
			{ label: 'app_min_version 3.8.0', manifest: { app_min_version: '3.8.0' } },
			{ label: 'app_min_version_mobile 9.9 beside app_min_version 3.5 (F2: no effect at the pin)', manifest: { app_min_version: '3.5', app_min_version_mobile: '9.9' } },
			// upstream:packages/lib/services/plugins/utils/isCompatible/getDefaultPlatforms.ts: on the desktop-and-mobile allow-list
			{ label: 'an allow-listed id without platforms', manifest: { id: 'com.github.joplin.kanban' } },
			{ label: '["desktop", "mobile"]', manifest: { platforms: ['desktop', 'mobile'] } },
		];
		const disagreements: string[] = [];
		for (const row of table) {
			const input = manifestIn(canary(row.manifest));
			const r = await api.repackPlugin(new Uint8Array(canary(row.manifest)));
			const verdict = r.status === 'ok' ? 'ok' : r.code;
			let agrees: boolean;
			if (r.status === 'ok') agrees = upstreamCompatible(manifestIn(r.output), version);
			else if (r.code === 'needs-joplin') agrees = !upstreamCompatible({ ...input, platforms: ['desktop', 'mobile'] }, version);
			else if (r.code === 'already-compatible') agrees = upstreamCompatible(input, version);
			else agrees = false;
			if (!agrees) disagreements.push(`${row.label}: library ${verdict}, upstream compatible(input) ${upstreamCompatible(input, version)}`);
		}
		expect(disagreements).toEqual([]);
	});
});
