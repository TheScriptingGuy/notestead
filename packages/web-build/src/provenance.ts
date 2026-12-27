// Where this build comes from: our repository's public URL and exact commit (ADR-0010 source offer, M1-AC5
// bundle-manifest.json). Read from git, never from the network.
import { git } from './upstreamCopy.ts';

export interface OurSource {
	commit: string;
	// True when the working tree differs from the commit (tracked changes or untracked, non-ignored files).
	dirty: boolean;
}

export const ourSource = (repoRoot: string): OurSource => {
	const commit = git(repoRoot, ['rev-parse', 'HEAD']).toString().trim();
	if (!/^[0-9a-f]{40}$/.test(commit)) throw new Error(`git rev-parse HEAD in ${repoRoot} returned ${JSON.stringify(commit)}, not a commit`);
	const dirty = git(repoRoot, ['status', '--porcelain']).toString().trim() !== '';
	return { commit, dirty };
};

// The repository the source offer (source.html) names. Never derived from a local remote: the maintainer's checkout may use an SSH alias
// host, and a fork's remote must not change what a release offers (ADR-0006 R-M5-S1 §6).
export const canonicalRepoUrl = 'https://github.com/TheScriptingGuy/notestead';

// Our repository's public URL: NOTESTEAD_SOURCE_REPO if set (https only, no user info, query or fragment), otherwise the canonical URL.
// `repoRoot` is kept for the callers' signature; the URL no longer depends on it.
export const ourRepoUrl = (_repoRoot: string, env: NodeJS.ProcessEnv = process.env): string => {
	const configured = env.NOTESTEAD_SOURCE_REPO;
	if (configured === undefined || configured.trim() === '') return canonicalRepoUrl;
	const refuse = (why: string): Error => new Error(`cannot use NOTESTEAD_SOURCE_REPO as the public repository URL for the source offer: ${why}. Set it to https://host/path with no user info, query or fragment, or unset it.`);
	let url: URL | undefined;
	try {
		url = new URL(configured.trim());
	} catch {
		url = undefined;
	}
	if (!url) throw refuse('it is not a URL');
	if (url.protocol !== 'https:') throw refuse('it is not an https: URL');
	if (url.username !== '' || url.password !== '') throw refuse('it carries user info');
	if (url.search !== '' || url.hash !== '' || configured.includes('?') || configured.includes('#')) throw refuse('it carries a query or fragment');
	const path = url.pathname.replace(/\/+$/, '').replace(/\.git$/, '');
	if (path === '' || path === '/') throw refuse('it has no repository path');
	return `https://${url.host}${path}`;
};
