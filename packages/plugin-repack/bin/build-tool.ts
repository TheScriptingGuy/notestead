// SPDX-License-Identifier: AGPL-3.0-or-later
// `corepack yarn workspace plugin-repack build:tool`: regenerates deploy/web/tool/app/js/ from the library and the page script.
// Commit the result: the `web` image is built from deploy/web only.
import { mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { buildTool } from './toolBuild.ts';

const repoRoot = join(import.meta.dirname, '..', '..', '..');
const outDir = join(repoRoot, 'deploy', 'web', 'tool', 'app', 'js');
mkdirSync(outDir, { recursive: true });
for (const name of readdirSync(outDir)) rmSync(join(outDir, name), { recursive: true, force: true });
for (const file of buildTool(repoRoot)) writeFileSync(join(outDir, file.name), file.content);
process.stdout.write(`plugin-repack: wrote ${outDir}\n`);
