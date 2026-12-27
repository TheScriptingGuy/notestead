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

// Our values for every org.opencontainers.image.* key the Caddy base sets (Q2 of the plan, provisional strict reading): the
// recipe's eleven (R-M5-S1) plus title, url, documentation and vendor.
export const webLabels = (c: string = commit): Record<string, string> => ({
	...releaseLabels(c),
	'org.opencontainers.image.title': 'Notestead web (for Joplin, unofficial)',
	'org.opencontainers.image.url': 'https://github.com/TheScriptingGuy/notestead',
	'org.opencontainers.image.documentation': 'https://github.com/TheScriptingGuy/notestead#readme',
	'org.opencontainers.image.vendor': 'Notestead',
});
export const headlessLabels = (c: string = commit): Record<string, string> => releaseLabels(c);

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
