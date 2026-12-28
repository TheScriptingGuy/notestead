// What the four artifact checks share (M5-S1; ADR-0006 R-M5-S1 §4 to §6, §9; M5.md M5-AC1, M5-AC2): findings, the repository's facts, the
// notice, name segments, source.html's links, and the image labels. Node's type stripping runs it: erasable syntax only.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const canonicalRepo = 'https://github.com/TheScriptingGuy/notestead';
export const licensesExpression = 'AGPL-3.0-or-later';
export const labelPrefix = 'io.github.thescriptingguy.notestead.';
export const devMarkerFile = 'notestead-dev-build.txt';
export const noticesFile = 'third-party-notices.txt';

export type Rule = 'a' | 'b' | 'c' | 'd' | 'e' | 'f' | 'g';
export type Ac2 = 'labels' | 'one-commit' | 'full-sha' | 'dirty' | 'dev-build' | 'canonical-url';

export class Findings {
	public readonly lines: string[] = [];
	public ac1(rule: Rule, message: string): void {
		this.lines.push(`M5-AC1 (${rule}): ${message}`);
	}
	public ac2(id: Ac2, message: string): void {
		this.lines.push(`M5-AC2 (${id}): ${message}`);
	}
	// M5-S3 (M5-S1 lead M1): an artifact whose version is not the release's.
	public version(message: string): void {
		this.lines.push(`M5-AC6 (version): ${message}`);
	}
}

// Thrown for a wrong call (exit 64), never for a finding.
export class UsageError extends Error {}

export interface Pin {
	minor: string;
	web: { repo: string; tag: string; commit: string };
	cli: { version: string };
	server: { tag: string };
	syncVersion: number;
}

// This file is <root>/packaging/checks/common.ts.
export const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
export const readPin = (root: string = repoRoot): Pin => JSON.parse(readFileSync(join(root, 'upstream', 'joplin-version.json'), 'utf8')) as Pin;
export const sha256 = (data: Buffer | string): string => createHash('sha256').update(data).digest('hex');
export const repoLicenseSha = (root: string = repoRoot): string => sha256(readFileSync(join(root, 'LICENSE')));

// The unofficial notice (M5-AC1 (c), the README's rule): all three phrases, in any case.
export const hasNotice = (text: string): boolean => /unofficial/i.test(text) && /not affiliated/i.test(text) && /JOPLIN SAS/i.test(text);

// R-M5-S1 §9: lower-cased segments (an npm name on `/` with a leading `@` dropped; a file name as one); none may start with "joplin".
export const joplinSegment = (segments: string[]): string | undefined => segments.find(s => s.toLowerCase().startsWith('joplin'));
export const npmNameSegments = (name: string): string[] => name.replace(/^@/, '').split('/').filter(Boolean);

// The repository path of an image reference: no registry host, no tag, no digest.
export const referenceSegments = (ref: string): string[] => {
	const noDigest = ref.split('@')[0];
	const parts = noDigest.split('/');
	const last = parts[parts.length - 1].split(':')[0];
	const path = [...parts.slice(0, -1), last];
	const first = path[0];
	const isHost = path.length > 1 && (first.includes('.') || first.includes(':') || first === 'localhost');
	return isHost ? path.slice(1) : path;
};

export const decodeHtml = (s: string): string => s.replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>');
export const hrefs = (html: string): string[] => [...html.matchAll(/href\s*=\s*"([^"]*)"/gi)].map(m => decodeHtml(m[1]));

export interface SourceFacts {
	// Links into our repository (any host or owner spelling: the canonical one, an SSH alias, a fork).
	ours: string[];
	// The commits those links name (`/tree/<sha>`, `/blob/<sha>`), unique, in order of appearance.
	commits: string[];
	linksNotices: boolean;
}

export const sourceFacts = (html: string, pin: Pin): SourceFacts => {
	const upstream = pin.web.repo.replace(/\.git$/, '');
	const all = hrefs(html);
	const isUpstream = (l: string): boolean => l === upstream || l.startsWith(`${upstream}/`);
	const ours = all.filter(l => /^https?:\/\//i.test(l) && !isUpstream(l) && (/github-notestead/i.test(l) || /\/notestead(?:[/?#]|$)/i.test(l) || /\/(?:tree|blob)\/[0-9a-f]{7,40}(?:[/?#]|$)/i.test(l)) && !/^https?:\/\/www\.gnu\.org\//i.test(l));
	const commits = [...new Set(ours.map(l => /\/(?:tree|blob)\/([0-9a-f]{7,40})(?:[/?#]|$)/i.exec(l)?.[1]).filter((c): c is string => c !== undefined))];
	return { ours, commits, linksNotices: all.some(l => l === noticesFile || l.endsWith(`/${noticesFile}`)) };
};

// A release version: X.Y.Z or X.Y.Z-rc.N (never a dev version, never a v prefix).
export const isReleaseVersion = (v: string): boolean => /^\d+\.\d+\.\d+(?:-rc\.\d+)?$/.test(v) && !/^0\.0\.0-dev/.test(v);

export const isFullSha = (s: string): boolean => /^[0-9a-f]{40}$/.test(s);

// AC2's canonical-url and full-sha for one source.html and the commit it names (`where` names the artifact in the message).
export const checkSourcePage = (findings: Findings, where: string, facts: SourceFacts): void => {
	for (const link of facts.ours) {
		if (link !== canonicalRepo && !link.startsWith(`${canonicalRepo}/`)) findings.ac2('canonical-url', `${where} links ${link}, not ${canonicalRepo}`);
	}
	for (const c of facts.commits) if (!isFullSha(c)) findings.ac2('full-sha', `${where} names the commit ${c}, not a full 40-hex SHA`);
};

// R-M5-S1 §4 and the addendum Q11: the eleven labels, each present and non-empty, with the values that are fixed.
export const labelKeys = ['source', 'revision', 'licenses', 'version', 'description'].map(k => `org.opencontainers.image.${k}`)
	.concat(['web-ref', 'web-tag', 'cli-version', 'minor', 'server-tested', 'sync-version'].map(k => `${labelPrefix}joplin.${k}`));

export const checkLabels = (findings: Findings, labels: Record<string, string>, pin: Pin): void => {
	const expected: Record<string, string> = {
		'org.opencontainers.image.source': canonicalRepo,
		'org.opencontainers.image.licenses': licensesExpression,
		[`${labelPrefix}joplin.web-ref`]: pin.web.commit,
		[`${labelPrefix}joplin.web-tag`]: pin.web.tag,
		[`${labelPrefix}joplin.cli-version`]: pin.cli.version,
		[`${labelPrefix}joplin.minor`]: pin.minor,
		[`${labelPrefix}joplin.server-tested`]: pin.server.tag,
		[`${labelPrefix}joplin.sync-version`]: String(pin.syncVersion),
	};
	for (const key of labelKeys) {
		const value = labels[key];
		if (value === undefined) findings.ac2('labels', `label ${key} is missing`);
		else if (value.trim() === '') findings.ac2('labels', `label ${key} is empty`);
		else if (expected[key] !== undefined && value !== expected[key]) findings.ac2('labels', `label ${key} is ${JSON.stringify(value)}, expected ${JSON.stringify(expected[key])}`);
	}
};
