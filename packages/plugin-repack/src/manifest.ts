// SPDX-License-Identifier: AGPL-3.0-or-later
// The manifest rules the repackager needs, written from upstream's documented behaviour (the plugin manifest format and the
// `manifestFromObject` and `isCompatible` checks of Joplin 3.7). It never imports @joplin/lib: the in-process contract test
// (M2-AC23-C02) compares these rules with upstream's own functions.
import { ArchiveError } from './tar.ts';

export type Manifest = Record<string, unknown>;

const isPlainObject = (value: unknown): value is Manifest => typeof value === 'object' && value !== null && !Array.isArray(value);

// Parses manifest.json: invalid JSON is `invalid-json`, JSON that is not an object is `invalid-manifest`.
export const parseManifestText = (text: string): Manifest => {
	let value: unknown;
	try {
		value = JSON.parse(text);
	} catch (error) {
		throw new ArchiveError('invalid-json', `manifest.json is not valid JSON (${(error as Error).message}).`, 'manifest.json');
	}
	if (!isPlainObject(value)) throw new ArchiveError('invalid-manifest', 'manifest.json is not a JSON object.', 'manifest.json');
	return value;
};

const invalid = (message: string): ArchiveError => new ArchiveError('invalid-manifest', `manifest.json would be rejected by Joplin: ${message}.`, 'manifest.json');

const validateId = (id: string): void => {
	// Upstream allows three ids that predate the length limit.
	if (id.length < 16 && !['Outline', 'outline', 'MyPlugin'].includes(id)) throw invalid('the id cannot be shorter than 16 characters');
	if (id.length > 256) throw invalid('the id cannot be longer than 256 characters');
	if (!/^[0-9a-zA-Z._-]+$/.test(id)) throw invalid(`the id ${JSON.stringify(id)} contains invalid characters (only 0-9, a-z, A-Z, ".", "_" and "-" are allowed)`);
	if (!/^[0-9a-zA-Z]/.test(id)) throw invalid('the id can only start with a number or letter');
	if (!/[0-9a-zA-Z]$/.test(id)) throw invalid('the id can only end with a number or letter');
};

// Throws `invalid-manifest` when upstream's manifestFromObject would throw.
export const validateManifest = (m: Manifest): void => {
	const requiredString = (name: string): string => {
		if (!m[name]) throw invalid(`missing required field ${name}`);
		if (typeof m[name] !== 'string') throw invalid(`field ${name} must be a string`);
		return m[name];
	};
	const optionalString = (name: string): void => {
		if (m[name] && typeof m[name] !== 'string') throw invalid(`field ${name} must be a string`);
	};
	const optionalArray = (name: string): void => {
		if (m[name] && !Array.isArray(m[name])) throw invalid(`field ${name} must be an array`);
	};
	if (!m.manifest_version) throw invalid('missing required field manifest_version');
	if (typeof m.manifest_version !== 'number') throw invalid('field manifest_version must be a number');
	const id = requiredString('id');
	requiredString('name');
	requiredString('version');
	requiredString('app_min_version');
	for (const name of ['author', 'description', 'homepage_url', 'repository_url']) optionalString(name);
	for (const name of ['platforms', 'keywords', 'categories']) optionalArray(name);
	if (m._recommended && typeof m._recommended !== 'boolean') throw invalid('field _recommended must be a boolean');
	validateId(id);
	if (m.platforms && (m.platforms as unknown[]).some(p => typeof p !== 'string')) throw invalid('platforms must be a string array');
	if (m.permissions && typeof (m.permissions as Iterable<unknown>)[Symbol.iterator] !== 'function') throw invalid('permissions must be a list');
};

// "3", "3.7", "3.7.1", with an optional leading "v", pre-release and build parts; x and * count as 0.
const versionPattern = /^v?(\d+)(?:\.(\d+|[x*]))?(?:\.(\d+|[x*]))?(-[0-9a-z.-]+)?(\+[0-9a-z.-]+)?$/i;

export const parseVersion = (text: string): { parts: [number, number, number]; prerelease: boolean } | undefined => {
	const m = versionPattern.exec(text.trim());
	if (!m) return undefined;
	const n = (s: string | undefined): number => (s === undefined || s === 'x' || s === 'X' || s === '*' ? 0 : Number(s));
	return { parts: [n(m[1]), n(m[2]), n(m[3])], prerelease: m[4] !== undefined };
};

// True when the app version is at least `min` (a pre-release of a version is below that version).
export const meetsMinVersion = (appVersion: string, min: string): boolean | undefined => {
	const app = parseVersion(appVersion);
	const need = parseVersion(min);
	if (!app || !need) return undefined;
	for (let i = 0; i < 3; i++) {
		if (app.parts[i] !== need.parts[i]) return app.parts[i] > need.parts[i];
	}
	return !(app.prerelease && !need.prerelease);
};

export const listsMobile = (m: Manifest): boolean => Array.isArray(m.platforms) && (m.platforms as unknown[]).includes('mobile');

// The new platforms list: the original (an absent or empty list counts as ["desktop"], upstream's default), then the missing
// values of ["desktop", "mobile"].
export const repackedPlatforms = (m: Manifest): string[] => {
	const original = Array.isArray(m.platforms) && m.platforms.length > 0 ? [...(m.platforms as string[])] : ['desktop'];
	for (const p of ['desktop', 'mobile']) if (!original.includes(p)) original.push(p);
	return original;
};

export const repackedManifest = (m: Manifest, marker: Manifest): Manifest => {
	const entries: [string, unknown][] = [];
	let hadPlatforms = false;
	// Object.entries and Object.fromEntries define own properties, so a "__proto__" key stays data and cannot reach the prototype.
	for (const [key, value] of Object.entries(m)) {
		if (key === 'platforms') {
			hadPlatforms = true;
			entries.push([key, repackedPlatforms(m)]);
		} else if (key === 'name') {
			entries.push([key, `${m.name as string} (web repack)`]);
		} else {
			entries.push([key, value]);
		}
	}
	if (!hadPlatforms) entries.push(['platforms', repackedPlatforms(m)]);
	entries.push(['notestead_repack', marker]);
	return Object.fromEntries(entries);
};
