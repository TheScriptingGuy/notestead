// M2-S11 finding F1 (docs/test-plans/M2-S11.md, "Finding F1"): the CLI's Data API (upstream ClipperServer, CLI 3.7.1) decodes each
// chunk of a request body to a string on its own (`request.on('data', data => { body += data; })`), so a multi-byte UTF-8 character
// split across two chunks becomes U+FFFD replacement characters. A large non-ASCII note body sent with POST /notes is then stored
// changed. Run against the real pinned CLI with a fresh profile and its own port (no container).
// M2-S11-I01 is RED until the defect is fixed (upstream, or a patches/ entry). I02 and I03 are its controls: the same size in ASCII,
// and a small non-ASCII body, round-trip unchanged, so the harness and the read path are not what changes the body.
// Detection is not timing-dependent in practice: a body of 3-byte characters only is cut mid-character by every chunk boundary
// that is not a multiple of 3 bytes into the body; 1 MiB arrives in many chunks, so the chance that none splits one is negligible.
import { afterAll, beforeAll, describe, expect, jest, test } from '@jest/globals';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { waitFor } from '../../support/poll.ts';
import { findRepoRoot } from '../../support/repoRoot.ts';
import { largeBody, MiB } from '../../e2e/support/noteBodies.ts';

jest.setTimeout(120_000);

const cli = join(findRepoRoot(), 'packages', 'headless', 'node_modules', 'joplin', 'main.js');
const sha = (s: string): string => createHash('sha256').update(s, 'utf8').digest('hex');

const freePort = (): Promise<number> => new Promise((resolve, reject) => {
	const srv = createServer();
	srv.once('error', reject);
	srv.listen(0, '127.0.0.1', () => {
		const address = srv.address();
		srv.close(() => (typeof address === 'object' && address ? resolve(address.port) : reject(new Error('no port'))));
	});
});

describe('M2-S11 the CLI Data API stores a large non-ASCII note body unchanged', () => {
	let profile = '';
	let port = 0;
	let token = '';
	let server: ChildProcess | undefined;
	let folderId = '';

	const api = async (method: string, path: string, body?: unknown): Promise<{ status: number; json: Record<string, unknown> }> => {
		const res = await fetch(`http://127.0.0.1:${port}${path}${path.includes('?') ? '&' : '?'}token=${token}`, { method, body: body === undefined ? undefined : JSON.stringify(body), headers: body === undefined ? undefined : { 'Content-Type': 'application/json' }, signal: AbortSignal.timeout(60_000) });
		return { status: res.status, json: await res.json() as Record<string, unknown> };
	};

	// POST /notes, then GET it back: the body's bytes and sha256 as stored.
	const roundTrip = async (body: string): Promise<{ status: number; bytes: number; sha256: string; replacementChars: number }> => {
		const created = await api('POST', '/notes', { title: 'M2-S11 integration', parent_id: folderId, body });
		if (created.status !== 200) throw new Error(`POST /notes returned ${created.status}`);
		const read = await api('GET', `/notes/${String(created.json.id)}?fields=body`);
		const stored = String(read.json.body);
		return { status: read.status, bytes: Buffer.byteLength(stored, 'utf8'), sha256: sha(stored), replacementChars: [...stored].filter(c => c === '�').length };
	};

	beforeAll(async () => {
		profile = mkdtempSync(join(tmpdir(), 'nst-m2s11-cli-'));
		port = await freePort();
		token = randomBytes(16).toString('hex');
		for (const [key, value] of [['api.token', token], ['api.port', String(port)]]) {
			const r = spawnSync(process.execPath, [cli, '--profile', profile, 'config', key, value], { encoding: 'utf8', timeout: 60_000 });
			if (r.status !== 0) throw new Error(`joplin config ${key} exited ${r.status}`);
		}
		// its output is not kept: the request lines carry the token
		server = spawn(process.execPath, [cli, '--profile', profile, 'server', 'start'], { stdio: 'ignore' });
		await waitFor('the CLI Data API to answer /ping', async () => {
			try {
				const res = await fetch(`http://127.0.0.1:${port}/ping`, { signal: AbortSignal.timeout(2_000) });
				return (await res.text()) === 'JoplinClipperServer' ? true : undefined;
			} catch {
				return undefined;
			}
		}, { timeoutMs: 60_000, intervalMs: 250 });
		const folder = await api('POST', '/folders', { title: 'M2-S11 integration' });
		folderId = String(folder.json.id);
	});

	afterAll(async () => {
		if (server && server.exitCode === null) {
			const exited = new Promise(resolve => server?.once('exit', resolve));
			server.kill('SIGTERM');
			await exited;
		}
		if (profile) rmSync(profile, { recursive: true, force: true });
	});

	test('stores an about 1 MiB body of 3-byte characters byte for byte (M2-S11-I01; RED: upstream ClipperServer decodes per chunk)', async () => {
		const body = `${'✓'.repeat(174_762)}\n${'✓'.repeat(174_762)}`;
		expect(await roundTrip(body)).toEqual({ status: 200, bytes: Buffer.byteLength(body, 'utf8'), sha256: sha(body), replacementChars: 0 });
	});

	test('stores M2-AC21\'s 1 MiB non-ASCII body byte for byte (M2-S11-I01b; RED, same cause)', async () => {
		const large = largeBody('0123abcd');
		expect(await roundTrip(large.body)).toEqual({ status: 200, bytes: large.bytes, sha256: large.sha256, replacementChars: 0 });
	});

	test('control: a 1 MiB ASCII body round-trips unchanged (M2-S11-I02)', async () => {
		const body = 'abcdefghijklmnopqrstuvwxyz0123456789 '.repeat(29_000).slice(0, MiB);
		expect(await roundTrip(body)).toEqual({ status: 200, bytes: MiB, sha256: sha(body), replacementChars: 0 });
	});

	test('control: a small non-ASCII body (one chunk) round-trips unchanged (M2-S11-I03)', async () => {
		const body = 'Ünïcödé Δέλτα Привет 日本語 😀 ✓\n'.repeat(100);
		expect(await roundTrip(body)).toEqual({ status: 200, bytes: Buffer.byteLength(body, 'utf8'), sha256: sha(body), replacementChars: 0 });
	});
});
