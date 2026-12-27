// M5-S2 static rows on `.github/workflows/images.yml` and the verification docs (docs/test-plans/M5-S2.md; M5.md M5-AC4, M5-AC5,
// M5-AC20; channels.md "release.yml job graph": build-images[amd64|arm64] uses images.yml → OCI archives + BuildKit SBOM/provenance;
// the privileged publish job is the only one that pushes or signs). Story constraint: nothing in M5-S2 pushes or publishes to any
// registry (the first GHCR publish is the user's approval A9, M5-S3); keyless signing and attestations to a registry run in
// release.yml's `publish` job (environment `release`) and are verified by M5-S5's release smoke (Q7).
//   wf01  images.yml exists, is reusable (`on.workflow_call`), and a workflow triggered on `push` calls it, so every branch push
//         builds the images in CI (the production-resolution check of strategy §5).
//   wf02  natively on both arches: a build job's matrix runs on an x64 and an arm64 runner (`ubuntu-*-arm`) and covers both kinds
//         (web, headless); no QEMU (`docker/setup-qemu-action`, `tonistiigi/binfmt`) and no multi-platform `--platform a,b` /
//         `platforms: a,b` in one build.
//   wf03  the build writes an OCI archive with BuildKit's attestations (R-M5-S2 §4): `--attest type=sbom,generator=<image>@sha256:<64
//         hex>` (the generator pinned by digest) and `--attest type=provenance,mode=max`, output `type=oci`; never `push`. Read from
//         images.yml and the recipe under packaging/images/, wherever the build flags live.
//   gl01  the secret scanner is pinned (R-M5-S2 §3): packaging/checks/ names gitleaks with an exact version, a sha256 (64 hex) for
//         the linux x64 and the linux arm64 release archive, and runs it with --no-git and --redact.
//   wf04  a merge job needs the build job and runs `check:image index` on the merged archive.
//   wf05  the inspect step runs `check:image inspect` (non-root, secrets, base labels) on each per-arch image, with `--base`.
//   wf06  the closure step runs `check:image sbom … --workspace headless`.
//   wf07  the static sqlite3 step runs `check:image containerfile headless packages/headless/Containerfile`.
//   wf08  NEG-shaped (A9; R-M5-S2 §7, M5-AC21): no job grants `packages: write` or `id-token: write`, and no step pushes (`docker push`, `podman push`,
//         `buildx … --push`, `push: true`, `imagetools create`), logs in to a registry, signs (`cosign sign`) or attests
//         (`actions/attest*`). wf08-ctl: the scanner's own control, a fixture job with each of these (nine findings) and a clean job
//         (none).
//   doc01 the verification commands are documented (docs/delivery/verify-images.md, R-M5-S2 §7: documented here, signed in M5-S3 as M5-AC21, run in M5-S5): `cosign verify` with
//         `--certificate-identity-regexp` for release.yml and `--certificate-oidc-issuer https://token.actions.githubusercontent.com`,
//         and `gh attestation verify oci://ghcr.io/thescriptingguy/notestead-{web,headless}` with `-R TheScriptingGuy/notestead`, for
//         both images (channels.md §11's commands).
import { describe, expect, test } from '@jest/globals';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { findRepoRoot } from '../../support/repoRoot.ts';

const root = findRepoRoot();
const workflows = join(root, '.github', 'workflows');
const imagesPath = join(workflows, 'images.yml');

interface Step {
	name?: string;
	uses?: string;
	run?: string;
	with?: Record<string, unknown>;
}
interface Job {
	'runs-on'?: unknown;
	needs?: string | string[];
	uses?: string;
	permissions?: Record<string, string> | string;
	strategy?: { matrix?: Record<string, unknown> };
	steps?: Step[];
	environment?: unknown;
}
interface Workflow {
	on?: Record<string, unknown> | string | string[];
	jobs?: Record<string, Job>;
}

const load = (path: string): Workflow => parse(readFileSync(path, 'utf8')) as Workflow;
const images = (): Workflow => {
	if (!existsSync(imagesPath)) throw new Error('Missing feature (M5-AC4): .github/workflows/images.yml does not exist');
	return load(imagesPath);
};
const triggers = (w: Workflow): string[] => (typeof w.on === 'string' ? [w.on] : Array.isArray(w.on) ? w.on : Object.keys(w.on ?? {}));
const jobs = (w: Workflow): [string, Job][] => Object.entries(w.jobs ?? {});
const stepText = (st: Step): string => [st.name ?? '', st.uses ?? '', st.run ?? '', JSON.stringify(st.with ?? {})].join('\n');
const jobText = (j: Job): string => [JSON.stringify(j['runs-on'] ?? ''), JSON.stringify(j.strategy ?? {}), ...(j.steps ?? []).map(stepText)].join('\n');
const allText = (w: Workflow): string => jobs(w).map(([, j]) => jobText(j)).join('\n');

// wf08's scanner: what in a workflow pushes, logs in, signs, attests, or grants a publishing permission.
const publishing = (w: Workflow): string[] => {
	const out: string[] = [];
	for (const [id, j] of jobs(w)) {
		const perms = typeof j.permissions === 'object' && j.permissions ? j.permissions : {};
		for (const p of ['packages', 'id-token', 'attestations']) if (perms[p] === 'write') out.push(`${id}: permissions ${p}: write`);
		for (const st of j.steps ?? []) {
			const t = stepText(st);
			const checks: [RegExp, string][] = [
				[/\b(docker|podman)\s+(image\s+)?push\b/, 'pushes'],
				[/\bbuildx\b[^\n]*--push\b/, 'pushes'],
				[/"push":\s*(true|"true")/, 'push: true'],
				[/\bimagetools\s+create\b/, 'imagetools create'],
				[/\b(docker|podman)\s+login\b|docker\/login-action|redhat-actions\/podman-login/, 'logs in to a registry'],
				[/\bcosign\s+sign\b/, 'signs'],
				[/actions\/attest/, 'attests'],
				[/type=registry|type=image[^\n]*push=true/, 'pushes (output)'],
			];
			for (const [re, what] of checks) if (re.test(t)) out.push(`${id}: ${st.name ?? st.uses ?? 'a step'} ${what}`);
		}
	}
	return out;
};

describe('M5-AC4, M5-AC5, M5-AC20 images.yml builds natively, gates, and publishes nothing (unit, static)', () => {
	test('wf01 images.yml is reusable and a push-triggered workflow calls it', () => {
		const w = images();
		const callers = readdirSync(workflows).filter(f => /\.ya?ml$/.test(f) && f !== 'images.yml').filter(f => {
			const other = load(join(workflows, f));
			return triggers(other).includes('push') && jobs(other).some(([, j]) => /\.github\/workflows\/images\.yml/.test(j.uses ?? ''));
		});
		expect({ reusable: triggers(w).includes('workflow_call'), pushCallers: callers.length > 0 || triggers(w).includes('push') }).toEqual({ reusable: true, pushCallers: true });
	});

	test('wf02 natively on x64 and arm64 runners, both kinds, no QEMU and no multi-platform build', () => {
		const w = images();
		const text = allText(w);
		const builders = jobs(w).filter(([, j]) => /\b(build|buildx)\b/.test(jobText(j)) && /Containerfile|build-image/.test(jobText(j)));
		const runners = builders.map(([, j]) => jobText(j)).join('\n');
		expect({
			builders: builders.length > 0,
			x64: /ubuntu-\d\d\.\d\d(?!-arm)\b/.test(runners),
			arm64: /ubuntu-\d\d\.\d\d-arm\b/.test(runners),
			web: /\bweb\b/.test(runners),
			headless: /\bheadless\b/.test(runners),
			qemu: /setup-qemu-action|tonistiigi\/binfmt|qemu-user-static/.test(text),
			multiPlatform: /--platform[= ][^\s,]+,[^\s]+|platforms:\s*\S+,\s*\S+/.test(text),
		}).toEqual({ builders: true, x64: true, arm64: true, web: true, headless: true, qemu: false, multiPlatform: false });
	});

	test('wf03 the build writes an OCI archive with a pinned SBOM generator and max-mode provenance, never a push', () => {
		const recipeDir = join(root, 'packaging', 'images');
		const recipes = existsSync(recipeDir) ? readdirSync(recipeDir).filter(f => /\.(ts|mjs|sh)$/.test(f)).map(f => readFileSync(join(recipeDir, f), 'utf8')).join('\n') : '';
		const text = `${allText(images())}\n${recipes}`;
		expect({
			sbom: /type=sbom,generator=[^\s"',@]+@sha256:[0-9a-f]{64}/.test(text),
			provenance: /type=provenance,mode=max/.test(text),
			oci: /type=oci/.test(text),
		}).toEqual({ sbom: true, provenance: true, oci: true });
	});

	test('gl01 gitleaks is pinned by version and per-arch sha256, run with --no-git --redact', () => {
		const dir = join(root, 'packaging', 'checks');
		const text = existsSync(dir) ? readdirSync(dir).filter(f => /\.(ts|json|mjs)$/.test(f)).map(f => readFileSync(join(dir, f), 'utf8')).join('\n') : '';
		const hashes = new Set(text.match(/\b[0-9a-f]{64}\b/g) ?? []);
		expect({
			gitleaks: /gitleaks/.test(text),
			version: /gitleaks[^\n]{0,80}\b\d+\.\d+\.\d+\b|\bversion\b[^\n]{0,20}\b\d+\.\d+\.\d+\b[^\n]{0,80}gitleaks/i.test(text),
			x64: /linux[_-](x64|amd64)/.test(text),
			arm64: /linux[_-]arm64/.test(text),
			twoHashes: hashes.size >= 2,
			noGit: /--no-git\b/.test(text),
			redact: /--redact\b/.test(text),
		}).toEqual({ gitleaks: true, version: true, x64: true, arm64: true, twoHashes: true, noGit: true, redact: true });
	});

	test('wf04 a merge job needs the build and runs check:image index', () => {
		const w = images();
		const merge = jobs(w).filter(([, j]) => j.needs !== undefined && /check:image\s+index\b/.test(jobText(j)));
		expect(merge.length).toBeGreaterThan(0);
	});

	test.each([
		['wf05', /check:image\s+inspect\s+(web|headless|\$\{\{[^}]+\}\})\s+\S+\s+--base\s+\S+/],
		['wf06', /check:image\s+sbom\s+\S+\s+--workspace\s+headless\b/],
		['wf07', /check:image\s+containerfile\s+headless\s+packages\/headless\/Containerfile\b/],
	])('%s images.yml runs the step', (_id, re) => {
		expect({ step: String(re), found: re.test(allText(images())) }).toEqual({ step: String(re), found: true });
	});

	test('wf08-ctl the publishing scanner reports every push, login, signature, attestation and write permission in a fixture', () => {
		const fixture: Workflow = {
			jobs: {
				p: { permissions: { packages: 'write', 'id-token': 'write' }, steps: [
					{ run: 'docker push ghcr.io/x/y:1' },
					{ run: 'docker buildx build --push .' },
					{ uses: 'docker/build-push-action@0000000000000000000000000000000000000000', with: { push: true } },
					{ run: 'docker buildx imagetools create -t ghcr.io/x/y:1 a b' },
					{ uses: 'docker/login-action@0000000000000000000000000000000000000000' },
					{ run: 'cosign sign --yes ghcr.io/x/y@sha256:1' },
					{ uses: 'actions/attest-build-provenance@0000000000000000000000000000000000000000' },
				] },
				clean: { permissions: { contents: 'read' }, steps: [{ run: 'docker buildx build --output type=oci,dest=web.oci.tar --sbom=true --provenance=mode=max .' }] },
			},
		};
		expect(publishing(fixture)).toHaveLength(9);
	});

	test('wf08 NEG-shaped (A9): images.yml pushes, logs in, signs and attests nothing, and grants no publishing permission', () => {
		expect(publishing(images())).toEqual([]);
	});

	test('doc01 the verification commands are documented for both images', () => {
		const path = join(root, 'docs', 'delivery', 'verify-images.md');
		const text = existsSync(path) ? readFileSync(path, 'utf8') : '';
		const wanted = [
			/cosign verify\b[^\n]*--certificate-identity-regexp[^\n]*release\.yml/,
			/--certificate-oidc-issuer[= ]https:\/\/token\.actions\.githubusercontent\.com/,
			/gh attestation verify oci:\/\/ghcr\.io\/thescriptingguy\/notestead-web\b[^\n]*-R TheScriptingGuy\/notestead/,
			/gh attestation verify oci:\/\/ghcr\.io\/thescriptingguy\/notestead-headless\b[^\n]*-R TheScriptingGuy\/notestead/,
			/notestead-web/,
			/notestead-headless/,
		];
		expect({ exists: text !== '', missing: wanted.filter(re => !re.test(text)).map(String) }).toEqual({ exists: true, missing: [] });
	});
});
