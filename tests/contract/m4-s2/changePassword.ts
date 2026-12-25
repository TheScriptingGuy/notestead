// The "other device" that changes the master password, then creates a note, for ac22-01 (tests/fixtures/m4-s2/device-change-password.mjs
// in the M1-S5 device image, as tests/contract/m3-s3/support.ts joinDevice runs device-join.mjs). Passwords travel on stdin, never argv.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { deviceImage, hosts, runLogged, scrub } from '../support/headless.ts';
import type { HeadlessStack, Secret, User } from '../support/headless.ts';
import { containerName, ipOf, repoRoot, runId, runLabel, testLabel } from '../support/podman.ts';

const fixtureDir = join(repoRoot, 'tests', 'fixtures', 'm4-s2');
const deviceHost = hosts.device + 2;

export const changePasswordDevice = (hs: HeadlessStack, user: User, master: Secret, newMaster: Secret, plan: { folder: string; note: { title: string; body: string } }, label: string, logsDir: string): { id: string } => {
	const name = containerName(hs.stack, `chpw-${label}`);
	const secrets = [user.password, master, newMaster];
	const r = runLogged(`m4-s2-change-password-${label}`, 'podman', ['run', '--rm', '-i', '--name', name, '--network', hs.stack.net, '--ip', ipOf(hs.stack, deviceHost),
		'--label', `${testLabel}=contract`, '--label', `${runLabel}=${runId()}`,
		'-v', `${fixtureDir}:/fixture/m4-s2:ro,Z`, '--entrypoint', 'node', deviceImage(), '/fixture/m4-s2/device-change-password.mjs'], {
		input: JSON.stringify({
			syncUrl: `http://${hs.web.ip}:8080/joplin-server`, email: user.email, password: user.password.value,
			masterPassword: master.value, newMasterPassword: newMaster.value, folder: plan.folder, note: plan.note,
		}),
		// It takes about 6 s on a CI runner (run 51624637635); 3 min names a hang here instead of the row's whole budget.
		timeoutMs: 3 * 60_000,
		secrets,
	});
	mkdirSync(logsDir, { recursive: true });
	writeFileSync(join(logsDir, r.log.split('/').pop() ?? 'change-password.log'), scrub(readFileSync(r.log, 'utf8'), secrets));
	const line = r.stdout.split('\n').filter(l => l.startsWith('RESULT ')).pop();
	if (r.code !== 0 || !line) throw new Error(`ac22-01 step "the password-changing device" failed (exit ${r.code}${r.code === null ? ', killed at its 3 min bound' : ''}; log ${r.log}):\n${scrub(`${r.stdout}\n${r.stderr}`, secrets).slice(-2000)}`);
	return { id: (JSON.parse(line.slice('RESULT '.length)) as { note: { id: string } }).note.id };
};
