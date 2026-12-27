// prepack (ADR-0006 R-M5-S7 §5): builds dist/notestead-mcp.js with esbuild. Run by `corepack yarn pack` from packages/mcp. The bin-only manifest (§10) is
// not made here: the workspace manifest has no `main` and `exports` -> ./src/index.ts (for the headless service), and its `publishConfig.exports` is what
// yarn packs instead (only ./package.json). Nothing rewrites a file the other workspaces read, so a pack can run beside the test suites.
import { build } from 'esbuild';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
// Our own workspace code (this package, its data-api-client module included) is bundled; the third-party runtime packages stay `dependencies` and are external.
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
