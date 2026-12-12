// M2-AC24 plugin code is data, unit layer (docs/test-plans/M2-S12a.md §M2-AC24 U18, U20; R6). The library decodes text entry by
// entry, never the whole archive as one string (U18, a spy on TextDecoder.prototype.decode), and never evaluates plugin code: the
// trap fixture's index.js would set a global and throw, its HTML would set a global, and its manifest carries a "__proto__" key.
import { afterEach, describe, expect, jest, test } from '@jest/globals';
import { randomBytes } from 'node:crypto';
import { TextDecoder as NodeTextDecoder } from 'node:util';
import { runInNewContext } from 'node:vm';
import { ustar } from '../../support/ustar.ts';
import { api, expectOk } from './api.ts';
import { fixtureManifest, spdx } from './fixtures.ts';

const trapIndex = `${spdx}globalThis.__nstEvaluated = 'index'; throw new Error('plugin code ran');\n`;

describe('M2-AC24 plugin code is data (unit)', () => {
	afterEach(() => {
		jest.restoreAllMocks();
		delete (globalThis as { __nstEvaluated?: unknown }).__nstEvaluated;
	});

	test('m2-ac24-u18 text is decoded entry by entry: no decode covers the whole archive or the 4 MiB binary entry (positive: the JavaScript entries are decoded)', async () => {
		const blob = randomBytes(4 * 1024 * 1024);
		const input = ustar([
			{ name: 'index.js', data: Buffer.from(`${spdx}joplin.plugins.register({ onStart: async () => {} });\n`) },
			{ name: 'lib/a.js', data: Buffer.from(`${spdx}module.exports = 1;\n`) },
			{ name: 'assets/blob.bin', data: blob },
			{ name: 'manifest.json', data: Buffer.from(JSON.stringify(fixtureManifest('entry-by-entry'))) },
		]);
		const lengths: number[] = [];
		// Node's global TextDecoder is util's; the spy is on the prototype every instance shares.
		expect(globalThis.TextDecoder).toBe(NodeTextDecoder);
		const original = NodeTextDecoder.prototype.decode;
		jest.spyOn(NodeTextDecoder.prototype, 'decode').mockImplementation(function(this: NodeTextDecoder, value?: Parameters<NodeTextDecoder['decode']>[0], options?: Parameters<NodeTextDecoder['decode']>[1]) {
			lengths.push(value ? value.byteLength : 0);
			return original.call(this, value, options);
		});
		const r = await api.repackPlugin(new Uint8Array(input));
		expect(r.status).toBe('ok');
		expect(lengths.length).toBeGreaterThan(0);
		expect(lengths.filter(n => n >= input.length)).toEqual([]);
		expect(lengths.filter(n => n >= blob.length)).toEqual([]);
	});

	test('m2-ac24-u20 plugin code is never evaluated and the manifest cannot pollute Object.prototype (positive control: the trap fires in a vm)', async () => {
		const sandbox: Record<string, unknown> = {};
		expect(() => runInNewContext(trapIndex, sandbox)).toThrow('plugin code ran');
		expect(sandbox.__nstEvaluated).toBe('index');

		const manifest = `{"__proto__": {"nstPolluted": true}, ${JSON.stringify(fixtureManifest('trap')).slice(1)}`;
		const input = ustar([
			{ name: 'index.js', data: Buffer.from(trapIndex) },
			{ name: 'ui/page.html', data: Buffer.from('<script>window.__nstEvaluated = \'html\'</script>\n') },
			{ name: 'manifest.json', data: Buffer.from(manifest) },
		]);
		expectOk(await api.repackPlugin(new Uint8Array(input)));
		await api.scanPlugin(new Uint8Array(input));
		expect((globalThis as { __nstEvaluated?: unknown }).__nstEvaluated).toBeUndefined();
		expect(({} as { nstPolluted?: unknown }).nstPolluted).toBeUndefined();
	});
});
