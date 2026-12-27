// The one source of the image labels' values (M5-S1; ADR-0006 R-M5-S1 §4 and its addendum Q11; docs/test-plans/M5-S1.md G6). Both
// Containerfiles declare eleven `ARG`s with no default; this module computes their values from git, upstream/joplin-version.json and
// the release version. The contract rows `rc01` to `rc03` and the release workflow use it through build-image.ts, so the rows test the
// release build. Node's type stripping runs it: erasable syntax only.
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const canonicalRepo = 'https://github.com/TheScriptingGuy/notestead';
export const root = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');

export type Kind = 'web' | 'headless';
export const kinds: Kind[] = ['web', 'headless'];

// The unofficial notice every description carries (M5-AC1 (c)).
const notice = 'Notestead for Joplin (unofficial, not affiliated with Joplin or JOPLIN SAS)';
export const descriptions: Record<Kind, string> = {
	web: `${notice}: the web UI and the same-origin proxy to your Joplin Server`,
	headless: `${notice}: the headless Joplin Data API, sync and MCP server`,
};

interface Pin {
	minor: string;
	web: { tag: string; commit: string };
	cli: { version: string };
	server: { tag: string };
	syncVersion: number;
}

const git = (args: string[]): string => {
	const r = spawnSync('git', args, { cwd: root, encoding: 'utf8', timeout: 60_000, killSignal: 'SIGKILL' });
	if (r.status !== 0) throw new Error(`git ${args.join(' ')} failed: ${(r.stderr ?? '').trim()}`);
	return r.stdout.trim();
};

// R-M5-S1 §6: `NOTESTEAD_SOURCE_REPO`, when set, must be an https URL without user info, query or fragment. The message never echoes it.
export const sourceRepo = (env: Record<string, string | undefined> = process.env): string => {
	const raw = env.NOTESTEAD_SOURCE_REPO;
	if (raw === undefined || raw === '') return canonicalRepo;
	let url: URL;
	try {
		url = new URL(raw);
	} catch {
		throw new Error('NOTESTEAD_SOURCE_REPO is not a URL');
	}
	if (url.protocol !== 'https:' || url.username !== '' || url.password !== '' || url.search !== '' || url.hash !== '') {
		throw new Error('NOTESTEAD_SOURCE_REPO must be an https: URL without user info, query or fragment');
	}
	return raw.replace(/\/+$/, '');
};

export interface BuildArgs {
	// ARG name to value, in the Containerfiles' order.
	args: Record<string, string>;
	dirty: boolean;
}

// `version` is the release version (X.Y.Z, ADR-0006). Without one the build is a development build `0.0.0-dev.<short sha>`.
export const buildArgs = (kind: Kind, version?: string, env: Record<string, string | undefined> = process.env): BuildArgs => {
	const pin = JSON.parse(readFileSync(join(root, 'upstream', 'joplin-version.json'), 'utf8')) as Pin;
	const revision = git(['rev-parse', 'HEAD']);
	if (!/^[0-9a-f]{40}$/.test(revision)) throw new Error(`git rev-parse HEAD returned ${JSON.stringify(revision)}, not a full SHA`);
	const dirty = git(['status', '--porcelain']) !== '';
	return {
		dirty,
		args: {
			// R-M5-S2 §2: the four labels the base image would otherwise leave as its own.
			IMAGE_TITLE: `Notestead ${kind} for Joplin (unofficial)`,
			IMAGE_VENDOR: 'TheScriptingGuy',
			IMAGE_URL: canonicalRepo,
			IMAGE_DOCUMENTATION: `${canonicalRepo}#readme`,
			IMAGE_SOURCE: sourceRepo(env),
			IMAGE_REVISION: revision,
			IMAGE_LICENSES: 'AGPL-3.0-or-later',
			IMAGE_VERSION: version ?? env.NOTESTEAD_RELEASE_VERSION ?? `0.0.0-dev.${revision.slice(0, 7)}`,
			IMAGE_DESCRIPTION: descriptions[kind],
			JOPLIN_WEB_REF: pin.web.commit,
			JOPLIN_WEB_TAG: pin.web.tag,
			JOPLIN_CLI_VERSION: pin.cli.version,
			JOPLIN_MINOR: pin.minor,
			JOPLIN_SERVER_TESTED: pin.server.tag,
			JOPLIN_SYNC_VERSION: String(pin.syncVersion),
		},
	};
};
