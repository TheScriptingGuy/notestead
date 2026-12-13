// SPDX-License-Identifier: AGPL-3.0-or-later
// Notestead test canary plugin (docs/test-plans/M2-S12a.md, "The canary fixture"). Plain JavaScript, no bundler, no import of the plugin API package:
// enum values are the published API strings ('noteToolbar', 'codeMirrorPlugin', setting type 2 = string).
// Each command appends its own marker line to the selected note's body. The builder replaces __NST_RUN__ with the test's run id.
/* global joplin, window */

// The self-report (read by phase 1b, M2-AC31), computed before register: is window.joplin set, can it be replaced, does require('os') work.
const selfReport = (() => {
	const report = { joplinSet: false, replaceable: false, os: 'not tried' };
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

		await joplin.views.toolbarButtons.create('nstCanaryAppendButton', 'nstCanaryAppend', 'noteToolbar');
		await joplin.views.toolbarButtons.create('nstCanarySharedButton', 'nstCanaryShared', 'noteToolbar');
		await joplin.views.menuItems.create('nstCanarySharedMenuItem', 'nstCanaryShared');
		await joplin.views.menuItems.create('nstCanaryMenuItemItem', 'nstCanaryMenuItem');
		await joplin.views.menus.create('nstCanaryMenu', 'Notestead canary menu', [
			{ label: 'Notestead canary submenu', submenu: [{ commandName: 'nstCanaryNested' }] },
		]);

		await joplin.contentScripts.register('codeMirrorPlugin', 'nstCanaryCm', './cm-canary.js');
	},
});
