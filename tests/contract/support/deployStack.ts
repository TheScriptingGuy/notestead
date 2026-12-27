// M5-S4 (docs/test-plans/M5-S4.md; M5-AC8, AC13, ADR-0003 A20 §3): the contract harness runs the SHIPPED deploy/compose.yaml.
// A run directory under test-results/ mirrors what a user has next to the file: a byte-identical copy of deploy/compose.yaml (the
// row checks the copy's sha256 against the repository's), `.env`, and `secrets/<name>` files made at run time. The test-only
// services come from tests/stack/compose.deploy-override.yaml (O1: it defines neither `headless` nor `backend`). The images under
// test are the deploy file's own .env names (seam I1: NOTESTEAD_WEB_IMAGE, NOTESTEAD_HEADLESS_IMAGE); the subnets and fixed addresses
// are alternative G's .env names (ADR-0006 R-M5-S4 §1: BACKEND_SUBNET, WEB_BACKEND_ADDRESS, FRONTEND_SUBNET, WEB_FRONTEND_ADDRESS,
// CLOUDFLARED_ADDRESS), set to two free /24s per run, so stacks never collide and the override path a user takes is the one run.
// The copy is there because podman-compose has no --project-directory: relative secret paths resolve next to the compose file.
import { spawnSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { nodeImage, usedSubnets, readPin, redact, repoRoot, runId, webImageInfo } from './podman.ts';
import { headlessImage } from './headless.ts';
import { publicUrl } from './services.ts';

export type Engine = 'podman' | 'docker';
export const deployFile = join(repoRoot, 'deploy', 'compose.yaml');
export const overrideFile = join(repoRoot, 'tests', 'stack', 'compose.deploy-override.yaml');
export const listenerDir = join(repoRoot, 'tests', 'fixtures', 'm3-s9', 'in-container');
export const sha256 = (path: string): string => createHash('sha256').update(readFileSync(path)).digest('hex');

export const requireDeployFile = (): void => {
	if (!existsSync(deployFile)) throw new Error('Missing feature (M5-AC8): deploy/compose.yaml does not exist');
};

// `<engine> compose …`; docker must be there for the docker rows (CI's runners have it; the Pi has none, and the row says so).
export const compose = (engine: Engine, args: string[], { timeoutMs = 10 * 60_000, allowFail = false } = {}): { status: number | null; stdout: string; stderr: string } => {
	const r = spawnSync(engine, ['compose', ...args], { cwd: repoRoot, encoding: 'utf8', timeout: timeoutMs, killSignal: 'SIGKILL', maxBuffer: 64 * 1024 * 1024 });
	if (r.error && (r.error as NodeJS.ErrnoException).code === 'ENOENT') throw new Error(`${engine} is not installed here: the ${engine} compose rows run on CI's runners`);
	const out = { status: r.status, stdout: r.stdout ?? '', stderr: r.stderr ?? '' };
	if (!allowFail && r.status !== 0) throw new Error(`${engine} compose ${args.join(' ')} failed (exit ${r.status}): ${redact(out.stderr).slice(-2000)}`);
	return out;
};

// Two free 10.89.200-254 /24 prefixes (the contract range; the shipped defaults stay outside podman's allocation, D1).
const twoFreePrefixes = (): [string, string] => {
	const used = usedSubnets();
	const free: string[] = [];
	for (let third = 254; third >= 200 && free.length < 2; third--) if (!used.has(`10.89.${third}`)) free.push(`10.89.${third}`);
	if (free.length < 2) throw new Error('no two free 10.89.200-254.0/24 subnets for the deploy stack');
	return [free[0], free[1]];
};

export interface DeployRun {
	engine: Engine;
	project: string;
	dir: string;
	composeFile: string;
	envFile: string;
	frontendPrefix: string;
	backendPrefix: string;
	cloudflaredIp: string;
	webFrontendIp: string;
	webBackendIp: string;
	env: Record<string, string>;
	args: (extra: string[]) => string[];
}

// A fresh run directory; `env` overrides the defaults (for example JOPLIN_SERVER_URL). Secret values are random, made here.
export const prepareRun = (engine: Engine, label: string, env: Record<string, string> = {}, { images = true } = {}): DeployRun => {
	requireDeployFile();
	const project = `nst-m5s4-${label}-${runId()}`.toLowerCase().replace(/[^a-z0-9-]/g, '-');
	const dir = join(repoRoot, 'test-results', 'contract', 'm5-s4', project);
	rmSync(dir, { recursive: true, force: true });
	mkdirSync(join(dir, 'secrets'), { recursive: true, mode: 0o700 });
	const composeFile = join(dir, 'compose.yaml');
	copyFileSync(deployFile, composeFile);
	// The fixture account of the throwaway server (createTestUsers): user1@example.com / 111111, upstream's own test values.
	writeFileSync(join(dir, 'secrets', 'joplin_password'), '111111\n', { mode: 0o600 });
	writeFileSync(join(dir, 'secrets', 'e2ee_master_password'), `${randomBytes(16).toString('hex')}\n`, { mode: 0o600 });
	writeFileSync(join(dir, 'secrets', 'cf_tunnel_token'), `nst-fixture-${randomBytes(24).toString('hex')}\n`, { mode: 0o600 });
	const [prefix, backPrefix] = twoFreePrefixes();
	const vars: Record<string, string> = {
		...(images ? { NOTESTEAD_WEB_IMAGE: webImageInfo().image, NOTESTEAD_HEADLESS_IMAGE: headlessImage() } : {}),
		JOPLIN_SERVER_URL: 'http://server:22300',
		JOPLIN_SERVER_PUBLIC_URL: publicUrl,
		JOPLIN_USERNAME: 'user1@example.com',
		FRONTEND_SUBNET: `${prefix}.0/24`,
		WEB_FRONTEND_ADDRESS: `${prefix}.5`,
		CLOUDFLARED_ADDRESS: `${prefix}.10`,
		BACKEND_SUBNET: `${backPrefix}.0/24`,
		WEB_BACKEND_ADDRESS: `${backPrefix}.5`,
		MCP_PUBLIC: 'false',
		TZ: 'Europe/Amsterdam',
		MCP_TIMEZONE: '',
		NST_SERVER_IMAGE: `${readPin().server.image}:${readPin().server.tag}`,
		NST_NODE_IMAGE: nodeImage,
		NST_LISTENER_DIR: listenerDir,
		NST_RUN: runId(),
		...env,
	};
	const envFile = join(dir, '.env');
	writeFileSync(envFile, `${Object.entries(vars).map(([k, v]) => `${k}=${v}`).join('\n')}\n`, { mode: 0o600 });
	return {
		engine, project, dir, composeFile, envFile, frontendPrefix: prefix, backendPrefix: backPrefix, cloudflaredIp: `${prefix}.10`, webFrontendIp: `${prefix}.5`, webBackendIp: `${backPrefix}.5`, env: vars,
		args: extra => ['-p', project, '--env-file', envFile, '-f', composeFile, '-f', overrideFile, ...extra],
	};
};

// `compose config` of the shipped file alone (no override), optionally with the tunnel profile, parsed.
export const renderConfig = (engine: Engine, label: string, { tunnel = false, env = {} }: { tunnel?: boolean; env?: Record<string, string> } = {}): Record<string, unknown> => {
	const run = prepareRun(engine, label, env, { images: false });
	const r = compose(engine, ['-p', run.project, '--env-file', run.envFile, '-f', run.composeFile, ...(tunnel ? ['--profile', 'tunnel'] : []), 'config']);
	return parse(r.stdout) as Record<string, unknown>;
};

export const up = (run: DeployRun): void => {
	compose(run.engine, run.args(['up', '-d']), { timeoutMs: 20 * 60_000 });
};

// The container of a service in this project (podman-compose: <project>_<service>_1; docker: <project>-<service>-1).
export const containerOf = (run: DeployRun, service: string): string => {
	const r = spawnSync(run.engine, ['ps', '-a', '--filter', `label=com.docker.compose.project=${run.project}`, '--filter', `label=com.docker.compose.service=${service}`, '--format', '{{.Names}}'], { encoding: 'utf8', timeout: 60_000, killSignal: 'SIGKILL' });
	const name = (r.stdout ?? '').trim().split('\n').filter(Boolean)[0];
	if (!name) throw new Error(`no ${service} container in project ${run.project}`);
	return name;
};

// The engine's name for a compose network of this project (`<project>_<name>`).
export const networkOf = (run: DeployRun, network: string): string => `${run.project}_${network}`;

export const logs = (run: DeployRun): string => redact(compose(run.engine, run.args(['logs', '--no-color']), { allowFail: true, timeoutMs: 2 * 60_000 }).stdout);

export const down = (run: DeployRun | undefined): void => {
	if (!run) return;
	try {
		mkdirSync(run.dir, { recursive: true });
		writeFileSync(join(run.dir, 'compose-logs.txt'), logs(run));
	} finally {
		compose(run.engine, run.args(['down', '-v', '-t', '10']), { allowFail: true, timeoutMs: 5 * 60_000 });
		rmSync(join(run.dir, 'secrets'), { recursive: true, force: true });
		rmSync(run.envFile, { force: true });
	}
};
