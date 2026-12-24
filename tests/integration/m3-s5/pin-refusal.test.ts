// M3-AC9, the syncVersion refusal (docs/backlog/M3.md §M3-S5; docs/test-plans/M3-S5.md; ADR-0005 §2-§3): the supervisor refuses to
// start (exit code 3, a clear message) when the installed CLI's `syncVersion` differs from `upstream/joplin-version.json`. The real
// supervisor with its real CliRunner and the fixture CLI; the CLI's syncVersion is read from the REAL installed `joplin` package
// (packages/headless: 3); the pin file is a seam (`pinFile`, §Seams) so a fixture pin can differ.
//   pv01 NEG (the AC's): a fixture pin with syncVersion 4 → exit(3) exactly once, runSupervisor returns null, one log line naming
//        syncVersion with both values (3 and 4), no CLI child started, nothing listens on the health port.
//   pv02 control: the same fixture pin with syncVersion 3 (only that field differs) → starts and serves; no exit.
//   pv03 control: no pinFile option → the repository's pin (3) → starts and serves (the default resolves to the real pin).
//   ADR-0003 A13 §1 (ruling on Q-S5-1): every case the guard can't confirm exits 3 with one line that names syncVersion and says
//   what could not be read and from which path (never file content), after the exit-64 configuration checks and before the health
//   endpoint and any CLI child. The CLI side is steered with the `cliPackageDir` seam and fixture package trees
//   (tests/support/cliPackageFixture.ts); the CLI binary stays the fixture CLI.
//   pv04-* NEG the pin can't be read: missing file; invalid JSON (with a marker that must not be echoed); syncVersion "3", 0, -1,
//          3.5, null, absent → exit 3, one line naming syncVersion and the pin's path, no child, no health port.
//   pv05-* NEG the CLI's value can't be read: no @joplin/lib, no models/Setting.js, no matching line (a marker that must not be
//          echoed), two matching lines → exit 3, one line naming syncVersion and the package's path, no child, no health port.
//   pv06   NEG the CLI's value differs (a fixture package with syncVersion 4, the repository pin 3) → exit 3, the line names 4 and 3.
//   pv07   control: a fixture package with syncVersion 3 → starts and serves (the fixture tree itself is acceptable).
//   pv08   order: a configuration error (no JOPLIN_USERNAME) AND a pin with syncVersion 4 → exit 64 only, no syncVersion line.
import { afterEach, beforeEach, describe, expect, jest, test } from '@jest/globals';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { makeCliPackage, settingJsWith } from '../../support/cliPackageFixture.ts';
import { makeMarker, pinPath, readPin } from '../../support/statusContract.ts';
import { fixturePort } from '../../support/fixturePort.ts';
import { httpJson, makeEnv } from './support.ts';
import type { Env } from './support.ts';

jest.setTimeout(60_000);

describe('M3-AC9 the supervisor refuses a CLI whose syncVersion differs from the pin (integration)', () => {
	let env: Env;

	beforeEach(async () => {
		env = await makeEnv('m3s5-pin');
	});

	afterEach(async () => {
		await env.cleanup();
	});

	const fixturePin = (syncVersion: number): string => {
		const path = join(env.dir, `joplin-version-sync${syncVersion}.json`);
		writeFileSync(path, `${JSON.stringify({ ...readPin(), syncVersion }, null, '\t')}\n`);
		return path;
	};

	test('pv01 NEG: a fixture pin with syncVersion 4 → exit 3 once, a message naming syncVersion 3 and 4, no CLI child, no health endpoint', async () => {
		const healthPort = await fixturePort();
		const pinFile = fixturePin(4);
		const returned = await env.boot({ refused: true, options: { pinFile, healthPort } });
		const said = env.lines.filter(l => /syncVersion/.test(l));
		expect({ returnedNull: returned === null, exits: env.exits, lines: said.length, log: said.length === 1 ? 'one line' : env.lines.slice(-10) })
			.toEqual({ returnedNull: true, exits: [3], lines: 1, log: 'one line' });
		// A13 §1: the line gives both values and the pin file's path.
		expect({ cli: /\b3\b/.test(said[0]), pin: /\b4\b/.test(said[0]), path: said[0].includes(pinFile) }).toEqual({ cli: true, pin: true, path: true });
		expect(env.records('pids.jsonl')).toEqual([]);
		const health = await httpJson(healthPort, '/healthz').then(() => 'answered', (error: Error) => (/ECONNREFUSED/.test(String((error as { code?: string }).code ?? error.message)) ? 'refused' : error.message));
		expect(health).toBe('refused');
	});

	test('pv02 control: the same fixture pin with syncVersion 3 → starts and serves', async () => {
		await env.boot({ options: { pinFile: fixturePin(3) } });
		expect({ state: env.sup().strategy.status().state, exits: env.exits, ping: await env.pingOk() }).toEqual({ state: 'serving', exits: [], ping: true });
	});

	test('pv03 control: no pinFile → the repository pin → starts and serves', async () => {
		await env.boot();
		expect({ state: env.sup().strategy.status().state, exits: env.exits }).toEqual({ state: 'serving', exits: [] });
	});

	// One refusal: exit 3 once, runSupervisor returned null, exactly one syncVersion line that contains `path` and none of `hidden`,
	// no CLI child, nothing on the health port.
	const expectRefusal = async (options: Record<string, unknown>, path: string, hidden: string[] = []): Promise<string> => {
		const healthPort = await fixturePort();
		const returned = await env.boot({ refused: true, options: { ...options, healthPort } });
		const said = env.lines.filter(l => /syncVersion/.test(l));
		expect({ returnedNull: returned === null, exits: env.exits, lines: said.length, log: said.length === 1 ? 'one line' : env.lines.slice(-10) })
			.toEqual({ returnedNull: true, exits: [3], lines: 1, log: 'one line' });
		expect({ namesPath: said[0].includes(path), echoed: hidden.filter(x => env.lines.some(l => l.includes(x))) }).toEqual({ namesPath: true, echoed: [] });
		expect(env.records('pids.jsonl')).toEqual([]);
		const health = await httpJson(healthPort, '/healthz').then(() => 'answered', (error: Error) => (/ECONNREFUSED/.test(String((error as { code?: string }).code ?? error.message)) ? 'refused' : error.message));
		expect(health).toBe('refused');
		return said[0];
	};

	const pinText = (text: string): string => {
		const path = join(env.dir, 'joplin-version-fixture.json');
		writeFileSync(path, text);
		return path;
	};
	const pinWith = (syncVersion: unknown): string => {
		const pin: Record<string, unknown> = { ...readPin(), syncVersion };
		if (syncVersion === 'absent') delete pin.syncVersion;
		return pinText(`${JSON.stringify(pin, null, '\t')}\n`);
	};

	test('pv04-missing NEG: the pin file does not exist → exit 3, one line naming syncVersion and its path', async () => {
		const path = join(env.dir, 'no-such-joplin-version.json');
		await expectRefusal({ pinFile: path }, path);
	});

	test('pv04-json NEG: the pin file is not JSON → exit 3, one line naming its path; its content is not echoed', async () => {
		const marker = makeMarker('pin').text;
		const path = pinText(`{ "syncVersion": 3, "${marker}": `);
		await expectRefusal({ pinFile: path }, path, [marker]);
	});

	test.each([['"3"', '3'], ['0', 0], ['-1', -1], ['3.5', 3.5], ['null', null], ['absent', 'absent']])('pv04-%s NEG: the pin\'s syncVersion is %s, not a positive integer → exit 3, one line naming the pin\'s path', async (_label, value) => {
		const path = pinWith(value);
		await expectRefusal({ pinFile: path }, path);
	});

	test.each([
		['no-lib', { lib: false }],
		['no-setting-js', { settingJs: null }],
		['no-line', { settingJs: 'marker' }],
		['two-lines', { settingJs: settingJsWith(['    syncVersion: 3,', '    syncVersion: 3,']) }],
	])('pv05-%s NEG: the CLI\'s syncVersion can\'t be read → exit 3, one line naming the package\'s path', async (_label, opts) => {
		const marker = makeMarker('setting').text;
		const tree = opts as { lib?: boolean; settingJs?: string | null };
		const pkg = makeCliPackage(join(env.dir, 'cli'), tree.settingJs === 'marker' ? { settingJs: settingJsWith([`    // ${marker}`, '    syncVersionMoved: 3,']) } : tree);
		await expectRefusal({ cliPackageDir: pkg.dir }, pkg.dir, [marker]);
	});

	test('pv06 NEG: the CLI\'s syncVersion (a fixture package: 4) differs from the repository pin (3) → exit 3, the line names 4 and 3', async () => {
		const pkg = makeCliPackage(join(env.dir, 'cli'), { settingJs: settingJsWith(['    syncVersion: 4,']) });
		// A mismatch line gives both values and the pin file's path (A13 §1).
		const line = await expectRefusal({ cliPackageDir: pkg.dir }, pinPath());
		expect({ cli: /\b4\b/.test(line), pin: /\b3\b/.test(line) }).toEqual({ cli: true, pin: true });
	});

	test('pv07 control: a fixture package with syncVersion 3 → starts and serves', async () => {
		const pkg = makeCliPackage(join(env.dir, 'cli'), { settingJs: settingJsWith(['    syncVersion: 3,']) });
		await env.boot({ options: { cliPackageDir: pkg.dir } });
		expect({ state: env.sup().strategy.status().state, exits: env.exits }).toEqual({ state: 'serving', exits: [] });
	});

	test('pv08 order: a configuration error and a syncVersion-4 pin → exit 64 only (the configuration checks come first), no syncVersion line', async () => {
		const healthPort = await fixturePort();
		const returned = await env.boot({ refused: true, env: { JOPLIN_USERNAME: '' }, options: { pinFile: pinWith(4), healthPort } });
		expect({ returnedNull: returned === null, exits: env.exits, syncVersionLines: env.lines.filter(l => /syncVersion/.test(l)), configLine: env.lines.some(l => /configuration error/.test(l)) })
			.toEqual({ returnedNull: true, exits: [64], syncVersionLines: [], configLine: true });
		expect(env.records('pids.jsonl')).toEqual([]);
	});
});
