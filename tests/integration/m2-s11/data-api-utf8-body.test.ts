// M2-AC40 (docs/backlog/M2.md §M2-S11; docs/test-plans/M2-S11.md D10; ADR-0013, L27): the upstream canary and the escaped path.
// The CLI's Data API (upstream ClipperServer, CLI 3.7.1) decodes each chunk of a request body to a string on its own
// (`request.on('data', data => { body += data; })`), so a multi-byte UTF-8 character split across two chunks becomes U+FFFD
// (Finding F1, spike S7). Run against the real pinned CLI with a fresh profile and its own port (no container).
//   - Raw half, the canary (I01, I01b): the 1 MiB non-ASCII bodies sent as raw UTF-8 JSON are stored CHANGED. Deterministic
//     (S7: 0 of 52 intact): if it passes at an unchanged pin, that is a failure to report, never re-run. If it fails at a pin
//     bump, upstream has fixed U28: follow M2-AC40's bump procedure (the architect amends the AC; then QA removes the raw half).
//   - Escaped half, the claim (I04, I04b, I04c): the same bodies sent as ASCII-only JSON (tests/support/asciiJson.ts) are
//     stored unchanged. The two halves send the same value and differ only in the encoding.
//   - I01c (raw empty body) and the harness controls I02 (1 MiB ASCII) and I03 (small non-ASCII, one chunk) are stored
//     unchanged: the harness and the read path don't change a body.
// Each request's bytes are checked before sending, so neither half is vacuous.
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
import { isAsciiOnly, toAsciiJson } from '../../support/asciiJson.ts';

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

type Encoding = 'raw' | 'escaped';
const encode = (encoding: Encoding, value: unknown): string => (encoding === 'raw' ? JSON.stringify(value) : toAsciiJson(value));
const replacementCount = (s: string): number => [...s].filter(c => c === '\ufffd').length;

describe('M2-AC40 the CLI Data API: raw UTF-8 bodies (the upstream canary) and ASCII-only JSON bodies (ADR-0013)', () => {
	let profile = '';
	let port = 0;
	let token = '';
	let server: ChildProcess | undefined;
	let folderId = '';

	// The request body is the exact bytes given (a Buffer), so what the test checked is what is sent.
	const api = async (method: string, path: string, requestBody?: Buffer): Promise<{ status: number; json: Record<string, unknown> }> => {
		const res = await fetch(`http://127.0.0.1:${port}${path}${path.includes('?') ? '&' : '?'}token=${token}`, { method, body: requestBody, headers: requestBody === undefined ? undefined : { 'Content-Type': 'application/json' }, signal: AbortSignal.timeout(60_000) });
		return { status: res.status, json: await res.json() as Record<string, unknown> };
	};

	// POST /notes with the note encoded as asked, then GET it back: the request's bytes, and the body's bytes and sha256 as stored.
	const roundTrip = async (body: string, encoding: Encoding): Promise<{ requestAsciiOnly: boolean; status: number; bytes: number; sha256: string; replacementChars: number }> => {
		const text = encode(encoding, { title: `M2-AC40 ${encoding}`, parent_id: folderId, body });
		const bytes = Buffer.from(text, 'utf8');
		const requestAsciiOnly = bytes.every(b => b < 0x80);
		const created = await api('POST', '/notes', bytes);
		if (created.status !== 200) throw new Error(`POST /notes returned ${created.status}`);
		const read = await api('GET', `/notes/${String(created.json.id)}?fields=body`);
		const stored = String(read.json.body);
		return { requestAsciiOnly, status: read.status, bytes: Buffer.byteLength(stored, 'utf8'), sha256: sha(stored), replacementChars: replacementCount(stored) };
	};

	// The two 1 MiB non-ASCII bodies: about 1 MiB of a 3-byte character only (every chunk boundary not on a multiple of 3 splits
	// one), and M2-AC21's body. Neither holds a U+FFFD of its own, so any in the stored body came from the transfer.
	const checks = `${'✓'.repeat(174_762)}\n${'✓'.repeat(174_762)}`;
	const large = largeBody('0123abcd');
	const intact = (body: string): Record<string, unknown> => ({ status: 200, bytes: Buffer.byteLength(body, 'utf8'), sha256: sha(body), replacementChars: 0 });
	// The raw half's assertion. Its message says what a failure means (Jest's expect takes no message of its own).
	const expectStoredChanged = (r: Awaited<ReturnType<typeof roundTrip>>, originalSha256: string): void => {
		expect({ requestAsciiOnly: r.requestAsciiOnly, status: r.status }).toEqual({ requestAsciiOnly: false, status: 200 });
		if (r.sha256 === originalSha256 || r.replacementChars < 1) {
			throw new Error(`M2-AC40 canary: the raw body was not stored changed with U+FFFD (stored ${JSON.stringify(r)}). At an unchanged pin this is a failure to report (test plan D10), never re-run; at a pin bump upstream may have fixed U28: follow M2-AC40's bump procedure (the architect amends the AC first)`);
		}
	};

	beforeAll(async () => {
		profile = mkdtempSync(join(tmpdir(), 'nst-m2s11-cli-'));
		port = await freePort();
		token = randomBytes(16).toString('hex');
		for (const [key, value] of [['api.token', token], ['api.port', String(port)]]) {
			const r = spawnSync(process.execPath, [cli, '--profile', profile, 'config', key, value], { encoding: 'utf8', timeout: 60_000, killSignal: 'SIGKILL' });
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
		const folder = await api('POST', '/folders', Buffer.from(toAsciiJson({ title: 'M2-AC40 integration' }), 'utf8'));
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

	test('the test bodies hold no U+FFFD and are not ASCII-only (the precondition of both halves)', () => {
		expect([replacementCount(checks), replacementCount(large.body)]).toEqual([0, 0]);
		expect([isAsciiOnly(checks), isAsciiOnly(large.body)]).toEqual([false, false]);
	});

	describe('raw half: the upstream canary (L27, U28)', () => {
		test('about 1 MiB of 3-byte characters sent raw is stored changed: other sha256, at least one U+FFFD (M2-AC40-I01)', async () => {
			expectStoredChanged(await roundTrip(checks, 'raw'), sha(checks));
		});

		test('the 1 MiB non-ASCII body of M2-AC21 sent raw is stored changed: other sha256, at least one U+FFFD (M2-AC40-I01b)', async () => {
			expectStoredChanged(await roundTrip(large.body, 'raw'), large.sha256);
		});

		test('the empty body sent raw is stored unchanged: it can\'t be split (M2-AC40-I01c)', async () => {
			expect(await roundTrip('', 'raw')).toEqual({ requestAsciiOnly: true, ...intact('') });
		});
	});

	describe('escaped half: ASCII-only JSON is stored unchanged (ADR-0013)', () => {
		test('about 1 MiB of 3-byte characters sent as ASCII-only JSON is stored byte for byte (M2-AC40-I04)', async () => {
			expect(await roundTrip(checks, 'escaped')).toEqual({ requestAsciiOnly: true, ...intact(checks) });
		});

		test('the 1 MiB non-ASCII body of M2-AC21 sent as ASCII-only JSON is stored byte for byte (M2-AC40-I04b)', async () => {
			expect(await roundTrip(large.body, 'escaped')).toEqual({ requestAsciiOnly: true, status: 200, bytes: large.bytes, sha256: large.sha256, replacementChars: 0 });
		});

		test('the empty body sent as ASCII-only JSON is stored unchanged (M2-AC40-I04c)', async () => {
			expect(await roundTrip('', 'escaped')).toEqual({ requestAsciiOnly: true, ...intact('') });
		});
	});

	describe('harness controls (raw bodies that can\'t be split)', () => {
		test('a 1 MiB ASCII body round-trips unchanged (M2-S11-I02)', async () => {
			const body = 'abcdefghijklmnopqrstuvwxyz0123456789 '.repeat(29_000).slice(0, MiB);
			expect(await roundTrip(body, 'raw')).toEqual({ requestAsciiOnly: true, ...intact(body), bytes: MiB });
		});

		test('a small non-ASCII body (one chunk) round-trips unchanged (M2-S11-I03)', async () => {
			const body = 'Ünïcödé Δέλτα Привет 日本語 😀 ✓\n'.repeat(100);
			expect(await roundTrip(body, 'raw')).toEqual({ requestAsciiOnly: false, ...intact(body) });
		});
	});
});
