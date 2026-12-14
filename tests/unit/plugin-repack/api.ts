// The library contract the M2-S12a tests call (docs/test-plans/M2-S12a.md D5; the seams for the senior engineer). The assignment
// `api: RepackApi = repack` makes `tsc` check the package's public entry against this contract once it exists; until then the
// import is the RED ("Cannot find module …/packages/plugin-repack/src/index.ts").
import { expect } from '@jest/globals';
import * as repack from '../../../packages/plugin-repack/src/index.ts';
import { tarRecords } from '../../support/tarRecords.ts';

export type RefusalCode =
	| 'too-large' | 'not-a-tar' | 'unsafe-entry' | 'link-entry' | 'device-entry' | 'ambiguous-archive' | 'no-manifest' | 'invalid-json'
	| 'invalid-manifest' | 'already-repacked' | 'already-compatible' | 'needs-joplin' | 'blocked';

export interface Finding { entry: string }
export interface Warning extends Finding { feature: string }
export interface Blocker extends Finding { module: string }

export interface RepackOk {
	status: 'ok';
	output: Uint8Array;
	// the output's manifest, parsed
	manifest: Record<string, unknown>;
	// one item per manifest key the output changes or adds, in the order platforms, name, notestead_repack (I5)
	changes: { key: string; description: string }[];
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
	// "no blocker found", or the refusal reason
	verdict: string;
}

export interface RepackApi {
	repackPlugin: (input: Uint8Array, options?: { maxBytes?: number }) => Promise<RepackResult>;
	scanPlugin: (input: Uint8Array) => ScanResult | Promise<ScanResult>;
	TOOL_VERSION: string;
	PINNED_APP_VERSION: string;
	MAX_INPUT_BYTES: number;
}

export const api: RepackApi = repack;

export const expectOk = (r: RepackResult, what = 'the repack'): RepackOk => {
	if (r.status !== 'ok') throw new Error(`${what}: expected an output, got the refusal ${r.code}: ${r.reason}`);
	return r;
};

export const expectRefused = (r: RepackResult, what = 'the repack'): RepackRefused => {
	if (r.status !== 'refused') throw new Error(`${what}: expected a refusal, got an output of ${r.output.length} bytes`);
	expect(r).not.toHaveProperty('output');
	return r;
};

// The parsed manifest.json of an archive (read with our tar record reader).
export const manifestIn = (archive: Uint8Array): Record<string, unknown> => {
	const entry = tarRecords(Buffer.from(archive)).entries.find(e => e.name === 'manifest.json');
	if (!entry) throw new Error('the archive has no manifest.json');
	return JSON.parse(entry.content.toString('utf8')) as Record<string, unknown>;
};

// ---- M2-S12b, phase 1b (docs/test-plans/M2-S12b.md, "Requirements on the implementation") ----
// The menu option's seams, read at run time so that a library without them fails each test with one named reason (the RED) and
// the type check of the tests stays independent of the library's progress.
export interface MenuFinding { api: 'views.menus' | 'views.menuItems'; entry: string }
export type RepackOkMenus = RepackOk & { menusOffered: boolean };
export type RepackResultMenus = RepackOkMenus | RepackRefused;
export type ScanResultMenus = ScanResult & { menus: MenuFinding[]; menusOffered: boolean };

export interface MenusApi {
	repackPlugin: (input: Uint8Array, options?: { maxBytes?: number; menus?: boolean }) => Promise<RepackResultMenus>;
	scanPlugin: (input: Uint8Array) => ScanResultMenus | Promise<ScanResultMenus>;
	MENU_PRELUDE: string;
	PRELUDE_LOG_PREFIX: string;
}

export const menusApi = (): MenusApi => {
	const lib = repack as unknown as Record<string, unknown>;
	const missing = ['MENU_PRELUDE', 'PRELUDE_LOG_PREFIX'].filter(k => typeof lib[k] !== 'string');
	if (missing.length > 0) throw new Error(`packages/plugin-repack/src/index.ts does not export ${missing.join(' and ')} (docs/test-plans/M2-S12b.md, Requirements on the implementation)`);
	return lib as unknown as MenusApi;
};

export const expectOkMenus = (r: RepackResultMenus, what = 'the repack'): RepackOkMenus => {
	const ok = expectOk(r, what) as RepackOkMenus;
	if (typeof ok.menusOffered !== 'boolean') throw new Error(`${what}: the result has no boolean menusOffered (M2-S12b I-b2)`);
	return ok;
};
