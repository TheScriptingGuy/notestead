// M2-AC23-C00, the upstream half of the gate contract (docs/test-plans/M2-S12a.md WO-0, WO-5): upstream's own gate refuses the
// original canary on the mobile app type and accepts the same manifest once it lists mobile. It needs no repackager, so it passes
// before the package exists; it proves the in-process harness of M2-AC23-C01/C02 (F2, R3).
import { describe, expect, test } from '@jest/globals';
import { canaryArchive } from '../../e2e/support/pluginCanary.ts';
import { tarRecords } from '../../support/tarRecords.ts';
import { AppType, libVersion, upstreamCompatible } from './upstreamGate.ts';

const manifestOf = (archive: Buffer): Record<string, unknown> =>
	JSON.parse((tarRecords(archive).entries.find(e => e.name === 'manifest.json') as { content: Buffer }).content.toString('utf8')) as Record<string, unknown>;

describe('M2-AC23 upstream half of the gate contract (in process)', () => {
	test('m2-ac23-c00 upstream half (WO-0): the original canary fails the mobile gate, the same manifest with ["desktop", "mobile"] passes', () => {
		expect(AppType.Mobile).toBe('mobile');
		expect(libVersion).toMatch(/^3\.7\.\d+$/);
		const original = manifestOf(canaryArchive({ variant: 'no-platforms', run: 'unit' }));
		expect(upstreamCompatible(original, libVersion)).toBe(false);
		expect(upstreamCompatible({ ...original, platforms: ['desktop', 'mobile'] }, libVersion)).toBe(true);
	});
});
