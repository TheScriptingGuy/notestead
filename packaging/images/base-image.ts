// Prints the final stage's base image reference of an image kind's Containerfile, ARG defaults substituted (M5-S2): images.yml saves that
// base as an OCI archive for `check:image inspect --base`. Node's type stripping runs it: erasable syntax only.
//   node packaging/images/base-image.ts <web|headless>
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { kinds, root } from './build-args.ts';
import type { Kind } from './build-args.ts';

const files: Record<Kind, string> = { web: 'deploy/web/Containerfile', headless: 'packages/headless/Containerfile' };
const kind = process.argv[2] as Kind;
if (!kinds.includes(kind)) {
	process.stderr.write('usage: node packaging/images/base-image.ts <web|headless>\n');
	process.exit(64);
}
const text = readFileSync(join(root, files[kind]), 'utf8');
const args = new Map([...text.matchAll(/^ARG\s+([A-Za-z_]+)=(\S+)/gm)].map(m => [m[1], m[2]]));
const froms = [...text.matchAll(/^FROM\s+(\S+)/gm)].map(m => m[1].replace(/\$\{?([A-Za-z_]+)\}?/g, (_, n: string) => args.get(n) ?? ''));
process.stdout.write(`${froms[froms.length - 1]}\n`);
