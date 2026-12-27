// M5-S2 on the real images (docs/test-plans/M5-S2.md; M5.md M5-AC4, M5-AC5, M5-AC20). Both images are built natively on the
// runner's arch by the release image recipe (M5-S1 G6, packaging/images/build-image.ts), with the build log kept, then saved as OCI
// archives. This is also the production-resolution check strategy §5 asks of a story that changes Containerfiles: the image's
// focused production install runs on both arches (CI's contract shards). Heavy: CI only; the Pi does not run these by default.
// Nothing here pushes to a registry or signs (A9; Q7).
//   ri01  the web image passes `check:image inspect web <archive> --base <the pinned Caddy base, pulled by digest and saved>`.
//   ri02  the headless image passes `check:image inspect headless <archive> --base <the pinned node base>`.
//   ru01  both images, run with --read-only --tmpfs /tmp --cap-drop=ALL --security-opt no-new-privileges and their own USER: the
//         UID is not 0, writing to / fails, writing to /tmp works.
//   bl01  M5-AC20: the headless build log shows sqlite3 compiled (node-gyp building node_sqlite3) and no prebuilt download (no
//         node-pre-gyp download line, no `/releases/download/` URL). Seam (Q8): the build stage prints install-script output inline
//         (YARN_ENABLE_INLINE_BUILDS=1).
//   bl02  the compiled binding loads in the image under the same hardening (M1-AC23's row stays in tests/contract/m1-s5).
//   sr01  M5-AC5 C-P3 on the real image: the SBOM recipe's SPDX for the headless archive (seam I2, Q4:
//         `node packaging/images/sbom.ts <oci-archive> --out <spdx.json>`) passes `check:image sbom … --workspace headless
//         --platform linux/<runner arch>`.
import { afterAll, beforeAll, describe, expect, jest, test } from '@jest/globals';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { repoRoot, runId, webImageInfo } from '../support/podman.ts';
import { runCheck } from '../../support/ociImages.ts';

jest.setTimeout(60 * 60_000);

const out = join(repoRoot, 'test-results', 'contract', 'm5-s2');
const recipe = join(repoRoot, 'packaging', 'images', 'build-image.ts');
const sbomRecipe = join(repoRoot, 'packaging', 'images', 'sbom.ts');
const tag = (kind: string): string => `localhost/notestead-${kind}:m5s2-${runId()}`;
const hardened = ['--read-only', '--tmpfs', '/tmp', '--cap-drop=ALL', '--security-opt', 'no-new-privileges'];
const platform = process.arch === 'arm64' ? 'linux/arm64' : 'linux/amd64';

const sh = (cmd: string, args: string[], timeoutMs: number, allowFail = false): { status: number | null; stdout: string; stderr: string } => {
	const r = spawnSync(cmd, args, { cwd: repoRoot, encoding: 'utf8', timeout: timeoutMs, killSignal: 'SIGKILL', maxBuffer: 256 * 1024 * 1024 });
	if (!allowFail && r.status !== 0) throw new Error(`${cmd} ${args.join(' ')} failed (exit ${r.status}, signal ${r.signal}): ${(r.stderr ?? '').slice(-3000)}`);
	return { status: r.status, stdout: r.stdout ?? '', stderr: r.stderr ?? '' };
};

// Builds with the recipe and keeps the whole build log under test-results/contract/m5-s2/.
const build = (kind: 'web' | 'headless', extra: string[] = []): { ref: string; log: string } => {
	if (!existsSync(recipe)) throw new Error(`Missing feature (M5-S1 G6): ${recipe} does not exist`);
	const ref = tag(kind);
	const r = sh(process.execPath, [recipe, kind, '--tag', ref, ...extra], 45 * 60_000, true);
	const log = `${r.stdout}\n${r.stderr}`;
	mkdirSync(out, { recursive: true });
	writeFileSync(join(out, `build-${kind}.log`), log);
	if (r.status !== 0) throw new Error(`the ${kind} image did not build (exit ${r.status}); log: test-results/contract/m5-s2/build-${kind}.log\n${log.slice(-3000)}`);
	return { ref, log };
};

const save = (ref: string, name: string): string => {
	mkdirSync(out, { recursive: true });
	const archive = join(out, `${name}.oci.tar`);
	sh('podman', ['save', '--format', 'oci-archive', '-o', archive, ref], 10 * 60_000);
	return archive;
};

// The final stage's base image of a Containerfile (its last FROM), with ARG defaults substituted.
const finalBase = (containerfile: string): string => {
	const text = readFileSync(join(repoRoot, containerfile), 'utf8');
	const args = new Map([...text.matchAll(/^ARG\s+([A-Za-z_]+)=(\S+)/gm)].map(m => [m[1], m[2]]));
	const froms = [...text.matchAll(/^FROM\s+(\S+)/gm)].map(m => m[1].replace(/\$\{?([A-Za-z_]+)\}?/g, (_, n: string) => args.get(n) ?? ''));
	return froms[froms.length - 1];
};

const baseArchive = (containerfile: string, name: string): string => {
	const ref = finalBase(containerfile);
	sh('podman', ['pull', '--quiet', ref], 20 * 60_000);
	return save(ref, name);
};

describe('M5-AC4, M5-AC5, M5-AC20 the real images, built natively by the recipe (contract)', () => {
	const built: string[] = [];
	let web = { ref: '', log: '' };
	let headless = { ref: '', log: '' };

	beforeAll(() => {
		web = build('web', ['--bundle', webImageInfo().artifact]);
		built.push(web.ref);
		headless = build('headless');
		built.push(headless.ref);
	}, 55 * 60_000);

	afterAll(() => {
		for (const ref of built) spawnSync('podman', ['rmi', '-f', ref], { timeout: 120_000, killSignal: 'SIGKILL' });
	});

	test('ri01 the web image passes check:image inspect against the pinned Caddy base', () => {
		const c = runCheck(['inspect', 'web', save(web.ref, 'web'), '--base', baseArchive('deploy/web/Containerfile', 'caddy-base')]);
		expect({ status: c.status, rules: c.rules, output: c.status === 0 ? '' : c.output }).toEqual({ status: 0, rules: [], output: '' });
	});

	test('ri02 the headless image passes check:image inspect against the pinned node base', () => {
		const c = runCheck(['inspect', 'headless', save(headless.ref, 'headless'), '--base', baseArchive('packages/headless/Containerfile', 'node-base')]);
		expect({ status: c.status, rules: c.rules, output: c.status === 0 ? '' : c.output }).toEqual({ status: 0, rules: [], output: '' });
	});

	test('ru01 both images run hardened as a non-root user: / is read-only, /tmp is writable', () => {
		const probe = 'id -u; if touch /nst-probe 2>/dev/null; then echo root-writable; else echo root-read-only; fi; if touch /tmp/nst-probe; then echo tmp-writable; fi';
		const results = [web.ref, headless.ref].map(ref => {
			const r = sh('podman', ['run', '--rm', ...hardened, '--entrypoint', '/bin/sh', ref, '-c', probe], 5 * 60_000, true);
			const lines = r.stdout.trim().split('\n');
			return { ref, status: r.status, uidZero: lines[0] === '0', root: lines[1], tmp: lines[2] };
		});
		expect(results).toEqual([web.ref, headless.ref].map(ref => ({ ref, status: 0, uidZero: false, root: 'root-read-only', tmp: 'tmp-writable' })));
	});

	test('bl01 M5-AC20: the headless build log shows sqlite3 compiled from source and no prebuilt download', () => {
		const log = headless.log;
		expect({
			compiled: /node_sqlite3|gyp info ok|CXX\(target\)[^\n]*sqlite/i.test(log) && /sqlite3/.test(log),
			prebuiltDownload: (log.match(/^.*(node-pre-gyp[^\n]*(http|download)|\/releases\/download\/|Pre-built binaries)[^\n]*$/gim) ?? []).slice(0, 5),
		}).toEqual({ compiled: true, prebuiltDownload: [] });
	});

	test('bl02 the compiled sqlite3 binding loads in the hardened headless image', () => {
		const script = "const p=require.resolve('sqlite3',{paths:['/app/node_modules/joplin','/app']});const s=require(p);new s.Database(':memory:').close(()=>process.stdout.write('sqlite3-ok\\n'))";
		const r = sh('podman', ['run', '--rm', ...hardened, '--entrypoint', 'node', headless.ref, '-e', script], 5 * 60_000, true);
		expect({ status: r.status, out: r.stdout.trim(), stderr: r.status === 0 ? '' : r.stderr.slice(-800) }).toEqual({ status: 0, out: 'sqlite3-ok', stderr: '' });
	});

	test('sr01 M5-AC5 C-P3: the real headless SBOM lists the whole production closure', () => {
		if (!existsSync(sbomRecipe)) throw new Error(`Missing feature (M5-S2 seam I2, Q4): the SBOM recipe ${sbomRecipe} does not exist`);
		const archive = join(out, 'headless.oci.tar');
		if (!existsSync(archive)) save(headless.ref, 'headless');
		const spdx = join(out, 'headless.spdx.json');
		sh(process.execPath, [sbomRecipe, archive, '--out', spdx], 30 * 60_000);
		const c = runCheck(['sbom', spdx, '--workspace', 'headless', '--platform', platform]);
		expect({ status: c.status, rules: c.rules, output: c.status === 0 ? '' : c.output.slice(-4000) }).toEqual({ status: 0, rules: [], output: '' });
	});
});
