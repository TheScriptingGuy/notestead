// H-COI-03 (docs/test-plans/M2-S7.md harness table): the argv an extra `web` container is started with passes the COEP the test
// asks for, and nothing when it asks for none (the image's own default, `credentialless`, must be what runs: M2-AC17 D8).
import { describe, expect, test } from '@jest/globals';
import { extraWebRunArgs } from '../../stack/stack.ts';
import type { StackState } from '../../stack/stack.ts';

const state = { project: 'nst-test', run: 'r1', frontNetwork: 'nst-test-front', images: { web: 'localhost/notestead-web:stack-test' } } as unknown as StackState;
const base = { label: 'abc-1', role: 'web-extra', port: 18080 };

const envValues = (argv: string[]): string[] => argv.flatMap((a, i) => (argv[i - 1] === '-e' ? [a] : []));

describe('extraWebRunArgs', () => {
	test('coi-args-01 coep require-corp adds -e COEP=require-corp', () => {
		const argv = extraWebRunArgs(state, { ...base, coep: 'require-corp' });
		expect(envValues(argv)).toContain('COEP=require-corp');
		expect(argv.indexOf('COEP=require-corp') - 1).toBe(argv.indexOf('-e', argv.indexOf('COEP=require-corp') - 1));
	});

	test('coi-args-02 coep credentialless adds -e COEP=credentialless', () => {
		expect(envValues(extraWebRunArgs(state, { ...base, coep: 'credentialless' }))).toContain('COEP=credentialless');
	});

	test('coi-args-03 NEG: without coep there is no COEP variable at all (the image default applies)', () => {
		const argv = extraWebRunArgs(state, base);
		expect(argv.some(a => a.startsWith('COEP'))).toBe(false);
		expect(envValues(argv)).toEqual(['JOPLIN_SERVER_URL=http://server:22300', 'JOPLIN_SERVER_PUBLIC_URL=https://joplin.example.test']);
	});

	test('coi-args-04 the rest of the argv is unchanged: run, name, network, labels, hardening, the published port, the image last', () => {
		const argv = extraWebRunArgs(state, { ...base, coep: 'require-corp' });
		expect(argv.slice(0, 5)).toEqual(['run', '-d', '--name', 'nst-test-web-extra-abc-1', '--network']);
		expect(argv[5]).toBe('nst-test-front');
		for (const flag of ['--read-only', '--cap-drop', 'no-new-privileges', '127.0.0.1:18080:8080']) expect(argv).toContain(flag);
		expect(argv[argv.length - 1]).toBe('localhost/notestead-web:stack-test');
	});

	test('coi-args-05 coep and a mounted dist together keep both', () => {
		const argv = extraWebRunArgs(state, { ...base, coep: 'require-corp', mountDist: '/tmp/dist' });
		expect(argv).toContain('/tmp/dist:/srv/www:ro');
		expect(envValues(argv)).toContain('COEP=require-corp');
	});

	// M2-S12a (docs/test-plans/M2-S12a.md M2-AC22-01): the serial spec's own container runs the tool on, then is redeployed off.
	test('rpk-args-01 repackager on/off adds -e PLUGIN_REPACKAGER=<value>; without it the variable is absent (the image default, off)', () => {
		expect(envValues(extraWebRunArgs(state, { ...base, repackager: 'on' }))).toContain('PLUGIN_REPACKAGER=on');
		expect(envValues(extraWebRunArgs(state, { ...base, repackager: 'off' }))).toContain('PLUGIN_REPACKAGER=off');
		expect(extraWebRunArgs(state, base).some(a => a.startsWith('PLUGIN_REPACKAGER'))).toBe(false);
		expect(envValues(extraWebRunArgs(state, { ...base, repackager: 'on', coep: 'require-corp' }))).toEqual(expect.arrayContaining(['PLUGIN_REPACKAGER=on', 'COEP=require-corp']));
	});
});
