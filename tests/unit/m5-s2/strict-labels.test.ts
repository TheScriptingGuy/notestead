// ADR-0006 R-M5-S2 §2 (M5.md M5-AC5's R-M5-S2 bullet): strict labels. Both Containerfiles declare, through the same ARG/LABEL
// mechanism and the one CI recipe as R-M5-S1 §4, four more org.opencontainers.image.* labels with these values:
//   title `Notestead web for Joplin (unofficial)` / `Notestead headless for Joplin (unofficial)`, vendor `TheScriptingGuy`,
//   url `https://github.com/TheScriptingGuy/notestead`, documentation `https://github.com/TheScriptingGuy/notestead#readme`.
//   lv01  each Containerfile's final stage has a LABEL for title, vendor, url and documentation whose value is one build argument,
//         declared there without a default.
//   lv02  the recipe (`node packaging/images/build-image.ts <kind> --print-build-args`) gives exactly those values per kind, and the
//         Containerfile's LABEL for each key names the build argument that carries it.
// ri03 (tests/contract/m5-s2) checks the same values on the real images.
import { describe, expect, test } from '@jest/globals';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { strictLabels } from '../../support/m5s2.ts';
import { findRepoRoot } from '../../support/repoRoot.ts';

const root = findRepoRoot();
const files = { web: 'deploy/web/Containerfile', headless: 'packages/headless/Containerfile' } as const;
const keys = ['title', 'vendor', 'url', 'documentation'].map(k => `org.opencontainers.image.${k}`);

// The final stage's LABEL key → ARG name, and its ARG declarations (name → default or undefined).
const finalStage = (text: string): { labels: Map<string, string | undefined>; args: Map<string, string | undefined> } => {
	const lines = text.split('\n').filter(l => !/^\s*#/.test(l)).join('\n').replace(/\\\n/g, ' ').split('\n');
	const lastFrom = lines.map((l, n) => (/^\s*FROM\s/i.test(l) ? n : -1)).filter(n => n >= 0).pop() ?? 0;
	const labels = new Map<string, string | undefined>();
	const args = new Map<string, string | undefined>();
	for (const l of lines.slice(lastFrom + 1)) {
		const a = /^\s*ARG\s+(.*)$/i.exec(l);
		if (a) for (const tok of a[1].trim().split(/\s+/)) args.set(tok.split('=')[0], tok.includes('=') ? tok.slice(tok.indexOf('=') + 1) : undefined);
		const lb = /^\s*LABEL\s+(.*)$/i.exec(l);
		if (lb) for (const m of lb[1].matchAll(/(?:"([^"]+)"|([^\s="]+))=(?:"([^"]*)"|(\S*))/g)) labels.set(m[1] ?? m[2], /^\$\{?([A-Za-z_][A-Za-z0-9_]*)\}?$/.exec(m[3] ?? m[4] ?? '')?.[1]);
	}
	return { labels, args };
};

const printed = (kind: 'web' | 'headless'): Map<string, string> => {
	const r = spawnSync(process.execPath, [join(root, 'packaging', 'images', 'build-image.ts'), kind, '--print-build-args', '--version', '9.9.9'], { cwd: root, encoding: 'utf8', timeout: 60_000, killSignal: 'SIGKILL' });
	if (r.status !== 0) throw new Error(`build-image.ts ${kind} --print-build-args failed (exit ${r.status}): ${r.stderr}`);
	return new Map(r.stdout.trim().split('\n').map(l => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1)]));
};

describe('R-M5-S2 §2 strict labels: title, vendor, url and documentation are ours, from the recipe (unit, static)', () => {
	test.each(Object.entries(files))('lv01 %s: the four labels are final-stage ARG/LABEL pairs without defaults', (_kind, file) => {
		const { labels, args } = finalStage(readFileSync(join(root, file), 'utf8'));
		const problems = keys.flatMap(k => {
			const arg = labels.get(k);
			if (!labels.has(k)) return [`${k}: no LABEL`];
			if (arg === undefined) return [`${k}: not one build argument`];
			if (!args.has(arg)) return [`${k}: ARG ${arg} not declared in the final stage`];
			return args.get(arg) === undefined ? [] : [`${k}: ARG ${arg} has a default`];
		});
		expect(problems).toEqual([]);
	});

	test.each(['web', 'headless'] as const)('lv02 %s: the recipe gives the ruled values to the arguments those labels name', kind => {
		const { labels } = finalStage(readFileSync(join(root, files[kind]), 'utf8'));
		const values = printed(kind);
		const got = Object.fromEntries(keys.map(k => [k, values.get(labels.get(k) ?? '') ?? null]));
		expect(got).toEqual(strictLabels(kind));
	});
});
