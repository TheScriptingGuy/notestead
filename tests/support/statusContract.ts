// The /status contract of M3-S5 (docs/backlog/M3.md §M3-S5: M3-AC9, M3-AC22; ADR-0003 A7 §5, A8 §5, A9 §4, A10 §4), shared by the
// unit, integration and contract layers (docs/test-plans/M3-S5.md). Pure data and checks: no timers, no I/O beyond reading the
// repository's pin file and the installed CLI's manifest.
import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { findRepoRoot } from './repoRoot.ts';

// M3-AC9: every `/status.lastSync.error` is one of our labels, never CLI or server text (A7 §5, A8 §5; e2ee added by A9 §4).
export const labelGrammar = /^(?:target:(?:unreachable|http|auth|rate-limited):[A-Za-z0-9_.-]{1,40}|target:unexpected|verdict:[a-z-]+|crash:(?:import|sync|decrypt|server):(?:exit-\d+|SIG[A-Z0-9]+|signal|spawn)|e2ee:(?:password|decrypt)|server:not-ready)$/;

// M3-AC9: the keys `/status` always carries, and the two it carries only sometimes (`reason` exactly while `state` is
// `degraded`, M3-AC22; `outageSince` exactly while the Data API is down after the first success, A7 §5).
// `cycle` (ADR-0004 R-M4 §2, M4-S6): the number of the last cycle started since the supervisor started, an integer from 0, always present
// (an additive key: M3-AC9's keys are unchanged).
export const alwaysKeys = ['state', 'apiUp', 'cliVersion', 'syncVersion', 'searchReady', 'lastSync', 'lastSuccessAt', 'nextSyncAt', 'queuedRequests', 'outageMsP50', 'outageMsP95', 'cycle'] as const;
export const optionalKeys = ['reason', 'outageSince'] as const;

// M3-AC22 (A10 §4, A11 §4): the reasons a `degraded` state can carry.
export const degradedReasons = ['crash-loop', 'e2ee-password', 'e2ee-decrypt', 'sync-auth'] as const;

export const isoUtc = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/;

export interface FullPin {
	minor: string;
	cli: { npm: string; version: string };
	syncVersion: number;
	[key: string]: unknown;
}

export const pinPath = (): string => join(findRepoRoot(), 'upstream', 'joplin-version.json');
export const readPin = (): FullPin => JSON.parse(readFileSync(pinPath(), 'utf8')) as FullPin;

// The `joplin` package as installed for packages/headless (resolved the way Node does from there, as installedCli.ts does).
export const installedCliDir = (): string => {
	const req = createRequire(join(findRepoRoot(), 'packages', 'headless', 'package.json'));
	return join(req.resolve('joplin/package.json'), '..');
};
export const installedCliVersion = (): string => (JSON.parse(readFileSync(join(installedCliDir(), 'package.json'), 'utf8')) as { version: string }).version;

// The `syncVersion` constant of the installed CLI's own `@joplin/lib` (upstream:packages/lib/models/Setting.ts:306, compiled), read
// from the published file as a test oracle (ADR-0005 §2: it must equal the pin). Not a production interface.
export const installedLibSyncVersion = (): number => {
	const req = createRequire(join(installedCliDir(), 'package.json'));
	const settingJs = req.resolve('@joplin/lib/models/Setting.js');
	const values = [...readFileSync(settingJs, 'utf8').matchAll(/\bsyncVersion: (\d+),/g)].map(m => Number(m[1]));
	if (values.length !== 1) throw new Error(`expected exactly one "syncVersion: <n>," in ${settingJs}, found ${values.length}`);
	return values[0];
};

// A marker no supervisor, CLI or server text contains by chance; mixed case (a message) and an upper-case variant (an error code).
export const makeMarker = (tag: string): { text: string; code: string } => {
	const hex = randomBytes(4).toString('hex');
	return { text: `nstS5mk${tag}${hex}`, code: `NSTS5MK${tag.toUpperCase()}${hex.toUpperCase()}` };
};
