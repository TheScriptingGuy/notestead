// M4-S2 M4-AC22 contract row (docs/test-plans/M4-S2.md; ADR-0003 A10 §3 and its Verification; O17 = A). The REAL pinned CLI under the
// REAL supervisor in this process, a throwaway joplin/server behind `web`, an E2EE account seeded by the M1-S5 device.
//   ac22-01 setup (A10's suggestion, plan §Fixtures F2, Q7): the supervisor (P1, the old master password) serves the seeded note
//           decrypted. Another device changes the master password (upstream's own `updateMasterPassword`) and creates a note. P1's
//           next cycle syncs it; P1 can't decrypt it (e2ee-password) and serves it still encrypted (precondition, REST:
//           encryption_applied 1 while the Data API serves). Then, through MCP:
//             read_note and update_note on that note → HTTP 200, isError, A10 §3's text exactly; the note is unchanged (REST:
//             updated_time and encryption_applied as before). Control: read_note on the seeded note returns its original body
//             in the same run.
//           After a restart on the SAME profile with the new password (P2): read_note on the re-keyed note returns its original
//           title and body (REST: encryption_applied 0).
//           Preconditions are asserted before the criterion, so a RED run shows the setup held.
//   Bounds (run 51624637635 hung 45 min on both runners): P1's cycle after the change FAILS by design (e2ee-password, retried every
//   60 s), and `strategy.requestSync` settles only when a cycle succeeds, so awaiting it never returned. The row now requests the
//   sync without awaiting it and polls for its effect (P1 serving the device's note), and every step has its own bound and name
//   (`step`), so a hang fails in minutes saying where it stopped. Normal run: about 1 min.
import { afterAll, beforeAll, describe, expect, test } from '@jest/globals';
import { randomBytes } from 'node:crypto';
import { join } from 'node:path';
import { createBack, createUser, deviceImage, makeSecret, removeBack, startStack } from '../support/headless.ts';
import type { Back, HeadlessStack, Secret } from '../support/headless.ts';
import { createStack, teardownStack } from '../support/podman.ts';
import type { Stack } from '../support/podman.ts';
import { seedRich, stopSupervisor } from '../m3-s3/support.ts';
import type { Running } from '../m3-s3/support.ts';
import { encryptedText } from '../../support/m4s2Tools.ts';
import { waitFor, withTimeout } from '../../support/poll.ts';
import { bootMcp, json, mcpToken, restGet, text, tool } from './support.ts';
import type { Answer } from './support.ts';
import { changePasswordDevice } from './changePassword.ts';

const minute = 60_000;
// One named, bounded step of ac22-01: a promise that does not settle within `ms` fails the row naming the step.
const step = <T>(name: string, ms: number, promise: Promise<T>): Promise<T> => withTimeout(`ac22-01 step "${name}"`, promise, ms);

describe('M4-S2 M4-AC22 still-encrypted items through MCP (contract, real CLI, in-process supervisor)', () => {
	let stack: Stack | undefined;
	let back: Back | undefined;
	let hs: HeadlessStack;
	const running: { r: Running; secrets: Secret[] }[] = [];
	const logsDir = (): string => join(stack?.logsDir ?? '/tmp', 'm4-s2');

	beforeAll(async () => {
		stack = createStack('m4s2enc', 'm4-s2');
		back = createBack(stack);
		hs = await startStack(stack, back);
		deviceImage();
	}, 60 * minute);

	afterAll(async () => {
		for (const { r, secrets } of running) await stopSupervisor(r, logsDir(), secrets);
		teardownStack(stack);
		removeBack(back);
	}, 5 * minute);

	test('ac22-01 a note still encrypted in the profile: read_note and update_note → A10 §3\'s isError, nothing changed; control: the seeded note reads; after a restart with the new password it reads its original content', async () => {
		const user = await createUser(hs.server);
		const master = makeSecret('e2ee_master_password');
		const newMaster = makeSecret('e2ee_master_password_new');
		const token = mcpToken();
		const secrets = [user.password, master, newMaster, token];
		const seed = seedRich(hs, user, master, 'ac22', logsDir());
		const boot = async (label: string, secret: Secret, profileDir?: string): Promise<Awaited<ReturnType<typeof bootMcp>>> => {
			const list: Running[] = [];
			return bootMcp(hs, { label, user, master: secret, secrets, logsDir: logsDir(), token, ...(profileDir ? { profileDir } : {}) }, list).finally(() => {
				for (const x of list) running.push({ r: x, secrets });
			});
		};

		// bootSupervisor bounds its own wait for `serving` (10 min, named); the outer bound is the same.
		const p1 = await step('boot P1 (old password)', 10 * minute, boot('ac22-p1', master));
		const seededBefore = (await step('REST read of the seeded note on P1', 2 * minute, restGet(p1.r, `/notes/${seed.note.id}?fields=id,encryption_applied`))).body;
		const t = randomBytes(4).toString('hex');
		const changedNote = { title: `M4-S2 after the change ${t}`, body: `Written after the password change ${t}` };
		const added = changePasswordDevice(hs, user, master, newMaster, { folder: `M4-S2 changed folder ${t}`, note: changedNote }, `ac22-${t}`, logsDir());
		// The cycle this requests fails by design (e2ee-password): its promise settles only on a successful cycle, so it is not awaited.
		// Its effect is: the supervisor serves the synced profile again with the device's note still encrypted.
		void p1.r.sup.strategy.requestSync('manual');
		const pre = await waitFor('ac22-01 step "P1 serving the device\'s note after the cycle that synced it (REST)"', async () => {
			const got = await restGet(p1.r, `/notes/${added.id}?fields=id,title,body,encryption_applied,updated_time`);
			return got.status === 200 && got.body.id === added.id ? got.body : undefined;
		}, { timeoutMs: 4 * minute, intervalMs: 1_000 });

		const read = await step('MCP read_note on the encrypted note', 2 * minute, tool(p1, 'read_note', { id: added.id }));
		const update = await step('MCP update_note on the encrypted note', 2 * minute, tool(p1, 'update_note', { id: added.id, title: 'changed through MCP' }));
		const control = await step('MCP read_note on the seeded note (control)', 2 * minute, tool(p1, 'read_note', { id: seed.note.id }));
		const post = (await step('REST read of the encrypted note after the calls', 2 * minute, restGet(p1.r, `/notes/${added.id}?fields=id,encryption_applied,updated_time`))).body;
		await step('shut P1 down', 2 * minute, p1.r.sup.shutdown(0));

		const p2 = await step('boot P2 (new password, same profile)', 10 * minute, boot('ac22-p2', newMaster, p1.r.profileDir));
		const afterRestart = (await step('REST read of the re-keyed note on P2', 2 * minute, restGet(p2.r, `/notes/${added.id}?fields=id,title,body,encryption_applied`))).body;
		const readAfter = await step('MCP read_note on P2', 2 * minute, tool(p2, 'read_note', { id: added.id }));

		// Preconditions (the setup held: a note still encrypted while the Data API serves; the new password decrypts it).
		expect({ seeded: seededBefore.encryption_applied, changedServed: pre.id, changedEncrypted: pre.encryption_applied, restart: { encryption_applied: afterRestart.encryption_applied, title: afterRestart.title, body: afterRestart.body } })
			.toEqual({ seeded: 0, changedServed: added.id, changedEncrypted: 1, restart: { encryption_applied: 0, title: changedNote.title, body: changedNote.body } });
		// The criterion.
		const refused = (a: Answer): Record<string, unknown> => ({ status: a.status, rpcError: a.error ?? null, isError: a.result?.isError, text: text(a) });
		expect({
			read: refused(read),
			update: refused(update),
			unchanged: { encryption_applied: post.encryption_applied, updated_time: post.updated_time },
			control: { isError: control.result?.isError === true, body: json(control).body },
			afterRestart: { isError: readAfter.result?.isError === true, title: json(readAfter).title, body: json(readAfter).body },
		}).toEqual({
			read: { status: 200, rpcError: null, isError: true, text: encryptedText('Note', added.id) },
			update: { status: 200, rpcError: null, isError: true, text: encryptedText('Note', added.id) },
			unchanged: { encryption_applied: 1, updated_time: pre.updated_time },
			control: { isError: false, body: seed.note.body },
			afterRestart: { isError: false, title: changedNote.title, body: changedNote.body },
		});
	// Normal: about 1 min (CI, run 51624637635, to the hang). The cap allows one step to run to its longest bound (10 min) and the
	// rest at normal speed; any single hang therefore fails within it, naming its step.
	}, 15 * minute);
});
