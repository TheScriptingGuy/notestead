// DNS-2 static checks of the CI workflow (docs/test-plans/DNS-2.md, D8 and the AC1/AC2 rows). Pure functions over text:
// `checkReadOnlyStep` (what "read-only" means for a step's `run` text), `checkRunnerEvidenceStep` (AC1, the
// `runner-dns-evidence` step of job `test`), `checkDnsWiring` (AC2, the `dns-timeline` and `aardvark-journal` steps).
// M4-CI1 (ADR-0007 A7): each check takes the job id (default `test`, the E2E job), so the contract shard jobs carry the same
// steps (W9, tests/acceptance/support/contractShards.mts), and the evidence precedes the job's first test step (`contract` or `e2e`).
// Line numbers are 1-based inside the step's `run` text (0 when the violation is about a whole step or the workflow).
// Erasable TypeScript only: Node runs this file through built-in type stripping.
import { parse } from 'yaml';

export interface Violation {
	rule: string;
	line: number;
	text: string;
}

export const testLabel = 'io.github.thescriptingguy.notestead.test';

interface Step {
	id?: string;
	name?: string;
	if?: string;
	uses?: string;
	run?: string;
	'continue-on-error'?: boolean | string;
}

interface Logical {
	line: number;
	text: string;
}

// Lines joined at a trailing backslash; comment-only and blank lines dropped. `line` is the first physical line.
const logicalLines = (run: string): Logical[] => {
	const out: Logical[] = [];
	const physical = run.split('\n');
	for (let i = 0; i < physical.length; i++) {
		let text = physical[i];
		const line = i + 1;
		while (/\\\s*$/.test(text) && i + 1 < physical.length) {
			i++;
			text = `${text.replace(/\\\s*$/, ' ')}${physical[i].trim()}`;
		}
		if (text.trim() === '' || text.trim().startsWith('#')) continue;
		out.push({ line, text: text.trim() });
	}
	return out;
};

const summaryTarget = /^["']?\$\{?(GITHUB_STEP_SUMMARY|GITHUB_OUTPUT)\}?["']?$/;

// Redirect targets that are allowed: the two GitHub files, /dev/null and a file descriptor.
const allowedTarget = (target: string): boolean => summaryTarget.test(target) || target === '/dev/null' || /^&\d$/.test(target);

const redirects = (text: string): string[] => {
	const targets: string[] = [];
	const pattern = /(?<![=-])>>?\s*(&\d|"[^"]*"|'[^']*'|[^\s;|&)]+)/g;
	for (let m = pattern.exec(text); m; m = pattern.exec(text)) targets.push(m[1]);
	return targets;
};

const forbiddenWords: [RegExp, string][] = [
	[/(^|[\s;|&(])sudo(\s|$)/, 'sudo'],
	[/(^|[\s;|&(])apt-get(\s|$)/, 'apt-get'],
	[/(^|[\s;|&(])apt(\s|$)/, 'apt'],
	[/(^|[\s;|&(])dpkg\s+(-i|--install)(\s|$)/, 'dpkg -i'],
	[/(^|[\s;|&(])snap(\s|$)/, 'snap'],
	[/(^|[\s;|&(])pip3?(\s|$)/, 'pip'],
	[/(^|[\s;|&(])curl(\s|$)/, 'curl'],
	[/(^|[\s;|&(])wget(\s|$)/, 'wget'],
	[/\binstall\b/, 'install'],
	[/(^|[\s;|&(])systemctl(\s|$)/, 'systemctl'],
	[/(^|[\s;|&(])sysctl(\s|$)/, 'sysctl'],
];

// The read-only rules of plan D8, one violation per logical line at most (the first rule that matches).
export const checkReadOnlyStep = (stepRun: string): Violation[] => {
	const violations: Violation[] = [];
	for (const { line, text } of logicalLines(stepRun)) {
		const word = forbiddenWords.find(([pattern]) => pattern.test(text));
		if (word) {
			violations.push({ rule: 'forbidden-command', line, text });
			continue;
		}
		if (/containers\.conf|registries\.conf/.test(text)) {
			violations.push({ rule: 'config-write', line, text });
			continue;
		}
		// `podman rm` and `podman network rm` of the step's own throwaway objects are allowed.
		const withoutPodmanRm = text.replace(/podman\s+(network\s+)?rm\b/g, 'podman-rm');
		const modifies = /(^|[\s;|&(])(cp|mv|rm)\s/.test(withoutPodmanRm) || /\bsed\s+(-\S*\s+)*-i/.test(text)
			|| (/(^|[\s;|&(])tee(\s|$)/.test(text) && !/tee\s+-a\s+["']?\$\{?GITHUB_STEP_SUMMARY\}?["']?/.test(text));
		if (modifies) {
			violations.push({ rule: 'file-modify', line, text });
			continue;
		}
		if (redirects(text).some(target => !allowedTarget(target))) {
			violations.push({ rule: 'forbidden-redirect', line, text });
			continue;
		}
		if (/podman\s+network\s+create\b/.test(text) && !text.includes(testLabel)) {
			violations.push({ rule: 'unlabelled-object', line, text });
			continue;
		}
		if (/podman\s+run\b/.test(text) && !(text.includes(testLabel) && /\s--rm(\s|$)/.test(text))) {
			violations.push({ rule: 'unlabelled-object', line, text });
		}
	}
	// Every network created is removed by name in the same step.
	for (const { line, text } of logicalLines(stepRun)) {
		if (!/podman\s+network\s+create\b/.test(text)) continue;
		const name = text.split('||')[0].trim().split(/\s+/).pop() ?? '';
		const removed = logicalLines(stepRun).some(l => /podman\s+network\s+rm\b/.test(l.text) && l.text.split('||')[0].split(/\s+/).includes(name));
		if (!removed) violations.push({ rule: 'network-not-removed', line, text });
	}
	return violations;
};

const loadSteps = (workflowText: string, jobId: string): Step[] => {
	const doc = parse(workflowText) as { jobs?: Record<string, { steps?: Step[] }> } | null;
	return doc?.jobs?.[jobId]?.steps ?? [];
};

const indexOfId = (steps: Step[], id: string): number => steps.findIndex(s => s.id === id);

// The step with `id`, exactly one of it; otherwise a violation naming the id.
const oneStep = (steps: Step[], id: string, violations: Violation[], jobId: string): { step: Step; index: number } | undefined => {
	const found = steps.filter(s => s.id === id);
	if (found.length !== 1) {
		violations.push({ rule: 'step-count', line: 0, text: `job ${jobId} needs exactly one step with id: ${id}, found ${found.length}` });
		return undefined;
	}
	return { step: found[0], index: indexOfId(steps, id) };
};

// The `||` fallback of a logical line prints the exit status (`$?`).
const hasFallback = (text: string): boolean => {
	const at = text.indexOf('||');
	return at >= 0 && text.slice(at + 2).includes('$?');
};

interface Required {
	label: string;
	matches: (text: string) => boolean;
}

const requiredCommands: Required[] = [
	{ label: 'podman version', matches: t => /^podman\s+version(\s|$)/.test(t) },
	{ label: "podman info --format '{{json .Host.NetworkBackendInfo}}'", matches: t => /^podman\s+info\b/.test(t) && t.includes('{{json .Host.NetworkBackendInfo}}') },
	{ label: 'dpkg-query -W podman netavark aardvark-dns', matches: t => /^dpkg-query\s+-W\s+podman\s+netavark\s+aardvark-dns(\s|$)/.test(t) },
	{ label: "podman info --format '{{.Host.EventLogger}}'", matches: t => /^podman\s+info\b/.test(t) && t.includes('{{.Host.EventLogger}}') },
	{
		label: 'podman run --rm on two networks printing /etc/resolv.conf',
		matches: t => /^podman\s+run\b/.test(t) && /\s--rm(\s|$)/.test(t) && (t.match(/--network[\s=]/g) ?? []).length >= 2 && /cat\s+\/etc\/resolv\.conf/.test(t),
	},
	{
		label: 'podman events --stream=false --format json of that container',
		matches: t => /^podman\s+events\b/.test(t) && t.includes('--stream=false') && /--format\s+json\b/.test(t) && /--filter\s+container=/.test(t),
	},
];

// DNS2-AC1 (plan row dns2-a1-01): the `runner-dns-evidence` step of job `test` (or of `jobId`, M4-CI1 W9).
export const checkRunnerEvidenceStep = (workflowText: string, jobId = 'test'): Violation[] => {
	const violations: Violation[] = [];
	const steps = loadSteps(workflowText, jobId);
	const found = oneStep(steps, 'runner-dns-evidence', violations, jobId);
	if (!found) return violations;
	const podmanAt = indexOfId(steps, 'podman');
	// The first test step: the contract layer or the E2E layer, whichever the job runs first.
	const testAt = steps.findIndex(s => s.id === 'contract' || s.id === 'e2e');
	if (podmanAt < 0 || found.index <= podmanAt || testAt < 0 || found.index >= testAt) {
		violations.push({ rule: 'step-order', line: 0, text: `runner-dns-evidence is step ${found.index}, podman ${podmanAt}, first test step (contract or e2e) ${testAt}: it must come after podman and before the first test step` });
	}
	const run = found.step.run ?? '';
	violations.push(...checkReadOnlyStep(run));
	const lines = logicalLines(run);
	for (const required of requiredCommands) {
		const matching = lines.filter(l => required.matches(l.text));
		if (matching.length === 0) {
			violations.push({ rule: 'missing-command', line: 0, text: required.label });
			continue;
		}
		for (const l of matching) if (!hasFallback(l.text)) violations.push({ rule: 'missing-fallback', line: l.line, text: l.text });
	}
	if (!lines.some(l => /podman\s+network\s+create\b/.test(l.text) && /--internal\b/.test(l.text))) {
		violations.push({ rule: 'missing-command', line: 0, text: 'podman network create --internal (the second throwaway network)' });
	}
	return violations;
};

const journalCommand = 'journalctl -t aardvark-dns -t netavark --no-pager -o short-iso-precise';
const timelineCommand = 'node tests/harness/tools/dns-timeline.ts test-results';

const timelineStepViolations = (steps: Step[], uploadAt: number, violations: Violation[], jobId: string): void => {
	const timeline = oneStep(steps, 'dns-timeline', violations, jobId);
	if (!timeline) return;
	const { step, index } = timeline;
	const gateAt = indexOfId(steps, 'gate');
	if (gateAt < 0 || index <= gateAt) violations.push({ rule: 'timeline-order', line: 0, text: `dns-timeline is step ${index}, gate ${gateAt}: it must come after gate` });
	if (step.if !== 'always()') violations.push({ rule: 'timeline-if', line: 0, text: `dns-timeline has if: ${String(step.if)}, not always()` });
	if (step['continue-on-error'] !== true) violations.push({ rule: 'timeline-continue-on-error', line: 0, text: 'dns-timeline must have continue-on-error: true' });
	const wanted = logicalLines(step.run ?? '').find(l => l.text.includes(timelineCommand));
	if (!wanted) violations.push({ rule: 'timeline-command', line: 0, text: `dns-timeline must run \`${timelineCommand}\`` });
	else {
		if (!/--out\s+test-results\/dns-timeline\.json\b/.test(wanted.text)) violations.push({ rule: 'timeline-out', line: wanted.line, text: 'the report goes to test-results/dns-timeline.json (--out)' });
		if (!/>>\s*["']?\$\{?GITHUB_STEP_SUMMARY\}?["']?/.test(wanted.text)) violations.push({ rule: 'timeline-summary', line: wanted.line, text: 'the output goes to $GITHUB_STEP_SUMMARY' });
	}
	if (uploadAt >= 0 && index >= uploadAt) violations.push({ rule: 'before-upload', line: 0, text: 'dns-timeline must run before the upload step' });
};

const journalStepViolations = (steps: Step[], uploadAt: number, violations: Violation[], jobId: string): void => {
	const journal = oneStep(steps, 'aardvark-journal', violations, jobId);
	if (!journal) return;
	const { step, index } = journal;
	if (step.if !== 'always()') violations.push({ rule: 'journal-if', line: 0, text: `aardvark-journal has if: ${String(step.if)}, not always()` });
	const run = step.run ?? '';
	violations.push(...checkReadOnlyStep(run));
	const wanted = logicalLines(run).find(l => l.text.includes(journalCommand));
	if (!wanted) violations.push({ rule: 'journal-command', line: 0, text: `aardvark-journal must run \`${journalCommand}\`` });
	else if (!hasFallback(wanted.text)) violations.push({ rule: 'missing-fallback', line: wanted.line, text: wanted.text });
	if (uploadAt >= 0 && index >= uploadAt) violations.push({ rule: 'before-upload', line: 0, text: 'aardvark-journal must run before the upload step' });
};

const uploadIndex = (steps: Step[]): number => steps.findIndex(s => (s.uses ?? '').startsWith('actions/upload-artifact'));

// DNS2-AC2 wiring, plan row dns2-a2-01: the `dns-timeline` step.
export const checkDnsTimelineStep = (workflowText: string, jobId = 'test'): Violation[] => {
	const violations: Violation[] = [];
	const steps = loadSteps(workflowText, jobId);
	timelineStepViolations(steps, uploadIndex(steps), violations, jobId);
	return violations;
};

// Plan row dns2-a2-02: the `aardvark-journal` step.
export const checkJournalStep = (workflowText: string, jobId = 'test'): Violation[] => {
	const violations: Violation[] = [];
	const steps = loadSteps(workflowText, jobId);
	journalStepViolations(steps, uploadIndex(steps), violations, jobId);
	return violations;
};

// Plan rows dns2-a2-01 to 03: both steps, and the upload step they must precede.
export const checkDnsWiring = (workflowText: string, jobId = 'test'): Violation[] => {
	const violations: Violation[] = [];
	const steps = loadSteps(workflowText, jobId);
	const uploadAt = uploadIndex(steps);
	timelineStepViolations(steps, uploadAt, violations, jobId);
	journalStepViolations(steps, uploadAt, violations, jobId);
	if (uploadAt < 0) violations.push({ rule: 'step-count', line: 0, text: `job ${jobId} has no upload-artifact step to order against` });
	return violations;
};

export const describeViolations = (violations: Violation[]): string => violations.map(v => `[${v.rule}] line ${v.line}: ${v.text}`).join('\n');
