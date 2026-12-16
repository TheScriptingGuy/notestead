# Test plan: SEARCH-1 Synced notes missing from web search on E2EE accounts (investigation)

- **Story:** `docs/backlog/M2.md` §SEARCH-1 (M2-AC35 to M2-AC39), added by the architect at `b6c4736`. Owner QA (planner, then executor) for the characterisation; architect for the finding text, L26/U27 and the M2-AC6 handling; SE only for AC39 option 2. Ties: M2-AC6 (`tests/e2e/m2-s3/search.spec.ts:21`), L6 (headless search lag, out of scope), M2-S8 "(b) arm64, M2-AC6", DNS-2 RU-D18 and RU-26. Test strategy ADR-0007.
- **Branch:** `feat/SEARCH-1-e2ee-search-index`, at `b6c4736`.
- **Planner:** QA specialist (Opus), 2026-12-08. **Work orders:** `docs/test-plans/SEARCH-1-work-orders.md`.
- **Upstream at the pin** (`upstream/joplin-version.json`): web `v3.7.21` (`e41516e66`), CLI 3.7.1, `joplin/server:3.7.2`. Code references are `upstream:` paths at `v3.7.21` unless they say "CLI copy".

## Planning survey

### P1. The three failures, read from their consoles (the inferred arming action)
Read in place from `~/joplin-web-app-work/ci-evidence/<run>/…/m2-s3-search-M2-S3-search--27272--no-note-returns-no-results-chromium/browser-console.log` (the trace's console is the same stream). Times are the harness's receipt timestamps (ms).

| Run (runner) | Sync A: first and second `createLocal` | Target `createLocal` (sync C) | Run start → end (`Inserted`) | Target decryption start → end | Run start − 10 000 ms |
|---|---|---|---|---|---|
| 46052023688 (arm64) | 00.713, 00.766 | 09.939 | 10.766 → 11.183 (1) | 11.001 → 11.129 | **00.766** |
| 46481747200 (x64) | 15.523, 15.561 | 24.738 | 25.561 → 25.896 (1) | 25.801 → 25.924 | **15.561** |
| 47704875993 (arm64) | 43.378, 43.437 | 52.512 | 53.437 → 54.016 (1) | 53.583 → 53.888 | **43.437** |

Findings:
- **The arming action is identified.** In all three, the run's start minus 10 000 ms is, to the millisecond, the log time of sync A's **second** `createLocal`, that is, the moment the **first** item downloaded by sync A was saved and dispatched (`Synchronizer.ts:1066-1103`, then the middleware at `root.tsx:163-166`). Sync A is the web app's scheduled sync after the unlock (it uploads the welcome notes, `createRemote: 10`, and downloads the account's two seeded items, `createLocal: 2`). The architect's candidates ("the unlock's decryption of the seed, or the welcome notes") are refined: it is the seed's **download**, not its decryption (the decryption at +1 s found the timer already armed).
- **Why the gap is ≈ 10 s.** Sync C is the test's step-4 click; between sync A and sync C lies step 3, the headless cycle (a container restart). The target was downloaded 9.13 to 9.23 s after sync A's first `createLocal`, so on those CI runs step 2 + step 3 took ≈ 8 to 9 s. On the Pi the headless cycle takes 36.1 s (`docs/test-plans/M2-S3.md`, M2-AC6 PASS, "cycle headless 36.1 s"), so the run fires long before the target arrives. **This predicts that M2-AC6 cannot fail this way on the Pi** and that the CI failure rate depends on the headless-cycle length; AC35's timeline records both so the tally can test the prediction.
- **Decryption starts 1.06 s after the target's `createLocal` in all three** (1.062, 1.063, 1.071 s): the decryption worker is scheduled after the sync finishes. Sync start → target `createLocal` is 0.30 to 0.36 s. Runs took 0.34 to 0.58 s.
- **x64 (46481747200):** the decryption **ended 28 ms after the run ended** and the note was still never indexed. That fits the mechanism (the decrypted save, its void `ItemChange.add` and its `NOTE_UPDATE_ONE` happened inside the run; only the worker's own end marker came later) and it means the timeline must not require the whole decryption to lie inside the run.
- The `error-context.md` of 47704875993 shows the query in the field; nothing in the console shows a query error. RU-26 (the field not ready) is not ruled out by these files; AC37's control (D4) does that.

### P2. The search screen re-runs a query only when its text changes
`upstream:packages/app-mobile/components/screens/SearchScreen/SearchResults.tsx:29-63`: the query runs in `useQueuedAsyncEffect(…, [query, props.paused, ftsEnabled])`. Nothing re-runs it when notes or the index change, and the screen stays mounted while hidden (`index.tsx`, `visible` only changes the style). So the story's heal probe ("no retyping of the query, then the search lists every note") **cannot list the note even when the index has healed**. D4 replaces it with a retype protocol that still separates "stale index" from "field not ready" (Asks, A1).

### P3. Source of `@joplin/lib` for AC36 (the architect's open point 3): **the pinned CLI's copy, no new dependency**
- **What is available.** The pinned CLI (`joplin@3.7.1`, the only dependency of `packages/headless`) carries `@joplin/lib` **3.7.1** at `packages/headless/node_modules/@joplin/lib` (license `AGPL-3.0-or-later`), compiled JS **with its `.ts` sources**. npm publishes `@joplin/lib` 3.7.1 and **3.7.4** for the 3.7 line (`npm view @joplin/lib versions`, 2026-12-08); none is numbered 3.7.21, because the library is versioned apart from the app tags.
- **Comparison with the web pin** (`diff` of the CLI copy's `.ts` against `~/joplin-web-app-work/upstream-joplin` at `v3.7.21`):

| File | Result | Relevant? |
|---|---|---|
| `services/search/SearchEngine.ts` | differs: one import (`isItemId`, `:24`) and `canSemanticSearch_` (`:731-775`, `:929`), an item-id guard for semantic search | no: `scheduleSyncTables` and `syncTables_` are byte-identical; the CLI copy's lines are one lower after `:24` (`deleteProcessedChanges` at CLI `:280`, pin `:281`) |
| `models/Note.ts` | differs: a `getDirectlyPublishedNoteIds` helper and `updateNoLongerPublishedNotes` (shares) | no: `Note.save`'s `void ItemChange.add` and `NOTE_UPDATE_ONE` dispatch are identical (pin `:969`, `:973-996`) |
| `BaseModel.ts` | differs: chat model types 19/20 | no |
| `shim-init-node.ts` | differs: HTTP agents per protocol | no (timers identical: `timers.setTimeout`, `:818-832`) |
| `models/ItemChange.ts`, `services/ItemChangeUtils.ts`, `services/DecryptionWorker.ts`, `models/BaseItem.ts`, `Synchronizer.ts`, `services/search/SearchEngineUtils.ts` | identical | |

- **Decision D1:** AC36 runs against the CLI's `@joplin/lib` 3.7.1, resolved with `createRequire(<repo>/packages/headless/package.json)`. It **adds no dependency** (nothing changes in any `package.json` or `yarn.lock`), so nothing new reaches a shipped image (the headless image already ships this exact copy as part of the CLI; the web image is built from the pinned web ref and is untouched). npm `@joplin/lib` is **not** used: 3.7.1 is the same code, and 3.7.4 would be a new dependency for no gain. **No user approval is needed.** A pin guard (S1-36-I06) makes the next bump redo this table.
- **Feasibility, measured on the Pi (scratch probe, not committed):**
  - upstream's `testing/test-utils.js` **does not load outside the monorepo** (`Cannot find module 'tesseract.js'`, a dev dependency). It is not used;
  - a minimal set-up loads and works: `shimInit({ nodeSqlite })` with the CLI's `sqlite3` (arm64 binding present), `JoplinDatabase` + `DatabaseDriverNode` (a **named** export) on a temp file, the constants `profileDir`, `rootProfileDir`, `tempDir`, `cacheDir`, `resourceDir`, `appId`, `appType`, `env`, `Logger.initializeGlobalLogger`, `BaseService.logger_`, `loadKeychainServiceAndSettings([KeychainServiceDriverDummy])`, `BaseItem.loadClass('Note'|'Folder')`. One note saved, `syncTables()`, `search(word)` → 1 result; 2.6 s set-up, 2.8 s total;
  - **Jest 29's fake timers do not fake `require('timers')`** (measured: a 10 s `timers.setTimeout` under `jest.useFakeTimers()` gives `getTimerCount() = 0` and never fires). Upstream's node shim uses `timers.setTimeout`/`setInterval` (`shim-init-node.ts:818-832`). **Decision D2:** after `shimInit`, the test rebinds `shim.setTimeout`, `setInterval`, `clearTimeout`, `clearInterval` to the global functions (which Jest fakes). These are public, assignable shim members; nothing upstream is patched.

### P4. The M2-AC6 run order and the CI tally
The CI tally ("every M2-AC6 attempt in the e2e runs on `main` while SEARCH-1 is open") needs AC35's recorder **on `main`**. Agents never push, and the branch reaches `main` only at the merge. Asks, A4.

## Decisions
- **D1** The `@joplin/lib` source (P3).
- **D2** Fake timers through the shim (P3).
- **D3 The timeline's clock and verdict (AC35).**
  - Clock: the harness's receipt timestamp of each console line (the `webApp` fixture's ISO prefix, ms). The page's own offset (`Start at 40.79s`) is kept beside it when the line has one. Test-side events (each query typed, the arming click, a hold's release) are stamped on the same clock with `Date.now()`. The story's "page's clock" is read as this stream; the skew between page and receipt is the console delivery time (single-digit ms on the Pi, to be recorded once in WO-3 from the `Start at` offsets).
  - Markers kept (everything else is dropped; only parsed fields are stored, never a raw line): `Synchronizer: Sync: createLocal: remote exists but local does not: (Remote <id>.md)` (id kept), `Starting scheduled sync`, `Sync: finished`, `Performance: SearchEngine/syncTables: Start|End`, `SearchEngine: Updated FTS table in Nms. Inserted: N. Deleted: N` (N, N), `Performance: DecryptionWorker/start: Start|End` paired with `DecryptionWorker: starting decryption...` (a start with no master key is kept as `decrypt-skip`), the test's own `query` events `{ t, label, listed }` (`label` is `W`, `W+x`, `control`; the word itself is never stored), `arm`, `release`, `heal`.
  - Runs pair each `syncTables: Start` with the next `End`; `armedAt = start − 10 000`.
  - **Verdict per attempt:** `overlap` when (a) the target's `createLocal` lies in a run, **or** the target's decryption interval intersects a run, **and** (b) that run is the **last** run that starts in the attempt's window (from the target's `createLocal` to the attempt's last query). Otherwise `no-overlap`. `undetermined` (with a reason) when the target's `createLocal` or its decryption is not in the console (for example a lost console): it is counted apart, never folded into either verdict. The x64 sample (P1) is the reason the decryption counts by intersection, not by inclusion.
  - The timeline also stores, for the tally: the gap from the first `createLocal` of the previous sync to the target's `createLocal`, the headless-cycle annotation, and the decryption's offsets from its run's start and end.
- **D4 The heal probe, replaced (AC37; Asks A1).** After quiescence, per attempt, in this order, in the same search field:
  1. **Field control:** type the word of a note that is indexed (the account's seed note: its body word, set by the attempt), expect it listed (5 s). This proves the field runs queries.
  2. **Stale check:** clear and retype the attempt word `W`; compare listed with REST. Fewer listed than REST holds = the defect observed. Retyping changes nothing in the index, so a miss here is a stale index, not a field that was not ready.
  3. **Heal:** one unrelated web-UI change (a new notebook, `createNotebook`), no other action; wait for a `SearchEngine/syncTables: End` whose start is after the change (bound: 10 s + **15 s margin** = 25 s from the click; the margin covers λ, the Pi's run length and console delivery); then retype `W` once; every note must be listed within 5 s.
  4. A heal that does not list the note is recorded `heal-failed` (a finding: stop rule), never retried.
- **D5 Forcing the overlap in the browser: a held download (AC37).** On the web, every note or folder dispatch schedules a sync **1 s** later (`registry.ts:72-78`, `syncAsYouTypeInterval` = 1000 off Electron, from the same middleware), so a target already on the server is downloaded about 1 s after any arming change, long before the run. The spec therefore holds the **target's content GET** (`…/items/root:/<id>.md:/content`) with `context.route` until a chosen release time after the arming click, then lets it through unchanged. Only the delivery time of one response is shaped: the app, proxy, server and data are real (a slow network does the same). The `held` variant sweeps the release offset; the `neg` variant is the same flow with the release after the arming run has ended (the index idle). The network recorder already sees the worker's fetch of that path (47704875993's `network.log` lists the target's content GET twice, `page` then `sw`); WO-5 proves the hold works on it before any campaign run.
  - *Amended 2026-12-08 (G2; found by CAL run 1, `wo5/cal-run1-flow-defect.log`):* the change does **not** download anything. The middleware schedules the sync after a note or folder dispatch with `{ syncSteps: Synchronizer.partialSyncSteps }` (`upstream:packages/app-mobile/root.tsx:164`), and `partialSyncSteps = ['update_remote', 'delete_remote']` (`upstream:packages/lib/Synchronizer.ts:85`), with no `delta`. So a target already on the server waits for the next **full** sync: the periodic one (about 75 to 80 s on the Pi) or a press of Synchronise. The forcing is therefore: (1) the hold is installed on the target's content path; (2) the headless creates and uploads the target; (3) the arming change (`createNotebook`, stamped `arm` just before Save); (4) **at once, a press of Synchronise** (`syncWebOnce`, started without awaiting it), whose content GET for the target is held; (5) the release at the cell's offset after `arm` (HELD) or 2 s after the arming run's `End` (NEG); (6) the sync completes and the attempt continues. The held request is the **service worker's** GET (`sw`); no `page` request for the target's content was seen in the five CAL attempts. The arming run starts λ = 0.41 to 0.64 s after 10 s, the held GET arrives 2.6 to 4.7 s after `arm` (so offsets below about 5 s cannot be held), and the decryption starts Δ = 1.25 to 1.61 s after the release. The earlier text ("a target already on the server is downloaded about 1 s after any arming change") is wrong for app-mobile at `v3.7.21` and is kept above only as the plan's history.
- **D6 Bulk variant (AC37).** No hold. The headless creates N notes in a fresh notebook, each with the shared word `W` and its own word `W_i`, uploads them, and the web downloads them in one sync (sync button). The first `createLocal` arms the timer; the burst's decryption tail must end inside the run that starts 10 s later. N is set from a calibration attempt (WO-5): N₀ = ⌈(10 s + ½ · run length) / (per-note download + per-note decryption)⌉, swept over {0.8, 0.9, 1.0, 1.1, 1.2} · N₀, four attempts each. The stale check queries `W_i` for the last 10 notes in download order and for the first 2 (controls), which avoids counting rows in a virtualised list.
- **D7 What counts as reproduced (AC37).**
  - **Reproduced in the browser:** at least one attempt with verdict `overlap`, field control passed, stale check missing a note that REST holds and the web note list shows decrypted, and the heal listing it.
  - **Consistent with the hypothesis:** every defect attempt is `overlap`, and `neg` (20 attempts) and `bulk-control` (10 attempts) have **0** defects.
  - **Against the hypothesis (stop and report):** a defect with `no-overlap` or `undetermined`, a defect in `neg` or `bulk-control`, or a `heal-failed`.
  - Rates are reported as k/n per variant and per sweep cell, with a Wilson 95 % interval. 0 of 20 is a valid result (the story says so).
  - *Amended 2026-12-08 (G2):* every variant runs **25** attempts (NEG was 20, BULKCTL 10). The stop rule allows at most 4 `invalid` per variant, so a completed run keeps at least 21 valid attempts, above the story's 20. `n` in a rate is the number of valid attempts. Invalid attempts are reported, never replaced, and never re-run (G2 ruling 5).
- **D8 The tally's refutation rule (AC35; Asks A2).** The story says a **pass** with `overlap` and no later run refutes the hypothesis. By AC36's control S1-36-I02, a pass with `overlap` is expected whenever the decrypted save's change row is read before the run's last read, and the console cannot see that boundary. The plan reports the literal rule's count, and applies this rule for the finding: **a failure with `no-overlap`** refutes the hypothesis; a pass with `overlap` is counted and reported as "overlap, indexed in the same run" with its decryption offsets.
- **D9 Not gating, and where each test runs.**
  - AC35 unit and AC36 integration run in `corepack yarn test` (both CI runners, ci.yml). AC36 is meant to fail at the bump that fixes or moves upstream's code: that is the "loud" signal the story asks for.
  - AC35's recorder runs inside M2-AC6 on every e2e run; it never changes the verdict.
  - AC37 is tagged `@characterisation @search-1`, so the existing `grepInvert` (`playwright.config.ts`) excludes it unless `NOTESTEAD_CHARACTERISATION_TESTS=1`. **No new Playwright project is needed** and no runner config changes. It runs on the Pi only. CI for AC37 is not planned (Asks A5).

## Acceptance criteria → tests

| AC | Test ID | Layer | File | Fixture(s) | Negative control | Data-level assertion |
|---|---|---|---|---|---|---|
| **M2-AC35** timeline, record-only | S1-35-U01 | unit | `tests/unit/harness/searchIndexTimeline.test.ts` → `tests/e2e/support/searchIndexTimeline.ts` | `tests/fixtures/search-1/47704875993-markers.log` (marker lines only) | — | 47704875993 → `overlap`; run 53.437–54.016, `Inserted 1`, `armedAt` 43.437 |
| | S1-35-U02 | unit | same | `46052023688-markers.log` | — | → `overlap` |
| | S1-35-U03 | unit | same | `46481747200-markers.log` | — | → `overlap` although the decryption ends 28 ms after the run (D3) |
| | S1-35-U04 | unit | same | synthetic from U01: target `createLocal` and decryption moved to finish 2 s **before** the run starts | **NEG** (story): → `no-overlap` | |
| | S1-35-U05 | unit | same | synthetic from U01 plus one later run starting 10 s after the decryption | **NEG**: → `no-overlap` (a later run indexes it) | |
| | S1-35-U06 | unit | same | U01 without the target's `createLocal` | → `undetermined` with reason `no target download` | |
| | S1-35-U07 | unit | same | a marker-shaped line carrying `?token=abc123` and a non-marker line with `abc123`; the search word in a `query` event | **NEG**: the serialised timeline contains neither `abc123` nor the word; its keys are exactly the D3 whitelist | |
| | S1-35-U08 | unit | `tests/unit/harness/searchTimelineTally.test.ts` → `tests/harness/tools/search-timeline-tally.ts` | three synthetic timeline JSONs on two runners | — | counts per runner × verdict × pass/fail; D8's two counts both printed |
| | S1-35-E01 | E2E | `tests/e2e/m2-s3/search.spec.ts` (M2-AC6, recorder added) | default (`e2eeAccount`, `headlessService`) | sensitivity S-35a: a recorder that throws leaves M2-AC6's verdict unchanged and adds an annotation `search-timeline-error` | `search-index-timeline.json` exists in the test's output dir **on a pass**, parses, holds the target id, ≥ 1 run and a verdict |
| | S1-35-C01 | CI tally | the tool of U08 on downloaded artifacts | e2e runs on `main` (A4) | D8 | the tally table in `## Results` |
| **M2-AC36** Node reproduction | S1-36-I01 | integration (upstream characterisation) | `tests/integration/search-1/searchEngineTrigger.test.ts`; loader `tests/integration/search-1/upstreamLib.ts` | fresh temp profile and DB per test; pinned fake clock `2026-12-08T00:00:00Z`; the `BaseModel.dispatch` mirror of `root.tsx:163-166` | S1-36-I02, I03; sensitivities S-36a, S-36b | **defect:** after the hook's save, no new 10 s shim timer (spy count unchanged, `scheduleSyncTablesIID_` is the run's handle); after the run and 60 s, `search(word)` = []; one `scheduleSyncTables()` + 10 s → the note found |
| | S1-36-I02 | integration | same | decrypted save in the `ItemChange.waitForAllSaved` hook (before the first read, `SearchEngine.ts:209`) | **control 1** | found after the same run, no second timer |
| | S1-36-I03 | integration | same | decrypted save after `syncTables()` resolved and the handle cleared | **control 2** | one new 10 s timer; found 10 s later |
| | S1-36-I04 | integration | same | a plain note saved with `SOURCE_SYNC`, `isNew` in the hook | non-E2EE variant | trigger dropped (asserted); search outcome before the heal written to `test-results/search-1/ac36-results.json` |
| | S1-36-I05 | integration | same | every run in I01 to I04 | hook shape | per run: `waitForAllSaved` → ≥ 1 `item_changes` read → the last read empty → `deleteProcessedChanges` exactly once → `syncTables` resolves → handle `null` |
| | S1-36-I06 | integration | same | `upstream/joplin-version.json`, the loaded lib's `package.json` | pin guard | `web.tag` = `v3.7.21`, `cli.version` = `3.7.1` = loaded lib version; the message names P3's table |
| **M2-AC37** browser, never gating | S1-37-U01 | unit | `tests/unit/harness/searchAttempt.test.ts` → `tests/e2e/support/searchAttempt.ts` | synthetic attempt records | — | `classifyAttempt` → `defect`, `indexed`, `invalid:<reason>` (early download, field control failed, missing REST data); `heal-failed` |
| | S1-37-U02 | unit | `tests/unit/harness/holdRequest.test.ts` → `tests/e2e/support/holdRequest.ts` | a fake `Route` | — | `continue()` is called only after `release()`; `release()` before the request arrives lets it through at once; one match only |
| | S1-37-CAL | E2E characterisation | `tests/e2e/search-1/search-index-overlap.spec.ts` | `e2eeAccount`, `headlessService`, `webApp` | the hold proof: the held GET's response arrives after `release` | λ (arming click → run start − 10 s), Δ (release → decryption start), per-note download and decryption cost, run length; attached `calibration.json` |
| | S1-37-HELD | E2E characterisation | same | same | — | per attempt: REST `GET /notes/:id?fields=body` has `W`; server `<id>.md` has `encryption_applied: 1`; the web note list shows the title; the D4 steps; 20 attempts, 5 offsets × 4 |
| | S1-37-NEG | E2E characterisation | same | same | **NEG** (story): release after the arming run ended → 0 defects | as HELD, 20 attempts |
| | S1-37-BULK | E2E characterisation | same | same | — | REST holds N notes with `W`; D6's `W_i` checks; 20 attempts, 5 N × 4 |
| | S1-37-BULKCTL | E2E characterisation | same | same | **NEG**: N = 3 → 0 defects | as BULK, 10 attempts |
| **M2-AC38** finding | — | review | `## Finding` in this file → ARCHITECTURE §9 L26, §10 U27, M2.md decision brief | AC35 tally, AC36 results, AC37 rates | D7, D8 | the lead checks text against evidence. **Closed 2026-12-12 by the user's O11** (Results part 4) |
| **M2-AC39** mitigation | — | defined at AC38 | | | A3 | **Not applicable**: O11 (a) chose documentation only, so there is no `patches/` entry (Results part 4) |

Every E2E and integration test asserts on data (REST or the DB through upstream's `search`), not only the UI.

### Sensitivities (temporary, never committed; WO logs)
- **S-35a** (WO-3): make the recorder throw; M2-AC6 must still pass and carry `search-timeline-error`.
- **S-36a** (WO-1): in the test, replace `scheduleSyncTables` on the instance with a fixed version (a `pending` flag re-armed after the run). I01 must fail at "no new timer". This simulates U27's fix and proves the bump alarm; it is also the shape of AC39's proof.
- **S-36b** (WO-1): move I01's save from the `deleteProcessedChanges` hook to the `waitForAllSaved` hook. I01 must fail at the empty search.
- **S-37a** (WO-5): run one CAL attempt with the route removed (no hold). The target is then downloaded about 1 s after the arming click; the attempt must be `no-overlap` and `indexed`. This proves the hold, not chance, shapes the timing.

### Harness items
- **H1** `tests/e2e/support/searchIndexTimeline.ts`: `reduceConsole(lines, target)`, `classifyTimeline(markers, target)`, `writeSearchTimeline(testInfo, stack, …)` (writes `testInfo.outputPath('search-index-timeline.json')` **and** attaches it, after `redactText(…, workerSecrets(stack))`; errors become the annotation).
- **H2** `searchUntilFound` (`tests/e2e/support/pages/joplinWebApp.ts:1042`) gets an optional `onAttempt({ t, listed })` callback. Its waiting, typing and timeout are unchanged. `listed` = rows for the title (0/1), plus a total row count if a stable role locator exists (WO-3 records which).
- **H3** `tests/e2e/support/holdRequest.ts` (D5) and `tests/e2e/support/searchAttempt.ts` (D4, D7).
- **H4** `tests/integration/search-1/upstreamLib.ts`: the loader (P3's set-up, D2's rebinding), `withProfile()` (fresh temp dir and DB, removed after), the `BaseModel.dispatch` mirror (`NOTE_UPDATE_ONE`, `NOTE_DELETE`, `FOLDER_UPDATE_ONE`, `FOLDER_DELETE` → `scheduleSyncTables()`), and `drive(promise)`: alternates `jest.advanceTimersByTimeAsync(10)` with a `setImmediate` turn (not faked: `doNotFake: ['setImmediate', 'nextTick', 'queueMicrotask']`) until the promise settles, capped by an iteration count, never a real sleep.
- **H5 The AC36 hook, named:** a spy on `ItemChangeUtils.deleteProcessedChanges` (`upstream:packages/lib/services/ItemChangeUtils.ts:7`), called once per run at `upstream:packages/lib/services/search/SearchEngine.ts:281` (CLI copy `:280`), after the read loop `:226-277` and before `syncTask.onEnd()` `:346`. Its implementation runs the test's action, then the original. Control 1's hook is a spy on `ItemChange.waitForAllSaved` (`:209`). Both are internals, used only by this test; S1-36-I05 asserts the order they rely on. The encrypted save copies the sync's options (`Synchronizer.ts:1066-1103`: `autoTimestamp: false`, `changeSource: SOURCE_SYNC`, `isNew: true`) with `encryption_applied: 1` and a cipher text; the decrypted save copies `BaseItem.decrypt` (`BaseItem.ts:586`: `autoTimestamp: false`, `changeSource: SOURCE_DECRYPTION`, `encryption_applied: 0`, `encryption_cipher_text: ''`). No `EncryptionService`: the test characterises the trigger, not the cryptography.

## Out of scope
- Everything the story lists (L6, ranking, `items_normalized`, retrying or lengthening M2-AC6, filing U27, any upstream change).
- The headless start path: recorded by reading only in the finding (the story allows it).
- Desktop, mobile and CLI GUI: reading only (AC38).
- AC37 on CI (A5) and Firefox.

## Asks for the architect and the orchestrator
- **A1 (architect): AC37's heal probe.** P2 shows that an untouched query cannot re-run. The plan uses D4 (a retyped stale check after quiescence, a field control, then the heal and one retype). Please amend M2-AC37's "no retyping of the query" accordingly, or rule otherwise before WO-6. *Answered 2026-12-08: the architect amended M2-AC37 to the retype protocol (`docs/backlog/M2.md`, M2-AC37, "Amended 2026-12-08 (A1; plan D4)"). WO-6 may start.*
- **A2 (architect): AC35's refutation rule.** D8. Please confirm or amend before the finding (WO-8). *Answered 2026-12-08: the architect adopted D8 (`767e9e3`; `docs/backlog/M2.md`, M2-AC35, "Amended 2026-12-08 (A2; plan D8)"). Since O11 (2026-12-12) it is also the refutation rule of the L26 tie.*
- **A3 (architect, at AC38): how AC39 is proven.** AC36 runs the CLI's `@joplin/lib`, not the web bundle, so a patch on `packages/web-build` (AC39 option 2) would not change AC36's outcome. S-36a shows the shape of a proof (the fixed trigger makes I01 fail); for a real patch the proof must run the patched code: either the same patch applied to a test-only copy for the Node test, or S1-37-HELD as the browser proof. To be written with AC39's own criteria.
- **A4 (orchestrator): the CI tally needs the recorder on `main`.** Options: (a) after WO-3, merge an AC35 + AC36 increment (lead review of that part; the story stays open), so `main`'s e2e runs collect timelines while AC37 runs on the Pi; (b) start the tally after SEARCH-1 merges and let the finding rest on the three failure consoles, the Pi's passes and AC36/AC37. **The planner recommends (a).**
- **A5 (orchestrator, only if needed): AC37 on CI.** Not planned. If HELD gives 0 of 20 on the Pi, a `workflow_dispatch`-only, `continue-on-error` step running `--grep @search-1` with `NOTESTEAD_CHARACTERISATION_TESTS=1` and `NOTESTEAD_E2E_OUT=test-results/e2e-search-1` would be the ci-cd specialist's (`.github/**`). Side finding: `playwright.config.ts` says `@characterisation` tests run "nightly in CI", but no workflow sets `NOTESTEAD_CHARACTERISATION_TESTS` (grep of `.github/workflows/`, 2026-12-08); H-SWU-01 and FL1-C01 have therefore never run on CI.
- **No dependency approval is needed** (D1).

## Campaign grid
Set by the planner at G2, 2026-12-08, from S1-37-CAL run 2 (`test-results/verify/search-1/wo5/cal-2/calibration.json`). It replaces the provisional caps of the work orders. WO-6 runs it one run at a time, in this order.

**Inputs from CAL.** λ mean 491 ms (409 to 635), Δ mean 1 360 ms (1 246 to 1 605), release to `createLocal` 46 to 127 ms, minutes per attempt: held 1.5746, bulk 2.2469. Per-note download 596 and 598 ms, per-note decryption 8 and 7 ms. Run length 6.76 s at N = 20 and 20.18 s at N = 40.

**HELD offsets: {9.6, 9.8, 10.0, 10.2, 10.4} s after `arm`.** The work orders' formula centres the grid on 10 s + λ − Δ = 9.13 s, where the decryption **starts** as the run starts. CAL shows that this centre is the wrong boundary:
- At 8.5 and 9.0 s the decryption started 460 and 156 ms **before** the run. Its save was read in the same run (`Inserted: 1`, indexed): AC36's control 1.
- At 9.5 s it started 205 ms into a 290 ms run that ended before the save. A new timer was armed and a run 10 s later indexed it: control 2.
- At 10.0 s it started 934 ms into a 2 074 ms run (the press's sync was still open when the run started) and was never indexed: the defect.

The defect needs the decrypted **save** after the run's last read and before its end. So the grid places the decryption start inside the run: by the means, offset − 9.13 s gives +0.47, +0.67, +0.87, +1.07 and +1.27 s into the run. That brackets the CAL defect (+0.93 s), keeps 9.6 s next to the short-run case, and puts 10.4 s on the late edge. The ±0.2 s steps follow the work orders. The λ + Δ jitter (about ±0.3 s) blurs neighbouring cells, which the per-cell k/n shows. All offsets are well after the held GET's arrival (at most 4.7 s).

**BULK N: {20, 23, 25, 28, 30}.** D6's N₀ = ⌈(10 s + ½ · L(N₀)) / (597 + 7.5 ms)⌉, with the run length L interpolated linearly between CAL's two points (L(N) = 6.759 + 0.6709 · (N − 20) s). The fixed point is N = 24.8, so N₀ = 25. The sweep is {0.8, 0.9, 1.0, 1.1, 1.2} · N₀, rounded half up. **Prediction, recorded before the run:** both CAL runs gave N = 20 and N = 40 as `overlap`, indexed in the same run (4 of 4, including CAL run 1's bulk attempts). On the Pi the run indexes the burst more slowly than the burst arrives, so the run reads the tail. A 0 of 25 here is a valid result (the story) and is expected to be D8's "overlap, indexed in the same run" category.

**NEG and BULKCTL.** NEG releases 2 s after the arming run's `End` (D5). BULKCTL uses N = 3: three downloads within about 2 s, decrypted long before the run 10.8 s later.

**Caps.** T = ⌈1.5 × minutes per attempt × attempts⌉ + 15 min, never over 150. NEG's minutes per attempt are CAL's held mean plus 0.25 min: the release comes about 4 s later and the target's own index run is a separate run about 10 s later (CAL attempt 4, with a second run, took 91 s against 79 to 80 s). BULKCTL uses the bulk mean, a conservative value for N = 3. `S1_37_TEST_TIMEOUT_MIN` = T − 10, so that Playwright's own timeout ends a slow run with its teardown and logs before the shell's `timeout` kills it. `attempts.json` is written after every attempt, so a capped run keeps what it finished.

| Run | Order | Attempts | Env | Basis (min/attempt) | Expected | `T` | `S1_37_TEST_TIMEOUT_MIN` |
|---|---|---|---|---|---|---|---|
| HELD | 1 | 25 (5 offsets × 5) | `S1_37_HELD_OFFSETS=9.6,9.8,10.0,10.2,10.4 S1_37_HELD_REPS=5` | 1.5746 | about 45 min | `75m` | 65 |
| NEG | 2 | 25 | `S1_37_NEG_ATTEMPTS=25` | 1.8246 | about 50 min | `84m` | 74 |
| BULK | 3 | 25 (5 N × 5) | `S1_37_BULK_NS=20,23,25,28,30 S1_37_BULK_REPS=5` | 2.2469 | about 60 min | `100m` | 90 |
| BULKCTL | 4 | 25 (N = 3) | `S1_37_BULKCTL_ATTEMPTS=25` | 2.2469 | about 45 to 60 min | `100m` | 90 |

Cells run in round-robin order (offset 1 to 5, then again), so drift over a run (a growing profile, a warmer Pi) spreads over every cell.

## Disputes
*(none)*

## Results

### Part 1: AC35 (recorder) and AC36 (Node characterisation), executor (Sonnet), 2026-12-08, Pi arm64
Environment: Node 24.17.0, podman 5.4.2, Playwright 1.61.1, CLI `@joplin/lib` 3.7.1 (pin guard I06 green), web artifact `web-bundle-v3.7.21`. Logs under `test-results/verify/search-1/` (gitignored); every log ends with `# duration N s; exit N`.

**M2-AC36** (`tests/integration/search-1/searchEngineTrigger.test.ts`, loader `upstreamLib.ts`; commit `e080fa1`)

| Test | Result | Command | Duration | Log |
|---|---|---|---|---|
| S1-36-I01 defect | PASS | `corepack yarn jest tests/integration/search-1/searchEngineTrigger.test.ts` | 11 s (both runs; test 3.4 s) | `wo1/ac36-1.log`, `wo1/ac36-2.log` |
| S1-36-I02 control 1 | PASS | same | | same |
| S1-36-I03 control 2 | PASS | same | | same |
| S1-36-I04 non-E2EE | PASS | same | | same |
| S1-36-I05 hook shape | PASS | same | | same |
| S1-36-I06 pin guard | PASS | same | | same |

**The defect reproduces in Node (I01).** After the encrypted save and `scheduleSyncTables()` (one 10 s timer), the decrypted save inside the run (after the last `item_changes` read, in the `deleteProcessedChanges` hook) arms **no** new timer (count stays 1, the handle seen at the hook is the run's own); 60 s later `search(word)` is `[]`; one more `scheduleSyncTables()` plus 10 s finds the note. Control 1 (save before the first read) is found in the same run with the count at 1; control 2 (save after the run resolved and the handle cleared) arms a second timer and is found 10 s later. The non-E2EE variant (I04) has the same trigger loss (count stays 1) and is not found before the heal.

`ac36-results.json` (identical in both runs: `wo1/ac36-results-1.json`, `wo1/ac36-results-2.json`, `cmp` equal):
```
{ variant: defect,   foundBeforeHeal: false, foundAfterHeal: true }
{ variant: control1, foundBeforeHeal: true,  foundAfterHeal: true }
{ variant: control2, foundBeforeHeal: false, foundAfterHeal: true }
{ variant: plain,    foundBeforeHeal: false, foundAfterHeal: true }
```
(`control1`'s `foundAfterHeal` is a copy of `foundBeforeHeal`: it has no heal step.)

Sensitivities (run on the committed test, reverted with `git checkout -- <file>`; each log ends with `grep -rn SEARCH1-SENS tests` printing nothing and a clean `git status`):
- **S-36a** (`wo1/s36a.log`): a fixed `scheduleSyncTables` (a pending flag re-armed after the run): I01 FAILS, as required, because the fix re-arms the trigger. It fails at the shape helper's "handle is `null` after the run" check (`expect(handle).toEqual(null)`, received a live Timeout), which runs inside the first `fireAndFinish` and therefore **before** the "count still 1" assertion; the work order named the count assertion or the empty search. Same cause (a new timer armed during the run), different assertion line.
- **S-36b** (`wo1/s36b.log`): the decrypted save moved to the `waitForAllSaved` hook: I01 FAILS at `expect(foundBeforeHeal).toBe(false)` (found = true), as required.

**M2-AC35** (recorder, tally, M2-AC6 wired; commits `8e85344` RED, `5bb564d` GREEN, `007bb69` e2e)

| Test | Result | Command | Duration | Log |
|---|---|---|---|---|
| S1-35-U01 to U07 | PASS (RED: modules missing, `wo2/red.log`, exit 1) | `corepack yarn jest tests/unit/harness/searchIndexTimeline.test.ts tests/unit/harness/searchTimelineTally.test.ts` | 7 s | `wo3/unit.log` |
| S1-35-U08 | PASS | same | | same |
| S1-35-E01 M2-AC6 run 1 | PASS, timeline written | `corepack yarn playwright test tests/e2e/m2-s3/search.spec.ts` | 570 s (test 3.3 min) | `wo3/ac6-1.log`, `wo3/ac6-1-timeline.json` |
| S1-35-E01 M2-AC6 run 2 | PASS, timeline written | same | 325 s (test about 3.3 min) | `wo3/ac6-2.log`, `wo3/ac6-2-timeline.json` |
| Upload gate on the e2e tree | PASS, timeline unchanged (`cmp`), no redaction, not removed | `node tests/harness/upload-gate.ts --root test-results/e2e --summary <file>` | 5 s | `wo3/gate.log` |
| S-35a (recorder throws) | PASS as required: M2-AC6 green, annotation `search-timeline-error`, no timeline file | `corepack yarn playwright test tests/e2e/m2-s3/search.spec.ts` | 320 s | `wo3/s35a.log`, `wo3/s35a-junit.xml` |

M2-AC6 timelines on the Pi (P1 predicted `no-overlap`):

| Field | Run 1 | Run 2 |
|---|---|---|
| verdict | `no-overlap` | `no-overlap` |
| gap: previous sync's first `createLocal` to the target's | 40 969 ms | 40 868 ms |
| headless cycle (annotation) | 33 800 ms | 34 409 ms |
| web cycle (annotation) | 3 691 ms | 3 761 ms |
| the run armed by the previous sync's last `createLocal` (start minus 10 s) | run at +10.0 s of its armedAt, 69 ms long, `Inserted: 1` (the seed note) | 1.5 s, `Inserted: 1` |
| target download to its decryption start | 1 423 ms | 1 423 ms |
| the first run that starts after the target's download | starts 10 412 ms after the target's `createLocal`, so the target is indexed by the next run (the NEG case of D3) | starts 10 433 ms after |
| page-to-receipt skew (offsets `receipt - page` of the 22 `Start at`/`End at` lines of each run, relative to the smallest) | 0 to 35 ms for 21 lines (median 6 ms); one 585 ms outlier (a `run-start` line) | 0 to 24 ms for 19 lines (median 9 ms); three lines at 238, 246 and 609 ms |

The harness's receipt clock is good to a few tens of ms except for a few console lines that are delivered up to about 0.6 s late on the Pi; the verdict margins (runs about 10 s apart) do not depend on that. The `onAttempt` callback gives `listed` as 0 or 1 for the title; no stable role locator for a total row count was used (none recorded).

No L20, L22 or L25 occurrence in any run of this part (all four E2E runs passed; no SQLite failure).

Deviations from the orders, all recorded here:
1. **nanoid.** Jest cannot load `nanoid` 5 (ESM only), which `@joplin/lib/uuid` imports for `customAlphabet` (inbox-email ids; not on the search path). `upstreamLib.ts` registers a test-local `jest.doMock` of `nanoid` and `nanoid/non-secure` that throws if called. No config change, no dependency, nothing under `node_modules` touched. Plan P3 said the lib loads; it does under Node, and under Jest with this one mock.
2. **`@joplin/utils` path.** `@joplin/utils/Logger` (the package's `exports` map), not `@joplin/utils/dist/Logger`.
3. **Sensitivity order.** S-36a and S-36b ran on the committed test (after `e080fa1`), as the dispatch asked, instead of before the commit as WO-1 says. S-35a ran after the recorder commit `5bb564d` and before the e2e commit `007bb69` (the spec change is the part it exercises; reverted with `git checkout` of the one file it touched). The upload gate was run on `test-results/e2e` only (not the whole `test-results/`, which holds the verification logs).
4. **S-36a** failed at the shape helper, not at the count line (above).
5. `drive` caps at 200 000 iterations (the order said, for example, 20 000): fake-time-only turns spin while real SQLite callbacks complete.

Readiness for G1: AC35 and AC36 are green; the defect mechanism reproduces in Node with its controls; the Pi M2-AC6 runs agree with P1's prediction. The browser campaign (WO-4 on) has not been started.

### G1 planner check, QA specialist (Opus), 2026-12-08, Pi arm64
**Verdict: PASS for the AC35 + AC36 increment, to the lead** (orchestrator's A4 decision: (a), merge to `main` after the lead approves; WO-4 onward continues afterwards; A1 and A2 go to the architect before WO-6). M2-AC35 and M2-AC36 are **PASS on arm64**; x64 is pending the first `main` CI run below.

**Evidence checked** (logs under `test-results/verify/search-1/`, the planner's under `g1/`):
- Every executor log ends with its `# duration …; exit N` line; S-36a, S-36b and S-35a carry their revert proof after it (deviation 6, below). `wo1/ac36-results-{1,2}.json` are equal, and equal to the planner's re-run.
- **Paths:** `main..HEAD` touches only `tests/**` and `docs/test-plans/SEARCH-1*.md`, plus the architect's `docs/backlog/M2.md` (`b6c4736`). No config, `package.json`, `yarn.lock` or workflow change; no new dependency.
- **Test-first order:** `e080fa1` (characterisation, no RED by design, its proofs S-36a/b), `8e85344` RED (the log fails only on the two missing modules; `tsc` reports those plus 5 `TS7006` implicit-`any` parameters that follow from the unresolved module types, accepted as part of the same RED reason), `5bb564d` GREEN (touches only the two new modules, no test edit), `007bb69` e2e.
- **Forbidden patterns:** no `.only`, `.skip`, `fixme`, `waitForTimeout` or `test.fail` in the new or changed files; `git grep SEARCH1-SENS -- tests` empty.
- **M2-AC6 unchanged:** `git diff -w 007bb69~1 007bb69` shows additions only (imports, the event array, two cycle assignments, the `onAttempt` argument, `negQueriedAt` and one read-only `count()` after the NEG `toHaveCount(0)`, the `try`/`finally`). No wait, timeout, retype or assertion changed; CI `retries: 1` untouched.
- **Redaction:** the three fixtures hold D3 marker lines only (every line matches the D3 patterns; no `token`, `?`, `http` or password). The three Pi timelines have exactly the D3 top-level keys and event keys, no `token` or `?`, no query word (only `label`/`listed`). The writer redacts with the stack's and the registered secrets before writing and attaching; the upload gate left the file unchanged (`wo3/gate.log`).
- **Planner re-runs:** `corepack yarn jest tests/integration/search-1/searchEngineTrigger.test.ts tests/unit/harness/searchIndexTimeline.test.ts tests/unit/harness/searchTimelineTally.test.ts`: 14/14, 13 s (`g1/planner-jest.log`); the full `corepack yarn test` as ci.yml runs it: 87 suites, 838 tests, 47 s (`g1/planner-full-jest.log`); M2-AC6 on the committed head `1523587`: PASS, 330 s, timeline `no-overlap`, gap 46 525 ms, headless cycle 38 159 ms, the target indexed by the run 10.3 s after its download (`g1/ac6-planner.log`, `g1/ac6-planner-timeline.json`), no `search-timeline-error`; the tally tool's CLI on the three Pi timelines: `pi-arm64 | no-overlap | 3 | 0 | 0`, both D8 counts 0 (`g1/tally-pi.log`, `g1/tally-pi.json`).

**One planner fix, committed before this verdict (`1523587`).** The full suite showed S1-36-I01 at 5 073 ms (hook plus body; 3.4 s alone): the first `beforeEach` loads the lib and opens a profile (2.4 s + 0.8 s on the idle Pi, measured with a temporary probe, deleted), against Jest's 5 s default per hook and per test, so ci.yml's unit job could time out under load on either runner. The file now sets `jest.setTimeout(60_000)`; nothing else changed. Re-run of the full suite after it: 838/838, 48 s, I01 at 5 266 ms (`g1/planner-full-jest-2.log`), which confirms the margin was needed. Lint and `tsc` clean (`g1/lint-g1.log`).

**Rulings:**
1. **S-36a's failure point: accepted.** The fixed trigger re-arms at the run's end; the first assertion that can see that is the run-shape check "handle `null` after the run" (`assertRunShape`, labelled `I01 first run`), which runs before the count line. Same cause (a new timer armed by a save during the run), so the sensitivity proves what it must: a fixed trigger makes I01 fail. At an upstream bump, a fix may surface at the shape line, the count line, `runs.length` or the empty search depending on its form; each is a correct alarm, and I06 tells the reader to redo P3. No change.
2. **`nanoid` mock: sound, cannot mask a failure.** In the CLI copy only `uuid.js` (and `services/profileConfig`) import `nanoid`; `uuid.create()`, the id generator `Note.save` and `Folder.save` use, is `uuid` v4. Every mocked function throws when called, and the module-level `customAlphabet(…)` call only builds the throwing function. So the mock can turn a green test red but never a red one green. It is a `jest.doMock` in this file's registry, resolved through the same `createRequire`; the full suite (838) shows no leak.
3. **`@joplin/utils/Logger` through the exports map:** accepted (the same module).
4. **Sensitivity order:** accepted. Running S-36a/b on the committed test is stronger than before the commit. S-35a ran on the uncommitted WO-3 spec; the planner's M2-AC6 run on the committed head closes that gap. The upload gate on `test-results/e2e` only: accepted (the gate works per file; CI runs it on `test-results` and `playwright-report`, which the first `main` run shows).
5. **`drive` cap 200 000: sound, cannot mask a failure.** The cap is a failure bound only: `drive` throws if the promise has not settled, it never returns a value early. Measured: 20 000 iterations take about 0.8 s, so the cap is about 8 s real and 2 000 s fake. Advancing fake time inside `drive` cannot hide a second trigger: the timer count is taken when a timer is armed, and `runs.length` is asserted after the 60 s advance. Before `1523587` Jest's 5 s limit would have fired before the cap; now the cap fires first with its message.
6. **Revert proof after the duration line** (`wo1/s36a.log`, `wo1/s36b.log`, `wo3/s35a.log`): accepted. The duration line closes the command's output, and the lines after it are the separate revert commands' output, which the order asked to log.

**Can WO-3's change alter M2-AC6's pass/fail?** No, as far as reading and four green runs show:
- `writeSearchTimeline` catches every error, and S-35a proves the verdict survives a throwing recorder. A failure inside the `try` propagates unchanged, because the `finally` neither returns nor throws. Its cost is milliseconds.
- `onAttempt` runs inside `searchUntilFound`'s `try`, so a throwing callback would turn a found attempt into a retry. The only callback is `Array.push`, which does not throw. A future caller must keep it non-throwing.
- The NEG step's extra `count()` is read-only, after `toHaveCount(0)` passed. It could only throw if the page were already gone, and then the next assertion fails anyway.

**What the first `main` CI run must show** (e2e.yml on `ubuntu-26.04` and `ubuntu-26.04-arm`; ci.yml on `ubuntu-24.04` and `ubuntu-24.04-arm`):
1. ci.yml unit job, both runners: `corepack yarn test` green, including S1-36-I01 to I06 (the **first x64 evidence of AC36**: the lib and its `sqlite3` binding load on x64) and S1-35-U01 to U08. `test-results-ci-<runner>` holds `test-results/search-1/ac36-results.json` with the four Pi rows exactly (defect F/T, control1 T/T, control2 F/T, plain F/T).
2. e2e.yml, both runners: in `test-results-e2e-<runner>`, `test-results/e2e/output/m2-s3-search-…-chromium/search-index-timeline.json`. On a retry, also the `-retry1` folder's file, one per attempt. The upload gate step must succeed, and it must not redact or remove that file.
3. Each timeline parses, has exactly the D3 keys, a 32-hex `target`, at least one run, and a verdict in {`overlap`, `no-overlap`, `undetermined`}. `passed` must match the JUnit result of that attempt, and `headlessCycleMs` must equal the JUnit `cycle` annotation. No JUnit `search-timeline-error` annotation.
4. WO-T: the tally tool on the downloaded artifacts prints `N timeline(s)`, one row per runner × verdict, and both D8 counts. P1 predicts that `overlap` attempts appear only where the headless cycle is near 8 to 10 s. **Any M2-AC6 failure with `no-overlap` is reported at once.**

Until that run is recorded, M2-AC35 and M2-AC36 count as PASS on arm64 with x64 pending, under the definition of done. WO-4 needs no further gate from part 1. *(Superseded 2026-12-14, M2 close-out: x64 PASS, see post-campaign check item 6 and §"QA sign-off for SEARCH-1" (48027924330).)*

### Part 2: AC37 harness and calibration (WO-4, WO-5), executor (Sonnet), 2026-12-08, Pi arm64
Branch `feat/SEARCH-1-ac37-browser`. Commits: `005ad5f` RED unit, `43c7f8c` RED spec, `c98f915` GREEN unit, `5774834` GREEN spec. Logs under `test-results/verify/search-1/wo4/` and `wo5/` (every log ends with `# duration N s; exit N`).

**RED (WO-4)** (`wo4/red.log`, exit 1, 6 s): `searchAttempt.test.ts` and `holdRequest.test.ts` fail only with `Cannot find module` for `tests/e2e/support/searchAttempt.ts` and `holdRequest.ts`. `tsc` (`wo4/tsc.log`, exit 2): 4 `TS2307` for the same two modules in the spec and 5 follow-on `TS7006` implicit-`any` parameters (same accepted shape as G1). The spec was not run. Lint on the four files clean (`wo4/lint-red.log`). `createNotebook` in `pages/joplinWebApp.ts` gained an optional `onSave` callback (observation only; stamps the arming click just before Save).

**GREEN unit (WO-5 step 1)**: S1-37-U01 and S1-37-U02, 19 tests PASS (`wo5/unit.log`, 7 s); `tsc` and eslint clean (`wo5/tsc.log`, `wo5/lint-unit.log`).

**Plan correction found by the first CAL run (flow defect, not the hold).** `wo5/cal-run1-flow-defect.log` (1624 s, exit 1; `wo5/cal-1/`): all five held attempts ended `undetermined` / `invalid:not-in-web-list` with **no request ever reaching the hold**. D5 assumed the web app downloads a target already on the server about 1 s after the arming change. It does not: the sync that follows a change is **upload-only** (`registry.scheduleSync(..., { syncSteps: Synchronizer.partialSyncSteps })`, `upstream:packages/app-mobile/root.tsx:164`); the console shows `Starting scheduled sync` 1.7 s after the arm and a `PUT batch_items` with no delta and no `createLocal`. The target is downloaded only by the next full sync (the periodic one, about every 75 to 80 s, or a press of Synchronise, as M2-AC6 does). The spec now presses Synchronise at once after the arming change (`syncWebOnce` started without awaiting) and holds the target's content GET until the release; BULK is unchanged. This is a change of the forcing mechanism, not of the hold: D5's "held download" stands. The planner should amend D5's text.

**S1-37-CAL** (`corepack yarn playwright test tests/e2e/search-1/search-index-overlap.spec.ts --grep S1-37-CAL`, `NOTESTEAD_CHARACTERISATION_TESTS=1`): **PASS**, 1029 s (test 14.7 min), `wo5/cal.log`, data `wo5/cal-2/attempts.json` and `calibration.json`. No SQLite failure (L20, L22, L25: none).

| # | Cell | Verdict | Outcome | λ (ms) | Δ release to decryption start (ms) | release to createLocal (ms) | Run length (ms) | Run Inserted | Decryption start in run (ms) | Per-attempt duration (s) |
|---|---|---|---|---|---|---|---|---|---|---|
| 1 | held 8.0 s | no-overlap | indexed | 416 | 1289 | 100 | n/a | n/a | n/a | 119 |
| 2 | held 8.5 s | overlap | indexed | 576 | 1605 | 99 | 1995 | 1 | -460 | 79 |
| 3 | held 9.0 s | overlap | indexed | 409 | 1246 | 57 | 1433 | 1 | -156 | 80 |
| 4 | held 9.5 s | no-overlap | indexed | 635 | 1327 | 127 | 290 | 0 | 205 | 91 |
| 5 | held 10.0 s | **overlap** | **defect** | 420 | 1335 | 46 | 2074 | 0 | 934 | 101 |
| 6 | bulk N=20 | overlap | indexed | 2142 | n/a | n/a | 6759 | 20 | 3066 | 140 |
| 7 | bulk N=40 | overlap | indexed | 4116 | n/a | n/a | 20177 | 40 | 13571 | 129 |

(For a held attempt, "run" is the run the verdict picked; attempts 1 has none because the target was decrypted before the next run.) Rows 6 and 7: λ is the web sync press to run start minus 10 s (the arming event of a bulk attempt is the first `createLocal`, so λ is not defined there; do not compare it with the held rows); per-note download 596 and 598 ms, per-note decryption 8 and 7 ms (decryption span divided by N); headless cycles 29.1 to 34.2 s; web sync cycles 8.3 to 11.6 s held, 15.7 s (N=20) and 29.4 s (N=40) bulk.

Numbers G2 needs:
- **λ** (arming click to run start minus 10 s): 0.41 to 0.64 s over the five held attempts (limit 2 s).
- **Δ** (release to decryption start): 1246 to 1605 ms, **spread 359 ms** over the five (limit 1 s); mean 1360 ms. Release to `createLocal`: 46 to 127 ms. So the decryption starts about **offset + 1.4 s** after the arming click, and the run starts at about **10.4 to 10.6 s**. The offset where the decryption starts inside the run is therefore about 9.0 to 10.0 s after the arming click: attempts 2, 3 (offsets 8.5, 9.0) put the decryption **before** the run start (overlap by the `createLocal` or by intersection, but indexed, as control 1), attempt 5 (10.0 s) puts it 934 ms **inside** the run after the last read (defect), attempt 4 (9.5 s) starts it 205 ms into a 290 ms run with a later run indexing it.
- **Time to the press-sync's first content request** (arrival at the hold): 2.6 to 4.7 s after the arming click (the earliest possible release offset is about 5 s).
- **Run length**: 1.4 to 2.1 s (held, with 0 to 1 note), 6.8 s at N=20, 20.2 s at N=40 (the run's duration is dominated by the indexing of N notes on the Pi: 0.3 s per note).
- **Minutes per attempt**: held 1.3 to 2.0 (mean 1.6); bulk 2.2 (N=20) and 2.2 (N=40); CAL total 14.7 min. No attempt near the 6 min limit (maximum 140 s).
- **Hold proof**: PASS for all 5 held attempts: the held request is the **service worker's** GET (`sw held`; no `page` entry is routed), `continue()` came 4 to 12 ms after `release()`, every recorded response for the target's content arrived after the release, and `createLocal` was after the release in all five. The one-match rule held (one request per attempt).
- **Overlap seen**: yes. Verdict `overlap` in attempts 2, 3, 5, 6 and 7. **One defect in five held attempts, at 10.0 s**: the stale check listed 0 of 1, field control passed, the note list showed the decrypted title, REST held the word; one notebook change, 25 s bound, the run it armed was seen, and the retype listed 1 of 1 (healed). No `heal-failed`, no `invalid`, no defect with `no-overlap`.

**S-37a** (hold disabled, one held attempt at 9.0 s, edit marked `SEARCH1-SENS-37a`, committed state restored with `git checkout`): the attempt is `no-overlap` and `indexed`, as stated (`wo5/s37a.log`, 263 s test, exit 1 only because the CAL hold-proof control "CAL has held attempts" fails with no hold, which is the control working; `wo5/s37a-attempts.json`). The log ends with `grep -rn SEARCH1-SENS tests` printing nothing (grep exit 1) and a clean `git status`.

Stop conditions of WO-5: none hit (the hold works; λ below 2 s; Δ spread below 1 s; no `heal-failed`; no defect with `no-overlap`; no attempt over 6 min).

Deviations from the orders:
1. The branch is `feat/SEARCH-1-ac37-browser`, not `feat/SEARCH-1-e2ee-search-index` (the dispatch named it).
2. CAL was run **twice**: run 1 exposed the flow defect above (the hold was never reached, so it is not "the hold does not hold"); the spec was fixed (the run-1 attempts held no data about the hold) and run 2 is the calibration. Run 1 is kept as evidence (`wo5/cal-run1-flow-defect.log`, `wo5/cal-1/`).
3. The heal runs only after a stale-check miss (an indexed attempt skips it); the attempt's `heal` is then `null`. The order's "D4's three steps" would cost about 35 s more per attempt.
4. Quiescence and the pre-attempt idle share one rule (`quietReason` in the spec: no run open, no run started for 30 s, no arming change, download or decryption start in the last 15 s), because the console cannot tell "a run is due" apart from "decryption ended just after the run".
5. Two extra outcomes in `classifyAttempt`: `invalid:not-quiescent` and `invalid:not-in-web-list`, and an `against` label; the order listed three invalid reasons.
6. The hold is installed on the **target id the test chooses** (`POST /notes` with `id`; the Data API kept it, asserted), so the matcher names the path before the note exists.
7. S-37a's sensitivity edit changed `PLANS.CAL` and `holdEnabled` (two lines, both marked), not a route removal inside `attempt`.

Readiness for G2: the harness is green and the hold is proven; the stale check, the heal and the verdict work end to end (one browser defect already seen). Waiting for the planner's campaign grid and the architect's A1 answer (given in `docs/backlog/M2.md`, amended 2026-12-08) before WO-6.

### G2 planner check, QA specialist (Opus), 2026-12-08, Pi arm64
**Verdict: G2 passed. WO-6 may start with the `## Campaign grid`.** The calibration is accepted, the hold is proven, and the defect was seen in the real bundle once (CAL attempt 5). D5 and D7 are amended (2026-12-08), and A1 is answered.

**Evidence checked by the planner** (logs under `test-results/verify/search-1/`; the planner's under `g2/`):
- Every WO-4/WO-5 log ends with its `# duration …; exit N` line. `wo5/cal.log` (1029 s, exit 0), `wo5/unit.log` (exit 0), `wo5/tsc*.log` and `wo5/lint*.log` (exit 0) all do. `wo5/s37a.log` ends `415 s; exit 1` (the intended control failure, below), followed by the revert proof.
- **Test-first order.** `005ad5f` and `43c7f8c` are RED. `c98f915` is GREEN and adds only the two modules: `git diff 005ad5f c98f915 -- tests/unit` is empty. `5774834` changes the spec's flow (the press of Synchronise, one more recorded field) and **no assertion**. `createNotebook`'s `onSave` (`43c7f8c`) only stamps a time before the Save click. `main..HEAD` touches only `tests/**` and this file; no config, dependency or production path.
- **Recomputed from `wo5/cal-2/attempts.json`'s events** (times relative to `arm`):
  - λ is 416, 576, 409, 635 and 420 ms; Δ is 1 289, 1 605, 1 246, 1 327 and 1 335 ms. Both match `calibration.json` and part 2.
  - The hold records show `sw held` in all five attempts and no `page` entry. `continue()` follows `release()` by 4 to 12 ms, and the GET arrives 2.6 to 4.7 s after `arm`.
- **The defect attempt (5, offset 10.0 s), read event by event:**
  - release 10.019 s, `createLocal` 10.065;
  - run 10.420 → 12.494, `Inserted: 0`;
  - decryption 11.354 → 11.833 (inside the run);
  - no later run before the stale query at 45.499 (listed 0);
  - field control at 44.355 (listed 1);
  - REST: 1 note with the word; the web list shows it;
  - heal `{ listed: 1, runSeen: true }`.

  The verdict `overlap` is correct under D3, and `classifyAttempt`'s `defect` with `reproduced: true` is correct under D7. **This meets D7's "reproduced in the browser"**; the rate comes from WO-6.
- **The other held attempts** are consistent with AC36's controls:
  - 8.5 s and 9.0 s: the decryption starts before the run and is indexed in the same run (control 1, D8's category);
  - 9.5 s: the decryption ends after a 290 ms run, and a run 10.9 s later indexes it (control 2);
  - 8.0 s: decrypted before the run.
- **S-37a:** `wo5/s37a-attempts.json` has one row, `hold: null`, `no-overlap`, `indexed`, as required. **CAL run 1:** all five held rows are `undetermined` (`no target download`) with empty hold records, so no request reached the hold. Its two bulk rows are `overlap`/`indexed`, like run 2.
- **The upstream claim behind the plan correction** is checked at `v3.7.21`: `root.tsx:164` schedules `{ syncSteps: Synchronizer.partialSyncSteps }`, and `Synchronizer.ts:85` defines `partialSyncSteps = ['update_remote', 'delete_remote']`. D5 is amended.

**Rulings on the deviations of part 2** (the eighth is the env-var grid, named in the dispatch):
1. **Branch `feat/SEARCH-1-ac37-browser`: accepted.** The orchestrator named it after the AC35 + AC36 increment merged. The work orders' rules now name it.
2. **CAL run twice: accepted. It is not a re-run to get green.** Run 1 could calibrate nothing: no request reached the hold (empty hold records, every held target `no target download`), so the "hold does not hold" HARD STOP did not apply, and the cause is a wrong premise in D5, now amended. Run 2 is the calibration. Run 1 stays as evidence, and its two bulk attempts count as calibration data (4 of 4 bulk `overlap`/`indexed`).
3. **The heal only after a stale miss: accepted.** In M2-AC37 as amended, the heal is the follow-up that shows a miss heals. On an indexed attempt every note is already listed, so the heal cannot add information. It cannot hide a miss: `classifyAttempt` turns a miss without a heal into `heal-failed` (a stop rule).
4. **One quiescence rule for "idle before" and "quiescent after": accepted, with one planner change.**
   - The rule is stricter than the story's ("no `syncTables` start for 30 s"), because it also requires that no run is open and that no arming event is less than 15 s old.
   - **The gap:** a decrypted save arms a run, but the rule counted only `decrypt-start`. A decryption pass longer than about 5 s (the bulk passes took 12 and 22 s in CAL) could save a note after its start marker. That note's run could then still be due when the stale check runs, which would show a false miss.
   - **The fix:** `decrypt-end` now counts as an arming event. Every decrypted save of a pass comes before the pass's end marker, and a run is due at most 10 s + λ (≤ 0.64 s) + console delay (≤ 0.6 s) = 11.3 s later, inside the 15 s settle.
   - **Cost:** in CAL the stale checks ran about 30 s after the last `decrypt-end`, so no CAL outcome would change.
5. **Extra outcomes `invalid:not-quiescent`, `invalid:not-in-web-list` and the `against` label: accepted, under these conditions.**
   - **What I checked in the code:**
     - All five invalid outcomes are preconditions measured apart from the search result (console, REST, note list, field control).
     - The stale check and the heal **still run and are recorded** on an invalid attempt.
     - The attempt list is fixed, and the spec asserts `rows.length === cells.length`, so no attempt is replaced or added.
     - `against` is D7's list word for word, and a non-null `against` is a stop rule.
   - **The risk:** the invalid checks come before the stale check in `classifyAttempt`, so an invalid label could hide a miss.
   - **How it is closed:** WO-6 now has a **masked-miss** stop rule. An invalid attempt with a stale miss stops the campaign if it is in a control variant, is not `overlap`, or did not heal. Otherwise it is counted apart, never in k, and reported as an upper bound. The >4-invalid stop rule stays, and with 25 attempts it leaves at least 21 valid ones.
   - **Labels:** `invalid:not-quiescent` (the 120 s bound expired) cannot come from the defect, which is the **absence** of a run. `invalid:not-in-web-list` uses the note list (the database, not FTS).
6. **The test-chosen id through `POST /notes`: accepted, with a guard now in the spec.**
   - **The risk in the route:** `POST /notes` downloads media for every image or PDF URL in the body (`upstream:packages/lib/services/rest/routes/notes.ts`: `extractMediaUrls` → `downloadMediaFiles`, protocols `http:`, `https:`, `file:`, `data:`). That is why the security rule forbids it for **MCP writes with untrusted bodies**.
   - **Why it is safe here:** this is a test, and the bodies are test-made: `Attempt word nstword<hex> of SEARCH-1 <hex>-<k>.` and its bulk form.
   - **The guard:** the planner added `plainBody()`, which throws unless a body is only letters, digits, spaces, dots and hyphens. A link, an image, a tag or a URL scheme therefore cannot reach the route, and the route has nothing to download.
   - **Why not another route:** `POST /notes` is the Data API's only route that creates a note. M1-S7, M2-AC6 and M2-S4 already use it, and M2-AC6 is the test whose failures this story explains, so AC37 creates the target the same way.
   - **The id:** a caller-chosen id is a documented feature (`readme/api/references/rest_api.md`, "Creating a note with a specific ID": 32 hex characters, unique). The spec uses `randomBytes(16)` and asserts the id was kept.
   - **If the orchestrator reads the rule strictly** ("no route that downloads images", whatever the body), the fallback is upstream's MCP `create_note`. It saves through `Note.save` and has no `id` input. The hold would then be installed after the create returns and before `syncHeadlessOnce`, which is equally safe, because the web cannot see the note before the headless uploads it. That would need the `mcpClient` fixture in this spec and a re-calibration. The planner does not recommend it.
7. **S-37a's edit form (`PLANS.CAL` cut to one attempt, `holdEnabled = false`): accepted.** With `holdEnabled` false the route is never installed, which is the same as removing it. The row's `hold: null` shows it. The run's exit 1 comes from CAL's own control "CAL has held attempts" failing without a hold, which shows that the control works.
8. **The campaign grid through env vars (`S1_37_HELD_OFFSETS`, `S1_37_HELD_REPS`, `S1_37_NEG_ATTEMPTS`, `S1_37_BULK_NS`, `S1_37_BULK_REPS`, `S1_37_BULKCTL_ATTEMPTS`): accepted.**
   - The defaults are the plan's earlier grid, and a bad value throws at load (planner check: `S1_37_HELD_OFFSETS=9.6,x` fails `--list` with the message, `g2/list-g2.log`).
   - The planner added `S1_37_TEST_TIMEOUT_MIN` (Playwright's timeout = cap − 10 min) and an `attempts.json` write after every attempt, so a capped run keeps its data and its teardown.
   - Each WO-6 run logs its env first, because the values are not in the command's output.

**Planner changes, checked before the commit:**
- `corepack yarn eslint --max-warnings 0` on the spec and `corepack yarn tsc -p tsconfig.json`: clean (`g2/lint-g2.log`).
- `--list` with the grid's env: 5 tests, and `--grep "S1-37-BULK "` matches BULK only (`g2/list-g2.log`).
- **Planner smoke of the changed spec**, one HELD attempt at 10.0 s, not counted in any WO-6 rate: `S1_37_HELD_OFFSETS=10.0 S1_37_HELD_REPS=1 S1_37_TEST_TIMEOUT_MIN=10 T=20m`, `corepack yarn playwright test tests/e2e/search-1/search-index-overlap.spec.ts --grep S1-37-HELD`. Result: PASS, 427 s (test 4.9 min), `g2/smoke-held1.log`, `g2/smoke-held1-attempts.json`, no leftover stack.
  - The guard passed, and `quiescent` came out true under the new rule. `attempts.json` was written, and the timeout env was accepted.
  - **The defect reproduced a second time at 10.0 s:**
    - λ 416 ms, Δ 1 391 ms;
    - run 10.416 → 12.225 (`Inserted: 0`), decryption 11.407 → 11.848 inside it;
    - `overlap`, stale check 0 of 1, field control 1 of 1, heal 1 of 1 (run seen);
    - `against: null`, attempt 148 s (the first attempt of a run includes the stack's first quiet wait).
  - So far the defect has appeared in 2 of 2 attempts at 10.0 s. WO-6 gives the rate.

### Part 3: AC37 campaign (WO-6) and record (WO-7), executor (Sonnet), 2026-12-08, Pi arm64
Branch `feat/SEARCH-1-ac37-browser`. Each run follows the `## Campaign grid` exactly (env in `wo6/<run>-env.log`). Logs under `test-results/verify/search-1/wo6/`; every log ends with `# duration N s; exit N`. Stop rules applied in the order of WO-6 after each run.

#### Run 1: HELD
**HELD, 25 attempts (5 offsets x 5)**: log `wo6/held.log`, env `wo6/held-env.log`, data `wo6/held-attempts.json`.

| Cell | k/n (defects/valid) | Wilson 95 % | invalid |
|---|---|---|---|
| 9.6 s | 1/5 | 3.6 to 62.4 % | 0 |
| 9.8 s | 2/5 | 11.8 to 76.9 % | 0 |
| 10 s | 4/5 | 37.6 to 96.4 % | 0 |
| 10.2 s | 1/5 | 3.6 to 62.4 % | 0 |
| 10.4 s | 0/5 | 0.0 to 43.4 % | 0 |
| **all** | **8/25** | 17.2 to 51.6 % | 0 |

| # | Cell | Verdict | Outcome | Reason | Stale (listed/expected) | Heal | Duration (s) |
|---|---|---|---|---|---|---|---|
| 1 | 9.6 s | no-overlap | indexed |  | 1/1 | n/a | 134 |
| 2 | 9.8 s | no-overlap | indexed |  | 1/1 | n/a | 91 |
| 3 | 10 s | overlap | defect |  | 0/1 | 1/1 | 99 |
| 4 | 10.2 s | no-overlap | indexed |  | 1/1 | n/a | 119 |
| 5 | 10.4 s | no-overlap | indexed |  | 1/1 | n/a | 92 |
| 6 | 9.6 s | no-overlap | indexed |  | 1/1 | n/a | 90 |
| 7 | 9.8 s | no-overlap | indexed |  | 1/1 | n/a | 92 |
| 8 | 10 s | overlap | defect |  | 0/1 | 1/1 | 98 |
| 9 | 10.2 s | no-overlap | indexed |  | 1/1 | n/a | 118 |
| 10 | 10.4 s | no-overlap | indexed |  | 1/1 | n/a | 92 |
| 11 | 9.6 s | no-overlap | indexed |  | 1/1 | n/a | 90 |
| 12 | 9.8 s | no-overlap | indexed |  | 1/1 | n/a | 90 |
| 13 | 10 s | no-overlap | indexed |  | 1/1 | n/a | 93 |
| 14 | 10.2 s | no-overlap | indexed |  | 1/1 | n/a | 94 |
| 15 | 10.4 s | no-overlap | indexed |  | 1/1 | n/a | 89 |
| 16 | 9.6 s | overlap | defect |  | 0/1 | 1/1 | 100 |
| 17 | 9.8 s | overlap | defect |  | 0/1 | 1/1 | 127 |
| 18 | 10 s | overlap | defect |  | 0/1 | 1/1 | 128 |
| 19 | 10.2 s | overlap | defect |  | 0/1 | 1/1 | 126 |
| 20 | 10.4 s | no-overlap | indexed |  | 1/1 | n/a | 119 |
| 21 | 9.6 s | no-overlap | indexed |  | 1/1 | n/a | 92 |
| 22 | 9.8 s | overlap | defect |  | 0/1 | 1/1 | 101 |
| 23 | 10 s | overlap | defect |  | 0/1 | 1/1 | 126 |
| 24 | 10.2 s | no-overlap | indexed |  | 1/1 | n/a | 119 |
| 25 | 10.4 s | no-overlap | indexed |  | 1/1 | n/a | 94 |

- Command: `NOTESTEAD_CHARACTERISATION_TESTS=1 S1_37_HELD_OFFSETS=9.6,9.8,10.0,10.2,10.4 S1_37_HELD_REPS=5 S1_37_TEST_TIMEOUT_MIN=65 T=75m`, `corepack yarn playwright test tests/e2e/search-1/search-index-overlap.spec.ts --grep S1-37-HELD`. **PASS**, 2940 s (test 46.6 min), exit 0.
- Attempts 25 of 25, **0 invalid**, 8 defects, 0 would-be defects (no masked misses), every defect `overlap`, **0 `against`** events, no `heal-failed`. Defects: 9.6 s (1), 9.8 s (2), 10.0 s (4), 10.2 s (1), 10.4 s (0).
- Stop rules: none hit. No SQLite failure (L20, L22, L25: none; `grep -ci sqlite wo6/held.log` is 0). `podman ps -a` shows only the exited `byparr` afterwards.
- The first defect attempt is attempt 3 (10.0 s); its events (the AC35 timeline of the attempt, redacted by the fixture) are in `wo6/held-attempts.json` and the attached `attempts.json`.

#### Run 2: NEG
**NEG, 25 attempts (release 2 s after the arming run's End)**: log `wo6/neg.log`, env `wo6/neg-env.log`, data `wo6/neg-attempts.json`.

| Cell | k/n (defects/valid) | Wilson 95 % | invalid |
|---|---|---|---|
| after the arming run | 0/25 | 0.0 to 13.3 % | 0 |
| **all** | **0/25** | 0.0 to 13.3 % | 0 |

All 25 attempts: verdict `no-overlap`, outcome `indexed` (per-attempt rows in `wo6/neg-attempts.json`; durations 91 to 132 s). *(Corrected by the planner: post-campaign check, item 1.)*
- Command: `NOTESTEAD_CHARACTERISATION_TESTS=1 S1_37_NEG_ATTEMPTS=25 S1_37_TEST_TIMEOUT_MIN=74 T=84m`, `corepack yarn playwright test tests/e2e/search-1/search-index-overlap.spec.ts --grep S1-37-NEG`. **PASS**, 2683 s (test 42.3 min), exit 0.
- 25 of 25 attempts, 0 invalid, **0 defects (0/25, Wilson 0.0 to 13.3 %)**, 0 `against`, no `heal-failed`, no masked miss. The negative control holds. No SQLite failure (none in `wo6/neg.log`). Only the exited `byparr` container remains.

#### Run 3: BULK
**BULK, 25 attempts (N in 20,23,25,28,30, 5 rounds)**: log `wo6/bulk.log`, env `wo6/bulk-env.log`, data `wo6/bulk-attempts.json`.

| Cell | k/n (defects/valid) | Wilson 95 % | invalid |
|---|---|---|---|
| N=20 | 0/5 | 0.0 to 43.4 % | 0 |
| N=23 | 0/5 | 0.0 to 43.4 % | 0 |
| N=25 | 0/5 | 0.0 to 43.4 % | 0 |
| N=28 | 0/5 | 0.0 to 43.4 % | 0 |
| N=30 | 0/4 | 0.0 to 49.0 % | 1 |

All 25 attempts have verdict `overlap` (the run read the burst; `runInserted` = N in all 25 attempts, run lengths 7.2 to 17.3 s, decryption start 3.0 to 11.9 s into the run, decryption end 3.7 to 5.4 s before the run's end). *(Corrected by the planner: post-campaign check, item 1.)* 24 `indexed`, 1 `invalid:not-in-web-list`; **0 defects, 0 `against`**; per-attempt rows in `wo6/bulk-attempts.json`.
- Command: `NOTESTEAD_CHARACTERISATION_TESTS=1 S1_37_BULK_NS=20,23,25,28,30 S1_37_BULK_REPS=5 S1_37_TEST_TIMEOUT_MIN=90 T=100m`, `corepack yarn playwright test tests/e2e/search-1/search-index-overlap.spec.ts --grep "S1-37-BULK "`. Playwright **FAILED**, 3711 s (test 53.3 min), exit 1, **because of one L20 occurrence** (below), not an assertion on the campaign. All 25 attempts completed and `attempts.json` holds 25 rows.
- **L20 occurrence 1 of this run (qualifying):** `sqlite3_step() rc= 10 SQLITE_IOERR`, `SELECT notes` (the folder's note list), db `main`, startup did not fail (`scan-l20.ts` on the copied evidence: `L20 occurrences (qualifying): 1; non-qualifying: 0`). Console time 12:37:41Z, inside attempt 10 (N=30, started 12:35:58Z, ended 12:38:30Z). Failed in the `webApp` teardown with WEB-SQLITE-1 (`support/fixtures.ts:402`). Per the L20 tie it is recorded and the run is not re-run. Evidence copied out: `wo6/bulk-evidence/` (`attachments/web-sqlite-json-*.json`, browser console, trace, `attempts.json`, supervisor and server logs, `error-context.md`).
- **The one invalid attempt (10, N=30) is that SQLite failure's effect:** the note list query failed with SQLITE_IOERR, so the target was not in the web list (`listedInWeb: false`; REST held 30 of 30 with the word; field control passed). Its stale check listed 10 of 10 expected, so it is **not a masked miss** (no would-be defect, k and the bound unchanged).
- Stop rules: none hit (invalid 1 of at most 4; no `against`; no masked miss; no timeout; no second L20 occurrence in the run, and the stop is at the third; no leftover stack, only `byparr`). *(Corrected by the planner: post-campaign check, item 1.)*

#### Run 4: BULKCTL
**BULKCTL, 25 attempts (N = 3)**: log `wo6/bulkctl.log`, env `wo6/bulkctl-env.log`, data `wo6/bulkctl-attempts.json`.

| Cell | k/n (defects/valid) | Wilson 95 % | invalid |
|---|---|---|---|
| N=3 | 0/25 | 0.0 to 13.3 % | 0 |
| **all** | **0/25** | 0.0 to 13.3 % | 0 |


All 25 attempts: verdict `no-overlap`, outcome `indexed` (durations 85 to 129 s; rows in `wo6/bulkctl-attempts.json`).
- Command: `NOTESTEAD_CHARACTERISATION_TESTS=1 S1_37_BULKCTL_ATTEMPTS=25 S1_37_TEST_TIMEOUT_MIN=90 T=100m`, `corepack yarn playwright test tests/e2e/search-1/search-index-overlap.spec.ts --grep S1-37-BULKCTL`. **PASS**, 2538 s (test 42.2 min), exit 0.
- 0 invalid, **0 defects (0/25, Wilson 0.0 to 13.3 %)**, 0 `against`, no `heal-failed`. The bulk negative control holds. No SQLite failure. Only `byparr` remains.

#### Part 3 summary (WO-6 and WO-7)
| Variant | Run | n (valid) | invalid | defects k | k/n | Wilson 95 % | `against` | Duration | Log |
|---|---|---|---|---|---|---|---|---|---|
| HELD | 1 | 25 | 0 | 8 | 8/25 | 17.2 to 51.6 % | 0 | 2940 s, exit 0 | `wo6/held.log` |
| NEG | 2 | 25 | 0 | 0 | 0/25 | 0.0 to 13.3 % | 0 | 2683 s, exit 0 | `wo6/neg.log` |
| BULK | 3 | 24 | 1 | 0 | 0/24 | 0.0 to 13.8 % | 0 | 3711 s, exit 1 (L20) | `wo6/bulk.log` |
| BULKCTL | 4 | 25 | 0 | 0 | 0/25 | 0.0 to 13.3 % | 0 | 2538 s, exit 0 | `wo6/bulkctl.log` |

- **HELD per cell:** 9.6 s 1/5, 9.8 s 2/5, 10.0 s 4/5, 10.2 s 1/5, 10.4 s 0/5 (per-cell intervals in the run 1 table). Every defect has verdict `overlap`, `runInserted: 0`, the decryption start 0.5 to 1.2 s inside a 1.4 to 2.5 s run. Every `no-overlap` attempt (17) was `indexed`. **D7: reproduced in the browser (8 attempts); consistent with the hypothesis for the HELD, NEG and BULKCTL variants** (no defect with `no-overlap` or `undetermined`, none in NEG or BULKCTL, no `heal-failed`; every defect healed with one notebook change).
- **BULK:** 24 of 24 valid attempts `overlap`/`indexed` (the run read the burst, `runInserted` = N): D8's "overlap, indexed in the same run", as the planner predicted. 0 of 24 is a valid result.
- **Invalid attempts:** 1 in 100 (BULK attempt 10, N = 30, `invalid:not-in-web-list`, caused by the run's L20 SQLITE_IOERR on `SELECT notes`; stale check 10/10, not a masked miss; would-be defects: 0). Upper bound for BULK with it: (0 + 0)/(24 + 0) = 0.
- **Stop rules:** none hit in any run. L20: 1 qualifying occurrence in the whole campaign (BULK), recorded, not re-run. L22 and L25: none.
- **Durations (Playwright test time):** HELD 46.6 min, NEG 42.3, BULK 53.3, BULKCTL 42.2; all well below their caps (65, 74, 90, 90). Per attempt: HELD 89 to 134 s, NEG 91 to 132 s, BULK 112 to 155 s, BULKCTL 85 to 129 s. *(Corrected by the planner: post-campaign check, item 1.)*
- The first defect attempt of HELD (attempt 3) and its AC35 timeline are in `wo6/held-attempts.json`; the BULK failure's full attachments (redacted by the fixture) are in `wo6/bulk-evidence/`.

#### RU-16 (WO-7), at the head `988c4a6` (`wo7/`)
| Command | Result | Duration | Log |
|---|---|---|---|
| `corepack yarn lint` | exit 0 | 101 s | `wo7/lint.log` |
| `corepack yarn jest tests/unit/harness tests/integration/harness tests/integration/search-1` | 62 suites, 613 tests passed | 40 s | `wo7/jest.log` |
| `corepack yarn test:acceptance` (run 1) | 328 of 329 passed, 2 failures: CI-T-03 and M1-AC1 NEG | 883 s, exit 1 | `wo7/acceptance.log` |
| `corepack yarn test:acceptance` (run 2, clean tree) | 328 of 329 passed, 1 failure: CI-T-03 | 870 s, exit 1 | `wo7/acceptance-2.log` |

### Post-campaign planner check, QA specialist (Opus), 2026-12-08, Pi arm64
**Verdict: the executor's record of part 3 is accurate in every rate, interval, classification and stop rule.** Four descriptive ranges were wrong or incomplete, and one table was left empty. They are corrected in place above, each marked. The two deviations are accepted. CI-T-03 is fixed with a ruling, and RU-16 is green. The planner's logs are in `test-results/verify/search-1/planner/`.

1. **Recomputed from the raw attempt files** (`wo6/<run>-attempts.json`, with a scratch script that is not committed). Each file has 25 rows, numbered 1 to 25. The HELD file is byte-identical to the run's own `attempts.json` (`prev-output/1796729282/…`, `cmp`).
   - **k/n and the Wilson 95 % intervals match the record** for every cell and variant. HELD: 8/25 (17.2 to 51.6 %); per cell 1/5, 2/5, 4/5, 1/5, 0/5. NEG: 0/25 (0 to 13.3 %). BULK: 0/24 (0 to 13.8 %), and N = 30 is 0/4 (0 to 49.0 %). BULKCTL: 0/25 (0 to 13.3 %).
   - Verdict × outcome: HELD has 8 `overlap`/`defect` and 17 `no-overlap`/`indexed`. NEG has 25 `no-overlap`/`indexed`. BULK has 24 `overlap`/`indexed` and 1 `overlap`/`invalid:not-in-web-list`. BULKCTL has 25 `no-overlap`/`indexed`.
   - `against` is `null` in all 100 rows. All 8 heals are `{ listed: 1, runSeen: true }`. No masked miss: the only invalid row has stale 10/10.
   - **Corrected:**
     - BULK `runInserted` = N holds in **all 25** attempts, not only "the ten I checked".
     - BULK run lengths are 7.2 to 17.3 s, not 7.4 to 15.0 s.
     - BULK decryption starts 3.0 to 11.9 s into the run, not 3.0 to 9.8 s. The record now adds that the decryption ended 3.7 to 5.4 s before the run's end, which the finding uses.
     - Per-attempt durations are NEG 91 to 132 s and BULK 112 to 155 s.
     - NEG's empty attempts-table header is removed (its rows are in the JSON, as the text says).
     - "Second L20 occurrence did not happen" now reads as the rule: the stop is at the **third** occurrence (strategy, WEB-SQLITE-1; work orders, Rules).
2. **BULK attempt 10, `invalid:not-in-web-list`: correctly classified.**
   - REST held 30 of 30 with the word, and the field control passed. `quiescent` is true and `earlySync` is false. Only `listedInWeb` is false: the note-list precondition of M2-AC37, measured apart from the search (G2 ruling 5).
   - The L20 failure is `rc 10`, `SELECT notes`, on the folder's note-list query (`web-sqlite.json`). It explains a missing list row, and the console time 12:37:41Z falls inside the attempt (12:35:58Z to 12:38:29Z).
   - The stale check listed 10/10 and the first two 2/2. So it is not a masked miss, and the upper bound equals k/n. It is reported, never replaced and never re-run (D7 as amended). Invalid attempts are 1 of at most 4.
3. **The L20 occurrence is recorded as the flake rules require.** `wo6/bulk-evidence/attachments/web-sqlite-json-*.json` gives `rc 10`, `SELECT notes`, `db: main`, `startupFailed: false`, `qualifies: true`: the database and the startup flag that the L20 tie asks for (strategy, "Browser SQLite failures fail the test"). The run was not re-run, and the failure stays visible: Playwright exit 1 from the `webApp` teardown, WEB-SQLITE-1.
   - **SEARCH-1 L20 count: 1.** BULK attempt 10, arm64 Pi, one browser with the stack up. CAL, the G2 smoke, HELD, NEG and BULKCTL had none.
   - For the architect's L20 rate data: about 100 campaign attempts in 4 long-lived browser contexts (one per run), with one occurrence.
4. **Deviation 1 (`test:acceptance` run twice): accepted.**
   - M1-AC1 NEG asserts a clean tree after its lint fixtures. The executor edited `docs/testing/strategy.md` during run 1, so run 1's M1-AC1 NEG failure was the executor's own doing, not a product or test fault.
   - Run 2 is not a re-run to green: CI-T-03 still failed in it and was reported.
   - The rule that applies from now on: no tracked file is edited while an acceptance run is in progress. The planner's own run below kept to it.
5. **Deviation 2 (no separate trace for HELD's first defect): accepted. The order could not be carried out as written, and that is the planner's error.**
   - The `webApp` fixture keeps the trace and the browser console only for a failed test (`playwright.config.ts` has `trace: 'off'`, and the fixture records and attaches on failure). HELD passed, so neither exists. Keeping them would have needed a harness change during the campaign.
   - What exists is the AC35 marker timeline of every attempt, in `wo6/held-attempts.json`. The raw console of the campaign's defect attempts is therefore not kept, and their marker reduction cannot be re-read line by line.
   - That reduction was checked line by line against full consoles three times: in CAL attempt 5, in the G2 smoke, and in BULK's failed run (`wo6/bulk-evidence/`, full console). No re-run.
6. **x64 evidence of the increment, from the first `main` run after its merge** (CI run 48027924330 at `85e7c6c`; evidence in `~/joplin-web-app-work/ci-evidence/48027924330/`, read in place).
   - **M2-AC36:** `test-results-ci-ubuntu-24.04/search-1/ac36-results.json` and the `-arm` copy are identical, with the four rows of the Pi (defect F/T, control1 T/T, control2 F/T, plain F/T). So the lib and its `sqlite3` binding load and reproduce on x64.
   - **M2-AC35:** each e2e runner kept M2-AC6's `search-index-timeline.json` (no retry folder). The tally tool (`planner/tally-48027924330.log`) gives `ubuntu-26.04 | no-overlap | 1 pass`, with headless cycle 9.9 s and gap 13.0 s, and `ubuntu-26.04-arm | no-overlap | 1 pass`, with headless cycle 5.2 s and gap 7.7 s. Both D8 counts are 0.
   - This is the first entry of WO-T. The tally continues over later `main` runs while SEARCH-1 is open. *(Closed 2026-12-12: see Results part 4. From then on, M2-AC6's CI attempts are counted under the L26 tie.)*
   - The ci job's own verdict is not in the local evidence; the orchestrator's STATUS records the run.
7. **Tests not touched by the executor in WO-6 and WO-7.** `git log fab7a5c..99259ae -- tests/ playwright.config.ts` is empty. Its six commits touch only `docs/test-plans/SEARCH-1.md` and `docs/testing/strategy.md`. No `SEARCH1-SENS` marker is left in `tests/`.

#### CI-T-03 ruling (planner, 2026-12-08)
**The failure is real, and it is a harness gap, not a product defect.**
- CI-T-03 (`tests/acceptance/ci-m2-s2/timeouts.test.mts`) bounds every timeout a spec sets by `longSpecTimeoutMs` (25 min), so that a test and its CI retry fit CI's global timeout (CI-T-04).
- The AC37 spec sets an env-driven timeout of 65 to 90 min, by design (Campaign grid). CI-T-03 could not evaluate it. It also cut the expression at its first `)`, so the error message showed a truncated text.
- The spec never runs on CI: it is `@characterisation`, the config's `grepInvert` excludes that tag, and no workflow sets `NOTESTEAD_CHARACTERISATION_TESTS` (A5). The acceptance suite, however, runs on every CI run, so the merge would have turned `main` red.

**Ruling: an explicit, exact exemption, only for a spec that CI cannot run. CI-T-03's bound is not weakened for any CI-run spec.**
- The list `timeoutExemptions` in `tests/acceptance/support/characterisationTimeouts.mts` holds exact (file, expression, reason) entries. It has one entry: the AC37 spec's `numbers('S1_37_TEST_TIMEOUT_MIN', [cells.length * 4 + 10])[0] * 60_000`.
- CI-T-03 skips the bound only for a listed pair whose four conditions all hold:
  - **E1:** the expression is in the file exactly as listed. An edited timeout, or any other timeout in that file, is checked as before.
  - **E2:** every test declared in the file is tagged `@characterisation`, and the file declares at least one test.
  - **E3:** `playwright.config.ts` excludes `@characterisation` by default, both locally and with `CI` set. The suite loads the config with `NOTESTEAD_CHARACTERISATION_TESTS` unset, whatever the shell has.
  - **E4:** nothing under `.github/`, and no `package.json` script, mentions `NOTESTEAD_CHARACTERISATION_TESTS`, `--grep-invert` or `grepInvert`.
- If any condition fails, the timeout is evaluated and bounded as usual, so CI-T-03 fails. **CI-T-03a** reports the failed condition by name, and also fails if an exemption is unused.
- The day a workflow runs characterisation tests (A5), E4 fails. The spec then needs a CI budget, not an exemption.
- CI-T-03 now reads each `.setTimeout(` argument up to its matching parenthesis. Every other spec's timeouts are unchanged and still bounded (CI-T-03 passes on them).

**Test first, and its controls:**
- `009fbe5` added the rule and **CI-T-03b**, the negative controls, while CI-T-03 was still red (`planner/cit03-step1.log`, exit 1, CI-T-03 the only failure). CI-T-03b feeds synthetic inputs and requires a named problem for each of these:
  - a spec that is gone;
  - an edited expression;
  - an untagged test, a test with another tag, or a `test.only` without the tag;
  - a file with no test;
  - a config that runs the tag locally, or has no exclusion with `CI` set;
  - a workflow that sets the variable, or replaces the exclusion with `--grep-invert`;
  - a `package.json` script that sets the variable.

  It also requires that the same expression in another spec, or another expression in the exempt spec, is not exempt.
- Sensitivity of CI-T-03b: with `exemptionProblems` forced to return `[]` (marker `SEARCH1-SENS-cit03b`), CI-T-03b fails (`planner/cit03b-sens.log`). Reverted, and the grep is empty.
- `f1d9e3c` wired the exemption into CI-T-03 and added CI-T-03a: 7/7 pass (`planner/cit03-step2.log`).
- Sensitivities on the real spec (temporary, never committed; `planner/cit03-sens-{a,b,c}.log`, revert proof in `planner/cit03-sens-revert.log`):
  - **a:** the `@characterisation` tag removed from S1-37-BULKCTL. CI-T-03 and CI-T-03a fail, with `E2 … 1 of 5 tests are not tagged @characterisation`.
  - **b:** the expression edited (`+ 11`). CI-T-03 and CI-T-03a fail, with `E1 … no longer sets …`.
  - **c:** the suite run with `NOTESTEAD_CHARACTERISATION_TESTS=1` in the shell. It passes, because the check reads the default config.
- `playwright.config.ts`: the header comment no longer says that `@characterisation` tests run "nightly in CI". No workflow ever ran them (A5), and E4 now enforces that while an exemption exists. Comment only; no setting changed.

#### RU-16 (planner), at `f1d9e3c`, clean tree
| Command | Result | Duration | Log |
|---|---|---|---|
| `corepack yarn test:acceptance` | **331 of 331 passed** (329 + CI-T-03a, CI-T-03b) | 879 s, exit 0 | `planner/acceptance.log` |
| `corepack yarn lint` (eslint, `tsc` for the root, the acceptance suite and `.github/scripts`) | clean | 101 s, exit 0 | `planner/lint.log` |
| `corepack yarn check:workflows` | OK, 3 workflows, 2 actions | 4 s, exit 0 | `planner/check-workflows.log` |
| `corepack yarn jest tests/unit/harness tests/integration/harness tests/integration/search-1` | 62 suites, 613 tests passed | 39 s, exit 0 | `planner/jest.log` |

The planner made no E2E run, and the AC37 campaign was not run again.

## Findings (executor)
1. **CI-T-03 fails, and has since the AC37 spec was added (`43c7f8c`).** `tests/acceptance/ci-m2-s2/timeouts.test.mts:114` reads every `.setTimeout(...)` in `tests/e2e/**` and can only evaluate numbers, `longSpecTimeoutMs`, and sums and products of them. The spec's `test.setTimeout(cells.length * 4 * 60_000 + 10 * 60_000)` (and, since `51b0602`, `numbers('S1_37_TEST_TIMEOUT_MIN', [...]) * 60_000`) cannot be evaluated (`cannot evaluate the timeout expression`). Even if it could, the test also requires every timeout at or below `longSpecTimeoutMs` (25 min), and the campaign needs 65 to 90 min. **Not fixed by me:** it needs a planner decision (an allow-list for `@characterisation @search-1` specs in the acceptance test, or a different timeout mechanism); the AC37 spec never runs in CI (D9: opt-in on the Pi), but the acceptance suite does, so `main` would be red on it. The harness-module rule of WO-6/G2 asked for these acceptance suites to pass; I did not run them before WO-6 because the order did not ask for it, which is why it shows only now.
2. **M1-AC1 NEG failed in the first RU-16 acceptance run because of my own working tree:** I edited `docs/testing/strategy.md` while the run was in progress, and the test asserts a clean tree after its lint fixtures. The second run, started with a clean tree after the commit, passes it. Both logs are kept.
3. **L20 in BULK (qualifying, `SELECT notes`, SQLITE_IOERR)** made the run's Playwright exit code 1 after all 25 attempts had finished, and invalidated attempt 10. See run 3.

## Finding (M2-AC37, QA planner, 2026-12-08; input for the architect's M2-AC38)
Written by the QA planner (Opus) from the evidence of Results parts 2 and 3 and the post-campaign check. It covers AC37. It is not ADR or architecture text; L26, U27 and the M2-AC6 handling are the architect's (M2-AC38).

**In one line:** in the real upstream web bundle (`v3.7.21`), a note that is downloaded and decrypted while a search-index run is in progress stays out of search until the next note or folder change, exactly as `SearchEngine.scheduleSyncTables` (`upstream:packages/lib/services/search/SearchEngine.ts:180-190`) predicts; one later change heals it. **The hypothesis is confirmed for the browser, for the single-note path.** The bulk path did not reproduce on the Pi, for a reason the hypothesis itself explains.

**What ran.** The pinned web bundle (`web-bundle-v3.7.21` from CI run 44916780204) in Playwright's Chromium (1.61.1, r1228), the throwaway `joplin/server:3.7.2`, the headless CLI 3.7.1, an `e2eeAccount` (E2EE on), on the Pi (arm64), one worker. Only one thing was shaped: in HELD and NEG, the service worker's GET of the target's content was held until a chosen time after the arming click and then let through unchanged (D5; the hold is proven in CAL). Nothing in the app, the proxy, the server or the data was changed.

**Rates** (k = defects, n = valid attempts, Wilson 95 %):

| Variant | What it forces | k/n | Wilson 95 % | Verdicts |
|---|---|---|---|---|
| HELD | the target's download and decryption near the start of the run that the arming click scheduled | **8/25** (32 %) | 17.2 to 51.6 % | 8 `overlap` (all defects), 17 `no-overlap` (all indexed) |
| NEG | the same, released 2 s after that run ended | 0/25 | 0 to 13.3 % | 25 `no-overlap`, indexed |
| BULK | N = 20 to 30 encrypted notes in one web sync | 0/24 (1 invalid, L20) | 0 to 13.8 % | 25 `overlap`, 24 indexed in the same run |
| BULKCTL | N = 3 | 0/25 | 0 to 13.3 % | 25 `no-overlap`, indexed |

HELD per release offset: 9.6 s 1/5, 9.8 s 2/5, 10.0 s 4/5, 10.2 s 1/5, 10.4 s 0/5. Before the campaign, CAL attempt 5 and the G2 smoke also showed the defect at 10.0 s (not counted in any rate). In all, the browser showed the defect 10 times, each `overlap`, each healed.

**The defect pattern in HELD: it is decided by where the decryption ends, not by the offset.** Read from `wo6/held-attempts.json`, times relative to the arming click. The run that the arming click scheduled started 10.33 to 10.75 s after the click and inserted nothing (`Inserted: 0`) in all 25 attempts. The target's encrypted download (`createLocal`) fell between 0.86 s before and 0.13 s after that run's start.

| Target's decryption, against the arming run | Attempts | Defects | Wilson 95 % | What followed |
|---|---|---|---|---|
| began inside the run and **ended inside** it (began 0.60 to 1.28 s and ended 0.23 to 0.56 s before the run ended) | 8 | **8** | 67.6 to 100 % | **no further run** before the stale check, about 33 s later |
| began inside (0.20 to 0.30 s before the run ended), ended 0.32 to 1.02 s after the run ended | 4 | 0 | 0 to 49.0 % | a second run 9.4 to 9.8 s after the decryption's end, `Inserted: 1` |
| began after the run had ended (0.12 to 1.26 s after) | 13 | 0 | 0 to 22.8 % | a second run 7.7 to 9.7 s after the decryption's end, `Inserted: 1` |

- The arming runs of the 8 defects lasted 1.39 to 2.49 s; those of the 17 indexed attempts lasted 0.18 to 1.39 s. The run's length varies on the Pi for a reason the console does not show (it inserted nothing; it started around the end of the press's sync, which ended 0.89 to 1.14 s before each decryption began). So the release offset only shifts the odds. That is why the per-offset rates do not rise or fall steadily (10.0 s 4/5, 10.2 s 1/5).
- **Inferred, not traced, in the browser:** the decrypted note's dispatch reached the middleware in all 25 attempts, and in the 8 defects its `scheduleSyncTables()` call was dropped. The inference rests on upstream's code read together with the console. The dropped call itself is traced only in Node (AC36, S1-36-I01). The console evidence: a scheduled sync (`Starting scheduled sync`) started 0.22 to 0.93 s after the decryption's end marker in every attempt. On the web app at `v3.7.21`, that sync comes from the same `NOTE_UPDATE_ONE` branch that calls `SearchEngine.instance().scheduleSyncTables()` on the next line (`upstream:packages/app-mobile/root.tsx:163-166`, `syncAsYouTypeInterval` = 1 s, debounced; the press's own sync had ended before the decryption began). In the 17 indexed attempts a search-index run followed about 10 s later; in the 8 defects none did. That fits a call that arrived while `scheduleSyncTablesIID_` still held the running run's handle.
- **Inferred, not traced, in the browser:** the decrypted note's change row landed after the run's last read of `item_changes` (condition (2) of the hypothesis). The console shows `Inserted: 0` in the 8 defect runs, so that run did not index the note. The read boundary itself is not visible in the console. It is observed only in Node (AC36, S1-36-I05).
- This matches AC36 one to one: the defects are I01 (the save after the last read, before the run returns), and the 17 indexed attempts are control 2, I03 (the save after the run returned, a new timer, found about 10 s later). No HELD attempt fell into control 1 (a save read by the same run); CAL attempts 2 and 3 did.

**The heal, and the rival explanation.** In all 8 defects, after quiescence (no run open or started for 30 s, nothing armed for 15 s): the field control listed the indexed seed note (the field runs queries); REST held the target with its word; the web note list showed it decrypted; and the retyped word listed 0 of 1, about 33 s after the decryption. One new notebook, the run it armed (seen within the 25 s bound), and one retype then listed the note (8 of 8 healed, `runSeen: true`). So the field was ready and the index was stale. RU-26 (a query typed before the field was ready) does not explain these misses.

**BULK: every attempt `overlap`, every note indexed. Why that is not a contradiction.**
- The first `createLocal` of the burst armed the run. The run started while the burst was still downloading (0.6 s per note), and it lasted 7.2 to 17.3 s, because it indexed all N notes (`Inserted` = N in all 25).
- The decryption worker runs once after the sync ends and decrypts the whole burst in a fraction of a second (7 to 8 ms per note in CAL). It started 3.0 to 11.9 s into the run and **ended 3.7 to 5.4 s before the run ended**.
- The run reads `item_changes` in batches until a read is empty (`SearchEngine.ts:226-239`). Every decrypted note's change row therefore landed while the run was still reading, and the run indexed it: AC36's control 1, I02. The window that loses the trigger (after the last read, before the handle is cleared) is at the very end of the run, and on the Pi the burst's decryption never reached it.
- So BULK is D8's "overlap, indexed in the same run", as predicted at G2. It shows that the AC35 verdict `overlap` is necessary for the defect but not sufficient (A2, D8). It does **not** show that bulk syncs are safe. A note whose decrypted save lands at the end of a run can still miss, for example a later, smaller sync or a slower decryption. The campaign did not force that.

**What the campaign proves.**
1. The defect exists in the real upstream web bundle at the pin, with E2EE, on a real server and browser. A synced, decrypted note that the database and the note list hold can stay missing from search, with a working search field, for at least 30 s of quiet (about 33 s measured; 180 s in the three CI failures of M2-AC6) and until the next note or folder change.
2. The observed condition matches the reading of `SearchEngine.ts:180-190`. The defect occurred exactly when the decryption ended inside a run (8 of 8), and never when it ended after the run (0 of 17). In the browser, two things are **inferred from upstream's code and the console, not traced**: that the save landed after the run's last read, and that its dispatch's `scheduleSyncTables()` call was dropped. Both are traced only in Node (AC36). What the console does show is that no search-index run followed the decryption in any of the 8 defects.
3. One unrelated change heals it (8 of 8), so nothing is lost but the trigger, as AC36 showed in Node.
4. The negative controls hold: releasing after the run (NEG) and a small burst decrypted long before the run (BULKCTL) gave 0 defects in 50 valid attempts (Wilson 0 to 7.1 %). No defect was `no-overlap` or `undetermined`, there was no masked miss and no `heal-failed`, so no D7 "against" event occurred.

**What it does not prove.**
1. **How often users meet it.** 32 % is the rate under forced timing (a held response placed near the run's start), not a field rate. Without the hold, the overlap needs a download to coincide with a run that a change about 10 s earlier armed. The natural rate is unknown; AC35's CI tally (WO-T) is the only measure of it. So far that tally is three M2-AC6 failures and one `main` run with two `no-overlap` passes (post-campaign check, item 6).
2. **That every M2-AC6 failure is this defect.** The three CI consoles (P1) fit it, and the timeline now records each attempt. Only a CI failure with `no-overlap` would refute it.
3. **x64 in the browser.** The campaign ran on arm64 only (A5: AC37 is not run on CI). The x64 CI failure 46481747200 fits by its console only, and AC36 passes on the x64 CI runner (`ac36-results.json`).
4. **The non-E2EE path in the browser.** Only Node shows it (S1-36-I04). The browser campaign used an E2EE account throughout.
5. **The bulk path.** It is not reproduced, and it is not shown to be safe (above).
6. **Other apps** (desktop, mobile, CLI GUI) and **our headless service**: reading only (M2-AC38 states this).
7. **Root cause of the long arming runs** (1.4 to 2.5 s with nothing to insert) on the Pi. Their length sets the odds, but the campaign did not measure what the run waited on.

**For M2-AC38 (the architect):** the evidence supports "confirmed and user-facing" for a note that arrives by sync while a search-index run is in progress. The user-visible effect: the note is missing from search until any note or notebook is created, edited or deleted, or the app is reopened. Rates: HELD 8/25 under forcing (17.2 to 51.6 %); NEG and BULKCTL 0/50 (0 to 7.1 %); BULK 0/24 (0 to 13.8 %), all indexed in the same run. The AC35 tally is the open input for the field rate.

**Planner sign-off.** M2-AC37 **PASS on arm64** under D7: reproduced in the browser, consistent with the hypothesis, negative controls at 0. As a characterisation that never gates, it has no x64 row (A5, D9). M2-AC35 and M2-AC36 stay **PASS on arm64**. Their x64 evidence comes from the first `main` run after the increment merge (post-campaign check, item 6): M2-AC36's rows on both ci runners, and M2-AC35's timeline on both e2e runners. **The planner signs off M2-AC35 to M2-AC37 for lead review**, with the RU-16 result below (acceptance green after the CI-T-03 ruling). M2-AC38 is the architect's next step, then the user's decision.

## Results part 4: WO-T closed, M2-AC38, M2-AC39, the L26 tie, QA sign-off (QA planner, Opus, 2026-12-12)

### WO-T: the CI tally, final entry
The user decided O11 on 2026-12-12 (STATUS, `12255cf`; ARCHITECTURE §9 L26 and §14.3, `5d09719`; M2.md SEARCH-1, `d785b51`). WO-T waited for that decision, and this is its last entry. From now on M2-AC6's CI attempts are counted under the L26 tie (`docs/test-plans/M2-S3.md`, "L26 tie for M2-AC6"), and occurrences are listed there.

- **Window:** every e2e run on `main` from the increment merge to the decision. These are 48027924330 (`85e7c6c`, push), 48082814196 (`8a6075a`, schedule), 48091168714 (`5558e5e`, push), 48354783568, 48615721346 and 48861242551 (`5558e5e`, schedule); all six concluded `success`. Artifacts `test-results-e2e-<runner>` were downloaded with `gh run download` into `~/joplin-web-app-work/ci-evidence/<run>/` (`48027924330` was already there).
- **Command:** `node tests/harness/tools/search-timeline-tally.ts ~/joplin-web-app-work/ci-evidence/{48027924330,48082814196,48091168714,48354783568,48615721346,48861242551} --out ~/joplin-web-app-work/ci-evidence/search-1-tally.json`. The output is in `test-results/verify/search-1/wo-t/tally-final.log`, with a copy of the JSON beside it.

| Runner | Verdict | Pass | Fail |
|---|---|---|---|
| `ubuntu-26.04` | `no-overlap` | 6 | 0 |
| `ubuntu-26.04-arm` | `no-overlap` | 6 | 0 |
| `ubuntu-26.04-arm` | `overlap` | 0 | **1** |

- 13 timelines: 12 first attempts and 1 retry. D8's counts: a pass with `overlap` (the story's literal rule) **0**; a fail with `no-overlap` (the applied rule) **0**. So nothing refutes the hypothesis.
- **The one `overlap` failure is new, and nobody had recorded it before this entry:** e2e 48082814196, `ubuntu-26.04-arm`, attempt 1. M2-AC6 timed out at the search poll after 180 s. The decryption started 121 ms into the run and ended 126 ms before the run ended, and no later run started. Headless cycle 6 691 ms, gap 9 115 ms. The retry passed (`no-overlap`), so the run was green through CI's retry, and the test was flaky. This is the **first unforced CI failure with a timeline**, and it matches the AC37 defect condition: decryption ended inside the run, as in the HELD defects. It also fits P1's prediction: a gap near 9 to 10 s, where the arming run lands on the target's download. It is **L26 occurrence 1** under the tie (classified in `M2-S3.md`, with the record fields).
- Headless cycles of the 12 passes ranged from 5.1 to 9.9 s (gaps 7.6 to 13.0 s). P1 predicted that the Pi, with a cycle of about 36 s, cannot overlap. That still holds: every Pi run in this story was `no-overlap`.
- **For the architect (L26 text, not a QA change):** L26's "In CI" line lists the three failures that came before the timeline. This occurrence is a fourth one, the first with a measured `overlap` verdict, on arm64. On `ubuntu-26.04-arm` that makes 1 occurrence in 6 first attempts (Wilson 95 % 3.0 to 56.4 %), and on x64 0 in 6. That is above the tie's review line of about 1 in 10, but 6 attempts are too few to judge. The first milestone-close review reads it.

### M2-AC38: closed
- **Result: DONE (architecture side), 2026-12-12.** The finding (this plan, "Finding (M2-AC37)") is recorded as L26 with the upstream draft U27 (`a7d30bd`, `8f05ce0`) and the decision brief (`c8b54c9`). The user decided O11 and accepted both recommendations: (a) documentation only, and (b) the L26 test-run tie (`12255cf`, `5d09719`, `d785b51`).
- **QA check of the text against the evidence.** I read L26 in ARCHITECTURE §9 at `5d09719` against Results parts 1 to 3 and the post-campaign check. These match: every rate, interval and range (HELD 8/25, 17.2 to 51.6 %; 8 of 8, 67.6 to 100 %; 0 of 17; NEG + BULKCTL 0/50, 0 to 7.1 %; BULK 0/24, 0 to 13.8 %; the 3.7 to 5.4 s margin). The traced-versus-inferred split also matches. The only gap is the new CI occurrence above, which came later than the text. The lead's review of the text is still the lead's step.
- **The tie in the M2-AC6 rule:** written into `docs/test-plans/M2-S3.md` ("L26 tie for M2-AC6", with the occurrence table) and `docs/testing/strategy.md` §6 ("L26 tie"). M2-S8's old routing note ("not retried or tied for green") is marked superseded. No test code, harness or workflow changed. The tie is a classification rule, not a retry.

### M2-AC39: not applicable
O11 (a) chose documentation only, so there is no `patches/` entry, no ADR-0001 amendment and no patched bundle to prove. If a future decision reopens (a), AC39's criteria in M2.md apply as written, and A3 sets the shape of the proof.

### QA sign-off for SEARCH-1
| AC | arm64 (Pi) | x64 (CI) | Evidence |
|---|---|---|---|
| M2-AC35 timeline, record-only | PASS | PASS | Part 1, G1; post-campaign item 6; WO-T above (13 timelines on both runners, none missing) |
| M2-AC36 Node reproduction | PASS | PASS | Part 1; `ac36-results.json` identical on `ubuntu-24.04` and `-arm` (48027924330) |
| M2-AC37 browser characterisation | PASS | not planned (A5, D9: never gating) | Parts 2 and 3; the finding |
| M2-AC38 finding and decision | DONE | n/a | above |
| M2-AC39 mitigation | not applicable (O11 a) | not applicable | above |

**QA signs off SEARCH-1: YES.** M2-AC35 to M2-AC38 are closed, and M2-AC39 does not apply. The story's lasting effects:
- M2-AC6 keeps its recorder, and it runs under the L26 tie;
- S1-36-I01 stays in `corepack yarn test` as the bump alarm for U27.

Open items, none of them blocking:
- the lead's check of the M2-AC38 text;
- L26 occurrence 1 for the architect's L26 text and the milestone review;
- STATUS's earlier item for ci-cd: no workflow sets `NOTESTEAD_CHARACTERISATION_TESTS`, so AC37 has never run on CI.

## Addendum: CC-CHAR (QA, 2026-12-16): M2-AC37 stays Pi-only; the CI-T-03 ruling revised
- The user decided on 2026-12-16 that the `@characterisation` specs run in the scheduled nightly. **M2-AC37 (`S1-37-*`) is the exception, and it does not run on CI** (`docs/test-plans/CC-CHAR.md` D1):
  - no CI budget fits a campaign (38 to 90 min against CI-T-03's 25 min);
  - a CI-sized subset of one to three attempts cannot measure a rate. The Pi rate was 8 of 25, and CI's headless cycle would need its own calibration.
  - The orchestrator reports this narrowing to the user. A CI campaign job with its own budget remains possible as a new story (CC-CHAR D1).
- **D9 and A5 are superseded as follows:**
  - the five S1-37 tests now also carry `@pi-campaign`, and `playwright.config.ts` excludes that tag whenever `CI` is set (CC-CHAR D3);
  - the Pi commands above are unchanged (`NOTESTEAD_CHARACTERISATION_TESTS=1 … --grep S1-37-<variant>`).
- **The CI-T-03 ruling is revised and not loosened** (CC-CHAR D4):
  - E2 now requires `@pi-campaign`;
  - E3 also checks the config with `CI` set and every opt-in variable at `1`;
  - E4 no longer forbids `NOTESTEAD_CHARACTERISATION_TESTS`, because the nightly sets it for H-SWU-01 and FL1-C01. It now forbids naming the tag, `--grep-invert`/`grepInvert`, another Playwright config, and setting or unsetting `CI`.
  - The 25-minute bound for every CI-run spec is unchanged. CI-T-03b holds 19 negative controls.
- The open item "no workflow sets `NOTESTEAD_CHARACTERISATION_TESTS`, so AC37 has never run on CI" is closed: AC37 is not run on CI by decision. The sign-off row "x64 (CI): not planned" stands.
