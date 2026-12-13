// SPDX-License-Identifier: AGPL-3.0-or-later
// The plugin repackager's library (ADR-0011 decision 1, phase 1a). `repackPlugin` reads a Joplin plugin archive (.jpl, a tar),
// refuses what cannot or should not be repacked, and otherwise returns the same archive with a changed manifest.json: `platforms`
// gains "mobile", `name` gains " (web repack)" and a `notestead_repack` marker records what was done. Every other byte of the
// archive stays as it was. Plugin code is data: it is read as text and never evaluated. No Node API, no network, no storage.
import { MAX_INPUT_BYTES, PINNED_APP_VERSION, TOOL_VERSION } from './constants.ts';
import { listsMobile, meetsMinVersion, parseManifestText, repackedManifest, validateManifest } from './manifest.ts';
import type { Manifest } from './manifest.ts';
import { blockedReason, scanEntries } from './scan.ts';
import type { Blocker, Warning } from './scan.ts';
import { ArchiveError, headerWithSize, readTar, replaceEntry } from './tar.ts';
import type { RefusalCode } from './tar.ts';

export { MAX_INPUT_BYTES, PINNED_APP_VERSION, TOOL_VERSION };
export type { Blocker, Manifest, RefusalCode, Warning };

export interface RepackChange { key: string; description: string }

export interface RepackOk {
	status: 'ok';
	output: Uint8Array;
	manifest: Manifest;
	changes: RepackChange[];
	warnings: Warning[];
}

export interface RepackRefused {
	status: 'refused';
	code: RefusalCode;
	reason: string;
	entry?: string;
	module?: string;
}

export type RepackResult = RepackOk | RepackRefused;

export interface ScanResult {
	blockers: Blocker[];
	warnings: Warning[];
	verdict: string;
}

const hex = (buffer: ArrayBuffer): string => [...new Uint8Array(buffer)].map(b => b.toString(16).padStart(2, '0')).join('');

// A rejected digest (for example out of memory) propagates: the caller shows "could not be processed" and offers no output.
const sha256Hex = async (bytes: Uint8Array): Promise<string> => hex(await crypto.subtle.digest('SHA-256', bytes));

const refusal = (error: ArchiveError): RepackRefused => ({
	status: 'refused',
	code: error.code,
	reason: error.message,
	...(error.entry === undefined ? {} : { entry: error.entry }),
});

const tooLarge = (maxBytes: number): ArchiveError =>
	new ArchiveError('too-large', `This file is larger than ${maxBytes === MAX_INPUT_BYTES ? '128 MiB' : `${maxBytes} bytes`}, the most this tool processes.`);

export const scanPlugin = (input: Uint8Array): ScanResult => {
	try {
		const { blockers, warnings } = scanEntries(readTar(input));
		return { blockers, warnings, verdict: blockers.length > 0 ? blockedReason(blockers) : 'no blocker found' };
	} catch (error) {
		if (error instanceof ArchiveError) return { blockers: [], warnings: [], verdict: error.message };
		throw error;
	}
};

export const repackPlugin = async (input: Uint8Array, options: { maxBytes?: number } = {}): Promise<RepackResult> => {
	const maxBytes = options.maxBytes ?? MAX_INPUT_BYTES;
	try {
		return await repack(input, maxBytes);
	} catch (error) {
		if (error instanceof ArchiveError) return refusal(error);
		throw error;
	}
};

const repack = async (input: Uint8Array, maxBytes: number): Promise<RepackResult> => {
	if (input.length > maxBytes) throw tooLarge(maxBytes);
	const entries = readTar(input);
	const manifestEntry = entries.find(e => !e.isDirectory && e.name === 'manifest.json');
	if (!manifestEntry) throw new ArchiveError('no-manifest', 'The archive has no manifest.json at its root, so it is not a Joplin plugin.');
	const manifest = parseManifestText(new TextDecoder('utf-8').decode(manifestEntry.data));
	validateManifest(manifest);
	if (Object.hasOwn(manifest, 'notestead_repack')) throw new ArchiveError('already-repacked', 'This file is already a repack made by this tool; repacking it again is refused.');
	if (listsMobile(manifest)) throw new ArchiveError('already-compatible', 'This plugin already lists mobile in its platforms: it is already compatible with the web app and needs no repack.');
	const min = manifest.app_min_version as string;
	const meets = meetsMinVersion(PINNED_APP_VERSION, min);
	if (meets === undefined) throw new ArchiveError('invalid-manifest', `manifest.json would be rejected by Joplin: app_min_version ${JSON.stringify(min)} is not a version.`, 'manifest.json');
	if (!meets) {
		throw new ArchiveError('needs-joplin', `This plugin needs Joplin ${min} or later, but the web app reports ${PINNED_APP_VERSION}. The tool never lowers app_min_version, so it cannot be repacked.`);
	}
	const { blockers, warnings } = scanEntries(entries);
	if (blockers.length > 0) {
		return { status: 'refused', code: 'blocked', reason: blockedReason(blockers), entry: blockers[0].entry, module: blockers[0].module };
	}

	const marker = { tool_version: TOOL_VERSION, input_sha256: await sha256Hex(input), changes: ['platforms'] };
	const repacked = repackedManifest(manifest, marker);
	const text = new TextEncoder().encode(`${JSON.stringify(repacked, null, 2)}\n`);
	const output = replaceEntry(input, manifestEntry, headerWithSize(input.subarray(manifestEntry.headerStart, manifestEntry.headerStart + 512), text.length), text);
	return {
		status: 'ok',
		output,
		manifest: JSON.parse(new TextDecoder('utf-8').decode(text)) as Manifest,
		changes: [
			{ key: 'platforms', description: `adds "desktop" and "mobile" where they are missing, so the list becomes ${JSON.stringify(repacked.platforms)}` },
			{ key: 'name', description: 'the name gets the suffix " (web repack)", so you can tell it apart in the plugin list' },
			{ key: 'notestead_repack', description: 'a marker with the tool version, the sha256 of the original file and the list of changes' },
		],
		warnings,
	};
};
