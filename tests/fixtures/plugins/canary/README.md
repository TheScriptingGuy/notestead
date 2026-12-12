# The canary plugin (M2-S12a, M2-S12b)

Our own AGPL test plugin for the plugin repackager (docs/test-plans/M2-S12a.md, "The canary fixture"). It is built per test by
`tests/e2e/support/pluginCanary.ts` into a fresh temp directory and is never committed as a binary. This README is not put into
the archive.

- **Toolbar buttons** (`nstCanaryAppend`, `nstCanaryShared`): shown in the note's action menu once the plugin runs on web (M2-AC27).
- **Menu-only commands** (`nstCanaryMenuItem`, `nstCanaryNested` inside `Notestead canary menu` / `Notestead canary submenu`): not
  rendered on web in phase 1a (M2-AC27 NEG 1b); phase 1b's menu script makes them reachable (M2-AC29).
- **Markers:** each command appends `nst-canary-<command>-<run>` to the selected note's body, which the tests read through the
  headless REST Data API.
- **The CM5 overlay** (`cm-canary.js`): every `NSTCANARYWORD` gets the class `cm-nst-canary` in the editor (M2-AC27 step 6).
- **The self-report** (setting `selfReport` in section `nstCanary`): whether `window.joplin` is set and replaceable and whether
  `require('os')` works; phase 1b's M2-AC31 reads it.
- **No `platforms`** in the base manifest (the builder adds them per variant), and the manifest is the last archive entry.
