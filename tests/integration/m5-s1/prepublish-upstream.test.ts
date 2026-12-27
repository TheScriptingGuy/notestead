// M5-S1 rule (a)'s upstream source (docs/test-plans/M5-S1.md; ADR-0006 R-M5-S1 §3; M5.md M5-AC2 "if upstream is unreachable the
// gate fails, never skips rule (a)"). The gate reads the upstream icon hashes through git at the pin; `--upstream-repo` (any git URL
// or a local repository) and `--upstream-commit` override the default source (seam G1). Each row runs the passing npm base (np00),
// so the only reason to fail is the upstream source.
//   up01  NEG an upstream that cannot be reached (an http URL on a closed 127.0.0.1 port: connection refused, no network needed):
//         exit 1, a line saying `upstream unreachable` that names the URL; never exit 0. Bounded: the retries end within the row's
//         timeout.
//   up02  NEG a reachable upstream that lacks the pinned commit: exit 1, the commit named; never exit 0 (rule (a) is not skipped).
//   up03  control: the same tarball with the reachable fake upstream at its commit passes (as np00), so up01/up02 fail only on the
//         upstream source.
import { afterAll, describe, expect, jest, test } from '@jest/globals';
import { createServer } from 'node:net';
import type { AddressInfo } from 'node:net';
import { fakeCommit, fakeUpstream, makeNpmTarball, runGate, scratch, upstreamArgs, verdict } from '../../support/prepublish.ts';

jest.setTimeout(10 * 60_000);

const s = scratch('upstream');
const upstream = fakeUpstream(s);

// A 127.0.0.1 port nothing listens on: bound once by the OS, then released.
const closedPort = async (): Promise<number> => {
	const server = createServer();
	await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
	const { port } = server.address() as AddressInfo;
	await new Promise<void>(resolve => server.close(() => resolve()));
	return port;
};

describe('M5-AC1 (a) R-M5-S1 §3: the gate fails when the upstream icon source cannot be read (integration)', () => {
	afterAll(() => s.cleanup());

	test('up01 NEG an unreachable upstream fails (exit 1, "upstream unreachable", the URL named), never passes', async () => {
		const url = `http://127.0.0.1:${await closedPort()}/laurent22/joplin.git`;
		const g = runGate(['npm', makeNpmTarball(s), '--upstream-repo', url, '--upstream-commit', upstream.commit]);
		const said = g.output.split('\n').filter(l => /upstream unreachable/i.test(l));
		expect({ status: g.status, said: said.length > 0, namesUrl: said.some(l => l.includes(url)), output: g.status === 1 && said.length > 0 ? '' : g.output })
			.toEqual({ status: 1, said: true, namesUrl: true, output: '' });
	});

	test('up02 NEG a reachable upstream without the pinned commit fails (exit 1, the commit named), never passes', () => {
		const missing = fakeCommit('upstream-missing-commit');
		const g = runGate(['npm', makeNpmTarball(s), '--upstream-repo', upstream.dir, '--upstream-commit', missing]);
		expect({ status: g.status, namesCommit: g.output.includes(missing), output: g.status === 1 ? '' : g.output }).toEqual({ status: 1, namesCommit: true, output: '' });
	});

	test('up03 control: the reachable fake upstream at its commit passes', () => {
		const g = runGate(['npm', makeNpmTarball(s), ...upstreamArgs(upstream)]);
		expect({ ...verdict(g), output: g.status === 0 ? '' : g.output }).toEqual({ status: 0, rules: [], output: '' });
	});
});
