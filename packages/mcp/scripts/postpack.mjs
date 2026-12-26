// postpack: puts the workspace manifest back after prepack.mjs rewrote it for the tarball.
import { copyFileSync, existsSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const backupPath = join(root, 'package.json.prepack-backup');
if (existsSync(backupPath)) {
	copyFileSync(backupPath, join(root, 'package.json'));
	rmSync(backupPath);
}
