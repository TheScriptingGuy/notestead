// M5-S2 on the real images (docs/test-plans/M5-S2.md; M5.md M5-AC4, M5-AC5, M5-AC20). Both images are built natively on the
// runner's arch by the release image recipe (M5-S1 G6, packaging/images/build-image.ts), with the build log kept, then saved as OCI
// archives. This is also the production-resolution check strategy §5 asks of a story that changes Containerfiles: the image's
// focused production install runs on both arches (CI's contract shards). Heavy: CI only; the Pi does not run these by default.
// Nothing here pushes to a registry or signs (A9; ADR-0006 R-M5-S2 §7). The recipe also writes the per-arch OCI archive with
// BuildKit's SBOM and provenance attestations (seam I2, R-M5-S2 §4: `--oci-out <archive>`), which needs buildx, so CI only.
//   ri01  the web image passes `check:image inspect web <archive> --base <the pinned Caddy base, pulled by digest and saved>`.
//   ri02  the headless image passes `check:image inspect headless <archive> --base <the pinned node base>`.
//   ri03  R-M5-S2 §2 on the real images: title, vendor, url and documentation carry the ruled values (strictLabels).
//   ru01  R-M5-S2 §9: each image, run with --read-only, a tmpfs on exactly its declared writable paths (declaredWritable, wp01/wp02),
//         --cap-drop=ALL, --security-opt no-new-privileges and its own USER: the UID is not 0, writing to / fails, writing to each
//         declared path works. bl02 runs the headless binding under the same flags.
//   ru02  the web image's own entrypoint (Caddy) starts under those flags and serves the bundle at / (200) and keeps running.
//   bl01  M5-AC20: the headless build log shows sqlite3 compiled (node-gyp building node_sqlite3) and no prebuilt download (no
//         node-pre-gyp download line, no `/releases/download/` URL). Seam (Q8): the build stage prints install-script output inline
//         (YARN_ENABLE_INLINE_BUILDS=1).
//   bl02  the compiled binding, resolved from the installed CLI (/app/packages/headless/node_modules/joplin, as M1-AC23), loads in the image under the same hardening (M1-AC23's row stays in tests/contract/m1-s5).
//   sr01  M5-AC5 C-P3 on the real image: the BuildKit SPDX attestation inside the recipe's attested headless archive passes
//         `check:image sbom <archive> --workspace headless --platform linux/<runner arch>` (one SBOM source, R-M5-S2 §4).
//   sr02  the attested archives (web and headless) pass `check:image index` with one platform each (the runner's): SBOM and
//         provenance attestations present and bound to the image manifest.
import { afterAll, beforeAll, describe, expect, jest, test } from '@jest/globals';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { repoRoot, runId, webImageInfo } from '../support/podman.ts';
import { runCheck } from '../../support/ociImages.ts';
import { declaredWritable, strictLabels } from '../../support/m5s2.ts';
import { waitFor } from '../../support/poll.ts';

jest.setTimeout(60 * 60_000);

const out = join(repoRoot, 'test-results', 'contract', 'm5-s2');
const recipe = join(repoRoot, 'packaging', 'images', 'build-image.ts');
const tag = (kind: string): string => `localhost/notestead-${kind}:m5s2-${runId()}`;
const containerfiles = { web: 'deploy/web/Containerfile', headless: 'packages/headless/Containerfile' } as const;
const writable = (kind: 'web' | 'headless'): string[] => declaredWritable(readFileSync(join(repoRoot, containerfiles[kind]), 'utf8'));
// --read-only plus a tmpfs on exactly the declared writable paths (R-M5-S2 §9), uid-owned so the non-root user can write.
const hardened = (kind: 'web' | 'headless'): string[] => ['--read-only', ...writable(kind).flatMap(p => ['--tmpfs', `${p}:rw,mode=1777`]), '--cap-drop=ALL', '--security-opt', 'no-new-privileges'];
const attested = (kind: string): string => join(out, `${kind}.attested.oci.tar`);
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
	const r = sh(process.execPath, [recipe, kind, '--tag', ref, '--oci-out', attested(kind), ...extra], 45 * 60_000, true);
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

	test('ri03 the real images carry our title, vendor, url and documentation', () => {
		const labels = (ref: string): Record<string, string> => (JSON.parse(sh('podman', ['image', 'inspect', ref], 60_000).stdout) as { Labels?: Record<string, string>; Config?: { Labels?: Record<string, string> } }[]).map(i => i.Config?.Labels ?? i.Labels ?? {})[0];
		const pick = (l: Record<string, string>, kind: 'web' | 'headless'): Record<string, string | null> => Object.fromEntries(Object.keys(strictLabels(kind)).map(k => [k, l[k] ?? null]));
		expect({ web: pick(labels(web.ref), 'web'), headless: pick(labels(headless.ref), 'headless') }).toEqual({ web: strictLabels('web'), headless: strictLabels('headless') });
	});

	test('ru01 both images run --read-only with exactly their declared writable paths, as a non-root user', () => {
		const results = (['web', 'headless'] as const).map(kind => {
			const paths = writable(kind);
			const probe = ['id -u', 'if touch /nst-probe 2>/dev/null; then echo root-writable; else echo root-read-only; fi', ...paths.map(p => `if touch '${p}/nst-probe'; then echo 'writable ${p}'; else echo 'denied ${p}'; fi`)].join('; ');
			const ref = kind === 'web' ? web.ref : headless.ref;
			const r = sh('podman', ['run', '--rm', ...hardened(kind), '--entrypoint', '/bin/sh', ref, '-c', probe], 5 * 60_000, true);
			const lines = r.stdout.trim().split('\n');
			return { kind, declared: paths.length > 0, status: r.status, uidZero: lines[0] === '0', root: lines[1], paths: lines.slice(2), stderr: r.status === 0 ? '' : r.stderr.slice(-800) };
		});
		expect(results).toEqual((['web', 'headless'] as const).map(kind => ({ kind, declared: true, status: 0, uidZero: false, root: 'root-read-only', paths: writable(kind).map(p => `writable ${p}`), stderr: '' })));
	});

	test('ru02 the web image serves under --read-only with only its declared writable paths', async () => {
		const name = `nst-m5s2-ru02-${runId()}`;
		const port = String(20000 + Math.floor(Math.random() * 20000));
		const r = sh('podman', ['run', '-d', '--name', name, ...hardened('web'), '-p', `127.0.0.1:${port}:8080`,
			// A placeholder upstream (nothing listens on port 9): ru02 serves only the bundle at /, never a real server.
			'-e', 'JOPLIN_SERVER_URL=http://127.0.0.1:9', '-e', 'JOPLIN_SERVER_PUBLIC_URL=http://localhost:9', web.ref], 2 * 60_000, true);
		try {
			expect(r.status).toBe(0);
			const status = await waitFor('the web image to serve / under --read-only', async () => {
				const res = await fetch(`http://127.0.0.1:${port}/`);
				return res.status === 200 ? res.status : undefined;
			}, { timeoutMs: 60_000, failFast: () => (sh('podman', ['inspect', '--format', '{{.State.Running}}', name], 60_000, true).stdout.trim() === 'true' ? undefined : 'the container exited') });
			expect(status).toBe(200);
			const state = sh('podman', ['inspect', '--format', '{{.State.Running}}', name], 60_000).stdout.trim();
			expect(state).toBe('true');
		} finally {
			const logs = sh('podman', ['logs', name], 60_000, true);
			mkdirSync(out, { recursive: true });
			writeFileSync(join(out, 'ru02-web.log'), `${logs.stdout}\n${logs.stderr}`);
			spawnSync('podman', ['rm', '-f', name], { timeout: 120_000, killSignal: 'SIGKILL' });
		}
	});

	test('bl01 M5-AC20: the headless build log shows sqlite3 compiled from source and no prebuilt download', () => {
		const log = headless.log;
		expect({
			compiled: /node_sqlite3|gyp info ok|CXX\(target\)[^\n]*sqlite/i.test(log) && /sqlite3/.test(log),
			prebuiltDownload: (log.match(/^.*(node-pre-gyp[^\n]*(http|download)|\/releases\/download\/|Pre-built binaries)[^\n]*$/gim) ?? []).slice(0, 5),
		}).toEqual({ compiled: true, prebuiltDownload: [] });
	});

	test('bl02 the compiled sqlite3 binding loads in the hardened headless image', () => {
		const script = "const p=require.resolve('sqlite3',{paths:['/app/packages/headless/node_modules/joplin']});const s=require(p);new s.Database(':memory:').close(()=>process.stdout.write('sqlite3-ok\\n'))";
		const r = sh('podman', ['run', '--rm', ...hardened('headless'), '--entrypoint', 'node', headless.ref, '-e', script], 5 * 60_000, true);
		expect({ status: r.status, out: r.stdout.trim(), stderr: r.status === 0 ? '' : r.stderr.slice(-800) }).toEqual({ status: 0, out: 'sqlite3-ok', stderr: '' });
	});

	test('sr01 M5-AC5 C-P3: the real headless image\'s BuildKit SPDX attestation lists the whole production closure', () => {
		if (!existsSync(attested('headless'))) throw new Error(`Missing feature (M5-S2 seam I2): the recipe wrote no attested archive at ${attested('headless')}`);
		const c = runCheck(['sbom', attested('headless'), '--workspace', 'headless', '--platform', platform]);
		expect({ status: c.status, rules: c.rules, output: c.status === 0 ? '' : c.output.slice(-4000) }).toEqual({ status: 0, rules: [], output: '' });
	});

	test('sr02 the attested archives carry SBOM and provenance attestations bound to the runner\'s image', () => {
		const results = (['web', 'headless'] as const).map(kind => {
			if (!existsSync(attested(kind))) return { kind, status: -1, rules: [], output: `no attested archive at ${attested(kind)}` };
			const c = runCheck(['index', attested(kind), '--platforms', platform]);
			return { kind, status: c.status, rules: c.rules, output: c.status === 0 ? '' : c.output.slice(-2000) };
		});
		expect(results).toEqual([{ kind: 'web', status: 0, rules: [], output: '' }, { kind: 'headless', status: 0, rules: [], output: '' }]);
	});
});
