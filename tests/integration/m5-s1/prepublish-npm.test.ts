// M5-S1 pre-publish gate on the MCP npm tarball (docs/test-plans/M5-S1.md; M5.md M5-AC1 (a)-(d), (f), (g); ADR-0006 R-M5 §1,
// R-M5-S7 §4, §8, §12). `corepack yarn check:prepublish npm <tgz> --upstream-repo <git> --upstream-commit <sha>` (seam G1).
// Each NEG is the passing base (np00) with one change, and must fail with exactly that rule's tag (G2); np00 and the controls pass.
//   np00     control: the base tarball (notestead-mcp, AGPL LICENSE, the notice in README and description, a JS bin) passes.
//   np-a     NEG a file byte-identical to an upstream icon fails (a), naming the file and the upstream path. np-a-ctl: a copy of a
//            non-icon upstream file passes.
//   np-b1    NEG no LICENSE fails (b). np-b2 NEG a LICENSE that is not the AGPL text fails (b). np-b3 NEG a LICENSE only at
//            package/docs/LICENSE fails (b): the place is package/LICENSE (R-M5-S1 §5).
//   np-c1    NEG a README without the notice fails (c). np-c2 NEG a description without the notice fails (c).
//   np-d1    NEG name `joplin-mcp` fails (d). np-d2 NEG name `@joplin/mcp` fails (d). np-d3 NEG `@someone/joplin-mcp` fails (d)
//            (R-M5-S1 §9: any segment). np-d-ctl `notestead-mcp-for-joplin` passes.
//   np-f1    NEG a bin that is a .ts file fails (f). np-f2 NEG a JS bin that imports a .ts module fails (f), naming the module.
//   np-g1    NEG `dependencies` naming the workspace `headless` fails (g), naming it; the gate does not install it (G4).
//   np-g2    NEG `peerDependencies` naming `web-build` fails (g).
//   np-real  the real `corepack yarn pack` of packages/mcp passes (the npm registry for its production dependencies, strategy §3).
import { afterAll, describe, expect, jest, test } from '@jest/globals';
import { join } from 'node:path';
import { npmScratch, yarnPack } from '../../support/npmPackage.ts';
import {
	fakeUpstream, findings, makeNpmTarball, npmBaseManifest, repo, repoLicense, runGate, scratch, upstreamArgs, verdict,
} from '../../support/prepublish.ts';
import type { NpmSpec } from '../../support/prepublish.ts';

jest.setTimeout(10 * 60_000);

const s = scratch('npm');
const upstream = fakeUpstream(s);

const gate = (spec: NpmSpec) => runGate(['npm', makeNpmTarball(s, spec), ...upstreamArgs(upstream)]);
const mit = 'MIT License\n\nCopyright (c) fixture\n\nPermission is hereby granted, free of charge, …\n';
const withFiles = (extra: string[]): Record<string, unknown> => ({ files: [...(npmBaseManifest().files as string[]), ...extra] });

const negatives: { id: string; rule: string; spec: NpmSpec; names?: string[] }[] = [
	{ id: 'np-a', rule: 'M5-AC1 (a)', spec: { manifest: withFiles(['assets']), files: { 'assets/logo.png': upstream.icon.bytes } }, names: ['assets/logo.png', upstream.icon.path] },
	{ id: 'np-b1', rule: 'M5-AC1 (b)', spec: { files: { LICENSE: null } }, names: ['LICENSE'] },
	{ id: 'np-b2', rule: 'M5-AC1 (b)', spec: { files: { LICENSE: mit } }, names: ['LICENSE'] },
	{ id: 'np-b3', rule: 'M5-AC1 (b)', spec: { manifest: withFiles(['docs']), files: { LICENSE: null, 'docs/LICENSE': repoLicense() } }, names: ['LICENSE'] },
	{ id: 'np-c1', rule: 'M5-AC1 (c)', spec: { files: { 'README.md': '# notestead-mcp\n\nAn MCP server.\n' } }, names: ['README'] },
	{ id: 'np-c2', rule: 'M5-AC1 (c)', spec: { manifest: { description: 'An MCP server for notes' } }, names: ['description'] },
	{ id: 'np-d1', rule: 'M5-AC1 (d)', spec: { manifest: { name: 'joplin-mcp' }, fileName: 'joplin-mcp-9.9.9-m5s1.tgz' }, names: ['joplin-mcp'] },
	{ id: 'np-d2', rule: 'M5-AC1 (d)', spec: { manifest: { name: '@joplin/mcp' } }, names: ['@joplin/mcp'] },
	{ id: 'np-d3', rule: 'M5-AC1 (d)', spec: { manifest: { name: '@someone/joplin-mcp' } }, names: ['@someone/joplin-mcp'] },
	{ id: 'np-f1', rule: 'M5-AC1 (f)', spec: { manifest: { bin: 'cli.ts', files: ['cli.ts', 'LICENSE', 'README.md'] }, files: { 'cli.mjs': null, 'cli.ts': `#!/usr/bin/env node\nconst arg: string = process.argv[2] ?? '';\nprocess.stdout.write(arg === '--version' ? '9.9.9-m5s1\\n' : 'usage\\n');\n` } }, names: ['cli.ts'] },
	{ id: 'np-f2', rule: 'M5-AC1 (f)', spec: { manifest: withFiles(['lib.ts']), files: { 'cli.mjs': `#!/usr/bin/env node\nimport { version } from './lib.ts';\nprocess.stdout.write(process.argv[2] === '--version' ? \`\${version}\\n\` : 'usage\\n');\n`, 'lib.ts': 'export const version: string = \'9.9.9-m5s1\';\n' } }, names: ['lib.ts'] },
	{ id: 'np-g1', rule: 'M5-AC1 (g)', spec: { manifest: { dependencies: { headless: '0.0.0' } } }, names: ['headless'] },
	{ id: 'np-g2', rule: 'M5-AC1 (g)', spec: { manifest: { peerDependencies: { 'web-build': '*' } } }, names: ['web-build'] },
];

describe('M5-AC1 check:prepublish on the npm tarball (integration)', () => {
	afterAll(() => s.cleanup());

	test('np00 control: the base tarball passes (exit 0, no finding)', () => {
		const g = gate({});
		expect({ ...verdict(g), output: g.status === 0 ? '' : g.output }).toEqual({ status: 0, rules: [], output: '' });
	});

	test.each(negatives)('$id NEG fails with exactly $rule, naming the cause', ({ rule, spec, names }) => {
		const g = gate(spec);
		expect({ ...verdict(g), output: g.rules.length === 1 && g.rules[0] === rule ? '' : g.output }).toEqual({ status: 1, rules: [rule], output: '' });
		const lines = findings(g, rule).join('\n');
		for (const n of names ?? []) expect({ rule, names: n, found: lines.includes(n) }).toEqual({ rule, names: n, found: true });
	});

	test('np-a-ctl control: a copy of an upstream file that is no icon, screenshot or replaced binary passes', () => {
		const g = gate({ manifest: withFiles(['robots.txt']), files: { 'robots.txt': upstream.other.bytes } });
		expect(verdict(g)).toEqual({ status: 0, rules: [] });
	});

	test('np-d-ctl control: a name that contains joplin but does not start with it passes', () => {
		const g = gate({ manifest: { name: 'notestead-mcp-for-joplin' } });
		expect(verdict(g)).toEqual({ status: 0, rules: [] });
	});

	test('np-real the real corepack yarn pack of packages/mcp passes', () => {
		const npm = npmScratch('m5s1-real');
		try {
			const packed = yarnPack(join(repo, 'packages', 'mcp'), npm, 'notestead-mcp');
			const g = runGate(['npm', packed.tarball, ...upstreamArgs(upstream)], npm.env);
			expect({ ...verdict(g), output: g.status === 0 ? '' : g.output }).toEqual({ status: 0, rules: [], output: '' });
		} finally {
			npm.remove();
		}
	});
});
