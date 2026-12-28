// M5-AC12 image tags and the D7 bump check, plus the dev-version refusal (docs/test-plans/M5-S3.md tg rows; M5.md M5-AC12; ADR-0006
// "Image tags" and "Bump rule (D7)"; channels.md §6; M5-S1 lead follow-up M1). Seam R3:
//   corepack yarn release:tags --version <V> [--previous-version <P> --previous-minor <M>] [--pin <joplin-version.json>]
//   stdout, exit 0: one JSON object {"version": V, "prerelease": bool, "imageTags": [...], "npmDistTag": "latest" | "next"}.
//   exit 1: a D7 finding, a line `M5-AC12 (bump): …` naming the previous and the pinned Joplin minor and the bump needed.
//   exit 64: a wrong call, including a version that is not X.Y.Z or X.Y.Z-rc.N (so 0.0.0-dev.<sha> is refused) and
//   --previous-version without --previous-minor.
// The pinned minor is read from upstream/joplin-version.json (`minor`), or from --pin (tg06 proves it is read, not a constant).
// Tags are compared as sets. "Previous" is the previous stable release and its io.github.thescriptingguy.notestead.joplin.minor label.
//   tg01 0.3.1 (prev 0.3.0, 3.7) → 0.3.1, 0.3.1-joplin3.7, 0.3, joplin3.7, latest; npm latest.     (AC12 positive)
//   tg02 1.2.0 (prev 1.1.0, 3.7) → also 1 (the X tag from 1.0 on).                                   (AC12 positive)
//   tg03 the first release 0.1.0 (no previous) → 0.1.0, 0.1.0-joplin3.7, 0.1, joplin3.7, latest.
//   tg04 0.4.0 after 0.3.1 with 3.6 → 3.7 (MINOR while 0.x) passes.   tg05 2.0.0 after 1.4.2 with 3.6 → 3.7 (MAJOR from 1.0) passes.
//   tg06 --pin with minor 3.8 → 0.3.1-joplin3.8 and joplin3.8 (the minor comes from the pin).
//   tg-n1 NEG 0.1.0-rc.1 → only 0.1.0-rc.1, prerelease, npm next.                                     (AC12 NEG)
//   tg-n2 NEG 0.3.1 after 0.3.0 with 3.6 → 3.7: PATCH where MINOR is needed, exit 1.                   (AC12 NEG)
//   tg-n3 NEG 1.0.1 after 1.0.0 with a minor change: exit 1.  tg-n4 NEG 1.1.0 after 1.0.0 with a minor change: exit 1 (MAJOR needed).
//   tg-n5 NEG 0.3.2-rc.1 after 0.3.1 with 3.6 → 3.7: an rc is judged by its X.Y.Z, exit 1.
//   tg-n6 NEG 0.0.0-dev.abc1234 exit 64 (M1).  tg-n7 NEG v0.3.1 exit 64.  tg-n8 NEG 0.3.1 after 0.3.1 (not newer) exit 1.
//   tg-n9 NEG --previous-version without --previous-minor exit 64.
import { afterAll, describe, expect, test } from '@jest/globals';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { repo, runRelease, shown } from '../../support/releaseCli.ts';

const pin = JSON.parse(readFileSync(join(repo, 'upstream', 'joplin-version.json'), 'utf8')) as { minor: string };
const scratch = mkdtempSync(join(tmpdir(), 'nst-m5s3-tags-'));

interface Tags { version: string; prerelease: boolean; imageTags: string[]; npmDistTag: string }
const tags = (args: string[]): Tags => {
	const r = runRelease('release:tags', 'M5-AC12', args);
	expect(shown(r, 0)).toEqual({ status: 0 });
	const t = JSON.parse(r.stdout.trim().split('\n').filter(l => l.startsWith('{')).pop() ?? 'null') as Tags;
	return { ...t, imageTags: [...t.imageTags].sort() };
};
const sorted = (xs: string[]): string[] => [...xs].sort();
const bump = (args: string[]): { status: number | null; line: string } => {
	const r = runRelease('release:tags', 'M5-AC12', args);
	return { status: r.status, line: r.output.split('\n').find(l => l.startsWith('M5-AC12 (bump):')) ?? `(no M5-AC12 (bump) line) ${r.output.slice(-1500)}` };
};

describe('M5-AC12 release:tags', () => {
	afterAll(() => rmSync(scratch, { recursive: true, force: true }));
	test('the fixture pin is 3.7, as the AC is written', () => {
		expect(pin.minor).toBe('3.7');
	});

	test('tg01 0.3.1 after 0.3.0 on 3.7', () => {
		expect(tags(['--version', '0.3.1', '--previous-version', '0.3.0', '--previous-minor', '3.7'])).toEqual({ version: '0.3.1', prerelease: false, imageTags: sorted(['0.3.1', '0.3.1-joplin3.7', '0.3', 'joplin3.7', 'latest']), npmDistTag: 'latest' });
	});
	test('tg02 1.2.0 after 1.1.0 also gets 1', () => {
		expect(tags(['--version', '1.2.0', '--previous-version', '1.1.0', '--previous-minor', '3.7'])).toEqual({ version: '1.2.0', prerelease: false, imageTags: sorted(['1.2.0', '1.2.0-joplin3.7', '1.2', '1', 'joplin3.7', 'latest']), npmDistTag: 'latest' });
	});
	test('tg03 the first release has no previous one', () => {
		expect(tags(['--version', '0.1.0'])).toEqual({ version: '0.1.0', prerelease: false, imageTags: sorted(['0.1.0', '0.1.0-joplin3.7', '0.1', 'joplin3.7', 'latest']), npmDistTag: 'latest' });
	});
	test('tg04 0.4.0 after 0.3.1 with 3.6 → 3.7: MINOR while 0.x', () => {
		expect(tags(['--version', '0.4.0', '--previous-version', '0.3.1', '--previous-minor', '3.6']).imageTags).toEqual(sorted(['0.4.0', '0.4.0-joplin3.7', '0.4', 'joplin3.7', 'latest']));
	});
	test('tg05 2.0.0 after 1.4.2 with 3.6 → 3.7: MAJOR from 1.0', () => {
		expect(tags(['--version', '2.0.0', '--previous-version', '1.4.2', '--previous-minor', '3.6']).imageTags).toEqual(sorted(['2.0.0', '2.0.0-joplin3.7', '2.0', '2', 'joplin3.7', 'latest']));
	});
	test('tg06 the Joplin minor comes from the pin', () => {
		const p = JSON.parse(readFileSync(join(repo, 'upstream', 'joplin-version.json'), 'utf8')) as Record<string, unknown>;
		const file = join(scratch, 'joplin-version-3.8.json');
		writeFileSync(file, JSON.stringify({ ...p, minor: '3.8' }));
		expect(tags(['--version', '0.5.0', '--previous-version', '0.4.0', '--previous-minor', '3.7', '--pin', file]).imageTags).toEqual(sorted(['0.5.0', '0.5.0-joplin3.8', '0.5', 'joplin3.8', 'latest']));
	});

	test('tg-n1 NEG an rc gets only its exact tag and npm next', () => {
		expect(tags(['--version', '0.1.0-rc.1'])).toEqual({ version: '0.1.0-rc.1', prerelease: true, imageTags: ['0.1.0-rc.1'], npmDistTag: 'next' });
	});
	test('tg-n2 NEG a PATCH bump across a Joplin minor change while 0.x', () => {
		const r = bump(['--version', '0.3.1', '--previous-version', '0.3.0', '--previous-minor', '3.6']);
		expect(r.status).toBe(1);
		for (const s of ['3.6', '3.7', 'MINOR']) expect({ names: s, line: r.line, ok: r.line.includes(s) }).toMatchObject({ ok: true });
	});
	test.each([
		['tg-n3', '1.0.1', '1.0.0'],
		['tg-n4', '1.1.0', '1.0.0'],
	])('%s NEG %s after %s across a Joplin minor change from 1.0 needs MAJOR', (_id, version, previous) => {
		const r = bump(['--version', version, '--previous-version', previous, '--previous-minor', '3.6']);
		expect(r.status).toBe(1);
		for (const s of ['3.6', '3.7', 'MAJOR']) expect({ names: s, line: r.line, ok: r.line.includes(s) }).toMatchObject({ ok: true });
	});
	test('tg-n5 NEG an rc is judged by its X.Y.Z', () => {
		expect(bump(['--version', '0.3.2-rc.1', '--previous-version', '0.3.1', '--previous-minor', '3.6']).status).toBe(1);
	});
	test.each([
		['tg-n6', '0.0.0-dev.abc1234'],
		['tg-n7', 'v0.3.1'],
	])('%s NEG %s is not a release version: exit 64', (_id, version) => {
		const r = runRelease('release:tags', 'M5-AC12', ['--version', version]);
		expect(shown(r, 64)).toEqual({ status: 64 });
		expect({ names: version, ok: r.output.includes(version) }).toEqual({ names: version, ok: true });
	});
	test('tg-n8 NEG a version that is not newer than the previous release', () => {
		expect(bump(['--version', '0.3.1', '--previous-version', '0.3.1', '--previous-minor', '3.7']).status).toBe(1);
	});
	test('tg-n9 NEG --previous-version without --previous-minor', () => {
		expect(shown(runRelease('release:tags', 'M5-AC12', ['--version', '0.3.1', '--previous-version', '0.3.0']), 64)).toEqual({ status: 64 });
	});
});
