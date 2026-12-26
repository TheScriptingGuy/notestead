// prepack (ADR-0006 R-M5-S7 §5, §10): builds dist/notestead-mcp.js with esbuild, then rewrites the manifest that `yarn pack` is about to pack so it is
// bin-only: no `main`, and `exports` is only `./package.json` (the bin reads its version from it). postpack.mjs restores the workspace manifest, which keeps
// `main`/`exports` -> ./src/index.ts for the headless service. Run by `corepack yarn pack` from packages/mcp.
import { build } from 'esbuild';
import { copyFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const manifestPath = join(root, 'package.json');
const backupPath = join(root, 'package.json.prepack-backup');

// A leftover backup means a previous pack died between prepack and postpack: the backup is the real manifest.
if (existsSync(backupPath)) copyFileSync(backupPath, manifestPath);

// Our own workspace code (this package and data-api-client) is bundled; the third-party runtime packages stay `dependencies` and are external.
await build({
	entryPoints: [join(root, 'bin', 'notestead-mcp.ts')],
	outfile: join(root, 'dist', 'notestead-mcp.js'),
	bundle: true,
	platform: 'node',
	format: 'esm',
	target: 'node22',
	external: ['@modelcontextprotocol/sdk', '@modelcontextprotocol/sdk/*', 'entities'],
	sourcemap: false,
	legalComments: 'none',
	logLevel: 'warning',
});

copyFileSync(manifestPath, backupPath);
const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
delete manifest.main;
manifest.exports = { './package.json': './package.json' };
writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
