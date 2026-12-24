// Runs upstream's own "Change master password" (`updateMasterPassword` of @joplin/lib, the function desktop and mobile call from
// their encryption settings screens) inside an initialised CLI profile, for the M4-S2 M4-AC22 contract row
// (docs/test-plans/M4-S2.md §Fixtures F2; ADR-0003 A10 Verification §3; ADR-0004 R-S2 §7). The pinned CLI has no command for it.
// The CLI's own bootstrap (its main.js: shims, settings, database, EncryptionService) runs unchanged; only the command it executes
// is replaced.
// R-S2 §7 conditions:
//   1. Isolated: this is the ONLY module of the repository that names the CLI's internals (`app.js`, `main.js`,
//      `@joplin/lib/services/e2ee/utils`, `@joplin/lib/services/synchronizer/syncInfoUtils`, `@joplin/lib/models/Setting`); the unit
//      GUARD `fx01` enforces it.
//   2. Self-checking: before acting, every module and function used is checked to exist; afterwards the effect is checked as data
//      (R-S2 §11: the active master key keeps its id, its encrypted `content` changed (sha256 before and after, compared and never
//      printed), the new password is valid for it and the old one is not).
//      Any miss prints `upstream internals moved; see ADR-0004 R-S2 §7` and exits 4, so a pin bump fails loudly here.
//   3. On the bump checklist: docs/testing/strategy.md (re-run the AC22 contract, and integration `fx02`, at every CLI bump).
// argv: <CLI package dir> <profile dir>. stdin: {"old","new"} (never argv).
// stdout: `CHANGED {"keyId":…,"sameKey":true,"contentChanged":true,"newValid":true,"oldValid":false}`; exit 2 if the change fails.
const path = require('node:path');
const { existsSync, readFileSync } = require('node:fs');
const { createHash } = require('node:crypto');

const moved = detail => {
	process.stderr.write(`upstream internals moved; see ADR-0004 R-S2 §7 (${detail})\n`);
	process.exit(4);
};

const [cliDir, profile] = process.argv.slice(2);
const input = JSON.parse(readFileSync(0, 'utf8'));
for (const file of ['app.js', 'main.js']) if (!existsSync(path.join(cliDir, file))) moved(`no ${file} in the CLI package`);
const modules = {
	utils: '@joplin/lib/services/e2ee/utils',
	syncInfo: '@joplin/lib/services/synchronizer/syncInfoUtils',
	setting: '@joplin/lib/models/Setting',
};
const resolved = {};
for (const [key, name] of Object.entries(modules)) {
	try {
		resolved[key] = require.resolve(name, { paths: [cliDir] });
	} catch {
		moved(`cannot resolve ${name}`);
	}
}
const application = require(path.join(cliDir, 'app.js')).default();
if (!application || typeof application.execCommand !== 'function' || typeof application.start !== 'function') moved('the CLI app has no execCommand/start');

const digest = s => createHash('sha256').update(String(s)).digest('hex');
application.execCommand = async () => {
	const { updateMasterPassword, masterPasswordIsValid } = require(resolved.utils);
	const { localSyncInfo, getActiveMasterKey } = require(resolved.syncInfo);
	const Setting = require(resolved.setting).default;
	for (const [name, fn] of Object.entries({ updateMasterPassword, masterPasswordIsValid, localSyncInfo, getActiveMasterKey })) {
		if (typeof fn !== 'function') moved(`${name} is not a function`);
	}
	if (!Setting || typeof Setting.saveAll !== 'function') moved('Setting.saveAll is not a function');
	const before = getActiveMasterKey(localSyncInfo());
	if (!before || !before.id || typeof before.content !== 'string') moved('no active master key with content before the change');
	try {
		await updateMasterPassword(input.old, input.new);
		await Setting.saveAll();
	} catch (error) {
		process.stderr.write(`CHANGE FAILED: ${String(error && error.message).split(input.old).join('<old>').split(input.new).join('<new>')}\n`);
		process.exit(2);
	}
	const after = getActiveMasterKey(localSyncInfo());
	const effect = {
		keyId: before.id,
		sameKey: !!after && after.id === before.id,
		contentChanged: !!after && digest(after.content) !== digest(before.content),
		newValid: !!after && (await masterPasswordIsValid(input.new, after)),
		oldValid: !!after && (await masterPasswordIsValid(input.old, after)),
	};
	if (!effect.sameKey || !effect.contentChanged || !effect.newValid || effect.oldValid) moved(`the change had no effect as data: ${JSON.stringify(effect)}`);
	process.stdout.write(`CHANGED ${JSON.stringify(effect)}\n`);
};
process.argv = [process.argv[0], path.join(cliDir, 'main.js'), '--profile', profile, 'version'];
require(path.join(cliDir, 'main.js'));
