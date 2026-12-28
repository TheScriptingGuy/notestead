// The four artifact checks (M5-S1; docs/test-plans/M5-S1.md seams G1 to G5; ADR-0006 R-M5-S1 §5): which rule reads what, per kind.
// Each check appends findings; none stops at the first. Node's type stripping runs it: erasable syntax only.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import {
	Findings, UsageError, checkLabels, checkSourcePage, devMarkerFile, hasNotice, isFullSha, joplinSegment, noticesFile, npmNameSegments,
	referenceSegments, sourceFacts,
} from './common.ts';
import type { Pin } from './common.ts';
import { openOci, scanLayers } from './oci.ts';
import type { Layer } from './oci.ts';
import { installAndRun } from './npm.ts';
import type { Manifest } from './npm.ts';
import { gunzipped, summarise, zstdDecompressed } from './tar.ts';
import type { FileSummary } from './tar.ts';

export interface Context {
	root: string;
	pin: Pin;
	licenseSha: string;
	// Upstream sha256 -> upstream path; absent when the upstream could not be read (then `upstreamError` says why, and (a) fails).
	upstream?: Map<string, string>;
	upstreamError?: string;
	// M5-S3: the release's version; every artifact must carry it (M5-AC6 (version)).
	releaseVersion?: string;
}

const small = 1024 * 1024;
const webRoot = 'srv/www';
const imageLicense = 'licenses/LICENSE';

const rulesA = (ctx: Context, findings: Findings, where: string, file: FileSummary, layer?: Layer): void => {
	const hit = ctx.upstream?.get(file.sha256);
	if (hit !== undefined) findings.ac1('a', `${where}${file.path} is byte-identical to the upstream file ${hit}${layer ? ` (layer ${layer.digest})` : ''}`);
};

const versionFinding = (ctx: Context, findings: Findings, where: string, actual: string | undefined): void => {
	if (ctx.releaseVersion !== undefined && actual !== ctx.releaseVersion) findings.version(`${where} is ${JSON.stringify(actual ?? null)}, the release is ${JSON.stringify(ctx.releaseVersion)}`);
};

const upstreamFinding = (ctx: Context, findings: Findings): void => {
	if (ctx.upstreamError !== undefined) findings.ac1('a', ctx.upstreamError);
};

const licenseFinding = (ctx: Context, findings: Findings, path: string, sha: string | undefined): void => {
	if (sha === undefined) findings.ac1('b', `${path} is missing (the AGPL-3.0-or-later text, byte-equal to the repository's LICENSE)`);
	else if (sha !== ctx.licenseSha) findings.ac1('b', `${path} is not byte-equal to the repository's LICENSE`);
};

const workspaceNames = (root: string): string[] => {
	const dir = join(root, 'packages');
	return readdirSync(dir).filter(d => existsSync(join(dir, d, 'package.json'))).map(d => (JSON.parse(readFileSync(join(dir, d, 'package.json'), 'utf8')) as { name?: string }).name).filter((n): n is string => typeof n === 'string');
};

const bundleManifest = (tarball: string): { notestead?: { commit?: string; dirty?: boolean } } => {
	const path = join(dirname(tarball), 'bundle-manifest.json');
	if (!existsSync(path)) throw new UsageError(`${path} does not exist (bundle-manifest.json sits beside the bundle tarball, as \`web-build package\` writes it)`);
	return JSON.parse(readFileSync(path, 'utf8')) as { notestead?: { commit?: string; dirty?: boolean } };
};

export const checkNpm = async (path: string, ctx: Context): Promise<Findings> => {
	const findings = new Findings();
	upstreamFinding(ctx, findings);
	const { files } = await summarise(gunzipped(path), (p, size) => size <= small && p.startsWith('package/'), file => rulesA(ctx, findings, '', file));
	const byPath = new Map(files.map(f => [f.path, f]));
	const manifestFile = byPath.get('package/package.json');
	if (!manifestFile?.content) throw new UsageError(`${path} has no package/package.json: it is not an npm tarball`);
	const manifest = JSON.parse(manifestFile.content.toString('utf8')) as Manifest;
	versionFinding(ctx, findings, 'the npm manifest package/package.json version', (manifest as { version?: string }).version);
	licenseFinding(ctx, findings, 'package/LICENSE', byPath.get('package/LICENSE')?.sha256);
	const readme = [...byPath.values()].find(f => /^package\/readme(?:\.[a-z]+)?$/i.test(f.path));
	if (!readme?.content) findings.ac1('c', 'package/README.md is missing, so the unofficial notice is not in the README');
	else if (!hasNotice(readme.content.toString('utf8'))) findings.ac1('c', `${readme.path} has no "unofficial, not affiliated with Joplin / JOPLIN SAS" notice (README)`);
	if (!hasNotice(manifest.description ?? '')) findings.ac1('c', 'package.json description has no "unofficial, not affiliated with Joplin / JOPLIN SAS" notice');
	const nameChecks: [string, string[]][] = [['name', npmNameSegments(manifest.name ?? '')], ['tarball file name', [basename(path)]]];
	for (const [what, segments] of nameChecks) {
		const bad = joplinSegment(segments);
		if (bad !== undefined) findings.ac1('d', `the ${what} ${JSON.stringify(what === 'name' ? manifest.name : basename(path))} has a segment starting with "joplin" (${bad})`);
	}
	const ours = new Set(workspaceNames(ctx.root).filter(n => n !== manifest.name));
	let workspaceDependency = false;
	for (const field of ['dependencies', 'optionalDependencies', 'peerDependencies'] as const) {
		for (const [dep, range] of Object.entries(manifest[field] ?? {})) {
			if (ours.has(dep) || String(range).startsWith('workspace:')) {
				workspaceDependency = true;
				findings.ac1('g', `${field} names the workspace ${dep} (${range}); a published package must not depend on a workspace of ours`);
			}
		}
	}
	// G4: a tarball that names a workspace is not installed (it would fetch an unrelated registry package).
	if (!workspaceDependency) await installAndRun(path, manifest, findings);
	return findings;
};

export const checkBundle = async (path: string, ctx: Context): Promise<Findings> => {
	const findings = new Findings();
	upstreamFinding(ctx, findings);
	const manifest = bundleManifest(path);
	const { files } = await summarise(zstdDecompressed(path), p => p === 'source.html', file => rulesA(ctx, findings, '', file));
	const byPath = new Map(files.map(f => [f.path, f]));
	licenseFinding(ctx, findings, 'LICENSE', byPath.get('LICENSE')?.sha256);
	const source = byPath.get('source.html')?.content?.toString('utf8');
	if (source === undefined) findings.ac1('c', 'source.html is missing, so the unofficial notice is not in the bundle');
	else if (!hasNotice(source)) findings.ac1('c', 'source.html has no "unofficial, not affiliated with Joplin / JOPLIN SAS" notice');
	const bad = joplinSegment([basename(path)]);
	if (bad !== undefined) findings.ac1('d', `the bundle file name ${basename(path)} starts with "joplin"`);
	if (!byPath.has(noticesFile)) findings.ac1('e', `${noticesFile} is missing at the bundle root`);
	const facts = source === undefined ? undefined : sourceFacts(source, ctx.pin);
	if (facts && !facts.linksNotices) findings.ac1('e', `source.html does not link ${noticesFile}`);
	for (const f of files) if (basename(f.path) === devMarkerFile) findings.ac2('dev-build', `the bundle carries ${f.path}: a dist re-overlaid for development, not a release build`);
	manifestRules(findings, manifest, facts, 'source.html');
	return findings;
};

// AC2 rules that read bundle-manifest.json: dirty, one-commit and full-sha against a source page's links.
const manifestRules = (findings: Findings, manifest: { notestead?: { commit?: string; dirty?: boolean } }, facts: ReturnType<typeof sourceFacts> | undefined, where: string, label?: string): void => {
	const commit = manifest.notestead?.commit ?? '';
	if (manifest.notestead?.dirty !== false) findings.ac2('dirty', `bundle-manifest.json notestead.dirty is ${JSON.stringify(manifest.notestead?.dirty)}, not false (the bundle was built from a dirty tree)`);
	if (!isFullSha(commit)) findings.ac2('full-sha', `bundle-manifest.json notestead.commit ${JSON.stringify(commit)} is not a full 40-hex SHA`);
	if (facts) checkSourcePage(findings, where, facts);
	const named = [...(facts?.commits ?? [])];
	if (facts && named.length === 0) findings.ac2('one-commit', `${where} links no commit of our repository`);
	const all = new Set([commit, ...named, ...(label === undefined ? [] : [label])]);
	if (all.size > 1) {
		findings.ac2('one-commit', `the artifacts name different commits: bundle-manifest.json ${commit}${label === undefined ? '' : `, the revision label ${label}`}, ${where} ${named.join(', ') || 'none'}`);
	}
};

export const checkWebImage = async (archive: string, bundle: string, ctx: Context): Promise<Findings> => {
	const findings = new Findings();
	upstreamFinding(ctx, findings);
	const manifest = bundleManifest(bundle);
	const image = openOci(archive);
	const merged = await scanLayers(image, p => p === `${webRoot}/source.html`, (layer, file) => rulesA(ctx, findings, '', file, layer));
	licenseFinding(ctx, findings, imageLicense, merged.get(imageLicense)?.sha256);
	licenseFinding(ctx, findings, `${webRoot}/LICENSE`, merged.get(`${webRoot}/LICENSE`)?.sha256);
	const description = image.labels['org.opencontainers.image.description'];
	if (description !== undefined && description.trim() !== '' && !hasNotice(description)) findings.ac1('c', 'label org.opencontainers.image.description has no "unofficial, not affiliated with Joplin / JOPLIN SAS" notice');
	const source = merged.get(`${webRoot}/source.html`)?.content?.toString('utf8');
	if (source === undefined) findings.ac1('c', `${webRoot}/source.html is missing from the image, so the notice is not served`);
	else if (!hasNotice(source)) findings.ac1('c', `${webRoot}/source.html has no "unofficial, not affiliated with Joplin / JOPLIN SAS" notice`);
	referenceFinding(findings, image.ref);
	if (!merged.has(`${webRoot}/${noticesFile}`)) findings.ac1('e', `${webRoot}/${noticesFile} is missing from the image`);
	const facts = source === undefined ? undefined : sourceFacts(source, ctx.pin);
	if (facts && !facts.linksNotices) findings.ac1('e', `${webRoot}/source.html does not link ${noticesFile}`);
	for (const key of merged.keys()) if (basename(key) === devMarkerFile) findings.ac2('dev-build', `the image carries ${key}: a dist re-overlaid for development, not a release build`);
	checkLabels(findings, image.labels, ctx.pin);
	versionFinding(ctx, findings, 'the label org.opencontainers.image.version', image.labels['org.opencontainers.image.version']);
	const revision = image.labels['org.opencontainers.image.revision'];
	if (revision !== undefined && revision !== '' && !isFullSha(revision)) findings.ac2('full-sha', `label org.opencontainers.image.revision ${JSON.stringify(revision)} is not a full 40-hex SHA`);
	manifestRules(findings, manifest, facts, `${webRoot}/source.html`, revision || undefined);
	return findings;
};

export const checkHeadlessImage = async (archive: string, ctx: Context): Promise<Findings> => {
	const findings = new Findings();
	upstreamFinding(ctx, findings);
	const image = openOci(archive);
	const mcpManifest = 'app/packages/mcp/package.json';
	const merged = await scanLayers(image, p => p === mcpManifest, (layer, file) => rulesA(ctx, findings, '', file, layer));
	licenseFinding(ctx, findings, imageLicense, merged.get(imageLicense)?.sha256);
	const description = image.labels['org.opencontainers.image.description'];
	if (description !== undefined && description.trim() !== '' && !hasNotice(description)) findings.ac1('c', 'label org.opencontainers.image.description has no "unofficial, not affiliated with Joplin / JOPLIN SAS" notice');
	referenceFinding(findings, image.ref);
	checkLabels(findings, image.labels, ctx.pin);
	if (ctx.releaseVersion !== undefined) {
		versionFinding(ctx, findings, 'the label org.opencontainers.image.version', image.labels['org.opencontainers.image.version']);
		const raw = merged.get(mcpManifest)?.content?.toString('utf8');
		let actual: string | undefined;
		try {
			actual = raw === undefined ? undefined : (JSON.parse(raw) as { version?: string }).version;
		} catch {
			actual = undefined;
		}
		versionFinding(ctx, findings, `${mcpManifest} version (the HTTP MCP serverInfo.version)`, actual);
	}
	const revision = image.labels['org.opencontainers.image.revision'];
	if (revision !== undefined && revision !== '' && !isFullSha(revision)) findings.ac2('full-sha', `label org.opencontainers.image.revision ${JSON.stringify(revision)} is not a full 40-hex SHA`);
	return findings;
};

const referenceFinding = (findings: Findings, ref: string): void => {
	if (ref === '') {
		findings.ac1('d', 'the archive names no image reference (org.opencontainers.image.ref.name)');
		return;
	}
	const bad = joplinSegment(referenceSegments(ref));
	if (bad !== undefined) findings.ac1('d', `the image reference ${ref} has a repository segment starting with "joplin" (${bad})`);
};
