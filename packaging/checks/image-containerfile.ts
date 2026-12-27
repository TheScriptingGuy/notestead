// `check:image containerfile headless <Containerfile>` (M5-S2 seam I1; ADR-0009 A4; ADR-0006 R-M5 §4; M5.md M5-AC20): the sqlite3 binding
// is compiled from source in a build stage, never downloaded as a prebuilt binary.
//   M5-AC20 (build-from-source)  a build stage (any stage before the last) installs the dependencies with npm_config_build_from_source=true
//                                (an ENV before the install, or inline on it).
//   M5-AC20 (toolchain)          the compiler toolchain (python3, make, g++) is installed in a build stage and never in the final stage.
// Node's type stripping runs it: erasable syntax only.
import { readFileSync } from 'node:fs';
import { UsageError } from './common.ts';

interface Stage {
	runs: string[];
	// The npm_config_build_from_source value in effect before each RUN (from ENV lines), parallel to `runs`.
	envBefore: (string | undefined)[];
}

const toolchain = ['python3', 'python', 'make', 'g++', 'gcc', 'build-essential', 'node-gyp'];
const installCommand = /\b(yarn\s+(install|workspaces\s+focus)|npm\s+(ci|install|i)\b|pnpm\s+install)/;

const parseStages = (text: string): Stage[] => {
	const lines = text.replace(/\\\r?\n/g, ' ').split('\n').filter(l => !/^\s*#/.test(l));
	const stages: Stage[] = [];
	let env: string | undefined;
	for (const line of lines) {
		if (/^\s*FROM\s/i.test(line)) {
			stages.push({ runs: [], envBefore: [] });
			env = undefined;
			continue;
		}
		const current = stages[stages.length - 1];
		if (!current) continue;
		const e = /^\s*ENV\s+(.*)$/i.exec(line);
		if (e) {
			const m = /npm_config_build_from_source(?:=|\s+)("?)([^\s"]+)\1/i.exec(e[1]);
			if (m) env = m[2];
		}
		const r = /^\s*RUN\s+(.*)$/i.exec(line);
		if (r) {
			current.runs.push(r[1]);
			current.envBefore.push(env);
		}
	}
	return stages;
};

const installed = (runs: string[]): string[] => {
	const found = new Set<string>();
	for (const run of runs) {
		for (const m of run.matchAll(/\b(?:apt-get|apt)\s+install\b([^&;|]*)|\bapk\s+add\b([^&;|]*)/g)) {
			for (const tok of (m[1] ?? m[2] ?? '').split(/\s+/)) if (toolchain.includes(tok.replace(/^python3?(-.*)?$/, 'python3'))) found.add(tok);
		}
	}
	return [...found];
};

export const checkContainerfile = (kind: string, path: string): string[] => {
	if (kind !== 'headless') throw new UsageError(`unknown kind ${JSON.stringify(kind)}; only headless builds a native binding`);
	let text: string;
	try {
		text = readFileSync(path, 'utf8');
	} catch {
		throw new UsageError(`${path} cannot be read`);
	}
	const stages = parseStages(text);
	if (stages.length < 2) return ['M5-AC20 (build-from-source): the Containerfile has no separate build stage; the installs and the toolchain must not be in the final stage'];
	const build = stages.slice(0, -1);
	const final = stages[stages.length - 1];
	const lines: string[] = [];
	const ok = build.some(s => s.runs.some((run, n) => {
		if (!installCommand.test(run)) return false;
		const inline = /npm_config_build_from_source=([^\s"]+)/i.exec(run);
		return (inline ? inline[1] : s.envBefore[n]) === 'true';
	}));
	if (!ok) lines.push('M5-AC20 (build-from-source): no build stage installs the dependencies with npm_config_build_from_source=true (an ENV before the install, or inline on it), so sqlite3 could fetch a prebuilt binary');
	const inBuild = new Set(build.flatMap(s => installed(s.runs)));
	for (const need of ['python3', 'make', 'g++']) {
		if (!inBuild.has(need) && !inBuild.has('build-essential')) lines.push(`M5-AC20 (toolchain): no build stage installs ${need}, which compiling sqlite3 needs`);
	}
	for (const tool of installed(final.runs)) lines.push(`M5-AC20 (toolchain): the final stage installs ${tool}; the compiler toolchain belongs in the build stage only`);
	return lines;
};
