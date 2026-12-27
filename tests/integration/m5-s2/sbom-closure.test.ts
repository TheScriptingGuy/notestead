// M5-S2 the SBOM closure rule (docs/test-plans/M5-S2.md; M5.md M5-AC5 R-M5 §3, C-P3: "each SBOM lists the artifact's whole
// production dependency closure from yarn.lock (the MCP SDK's transitive packages included), compared with `corepack yarn info
// --recursive --json`. NEG: a fixture SBOM missing one package fails, naming it").
//   `corepack yarn check:image sbom <spdx.json | oci-archive> --workspace headless [--platform linux/<arch>]` (seam I1, Q4/Q5). An
//   OCI archive is read through its SBOM attestation for that platform. Tag M5-AC5 (closure). Extras (base-image packages) pass.
// The expected set is QA's oracle (tests/support/closure.ts), the production closure of `headless` for that platform.
//   hx-cl  the oracle itself: the closure holds @modelcontextprotocol/sdk@1.32.2 and its transitive ajv@8.20.0 (the SDK's lock entry
//          depends on it), joplin@3.7.1 and sqlite3@5.1.6, no dev tool (jest, typescript, esbuild, eslint), and every member is a
//          yarn.lock resolution; arm64 and x64 differ only in platform packages.
//   so00   control: an SPDX document listing the arm64 closure plus Debian packages of the base passes for linux/arm64.
//   so01   control: the x64 closure passes for linux/amd64 (it lacks the arm64-only packages the arm64 one has).
//   so-m1  NEG the SDK's transitive ajv@8.20.0 removed: (closure), naming it. so-m2 NEG @modelcontextprotocol/sdk removed.
//   so-m3  NEG a package only the joplin CLI brings removed. so-m4 NEG an arm64-only platform package removed (for linux/arm64).
//   so-v1  NEG ajv@8.20.0 listed as 8.17.1: (closure), naming ajv@8.20.0.
//   so-oc  the same through an OCI archive: control (the closure in the arm64 SBOM attestation) passes; NEG ajv@8.20.0 removed
//          from it fails, naming it and linux/arm64.
//   so-64  usage: a JSON file that is not SPDX, and no --workspace, exit 64.
import { afterAll, describe, expect, jest, test } from '@jest/globals';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { key, productionClosure, projectInfo } from '../../support/closure.ts';
import type { ClosurePackage } from '../../support/closure.ts';
import { debPackage, findings, makeOciArchive, platforms, runCheck, spdxDocument, verdict } from '../../support/ociImages.ts';
import type { CheckRun } from '../../support/ociImages.ts';
import { attested, headlessImage, headlessRef } from '../../support/m5s2.ts';
import { repo, scratch } from '../../support/prepublish.ts';

jest.setTimeout(10 * 60_000);

const s = scratch('m5s2-sbom');
const arm = productionClosure('headless', 'arm64');
const x64 = productionClosure('headless', 'x64');
const mcpOnly = new Set(productionClosure('notestead-mcp', 'arm64').map(key));
const base = [debPackage('libc6', '2.36-9+deb12u10'), debPackage('zstd', '1.5.4+dfsg2-5')];

const sbomFile = (packages: { name: string; version: string }[]): string => {
	const path = join(s.dir('sbom'), 'sbom.spdx.json');
	writeFileSync(path, JSON.stringify(spdxDocument(packages, base)));
	return path;
};
const without = (list: ClosurePackage[], k: string): ClosurePackage[] => {
	if (!list.some(p => key(p) === k)) throw new Error(`fixture: ${k} is not in the closure`);
	return list.filter(p => key(p) !== k);
};
const check = (target: string, platform = 'linux/arm64'): CheckRun => runCheck(['sbom', target, '--workspace', 'headless', '--platform', platform]);
const expectPass = (c: CheckRun): void => {
	expect({ ...verdict(c), output: c.status === 0 ? '' : c.output }).toEqual({ status: 0, rules: [], output: '' });
};
const expectMissing = (c: CheckRun, names: string[]): void => {
	expect({ ...verdict(c), output: c.rules.length === 1 && c.rules[0] === 'M5-AC5 (closure)' ? '' : c.output }).toEqual({ status: 1, rules: ['M5-AC5 (closure)'], output: '' });
	const lines = findings(c, 'M5-AC5 (closure)').join('\n');
	for (const n of names) expect({ names: n, found: lines.includes(n) }).toEqual({ names: n, found: true });
};

const cliOnly = arm.find(p => !mcpOnly.has(key(p)) && p.name !== 'joplin' && !p.name.startsWith('@img/')) as ClosurePackage;
const armOnly = arm.find(p => !x64.some(q => key(q) === key(p))) as ClosurePackage;

describe('M5-AC5 R-M5 §3 the SBOM lists the whole production closure (integration)', () => {
	afterAll(() => s.cleanup());

	test('hx-cl the oracle: SDK and its transitive packages, the CLI, sqlite3; no dev tool; all from yarn.lock', () => {
		const keys = new Set(arm.map(key));
		const sdk = projectInfo().get('@modelcontextprotocol/sdk@npm:1.32.2');
		const lock = readFileSync(join(repo, 'yarn.lock'), 'utf8');
		const notInLock = arm.filter(p => !lock.includes(`resolution: "${p.locator}"`)).map(key);
		const platformOnly = [...arm.filter(p => !x64.some(q => key(q) === key(p))), ...x64.filter(p => !arm.some(q => key(q) === key(p)))].map(p => p.name);
		expect({
			sdk: keys.has('@modelcontextprotocol/sdk@1.32.2'),
			sdkDependsOnAjv: (sdk?.children.Dependencies ?? []).some(d => d.locator === 'ajv@npm:8.20.0'),
			ajv: keys.has('ajv@8.20.0'),
			cli: keys.has('joplin@3.7.1'),
			sqlite3: keys.has('sqlite3@5.1.6'),
			devTools: arm.filter(p => ['jest', 'typescript', 'esbuild', 'eslint', 'ts-jest'].includes(p.name)).map(key),
			notInLock,
			platformOnlyAreImg: platformOnly.length > 0 && platformOnly.every(n => n.startsWith('@img/')),
			cliOnly: cliOnly !== undefined,
			armOnly: armOnly !== undefined,
		}).toEqual({ sdk: true, sdkDependsOnAjv: true, ajv: true, cli: true, sqlite3: true, devTools: [], notInLock: [], platformOnlyAreImg: true, cliOnly: true, armOnly: true });
	});

	test('so00 control: the arm64 closure plus base-image Debian packages passes for linux/arm64', () => {
		expectPass(check(sbomFile(arm)));
	});

	test('so01 control: the x64 closure passes for linux/amd64', () => {
		expectPass(check(sbomFile(x64), 'linux/amd64'));
	});

	test.each([
		['so-m1', 'ajv@8.20.0'],
		['so-m2', '@modelcontextprotocol/sdk@1.32.2'],
	])('%s NEG %s removed: (closure), naming it', (_id, k) => {
		expectMissing(check(sbomFile(without(arm, k))), [k]);
	});

	test('so-m3 NEG a package only the joplin CLI brings removed: (closure), naming it', () => {
		expectMissing(check(sbomFile(without(arm, key(cliOnly)))), [key(cliOnly)]);
	});

	test('so-m4 NEG an arm64-only platform package removed, for linux/arm64: (closure), naming it', () => {
		expectMissing(check(sbomFile(without(arm, key(armOnly)))), [key(armOnly)]);
	});

	test('so-v1 NEG ajv@8.20.0 listed as 8.17.1: (closure), naming ajv@8.20.0', () => {
		const changed = arm.map(p => (key(p) === 'ajv@8.20.0' ? { ...p, version: '8.17.1' } : p));
		expectMissing(check(sbomFile(changed)), ['ajv@8.20.0']);
	});

	test('so-oc through an OCI archive: the arm64 attestation\'s SBOM passes; without ajv@8.20.0 it fails, naming it and linux/arm64', () => {
		const archive = (packages: ClosurePackage[]): string => makeOciArchive(s, {
			ref: headlessRef,
			images: [
				headlessImage({ platform: platforms.amd64, attestations: attested(spdxDocument(x64, base)) }),
				headlessImage({ platform: platforms.arm64, attestations: attested(spdxDocument(packages, base)) }),
			],
		});
		expectPass(check(archive(arm)));
		expectMissing(check(archive(without(arm, 'ajv@8.20.0'))), ['ajv@8.20.0', 'linux/arm64']);
	});

	test('so-64 usage: a JSON file that is not SPDX, and no --workspace, exit 64', () => {
		const notSpdx = join(s.dir('bad'), 'x.json');
		writeFileSync(notSpdx, JSON.stringify({ bomFormat: 'CycloneDX-ish', components: [] }));
		expect({
			notSpdx: check(notSpdx).status,
			noWorkspace: runCheck(['sbom', sbomFile(arm), '--platform', 'linux/arm64']).status,
		}).toEqual({ notSpdx: 64, noWorkspace: 64 });
	});
});
