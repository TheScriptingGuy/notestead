// M3-AC9, "`lastSync.error` never carries CLI or server text", integration part (docs/backlog/M3.md §M3-S5; docs/test-plans/M3-S5.md;
// ADR-0003 A7 §5, A8 §5, A9 §4). The real supervisor with its real CliRunner, the real-process fixture CLI and the DEFAULT target
// check against a programmable stand-in. A marker is planted in every place a fixture CLI and the target can put text:
//   - the CLI: `say` (every command prints it on stdout and stderr: crash stderr, decrypt output), the `Last error:` line;
//   - the target: the error body (`{"error": <marker>, "code": <MARKER>}`: a non-standard error code), an HTML body, the HTTP
//     reason phrase, the ping's `status` value, bytes before a reset.
// For each label family the first attempt's /status.lastSync.error is the expected label and matches the grammar, and neither
// marker is anywhere in the /status or /healthz body.
// NEG (per case): the same marker is in what the supervisor received: the relayed output of the failing command (its log lines,
// which carry the CLI's child output), or the stand-in's record of the response it sent to the supervisor's probe.
//   lm-<family>: verdict:last-error, verdict:no-completed, crash:import, crash:sync, crash:decrypt, crash:server, e2ee:decrypt,
//   e2ee:password, target:unreachable, target:http (a 599 and an HTML 403), target:auth, target:rate-limited, target:unexpected
//   (a `status` value and a non-JSON body); crash:import:spawn (grammar only: no CLI process, so no place for CLI text).
//   server:not-ready needs 120 s and is unit lg01-17.
import { afterEach, beforeEach, describe, expect, jest, test } from '@jest/globals';
import { waitFor } from '../../support/poll.ts';
import { labelGrammar, makeMarker } from '../../support/statusContract.ts';
import { makeEnv, reply } from './support.ts';
import type { Env, Route } from './support.ts';

jest.setTimeout(90_000);

const passwordLine = '/!\\ Your password is needed to decrypt some of your data. Please enter it in the E2EE configuration section.';

interface Case {
	id: string;
	label: string | RegExp;
	// What makes the attempt end this way (control.json of the fixture CLI), with the marker `m` / code `c`.
	control?: (m: string, c: string) => Record<string, unknown>;
	ping?: (m: string, c: string) => Route;
	sessions?: (m: string, c: string) => Route;
	options?: Record<string, unknown>;
	// Where the marker was planted, for the NEG: the failing command's relayed output, the stand-in's response, or nowhere.
	planted: 'target' | 'config' | 'sync' | 'e2ee decrypt' | 'server start' | null;
}

const errorBody = (m: string, c: string): string => JSON.stringify({ error: m, code: c });

const cases: Case[] = [
	{ id: 'lm-verdict-last-error', label: 'verdict:last-error', control: (m, c) => ({ say: m, syncLastError: `${m} ${c}` }), planted: 'sync' },
	{ id: 'lm-verdict-no-completed', label: 'verdict:no-completed', control: m => ({ say: m, sync: 'no-completed' }), planted: 'sync' },
	{ id: 'lm-crash-import', label: 'crash:import:exit-1', control: m => ({ say: m, import: 'crash' }), planted: 'config' },
	{ id: 'lm-crash-sync', label: 'crash:sync:exit-1', control: m => ({ say: m, sync: 'crash' }), planted: 'sync' },
	{ id: 'lm-crash-decrypt', label: 'crash:decrypt:SIGKILL', control: m => ({ say: m, decrypt: 'crash' }), planted: 'e2ee decrypt' },
	{ id: 'lm-crash-server', label: 'crash:server:exit-1', control: m => ({ say: m, serverCrashStarts: [1] }), planted: 'server start' },
	{ id: 'lm-e2ee-decrypt', label: 'e2ee:decrypt', control: m => ({ say: m, decrypt: 'exit-1' }), planted: 'e2ee decrypt' },
	{ id: 'lm-e2ee-password', label: 'e2ee:password', control: (m, c) => ({ say: m, syncLines: [passwordLine, `${m} ${c}`], decrypt: 'exit-1' }), planted: 'sync' },
	{
		id: 'lm-target-unreachable',
		label: /^target:unreachable:/,
		control: m => ({ say: m }),
		sessions: (m, c) => (req, _res, note) => {
			const raw = `HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: 4096\r\n\r\n{"id":"${m}","code":"${c}`;
			note(raw);
			req.socket.write(raw);
			req.socket.destroy();
		},
		planted: 'target',
	},
	{ id: 'lm-target-http-599', label: 'target:http:599', control: m => ({ say: m }), ping: (m, c) => reply(599, errorBody(m, c), { reason: `${m} ${c}` }), planted: 'target' },
	{ id: 'lm-target-http-403-html', label: 'target:http:403', control: m => ({ say: m }), sessions: (m, c) => reply(403, `<!doctype html><p>${m} ${c}</p>`, { headers: { 'Content-Type': 'text/html' } }), planted: 'target' },
	{ id: 'lm-target-auth', label: 'target:auth:403', control: m => ({ say: m }), sessions: (m, c) => reply(403, errorBody(m, c), { reason: m }), planted: 'target' },
	{ id: 'lm-target-rate-limited', label: 'target:rate-limited:2', control: m => ({ say: m }), sessions: (m, c) => reply(429, errorBody(m, c), { headers: { 'Retry-After': '2' } }), planted: 'target' },
	{ id: 'lm-target-unexpected-status', label: 'target:unexpected', control: m => ({ say: m }), ping: (m, c) => reply(200, JSON.stringify({ status: m, code: c })), planted: 'target' },
	{ id: 'lm-target-unexpected-body', label: 'target:unexpected', control: m => ({ say: m }), ping: (m, c) => reply(200, `<html>${m} ${c}</html>`, { headers: { 'Content-Type': 'text/html' } }), planted: 'target' },
	{ id: 'lm-crash-spawn', label: 'crash:import:spawn', options: { nodePath: '/nonexistent/nst-m3s5-node' }, planted: null },
];

describe('M3-AC9 planted markers never reach /status (real processes, default target check)', () => {
	let env: Env;

	beforeEach(async () => {
		env = await makeEnv('m3s5-lm');
	});

	afterEach(async () => {
		await env.cleanup();
	});

	test.each(cases.map(c => [c.id, c] as const))('%s', async (_id, c) => {
		const marker = makeMarker(c.id.replace(/[^a-z]/g, '').slice(2, 10));
		env.control(c.control?.(marker.text, marker.code) ?? {});
		if (c.ping) env.routes.ping = c.ping(marker.text, marker.code);
		if (c.sessions) env.routes.sessions = c.sessions(marker.text, marker.code);
		await env.boot({ untilServing: false, options: c.options });
		const status = await waitFor('the first attempt recorded in /status', async () => {
			const s = await env.getJson('/status');
			return typeof (s.body.lastSync as { error?: unknown } | undefined)?.error === 'string' ? s : undefined;
		}, { timeoutMs: 30_000, intervalMs: 50 }).catch(error => {
			throw new Error(`${(error as Error).message}; log tail:\n${env.lines.slice(-15).join('\n')}`);
		});
		const healthz = await env.getJson('/healthz');
		const error = String((status.body.lastSync as { error: string }).error);
		expect({ error: typeof c.label === 'string' ? error : c.label.test(error) ? 'matches' : error, grammar: labelGrammar.test(error) })
			.toEqual({ error: typeof c.label === 'string' ? c.label : 'matches', grammar: true });
		expect({
			status: { text: status.text.includes(marker.text), code: status.text.includes(marker.code) },
			healthz: { text: healthz.text.includes(marker.text), code: healthz.text.includes(marker.code) },
		}).toEqual({ status: { text: false, code: false }, healthz: { text: false, code: false } });
		// NEG: the marker was planted where the supervisor could see it.
		if (c.planted === 'target') {
			expect(env.served.some(r => r.text.includes(marker.text))).toBe(true);
		} else if (c.planted !== null) {
			const label = `[joplin ${c.planted}]`;
			expect(env.lines.some(l => l.includes(label) && l.includes(marker.text))).toBe(true);
		}
	});
});
