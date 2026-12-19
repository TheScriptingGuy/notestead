// M3-AC9, the syncVersion refusal (docs/backlog/M3.md §M3-S5; docs/test-plans/M3-S5.md; ADR-0005 §2-§3): the supervisor refuses to
// start (exit code 3, a clear message) when the installed CLI's `syncVersion` differs from `upstream/joplin-version.json`. The real
// supervisor with its real CliRunner and the fixture CLI; the CLI's syncVersion is read from the REAL installed `joplin` package
// (packages/headless: 3); the pin file is a seam (`pinFile`, §Seams) so a fixture pin can differ.
//   pv01 NEG (the AC's): a fixture pin with syncVersion 4 → exit(3) exactly once, runSupervisor returns null, one log line naming
//        syncVersion with both values (3 and 4), no CLI child started, nothing listens on the health port.
//   pv02 control: the same fixture pin with syncVersion 3 (only that field differs) → starts and serves; no exit.
//   pv03 control: no pinFile option → the repository's pin (3) → starts and serves (the default resolves to the real pin).
import { afterEach, beforeEach, describe, expect, jest, test } from '@jest/globals';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { readPin } from '../../support/statusContract.ts';
import { freePort, httpJson, makeEnv } from './support.ts';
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
		const healthPort = await freePort();
		const returned = await env.boot({ refused: true, options: { pinFile: fixturePin(4), healthPort } });
		const said = env.lines.filter(l => /syncVersion/.test(l));
		expect({ returnedNull: returned === null, exits: env.exits, lines: said.length, log: said.length === 1 ? 'one line' : env.lines.slice(-10) })
			.toEqual({ returnedNull: true, exits: [3], lines: 1, log: 'one line' });
		expect({ cli: /\b3\b/.test(said[0]), pin: /\b4\b/.test(said[0]) }).toEqual({ cli: true, pin: true });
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
});
