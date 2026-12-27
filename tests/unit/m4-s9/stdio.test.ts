// M4-S9 RED2 over stdio (docs/test-plans/M4-S9.md; ADR-0004 R-S9 §0, §4): the bin of packages/mcp, spawned against the stub Data API
// (tests/unit/m4-s2/support.ts), which stands for desktop Joplin or the gateway. Its stdout and stderr are both kept.
//   ps01 the precheck stage on stdio: a wrong type, a NUL, an unpaired surrogate, a 4097-character title, 51 tags and a built-in parent are
//        each refused with R-S9's text (R-S4 §7's for the parent), and (RED3, addendum 2) 4194305 bytes of body with the note-text limit's
//        text; the stub saw no request at all.
//   ps02 the audit line on stdio: one good create_note puts exactly one `MCP audit tool=create_note result=ok ids=<notebook>,<created>` line
//        on stderr and no audit line on stdout (stdout is the JSON-RPC channel: every stdout line is a JSON-RPC message); a read writes none.
import { afterEach, describe, expect, jest, test } from '@jest/globals';
import { spawn } from 'node:child_process';
import { join } from 'node:path';
import { waitFor } from '../../support/poll.ts';
import { findRepoRoot } from '../../support/repoRoot.ts';
import { mcpSourceBin } from '../../support/m5s7.ts';
import { startStub } from '../m4-s2/support.ts';
import type { Stub } from '../m4-s2/support.ts';
import { auditLines, auditMark, builtInText, builtIns, listText, marker, maxNoteTextBytes, noteTextText, nulText, surrogateText, titleText, typeText } from '../../support/m4s9Hostile.ts';

jest.setTimeout(120_000);

const mcpDir = join(findRepoRoot(), 'packages', 'mcp');
// The TypeScript source entry (docs/test-plans/M5-S7.md P4): package.json's bin is the built JavaScript since M5-S7.
const bin = (): string => mcpSourceBin();
const folder = 'f0000000000000000000000000000099';
const note = 'a0000000000000000000000000000099';

interface Session {
	answers: { id: number; result?: { content?: { text?: string }[]; isError?: boolean }; error?: unknown }[];
	stdoutLines: string[];
	stderr: string;
}

// One bin session: initialize, initialized, then the calls (ids from 2), every answer awaited (named deadlines), stdin ended, the exit
// awaited; stdout's lines and stderr are returned whole.
const session = async (stub: Stub, calls: { name: string; args: Record<string, unknown> }[]): Promise<Session> => {
	const child = spawn(process.execPath, [bin()], {
		cwd: mcpDir, stdio: ['pipe', 'pipe', 'pipe'],
		env: { PATH: process.env.PATH ?? '/usr/bin:/bin', NOTESTEAD_DATA_API_URL: stub.url, NOTESTEAD_DATA_API_TOKEN: 'a1b2c3d4e5f60718293a4b5c6d7e8f90' },
	});
	let out = '';
	let stderr = '';
	child.stdout.setEncoding('utf8');
	child.stdout.on('data', c => {
		out += c;
	});
	child.stderr.setEncoding('utf8');
	child.stderr.on('data', c => {
		stderr += c;
	});
	const exited = new Promise(resolve => child.once('exit', resolve));
	const send = (m: Record<string, unknown>): void => {
		child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', ...m })}\n`);
	};
	const lines = (): string[] => out.split('\n').filter(l => l.length > 0);
	const parsed = (): Session['answers'] => lines().filter(l => l.startsWith('{')).map(l => JSON.parse(l) as Session['answers'][number]);
	const failFast = (): string | undefined => (child.exitCode === null ? undefined : `the bin exited ${child.exitCode}`);
	try {
		send({ id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'nst-s9', version: '0' } } });
		await waitFor('the stdio initialize answer', async () => (parsed().some(a => a.id === 1) ? true : undefined), { timeoutMs: 60_000, intervalMs: 50, failFast });
		send({ method: 'notifications/initialized' });
		calls.forEach((c, i) => send({ id: i + 2, method: 'tools/call', params: { name: c.name, arguments: c.args } }));
		await waitFor('every stdio answer', async () => (calls.every((_c, i) => parsed().some(a => a.id === i + 2)) ? true : undefined), { timeoutMs: 60_000, intervalMs: 50, failFast });
	} finally {
		child.stdin.end();
		if (child.exitCode === null) {
			await waitFor('the stdio bin to exit after stdin ends', async () => (child.exitCode !== null || child.signalCode !== null ? true : undefined), { timeoutMs: 10_000, intervalMs: 50 }).catch(() => child.kill('SIGKILL'));
		}
		await exited;
	}
	return { answers: calls.map((_c, i) => parsed().find(a => a.id === i + 2) as Session['answers'][number]), stdoutLines: lines(), stderr };
};
const textOf = (a: Session['answers'][number] | undefined): string => (a?.result?.content ?? []).map(c => c.text ?? '').join('\n');

describe('M4-S9 over stdio: the precheck stage and the audit line (unit, the bin against the stub)', () => {
	let stub: Stub | undefined;
	afterEach(async () => {
		await stub?.close();
		stub = undefined;
	});
	const seed = (s: Stub): void => {
		s.folders.set(folder, { id: folder, title: 'ps notebook', parent_id: '', encryption_applied: 0 });
		s.notes.set(note, { id: note, title: 'ps note', body: 'ps body', parent_id: folder, encryption_applied: 0 });
	};

	test('ps01 the precheck stage on stdio: each refusal has R-S9\'s text; the stub saw no request', async () => {
		stub = await startStub({ upstream: 'up' });
		seed(stub);
		const m = marker('ps01');
		const cases = [
			{ name: 'create_note', args: { title: 7, notebook_id: folder }, want: typeText('title', 'string') },
			{ name: 'create_note', args: { title: m, body: `${m}\u0000`, notebook_id: folder }, want: nulText('body') },
			{ name: 'search_notes', args: { query: `${m}\uD800` }, want: surrogateText('query') },
			{ name: 'create_notebook', args: { title: 'x'.repeat(4097) }, want: titleText('title', 4097) },
			{ name: 'manage_tags', args: { note_id: note, add: Array.from({ length: 51 }, (_, i) => `${m}${i}`) }, want: listText('add', 51) },
			{ name: 'create_note', args: { title: m, notebook_id: builtIns[0].id }, want: builtInText(builtIns[0].id, builtIns[0].name) },
			{ name: 'create_note', args: { title: m, notebook_id: folder, body: 'x'.repeat(maxNoteTextBytes + 1) }, want: noteTextText(maxNoteTextBytes + 1) },
		];
		const s = await session(stub, cases);
		expect({ answers: s.answers.map(a => ({ isError: a.result?.isError === true, text: textOf(a) })), requests: stub.requests.map(r => `${r.method} ${r.path}`) })
			.toEqual({ answers: cases.map(c => ({ isError: true, text: c.want })), requests: [] });
	});

	test('ps02 the audit line goes to stderr, exactly once per write, never to stdout; a read writes none', async () => {
		stub = await startStub({ upstream: 'up' });
		seed(stub);
		const m = marker('ps02');
		const s = await session(stub, [{ name: 'create_note', args: { title: m, notebook_id: folder } }, { name: 'read_note', args: { id: note } }]);
		const made = [...stub.notes.values()].find(n => n.title === m);
		expect({ ok: s.answers[0]?.result?.isError !== true, made: typeof made?.id }).toEqual({ ok: true, made: 'string' });
		const errLines = s.stderr.split('\n').filter(l => l.includes('MCP audit '));
		// The stderr line may or may not carry a time prefix; the judge reads `<anything> MCP audit …`, so one is added when absent.
		const judged = auditLines(errLines.map(l => (l.startsWith('MCP audit ') ? `t ${l}` : l)));
		expect({
			stderr: judged.lines.map(l => `${l.tool} ${l.result} ${l.ids.join(',')}`), malformed: judged.malformed,
			stdoutAudit: s.stdoutLines.filter(l => l.includes(auditMark.trim())).length, stdoutNotRpc: s.stdoutLines.filter(l => !l.startsWith('{')).length,
			content: s.stderr.includes(m),
		}).toEqual({ stderr: [`create_note ok ${folder},${String(made?.id)}`], malformed: 0, stdoutAudit: 0, stdoutNotRpc: 0, content: false });
	});
});
