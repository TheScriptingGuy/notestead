// M5-S2 round 3 guards (ci-cd's proposal, bda9fd8): one exclusion list for both engines. podman reads the build context's
// `.containerignore`; `docker buildx` ignores it and reads `<Containerfile>.dockerignore` beside the file given to -f. The recipe's
// buildx path (`--oci-out`) therefore stages a copy of the Containerfile with `<name>.dockerignore` written from `.containerignore`.
// Seam I6 (ci-cd): `packaging/images/buildx-stage.ts` exports
//   stageBuildxContainerfile(containerfile: string, context: string, work: string): string
// which copies `containerfile` to `<work>/Containerfile`, writes `<work>/Containerfile.dockerignore` byte for byte from
// `<context>/.containerignore`, and returns the staged Containerfile's path; build-image.ts uses it (no second copy of the step).
//   ig01  a fixture .containerignore (comments, `**` globs, a `!` re-include, CRLF and no final newline) is staged with the same
//         bytes, and the staged Containerfile equals the source.
//   ig02  the repository's own .containerignore, staged for packages/headless/Containerfile, gives the same lines.
//   ig03  build-image.ts imports stageBuildxContainerfile from ./buildx-stage.ts.
//   dk01  no `.dockerignore` or `*.dockerignore` is committed anywhere (git ls-files): a second list would drift from
//         .containerignore. dk-ctl: the matcher finds both forms in a fixture list and not .containerignore or .gitignore.
import { afterAll, describe, expect, test } from '@jest/globals';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { findRepoRoot } from '../../support/repoRoot.ts';

const root = findRepoRoot();
const helper = join(root, 'packaging', 'images', 'buildx-stage.ts');
const scratchRoot = mkdtempSync(join(tmpdir(), 'nst-m5s2-ig-'));

// Runs the seam in a plain Node process (as the recipe runs), returning the staged path.
const stage = (containerfile: string, context: string): { staged: string; work: string } => {
	if (!existsSync(helper)) throw new Error(`Missing feature (M5-S2 seam I6): ${helper} does not exist (export stageBuildxContainerfile)`);
	const work = mkdtempSync(join(scratchRoot, 'work-'));
	const script = `import { stageBuildxContainerfile } from ${JSON.stringify(helper)}; process.stdout.write(stageBuildxContainerfile(${JSON.stringify(containerfile)}, ${JSON.stringify(context)}, ${JSON.stringify(work)}));`;
	const r = spawnSync(process.execPath, ['--input-type=module', '-e', script], { cwd: root, encoding: 'utf8', timeout: 60_000, killSignal: 'SIGKILL' });
	if (r.status !== 0) throw new Error(`stageBuildxContainerfile failed (exit ${r.status}): ${r.stderr.slice(-1500)}`);
	return { staged: r.stdout.trim(), work };
};

const committedIgnoreFiles = (paths: string[]): string[] => paths.filter(p => /(^|\.)dockerignore$/.test(basename(p)));

describe('M5-S2 one exclusion list for podman and buildx (unit)', () => {
	afterAll(() => rmSync(scratchRoot, { recursive: true, force: true }));

	test('ig01 a fixture .containerignore is staged as Containerfile.dockerignore with the same bytes', () => {
		const context = join(scratchRoot, 'ctx');
		mkdirSync(join(context, 'sub'), { recursive: true });
		const ignore = '# comment\r\n**/node_modules\r\n.git\n**/*.test.ts\n!keep/this.test.ts\ntest-results';
		writeFileSync(join(context, '.containerignore'), ignore);
		const containerfile = join(context, 'sub', 'Containerfile');
		writeFileSync(containerfile, 'FROM scratch\nCOPY . /x\n');
		const { staged, work } = stage(containerfile, context);
		const dockerignore = `${staged}.dockerignore`;
		expect({
			staged,
			dockerignore: existsSync(dockerignore) ? readFileSync(dockerignore, 'utf8') : null,
			containerfile: existsSync(staged) ? readFileSync(staged, 'utf8') : null,
		}).toEqual({ staged: join(work, 'Containerfile'), dockerignore: ignore, containerfile: 'FROM scratch\nCOPY . /x\n' });
	});

	test('ig02 the repository\'s .containerignore is staged with the same lines for the headless build', () => {
		const { staged } = stage(join(root, 'packages', 'headless', 'Containerfile'), root);
		const lines = (p: string): string[] => readFileSync(p, 'utf8').split(/\r?\n/);
		expect(existsSync(`${staged}.dockerignore`) ? lines(`${staged}.dockerignore`) : null).toEqual(lines(join(root, '.containerignore')));
	});

	test('ig03 build-image.ts stages through the seam', () => {
		const text = readFileSync(join(root, 'packaging', 'images', 'build-image.ts'), 'utf8');
		expect(/import\s*\{[^}]*\bstageBuildxContainerfile\b[^}]*\}\s*from\s*'\.\/buildx-stage\.ts'/.test(text)).toBe(true);
	});

	test('dk-ctl the matcher finds both .dockerignore forms and nothing else', () => {
		expect(committedIgnoreFiles(['.dockerignore', 'deploy/web/Containerfile.dockerignore', 'a/b/.dockerignore', '.containerignore', '.gitignore', 'docs/dockerignore.md'])).toEqual(['.dockerignore', 'deploy/web/Containerfile.dockerignore', 'a/b/.dockerignore']);
	});

	test('dk01 no .dockerignore or *.dockerignore is committed', () => {
		const r = spawnSync('git', ['ls-files', '-z'], { cwd: root, encoding: 'utf8', timeout: 60_000, killSignal: 'SIGKILL' });
		expect(r.status).toBe(0);
		expect(committedIgnoreFiles(r.stdout.split('\0').filter(Boolean))).toEqual([]);
	});
});
