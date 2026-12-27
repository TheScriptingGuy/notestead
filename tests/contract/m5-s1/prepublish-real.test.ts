// M5-S1 on the real images (docs/test-plans/M5-S1.md; M5.md M5-AC1 on the `web` and `headless` images, M5-AC2 "contract:
// inspect the image, then fetch /source.html", M5-AC3 (d) on the real names). The images are built by the release image recipe
// (seam G6, Q4: `node packaging/images/build-image.ts <web|headless> --tag <ref> [--bundle <artifact dir>]`, which sets the
// ADR-0006 labels from upstream/joplin-version.json and git HEAD), from the bundle artifact the contract layer already uses
// (NOTESTEAD_WEB_ARTIFACT in CI: built from this commit, clean). Heavy: CI's contract jobs carry these rows (both arches); the
// Pi does not run them by default. They need a clean checkout, as a release does.
//   rc01  the web image from the recipe, saved as an OCI archive, passes `check:prepublish web-image <archive> --bundle <tar.zst>`
//         with the gate's default upstream (the pin's real icons, Q3).
//   rc02  the headless image from the recipe, saved as an OCI archive, passes `check:prepublish headless-image <archive>`.
//   rc03  M5-AC2 served: the running web image's GET /source.html links our repository only at the canonical URL and only at the
//         image's `org.opencontainers.image.revision`, which is a full 40-hex SHA equal to the bundle manifest's
//         notestead.commit (dirty false); no link names the SSH alias host. Control: the page links the upstream commit.
import { afterAll, beforeAll, describe, expect, jest, test } from '@jest/globals';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { request } from '../support/http.ts';
import { createStack, exitedWith, hostPort, repoRoot, runId, startContainer, teardownStack, waitFor, webImageInfo } from '../support/podman.ts';
import type { Stack } from '../support/podman.ts';
import { hardening, startEcho, webEnvFor } from '../support/services.ts';
import { canonicalRepo, pin, runGate } from '../../support/prepublish.ts';

jest.setTimeout(60 * 60_000);

const out = join(repoRoot, 'test-results', 'contract', 'm5-s1');
const recipe = join(repoRoot, 'packaging', 'images', 'build-image.ts');
const tag = (kind: string): string => `localhost/notestead-${kind}:m5s1-rc-${runId()}`;

const sh = (cmd: string, args: string[], timeoutMs: number): string => {
	const r = spawnSync(cmd, args, { cwd: repoRoot, encoding: 'utf8', timeout: timeoutMs, killSignal: 'SIGKILL', maxBuffer: 64 * 1024 * 1024 });
	if (r.status !== 0) throw new Error(`${cmd} ${args.join(' ')} failed (exit ${r.status}, signal ${r.signal}): ${(r.stderr ?? '').slice(-3000)}`);
	return r.stdout;
};

const build = (kind: 'web' | 'headless', extra: string[] = []): string => {
	if (!existsSync(recipe)) throw new Error(`Missing feature (M5-S1 seam G6, Q4): the release image recipe ${recipe} does not exist`);
	const ref = tag(kind);
	sh(process.execPath, [recipe, kind, '--tag', ref, ...extra], 45 * 60_000);
	return ref;
};

const save = (ref: string, name: string): string => {
	mkdirSync(out, { recursive: true });
	const archive = join(out, `${name}.oci.tar`);
	sh('podman', ['save', '--format', 'oci-archive', '-o', archive, ref], 10 * 60_000);
	return archive;
};

const labels = (ref: string): Record<string, string> => JSON.parse(sh('podman', ['image', 'inspect', '--format', '{{json .Labels}}', ref], 60_000)) as Record<string, string>;

const artifactTarball = (dir: string): string => {
	const name = readdirSync(dir).find(f => /\.tar\.zst$/.test(f));
	if (!name) throw new Error(`the bundle artifact ${dir} has no .tar.zst`);
	return join(dir, name);
};

describe('M5-AC1, M5-AC2 the gate on the real images (contract)', () => {
	const built: string[] = [];
	let webRef = '';
	let artifact = '';

	beforeAll(() => {
		artifact = webImageInfo().artifact;
		webRef = build('web', ['--bundle', artifact]);
		built.push(webRef);
	}, 50 * 60_000);

	afterAll(() => {
		for (const ref of built) spawnSync('podman', ['rmi', '-f', ref], { timeout: 120_000, killSignal: 'SIGKILL' });
	});

	test('rc01 the release web image passes check:prepublish web-image with its bundle', () => {
		const g = runGate(['web-image', save(webRef, 'web'), '--bundle', artifactTarball(artifact)]);
		expect({ status: g.status, rules: g.rules, output: g.status === 0 ? '' : g.output }).toEqual({ status: 0, rules: [], output: '' });
	});

	test('rc02 the release headless image passes check:prepublish headless-image', () => {
		const ref = build('headless');
		built.push(ref);
		const g = runGate(['headless-image', save(ref, 'headless')]);
		expect({ status: g.status, rules: g.rules, output: g.status === 0 ? '' : g.output }).toEqual({ status: 0, rules: [], output: '' });
	});

	test('rc03 the served /source.html links our repo only canonically, at the revision label, which is the bundle\'s clean commit', async () => {
		const revision = labels(webRef)['org.opencontainers.image.revision'] ?? '';
		const manifest = JSON.parse(readFileSync(join(artifact, 'bundle-manifest.json'), 'utf8')) as { notestead: { commit: string; dirty: boolean } };
		let stack: Stack | undefined;
		try {
			stack = createStack('rc03', 'm5-s1');
			const echo = await startEcho(stack, { role: 'echo', host: 20 });
			const name = startContainer(stack, { role: 'web', host: 10, image: webRef, publish: [8080, 8089], env: { ...webEnvFor(echo.url) }, args: [...hardening] });
			const port = hostPort(name, 8080);
			await waitFor(`${name} GET :8080/ → 200`, async () => ((await request({ port, path: '/' })).status === 200 ? true : undefined), { timeoutMs: 60_000, failFast: () => exitedWith(name) });
			const page = await request({ port, path: '/source.html' });
			const links = [...page.text.matchAll(/href="([^"]+)"/g)].map(m => m[1]);
			const ours = links.filter(l => /TheScriptingGuy\/notestead|github-notestead/i.test(l));
			expect({
				status: page.status,
				revisionIsFullSha: /^[0-9a-f]{40}$/.test(revision),
				sameAsBundle: revision === manifest.notestead.commit,
				dirty: manifest.notestead.dirty,
				nonCanonical: ours.filter(l => l !== canonicalRepo && !l.startsWith(`${canonicalRepo}/`)),
				otherCommit: ours.filter(l => /\/(?:tree|blob)\//.test(l) && !l.includes(`/${revision}`)),
				upstreamLinked: links.some(l => l.includes(pin.web.commit)),
				oursLinked: ours.some(l => l.includes(`/${revision}`)),
			}).toEqual({ status: 200, revisionIsFullSha: true, sameAsBundle: true, dirty: false, nonCanonical: [], otherCommit: [], upstreamLinked: true, oursLinked: true });
		} finally {
			teardownStack(stack);
		}
	});
});
