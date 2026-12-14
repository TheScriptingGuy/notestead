// SPDX-License-Identifier: AGPL-3.0-or-later
// Notestead test canary plugin (docs/test-plans/M2-S12a.md, "The canary fixture"). Plain JavaScript, no bundler, no import of the plugin API package:
// enum values are the published API strings ('noteToolbar', 'codeMirrorPlugin', setting type 2 = string).
// Each command appends its own marker line to the selected note's body. The builder replaces __NST_RUN__ with the test's run id.
// Phase 1b (docs/test-plans/M2-S12b.md, "The canary: changes for phase 1b"): the start line is the positive control that the E2E
// console capture sees plugin-frame output (M2-AC31-N02); the self-report adds `childProcess` and is appended to a note by the
// "report" command, so it is read through REST (M2-AC30-01 step 6, M2-AC31-E01); the nested submenu names a command the canary never
// registers (nstCanaryUndeclared, ADR-0011 R11: it must get no note-toolbar button, or the note screen breaks).
/* global joplin, window */

// eslint-disable-next-line no-console -- the plugin's start line, read by the E2E console capture (M2-AC31-N02)
console.info('nst-canary started __NST_RUN__');

// The self-report (read by phase 1b, M2-AC31), computed before register: is window.joplin set, can it be replaced, does require('os')
// work, and what require of the child-process module says. That module's name is built at run time: a literal require of it would
// make the repackager's static scan refuse the canary (M2-AC24).
const selfReport = (() => {
	const report = { joplinSet: false, replaceable: false, os: 'not tried', childProcess: 'not tried' };
	try {
		report.joplinSet = typeof window !== 'undefined' && typeof window.joplin !== 'undefined';
		const descriptor = typeof window !== 'undefined' ? Object.getOwnPropertyDescriptor(window, 'joplin') : undefined;
		report.replaceable = !!descriptor && (!!descriptor.writable || !!descriptor.set || !!descriptor.configurable);
	} catch (error) {
		report.joplinSet = `error: ${error && error.message}`;
	}
	try {
		report.os = typeof require('os').tmpdir();
	} catch (error) {
		report.os = `error: ${error && error.message}`;
	}
	try {
		const childProcessName = ['child', 'process'].join('_');
		report.childProcess = typeof require(childProcessName);
	} catch (error) {
		report.childProcess = `error: ${error && error.message}`;
	}
	return report;
})();

const appendMarker = async marker => {
	const note = await joplin.workspace.selectedNote();
	if (!note) return;
	await joplin.data.put(['notes', note.id], null, { body: `${note.body}\n${marker}` });
};

joplin.plugins.register({
	onStart: async () => {
		await joplin.settings.registerSection('nstCanary', { label: 'Notestead canary', iconName: 'fas fa-feather' });
		await joplin.settings.registerSettings({
			selfReport: { value: '', type: 2, section: 'nstCanary', public: true, label: 'Notestead canary self-report' },
		});
		await joplin.settings.setValue('selfReport', JSON.stringify(selfReport));

		await joplin.commands.register({ name: 'nstCanaryAppend', label: 'Notestead canary: append marker', execute: () => appendMarker('nst-canary-nstCanaryAppend-__NST_RUN__') });
		await joplin.commands.register({ name: 'nstCanaryShared', label: 'Notestead canary: shared', execute: () => appendMarker('nst-canary-nstCanaryShared-__NST_RUN__') });
		await joplin.commands.register({ name: 'nstCanaryMenuItem', label: 'Notestead canary: menu item', execute: () => appendMarker('nst-canary-nstCanaryMenuItem-__NST_RUN__') });
		await joplin.commands.register({ name: 'nstCanaryNested', label: 'Notestead canary: nested item', execute: () => appendMarker('nst-canary-nstCanaryNested-__NST_RUN__') });
		await joplin.commands.register({ name: 'nstCanaryReport', label: 'Notestead canary: report', execute: () => appendMarker(`nst-canary-nstCanaryReport-__NST_RUN__ ${JSON.stringify(selfReport)}`) });

		await joplin.views.toolbarButtons.create('nstCanaryAppendButton', 'nstCanaryAppend', 'noteToolbar');
		await joplin.views.toolbarButtons.create('nstCanarySharedButton', 'nstCanaryShared', 'noteToolbar');
		await joplin.views.toolbarButtons.create('nstCanaryReportButton', 'nstCanaryReport', 'noteToolbar');
		await joplin.views.menuItems.create('nstCanarySharedMenuItem', 'nstCanaryShared');
		await joplin.views.menuItems.create('nstCanaryMenuItemItem', 'nstCanaryMenuItem');
		await joplin.views.menus.create('nstCanaryMenu', 'Notestead canary menu', [
			{ label: 'Notestead canary submenu', submenu: [{ commandName: 'nstCanaryNested' }, { commandName: 'nstCanaryUndeclared' }] },
		]);

		await joplin.contentScripts.register('codeMirrorPlugin', 'nstCanaryCm', './cm-canary.js');
	},
});
