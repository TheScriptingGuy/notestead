// ADR-0006 R-M5-S1 §4 (M5.md M5-AC2), static: both Containerfiles declare an ARG + LABEL pair for every AC2 label, in the final
// stage (after the last FROM, so our labels override the base image's), and no ARG has a default that could look valid (an empty
// value leaves the label empty, and the gate fails it). The values come from the one CI recipe (G6, packaging/images/).
// The label keys are ADR-0006's "Artifact names and versioning" list (org.opencontainers.image.{source,revision,licenses,version,
// description} and <prefix>joplin.{web-ref,web-tag,cli-version,minor,server-tested,sync-version}): eleven, final by the R-M5-S1
// addendum (Q11; §4's three other names are void).
//   ct00  the parser's own controls: a well-formed final stage passes; an ARG with a default, a global ARG default inherited by a
//         bare stage ARG, a literal LABEL value, a label only in an earlier stage, and a missing label are each reported.
//   ct01  deploy/web/Containerfile declares every AC2 label as an ARG/LABEL pair in its final stage, no ARG defaulted.
//   ct02  packages/headless/Containerfile: the same.
import { describe, expect, test } from '@jest/globals';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { releaseLabelKeys } from '../../support/prepublish.ts';
import { findRepoRoot } from '../../support/repoRoot.ts';

const root = findRepoRoot();

interface Instruction {
	op: string;
	args: string;
}

// Instructions in order: comment lines dropped, backslash continuations joined.
const instructions = (text: string): Instruction[] => {
	const joined = text.split('\n').filter(l => !/^\s*#/.test(l)).join('\n').replace(/\\\n/g, ' ');
	return joined.split('\n').map(l => l.trim()).filter(l => l !== '').map(l => {
		const m = /^(\S+)\s*(.*)$/.exec(l) as RegExpExecArray;
		return { op: m[1].toUpperCase(), args: m[2] };
	});
};

const argDecls = (list: Instruction[]): Map<string, string | undefined> => {
	const out = new Map<string, string | undefined>();
	for (const i of list.filter(x => x.op === 'ARG')) {
		for (const token of i.args.split(/\s+/)) {
			const at = token.indexOf('=');
			if (at < 0) out.set(token, undefined);
			else out.set(token.slice(0, at), token.slice(at + 1));
		}
	}
	return out;
};

const labels = (list: Instruction[]): Map<string, string> => {
	const out = new Map<string, string>();
	for (const i of list.filter(x => x.op === 'LABEL')) {
		for (const m of i.args.matchAll(/(?:"([^"]+)"|([^\s="]+))=(?:"([^"]*)"|(\S*))/g)) out.set(m[1] ?? m[2], m[3] ?? m[4]);
	}
	return out;
};

// Problems with `keys` in a Containerfile's final stage; [] when every key is an ARG/LABEL pair with no default.
const labelProblems = (text: string, keys: string[]): string[] => {
	const all = instructions(text);
	const froms = all.map((x, n) => (x.op === 'FROM' ? n : -1)).filter(n => n >= 0);
	if (froms.length === 0) return ['no FROM'];
	const globalArgs = argDecls(all.slice(0, froms[0]));
	const final = all.slice(froms[froms.length - 1] + 1);
	const stageArgs = argDecls(final);
	const stageLabels = labels(final);
	const problems: string[] = [];
	for (const key of keys) {
		const value = stageLabels.get(key);
		if (value === undefined) {
			problems.push(`${key}: no LABEL in the final stage`);
			continue;
		}
		const ref = /^\$(?:\{([A-Za-z_][A-Za-z0-9_]*)\}|([A-Za-z_][A-Za-z0-9_]*))$/.exec(value);
		if (!ref) {
			problems.push(`${key}: the value ${JSON.stringify(value)} is not one build argument`);
			continue;
		}
		const name = ref[1] ?? ref[2];
		if (!stageArgs.has(name)) problems.push(`${key}: ARG ${name} is not declared in the final stage`);
		else if (stageArgs.get(name) !== undefined) problems.push(`${key}: ARG ${name} has a default`);
		else if (globalArgs.get(name) !== undefined) problems.push(`${key}: ARG ${name} inherits the global default`);
	}
	return problems;
};

const keys = releaseLabelKeys();
const pairs = (names: string[]): string => `ARG ${names.map((_, n) => `L${n}`).join(' ')}\nLABEL ${names.map((k, n) => `"${k}"="\${L${n}}"`).join(' \\\n\t')}\n`;

describe('R-M5-S1 §4: the Containerfiles declare every AC2 label as an ARG/LABEL pair without defaults (unit, static)', () => {
	test('ct00 the parser\'s controls: a good final stage passes; defaults, literals, earlier stages and gaps are reported', () => {
		const good = `FROM a AS build\nRUN true\nFROM b\n${pairs(keys)}`;
		const cases = {
			good: labelProblems(good, keys).length,
			defaulted: labelProblems(good.replace('ARG L0 ', 'ARG L0=x '), keys).length,
			inherited: labelProblems(`ARG L1=x\n${good}`, keys).length,
			literal: labelProblems(`${good}LABEL "${keys[2]}"="AGPL-3.0-or-later"\n`, keys).length,
			earlier: labelProblems(`FROM a\n${pairs(keys)}FROM b\nRUN true\n`, keys).length,
			missing: labelProblems(good, [...keys, 'org.example.missing']).length,
		};
		expect(cases).toEqual({ good: 0, defaulted: 1, inherited: 1, literal: 1, earlier: keys.length, missing: 1 });
	});

	test.each([
		['ct01', 'deploy/web/Containerfile'],
		['ct02', 'packages/headless/Containerfile'],
	])('%s %s declares every AC2 label as a final-stage ARG/LABEL pair, no ARG defaulted', (_id, file) => {
		expect(labelProblems(readFileSync(join(root, file), 'utf8'), keys)).toEqual([]);
	});
});
