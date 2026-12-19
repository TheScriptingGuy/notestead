// M3-AC9, unit part of "`lastSync.error` never carries CLI or server text" (docs/backlog/M3.md §M3-S5; docs/test-plans/M3-S5.md;
// ADR-0003 A7 §5, A8 §5, A9 §4): every way the supervisor can end an attempt, driven through the real supervisor (fake timers,
// scripted CLI, injected target check), gives a `/status.lastSync.error` that is exactly the expected label and matches the label
// grammar; a marker put in every text the scripted CLI and the target check hand over (output lines, a `Last error:` line, a
// probe detail) is in neither /status nor /healthz. The integration file (tests/integration/m3-s5/status-markers.test.ts) does
// the same with real processes and a real HTTP target, and holds the AC's NEG (the marker reached the supervisor).
//   lg01-<label>: one case per label, including server:not-ready (a server that never answers /ping, 120 s of fake time), which
//   the integration layer can't reach in reasonable real time.
import { afterEach, describe, expect, jest, test } from '@jest/globals';
import { labelGrammar, makeMarker } from '../../support/statusContract.ts';
import { healthy, makeHarness, syncCompleted } from '../m3-s2/support/harness.ts';
import type { Behaviour, Probe } from '../m3-s2/support/harness.ts';
import { passwordLine } from '../m3-s3/support.ts';
import { quiet, until } from './support.ts';

// Long fake-time waits (crash loops, 120 s) make many real HTTP reads.
jest.setTimeout(60_000);

const h = makeHarness('m3s5-labels');
const m = makeMarker('unit');
const said = [m.text, m.code, `Error: ${m.text}`];

interface Case {
	label: string;
	script?: (name: string, n: number) => Behaviour;
	target?: (phase: string) => Probe | boolean;
	options?: Record<string, unknown>;
	withinMs?: number;
}

const exitWith = (code: number): Behaviour => ({ kind: 'exit', code, output: said });

const cases: Case[] = [
	{ label: 'target:unreachable:ECONNREFUSED', target: phase => (phase === 'before' ? { ok: false, detail: 'ECONNREFUSED' } : true) },
	{ label: 'target:http:502', target: phase => (phase === 'before' ? { ok: false, detail: 'HTTP 502' } : true) },
	{ label: 'target:auth:403', target: phase => (phase === 'before' ? { ok: false, detail: 'auth:403' } : true) },
	{ label: 'target:rate-limited:30', target: phase => (phase === 'before' ? { ok: false, detail: 'rate-limited:30' } : true) },
	// What the default ping returns for a server's `{"status": <text>}` (probes.ts), and free text.
	{ label: 'target:unexpected', target: phase => (phase === 'before' ? { ok: false, detail: `status ${JSON.stringify(m.text)}` } : true) },
	{ label: 'target:unexpected', target: phase => (phase === 'before' ? { ok: false, detail: `${m.text} said no` } : true) },
	{ label: 'verdict:no-completed', script: name => (name === 'sync' ? { kind: 'exit', code: 0, output: ['Starting synchronisation...', ...said] } : healthy(name)) },
	{ label: 'verdict:last-error', script: name => (name === 'sync' ? { kind: 'exit', code: 0, output: [...said, `Completed: 16/12/2026 08:00 (0s) Last error: Error: ${m.text} ${m.code}`] } : healthy(name)) },
	{ label: 'verdict:target-after', target: phase => phase !== 'after', script: name => (name === 'sync' ? { kind: 'exit', code: 0, output: [...said, ...syncCompleted] } : healthy(name)) },
	{ label: 'crash:import:exit-1', script: name => (name === 'config' ? exitWith(1) : healthy(name)) },
	{ label: 'crash:sync:exit-3', script: name => (name === 'sync' ? exitWith(3) : healthy(name)) },
	{ label: 'crash:sync:SIGKILL', script: name => (name === 'sync' ? { kind: 'exit', signal: 'SIGKILL', output: said } : healthy(name)) },
	{ label: 'crash:decrypt:exit-2', script: name => (name === 'e2ee decrypt' ? exitWith(2) : healthy(name)) },
	{ label: 'crash:server:exit-1', script: name => (name === 'server start' ? exitWith(1) : healthy(name)) },
	{ label: 'e2ee:decrypt', script: name => (name === 'e2ee decrypt' ? exitWith(1) : healthy(name)) },
	{ label: 'e2ee:password', script: name => (name === 'sync' ? { kind: 'exit', code: 0, output: [...said, ...syncCompleted, passwordLine] } : name === 'e2ee decrypt' ? exitWith(1) : healthy(name)) },
	// `server start` runs but its Data API never answers /ping: cut short after 120 s (a failure, not a crash).
	{ label: 'server:not-ready', options: { pingApi: async () => ({ ok: false, detail: m.text }) }, withinMs: 130_000 },
];

describe('M3-AC9 /status.lastSync.error is one of our labels (fake timers, scripted CLI)', () => {
	afterEach(async () => {
		await h.cleanup();
	});

	test.each(cases.map((c, i) => [`lg01-${i + 1} ${c.label}`, c] as const))('%s', async (_name, c) => {
		const ctx = await h.boot({ env: quiet, script: c.script, target: c.target, options: c.options });
		const b = await until(ctx, 'the first attempt recorded in /status', x => typeof (x.status.body.lastSync as { error?: unknown } | undefined)?.error === 'string', c.withinMs ?? 10_000, c.withinMs ? 1_000 : 50);
		const error = String((b.status.body.lastSync as { error: string }).error);
		expect({ error, grammar: labelGrammar.test(error) }).toEqual({ error: c.label, grammar: true });
		const bodies = `${JSON.stringify(b.status.body)}\n${JSON.stringify(b.healthz.body)}`;
		expect({ text: bodies.includes(m.text), code: bodies.includes(m.code) }).toEqual({ text: false, code: false });
	});

	test('lg02 the grammar itself: our labels match, text does not (control for every lg01 grammar check)', () => {
		const good = ['target:unreachable:ECONNRESET', 'target:http:599', 'target:auth:403', 'target:rate-limited:3600', 'target:unexpected', 'verdict:last-error', 'crash:import:spawn', 'crash:decrypt:SIGKILL', 'crash:server:signal', 'crash:sync:exit-1', 'e2ee:password', 'e2ee:decrypt', 'server:not-ready'];
		const bad = [`verdict:last-error: ${m.text}`, 'target:unexpected:x', 'target:http:a b', `crash:sync:${m.text}`, 'Error: Invalid email or password', 'e2ee:other', 'crash:web:exit-1', `target:unreachable:${'x'.repeat(41)}`, ''];
		expect(good.filter(l => !labelGrammar.test(l))).toEqual([]);
		expect(bad.filter(l => labelGrammar.test(l))).toEqual([]);
	});
});
