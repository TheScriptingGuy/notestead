// The AGPL canary plugin (docs/test-plans/M2-S12a.md, "The canary fixture"; unit-tested by can-01…05), built per test from our own
// source in tests/fixtures/plugins/canary/ with our ustar writer. Never committed as a binary, and always written under the OS temp
// dir, never under test-results/ or playwright-report/ (licence and artifact rules). The unit and integration tests use the run
// `unit`, so their input is the same bytes on every run; each E2E test passes its own run, so its markers are its own.
import { createHash } from 'node:crypto';
import { readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative, sep } from 'node:path';
import { findRepoRoot } from '../../support/repoRoot.ts';
import { ustar } from '../../support/ustar.ts';
import type { TarEntry } from '../../support/ustar.ts';

export type CanaryVariant = 'no-platforms' | 'desktop' | 'mobile';
export const canaryCommands = ['nstCanaryAppend', 'nstCanaryShared', 'nstCanaryMenuItem', 'nstCanaryNested', 'nstCanaryReport'] as const;
export type CanaryCommand = typeof canaryCommands[number];
export const canaryMarkerWord = 'NSTCANARYWORD';
export const canaryName = 'Notestead test canary';
// The labels the note's action menu shows once the canary runs on web (its three noteToolbar buttons), and the menu-only ones that
// phase 1a never renders (M2-AC27 NEG 1b, M2-AC30-N01). With the menu script (phase 1b) the two menu-only commands get buttons too
// (canaryMenuCommandLabels); the two menu labels never do, and nstCanaryUndeclared has no label at all (it is never registered).
export const canaryToolbarLabels = ['Notestead canary: append marker', 'Notestead canary: shared', 'Notestead canary: report'];
export const canaryMenuCommandLabels = ['Notestead canary: menu item', 'Notestead canary: nested item'];
export const canaryMenuLabels = ['Notestead canary menu', 'Notestead canary submenu'];
export const canaryStartLine = (run: string): string => `nst-canary started ${run}`;
export const canaryMenuOnlyLabels = ['Notestead canary: menu item', 'Notestead canary: nested item', 'Notestead canary menu', 'Notestead canary submenu'];

export interface CanaryOptions {
	variant: CanaryVariant;
	run: string;
	dir: string;
	// changes to the manifest (the unit tests' variants: app_min_version, platforms: [] …); a key set to undefined is removed
	manifest?: Record<string, unknown>;
}

export interface CanaryPlugin {
	path: string;
	sha256: string;
	bytes: Buffer;
	id: string;
	name: string;
	version: string;
	manifest: Record<string, unknown>;
	markers: Record<CanaryCommand, string>;
	toolbarLabels: string[];
	menuOnlyLabels: string[];
}

const ids: Record<CanaryVariant, string> = {
	'no-platforms': 'org.notestead.test.canary',
	'desktop': 'org.notestead.test.canary-desktop',
	'mobile': 'org.notestead.test.canary-mobile',
};
const platformsOf: Record<CanaryVariant, string[] | undefined> = { 'no-platforms': undefined, 'desktop': ['desktop'], 'mobile': ['desktop', 'mobile'] };

const sourceDir = (): string => join(findRepoRoot(), 'tests', 'fixtures', 'plugins', 'canary');

const insideTmp = (dir: string): boolean => {
	const r = relative(realpathSync(tmpdir()), realpathSync(dir));
	return r !== '' && r !== '..' && !r.startsWith(`..${sep}`) && !r.startsWith(sep);
};

// The canary's manifest and archive entries, in memory (order: index.js, cm-canary.js, LICENSE.md, manifest.json).
export const canaryEntries = (opts: Omit<CanaryOptions, 'dir'>): { entries: TarEntry[]; manifest: Record<string, unknown>; markers: Record<CanaryCommand, string> } => {
	if (!/^[A-Za-z0-9-]+$/.test(opts.run)) throw new Error(`canary run ${JSON.stringify(opts.run)}: letters, digits and dashes only`);
	const src = sourceDir();
	const base = JSON.parse(readFileSync(join(src, 'manifest.base.json'), 'utf8')) as Record<string, unknown>;
	const platforms = platformsOf[opts.variant];
	const manifest: Record<string, unknown> = { manifest_version: base.manifest_version, id: ids[opts.variant], ...base, ...(platforms ? { platforms } : {}) };
	for (const [key, value] of Object.entries(opts.manifest ?? {})) {
		if (value === undefined) delete manifest[key];
		else manifest[key] = value;
	}
	const template = readFileSync(join(src, 'index.js'), 'utf8');
	if (!template.includes('__NST_RUN__')) throw new Error('the canary index.js has no run placeholder');
	const index = template.split('__NST_RUN__').join(opts.run);
	const markers = Object.fromEntries(canaryCommands.map(c => [c, `nst-canary-${c}-${opts.run}`])) as Record<CanaryCommand, string>;
	const entries: TarEntry[] = [
		{ name: 'index.js', data: Buffer.from(index, 'utf8') },
		{ name: 'cm-canary.js', data: readFileSync(join(src, 'cm-canary.js')) },
		{ name: 'LICENSE.md', data: readFileSync(join(src, 'LICENSE.md')) },
		{ name: 'manifest.json', data: Buffer.from(`${JSON.stringify(manifest, null, '\t')}\n`, 'utf8') },
	];
	return { entries, manifest, markers };
};

export const canaryArchive = (opts: Omit<CanaryOptions, 'dir'>): Buffer => ustar(canaryEntries(opts).entries);

export const buildCanaryJpl = (opts: CanaryOptions): CanaryPlugin => {
	if (!insideTmp(opts.dir)) throw new Error(`the canary is written only under the OS temp dir (${tmpdir()}), never to ${opts.dir} (M2-S12a licence and artifact rules)`);
	const { entries, manifest, markers } = canaryEntries(opts);
	const bytes = ustar(entries);
	const id = String(manifest.id);
	const path = join(opts.dir, `${id}.jpl`);
	writeFileSync(path, bytes);
	return {
		path,
		sha256: createHash('sha256').update(bytes).digest('hex'),
		bytes,
		id,
		name: String(manifest.name),
		version: String(manifest.version),
		manifest,
		markers,
		toolbarLabels: [...canaryToolbarLabels],
		menuOnlyLabels: [...canaryMenuOnlyLabels],
	};
};
