// Playwright globalSetup (docs/test-plans/M1-S6.md §Playwright harness): before any test runs,
//   1. the real-server guard (M1-AC19): a JOPLIN_SERVER_URL that is not a server this harness started aborts the run
//      before a single request is made; one that is attaches to that stack (reuse mode, never torn down here);
//   2. otherwise the compose test stack comes up: server and web, a default E2EE account and its headless service,
//      every service `healthy` (M1-AC18), or the run aborts naming the service;
//   3. the stack's state goes to the workers in NOTESTEAD_E2E_STACK;
// Before any of that, the run's browser set (docs/test-plans/M2-S7.md D5): the Chromium choice and the Firefox gate are printed once and
// written to browsers.json in the run's results directory (test-results/e2e, or NOTESTEAD_E2E_OUT: tests/e2e/support/e2eOut.ts); a Firefox that is required and missing, or an unset gate in CI, fails the run. The harness
// self-tests (NST_SELFTEST_OUT, Chromium only, run by the contract layer) skip the Firefox gate: it is the E2E run's.
//   4. the run's secret registry (NOTESTEAD_SECRETS_FILE, tests/support/secrets.ts) holds the default account's
//      passwords and its Data API token; the workers append every per-test secret (M1-S6a C1). The redacting reporter
//      removes the registry in onExit: Playwright runs this teardown before the reporters' onEnd.
// Before the stack starts, an earlier run's stack logs move to <results root>/stale-stack/<epoch ms>/ (Q-H1, tests/e2e/support/staleStack.ts).
// The returned function is the global teardown: logs written, everything the run created removed.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { firefox } from '@playwright/test';
import { chooseChromium } from './chromium.ts';
import { e2ePaths } from './e2eOut.ts';
import { browserGate } from './projects.ts';
import { moveStaleStackLogs, staleStackSegment } from './staleStack.ts';
import { accountSecrets, downStack, newStack, registerToken, upCore, upDefault } from '../../stack/stack.ts';
import type { StackState } from '../../stack/stack.ts';
import { join } from 'node:path';
import { findRepoRoot } from '../../support/repoRoot.ts';
import { createSecretsFile, registerSecrets } from '../../support/secrets.ts';

export const stackEnv = 'NOTESTEAD_E2E_STACK';

// Playwright's own Firefox: is its executable installed, and which version the pinned Playwright expects (browsers.json of playwright-core).
const firefoxInstalled = (): boolean => {
	try {
		return existsSync(firefox.executablePath());
	} catch {
		return false;
	}
};

const firefoxVersion = (): string => {
	try {
		const browsers = JSON.parse(readFileSync(join(findRepoRoot(), 'node_modules', 'playwright-core', 'browsers.json'), 'utf8')) as { browsers: { name: string; browserVersion?: string }[] };
		return browsers.browsers.find(b => b.name === 'firefox')?.browserVersion ?? 'version unknown';
	} catch {
		return 'version unknown';
	}
};

const globalSetup = async (): Promise<() => Promise<void>> => {
	const resultsRoot = process.env.NST_SELFTEST_OUT ?? join(findRepoRoot(), e2ePaths(process.env).root);
	let state: StackState | undefined;
	// Which Chromium this run uses, once (RU-D19): a run on a fallback revision must say so in its record.
	const chromium = chooseChromium();
	process.stdout.write(`[notestead] Chromium: ${chromium.note}${chromium.expectedRevision ? `; Playwright expects r${chromium.expectedRevision}` : ''}\n`);
	if (!process.env.NST_SELFTEST_OUT) {
		const gate = browserGate(process.env, process.env.NOTESTEAD_FIREFOX === '1' && firefoxInstalled());
		const line = gate.firefox ? `${gate.line} (${firefoxVersion()})` : gate.line;
		process.stdout.write(`[notestead] ${line}\n`);
		mkdirSync(resultsRoot, { recursive: true });
		writeFileSync(join(resultsRoot, 'browsers.json'), `${JSON.stringify({
			chromium: { note: chromium.note, expectedRevision: chromium.expectedRevision ?? null },
			firefox: { enabled: gate.firefox, version: gate.firefox ? firefoxVersion() : null, line, reason: gate.reason ?? null, failure: gate.failure ?? null },
		}, null, 2)}\n`);
		if (gate.failure) throw new Error(`Notestead test harness: aborting before any test runs.\n${gate.failure}`);
	}
	createSecretsFile();
	// Q-H1: the previous local run's stack logs go aside first, so this run's logs (and an L20 scan of them) hold only this run.
	const moved = moveStaleStackLogs(join(resultsRoot, 'stack'), join(resultsRoot, staleStackSegment));
	if (moved) process.stdout.write(`[notestead] moved the previous run's stack logs to ${moved}\n`);
	try {
		state = newStack({ name: 'e2e', logsDir: join(resultsRoot, 'stack') });
		if (state.owned) {
			await upCore(state);
			await upDefault(state);
		}
		// An attached stack's secrets too (reuse mode): its accounts and its default service's token.
		for (const account of state.accounts) registerSecrets(accountSecrets(account));
		if (state.defaultHeadless) registerToken(state.defaultHeadless);
	} catch (error) {
		await downStack(state);
		const message = error instanceof Error ? error.message : String(error);
		throw new Error(`Notestead test harness: aborting before any test runs.\n${message}`);
	}
	process.env[stackEnv] = JSON.stringify(state);
	const owned = state;
	return async () => {
		await downStack(owned);
	};
};

export default globalSetup;
