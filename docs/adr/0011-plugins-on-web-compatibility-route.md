# ADR-0011: Desktop-only plugins on web: an opt-in plugin compatibility repackager, no patches, upstream contributions deferred

## Status
**Accepted** (user decisions D1 to D6, 2026-11-19; amended 2026-12-12 with the architect's rulings on the M2-S12a test plan, and 2026-12-13 with ruling R9 on dispute D-SE-1, see Amendments). Proposed by the architect on 2026-11-19 with the study [`docs/spikes/PLUGINS-WEB.md`](../spikes/PLUGINS-WEB.md). ADR-0001 is unchanged: zero source patches.

The user decided the six points of PLUGINS-WEB §6:

| # | Question | The user's decision (2026-11-19) | Where it lands |
|---|---|---|---|
| D1 | Build Phase 1 (route D, the repackager)? | **Yes.** Phase 1a, the manifest change, first, so that desktop-only plugins can run on web where that is technically possible. Then phase 1b, the menu script (rendering `views.menus`/`views.menuItems`). **Opt-in per plugin, off by default.** | Decision 1; story M2-S12 |
| D2 | Grant a `patches/` exception (route B)? | **Not now.** No `patches/` exception. | Decision 2 |
| D3 | File upstream PRs/issues (route A) from the user's account? | **Not now.** | Decision 3 |
| D4 | Where does the repackager run? | **A page in the `web` container.** | Decision 1 |
| D5 | Ask plugin authors to declare `mobile` (route E)? | **Not now.** | Decision 3 |
| D6 | Accept the risk wording? | **Accepted** as written in the study, with the feature off by default. | Decision 1 ("Risk statement") |

## Context
- **The ask.** The user wants limitation L2 fixed: desktop-only plugins and the missing plugin APIs working in the web app, "even with a big refactor" (STATUS, 2026-11-19).
- **What the study found** (PLUGINS-WEB, E1 to E6):
  - **Three causes.** Desktop-only plugins fail on web for three different reasons:
    - the **platform gate** (`upstream:packages/lib/services/plugins/PluginService.ts:626-631`, no override);
    - **menus that web never renders** (nothing in app-mobile reads `menu`/`menuItem` views);
    - **Node built-ins** (desktop runs plugins with `nodeIntegration: true`, `upstream:packages/app-desktop/services/plugins/PluginRunner.ts:119-124`; web allows `path` only, `upstream:packages/app-mobile/components/plugins/backgroundPage/pluginRunnerBackgroundPage.ts:13-44`).
  - **The share.** 287 of 411 repository plugins are desktop-only on web. 39 of the 40 most-downloaded of them have no `platforms` field at all.
  - **CodeMirror 5 content scripts** already run through upstream's CM5 emulation once the gate is lifted (`upstream:packages/editor/CodeMirror/CodeMirrorControl.ts:36`).
  - **The payoff.** In a static scan of the top 40, 20 need no upstream change (the gate, plus menus), 11 need new upstream APIs (scoped async fs, imaging, open dialog), and 9 can never work in a browser.
- **The gate, precisely.** `isCompatible` passes when the manifest's `platforms` (or, when it is empty, upstream's default for the id) includes `mobile` and the app version is at least `app_min_version` (`upstream:packages/lib/services/plugins/utils/isCompatible/index.ts:10-13`, `…/minVersionForPlatform.ts:6-22`). The manifest parser ignores fields it doesn't know (`upstream:packages/lib/services/plugins/utils/manifestFromObject.ts:55-79`). "Install from file" copies the `.jpl` to `<pluginDir>/<id>.jpl`, so a file with the same id replaces the installed one (`upstream:packages/lib/services/plugins/PluginService.ts:678-705`).
- **The upstream service worker serves its cache for non-OK same-origin responses** (`upstream:packages/app-mobile/web/serviceWorker.ts:180-187`), and its scope is the whole origin. Any page we add under the app origin is cached by it, and a later 404 for that page is answered with the cached copy.
- **The constraint.** The golden rule "Reuse, never fork" allows `patches/` only when a change is unavoidable. ADR-0001 says zero source patches, and `packages/web-build/src/build.ts:126-129` refuses a modified upstream tree.
- **The current L2** (ARCHITECTURE §9, as corrected in `045c351`): desktop-only plugins install from file but show **Incompatible** and never run; the repository's Install button is disabled for them; `views.menus`/`views.menuItems` are never rendered; the Plugins screen fetches GitHub and up to four third-party mirrors straight from the browser; plugins are per browser profile and not synced.

## Decision
1. **Route D: a plugin compatibility repackager of our own** (D1, D4, D6). Story [M2-S12](../backlog/M2.md).
   - **What it is.** A static page at `/tools/plugin-repack/`, served by the `web` container. Its code lives in `packages/plugin-repack`: a library, the page (built into the `web` image next to the overlay) and a CLI over the same library, which the tests and the `@network` nightly use. All processing happens **in the user's browser**: the page takes a `.jpl` the user picks from disk and offers a new `.jpl` as a download, which the user installs with upstream's "Install from file". It does not fetch plugins from the repository, and it never sends a plugin anywhere.
   - **Off by default.** The `web` container serves the tool only with `PLUGIN_REPACKAGER=on` (unset, empty or `off` means off; any other value refuses to start; Amendment R4). When it is off, every path under `/tools/plugin-repack/` answers **200** with a fixed "turned off" page that contains no tool code. It is 200 and not 404 because the upstream service worker would answer a 404 with a previously cached copy of the tool (Context). The tool never sends `Clear-Site-Data`, because that header would also delete the web app's local profile.
   - **Opt-in per plugin.** For each chosen file, the page shows the plugin's id, name and version, the scan verdict, the exact list of changes it will make, and the risk statement. The download stays disabled until the user ticks an acknowledgment that names that plugin id. There is no batch mode, and one acknowledgment never covers another file.
   - **Phase 1a, the manifest change.** The output's `manifest.json`:
     - `platforms` becomes the original list plus `desktop` and `mobile` (an absent or empty field counts as `["desktop"]`, upstream's default);
     - `name` gains the suffix " (web repack)", so the user can tell it apart in the plugin list;
     - a `notestead_repack` object records the tool version, the input's sha256 and the list of changes;
     - `id`, `version`, `app_min_version` and every other field stay as they are. Keeping the id keeps the plugin's settings and `user_data` namespaces compatible with the desktop install.

     Every other entry of the archive is byte-identical, including the plugin's licence and notice files. The archive ends with one more 512-byte zero block than the input's, so **the output is always larger than the input** (Amendment R9: upstream's extraction cache is keyed on the file size).
   - **Phase 1b, the menu script.** Optional per plugin; offered (pre-selected) when the scan finds `views.menus` or `views.menuItems`. A prelude is prepended to `index.js`, and the original bytes follow unchanged. The prelude:
     - wraps the `window.joplin` global, so that every command registered through `views.menus.create` (nested submenus flattened) or `views.menuItems.create` is **also** registered once as a `noteToolbar` button, which upstream shows in the note's action menu (`upstream:packages/app-mobile/components/screens/Note/Note.tsx:1327`, `:1462-1468`). A command that already has a `noteToolbar` button is not added twice;
     - wraps `window.require` to add a harmless `os` stub (`tmpdir`, `homedir`, `platform`, `EOL`). Every other module keeps upstream's behaviour, including the error for `child_process`;
     - checks its two assumptions first (the plugin script runs after `window.joplin` is set, and the global is replaceable; `upstream:packages/app-mobile/components/plugins/backgroundPage/startStopPlugin.ts:57-66`, `…/initializePluginBackgroundIframe.ts:12`). If either fails, it does nothing except log one line, and the plugin runs as in phase 1a.
   - **What it refuses**, with a reason and no output:
     - a static scan hit for `child_process`, `electron`, `sqlite3` or a native addon (`*.node`); such plugins can never work in a browser;
     - input that is not a well-formed `.jpl`: not a tar, no `manifest.json`, a manifest upstream would reject, two entries with the same name, entries with absolute paths, `..`, links or device files, or more than the size cap (128 MiB; Amendment R6, R7);
     - a plugin that already lists `mobile` ("already compatible"), a plugin whose `app_min_version` is above the web app's reported version (`web.appVersion`, Amendment R1; we never lower it), and a file that is already a repack.

     Hits for `fs`, `fs-extra`, `joplin.fs`, `joplin.imaging`, `showOpenDialog` or `views.noteList` give a named warning ("these features will fail on web"), not a refusal.
   - **Plugin code is data.** The library reads the archive and the bundle as bytes and text. It never evaluates, imports or renders plugin content as HTML. Manifest strings are shown as text only.
   - **The page's own security.** The page shares the app's origin, so a script injection into it could read the decrypted notes in the app's local storage. It is served with `Content-Security-Policy: default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data: blob:; connect-src 'none'; form-action 'none'; frame-ancestors 'none'; base-uri 'none'`. `connect-src 'none'` also makes "never uploads the plugin" enforceable by the browser. The page doesn't open OPFS, IndexedDB or the app's storage.
   - **Risk statement (D6, accepted wording).** Shown on the page next to the acknowledgment, and in the deploy guide: "A repacked plugin was never tested by its author on this platform. It has the same access to your decrypted notes as any plugin. Bug reports about repacked plugins go to Notestead, not to the plugin author or to Joplin."
   - **No redistribution.** We never host, ship or upload third-party plugins or repacked files: not in the repository, the images, release assets or CI artifacts. The page says that the repacked file is for the user's own use, stays under the plugin's own licence, and should not be shared. Test plugins in the repository are written by us (AGPL). The `@network` nightly downloads its real plugins at run time, pinned by sha256, and never keeps them as artifacts.
   - **Trademark.** The page uses Notestead's branding and the "unofficial, not affiliated with JOPLIN SAS" notice (ADR-0010). It ships no upstream logo, and it doesn't change upstream's `index.html` (ADR-0010's "upstream script tags byte-identical" holds). Users reach it by its URL, documented in the deploy guide.
2. **No `patches/`** (D2). ADR-0001's "zero source patches" stands. Route B, and the narrow exception sketched in PLUGINS-WEB §2 B, are not adopted. Only a new user decision can reopen them.
3. **Upstream and plugin-author contributions are deferred** (D3, D5). U15 to U19 (ARCHITECTURE §10) stay **candidates, not filed**, and no plugin author is contacted. We don't write upstream PRs, forum threads or author requests until the user asks. The prelude parts are still built so that each can be switched off by feature detection, should upstream ever add the matching feature.
4. **Not pursued:** `noteList` renderers on web, `joplin.ai` in the browser (AI clients use MCP, ADR-0004), `sqlite3` emulation, a scoped `fs` shim from the plugin side (the sandboxed iframe can't reach OPFS; PLUGINS-WEB §1 #5), and desktop theme and layout plugins.

## Alternatives considered
- **Reuse upstream as-is** (the state before this ADR): desktop-only plugins install but never run, and menus are invisible. It costs nothing, but it doesn't meet the user's ask. It stays the default behaviour: the tool is off by default, and nothing changes for a plugin the user hasn't repacked.
- **Route A: upstream PRs** (a "run anyway" option, menus on mobile, imaging, a scoped fs API). The only path that removes the gaps for every Joplin user and survives bumps for free, but it takes about 4 to 9 months per feature after acceptance, and it uses the user's GitHub account. **Deferred by the user (D3), not rejected.**
- **Route B: carry a patch series** to lift the gate and render menus inside the bundle.
  - It gives the most native result: menus in their proper places, and updates from the repository.
  - It is a feature wish rather than an unavoidable fix, so it breaks the golden rule without a user exception. ADR-0001 would have to be amended.
  - `Note.tsx`-level patches will conflict on some 3.7.x bumps (0.5 to 2 h each, plus a cache-miss rebuild), and every minor means a re-port.
  - **Declined by the user (D2).**
- **Runtime monkey-patching from our overlay** (inject a script into `index.html` to reach `PluginService` inside the webpack bundle). It is a patch in disguise, against bundle internals with no stable names, and it breaks ADR-0010's "upstream script tags byte-identical". Rejected.
- **A big refactor in our own copy of app-mobile** (fs, `noteList`, AI). That is a fork. Rejected by the golden rules, and unaffordable to rebase.
- **Route E: ask plugin authors to declare `mobile`.** The best permanent fix for a plugin that works. **Deferred by the user (D5).**
- **Where the tool runs** (D4): a CLI only (needs Node on the user's machine; no help on a phone or tablet); a server-side endpoint in `web` (the plugin would leave the browser, and Caddy would need code); **a client-side page in `web`** (chosen: no install, nothing uploaded, same code as the test CLI).
- **A 404 when the tool is off.** Simpler, but the upstream service worker answers it from the cache (Context), so a browser that had loaded the tool would keep it. Rejected for the 200 "turned off" page.

## Consequences
- About half of the popular desktop-only plugins can be made to run on web without touching upstream (PLUGINS-WEB §3, phases 1a and 1b; static finding, confirmed per plugin only at run time). Their menu commands appear in the note action menu rather than in their desktop locations, and they don't receive `noteIds`/`folderId` context arguments.
- **No in-app updates for a repacked plugin:** the repository manifest still says desktop-only, so upstream offers no update (`upstream:packages/lib/services/plugins/RepositoryApi.ts:286`). The user repacks the new version. Installing the original `.jpl` again (same id) **and reloading the app** undoes a repack; installing a repack over the original likewise needs a reload (Amendment R9). Installing a **different** file of the same id with the **same size** (typically a new version over an old one) can keep the old one on web, an upstream limitation (R9, L2, U30).
- **L2 stays a limitation** (ARCHITECTURE §9): the tool is opt-in, the plugins still lack `fs`, imaging, the open dialog, `noteList` and the rest, and nothing changes for users who leave it off.
- **New dependencies on upstream internals,** each with a test that catches drift (Verification):
  - the gate's inputs (`platforms`, `app_min_version`) and the parser's tolerance of an extra manifest field;
  - for phase 1b only, the script order and the replaceable `window.joplin` global. If they drift, the prelude switches itself off and the phase 1a change alone keeps working.
- **Security.** A repacked plugin has the same access to the decrypted notes as any plugin, inside the same sandboxed iframe, with no new privilege. It was never tested by its author on this platform. The tool adds one page to the app origin; its CSP, its text-only rendering and its refusal to evaluate plugin code are acceptance criteria (M2-S12). ARCHITECTURE §5 records it.
- **Support.** Our docs and the page send bug reports about repacked plugins to us, not to plugin authors or upstream.
- **Licensing.** The user changes their own copy of a plugin for their own use. We don't distribute the result, so no licence obligation of a third-party plugin attaches to our artifacts. Our package is AGPL-3.0-or-later, and its dependencies follow the licence allow-list (M1-S9).

## Upgrade impact
- **Every bump** runs the repackager's contract tests with the pinned `@joplin/lib` (a repacked canary manifest passes `manifestFromObject` and `isCompatible` for the mobile app type at the pinned version; the original doesn't), the canary prelude contract, and the M2-S12 E2E specs.
- **A failure** is triaged like any other upstream drift (ADR-0005). The feature is opt-in and off by default, so the user may ship a security bump with the repackager marked unsupported in the release notes rather than hold the bump.
- **If upstream ever adds a matching feature** (for example menus on mobile), the bump that brings it runs the same E2E with the matching prelude part switched off by feature detection, and the part is then removed.

## Verification
- PLUGINS-WEB evidence E1 to E6 (code reading and a static scan; not run).
- **Story M2-S12** in [`docs/backlog/M2.md`](../backlog/M2.md):
  - phase 1a: M2-AC22 to M2-AC28 (off-by-default and the service-worker cache, the manifest change, the scan and input refusals, the per-plugin opt-in, local-only processing under CSP, the end-to-end run of a repacked canary against an unrepacked one, and no redistribution);
  - phase 1b: M2-AC29 to M2-AC32 (the prelude insertion, menu commands in the note action menu, the canary contract with the prelude's fail-safe, and the `@network` nightly on two pinned real plugins plus one that must be refused).

## Amendment (2026-12-12, M2-S12a test plan Q1 to Q8): architect's rulings
QA's plan `docs/test-plans/M2-S12a.md` (commit `67498c2`, finding F1, open questions Q1 to Q8) asked for these rulings. R*n* answers Q*n*. Upstream was re-read at the web pin `v3.7.21` (`e41516e6`). R2 and R5 need the user (M2-S12, "User decisions"); the recommendation is written in, and the criteria use it until the user rules.

**R1 (Q1, F1). The version the repackager checks against is the web app's reported version, recorded in the pin file as `web.appVersion`.**
- **The fact.** On web, `PluginService` is initialized with `shim.appVersion()` (`upstream:packages/app-mobile/utils/buildStartupTasks.ts:492-494`, `upstream:packages/app-mobile/services/plugins/PlatformImplementation.ts:32`), and on web that is `require('../../package.json').version` (`upstream:packages/app-mobile/utils/shim-init-react/index.web.ts:106-108`): **app-mobile's `package.json` version, `3.7.0` at `v3.7.21`**. The native app reports its `versionName` instead (`upstream:packages/app-mobile/utils/shim-init-react/index.ts:175-178`; `3.7.11` in `android/app/build.gradle:87` at the same commit). Every tag from `v3.7.1` to `v3.7.21` has `3.7.0` in app-mobile's `package.json`, so in practice the value changes only at a minor bump.
- **Decision.** "The pinned Joplin version" in this ADR and in M2-S12 means **the web app's reported version**. It is stored as a new field `web.appVersion` in `upstream/joplin-version.json` (`"3.7.0"` today), defined as "`version` in `packages/app-mobile/package.json` at `web.commit`".
  - It is not a second pin. It is a fact fixed by `web.commit`, recorded beside it because reading it needs the upstream tree. ADR-0005's "one version pin" holds: the field changes only together with `web.commit`.
  - `packages/plugin-repack` reads it from the pin file at build time (a JSON import, bundled into the page and the CLI) and exports it as `PINNED_APP_VERSION`. No copy of the value is written anywhere under `packages/`.
  - **Not derived from the tag** (that is the F1 bug: a repack of a plugin needing 3.7.5 would still show "Please upgrade Joplin"). **Not derived at build time from the upstream tree:** that would make a small browser library and its per-commit unit tests depend on the multi-GB upstream checkout, which only the web build has.
- **Checks.** `M2-AC23-A01` (every bump, upstream tree at `web.commit`) compares the field with app-mobile's `package.json`. A cheap per-commit check (QA, unit or acceptance layer) requires `web.appVersion` to be `x.y.z` with `x.y` equal to the pin file's `minor`, which catches a minor bump that forgot the field. `M2-AC23-E01` keeps checking the real gate in the browser.
- **Ownership.** The pin file belongs to the senior engineer, who adds the field in M2-S12a. ADR-0005's bump checklist gains the line "set `web.appVersion` from app-mobile's `package.json` at the new commit".
- **Consequence for users (L2).** On our web app, a plugin that needs Joplin 3.7.1 or later shows "Please upgrade Joplin" even though the bundle is 3.7.21, repacked or not, and the repackager refuses it with "needs Joplin <version>". This is upstream behaviour (upstream candidate U29, ARCHITECTURE §10). We never lower `app_min_version`.

**R2 (Q2, user decision S12-UD1). The user's repeating-todos `.jpl` stays as a named allow-list exception (recommended).**
- The committed fixture `tests/fixtures/plugins/repeating-todos/repeating-todos-2.1.2.jpl` (M2-S4, M2-AC9) is the user's own published plugin (GPL-3.0 licence text, MIT in its `package.json`), byte-identical to the official repository's copy (`provenance.json`). It is neither "written by us" nor AGPL, so M2-AC28 as worded would fail on it.
- **Recommendation:** M2-AC28's allow-list has two classes: (a) fixtures we wrote, each with an AGPL notice; (b) **the user's own published plugins**, each pinned by sha256, with its licence file and a `provenance.json` that names the user's repository and the release. Class (b) holds only this file today, and a new entry needs a new user decision. The exception covers the git repository only: the `web` image check (`M2-AC28-C01`), the release assets and CI artifacts have no exception.
- **Licence.** GPL-3.0 and MIT are both compatible with AGPL-3.0-or-later. The fixture is a separate file the tests load at run time, not combined with our code. Its author, the user, can grant the redistribution anyway.
- **Alternatives.** Fetching it at run time makes the per-commit M2-AC9 depend on the internet (it would have to move to `@network`). Replacing it with the canary loses what M2-AC9 proves: that the user's real plugin runs on web.

**R3 (Q3). The in-process gate contract may use `@joplin/lib` 3.7.1 (the CLI's), on conditions.**
- **Verified at the tags:** `git diff v3.7.1 v3.7.21` leaves `isCompatible/index.ts`, `minVersionForPlatform.ts` and `getDefaultPlatforms.ts` unchanged, changes `manifestFromObject.ts` in typing only, and leaves the gate call in `PluginService.runPlugin` (`upstream:packages/lib/services/plugins/PluginService.ts:626-631`) unchanged.
- **Conditions:**
  - the version passed to `isCompatible` is `PINNED_APP_VERSION` (R1), never the CLI's version;
  - a per-commit check fails when the lockfile's `@joplin/lib` major.minor differs from the pin file's `minor` (QA's proposal);
  - **the authority is the browser:** `M2-AC23-E01` checks the real web gate at every run. `M2-AC23-C01`/`C02` are the fast proxy;
  - `@joplin/lib` is imported only by tests. `packages/plugin-repack` never depends on it: the library implements the manifest rules itself, and `C02` catches any disagreement.
- **Fallback** if WO-0 shows the modules don't load outside the monorepo: run the two functions in the `headless` image's Node, at the contract layer. Approved as QA proposed.

**R4 (Q4). An empty `PLUGIN_REPACKAGER=` means off, like unset.** This matches the entrypoint's other variables (`COEP=${COEP:-credentialless}`), and a compose file passing `${PLUGIN_REPACKAGER:-}` sends an empty value when the user sets nothing. Values are compared exactly: case-sensitive, no trimming (`ON` and `on␠` refuse to start). "Any other value" in M2-AC22 means any other non-empty value.

**R5 (Q5, user decision S12-UD2). The offline residual is accepted and documented, not tested (recommended).**
- Upstream's worker answers a network error from its cache (`upstream:packages/app-mobile/web/serviceWorker.ts:190-193`). So a browser that loaded the tool while it was on, and is offline when it next opens the tool, still gets the cached tool after the operator turned it off. The first online load of each tool path replaces the cache entry with the "turned off" page (`M2-AC22-01` step 5).
- **Why accept.** The tool is local-only: under `connect-src 'none'` it can't send anything, it acts only on a file the user picks, and turning it off is a policy choice, not a security fix. The fixes we could make don't work: versioned asset names don't help offline; `Clear-Site-Data` deletes the app's profile; a worker of our own would fight upstream's for the same scope.
- **Documented** in L2 and in the deploy guide: "Turning the tool off takes effect in each browser the next time that browser opens the tool online." No test, because a test can't change upstream's offline behaviour.

**R6 (Q6). The size cap stays 128 MiB (134 217 728 B), with a memory note on the page.**
- Lowering it would refuse real plugins (the largest in the official repository is 83 675 136 B, F7) on desktops, where they fit easily.
- **Memory.** The page holds the input, the output (about the input's size) and the download `Blob`, so the peak is about three times the input: about 250 MB for the largest real plugin, under 3 MB for a typical one. Phone browsers may close the tab before that.
- **Rulings:**
  - the page checks `File.size` against the cap **before** reading the file, so a file over the cap is never loaded into memory;
  - the library scans entry by entry and never decodes the whole archive as one string;
  - an exception while processing (including running out of memory) shows "This file could not be processed in this browser" and offers no download;
  - the page states the cap and "Large plugins may fail on phones; a desktop browser works best" (M2-AC25).

**R7 (Q7). I1, I2 and I3 are confirmed, and M2-AC23/M2-AC24 are amended to say so.**
- **Invalid manifests are refused** (`invalid-manifest`). `manifestFromObject` throws on them (`upstream:packages/lib/services/plugins/utils/manifestFromObject.ts`), so the output would never load.
- **Duplicate entry names are refused** (`ambiguous-archive`). The plan's reason needs one correction: upstream's **web** extractor does not keep the last copy. It throws `Extracting … would overwrite` on the second entry (`upstream:packages/app-mobile/utils/fs-driver/tarExtract.ts:29-31`), inside an async entry handler, so the install fails or stalls. Other extractors keep the last copy. Either way the scan could read one copy while another one runs, so refusing is right. The same extractor throws on anything that is neither a file nor a directory (`:47-49`), which agrees with refusing links and devices.
- **The order of verdicts** is I2's: too large, then not a tar or unsafe entry, then no or invalid manifest, then **already repacked**, then already compatible, then needs Joplin, then blocked module, then output with warnings. Our own output lists `mobile`, and "already repacked" is the more useful fact.
- **"Already lists `mobile`"** means the manifest's `platforms` contains `mobile` (I3). An allow-listed id without `platforms` is repacked; the change is harmless.

**R8 (Q8). The browser's own worker update check is allowed, narrowly, in a worker-controlled context.**
- After a navigation inside its scope, the browser runs the worker's soft update on its own (Service Workers spec, Handle Fetch). The page can't prevent it, and the request carries nothing from the page.
- **Rule for M2-AC26:**
  - in a context the worker never controlled (`M2-AC26-01`), nothing outside `/tools/plugin-repack/` is allowed;
  - in a worker-controlled context (`M2-AC26-02`), the only request allowed outside the prefix is a `GET` of exactly the registered worker script URL (`/serviceWorker.bundle.js`: the page registers its own script's `src`, `upstream:packages/app-mobile/web/serviceWorker.ts:272`, which `upstream:packages/app-mobile/web/public/index.html:39` loads as `./serviceWorker.bundle.js`, at `v3.7.21`; corrected 2026-12-12 from `/serviceWorker.js`, QA's F8), with no body and with the `Service-Worker: script` request header, which the browser sets on worker script fetches. A request without that header, or to any other path, fails the test.

## Amendment (2026-12-13, dispute D-SE-1 of the M2-S12a test plan): architect's ruling R9
**R9. Reinstalling a plugin of the same id on web: the repacker always changes the archive size, and every install of the other file is followed by a reload.** Upstream re-read at the web pin `v3.7.21` (`e41516e6`); the same code is on `dev` today.
- **Upstream facts.**
  - `loadPluginFromPackage` reuses `<cacheDir>/<id>` when the `.jpl`'s size and mtime equal the stored extraction state (`upstream:packages/lib/services/plugins/PluginService.ts:328-337`, "Using already extracted plugin" at `:372`). On web, mtime is the OPFS `File.lastModified` (`upstream:packages/app-mobile/utils/fs-driver/fs-driver-rn.web.worker.ts:436-440`), and `copy` rewrites the existing `<id>.jpl` in place through a sync access handle (`:292-341`, `:404-408`); in the SE's run the mtime did not move (D-SE-1 evidence). So on web the cache key is, in practice, the size alone.
  - `installPlugin` ends with `if (!this.plugins_[plugin.id]) this.setPluginAt(...)` (`:710`): a loaded plugin is never replaced in memory. The new file takes effect only after a reload.
  - **Uninstalling does not clear the cache:** `uninstallPlugin` removes only the `.jpl` and the in-memory entry (`:727-739`); `<cacheDir>/<id>` and its extraction state stay. The `deletePluginFiles` call in `installPlugin` (`:686`) removes the temporary preload's directory (`<cacheDir>/plugin`), not `<cacheDir>/<id>`. "Uninstall first" is therefore not a proven remedy (D-SE-1 option 2 rests on a misreading).
- **Decision (D-SE-1 option 3, amended).**
  1. **The repacker guarantees `size(output) > size(input)`:** it writes one extra 512-byte zero block after the end-of-archive marker (`replaceEntry`/the archive writer in `packages/plugin-repack`). Entries stay byte-identical; upstream's web extractor (`tar-stream`, `upstream:packages/app-mobile/utils/fs-driver/tarExtract.ts`) and GNU tar skip zero blocks, and `M2-AC23-E01`/`M2-AC27-01` prove the web side. A repack and its own original can then never share an extraction, in either direction. This is our code only: no patch, no fork.
  2. **A reload follows every install over a loaded plugin of the same id,** in the tests (`M2-AC27-01` step 8 asserts only after `reload()`) and in the deploy guide ("install, then reload the app").
- **Residual (documented, not worked around):** two *different* files of the same id with the same size (a new version over an old one, original or repacked; a repack is never applied twice, M2-AC24) may keep the old extraction on web after a reload. That is upstream behaviour for any plugin installed from file on web, not something the repacker introduces, and nothing we can fix without patching. L2 states it; upstream candidate **U30** (`installPlugin` should drop the extraction state of `<id>` before loading the copied file, or the web `copy` should produce a new mtime). No recovery recipe is promised until one is verified.
- **Why not the alternatives.** Option 2 alone (document uninstall-first) rests on the misreading above. Making the size depend on a hash of the input would only lower the residual's odds and complicate the format. A content-hash cache key or cache eviction is upstream's to change (U30), not ours to patch.
- **Criteria changed:** M2-AC23 (size invariant, unit) and M2-AC27 "Reversible" (reload before the assertion) in [`docs/backlog/M2.md`](../backlog/M2.md); the Docs line there; ARCHITECTURE L2 and U30.
