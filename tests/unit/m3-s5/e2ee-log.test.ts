// M3-AC22, the `e2ee-decrypt` log line (docs/backlog/M3.md §M3-S5; docs/test-plans/M3-S5.md; ADR-0003 A10 §4, the lead's M3-S3 C5):
// the line that reports the attempt's failure says that `e2ee decrypt` did not complete and that the sync showed no password
// warning; that if the account doesn't use E2EE the e2ee_master_password secret should be removed and the container restarted;
// that otherwise the CLI log has the cause. It no longer says that decrypt "found no master key". A planted marker in the secret
// is in no line. Real supervisor, fake timers, scripted CLI.
//   e2ee-log01 the e2ee-decrypt line: the three phrases of the AC (and its "no password warning", "restart"); no "found no master
//              key" in any line; the secret's marker in no line
//   e2ee-log02 control: the e2ee-password lines are unchanged (exact text, both variants: a wrong secret, no secret)
import { afterEach, describe, expect, test } from '@jest/globals';
import { advance, healthy, makeHarness, syncCompleted } from '../m3-s2/support/harness.ts';
import type { Ctx } from '../m3-s2/support/harness.ts';
import { passwordLine } from '../m3-s3/support.ts';
import { quiet } from './support.ts';

const h = makeHarness('m3s5-e2eelog');

// The line that reports an attempt's failure (`initial cycle failed: <reason>; retrying in 60 s`), without its timestamp.
const failureLines = (ctx: Ctx): string[] => ctx.lines.map(l => l.replace(/^\S+ /, '')).filter(l => /^(initial cycle|cycle) failed: /.test(l));

const untilFailure = async (ctx: Ctx): Promise<string> => {
	for (let i = 0; i < 200 && failureLines(ctx).length === 0; i++) await advance(50);
	const [line] = failureLines(ctx);
	if (line === undefined) throw new Error(`no failure line within 10 s (fake clock); log:\n${ctx.lines.join('\n')}`);
	return line;
};

describe('M3-AC22 the e2ee-decrypt log line (ADR-0003 A10 §4)', () => {
	afterEach(async () => {
		await h.cleanup();
	});

	test('e2ee-log01 the e2ee-decrypt line: "did not complete", "remove the e2ee_master_password secret", "see the CLI log" (and no password warning, restart); never "found no master key"; no secret marker', async () => {
		const marker = 'nstS5SECRETMARKERe2ee Δ$x';
		const ctx = await h.boot({
			env: quiet,
			masterSecret: marker,
			script: name => (name === 'e2ee decrypt' ? { kind: 'exit', code: 1, output: ['DecryptionWorker: cannot start because no master key is currently loaded.'] } : healthy(name)),
		});
		const line = await untilFailure(ctx);
		expect({
			didNotComplete: line.includes('did not complete'),
			removeSecret: line.includes('remove the e2ee_master_password secret'),
			seeCliLog: line.includes('see the CLI log'),
			noPasswordWarning: /no password warning/.test(line),
			restart: /restart/.test(line),
			retry: /retrying in 60 s$/.test(line),
		}).toEqual({ didNotComplete: true, removeSecret: true, seeCliLog: true, noPasswordWarning: true, restart: true, retry: true });
		expect(ctx.lines.filter(l => l.includes('found no master key'))).toEqual([]);
		expect(ctx.lines.filter(l => l.includes(marker) || l.includes('nstS5SECRETMARKERe2ee'))).toEqual([]);
	});

	test('e2ee-log02 control: the e2ee-password lines are unchanged (a wrong secret; no secret)', async () => {
		const wrong = await h.boot({
			env: quiet,
			script: name => (name === 'sync' ? { kind: 'exit', code: 0, output: [...syncCompleted, passwordLine] } : name === 'e2ee decrypt' ? { kind: 'exit', code: 1 } : healthy(name)),
		});
		expect(await untilFailure(wrong)).toBe('initial cycle failed: the master password in the e2ee_master_password secret does not unlock the account\'s master key; correct the secret and restart the container; retrying in 60 s');
		await h.cleanup();
		const missing = await h.boot({ env: quiet, masterSecret: null, script: name => (name === 'sync' ? { kind: 'exit', code: 0, output: [...syncCompleted, passwordLine] } : healthy(name)) });
		expect(await untilFailure(missing)).toBe('initial cycle failed: the account uses E2EE but there is no e2ee_master_password secret; provide it and restart the container; retrying in 60 s');
	});
});
