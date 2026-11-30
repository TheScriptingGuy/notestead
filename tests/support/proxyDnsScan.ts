// The DNS-1 CI scan (docs/test-plans/DNS-1.md DNS1-AC5), as pure functions over log text:
// - Caddy JSON lines of the `web` container: `lookup <name> … i/o timeout` errors, bucketed by their `duration`.
//   The old signature is Caddy's 3 s default dial_timeout expiring inside Go's resolver (2.5 to 4.5 s). Every other
//   duration is listed, never merged into the old bucket (decision rule of DNS1-C5).
// - `lookup <name> on <ip>:53: no such host` (NXDOMAIN) lines are what the tests that stop `server` on purpose cause;
//   they are reported, never counted as failures.
// - Device logs: a seed sync that reports `Last error:`.
export const oldSignatureMinS = 2.5;
export const oldSignatureMaxS = 4.5;

export interface WebScan {
	// `lookup … i/o timeout` with a duration from 2.5 to 4.5 s
	oldSignature: number;
	// every other `lookup … i/o timeout`, with its duration in seconds (null when the line has none)
	otherDurations: (number | null)[];
	// `lookup … no such host`, reported only
	nxdomain: number;
}

const lookupTimeout = /\blookup [^\s:"]+[^"]*i\/o timeout/;
const lookupNxdomain = /\blookup [^\s:"]+ on [^\s:"]+:\d+: no such host/;

export const emptyWebScan = (): WebScan => ({ oldSignature: 0, otherDurations: [], nxdomain: 0 });

export const addWebScans = (a: WebScan, b: WebScan): WebScan => ({
	oldSignature: a.oldSignature + b.oldSignature,
	otherDurations: [...a.otherDurations, ...b.otherDurations],
	nxdomain: a.nxdomain + b.nxdomain,
});

// `seen`: lines already counted (a Set shared across the logs of one runner). A report attachment (`web.log`) holds a
// slice of the stack's `*_web_1.log`, so the two files differ but their lines are the same events; a Caddy line carries
// its timestamp and err_id, so an identical line is the same event. Each is counted once.
export const scanWebLog = (text: string, seen?: Set<string>): WebScan => {
	const scan = emptyWebScan();
	for (const line of text.split('\n')) {
		if (!line.startsWith('{')) continue;
		if (seen) {
			if (seen.has(line)) continue;
			seen.add(line);
		}
		let entry: { msg?: unknown; duration?: unknown };
		try {
			entry = JSON.parse(line) as { msg?: unknown; duration?: unknown };
		} catch {
			continue;
		}
		if (typeof entry.msg !== 'string') continue;
		if (lookupNxdomain.test(entry.msg)) {
			scan.nxdomain++;
		} else if (lookupTimeout.test(entry.msg)) {
			const duration = typeof entry.duration === 'number' ? entry.duration : null;
			if (duration !== null && duration >= oldSignatureMinS && duration <= oldSignatureMaxS) scan.oldSignature++;
			else scan.otherDurations.push(duration);
		}
	}
	return scan;
};

// True when a device log shows a seed sync that failed (`Completed: … Last error: …`).
export const deviceHasLastError = (text: string): boolean => text.split('\n').some(line => line.includes('Last error:'));

// The runner of a path: the `<runner>` of its `test-results-e2e-<runner>` folder, or 'unknown'.
export const runnerOf = (path: string): string => /(?:^|\/)test-results-e2e-([^/]+)(?:\/|$)/.exec(path)?.[1] ?? 'unknown';

export type LogKind = 'web' | 'device' | undefined;

// Which logs the scan reads: a stack's `*_web_1.log`, any `web*.log` (attachments) and every `device-*.log`.
export const logKindOf = (path: string): LogKind => {
	const name = path.slice(path.lastIndexOf('/') + 1);
	if (/_web_1\.log$/.test(name) || /^web.*\.log$/.test(name)) return 'web';
	if (/^device-.*\.log$/.test(name)) return 'device';
	return undefined;
};

// ---- DNS2-AC4 (docs/test-plans/DNS-2.md "Replan under ADR-0012", dns2-u4-01 to u4-10; ADR-0012 §AC4) ----
// One runner's file set. FAIL on: a `lookup server … i/o timeout` line of any duration; a `dial tcp` 502/504 line outside the
// named tests; anything but exactly one `device-dev1-neg.log` (the expected control of r5 C2: missing or extra fails loudly);
// another device log with `Last error`. The lines of a named test are listed, not failed.
export const ac4NamedTests: { test: string; pathPart: string }[] = [{ test: 'M1-AC20', pathPart: '/contract/m1-s6/ac20/' }];

export interface Ac4File {
	path: string;
	text: string;
}

export interface Ac4Report {
	verdict: 'PASS' | 'FAIL';
	reasons: string[];
	lookups: { path: string; durationS: number | null }[];
	// every dial tcp 502/504 line: `test` names the named test it belongs to, null when it fails the rule
	dial: { path: string; test: string | null }[];
	controls: number;
	devicesWithLastError: string[];
}

const dialTcp = /\bdial tcp\b/;

export const scanAc4 = (files: Ac4File[]): Ac4Report => {
	const lookups: Ac4Report['lookups'] = [];
	const dial: Ac4Report['dial'] = [];
	const devicesWithLastError: string[] = [];
	let controls = 0;
	// the same event may sit in a stack log and in an attachment slice: counted once, and named when any copy is named
	const seen = new Map<string, { path: string; named: string | null }>();
	const namedOf = (path: string): string | null => ac4NamedTests.find(n => path.includes(n.pathPart))?.test ?? null;
	for (const file of files) {
		const kind = logKindOf(file.path);
		if (kind === 'device') {
			if (file.path.slice(file.path.lastIndexOf('/') + 1) === 'device-dev1-neg.log') controls++;
			else if (deviceHasLastError(file.text)) devicesWithLastError.push(file.path);
			continue;
		}
		if (kind !== 'web') continue;
		for (const line of file.text.split('\n')) {
			if (!line.startsWith('{')) continue;
			const known = seen.get(line);
			if (known) {
				known.named ??= namedOf(file.path);
				continue;
			}
			seen.set(line, { path: file.path, named: namedOf(file.path) });
		}
	}
	for (const [line, where] of seen) {
		let entry: { msg?: unknown; duration?: unknown; status?: unknown };
		try {
			entry = JSON.parse(line) as typeof entry;
		} catch {
			continue;
		}
		if (typeof entry.msg !== 'string') continue;
		if (lookupTimeout.test(entry.msg)) lookups.push({ path: where.path, durationS: typeof entry.duration === 'number' ? entry.duration : null });
		else if (dialTcp.test(entry.msg) && (entry.status === 502 || entry.status === 504)) dial.push({ path: where.path, test: where.named });
	}
	const reasons: string[] = [];
	if (lookups.length > 0) reasons.push(`${lookups.length} lookup server line${lookups.length === 1 ? '' : 's'} of any duration (${lookups.map(l => l.durationS === null ? 'no duration' : `${l.durationS} s`).join(', ')})`);
	const failing = dial.filter(d => d.test === null);
	if (failing.length > 0) reasons.push(`${failing.length} dial tcp 502/504 line${failing.length === 1 ? '' : 's'} outside the named tests (${ac4NamedTests.map(n => n.test).join(', ')})`);
	if (controls !== 1) reasons.push(`expected exactly one device-dev1-neg.log (the expected control), found ${controls}`);
	if (devicesWithLastError.length > 0) reasons.push(`${devicesWithLastError.length} device log${devicesWithLastError.length === 1 ? '' : 's'} with Last error`);
	return { verdict: reasons.length === 0 ? 'PASS' : 'FAIL', reasons, lookups, dial, controls, devicesWithLastError };
};

// The run: PASS only if every expected runner has a PASS report.
export const ac4RunVerdict = (reports: Record<string, Ac4Report>, expected: string[]): { verdict: 'PASS' | 'FAIL'; reasons: string[] } => {
	const reasons: string[] = [];
	for (const runner of expected) {
		const report = reports[runner];
		if (!report) reasons.push(`runner ${runner} missing from the inputs`);
		else if (report.verdict === 'FAIL') reasons.push(`runner ${runner}: ${report.reasons.join('; ')}`);
	}
	return { verdict: reasons.length === 0 ? 'PASS' : 'FAIL', reasons };
};
