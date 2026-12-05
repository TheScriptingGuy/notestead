# Test plan: FLAKE-1 Repeat first-attempt failures of M2-AC16-03 and M2-AC15-01

- **Origin:** M2-S7 RU-18 (`docs/test-plans/M2-S7.md`, planner check of the proof run). Strategy §6: a test that is flaky twice in a week is a bug with a root cause and an owner.
- **Owner:** QA (planner: analysis and rulings; executor: the work orders). The senior engineer only if a product cause is found (none so far: see the findings).
- **Branch:** `feat/FLAKE-1-sqlite-attempt1`, cut from `main` at `1c02ae4` (M2-S7 merged as `ece1134`).
- **Planner:** QA specialist (Opus), 2026-12-05.

## Scope
Four first-attempt failures, each passing on the retry or a rerun:

| ID | Test | Where | Run, attempt | Evidence |
|---|---|---|---|---|
| **F-a** | M2-AC16-03 (M2-S5 bundle upgrade, the worker changes) | Pi arm64, M2-S7 Part D full run | local, 2026-12-03, attempt 1 (rerun passed) | `test-results/verify/m2-s7/partd/e2e-full.log`; `test-results/verify/m2-s7/prev-output/firefox-1796298802/m2-s5-upgrade-M2-S5-bundle-1313e--changes-the-service-worker-chromium/` (`web-sqlite-up.json`, `browser-console-up.log`, `trace-up.zip`) |
| **F-b** | M2-AC16-03 | CI `ubuntu-26.04-arm` | e2e 47067901271 (M2-S7 proof run, `a52189e`), attempt 1 (retry passed) | `~/joplin-web-app-work/ci-evidence/47067901271/test-results-e2e-ubuntu-26.04-arm/test-results/e2e/output/m2-s5-upgrade-…-chromium/` (`error-context.md`, `browser-console-up.log`, `trace-up.zip`); job log `ubuntu-26.04-arm-job-144119590118.log:1336-1404` |
| **F-c** | M2-AC15-01 (M2-S5 offline reload) | CI `ubuntu-26.04` x64 | e2e 47067901271, attempt 1 (retry passed) | `…/47067901271/test-results-e2e-ubuntu-26.04/test-results/e2e/output/m2-s5-offline-…-chromium/` (`web-sqlite-off.json`, `browser-console-off.log`, `trace-off.zip`) |
| **F-d** | M2-AC15-01 | CI `ubuntu-26.04-arm` | e2e 47020085200 (DNS-2 M3, `main`), attempt 1 (retry passed) | `~/joplin-web-app-work/ci-evidence/47020085200/test-results-e2e-ubuntu-26.04-arm/test-results/e2e/output/m2-s5-offline-…-chromium/`; job log `ubuntu-26.04-arm-job-143959430831.log:1039-1110` |

**The premise "each failed on attempt 1 with a browser SQLite failure" holds for two of the four only.** Each test failed twice in a week, but each of its two failures has a different cause.

## Findings (planner, from the existing evidence)
### F-a: an L20 occurrence (qualifying), the test itself passed
- The test body passed; the test failed only at teardown, on WS-1: `SQLite step: rc 10, SELECT notes (console line 319)` (`fixtures.ts:402`).
- `web-sqlite-up.json`: `rc 10` (`SQLITE_IOERR`) on a **read**, the shared-notes `SELECT … JOIN folders … is_shared = 1`, **main** database, `startupFailed: false`, `qualifies: true`. The console line is at 11:25:58, in the bundle-A phase, about 1.5 minutes before the upgrade's reload (11:27:36). No `OPFS syncer … async error` line.
- That is ARCHITECTURE L20's "unproven trigger" in the form of occurrence 4 (M2-S3: `rc -1` on a `SELECT` of the shared folders): a failed read, no data changed. It meets every qualifying condition of the L20 tie (an `rc 10` line, a WS-1-only failure, `web-sqlite.json` attached, nothing else failing).
- **No harness cause is indicated.** The failing statement is upstream's own read during sync, in the phase before any harness action on the worker. The measured rate without the harness (worklog §11: 2.6 % of app starts on the Pi) covers it: the full local run starts the app about 25 times.
- **Verdict: L20 occurrence.** Under the L20 tie it is recorded, not re-run to green (the Part D record already shows it as a failure). One occurrence in that run, so no HARD STOP.

### F-b: not SQLite; upstream's late worker self-reload left the tab loading (L22), after the test's L22 handling had finished
- The failure is the step "the local profile opens" (`upgrade.spec.ts:138`): the Sidebar button never appeared in 180 s; the page snapshot is the `Loading…` progress bar. No SQLite failure line in that attempt (only the spellfix1 line, which never qualifies), and no `web-sqlite-up.json`.
- The console (`browser-console-up.log`, CI arm64): the bundle-B2 page **started the app and synced** (`Synchronizer: Operations completed` at 09:16:14.318, the revision service started at .426), and then **at 09:16:14.853 logged `Reloading page to make use of updated COOP/COEP Service Worker.`**, registered at .908, and logged nothing more until the 180 s timeout. That is L22's stuck tab exactly ("the page that started the reload has opened the profile and keeps syncing; one manual reload completes it").
- **Why the test did not handle it.** The B2 path's step "the worker was updated" (`upgrade.spec.ts:106-135`) classifies the update right after the load (`classifySelfReload`). Its outcomes `committed` and `updated-at-navigation` end the wait at once; only the `race` outcome does L22's user reload. Here the update had already been taken at the navigation (the step passed, so the outcome was `committed` or `updated-at-navigation`, and the updated-worker line count was then 0). Upstream's page script then fired `updatefound` **about 4.7 s after the load**, after the classification, and reloaded. That reload is the L22 race, but it happened outside the window the test watches.
- **Verdict: a harness (test design) cause, on upstream's known L22 behaviour.** Not an L20 occurrence, not a product defect of ours. The user-facing behaviour is already documented (L22, upstream draft U21). The test must treat a late self-reload as the same L22 race: wait for it through the whole "local profile opens" step and apply the one documented user reload. The fix is WO-F1. It is not a weakening: L22's handling is already accepted for the early race (M2-S5 RU-13, RU-17, RU-24), the "at most one updated-worker reload line" rule extends to the whole test, and the data assertions stay unchanged.

### F-c: an L20 occurrence on x64 (qualifying), the test itself passed
- The test failed only at teardown on WS-1: `SQLite step: rc 10, INSERT logs (console line 433)` (`web-sqlite-off.json`: **log** database, `startupFailed: false`, `qualifies: true`).
- L20's mildest form ("a log line is lost; nothing else happens"). The L20 scan of that run counted it (1 qualifying occurrence on x64; M2-S7 Results part 4, row 6).
- **Verdict: L20 occurrence, on x64.** ARCHITECTURE L20 says "x64 is not measured yet, and nothing so far shows the defect is specific to arm64"; this is an x64 occurrence in CI (counted, never blocking, per the tie). It is evidence for the architect (Q2 below), not a test change.

### F-d: not SQLite; the document `/` was never put in the worker's cache on that first visit
- The failure is `waitForCacheFilled` (`offline.spec.ts:33`): after 60 s, Cache Storage `v1` still lacked `/`, while the page **was controlled** (the `swController` poll on line 40 passed before it). No SQLite line qualifies.
- The console shows **one** self-reload (`Reloading page to make use of updated COOP/COEP Service Worker.` at 03:06:57.995, registered at .047 s later) and **no** `Reloading page to make use of COOP/COEP Service Worker.` (the "not controlling" reload). On a normal first visit both appear (F-a's console, lines 1 to 5, shows the two). Upstream's worker caches `/` only from a navigation it serves (`serviceWorker.ts:145-164`).
- **Hypothesis H-d (upstream race, not proven):** on the reloaded page the new worker was not yet `active` when the page script ran, so the "not controlling" reload did not happen (`serviceWorker.ts:281-286` checks `registration.active && !controller`). The worker then activated and took the page by `clients.claim()` (`:44`). The page became controlled without a navigation through the worker, so `/` was never fetched by it and never cached. An offline reload in that state would find no cached `/`. On arm64 the install is slower, which would make the race likelier there.
- **If H-d holds, the test is right to fail:** M2-AC15-01 is "after an online load, an offline reload opens the app", and on such a first visit a user's offline reload would fail too. It would then be an upstream first-visit gap (a limitation for the architect and an upstream candidate), not a harness bug. An extra online reload in the test before going offline would hide it, so it is **not** an acceptable fix without the architect's ruling.
- **Verdict: open, characterise first (WO-F2).** Not L20.

## Planner decisions
- **D1.** F-a and F-c are recorded as L20 occurrences under the tie (ARCHITECTURE L20, test-run policy). No test change; they stay visible as failures (F-a) and flaky (F-c). The orchestrator adds them to the L20 count in STATUS (story M2-S7: 2, one per architecture).
- **D2.** F-b is fixed in the test (WO-F1): a late `updatefound` self-reload after the classification is the same L22 race.
- **D3.** F-d is characterised before any change (WO-F2): confirm or refute H-d from the trace, and measure the rate on the Pi with a gated characterisation spec. Then the planner rules, and the architect if H-d holds.
- **D4.** No product change is indicated by any of the four. The senior engineer is not involved unless WO-F2 shows one.

## Tests and work items
| ID | What | Layer | Negative control | Owner |
|---|---|---|---|---|
| **FL1-U01** | `classifySelfReload` (or a new pure function next to it in `swTimeline.ts`) reports a **late** self-reload: an updated-worker line after the classification time, then no main-frame navigation committed and no `GET /` within the window → `late-race`; with a committed navigation and `GET /` after the line → `late-committed` | unit (`tests/unit/harness/swTimeline.test.ts`) | the F-b timeline (synthetic, modelled on its console times: load at 0, sync done at +4.2 s, line at +4.7 s, nothing after) must give `late-race`; a timeline without a late line keeps today's outcome (every existing case unchanged) | QA executor, WO-F1 |
| **FL1-E01** | M2-AC16-03's step "the local profile opens" watches for a late updated-worker line from `consoleMark` until the Sidebar shows; on `late-race` it applies `userReload` once and asserts it commits, annotates `late-L22`; "at most one updated-worker reload line" is checked over the whole test, not only the classification window | E2E (`tests/e2e/m2-s5/upgrade.spec.ts`) | a second updated-worker line still fails; a user reload that does not commit still fails; the data step is unchanged | QA executor, WO-F1 |
| **FL1-C01** | first-visit characterisation: N fresh contexts on a test `web`, each records the reload lines, the controller, whether `/` is in Cache Storage `v1` once the app is up, and whether the `/` document request was served by the worker | E2E `@characterisation` (`tests/e2e/harness/first-visit-cache.spec.ts`, run only with `NOTESTEAD_CHARACTERISATION_TESTS=1`) | a visit with both reload lines must have `/` cached (the control); the spec asserts nothing about the rate, it records it | QA executor, WO-F2 |

## Questions
- **Q1 (planner, after WO-F2):** does H-d hold, and at what rate on the Pi?
- **Q2 (architect, not blocking):** (a) L20's "x64 is not measured yet" is now out of date: CI x64 counted an occurrence (F-c, run 47067901271, `INSERT logs` rc 10). (b) If WO-F2 confirms H-d: a limitation ("right after the first visit, going offline may not work until the app was loaded once more online") and an upstream candidate (the worker should cache the document it takes by `clients.claim()`, or the page should reload when the worker activates) — and whether M2-AC15-01 is reworded or the test keeps failing on the race.

## Out of scope
- The L20 root cause in sqlite-wasm's VFS (U14, upstream).
- L22 itself (U21, upstream).
- Firefox (M2-S7, ADR-0007 A6).

## Disputes
(none)
