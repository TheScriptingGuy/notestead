// SEARCH-1 M2-AC35 (docs/test-plans/SEARCH-1.md D3, H1): the search-index timeline of one attempt. Record-only: it never changes a test's verdict.
// `reduceConsole` keeps only the parsed fields of the marker lines the web app's console prints (never a raw line); `classifyTimeline` pairs the
// search-index runs, finds the target's download and decryption, and says whether the target's download or decryption overlapped the LAST index
// run that started after it (the hypothesis of SEARCH-1: such a note stays out of the FTS index until the next trigger). The clock is the
// harness's receipt timestamp of each console line (the ISO prefix); the page's own offset ("Start at 40.79s") is kept beside it.
import { writeFileSync } from 'node:fs';
import type { TestInfo } from '@playwright/test';
import { secretsFor } from '../../stack/stack.ts';
import type { StackState } from '../../stack/stack.ts';
import { redactText } from '../../support/redact.ts';
import { mergeSecrets, registeredSecrets } from '../../support/secrets.ts';

export type MarkerKind =
	| 'create-local' | 'sync-start' | 'sync-end' | 'run-start' | 'run-end' | 'fts'
	| 'decrypt-start' | 'decrypt-end' | 'decrypt-begin' | 'decrypt-skip'
	| 'query' | 'arm' | 'release' | 'heal';

// The whitelist of the stored fields: nothing else is ever copied from a line or an event (no note text, no word, no token).
export interface Marker {
	t: number;
	kind: MarkerKind;
	id?: string;
	inserted?: number;
	deleted?: number;
	page?: number;
	label?: string;
	listed?: number;
}

export interface RunInfo { start: number; end: number | null; inserted: number | null; deleted: number | null; armedAt: number }

export type Verdict = 'overlap' | 'no-overlap' | 'undetermined';

export interface TimelineExtras { passed?: boolean | null; headlessCycleMs?: number | null; webCycleMs?: number | null }

export interface Timeline {
	target: string;
	verdict: Verdict;
	reason: string | null;
	passed: boolean | null;
	runs: RunInfo[];
	run: RunInfo | null;
	targetCreateLocal: number | null;
	decryption: { start: number; end: number | null } | null;
	gapMs: number | null;
	headlessCycleMs: number | null;
	webCycleMs: number | null;
	decryptStartInRunMs: number | null;
	decryptEndAfterRunEndMs: number | null;
	events: Marker[];
}

export const RUN_DELAY_MS = 10_000;

const linePattern = /^(\d{4}-\d\d-\d\dT[\d:.]+Z) \[[a-z]+\] (.*)$/;

const pageOffset = (value: string | undefined): number | undefined => (value === undefined ? undefined : Number.parseFloat(value));

// Parsed fields only. A createLocal's id is kept only when it is the target's.
export const reduceConsole = (lines: string[], target: string): Marker[] => {
	const out: Marker[] = [];
	for (const line of lines) {
		const m = linePattern.exec(line);
		if (!m) continue;
		const t = Date.parse(m[1]);
		const message = m[2];
		let x: RegExpExecArray | null;
		if ((x = /Synchronizer: Sync: createLocal: remote exists but local does not: \(Remote ([0-9a-f]{32})\.md\)/.exec(message))) {
			out.push(x[1] === target ? { t, kind: 'create-local', id: x[1] } : { t, kind: 'create-local' });
		} else if (/: Starting scheduled sync\b/.test(message) || /^Starting scheduled sync\b/.test(message)) {
			out.push({ t, kind: 'sync-start' });
		} else if (/Synchronizer: Sync: finished:/.test(message)) {
			out.push({ t, kind: 'sync-end' });
		} else if ((x = /Performance: SearchEngine\/syncTables: (Start|End) at ([0-9.]+)s/.exec(message))) {
			out.push({ t, kind: x[1] === 'Start' ? 'run-start' : 'run-end', page: pageOffset(x[2]) });
		} else if ((x = /SearchEngine: Updated FTS table in \d+ms\. Inserted: (\d+)\. Deleted: (\d+)/.exec(message))) {
			out.push({ t, kind: 'fts', inserted: Number(x[1]), deleted: Number(x[2]) });
		} else if ((x = /Performance: DecryptionWorker\/start: (Start|End) at ([0-9.]+)s/.exec(message))) {
			out.push({ t, kind: x[1] === 'Start' ? 'decrypt-start' : 'decrypt-end', page: pageOffset(x[2]) });
		} else if (/DecryptionWorker: starting decryption\.\.\./.test(message)) {
			out.push({ t, kind: 'decrypt-begin' });
		} else if (/DecryptionWorker: cannot start because no master key/.test(message)) {
			out.push({ t, kind: 'decrypt-skip' });
		}
	}
	return out.map(stripUndefined);
};

const stripUndefined = (m: Marker): Marker => {
	const copy: Marker = { t: m.t, kind: m.kind };
	if (m.id !== undefined) copy.id = m.id;
	if (m.inserted !== undefined) copy.inserted = m.inserted;
	if (m.deleted !== undefined) copy.deleted = m.deleted;
	if (m.page !== undefined) copy.page = m.page;
	if (m.label !== undefined) copy.label = m.label;
	if (m.listed !== undefined) copy.listed = m.listed;
	return copy;
};

const sortStable = (markers: Marker[]): Marker[] => markers.map((m, i) => ({ m, i })).sort((a, b) => a.m.t - b.m.t || a.i - b.i).map(x => x.m);

const intersects = (aStart: number, aEnd: number, bStart: number, bEnd: number): boolean => aStart <= bEnd && bStart <= aEnd;

export const classifyTimeline = (markers: Marker[], target: string, extras: TimelineExtras = {}): Timeline => {
	const sorted = sortStable(markers.map(stripUndefined));
	const base = { target, passed: extras.passed ?? null, headlessCycleMs: extras.headlessCycleMs ?? null, webCycleMs: extras.webCycleMs ?? null, events: sorted };

	// the index runs: each run-start with the next run-end; the fts line inside it gives its counts
	const runs: RunInfo[] = [];
	let open: RunInfo | null = null;
	for (const m of sorted) {
		if (m.kind === 'run-start' && open === null) {
			open = { start: m.t, end: null, inserted: null, deleted: null, armedAt: m.t - RUN_DELAY_MS };
			runs.push(open);
		} else if (m.kind === 'fts' && open !== null) {
			open.inserted = m.inserted ?? null;
			open.deleted = m.deleted ?? null;
		} else if (m.kind === 'run-end' && open !== null) {
			open.end = m.t;
			open = null;
		}
	}

	const undetermined = (reason: string, createLocal: number | null = null): Timeline => ({
		...base, verdict: 'undetermined', reason, runs, run: null, targetCreateLocal: createLocal, decryption: null, gapMs: null, decryptStartInRunMs: null, decryptEndAfterRunEndMs: null,
	});

	const createIndex = sorted.findIndex(m => m.kind === 'create-local' && m.id === target);
	if (createIndex < 0) return undetermined('no target download');
	const createLocal = sorted[createIndex].t;

	// the target's decryption: the first real decryption start (not a "no master key" start) at or after its download, and the next end
	let decryption: { start: number; end: number | null } | null = null;
	for (let i = 0; i < sorted.length && decryption === null; i++) {
		const m = sorted[i];
		if (m.kind !== 'decrypt-start' || m.t < createLocal) continue;
		const next = sorted.slice(i + 1).find(n => n.kind === 'decrypt-begin' || n.kind === 'decrypt-skip' || n.kind === 'decrypt-end');
		if (next?.kind !== 'decrypt-begin') continue;
		const end = sorted.slice(i + 1).find(n => n.kind === 'decrypt-end');
		decryption = { start: m.t, end: end ? end.t : null };
	}
	if (decryption === null) return undetermined('no target decryption', createLocal);
	if (decryption.end === null) return undetermined('no target decryption end', createLocal);
	const decryptEnd = decryption.end;

	// the gap from the first download of the previous sync that downloaded something to the target's download
	const syncOf = (index: number): number => sorted.slice(0, index).filter(m => m.kind === 'sync-end').length;
	const targetSync = syncOf(createIndex);
	let gapMs: number | null = null;
	for (let s = targetSync - 1; s >= 0 && gapMs === null; s--) {
		const first = sorted.find((m, i) => m.kind === 'create-local' && syncOf(i) === s);
		if (first) gapMs = createLocal - first.t;
	}

	// the runs that could index the target: still running at its download, or later, and started within the attempt's window
	const lastQuery = sorted.filter(m => m.kind === 'query').at(-1);
	const windowEnd = lastQuery ? lastQuery.t : Number.POSITIVE_INFINITY;
	const candidates = runs.filter(r => (r.end ?? Number.POSITIVE_INFINITY) >= createLocal && r.start <= windowEnd);
	const overlapping = candidates.find(r => {
		const end = r.end ?? Number.POSITIVE_INFINITY;
		return (createLocal >= r.start && createLocal <= end) || intersects(decryption.start, decryptEnd, r.start, end);
	}) ?? null;
	const isLast = overlapping !== null && !candidates.some(r => r.start > overlapping.start);
	return {
		...base,
		verdict: overlapping !== null && isLast ? 'overlap' : 'no-overlap',
		reason: null,
		runs,
		run: overlapping,
		targetCreateLocal: createLocal,
		decryption: { start: decryption.start, end: decryptEnd },
		gapMs,
		decryptStartInRunMs: overlapping ? decryption.start - overlapping.start : null,
		decryptEndAfterRunEndMs: overlapping && overlapping.end !== null ? decryptEnd - overlapping.end : null,
	};
};

export interface SearchTimelineInput {
	lines: string[];
	target: string;
	// the test's own events (query, arm, release, heal), stamped on the same clock with Date.now()
	testEvents: Marker[];
	extras?: TimelineExtras;
}

type TimelineInfo = Pick<TestInfo, 'outputPath' | 'attach' | 'annotations'>;

// Writes `search-index-timeline.json` into the test's output dir and attaches it, redacted. It never throws: any error becomes the annotation
// `search-timeline-error`, so a failing recorder cannot change the test's verdict.
export const writeSearchTimeline = async (testInfo: TimelineInfo, stack: StackState, input: SearchTimelineInput): Promise<void> => {
	try {
		const markers = [...reduceConsole(input.lines, input.target), ...input.testEvents];
		const timeline = classifyTimeline(markers, input.target, input.extras);
		const text = redactText(`${JSON.stringify(timeline, null, 2)}\n`, mergeSecrets(secretsFor(stack), registeredSecrets()));
		const path = testInfo.outputPath('search-index-timeline.json');
		writeFileSync(path, text);
		await testInfo.attach('search-index-timeline.json', { path, contentType: 'application/json' });
	} catch (error) {
		const first = String((error as Error)?.message ?? error).split('\n')[0];
		testInfo.annotations.push({ type: 'search-timeline-error', description: redactText(first).slice(0, 300) });
	}
};
