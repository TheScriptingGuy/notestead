// Runs upstream's own "Change master password" (`updateMasterPassword` of @joplin/lib, the function desktop and mobile call from
// their encryption settings screens) inside an initialised CLI profile, for the M4-S2 M4-AC22 contract row
// (docs/test-plans/M4-S2.md §Fixtures F2; ADR-0003 A10 Verification §3). The pinned CLI has no command for it. The CLI's own
// bootstrap (its main.js: shims, settings, database, EncryptionService) runs unchanged; only the command it executes is replaced.
// argv: <CLI package dir> <profile dir>. stdin: {"old","new"} (never argv). stdout: `CHANGED` on success; exit 2 on failure.
const path = require('node:path');
const { readFileSync } = require('node:fs');

const [cliDir, profile] = process.argv.slice(2);
const input = JSON.parse(readFileSync(0, 'utf8'));
const fromCli = m => require(require.resolve(m, { paths: [cliDir] }));
const application = require(path.join(cliDir, 'app.js')).default();
application.execCommand = async () => {
	const { updateMasterPassword } = fromCli('@joplin/lib/services/e2ee/utils');
	const Setting = fromCli('@joplin/lib/models/Setting').default;
	try {
		await updateMasterPassword(input.old, input.new);
		await Setting.saveAll();
	} catch (error) {
		process.stderr.write(`CHANGE FAILED: ${String(error && error.message).split(input.old).join('<old>').split(input.new).join('<new>')}\n`);
		process.exit(2);
	}
	process.stdout.write('CHANGED\n');
};
process.argv = [process.argv[0], path.join(cliDir, 'main.js'), '--profile', profile, 'version'];
require(path.join(cliDir, 'main.js'));
