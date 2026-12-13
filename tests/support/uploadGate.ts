// The upload gate (M1-S8 C1-R2, review M1-S6a-r1 C1-R2 and M1-S7-r1; docs/test-plans/M1-S8.md §C1-R2). CI runs it
// (`node tests/harness/upload-gate.ts`, if: always()) after the test steps and uploads test-results/ and
// playwright-report/ only when it succeeded. It makes the result trees safe to publish even when a run was killed
// before the redacting reporter finished (a job timeout or cancellation ends in SIGKILL):
// 1. leftover secret registries (nst-secrets-*/secrets.jsonl in the temp dir: a killed run never removed its own) are
//    read, for step 4, and then removed;
// 2. every Playwright run under the roots whose `redaction-pending.json` has no `redaction-complete.json` beside it
//    (tests/e2e/support/redactingReporter.ts writes both) loses everything that marker lists: its output dir (traces,
//    attachments) and its HTML, JUnit and JSON reports. Without a usable list, everything in the run's directory except
//    its `stack/` logs (redacted when written) goes;
// 3. every `planted.json` (the self-tests' planted secrets, review M1-S6-r1 C5) and every raw `.playwright-artifacts-*`
//    directory (trace chunks a killed worker left) is removed;
// 3b. every plugin archive (M2-AC28; docs/test-plans/M2-S12a.md ug-jpl-*) is removed, hidden or not: a file that is one by its
//    content (tests/support/pluginArchiveScan.ts) or by a .jpl name, and a zip (a trace) holding one, whole;
// 4. every remaining, non-hidden file is redacted with the leftover secrets and the token=/credential-header patterns
//    (tests/support/redact.ts; zips entry by entry). A file that cannot be redacted is removed.
// 5. a value-free summary is written (default <first root>/upload-gate.json).
// Hidden files and directories are not redacted: upload-artifact leaves them out by default, and e2e.yml must not turn
// that off (M1-S8-E08). Shared by Jest (CommonJS) and Node (ESM): no __dirname, no import.meta.
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { isZip, looksLikeText, redactBuffer } from './redact.ts';
import type { KnownSecret } from './redact.ts';
import { findRepoRoot } from './repoRoot.ts';
import { isPluginArchive } from './pluginArchiveScan.ts';
import { mergeSecrets, readSecretsFile } from './secrets.ts';
import { readZip } from './zip.ts';

export const pendingMarker = 'redaction-pending.json';
export const completeMarker = 'redaction-complete.json';

export interface UploadGateOptions {
	// the trees to make safe (CI: test-results and playwright-report)
	roots: string[];
	// where leftover secret registries (nst-secrets-*/secrets.jsonl) are looked for (default: the OS temp dir)
	secretsDirs?: string[];
	// the value-free summary (default: <first root>/upload-gate.json)
	summaryFile?: string;
}

export interface GateRun {
	// the directory holding the run's markers, relative to the current directory
	dir: string;
	complete: boolean;
	// what was removed because the run did not finish its redaction (relative paths)
	removed: string[];
}

export interface UploadGateSummary {
	runs: GateRun[];
	plantedRemoved: number;
	artifactDirsRemoved: number;
	filesRedacted: number;
	// the files whose values redaction changed (relative paths, no values)
	redacted: string[];
	filesRemoved: number;
	registries: number;
	// the plugin archives removed (relative paths): plugin files and zips holding one (M2-AC28)
	pluginArchivesRemoved: string[];
}

const uid = (): number => process.getuid?.() ?? -1;
const rel = (p: string): string => relative(process.cwd(), p) || '.';
const isInside = (base: string, p: string): boolean => {
	const r = relative(base, p);
	return r === '' || (!r.startsWith(`..${sep}`) && r !== '..' && !r.startsWith(sep));
};

// Every entry under `dir` (files and directories, symlinks not followed), depth first.
const entries = (dir: string): { path: string; isDir: boolean; name: string }[] => {
	let names: string[];
	try {
		names = readdirSync(dir);
	} catch {
		return [];
	}
	return names.flatMap(name => {
		const path = join(dir, name);
		let isDir = false;
		try {
			const st = lstatSync(path);
			isDir = st.isDirectory();
		} catch {
			return [];
		}
		return [{ path, isDir, name }, ...(isDir ? entries(path) : [])];
	});
};

const leftoverRegistries = (dirs: string[]): string[] => dirs.flatMap(dir => {
	let names: string[];
	try {
		names = readdirSync(dir);
	} catch {
		return [];
	}
	return names.filter(n => n.startsWith('nst-secrets-')).map(n => join(dir, n)).filter(d => {
		try {
			const st = lstatSync(d);
			return st.isDirectory() && (uid() < 0 || st.uid === uid()) && existsSync(join(d, 'secrets.jsonl'));
		} catch {
			return false;
		}
	});
});

const pendingPaths = (marker: string): string[] | undefined => {
	try {
		const parsed = JSON.parse(readFileSync(marker, 'utf8')) as { paths?: unknown };
		if (!Array.isArray(parsed.paths) || !parsed.paths.every(p => typeof p === 'string')) return undefined;
		return parsed.paths as string[];
	} catch {
		return undefined;
	}
};

// True when redaction changed nothing but formatting (Finding F1): redactBuffer re-serialises JSON documents and JSON
// lines, so byte equality is too strict. Zips are compared entry by entry, JSON by value, everything else by bytes.
const parsesTo = (text: string): unknown => {
	try {
		return JSON.parse(text);
	} catch {
		return undefined;
	}
};
const sameJson = (a: string, b: string): boolean => {
	const pa = parsesTo(a);
	return pa !== undefined && JSON.stringify(pa) === JSON.stringify(parsesTo(b));
};
export const sameContent = (a: Buffer, b: Buffer): boolean => {
	if (a.equals(b)) return true;
	if (isZip(a) && isZip(b)) {
		const ea = readZip(a);
		const eb = readZip(b);
		return ea.length === eb.length && ea.every((e, i) => e.name === eb[i].name && sameContent(e.data, eb[i].data));
	}
	if (!looksLikeText(a) || !looksLikeText(b)) return false;
	const ta = a.toString('utf8');
	const tb = b.toString('utf8');
	if (sameJson(ta.trim(), tb.trim())) return true;
	const la = ta.split('\n');
	const lb = tb.split('\n');
	return la.length === lb.length && la.every((line, i) => line === lb[i] || sameJson(line.trim(), lb[i].trim()));
};

// Playwright's trace viewer, which the HTML reporter copies verbatim into <report>/trace/: its code contains `cookie=`,
// which the header pattern would rewrite (M1-S8 F2). A file there is left alone only while it is byte-identical to
// the packaged viewer file of the same name; anything else under trace/ is redacted like any file (review M1-S6a-r1
// C1-R4).
const viewerDir = (): string => join(findRepoRoot(), 'node_modules', 'playwright-core', 'lib', 'vite', 'traceViewer');
export const isPackagedViewerFile = (path: string, data: Buffer): boolean => {
	const marker = `${sep}trace${sep}`;
	const at = path.lastIndexOf(marker);
	if (at < 0) return false;
	try {
		return readFileSync(join(viewerDir(), path.slice(at + marker.length))).equals(data);
	} catch {
		return false;
	}
};

// A plugin archive by name or content, or a zip with such an entry (a trace's resources keep a downloaded file's bytes).
const holdsPluginArchive = (name: string, data: Buffer): boolean => {
	if (/\.jpl$/i.test(name) || isPluginArchive(data)) return true;
	if (!isZip(data)) return false;
	try {
		return readZip(data).some(entry => holdsPluginArchive(entry.name, entry.data));
	} catch {
		return false;
	}
};

export const runUploadGate = (opts: UploadGateOptions): UploadGateSummary => {
	const roots = opts.roots.map(r => resolve(r));
	const present = roots.filter(r => existsSync(r));
	const summary: UploadGateSummary = { runs: [], plantedRemoved: 0, artifactDirsRemoved: 0, filesRedacted: 0, redacted: [], filesRemoved: 0, registries: 0, pluginArchivesRemoved: [] };

	// 1. Leftover registries.
	const registries = leftoverRegistries(opts.secretsDirs ?? [tmpdir()]);
	const secrets: KnownSecret[] = mergeSecrets(...registries.map(d => readSecretsFile(join(d, 'secrets.jsonl'))));
	summary.registries = registries.length;

	const remove = (p: string): boolean => {
		if (!existsSync(p)) return false;
		rmSync(p, { recursive: true, force: true });
		return true;
	};

	// 2. Runs whose redaction did not complete.
	for (const root of present) {
		for (const e of entries(root).filter(x => !x.isDir && x.name === pendingMarker)) {
			const dir = dirname(e.path);
			const complete = existsSync(join(dir, completeMarker));
			const run: GateRun = { dir: rel(dir), complete, removed: [] };
			if (!complete) {
				const listed = pendingPaths(e.path);
				const targets = listed
					? listed.map(p => resolve(p)).filter(p => roots.some(r => isInside(r, p)))
					: readdirSync(dir).filter(n => n !== 'stack' && n !== pendingMarker).map(n => join(dir, n));
				for (const t of targets) if (remove(t)) run.removed.push(rel(t));
				summary.filesRemoved += run.removed.length;
			}
			summary.runs.push(run);
		}
	}

	// 3. planted.json and raw trace chunks.
	for (const root of present) {
		for (const e of entries(root)) {
			if (!existsSync(e.path)) continue;
			if (!e.isDir && e.name === 'planted.json' && remove(e.path)) summary.plantedRemoved++;
			if (e.isDir && e.name.startsWith('.playwright-artifacts-') && remove(e.path)) summary.artifactDirsRemoved++;
		}
	}

	// 3b. Plugin archives: never uploaded, whatever their name (M2-AC28).
	for (const root of present) {
		for (const e of entries(root)) {
			if (e.isDir || !existsSync(e.path)) continue;
			if (holdsPluginArchive(e.name, readFileSync(e.path)) && remove(e.path)) summary.pluginArchivesRemoved.push(rel(e.path));
		}
	}

	// 4. Redact everything that is left and would be uploaded (hidden entries are not uploaded).
	for (const root of present) {
		for (const e of entries(root)) {
			if (e.isDir || !existsSync(e.path)) continue;
			if (relative(root, e.path).split(sep).some(part => part.startsWith('.'))) continue;
			try {
				const before = readFileSync(e.path);
				if (isPackagedViewerFile(e.path, before)) continue;
				const after = redactBuffer(before, secrets);
				if (!sameContent(before, after)) {
					writeFileSync(e.path, after);
					summary.filesRedacted++;
					summary.redacted.push(rel(e.path));
				}
			} catch {
				rmSync(e.path, { force: true });
				summary.filesRemoved++;
			}
		}
	}

	// Registries are removed once used: their values have been applied.
	for (const d of registries) rmSync(d, { recursive: true, force: true });

	// 5. The value-free summary.
	const summaryFile = resolve(opts.summaryFile ?? join(roots[0] ?? process.cwd(), 'upload-gate.json'));
	mkdirSync(dirname(summaryFile), { recursive: true });
	writeFileSync(summaryFile, `${JSON.stringify({ ...summary, at: new Date().toISOString(), roots: roots.map(rel) }, null, 2)}\n`);
	return summary;
};
