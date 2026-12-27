// M5-S2 fixture bases (docs/test-plans/M5-S2.md). A passing `web` and `headless` image per platform, and the base images they
// are checked against (`check:image inspect … --base <archive>`, seam I1). Each NEG row changes one thing of a passing base.
// Shared by Jest (CommonJS through ts-jest): no __dirname, no import.meta.
import { fakeCommit, releaseLabels } from './prepublish.ts';
import type { Scratch } from './prepublish.ts';
import { makeOciArchive, platforms, provenancePredicate, spdxDocument } from './ociImages.ts';
import type { ImageConfig, Layer, Platform, PlatformImage, SpdxDocument } from './ociImages.ts';

export const commit = fakeCommit('m5s2-C');
export const webRef = 'ghcr.io/thescriptingguy/notestead-web:9.9.9';
export const headlessRef = 'ghcr.io/thescriptingguy/notestead-headless:9.9.9';
export const caddyRef = 'docker.io/library/caddy:2.11.6-alpine';
export const nodeRef = 'docker.io/library/node:22.23.3-bookworm-slim';

// The labels the pinned Caddy base image carries (`podman image inspect docker.io/library/caddy:2.11.6-alpine`, 2026-12-27).
export const caddyLabels: Record<string, string> = {
	'org.opencontainers.image.description': 'a powerful, enterprise-ready, open source web server with automatic HTTPS written in Go',
	'org.opencontainers.image.documentation': 'https://caddyserver.com/docs',
	'org.opencontainers.image.licenses': 'Apache-2.0',
	'org.opencontainers.image.source': 'https://github.com/caddyserver/caddy-docker',
	'org.opencontainers.image.title': 'Caddy',
	'org.opencontainers.image.url': 'https://caddyserver.com',
	'org.opencontainers.image.vendor': 'Light Code Labs',
	'org.opencontainers.image.version': 'v2.11.6',
};

// Our values for the four extra org.opencontainers.image.* keys the Caddy base sets (ADR-0006 R-M5-S2 §2: strict; declared in both
// Containerfiles through the recipe), on top of the recipe's eleven (R-M5-S1).
export const strictLabels = (kind: 'web' | 'headless'): Record<string, string> => ({
	'org.opencontainers.image.title': `Notestead ${kind} for Joplin (unofficial)`,
	'org.opencontainers.image.vendor': 'TheScriptingGuy',
	'org.opencontainers.image.url': 'https://github.com/TheScriptingGuy/notestead',
	'org.opencontainers.image.documentation': 'https://github.com/TheScriptingGuy/notestead#readme',
});
export const webLabels = (c: string = commit): Record<string, string> => ({ ...releaseLabels(c), ...strictLabels('web') });
export const headlessLabels = (c: string = commit): Record<string, string> => ({ ...releaseLabels(c), ...strictLabels('headless') });

export const webLayers = (): Layer[] => [
	{ files: { 'usr/bin/caddy': '#!/bin/sh\n# M5-S2 fixture: not caddy\n', 'etc/caddy/Caddyfile': ':8080 {\n\troot * /srv/www\n\tfile_server\n}\n' } },
	{ files: { 'srv/www/index.html': '<!DOCTYPE html><title>Notestead</title>\n', 'licenses/LICENSE': 'GNU AFFERO GENERAL PUBLIC LICENSE (fixture)\n' } },
];
export const headlessLayers = (): Layer[] => [
	{ files: { 'usr/local/bin/node': '#!/bin/sh\n# M5-S2 fixture: not node\n', 'etc/passwd': 'root:x:0:0:root:/root:/bin/bash\nnode:x:1000:1000::/home/node:/bin/bash\n' } },
	{ files: { 'app/packages/headless/bin/supervisor.ts': '// M5-S2 fixture\n', 'app/README.md': 'Set JOPLIN_PASSWORD through the joplin_password secret file.\n', 'licenses/LICENSE': 'GNU AFFERO GENERAL PUBLIC LICENSE (fixture)\n' } },
];

export interface FixtureImage {
	platform?: Platform;
	config?: Partial<ImageConfig>;
	// Extra layers on top of the base's.
	extraLayers?: Layer[];
	attestations?: PlatformImage['attestations'];
}

export const webImage = (f: FixtureImage = {}): PlatformImage => ({
	platform: f.platform ?? platforms.arm64,
	config: { user: '65532:65532', env: ['PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin', 'HOME=/tmp'], labels: webLabels(), history: ['/bin/sh -c #(nop) ADD file:base in /', 'COPY Caddyfile /etc/caddy/'], ...(f.config ?? {}) },
	layers: [...webLayers(), ...(f.extraLayers ?? [])],
	...(f.attestations ? { attestations: f.attestations } : {}),
});

export const headlessImage = (f: FixtureImage = {}): PlatformImage => ({
	platform: f.platform ?? platforms.arm64,
	config: { user: '1000:1000', env: ['PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin', 'NODE_ENV=production'], labels: headlessLabels(), history: ['/bin/sh -c #(nop) ADD file:base in /', 'RUN /bin/sh -c corepack yarn workspaces focus --production headless'], ...(f.config ?? {}) },
	layers: [...headlessLayers(), ...(f.extraLayers ?? [])],
	...(f.attestations ? { attestations: f.attestations } : {}),
});

export const caddyBase = (s: Scratch): string => makeOciArchive(s, {
	ref: caddyRef,
	images: [{ platform: platforms.arm64, config: { user: 'root', labels: caddyLabels }, layers: [{ files: { 'usr/bin/caddy': '#!/bin/sh\n# fixture\n' } }] }],
});
export const nodeBase = (s: Scratch): string => makeOciArchive(s, {
	ref: nodeRef,
	images: [{ platform: platforms.arm64, config: { labels: {} }, layers: [{ files: { 'usr/local/bin/node': '#!/bin/sh\n# fixture\n' } }] }],
});

// Both attestations BuildKit adds with --sbom=true --provenance=mode=max.
export const attested = (sbom: SpdxDocument = spdxDocument([])): NonNullable<PlatformImage['attestations']> => ({ sbom, provenance: provenancePredicate() });

// ---- Writable paths (ADR-0006 R-M5-S2 §9) ----

// The writable paths a Containerfile declares in its final stage: its VOLUME paths (JSON array or words) and the paths of a
// `# notestead:writable <path> …` comment (the "documented tmpfs list"), with ${VAR}/$VAR expanded from the final stage's ENV.
export const declaredWritable = (text: string): string[] => {
	const lines = text.replace(/\\\n/g, ' ').split('\n');
	const lastFrom = lines.map((l, n) => (/^\s*FROM\s/i.test(l) ? n : -1)).filter(n => n >= 0).pop() ?? 0;
	const final = lines.slice(lastFrom + 1);
	const env = new Map<string, string>();
	for (const l of final) {
		const m = /^\s*ENV\s+(.*)$/i.exec(l);
		if (!m) continue;
		for (const kv of m[1].matchAll(/([A-Za-z_][A-Za-z0-9_]*)=("[^"]*"|\S+)/g)) env.set(kv[1], kv[2].replace(/^"|"$/g, ''));
	}
	const expand = (p: string): string => p.replace(/\$\{?([A-Za-z_][A-Za-z0-9_]*)\}?/g, (_, n: string) => env.get(n) ?? `$${n}`);
	const out = new Set<string>();
	for (const l of final) {
		const v = /^\s*VOLUME\s+(.*)$/i.exec(l);
		if (v) {
			const raw = v[1].trim();
			const paths = raw.startsWith('[') ? (JSON.parse(raw) as string[]) : raw.split(/\s+/);
			for (const p of paths) out.add(expand(p));
		}
		const c = /^\s*#\s*notestead:writable\s+(.*)$/i.exec(l);
		if (c) for (const p of c[1].trim().split(/\s+/)) out.add(expand(p));
	}
	return [...out].sort();
};

// The final stage's ENV value of `name` (for web's XDG_DATA_HOME and XDG_CONFIG_HOME).
export const finalEnv = (text: string, name: string): string | undefined => {
	const lines = text.replace(/\\\n/g, ' ').split('\n');
	const lastFrom = lines.map((l, n) => (/^\s*FROM\s/i.test(l) ? n : -1)).filter(n => n >= 0).pop() ?? 0;
	let value: string | undefined;
	for (const l of lines.slice(lastFrom + 1)) {
		const m = /^\s*ENV\s+(.*)$/i.exec(l);
		if (!m) continue;
		for (const kv of m[1].matchAll(/([A-Za-z_][A-Za-z0-9_]*)=("[^"]*"|\S+)/g)) if (kv[1] === name) value = kv[2].replace(/^"|"$/g, '');
	}
	return value;
};
