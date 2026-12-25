// Support for the M4-S5 contract suites (docs/test-plans/M4-S5.md §Fixtures F3-F5). On top of the M4-S2 harness (the real supervisor with MCP in
// this process, the real pinned CLI, a throwaway joplin/server behind `web`) and M3-S8's host "other device" (a CLI profile of the same pinned
// CLI, joined to the account, kept between steps):
//   - deviceAttach: the device makes a note with an attachment through its own CLI commands (`use`, `mknote`, `attach`), syncs it up, and reads
//     the resource id from its own database (so the test knows it before the headless has decrypted anything);
//   - deviceRevisions: the device writes revisions through its own Data API (`POST /revisions`, a documented route of rest_api.md) under a
//     short-lived `server start`, then syncs them up: "revision metadata synced from another device" (M4-AC13), since the CLI's RevisionService
//     runs only in its GUI mode (cli-v3.7.1 app-cli/app/app.ts:452);
//   - corruptBlobOnServer: damages an attachment's blob on the Joplin Server as the user (its own items API), so the headless downloads it
//     but can't decrypt it and it stays pending (ADR-0003 A9 §1): the deterministic way to hold an attachment past CYCLE_QUEUE_TIMEOUT (D4);
//   - cycle (awaited, for cycles expected to succeed) and cycleNoWait (requested, then polled with a named deadline: never awaits a sync).
import { randomBytes } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { registerDataApiToken } from '../../support/dataApiTokens.ts';
import { withTimeout } from '../../support/poll.ts';
import { sessionFor } from '../support/headless.ts';
import type { HeadlessStack, User } from '../support/headless.ts';
import { waitFor } from '../support/podman.ts';
import { direct } from '../support/services.ts';
import { apiGet, freePort } from '../m3-s3/support.ts';
import type { Running } from '../m3-s3/support.ts';
import { decryptHost, pingUp, query, startLiveServer } from '../m3-s8/support.ts';
import type { HostProfile } from '../m3-s8/support.ts';

const minute = 60_000;

// One cycle that must succeed (M3-S8's helper): lastSync moves. Bounded and named, so a hang says where it stopped.
export const cycle = async (r: Running, why: string): Promise<void> => {
	const before = r.sup.strategy.status().lastSync;
	await withTimeout(`the headless cycle (${why})`, r.sup.strategy.requestSync('manual'), 10 * minute);
	const after = r.sup.strategy.status().lastSync;
	if (!after || after === before) throw new Error(`the headless cycle (${why}) did not complete a sync: lastSync ${String(before)} → ${String(after)}; state ${r.sup.strategy.status().state}`);
};

// A cycle requested without awaiting it (strategy rule: never await a sync whose outcome the row is about): polled until its attempt record
// is written and the Data API serves again. Returns the attempt's result.
// The strategy's status as packages/headless/src/syncStrategy.ts has it since M4-S6 (R-S6 §2); ExpectedSupervisor types only its older keys.
interface CycleStatus { state: string; apiUp?: boolean; cycle: number; lastAttempt?: { cycle: number; result: 'ok' | 'failed' } }
const cycleStatus = (r: Running): CycleStatus => r.sup.strategy.status() as unknown as CycleStatus;

export const cycleNoWait = async (r: Running, why: string): Promise<'ok' | 'failed'> => {
	const from = cycleStatus(r).cycle;
	if (typeof from !== 'number') throw new Error('the strategy status has no cycle counter (R-S6 §2)');
	void r.sup.strategy.requestSync('manual').catch(() => undefined);
	return waitFor(`the headless cycle after ${from} (${why}) to finish and serve`, async () => {
		const st = cycleStatus(r);
		// Serving, or degraded and still serving (L30): the Data API answers either way.
		return st.lastAttempt && st.lastAttempt.cycle > from && st.apiUp ? st.lastAttempt.result : undefined;
	}, { timeoutMs: 10 * minute, intervalMs: 250 });
};

export const deviceSync = (dev: HostProfile, step: string): void => {
	dev.sync(step);
	decryptHost(dev);
};

const cliOk = (dev: HostProfile, args: string[], what: string): string => {
	const r = dev.cli(args);
	if (r.code !== 0) throw new Error(`${dev.label}: ${what} exited ${String(r.code)}`);
	return r.output;
};

// The device makes note `noteTitle` in notebook `folderTitle` with `bytes` attached as `fileName`, syncs it up, and returns the ids.
export const deviceAttach = async (dev: HostProfile, folderTitle: string, noteTitle: string, fileName: string, bytes: Buffer): Promise<{ noteId: string; resourceId: string }> => {
	if (!/^[a-z0-9.-]+$/.test(fileName)) throw new Error(`unsafe attachment file name: ${fileName}`);
	const path = join(dev.dir, 'home', fileName);
	writeFileSync(path, bytes, { mode: 0o600 });
	cliOk(dev, ['use', folderTitle], `use ${folderTitle}`);
	cliOk(dev, ['mknote', noteTitle], 'mknote');
	cliOk(dev, ['attach', noteTitle, path], 'attach');
	deviceSync(dev, `attach ${fileName}`);
	const rows = await query(dev.profileDir, 'SELECT id, body FROM notes WHERE title = ? AND is_conflict = 0', [noteTitle]);
	const body = String(rows[0]?.body ?? '');
	const rid = /:\/([0-9a-f]{32})/.exec(body)?.[1];
	if (rows.length !== 1 || !rid) throw new Error(`${dev.label}: the attachment note is not in the device's database as expected (${rows.length} rows)`);
	return { noteId: String(rows[0].id), resourceId: rid };
};

// Revisions written on the device through its own Data API, then synced up. Each `rev` is a POST /revisions body; returns the ids.
export const deviceRevisions = async (dev: HostProfile, revs: Record<string, unknown>[]): Promise<string[]> => {
	const port = await freePort();
	const token = registerDataApiToken(randomBytes(24).toString('hex'), `${dev.label}-device-api`);
	dev.secrets.push({ label: 'device_api_token', core: token, value: token });
	const imported = dev.cli(['config', '--import'], JSON.stringify({ 'api.port': port, 'api.token': token }));
	if (imported.code !== 0) throw new Error(`${dev.label}: config --import (api settings) exited ${String(imported.code)}`);
	const live = startLiveServer(dev);
	const ids: string[] = [];
	try {
		await waitFor(`${dev.label}: the device's Data API on ${port}`, async () => (await pingUp(port) ? true : undefined), { timeoutMs: 2 * minute, intervalMs: 250 });
		for (const rev of revs) {
			const res = await fetch(`http://127.0.0.1:${port}/revisions?token=${encodeURIComponent(token)}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(rev), signal: AbortSignal.timeout(30_000) });
			const body = await res.json() as { id?: string };
			if (res.status !== 200 || !body.id) throw new Error(`${dev.label}: POST /revisions answered ${res.status}`);
			ids.push(body.id);
		}
	} finally {
		await live.stop();
	}
	deviceSync(dev, 'revisions up');
	return ids;
};

// A revision body as upstream's RevisionService would store it: diff-match-patch text diffs and a JSON metadata diff.
export const revisionBody = (noteId: string, word: string, at: number): Record<string, unknown> => ({
	item_type: 1, item_id: noteId, item_updated_time: at, parent_id: '',
	title_diff: '', body_diff: `@@ -0,0 +1,${word.length} @@\n+${word}\n`, metadata_diff: '{"new":{},"deleted":[]}',
});

// D4 (docs/test-plans/M4-S5.md): a blob DELETED on the server is not a pending blob at the pin. The Joplin Server driver's `get` writes the
// 404 answer into the local file, ResourceFetcher marks it downloaded, and DecryptionWorker's `invalidIdentifier` branch ("most likely already
// decrypted") moves it into place and sets encryption_blob_encrypted 0 (upstream:packages/lib/models/Resource.ts:219-232). So the hold ends.
// A blob that is downloaded but can't be decrypted stays pending: here one character inside the first chunk's cipher text is changed on the
// server, the JED header kept, so decryptFile fails its authentication check (not `invalidIdentifier`), the resource keeps
// {encryption_applied 0, encryption_blob_encrypted 1}, and A9 §1's hold runs to its bound. A single damaged item shows only in the CLI log (L30).
export const corruptBlobOnServer = async (hs: HeadlessStack, user: User, rid: string): Promise<{ get: number; put: number; changedAt: number }> => {
	const session = await sessionFor(hs.server, user.email, user.password.value);
	const path = `/api/items/root:/.resource/${rid}:/content`;
	const got = await direct(hs.server, path, { headers: { 'X-API-AUTH': session } });
	const blob = Buffer.from(got.body);
	const marker = blob.indexOf('"ct":"');
	const at = marker < 0 ? -1 : marker + 6 + 8;
	if (got.status !== 200 || !blob.subarray(0, 3).equals(Buffer.from('JED')) || at < 0 || at >= blob.length) {
		return { get: got.status, put: 0, changedAt: -1 };
	}
	blob[at] = blob[at] === 0x41 ? 0x42 : 0x41;
	const put = await direct(hs.server, path, { method: 'PUT', headers: { 'X-API-AUTH': session, 'Content-Type': 'application/octet-stream' }, body: blob });
	return { get: got.status, put: put.status, changedAt: at };
};

export const blobState = (r: Running, rid: string): Promise<{ status: number; encryption_applied: unknown; encryption_blob_encrypted: unknown }> => r.withApi(async api => {
	const res = await apiGet(api, `/resources/${rid}?fields=id,encryption_applied,encryption_blob_encrypted`);
	return { status: res.status, encryption_applied: res.body.encryption_applied, encryption_blob_encrypted: res.body.encryption_blob_encrypted };
});
