// The harness default for every real-CLI profile a test drives itself (M5-H1 C-H1-1; docs/test-plans/M5-H1.md round 3/4).
// `trackLocation` off: the pinned CLI's mknote/mktodo/cp otherwise start an un-awaited geolocation lookup (https://ipwho.is/) and save
// the note again when it answers, which can end the same batch's sync silently (changedDuringSync) and sends the runner's address to a
// third party. The harness never relies on the product turning it off (M5-AC22 is the product's own row).
// In-container fixtures (tests/fixtures/*/…, which mount only their own directory) carry a mirror line marked
// `// mirrors tests/support/cliDefaults.ts`; tests/unit/harness/cli-defaults.test.ts keeps it equal to this object.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export const cliSettingDefaults: Readonly<Record<string, boolean>> = Object.freeze({ trackLocation: false });

// Seeds <profileDir>/settings.json before the first CLI run (or merges into an existing one); the CLI reads it at start.
export const seedCliProfile = (profileDir: string): void => {
	mkdirSync(profileDir, { recursive: true, mode: 0o700 });
	const file = join(profileDir, 'settings.json');
	const current = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown> : {};
	writeFileSync(file, `${JSON.stringify({ ...current, ...cliSettingDefaults }, null, '\t')}\n`, { mode: 0o600 });
};
