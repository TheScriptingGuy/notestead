// This repository's workspace packages, resolved the way Node resolves a package's `exports` (string targets only; our manifests
// use no conditions). The root has no link to any workspace (`nmHoistingLimits: workspaces`), so a test can't `import` a bare
// workspace specifier from tests/; it resolves the specifier here and imports the file. Resolving through the manifest keeps the
// row honest: `notestead-mcp/data-api-client` (ADR-0006 R-M5-S7 §12) loads only if notestead-mcp's package.json exports it.
import { join } from 'node:path';
import { workspaceManifests } from './npmPackage.ts';
import { findRepoRoot } from './repoRoot.ts';

// The package part of a bare specifier: `@scope/name/sub` → `@scope/name`, `name/sub` → `name`.
export const packageNameOf = (specifier: string): string => (specifier.startsWith('@') ? specifier.split('/').slice(0, 2).join('/') : specifier.split('/')[0]);

// The absolute file a bare specifier naming one of our workspaces resolves to, or undefined when no workspace has that name or its
// manifest exports no such subpath.
export const resolveWorkspaceExport = (specifier: string, root: string = findRepoRoot()): string | undefined => {
	const name = packageNameOf(specifier);
	const ws = workspaceManifests(root).find(w => w.manifest.name === name);
	if (!ws) return undefined;
	const subpath = specifier === name ? '.' : `.${specifier.slice(name.length)}`;
	const exportsField = ws.manifest.exports;
	let target: unknown;
	if (typeof exportsField === 'string') target = subpath === '.' ? exportsField : undefined;
	else if (exportsField && typeof exportsField === 'object') target = (exportsField as Record<string, unknown>)[subpath];
	else if (subpath === '.') target = ws.manifest.main;
	return typeof target === 'string' ? join(root, 'packages', ws.dir, target) : undefined;
};

// ADR-0006 R-M5-S7 §12: the Data API client is a module of notestead-mcp, reached through this subpath.
export const clientSpecifier = 'notestead-mcp/data-api-client';
// Where §12 puts it (the directory sp01/sp02/sp03 scan); the subpath must resolve to its index.ts.
export const clientSourceDir = (root: string = findRepoRoot()): string => join(root, 'packages', 'mcp', 'src', 'data-api-client');
