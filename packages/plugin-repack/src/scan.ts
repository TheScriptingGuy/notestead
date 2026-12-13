// SPDX-License-Identifier: AGPL-3.0-or-later
// The static scan of a plugin's JavaScript (ADR-0011, PLUGINS-WEB E6). Plugin code is only ever read as text here: it is matched
// against a few patterns and never evaluated, imported or rendered. Entries are decoded one at a time.
import type { TarEntry } from './tar.ts';

export interface Blocker { module: string; entry: string }
export interface Warning { feature: string; entry: string }

// A module a plugin loads with require(...) or joplin.require(...), in any quoting.
const requireOf = (names: string): RegExp => new RegExp(String.raw`\brequire\s*\(\s*(['"\`])(?:${names})\1\s*\)`);

const blockedModules: { module: string; pattern: RegExp }[] = [
	{ module: 'child_process', pattern: requireOf('(?:node:)?child_process') },
	{ module: 'electron', pattern: requireOf('electron|@electron/[\\w.-]+') },
	{ module: 'sqlite3', pattern: requireOf('sqlite3') },
];

const warningFeatures: { feature: string; pattern: RegExp }[] = [
	{ feature: 'fs', pattern: requireOf('(?:node:)?fs(?:/promises)?') },
	{ feature: 'fs-extra', pattern: requireOf('fs-extra') },
	{ feature: 'joplin.fs', pattern: /\bjoplin\s*\.\s*fs\b/ },
	{ feature: 'joplin.imaging', pattern: /\bjoplin\s*\.\s*imaging\b/ },
	{ feature: 'showOpenDialog', pattern: /\bshowOpenDialog\s*\(/ },
	{ feature: 'views.noteList', pattern: /\bviews\s*\.\s*noteList\b/ },
];

const isJavaScript = (name: string): boolean => /\.(?:[cm]?js)$/i.test(name);

export const NO_BLOCKER_VERDICT = 'no blocker found';

export const scanEntries = (entries: TarEntry[]): { blockers: Blocker[]; warnings: Warning[] } => {
	const blockers: Blocker[] = [];
	const warnings: Warning[] = [];
	for (const entry of entries) {
		if (entry.isDirectory) continue;
		if (/\.node$/i.test(entry.name)) blockers.push({ module: 'native addon', entry: entry.name });
		if (!isJavaScript(entry.name)) continue;
		// One entry at a time: the decode never covers the archive.
		const text = new TextDecoder('utf-8').decode(entry.data);
		for (const { module, pattern } of blockedModules) if (pattern.test(text)) blockers.push({ module, entry: entry.name });
		for (const { feature, pattern } of warningFeatures) if (pattern.test(text)) warnings.push({ feature, entry: entry.name });
	}
	return { blockers, warnings };
};

export const blockedReason = (blockers: Blocker[]): string =>
	`This plugin cannot work in a browser: it needs ${blockers.map(b => `${b.module} (${b.entry})`).join(', ')}.`;
