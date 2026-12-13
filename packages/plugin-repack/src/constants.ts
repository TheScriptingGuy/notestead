// SPDX-License-Identifier: AGPL-3.0-or-later
// The three constants of the library. Both versions come from JSON files that are bundled into the page and the CLI, never typed
// here: the web app's reported version is `web.appVersion` in upstream/joplin-version.json (ADR-0011 Amendment R1), the tool's
// own version is this package's `version`.
import pin from '../../../upstream/joplin-version.json' with { type: 'json' };
import pkg from '../package.json' with { type: 'json' };

export const PINNED_APP_VERSION: string = pin.web.appVersion;
export const TOOL_VERSION: string = pkg.version;
// 128 MiB (ADR-0011 Amendment R6): more than 1.5 times the largest plugin in the official repository.
export const MAX_INPUT_BYTES = 134_217_728;
