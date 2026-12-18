// "An artificially slow sync" for the M3-AC4 NEG (docs/test-plans/M3-S2.md, c04): a stand-in `cliBinPath` that runs the
// REAL pinned CLI (packages/headless/node_modules/joplin/main.js) in this same process, after waiting `syncDelayMs`
// first when the command is `sync`. Every other command starts at once. Running the CLI in-process (not as a child)
// keeps the supervisor's view unchanged: one direct child per command, which ends by the CLI's own exit code or by the
// supervisor's signal (a SIGTERM during the wait ends it like a SIGTERM during the sync).
// Control: <profile>/../slow-cli.json {"syncDelayMs": <ms>} (outside the CLI profile), read at each start; absent = 0.
// argv as CliRunner passes it: slow-cli.mjs --profile <dir> <command…>.
import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const realMain = join(here, '..', '..', '..', 'packages', 'headless', 'node_modules', 'joplin', 'main.js');
const args = process.argv.slice(2);
const at = args.indexOf('--profile');
const profile = args[at + 1];
const name = args.filter((a, i) => i !== at && i !== at + 1 && !a.startsWith('-')).join(' ');
const controlFile = join(dirname(profile), 'slow-cli.json');
const control = existsSync(controlFile) ? JSON.parse(readFileSync(controlFile, 'utf8')) : {};

if (name === 'sync' && control.syncDelayMs > 0) await new Promise(resolve => setTimeout(resolve, control.syncDelayMs));
process.argv = [process.argv[0], realMain, ...args];
createRequire(import.meta.url)(realMain);
