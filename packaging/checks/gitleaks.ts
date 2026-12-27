// The pinned gitleaks (M5-S2, ADR-0006 R-M5-S2 §3): resolve the binary from gitleaks.json (download once, verify the archive's sha256
// before unpacking, record the binary's own sha256 and check it on every use), and run it with --no-git --redact over a directory.
// Findings carry the rule and the file, never the match: --redact hides the secret and this module does not read it. Node's type
// stripping runs it: erasable syntax only.
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { gunzipped, summarise } from './tar.ts';
import { sha256 } from './common.ts';

interface Pin {
	version: string;
	member: string;
	assets: Record<string, { url: string; sha256: string }>;
}

const pin = (): Pin => JSON.parse(readFileSync(join(import.meta.dirname, 'gitleaks.json'), 'utf8')) as Pin;

export interface Leak {
	rule: string;
	// The file, relative to the scanned directory.
	file: string;
}

const download = async (url: string): Promise<Buffer> => {
	const response = await fetch(url, { signal: AbortSignal.timeout(180_000) });
	if (!response.ok) throw new Error(`downloading gitleaks failed: HTTP ${response.status} for ${url}`);
	return Buffer.from(await response.arrayBuffer());
};

// Overridable for an offline run: NOTESTEAD_GITLEAKS=<path to gitleaks 8.30.1>; the version check still applies.
export const gitleaksBinary = async (env: NodeJS.ProcessEnv = process.env): Promise<string> => {
	const p = pin();
	const override = env.NOTESTEAD_GITLEAKS;
	if (override) {
		const v = spawnSync(override, ['version'], { encoding: 'utf8', timeout: 30_000, killSignal: 'SIGKILL' });
		if (v.status !== 0 || !v.stdout.includes(p.version)) throw new Error(`NOTESTEAD_GITLEAKS is not gitleaks ${p.version}`);
		return override;
	}
	const asset = process.platform === 'linux' ? p.assets[process.arch] : undefined;
	if (!asset) throw new Error(`no pinned gitleaks ${p.version} for ${process.platform}/${process.arch}; set NOTESTEAD_GITLEAKS=<path to gitleaks ${p.version}>`);
	const dir = join(env.XDG_CACHE_HOME ?? join(homedir(), '.cache'), 'notestead', 'tools', `gitleaks-${p.version}`);
	const bin = join(dir, 'gitleaks');
	const recorded = join(dir, 'gitleaks.sha256');
	if (existsSync(bin) && existsSync(recorded)) {
		if (sha256(readFileSync(bin)) === readFileSync(recorded, 'utf8').trim()) return bin;
		rmSync(dir, { recursive: true, force: true });
	}
	const archive = await download(asset.url);
	if (sha256(archive) !== asset.sha256) throw new Error(`the gitleaks ${p.version} archive does not match the pinned sha256 (${asset.sha256}); refusing to run it`);
	const work = mkdtempSync(join(tmpdir(), 'nst-gitleaks-'));
	try {
		const file = join(work, 'archive.tar.gz');
		writeFileSync(file, archive);
		const { files } = await summarise(gunzipped(file), path => path === p.member);
		const binary = files.find(f => f.path === p.member)?.content;
		if (!binary) throw new Error(`the gitleaks archive has no ${p.member}`);
		mkdirSync(dir, { recursive: true });
		const tmp = join(dir, `gitleaks.${process.pid}`);
		writeFileSync(tmp, binary);
		chmodSync(tmp, 0o755);
		writeFileSync(recorded, `${sha256(binary)}\n`);
		renameSync(tmp, bin);
	} finally {
		rmSync(work, { recursive: true, force: true });
	}
	return bin;
};

// gitleaks --no-git --redact over `dir`: one Leak per finding. Files over 25 MB are not scanned (gitleaks' own limit setting).
export const scanDirectory = async (dir: string): Promise<Leak[]> => {
	const bin = await gitleaksBinary();
	const work = mkdtempSync(join(tmpdir(), 'nst-gitleaks-report-'));
	try {
		const report = join(work, 'report.json');
		const r = spawnSync(bin, ['detect', '--no-git', '--redact', '--source', dir, '--report-format', 'json', '--report-path', report, '--exit-code', '0', '--no-banner', '--log-level', 'error', '--max-target-megabytes', '25'], { encoding: 'utf8', timeout: 20 * 60_000, killSignal: 'SIGKILL', maxBuffer: 16 * 1024 * 1024 });
		if (r.status !== 0) throw new Error(`gitleaks failed (exit ${r.status}, signal ${r.signal}): ${(r.stderr ?? '').slice(-500)}`);
		if (!existsSync(report)) return [];
		const parsed = JSON.parse(readFileSync(report, 'utf8') || '[]') as { RuleID?: string; File?: string }[] | null;
		const prefix = dir.endsWith('/') ? dir : `${dir}/`;
		return (parsed ?? []).map(f => ({ rule: f.RuleID ?? 'unknown', file: (f.File ?? '').startsWith(prefix) ? (f.File as string).slice(prefix.length) : (f.File ?? '') }));
	} finally {
		rmSync(work, { recursive: true, force: true });
	}
};
