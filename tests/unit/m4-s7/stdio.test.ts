// M4-S7 over stdio (docs/test-plans/M4-S7.md): the bin of packages/mcp, spawned against the stub Data API (tests/unit/m4-s2/support.ts),
// which stands for desktop Joplin or the Notestead gateway (R-S1b §6).
//   st01 the sanitizer applies on stdio too (ADR-0008: "every body written through MCP"): create_note with a file: image → isError naming
//        the target; the stub saw no request at all. st01-neg: a safe body (resource image + https link) is created, its body by PUT.
//   fs01 F-S2-1 / M4-AC24 (R-S7 §2): the gateway answers the fallback create_note's PUT /notes/:id with its 503 (`{"error":"The gateway is
//        busy …; retry in 5 s"}`) after POST /notes made the note. The result is exactly `Note <id> was created with its title, but its
//        body was not saved: <gateway text>. Call update_note with id <id> to set the body.`; the note is kept (no DELETE).
//   fs02 control of fs01: the same 503 on the POST itself (nothing made) is still the R-S2 §5 text, exactly, with " Nothing was changed.";
//        no note exists.
//   fs03 M4-AC24: manage_tags adds an existing tag, then the gateway answers 503 when the next tag is created: one tag is attached
//        (precondition); the result is exactly `Tags fs03a were changed on note <id>; fs03b were not: <gateway text>. Call manage_tags
//        again for the rest.`
//   sc01 R-S7 §5: NOTESTEAD_ALLOW_REMOTE_LINKS (seam Z9: StdioConfig.allowRemoteLinks) takes A14 §2's flag values; anything else is a
//        StdioConfigError naming the variable, never the value, and the bin exits 64 with one stderr line.
//   st02 R-S7 §5: an https image over stdio is refused with the flag unset and accepted with NOTESTEAD_ALLOW_REMOTE_LINKS=true. NEG:
//        MCP_ALLOW_REMOTE_LINKS=true alone has no effect on stdio (still refused).
import { afterEach, describe, expect, jest, test } from '@jest/globals';
import { join } from 'node:path';
import { refusalText } from '../../support/m4s2Tools.ts';
import { startStub } from '../m4-s2/support.ts';
import type { Stub } from '../m4-s2/support.ts';
import { exitOf, repo, stdioCall, stdioSession, stdioTexts } from './support.ts';

jest.setTimeout(120_000);

const folder = 'f0000000000000000000000000000077';
const note = 'a0000000000000000000000000000077';
const busy = 'The gateway is busy with other large requests; retry in 5 s';
const busyAnswer = { status: 503, body: JSON.stringify({ error: busy }), headers: { 'Retry-After': '5' } };

describe('M4-S7 over stdio: the sanitizer and F-S2-1 (unit, the bin against the stub)', () => {
	let stub: Stub | undefined;
	afterEach(async () => {
		await stub?.close();
		stub = undefined;
	});
	const seed = (s: Stub): void => {
		s.folders.set(folder, { id: folder, title: 'st notebook', parent_id: '', encryption_applied: 0 });
		s.notes.set(note, { id: note, title: 'st note', body: 'st body', parent_id: folder, encryption_applied: 0 });
	};

	test('st01 a file: image body → isError naming the target; the stub saw no request', async () => {
		stub = await startStub({ upstream: 'up' });
		seed(stub);
		const [a] = await stdioSession(stub, [stdioCall('create_note', { title: 'st01', body: '![](file:///etc/st01)', notebook_id: folder })]);
		expect({ isError: a?.result?.isError === true, names: stdioTexts(a).includes('/etc/st01'), requests: stub.requests.map(r => `${r.method} ${r.path}`) })
			.toEqual({ isError: true, names: true, requests: [] });
	});

	test('st01-neg a safe body (resource image, https link) is created; its body goes by PUT', async () => {
		stub = await startStub({ upstream: 'up' });
		seed(stub);
		const body = '![x](:/0123456789abcdef0123456789abcdef) from [the site](https://example.com/st01)';
		const [a] = await stdioSession(stub, [stdioCall('create_note', { title: 'st01 neg', body, notebook_id: folder })]);
		const put = stub.requests.find(r => r.method === 'PUT' && r.path.startsWith('/notes/'));
		expect({ isError: a?.result?.isError === true, putBody: (put?.json as { body?: unknown } | undefined)?.body }).toEqual({ isError: false, putBody: body });
	});

	test('fs01 F-S2-1 / M4-AC24 a 503 on the PUT after POST /notes made the note: R-S7 §2\'s exact text; the note is kept', async () => {
		stub = await startStub({ upstream: 'up', restAnswerFor: r => (r.method === 'PUT' && r.path.startsWith('/notes/') ? busyAnswer : undefined) });
		seed(stub);
		const [a] = await stdioSession(stub, [stdioCall('create_note', { title: 'fs01 half-made', body: 'fs01 body', notebook_id: folder })]);
		const made = [...stub.notes.values()].filter(n => n.title === 'fs01 half-made');
		const id = String(made[0]?.id);
		// Precondition: the POST made exactly one note (the case F-S2-1 is about), and the PUT was answered 503.
		expect({ made: made.length, put: stub.requests.some(r => r.method === 'PUT' && r.path === `/notes/${id}`) }).toEqual({ made: 1, put: true });
		expect({ isError: a?.result?.isError === true, text: stdioTexts(a), kept: made[0]?.deleted_time === undefined, deletes: stub.requests.filter(r => r.method === 'DELETE').length })
			.toEqual({ isError: true, text: `Note ${id} was created with its title, but its body was not saved: ${busy}. Call update_note with id ${id} to set the body.`, kept: true, deletes: 0 });
	});

	test('fs02 control: a 503 on the POST itself (nothing made) is exactly the gateway text plus " Nothing was changed."; no note exists', async () => {
		stub = await startStub({ upstream: 'up', restAnswerFor: r => (r.method === 'POST' && r.path === '/notes' ? busyAnswer : undefined) });
		seed(stub);
		const [a] = await stdioSession(stub, [stdioCall('create_note', { title: 'fs02 never made', body: 'fs02 body', notebook_id: folder })]);
		expect({ isError: a?.result?.isError === true, text: stdioTexts(a), made: [...stub.notes.values()].filter(n => n.title === 'fs02 never made').length })
			.toEqual({ isError: true, text: refusalText(busy), made: 0 });
	});

	test('fs03 M4-AC24 manage_tags: one tag attached, then a 503 creating the next: R-S7 §2\'s exact text naming both sides', async () => {
		const tagA = 'b0000000000000000000000000000077';
		stub = await startStub({ upstream: 'up', restAnswerFor: r => (r.method === 'POST' && r.path === '/tags' ? busyAnswer : undefined) });
		seed(stub);
		stub.tags.set(tagA, { id: tagA, title: 'fs03a' });
		const [a] = await stdioSession(stub, [stdioCall('manage_tags', { note_id: note, add: ['fs03a', 'fs03b'] })]);
		// Precondition: the first tag really was attached before the 503.
		expect(stub.tagNotes.get(tagA)?.has(note)).toBe(true);
		expect({ isError: a?.result?.isError === true, text: stdioTexts(a) })
			.toEqual({ isError: true, text: `Tags fs03a were changed on note ${note}; fs03b were not: ${busy}. Call manage_tags again for the rest.` });
	});

	test('fs04 (VERIFY, follow-up (a); R-S7 §6) manage_tags: the new tag was created, then the gateway answers 503 attaching it → the "created but not added" text', async () => {
		stub = await startStub({ upstream: 'up', restAnswerFor: r => (r.method === 'POST' && /^\/tags\/[0-9a-f]{32}\/notes$/.test(r.path) ? busyAnswer : undefined) });
		seed(stub);
		const [a] = await stdioSession(stub, [stdioCall('manage_tags', { note_id: note, add: ['fs04new'] })]);
		expect([...stub.tags.values()].filter(t => t.title === 'fs04new').length).toBe(1);
		expect({ isError: a?.result?.isError === true, text: stdioTexts(a) })
			.toEqual({ isError: true, text: `Tag fs04new was created but not added to note ${note}; no other tags were changed: ${busy}. Call manage_tags again for the rest.` });
	});

	test('sc01 NOTESTEAD_ALLOW_REMOTE_LINKS: unset, empty, false → off; true → on; anything else refused naming it (and the bin exits 64)', async () => {
		const mod = await import(join(repo, 'packages', 'mcp', 'src', 'stdioConfig.ts')) as { loadStdioConfig: (env: NodeJS.ProcessEnv) => Record<string, unknown> };
		const env = { NOTESTEAD_DATA_API_URL: 'http://127.0.0.1:41184', NOTESTEAD_DATA_API_TOKEN: 'a1b2c3d4e5f60718293a4b5c6d7e8f90' };
		const accepted = [undefined, '', 'false', 'true'].map(raw => ({ raw: raw ?? '(unset)', value: mod.loadStdioConfig({ ...env, ...(raw === undefined ? {} : { NOTESTEAD_ALLOW_REMOTE_LINKS: raw }) }).allowRemoteLinks }));
		const refused = ['True', '1', 'yes', 'nstbadvalue'].map(raw => {
			try {
				mod.loadStdioConfig({ ...env, NOTESTEAD_ALLOW_REMOTE_LINKS: raw });
				return { raw, refused: false };
			} catch (error) {
				const message = error instanceof Error ? error.message : String(error);
				return { raw, refused: true, names: message.includes('NOTESTEAD_ALLOW_REMOTE_LINKS'), echoes: message.includes('nstbadvalue') };
			}
		});
		const exit = await exitOf({ ...env, NOTESTEAD_ALLOW_REMOTE_LINKS: 'nstbadvalue' });
		expect({ accepted, refused, exit: { code: exit.code, names: exit.stderr.includes('NOTESTEAD_ALLOW_REMOTE_LINKS'), echoes: exit.stderr.includes('nstbadvalue') } }).toEqual({
			accepted: [{ raw: '(unset)', value: false }, { raw: '', value: false }, { raw: 'false', value: false }, { raw: 'true', value: true }],
			refused: ['True', '1', 'yes', 'nstbadvalue'].map(raw => ({ raw, refused: true, names: true, echoes: false })),
			exit: { code: 64, names: true, echoes: false },
		});
	});

	test('st02 an https image over stdio: refused unset, accepted with NOTESTEAD_ALLOW_REMOTE_LINKS=true; NEG MCP_ALLOW_REMOTE_LINKS=true alone is ignored', async () => {
		const body = '![](https://img.example/st02.png)';
		const out: Record<string, unknown> = {};
		for (const [key, env] of [['unset', {}], ['notestead', { NOTESTEAD_ALLOW_REMOTE_LINKS: 'true' }], ['mcpOnly', { MCP_ALLOW_REMOTE_LINKS: 'true' }]] as [string, Record<string, string>][]) {
			stub = await startStub({ upstream: 'up' });
			seed(stub);
			const [a] = await stdioSession(stub, [stdioCall('create_note', { title: `st02 ${key}`, body, notebook_id: folder })], env);
			const put = stub.requests.find(r => r.method === 'PUT' && r.path.startsWith('/notes/'));
			out[key] = a?.result?.isError === true
				? { isError: true, names: stdioTexts(a).includes('img.example/st02.png'), put: put !== undefined }
				: { isError: false, putBody: (put?.json as { body?: unknown } | undefined)?.body };
			await stub.close();
			stub = undefined;
		}
		expect(out).toEqual({
			unset: { isError: true, names: true, put: false },
			notestead: { isError: false, putBody: body },
			mcpOnly: { isError: true, names: true, put: false },
		});
	});
});
