// SPDX-License-Identifier: AGPL-3.0-or-later
// The canary's CodeMirror 5-style content script (docs/test-plans/M2-S12a.md F5): a classic CM5 overlay that gives every
// NSTCANARYWORD the token `nst-canary`, which upstream's CM5 emulation renders as the class `cm-nst-canary`.
const word = 'NSTCANARYWORD';

module.exports = {
	default: () => ({
		plugin: CodeMirror => {
			CodeMirror.defineOption('nstCanary', false, (cm, on) => {
				if (!on) return;
				cm.addOverlay({
					token: stream => {
						if (stream.match(word)) return 'nst-canary';
						stream.next();
						while (!stream.eol() && !stream.match(word, false)) stream.next();
						return null;
					},
				});
			});
		},
		codeMirrorOptions: { nstCanary: true },
	}),
};
