// M5-AC6 npm tarball SBOM and M5-AC7 stdio entry (docs/test-plans/M5-S3.md ns, nx rows; M5.md M5-AC6 "the npm tarball SBOM follows
// the M5-AC5 closure rule", M5-AC5 / R-M5 §3: the SBOM lists the production dependency closure from yarn.lock, a missing package
// fails naming it; M5-AC7 "The stdio entry starts with `npx notestead-mcp --help`"). The tarball is the release's: packages/mcp packed
// with `corepack yarn pack` (R-M5-S7 §6). Seam R8, the SBOM generator:
//   corepack yarn release:npm-sbom <tgz> --out <spdx.json>   an SPDX 2.3 JSON document describing notestead-mcp at the tarball's
//   version, every npm package with a `purl` external ref (pkg:npm/<name>@<version>), as BuildKit's scanner writes them (M5-S2).
// The expected set is QA's oracle (tests/support/closure.ts, hx-cl in M5-S2), the production closure of notestead-mcp for this arch.
// The check the release runs on it is M5-S2's `check:image sbom <spdx.json> --workspace notestead-mcp` (ci-cd, M5-AC5).
//   ns01 the document is SPDX-2.3 and describes notestead-mcp at the packed version.
//   ns02 every package of the oracle's closure is listed (by purl), so the generator reads the real dependency tree.
//   ns03 `check:image sbom … --workspace notestead-mcp` accepts it (exit 0).
//   ns-n1 NEG the generated document with one closure package (ajv@8.20.0, the SDK's transitive) removed: the check exits 1,
//         naming it.
//   nx01 (M5-AC7) the packed tarball installed with npm runs `npx --no-install notestead-mcp --help`: exit 0, the usage text, and the
//        unofficial notice. Registry `npx` waits for the first publish (M5-S5 smoke).
import { afterAll, beforeAll, describe, expect, jest, test } from '@jest/globals';
import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { key, productionClosure } from '../../support/closure.ts';
import { npmInstallTarball, npmScratch, yarnPack } from '../../support/npmPackage.ts';
import type { Packed } from '../../support/npmPackage.ts';
import { repo, runRelease, shown } from '../../support/releaseCli.ts';

jest.setTimeout(20 * 60_000);

const cpu = process.arch === 'arm64' ? 'arm64' : 'x64';
const scratch = npmScratch('m5s3-npm-sbom');
let packed: Packed | undefined;
let packError: Error | undefined;
const tgz = (): Packed => {
	if (!packed) throw packError ?? new Error('packages/mcp was not packed');
	return packed;
};

interface Spdx { spdxVersion?: string; documentDescribes?: string[]; packages?: { SPDXID?: string; name?: string; versionInfo?: string; externalRefs?: { referenceType?: string; referenceLocator?: string }[] }[]; relationships?: { spdxElementId?: string; relatedSpdxElement?: string; relationshipType?: string }[] }
const purls = (d: Spdx): Set<string> => new Set((d.packages ?? []).flatMap(p => (p.externalRefs ?? []).filter(r => r.referenceType === 'purl').map(r => r.referenceLocator ?? '')).map(l => {
	const m = /^pkg:npm\/(.+)@([^@?#]+)(?:[?#].*)?$/.exec(l);
	return m ? `${decodeURIComponent(m[1])}@${decodeURIComponent(m[2])}` : '';
}).filter(x => x !== ''));

let sbomPath = '';
const sbom = (): { path: string; doc: Spdx } => {
	if (!sbomPath) {
		const out = join(scratch.dir('sbom'), 'notestead-mcp.spdx.json');
		const r = runRelease('release:npm-sbom', 'M5-AC6', [tgz().tarball, '--out', out]);
		expect(shown(r, 0)).toEqual({ status: 0 });
		sbomPath = out;
	}
	return { path: sbomPath, doc: JSON.parse(readFileSync(sbomPath, 'utf8')) as Spdx };
};
const check = (path: string): { status: number | null; output: string } => {
	const r = spawnSync('corepack', ['yarn', 'check:image', 'sbom', path, '--workspace', 'notestead-mcp'], { cwd: repo, encoding: 'utf8', env: { ...process.env, FORCE_COLOR: '0' }, timeout: 5 * 60_000, killSignal: 'SIGKILL' });
	return { status: r.status, output: `${r.stdout}\n${r.stderr}` };
};

describe('M5-S3 the packed notestead-mcp tarball', () => {
	afterAll(() => scratch.remove());
	beforeAll(() => {
		try {
			packed = yarnPack(join(repo, 'packages', 'mcp'), scratch, 'mcp');
		} catch (e) {
			packError = e as Error;
		}
	});

	describe('the npm tarball SBOM (M5-AC6)', () => {
		test('ns01 SPDX 2.3, describing notestead-mcp at the packed version', () => {
			const { doc } = sbom();
			const version = String(tgz().manifest.version);
			const described = new Set([...(doc.documentDescribes ?? []), ...(doc.relationships ?? []).filter(r => r.relationshipType === 'DESCRIBES').map(r => r.relatedSpdxElement ?? '')]);
			const subject = (doc.packages ?? []).filter(p => described.has(p.SPDXID ?? '')).map(p => `${p.name}@${p.versionInfo}`);
			expect({ spdxVersion: doc.spdxVersion, subject }).toEqual({ spdxVersion: 'SPDX-2.3', subject: [`notestead-mcp@${version}`] });
		});

		test('ns02 every package of the production closure is listed', () => {
			const listed = purls(sbom().doc);
			const closure = productionClosure('notestead-mcp', cpu);
			expect({ size: closure.length > 0, missing: closure.map(key).filter(k => !listed.has(k)) }).toEqual({ size: true, missing: [] });
		});

		test('ns03 check:image sbom --workspace notestead-mcp accepts it', () => {
			const r = check(sbom().path);
			expect({ status: r.status, output: r.status === 0 ? '' : r.output.slice(-3000) }).toEqual({ status: 0, output: '' });
		});

		test('ns-n1 NEG one closure package removed: the check fails, naming it', () => {
			const { doc } = sbom();
			const victim = 'ajv@8.20.0';
			expect(productionClosure('notestead-mcp', cpu).map(key)).toContain(victim);
			const drop = (doc.packages ?? []).filter(p => (p.externalRefs ?? []).some(r => r.referenceType === 'purl' && /^pkg:npm\/ajv@8\.20\.0(?:[?#].*)?$/.test(r.referenceLocator ?? ''))).map(p => p.SPDXID);
			expect(drop.length).toBeGreaterThan(0);
			const cut: Spdx = { ...doc, packages: (doc.packages ?? []).filter(p => !drop.includes(p.SPDXID)), relationships: (doc.relationships ?? []).filter(r => !drop.includes(r.spdxElementId) && !drop.includes(r.relatedSpdxElement)) };
			const path = join(scratch.dir('ns-n1'), 'cut.spdx.json');
			writeFileSync(path, JSON.stringify(cut));
			const r = check(path);
			expect({ status: r.status, names: r.output.split('\n').some(l => l.startsWith('M5-AC5 (closure):') && l.includes(victim)) }).toEqual({ status: 1, names: true });
		});
	});

	describe('the stdio entry (M5-AC7)', () => {
		test('nx01 npx --no-install notestead-mcp --help from the installed tarball', async () => {
			const into = scratch.dir('nx01');
			writeFileSync(join(into, 'package.json'), '{"private":true}\n');
			await npmInstallTarball(tgz().tarball, into, scratch, { packageName: 'notestead-mcp' });
			const r = spawnSync('npx', ['--no-install', 'notestead-mcp', '--help'], { cwd: into, env: scratch.env, encoding: 'utf8', timeout: 2 * 60_000, killSignal: 'SIGKILL' });
			const out = `${r.stdout}\n${r.stderr}`;
			expect({ status: r.status, usage: /usage/i.test(r.stdout), unofficial: /unofficial/i.test(out), output: r.status === 0 ? '' : out.slice(-2000) }).toEqual({ status: 0, usage: true, unofficial: true, output: '' });
		});
	});
});
