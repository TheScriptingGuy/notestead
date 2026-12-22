// M3-AC14, contract part (docs/backlog/M3.md §M3-S7; docs/test-plans/M3-S7.md; ADR-0005 R-S7 §1, §4, §8): the snapshot and the
// documented restore in the headless image as built (hardened: --read-only, /tmp a tmpfs, a fresh volume at /data), with `zstd` in the
// image (new in M3-S7), the pinned CLI and a throwaway joplin/server at the pin.
//   ac14-c1  Before the supervisor starts (the gated entrypoint), the image's own CLI makes a profile with a database
//            (`config locale en_GB`), and the record {"cliVersion":"3.7.0"} is planted, as the container's user. At ready:
//            exactly one /data/snapshots/profile-3.7.0-<ts>.tar.zst with mode 0600, and the record names the pinned CLI version.
//            The container is stopped; the documented block (packages/headless/README.md `sh restore-snapshot`) runs in a one-off
//            container of the image, the form R-S7 §1 gives: exit 0. Afterwards the record names 3.7.0, the restored
//            database.sqlite has the sha256 of the snapshot's profile/database.sqlite, and exactly one profile.before-restore-* exists.
//   ac14-c2  The leak review on real components (VERIFY addition): the same volume boots again (a real `config --import` and
//            `server start`), then, stopped, gets the record 3.7.0 and a clipper line `Request: GET /notes?token=<marker>` appended to
//            the real log-clipper.txt (the supervisor truncates that file at each CLI start, ADR-0008 2026-12-19, and the snapshot is
//            taken before the first child, so the line is there when tar runs). The image boots once more. In a one-off container,
//            reporting only names and counts (never a value): no member is a top-level profile/log*.txt or under profile/tmp/; the
//            marker's bytes are in no member; the snapshot's mode is 0600; the snapshot's settings.json holds an api.token. Reported,
//            not asserted (R-S7 §7 includes them): the members holding that api.token and the sync password's core.
import { randomBytes } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, test } from '@jest/globals';
import { createBack, createUser, execIn, gateFile, headlessImage, readFullPin, removeBack } from '../support/headless.ts';
import type { Back, Headless, HeadlessStack, User } from '../support/headless.ts';
import { createStack, podman, redact, runId, runLabel, teardownStack, testLabel } from '../support/podman.ts';
import type { Stack } from '../support/podman.ts';
import { removeDir, startGatewayHeadless, startGatewayStack, startStatusWatch, tempDir, waitReady } from '../m3-s6/support.ts';
import { documentedRestore } from '../../support/restoreSnapshotBlock.ts';

const minute = 60_000;
const snapshotOf370 = /^profile-3\.7\.0-\d{8}T\d{6}Z(-\d+)?\.tar\.zst$/;

describe('M3-S7 the profile snapshot and the documented restore in the image (M3-AC14)', () => {
	let stack: Stack | undefined;
	let back: Back | undefined;
	let dir: string | undefined;
	let hs: HeadlessStack;
	let user: User;
	let h: Headless | undefined;
	let watch: string;

	const sh = (script: string, ...args: string[]): string => {
		if (!h) throw new Error('the headless container did not start');
		const r = execIn(h.name, ['sh', '-c', script, 'nst', ...args], { env: { HOME: '/tmp', TMPDIR: '/tmp', LANG: 'C.UTF-8', LC_ALL: 'C.UTF-8' } });
		if (r.code !== 0) throw new Error(`in ${h.name}: \`${script}\` exited ${r.code}: ${redact(r.stderr).slice(-800)}`);
		return r.stdout;
	};
	// A one-off container of the image on the headless volume (the form of R-S7 §1), labelled for cleanup.
	const oneOff = (env: Record<string, string>, script: string, mounts: string[] = []): { code: number | null; stdout: string; stderr: string } => {
		if (!h) throw new Error('no headless container');
		const args = ['run', '--rm', '--label', `${testLabel}=contract`, '--label', `${runLabel}=${runId()}`, '-v', `${h.volume}:/data`, ...mounts.flatMap(m => ['-v', m])];
		for (const [k, v] of Object.entries(env)) args.push('-e', `${k}=${v}`);
		args.push('--entrypoint', 'sh', headlessImage(), '-eu', '-c', script);
		const r = podman(args, { allowFail: true, timeoutMs: 5 * minute });
		return { code: r.code, stdout: r.stdout, stderr: r.stderr };
	};

	beforeAll(async () => {
		headlessImage();
		stack = createStack('m3s7', 'm3-s7');
		back = createBack(stack);
		dir = tempDir();
		hs = await startGatewayStack(stack, back);
		user = await createUser(hs.server);
		watch = startStatusWatch(hs, 's7');
		h = startGatewayHeadless(hs, { label: 's7', gate: true, password: user.password, master: null, gateway: null, env: { JOPLIN_SERVER_URL: 'http://web:8089/joplin-server', JOPLIN_USERNAME: user.email } });
		// Before the supervisor starts: a profile with a database made by the image's own CLI, and the record of an older CLI.
		sh('mkdir -m 700 -p /data/profile && cli=$(find /app -path "*/node_modules/joplin/main.js" | head -1) && node "$cli" --profile /data/profile config locale en_GB >/dev/null');
		sh('printf \'{"cliVersion":"3.7.0"}\\n\' > /data/profile-version.json && chmod 600 /data/profile-version.json && test -f /data/profile/database.sqlite');
		sh(`touch ${gateFile}`);
		await waitReady(watch, h);
	}, 60 * minute);

	afterAll(() => {
		teardownStack(stack);
		removeBack(back);
		removeDir(dir);
	}, 5 * minute);

	test('ac14-c1 in the image: one profile-3.7.0-<ts>.tar.zst (0600) at ready; the documented block restores it in a one-off container; the record names 3.7.0', async () => {
		const hb = h as Headless;
		const names = sh('ls -A /data/snapshots 2>/dev/null || true').split('\n').filter(l => l !== '');
		const snaps = names.filter(n => snapshotOf370.test(n));
		expect({ snapshotsOf370: snaps.length, all: names.length }).toEqual({ snapshotsOf370: 1, all: 1 });
		const snapshot = `/data/snapshots/${snaps[0]}`;
		expect({ mode: sh('stat -c %a "$1"', snapshot).trim(), record: JSON.parse(sh('cat /data/profile-version.json')) as unknown }).toEqual({ mode: '600', record: { cliVersion: readFullPin().cli.version } });
		// zstd is in the image: the snapshot's database, read with the image's own tools.
		const inSnapshot = sh('tar --zstd -xOf "$1" profile/database.sqlite | sha256sum', snapshot).split(' ')[0];
		expect(inSnapshot).toMatch(/^[0-9a-f]{64}$/);

		podman(['stop', '-t', '10', hb.name]);
		const restored = oneOff({ DATA: '/data', SNAPSHOT: snapshot }, documentedRestore());
		expect({ restoreExit: restored.code, stderr: restored.code === 0 ? '' : redact(restored.stderr).slice(-800) }).toEqual({ restoreExit: 0, stderr: '' });
		const after = oneOff({}, 'cat /data/profile-version.json; sha256sum /data/profile/database.sqlite; ls -d /data/profile.before-restore-* | wc -l');
		expect(after.code).toBe(0);
		const [recordLine, shaLine, asideCount] = after.stdout.split('\n');
		expect({ record: JSON.parse(recordLine) as unknown, db: shaLine.split(' ')[0], movedAside: asideCount.trim() }).toEqual({ record: { cliVersion: '3.7.0' }, db: inSnapshot, movedAside: '1' });
	}, 30 * minute);

	test('ac14-c2 leak review: a snapshot of a profile the real image ran holds no log*.txt or tmp/ and no byte of a token planted in log-clipper.txt', async () => {
		const hb = h as Headless;
		const env = { JOPLIN_SERVER_URL: 'http://web:8089/joplin-server', JOPLIN_USERNAME: user.email };
		// The headless and the watcher have fixed addresses: the earlier ones stop first.
		podman(['stop', '-t', '10', watch]);
		const second = startGatewayHeadless(hs, { label: 's7b', volume: hb.volume, password: user.password, master: null, gateway: null, env });
		const watch2 = startStatusWatch(hs, 's7b');
		await waitReady(watch2, second);
		podman(['stop', '-t', '10', second.name]);
		podman(['stop', '-t', '10', watch2]);
		const marker = `nstm3s7clipper${randomBytes(12).toString('hex')}`;
		const planted = oneOff({ NST_MARKER: marker }, 'test -f /data/profile/log-clipper.txt && printf \'%s: Request: GET /notes?token=%s\\n\' "$(date -u +%H:%M:%S)" "$NST_MARKER" >> /data/profile/log-clipper.txt && printf \'{"cliVersion":"3.7.0"}\\n\' > /data/profile-version.json && chmod 600 /data/profile-version.json');
		expect({ clipperThere: planted.code }).toEqual({ clipperThere: 0 });
		const third = startGatewayHeadless(hs, { label: 's7c', volume: hb.volume, password: user.password, master: null, gateway: null, env });
		const watch3 = startStatusWatch(hs, 's7c');
		await waitReady(watch3, third);
		podman(['stop', '-t', '10', third.name]);
		// Only the password's [a-z0-9] core goes into the one-off container, as a read-only file.
		const probe = join(dir as string, 'probe');
		writeFileSync(probe, `${user.password.core}\n`, { mode: 0o444 });
		const markerFile = join(dir as string, 'marker');
		writeFileSync(markerFile, `${marker}\n`, { mode: 0o444 });
		const report = oneOff({}, [
			's=$(ls /data/snapshots/ | grep -E "^profile-3\\.7\\.0-" | sort | tail -1)',
			'echo "mode $(stat -c %a "/data/snapshots/$s")"',
			'mkdir /tmp/x && tar --zstd -xpf "/data/snapshots/$s" -C /tmp/x',
			'echo "excluded $(tar --zstd -tf "/data/snapshots/$s" | grep -cE "^profile/(log[^/]*\\.txt|tmp/.+)$" || true)"',
			'node -e "const s=require(\'/tmp/x/profile/settings.json\'); const t=s[\'api.token\']; if (typeof t===\'string\' && t.length>=16) process.stdout.write(t+\'\\n\')" > /tmp/tokens',
			'echo "settings-token $(wc -l < /tmp/tokens)"',
			'echo "marker-in-tar $(tar --zstd -xOf "/data/snapshots/$s" | grep -acF -f /nst/marker || true)"',
			'cd /tmp/x && find . -type f | sort | while read -r f; do',
			'  if grep -aqF -f /nst/marker "$f"; then echo "marker-in ${f#./}"; fi',
			'  if [ -s /tmp/tokens ] && grep -aqF -f /tmp/tokens "$f"; then echo "token-in ${f#./}"; fi',
			'  if grep -aqF -f /nst/probe "$f"; then echo "password-in ${f#./}"; fi',
			'done',
		].join('\n'), [`${probe}:/nst/probe:ro,Z`, `${markerFile}:/nst/marker:ro,Z`]);
		expect({ code: report.code, stderr: report.code === 0 ? '' : redact(report.stderr).slice(-800) }).toEqual({ code: 0, stderr: '' });
		const out = report.stdout.split('\n').filter(l => l !== '');
		const field = (k: string): string | undefined => out.find(l => l.startsWith(`${k} `))?.slice(k.length + 1);
		// The report, for the test plan's leak review (names and counts only).
		process.stdout.write(`ac14-c2 report:\n${out.map(l => `  ${l}`).join('\n')}\n`);
		expect({ mode: field('mode'), excluded: field('excluded'), settingsToken: field('settings-token'), markerInTar: field('marker-in-tar'), markerIn: out.filter(l => l.startsWith('marker-in ')) }).toEqual({ mode: '600', excluded: '0', settingsToken: '1', markerInTar: '0', markerIn: [] });
	}, 40 * minute);
});
