// Rule (a)'s upstream side (ADR-0006 R-M5-S1 §3): the sha256 of every upstream file our overlay replaces or removes, read through git at
// the pinned commit. A blobless fetch of that one commit, then only the blobs of the paths below; nothing upstream is stored in this
// repository. An unreachable upstream fails the gate (UpstreamError); it never skips rule (a). Retries are bounded and never on a 404.
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

// Where the bundle's files come from upstream: `dist/` is upstream's `packages/app-mobile/web/public/` after the build and the overlay.
export const distRoot = 'packages/app-mobile/web/public/';
// R-M5-S1 G3: the icon and screenshot directories and the image sources of the app icons.
export const iconPaths = [`${distRoot}icons/`, `${distRoot}screenshots/`, 'Assets/ImageSources/'];

export class UpstreamError extends Error {
	public readonly kind: 'unreachable' | 'missing-commit';
	public constructor(kind: 'unreachable' | 'missing-commit', message: string) {
		super(message);
		this.kind = kind;
	}
}

export interface UpstreamSource {
	repo: string;
	commit: string;
}

export interface OverlayRule {
	path?: string;
	action?: string;
}

// The upstream paths an overlay rule replaces or removes (a directory counts for everything below it).
export const overlayPaths = (rules: OverlayRule[]): string[] =>
	rules.filter(r => typeof r.path === 'string' && (r.action === 'replace' || r.action === 'replaceDir' || r.action === 'remove')).map(r => `${distRoot}${(r.path as string).replace(/^\/+|\/+$/g, '')}`);

const permanent = /not our ref|couldn't find remote ref|could not find remote ref|repository not found|does not exist|\b404\b|unadvertised object|invalid object|bad object|not a valid object|no such (?:remote ref|object)|upload-pack: not our ref/i;
const attempts = 3;
const delaysMs = [1_500, 4_500];

const git = (cwd: string, args: string[], input?: Buffer): { status: number | null; stdout: Buffer; stderr: string } => {
	const r = spawnSync('git', args, {
		cwd, input, timeout: 5 * 60_000, killSignal: 'SIGKILL', maxBuffer: 256 * 1024 * 1024,
		env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_ASKPASS: 'echo', LC_ALL: 'C' },
	});
	return { status: r.status, stdout: r.stdout ?? Buffer.alloc(0), stderr: `${r.stderr ?? ''}${r.error ? ` ${r.error.message}` : ''}` };
};

const tail = (text: string): string => text.split('\n').map(l => l.trim()).filter(Boolean).slice(-2).join(' | ');

export const upstreamHashes = async (source: UpstreamSource, extraPaths: string[]): Promise<Map<string, string>> => {
	const dir = mkdtempSync(join(tmpdir(), 'nst-upstream-'));
	try {
		const setup = [
			['init', '--quiet', '--bare'], ['config', 'core.repositoryformatversion', '1'], ['remote', 'add', 'upstream', source.repo],
			['config', 'remote.upstream.promisor', 'true'], ['config', 'remote.upstream.partialclonefilter', 'blob:none'], ['config', 'extensions.partialClone', 'upstream'],
		];
		for (const args of setup) {
			const r = git(dir, args);
			if (r.status !== 0) throw new UpstreamError('unreachable', `upstream unreachable: ${source.repo}: git ${args[0]} failed: ${tail(r.stderr)}`);
		}
		let lastError = '';
		let fetched = false;
		for (let attempt = 1; attempt <= attempts && !fetched; attempt++) {
			const r = git(dir, ['fetch', '--quiet', '--no-tags', '--depth=1', '--filter=blob:none', 'upstream', source.commit]);
			if (r.status === 0) {
				fetched = true;
				break;
			}
			lastError = tail(r.stderr);
			if (permanent.test(r.stderr)) throw new UpstreamError('missing-commit', `upstream ${source.repo} has no commit ${source.commit} (${lastError})`);
			if (attempt < attempts) await sleep(delaysMs[attempt - 1] ?? 5_000);
		}
		if (!fetched) throw new UpstreamError('unreachable', `upstream unreachable: ${source.repo} after ${attempts} attempts (${lastError})`);
		const tree = git(dir, ['ls-tree', '-r', '-z', source.commit]);
		if (tree.status !== 0) throw new UpstreamError('missing-commit', `upstream ${source.repo} has no tree for commit ${source.commit} (${tail(tree.stderr)})`);
		const wanted = [...iconPaths, ...extraPaths];
		const blobs: { oid: string; path: string }[] = [];
		for (const record of tree.stdout.toString('utf8').split('\0')) {
			const tab = record.indexOf('\t');
			if (tab < 0) continue;
			const [, type, oid] = record.slice(0, tab).split(' ');
			const path = record.slice(tab + 1);
			if (type === 'blob' && wanted.some(w => (w.endsWith('/') ? path.startsWith(w) : path === w || path.startsWith(`${w}/`)))) blobs.push({ oid, path });
		}
		const byHash = new Map<string, string>();
		if (blobs.length === 0) return byHash;
		const batch = git(dir, ['cat-file', '--batch'], Buffer.from(`${blobs.map(b => b.oid).join('\n')}\n`));
		if (batch.status !== 0) throw new UpstreamError('unreachable', `upstream unreachable: ${source.repo}: could not read the upstream blobs (${tail(batch.stderr)})`);
		let at = 0;
		for (const blob of blobs) {
			const eol = batch.stdout.indexOf(0x0a, at);
			const [, kind, size] = batch.stdout.subarray(at, eol).toString('utf8').split(' ');
			if (kind !== 'blob') throw new UpstreamError('unreachable', `upstream unreachable: ${source.repo}: blob ${blob.oid} (${blob.path}) was not delivered`);
			const content = batch.stdout.subarray(eol + 1, eol + 1 + Number(size));
			at = eol + 1 + Number(size) + 1;
			// An empty file would match every empty file in an artifact.
			if (content.length > 0) byHash.set(createHash('sha256').update(content).digest('hex'), blob.path);
		}
		return byHash;
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
};

export const readOverlayRules = (repoRoot: string): OverlayRule[] => {
	const doc = JSON.parse(readFileSync(join(repoRoot, 'packages', 'web-build', 'overlay.json'), 'utf8')) as { rules?: OverlayRule[] };
	return doc.rules ?? [];
};
