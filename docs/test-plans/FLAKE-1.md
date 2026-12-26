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
| **FL1-U02** | `classifyFirstVisitCache` (pure, `swTimeline.ts`): from the main-frame documents of the online phase (`fromServiceWorker` per document, in order), the CDP timeline (`frameStartedLoading`, `workerVersionUpdated`), whether the page is controlled and whether `/` is in `v1`, it returns `first-visit-claim` (H-d's full signature), `worker-served`, or `other` (strict) | unit | the F-d timeline gives `first-visit-claim`; `N W` and `N N W` give `worker-served`; `N N` with the activation **before** the last navigation started, or with no activation event, gives `other` (H-d refuted or unproven) | QA executor, WO-F2b/c (ruling R1) |
| **FL1-E02** | M2-AC15-01 records the `off` context's CDP timeline from before its first navigation; when the cache-fill poll fails, the failure message and an annotation `first-visit` carry `classifyFirstVisitCache`'s outcome and parts; on a pass the annotation records `worker-served` | E2E (`tests/e2e/m2-s5/offline.spec.ts`, diagnostic only) | sensitivity S2: the poll forced to wait for a path never cached → the test fails, and the message carries `worker-served` or `other`, never `first-visit-claim` | QA executor, WO-F2c (ruling R1) |
| **FL1-C01** | first-visit characterisation: N fresh contexts on a test `web`, each records the reload lines, the controller, whether `/` is in Cache Storage `v1` once the app is up, and whether the `/` document request was served by the worker | E2E `@characterisation` (`tests/e2e/harness/first-visit-cache.spec.ts`, run only with `NOTESTEAD_CHARACTERISATION_TESTS=1`) | a visit with both reload lines must have `/` cached (the control); the spec asserts nothing about the rate, it records it | QA executor, WO-F2 |

## Questions
- **Q1 (planner, after WO-F2):** does H-d hold, and at what rate on the Pi? **Answered: ruling R1 (2026-12-06).**
- **Q2 (architect, not blocking; framed in ruling R3):** (a) **Answered: L20 updated (`ab6e1a8`).** L20's "x64 is not measured yet" is now out of date: CI x64 counted an occurrence (F-c, run 47067901271, `INSERT logs` rc 10). (b) **Answered: L25 (ARCHITECTURE §9), O10 open for the user.** If WO-F2 confirms H-d: a limitation ("right after the first visit, going offline may not work until the app was loaded once more online") and an upstream candidate (the worker should cache the document it takes by `clients.claim()`, or the page should reload when the worker activates) — and whether M2-AC15-01 is reworded or the test keeps failing on the race.

## Out of scope
- The L20 root cause in sqlite-wasm's VFS (U14, upstream).
- L22 itself (U21, upstream).
- Firefox (M2-S7, ADR-0007 A6).

## Disputes
(none)

## Results (QA executor, Pi arm64, 2026-12-06)

Environment: `NOTESTEAD_WEB_ARTIFACT` = CI artifact 44916780204 (web-bundle-v3.7.21), `NOTESTEAD_KEEP_IMAGE=1`, 1 Playwright worker, Playwright 1.61.1 / chromium-1228. Logs are under `test-results/verify/flake-1/` (git-ignored).

### WO-F1b (F-b, late self-reload)
| Item | Command | Result | Log |
|---|---|---|---|
| Unit | `corepack yarn jest tests/unit/harness/swTimeline.test.ts` | 24 passed (all `classifySelfReload` cases unchanged) | console |
| M2-AC16-01 + -03, run 1 | `playwright test tests/e2e/m2-s5/upgrade.spec.ts` | 2 passed, 1032 s; -03 annotation `self-reload`: C committed in 18303 ms (1 updated-worker line, 0 not-controlling lines); no `late-L22` | `f1/ac16.run1.log`, `f1/run1-junit.xml` |
| M2-AC16-01 + -03, run 2 | same | 2 passed, 779 s; `self-reload`: C committed in 17593 ms; no `late-L22` | `f1/ac16.run2.log`, `f1/run2-junit.xml` |
| Negative control S1 (temporary, reverted, never committed): `classifyLateSelfReload` forced to `late-twice` and the late line forced | `playwright test tests/e2e/m2-s5/upgrade.spec.ts -g M2-AC16-03` | FAILED as intended, 333 s: `Error: the late self-reload: late-twice, SENSITIVITY S1: forced` at `upgrade.spec.ts:151` (`expect(['late-race','late-committed']).toContain(late.outcome)`), step "the local profile opens ..." | `f1/S1b.log`, `f1/S1b-out/` |
| Note on S1 | an earlier S1 attempt (`f1/S1.log`) hit the 90 m timeout (exit 124) with no test output and left a stack; it was cleaned up and S1 re-run per test (`S1b`), which gave the failure above | | `f1/S1.log` |

No late race occurred locally in the two runs (both took the early "committed" path), as the work order expected; the unit tests are the proof of the late-race decision. After the control both files were restored with `git checkout`; `git diff` is clean and `grep SENSITIVITY` finds nothing. No SQLite failure was seen in any of these runs.

### WO-F2 (F-d characterisation)
**Trace reading** (`trace-off.zip` of the failed attempt, CI arm64 run 47020085200, unzipped under `~/joplin-web-app-work/spikes/FLAKE-1/fd-trace/`; times relative to the first main-frame request):
- Main-frame document requests: exactly two. `GET /` at 0 ms (network, `Sec-Fetch-Dest: document`, remote address present) and `GET /` at +123 ms (`Sec-Fetch-Mode: navigate`, **remote address present, no worker-served twin**). Console: `registered` 03:06:57.993, `Reloading page to make use of updated COOP/COEP Service Worker.` .995 (the 2nd navigation, ~120 ms later), `registered` .047. There is no `Reloading page to make use of COOP/COEP Service Worker.` line and no third navigation.
- Worker-served requests: every sub-resource of the reloaded page (`/environment.js` +138 ms, `/serviceWorker.bundle.js` +149 ms, `/index.css` +158 ms, `/app.bundle.js` +158 ms) has a worker-served twin (response without remote address) paired with the worker's own network `fetch` (+143 to +164 ms). The document `/` at +123 ms has no such twin: **it was not served by the worker**, while requests 15 to 35 ms later were. The worker took the page between the document request and the first sub-resource.
- Controller: the first and only `swController` evaluation in the trace returned `http://127.0.0.1:42733/serviceWorker.bundle.js` (at 48.9 s, i.e. controlled by then; the trace cannot place the moment more finely than "between +123 ms and 48.9 s", the sub-resource twins place it at about +138 ms).
- Cache Storage `v1`: 61 `swCacheKeys` evaluations (48.9 s to the 60 s timeout), each listing 22 keys, all assets; `/` is never present.
- Worker version states: not in this trace (the trace is of the page, not of the worker's lifecycle).
- Comparison: the retry passed, so the artifact holds no trace of it; the x64 job of this run passed and kept no trace either. F-a's console (plan lines 1 to 5) is the only normal first visit in the evidence.

**H-d verdict: consistent with the trace, not proven.** The 2nd document was fetched from the network while the page's sub-resources were served by the worker 15 to 35 ms later, i.e. the worker activated and claimed the page after the navigation started, so the page was controlled without any navigation the worker served, and `/` was never put in `v1`. That is the race H-d describes. What the trace cannot show is the order inside the worker (activate vs. `clients.claim()`), so the cause stays a hypothesis.

**FL1-C01** (`tests/e2e/harness/first-visit-cache.spec.ts`, `@characterisation`): `NOTESTEAD_CHARACTERISATION_TESTS=1 corepack yarn playwright test tests/e2e/harness/first-visit-cache.spec.ts`: passed, 959 s (test 13.5 m), log `f2/first-visit.log`, rows `f2/first-visit-cache.json`.
| Count over 30 fresh first visits | n |
|---|---|
| both reload lines (updated + not-controlling) | 9 |
| only the updated line | 21 |
| neither line | 0 |
| page controlled | 30 |
| `/` in Cache Storage `v1` within 30 s | **30** |
| `/` not cached | **0** |
| not cached and controlled / not cached with only the updated line | 0 / 0 |
| browser SQLite failure | 0 |
| main-frame documents, `N` = network, `W` = worker | 21 x `N W`, 9 x `N N W` |

On the Pi the F-d state was **not reproduced in 30 visits (0/30)**. In every visit the last main-frame document was served by the worker (`W`) and `/` was cached; "only the updated line" is the normal case (21/30), so its absence of the second line does not by itself mean a failure. The F-d visit differs in exactly the way H-d says: its second document was `N`, not `W`. The control (both lines imply `/` cached) held. The result gives an upper bound of about 10 % (rule of three, 3/30) for the rate on the Pi; it does not measure CI arm64's rate.

### Questions for the planner (Q1)
1. Does 0/30 on the Pi, with the trace pattern `N N` (2nd document not worker-served) in F-d against `N W`/`N N W` in all 30 Pi visits, settle Q1 as "H-d consistent, rate on the Pi below about 10 %, CI-specific timing", or is a larger N or a CI-run characterisation (the same spec on the `ubuntu-26.04-arm` runner, scheduled) wanted?
2. Q2b (architect): the F-d first visit is a user-visible first-visit gap only if it can occur for users; the spec shows it did not on the Pi in 30. Whether M2-AC15-01 is reworded stays open; nothing in `offline.spec.ts` was touched.

## Planner rulings on WO-F1b and WO-F2 (2026-12-06)
Checked against the work orders and the evidence in place: WO-F1b (`61848a6`, `a89b86d`, the two Pi runs, sensitivity S1b), WO-F2 (`f22b8f0`, the F-d trace reading, FL1-C01's 30 rows), and the first `main` e2e run after the M2-S7 merge (47513283579, read in place under `~/joplin-web-app-work/ci-evidence/47513283579/`).

### New evidence: F-e, a third F-b occurrence (CI arm64, on `main`, without the fix)
- **Where:** e2e 47513283579 on `main` after the M2-S7 merge (so **without** `a89b86d`), `ubuntu-26.04-arm`, M2-AC16-03 attempt 1; the retry passed (JUnit: 60 tests, 0 failures, M2-AC16-03 367.9 s). Output: `…/47513283579/test-results-e2e-ubuntu-26.04-arm/test-results/e2e/output/m2-s5-upgrade-M2-S5-bundle-1313e--changes-the-service-worker-chromium/` (`error-context.md`, `browser-console-up.log`, `trace-up.zip`).
- **Signature, identical to F-b:** the Sidebar button never showed in 180 s (`upgrade.spec.ts:165`, the page is `Loading…`). The B2 page registered the worker at 11:53:49.869, synced (`Synchronizer: Operations completed` 11:53:54.668), started the revision service (.830), then logged `Reloading page to make use of updated COOP/COEP Service Worker.` at **11:53:55.203 (+5.3 s)**, registered at .282, and logged nothing more. No SQLite line.
- **Reading:** the late L22 self-reload happened on CI arm64 in 47067901271 (F-b) and in 47513283579 (F-e), and on neither of the two Pi runs. It confirms D2 and WO-F1b's design; it is not an L20 occurrence. The CI proof of the fix is the first `main` run that contains `a89b86d` (R2).
- In the same run: Chromium 60 of 60 on both runners at the end, no other first-attempt failure visible in the artifacts; the M2-AC15-01 output directory is absent on both runners (passed at the first attempt).

### R1. Q1: H-d is the working explanation; the Pi rate is below about 10 %; no larger N and no CI characterisation run now; M2-AC15-01 gets a diagnostic, not a fix
- **WO-F1b accepted.** 24 unit cases green (every `classifySelfReload` case unchanged), M2-AC16-01/-03 green twice on the Pi, S1b failed at the new assertion (`upgrade.spec.ts:151`) and was reverted. The two Pi runs took the early `committed` path; the unit tests carry the late branches, as the order said.
- **WO-F2 accepted.** The trace reading is careful and stops where the evidence stops: two network-served documents, sub-resources worker-served 15 to 35 ms after the second, a controlled page, `/` absent in all 61 polls, one reload line. FL1-C01: 30 of 30 controlled, `/` cached and the last document worker-served (`N W` 21, `N N W` 9), the control held, no SQLite failure.
- **Ruling on Q1.** H-d is **consistent with the only failing trace and with every Pi visit, not proven**: the trace shows the page was taken by the worker without a navigation it served (that is the observation), but not the worker's own order of `activate` and `clients.claim()` (that is the hypothesis's mechanism). On the Pi the F-d state occurred in **0 of 30** first visits, an upper bound of about **10 %** (rule of three, 95 %). The record states it that way: "H-d consistent, Pi rate < ~10 %, CI arm64 rate unknown (1 known occurrence: 47020085200)".
- **No larger N on the Pi.** It cannot measure what matters: the failure is a timing race seen on CI arm64, and the Pi's timing did not produce it. 100 visits would cost about 50 minutes of the Pi for an upper bound of 3 % on the wrong machine.
- **No CI characterisation run is requested now.** Running FL1-C01 on `ubuntu-26.04-arm` would need a push of this feature branch and a `workflow_dispatch`, both of which need the user's explicit approval; the architect's decision (R3) does not need the rate, only whether a user can hit the state, and the F-d trace already shows a real Chromium reaching it. If the architect wants a CI rate before wording a limitation, that is a **separate request to the orchestrator** (push `feat/FLAKE-1-sqlite-attempt1`, dispatch `e2e.yml` with the characterisation tests on, user approval for each), not part of this story's gate.
- **Instead, make every future CI occurrence prove or refute H-d** (FL1-U02, FL1-E02; WO-F2b, WO-F2c). M2-AC15-01 runs twice per CI run (both runners); the CDP timeline it will record has what the F-d trace lacked: the worker version's `activated` time against the last document's navigation. A failure classified `first-visit-claim` is H-d proven; one classified `other` refutes it and reopens F-d.
- **M2-AC15-01 keeps failing on the race until the architect rules.** That is correct under the criterion as worded ("after an online load, an offline reload opens the app"): a user's offline reload in that state would fail too. An extra online reload, a longer poll, a retry loop or dropping `/` from the wanted paths would hide the case and **is not allowed**. A failure classified `first-visit-claim` is recorded in STATUS under FLAKE-1 (count, run, runner), visible, never re-run to get green. *(Superseded 2026-12-06 by the architect's ruling on R3: what counts, and when it stops a run, is the L25 tie, ARCHITECTURE §9, L25.)*

### R2. F-b and F-e: fixed in the test; CI proof after the merge
- The fix is `a89b86d`; the evidence it needs on CI is the late race itself, which so far happened only on CI arm64. **No feature-branch push is requested.** The proof is the first `main` e2e run that contains this branch (as RU-19 was proven): M2-AC16-03 on `ubuntu-26.04-arm` passes at the **first attempt**; if its annotations carry `late-L22`, the user's reload committed. QA records it in this plan. If that run shows M2-AC16-03 failing at the first attempt with the F-b signature (Sidebar timeout after a late updated-worker line), FLAKE-1 reopens.
- **Optional, needs the user's approval (not requested by the planner):** a pre-merge proof push of this branch and a `workflow_dispatch` of `e2e.yml`. Only if the orchestrator or the lead wants the CI evidence before the merge.

### R3. Q2 for the architect (docs only, not blocking FLAKE-1's merge)
- **Q2a (L20, unchanged from the plan):** "x64 is not measured yet" is out of date: F-c is a qualifying L20 occurrence on CI x64 (47067901271, `INSERT logs` rc 10).
- **Q2b (F-d):** the observation is proven by the trace, the mechanism (H-d) is not yet; the Pi does not reproduce it (0/30), CI arm64 did once. The architect decides, now or when FL1-E02 classifies an occurrence:
  1. **(planner's recommendation) A limitation and an upstream candidate, the criterion unchanged.** A new L entry: "on a first visit, the page can be taken by the service worker without a navigation it served; `/` is then not cached, and an offline reload fails until the app has been loaded once more online"; an upstream candidate (the worker caches `/` when it claims a client, or the page reloads on `controllerchange` when its document was not worker-served); a tie like L20's: a failure FL1-E02 classifies `first-visit-claim` is counted and visible, never blocking, never re-run to green.
  2. **Reword M2-AC15-01** to "after the app was loaded online **in a page the worker served**", with the test doing one extra online reload only when FL1-E02 classifies `first-visit-claim` (and annotating it). The planner advises against it unless option 1's limitation is also written: it moves a user-visible gap out of the test's sight.
  3. **A product mitigation** (our own overlay that caches `/` on activation) is a `patches/` or senior-engineer story with its own ADR question; out of FLAKE-1.
- When the architect has ruled, the planner updates FL1-E02's handling (any change to `offline.spec.ts` beyond the diagnostic waits for that ruling).
- **Ruled (architect, 2026-12-06, `ab6e1a8`, `6740084`):** Q2a: L20 updated for x64. Q2b: option 1, L25 with its test-run tie, upstream candidate U25, ADR-0001 amendment; M2-AC15-01's wording unchanged; O10 is open for the user. What counts, and the HARD STOPs, are the L25 tie (ARCHITECTURE §9, L25); see "FL1-E02 handling under L25" below.

### FL1-E02 handling under L25 (planner, 2026-12-06)
- **A qualifying `first-visit-claim` failure is an L25 occurrence.** Qualifying as the tie words it: M2-AC15-01 fails at its cache-fill poll, the message and the `first-visit` annotation carry `first-visit-claim`, and nothing else fails in that test (a qualifying L20 failure is counted separately under L20). `worker-served`, `other`, or a failure elsewhere in the test are ordinary failures and go to the planner.
- **Record per occurrence:** the run ID, the runner (or `Pi`), the attempt, and the annotation's parts (last document, activation time relative to its navigation, controller, `/` cached). It stays visible as red or flaky and is **never re-run to get green**.
- **F-d counts as occurrence 1** (CI `ubuntu-26.04-arm`, run 47020085200, attempt 1), unclassified because the diagnostic did not exist yet.
- **A Pi occurrence is reported to the architect at once, and its trace is kept** (the whole M2-AC15-01 output directory, under `test-results/verify/<story>/`, not cleaned up). A second Pi occurrence before the next milestone review, or `first-visit-claim` on both attempts on one runner in one CI run, is a HARD STOP (L25 tie).
- **`offline.spec.ts` needs no further change because of this ruling.** The diagnostic of WO-F2c is what the tie reads; the bans of R1 stay (no extra online reload, no longer or repeated poll, no dropped path). **M2-AC15-02 is not affected.**

### R4. The S1 hang (90 minutes, no output)
A hang without output is a harness bug until shown otherwise (strategy §6), even in a temporary sensitivity run. WO-F3 item 2: the executor reads `f1/S1.log` (and any `stack/` or podman leftovers it noted when cleaning up) and records where it stopped (globalSetup, the stack start, the image build, the browser launch, the test body). If the cause is found and is in `tests/**`, it is a FLAKE-1 finding with a fix work order; if not, it is recorded as an open observation, and any hang of the same kind in the RU-16 run or later is a HARD STOP.

### What the next agents do
- **QA executor:** WO-F2b, WO-F2c, WO-F3 in `docs/test-plans/FLAKE-1-work-orders.md` (updated today).
- **Architect:** Q2a and Q2b (R3); docs only; dispatched when the orchestrator chooses (one agent at a time); it does not block the merge.
- **Orchestrator:** record F-e and the counts in STATUS (FLAKE-1: F-b/F-e late L22 on CI arm64 x2; F-d first-visit 1; L20 F-a, F-c); no user approval is needed for R1 or R2 as ruled.

## Results part 2 (QA executor, Pi arm64, 2026-12-06): WO-F2b, WO-F2c, WO-F3
Environment as part 1. Logs under `test-results/verify/flake-1/` (git-ignored). Commits: `a2be9be` (RED), `ff975f7` (classifier, seam, FL1-C01), `90ccfa3` (M2-AC15-01 diagnostic).

### WO-F2b RED (FL1-U02)
`corepack yarn jest tests/unit/harness/swTimeline.test.ts`: 7 new cases failed with `ReferenceError: classifyFirstVisitCache is not defined`, the 24 existing cases passed (`f2b/red.log`). Note: the RED commit did not add the import to the test file's import line (the failure is the missing export either way); the import was added in the GREEN commit, which changed no assertion.

### WO-F2c GREEN
- Unit: 32 cases pass (24 old unchanged, fl1-u02-1..8; the 8th covers the helper `firstVisitDocuments`, which pairs each main-frame response with the earliest requested-navigation or started-loading event before its commit, from the end when counts differ).
- The seam: `startUnlocked(fx, label, { recordFirstVisit: true })` (default off; only M2-AC15-01 passes it) calls `watchDocuments` (it was NOT active on that context before) and `recordSwTimeline` between `appContexts.open` and `openUnlockedWebApp`, and returns the recorder as `Started.sw`.
- `offline.spec.ts` change: the cache-fill poll in `waitForCacheFilled` is wrapped; on failure the same error is rethrown with ` | first-visit: <outcome> (<parts>)` appended and a `first-visit` annotation is recorded; on success the annotation is recorded after the online step. Nothing else changed; M2-AC15-02 is untouched (it has no recorder, so the catch rethrows nothing different).
- **FL1-C01 rerun** (`f2c/first-visit.log`, `f2c/first-visit-cache.json`, 957 s, passed): 30 visits; both lines 6, only the updated line 24, neither 0; controlled 30; `/` cached 30; not cached 0; `firstVisit`: `worker-served` 30, `first-visit-claim` 0, `other` 0; SQLite failures 0. The recorder did not change the 30/30 picture. The new control (no cached visit classified `first-visit-claim`) held.
- **M2-AC15-01/-02** (`f2c/ac15.run1.log`, `ac15.run2.log`): both runs 2 passed (557 s, 552 s). Annotation of run 2: `worker-served (documents N W; controller set; / cached)` (`f2c/run2-junit.xml`). Run 1's annotation was not captured (the next run overwrote the JUnit file; my copy step was missing). To close the gap a third run of M2-AC15-01 alone (`f2c/ac15.run3-01only.log`, 439 s) passed: `worker-served (documents N N W; controller set; / cached)` (`f2c/run3-junit.xml`).
- **Negative control S2** (temporary, reverted, never committed; `f2c/S2.log`, `f2c/S2-out/`, `f2c/S2-junit.xml`): the poll wanted an extra `'/__flake1_s2__'`. M2-AC15-01 failed after 248 s at the cache-fill poll, `Error: Cache Storage v1 holds every cacheable path of the online load ... Timeout 60000ms exceeded while waiting on the predicate | first-visit: worker-served (documents N W; controller set; / cached)`, never `first-visit-claim`. `git checkout` restored the file; `grep -r __flake1_s2__ tests` finds nothing, tree clean.

### WO-F3
1. **F-c trace comparison** (`fc-trace/`, CI x64 47067901271, unzipped under `~/joplin-web-app-work/spikes/FLAKE-1/fc-trace/`): main-frame documents `GET /` at 0 ms (network, remote address 127.0.0.1) and `GET /` at +90 ms with **no remote address** (worker-served), with the worker's own `fetch` of `/` at +99 ms; sub-resources at +115 to +129 ms worker-served: pattern `N W`. Console: one `Reloading page to make use of updated COOP/COEP Service Worker.` line (the not-controlling line absent), `registered` before and 36 ms after; `/` is in `v1` (the test body passed its cache-fill assertions). It matches the expected normal pattern and the F-d contrast is exactly as H-d says: F-d's second document had a remote address (`N N`), F-c's did not (`N W`). No finding beyond that.
2. **The S1 hang** (`f1/S1.log`, the stale stack `stale-stack/1796579885`): the log holds only the two globalSetup banner lines, then `# duration 5400 s; exit 124`. There is no `Running N tests` line. The stack's logs show the four image builds finished (`build-web` 12:51:21, headless :57, device :59, dns-watch 12:52:01 on 2026-12-05) and **no `compose-01-up-core.log` was ever written** (every other run writes it 20 to 60 s after the last build). So it stopped in globalSetup after the image builds and before/inside the first `podman compose up -d server web` (`upCore`), and no test body ran. Cause: not found in `tests/**` as a logic fault; every wait in that path is bounded (`composeUp` 10 min, `podmanSync` 5 min). The one unbounded shape is `spawnSync(... { timeout })` in `stack.ts` (`podmanSync`, `composeSync`): the timeout sends SIGTERM only, and `spawnSync` does not return while a child that ignores SIGTERM (podman in an uninterruptible state) is still alive, so a stuck host `podman` would hang the node process regardless of the 5-minute bound. That is a hypothesis, not shown. **Open observation for the planner**; a cheap hardening to consider is `killSignal: 'SIGKILL'` on those `spawnSync` calls. No hang of this kind occurred in any run of this record.
3. **RU-16 at head `90ccfa3`**, one job at a time, logs in `f3/`:
| Command | Result | Duration | Log |
|---|---|---|---|
| `corepack yarn test:acceptance` | 327 tests, 327 pass, 0 fail, 0 skipped | 829 s | `f3/acceptance.log` |
| `corepack yarn lint` (eslint, tsc x3) | clean | 90 s | `f3/lint.log` |
| `corepack yarn jest tests/unit/harness tests/integration/harness` | 49 suites, 436 tests pass | 30 s | `f3/jest-harness.log` |
| `corepack yarn check:workflows` | OK | 4 s | `f3/check-workflows.log` |

No SQLite failure, no hang, and no L20 occurrence in any run of this part.

### Per criterion
| Criterion | Status |
|---|---|
| FL1-U02 (classifier) | PASS, 32 unit cases |
| FL1-E02 (M2-AC15-01 diagnostic) | PASS, annotation `worker-served` in runs 2 and 3; S2 failure carries the classification |
| FL1-C01 (rerun with `firstVisit`) | PASS, 30/30 `worker-served`, 0 claims |
| M2-AC15-01 / -02 | PASS, three runs of -01 and two of -02 |
| RU-16 | PASS |

## main e2e 47813167089 (planner, 2026-12-07): L25 occurrence 2, and F-f reopens FLAKE-1
**Run:** e2e 47813167089 at `90f80cd` (the M2-S10 merge). Evidence read in place under `~/joplin-web-app-work/ci-evidence/47813167089/` (`run.log`, `ubuntu-26.04/` and `ubuntu-26.04-arm/` `test-results/`). The user accepted O10 today, so the L25 tie applies as written (ARCHITECTURE §9, L25).

### L25 occurrence 2 (x64, attempt 1): qualifies under the tie
- **Where it failed:** `M2-AC15-01` (`m2-s5/offline.spec.ts:72`) on `ubuntu-26.04` failed at attempt 1 after 137 s, at its cache-fill poll (`waitForCacheFilled`, `offline.spec.ts:43`, 60 s).
- **The annotation's parts:** `first-visit-claim`: documents `N N`; controller set; `/` not cached; the last document (the 2nd main-frame document) was not served by the worker; version 0 activated 21 ms after that navigation started (`run.log:1678-1707`).
- **Missing from `v1`:** `/` and `/environment.js`.
  - `/environment.js` is new compared with F-d, where it was worker-served.
  - It fits H-d: the worker took the page after the first sub-resource requests too, as the 21 ms activation suggests. It is part of the same poll, so the qualification holds.
- **The rest of the test:** nothing else failed. The run's x64 L20 occurrence is in `M2-AC7b`, another test (`docs/test-plans/M2-S10.md`, "x64 (CI)").
- **The retry passed** (2.0 m). It did not happen on both attempts on one runner, so **no HARD STOP**. Not re-run; it stays visible as flaky.
- **Count: L25 2.** F-d was occurrence 1 (`ubuntu-26.04-arm`, run 47020085200, unclassified); this is occurrence 2 (`ubuntu-26.04`, classified). Pi: 0.
- **For the architect** (the to-do already in STATUS: the "Why" rewrite and marking O10 decided):
  - this is the first occurrence classified by the diagnostic, and the first on x64, so L25 is not arm64-specific;
  - its 21 ms activation after the navigation started fits H-d.

### F-f: the late L22 self-reload landed after the fix's watch had ended (arm64, attempt 1). FLAKE-1 reopens
- **The failure:** `M2-AC16-03` (`m2-s5/upgrade.spec.ts:193`) on `ubuntu-26.04-arm`, attempt 1, 249 s. In `syncWebOnce` (`flows.ts:85`): `Expected: "completed"`, `Received: "no delta request since the press"` after 180 s. The retry passed. The arm64 `l20-scan.json` has 0 occurrences; the only `sqlite3_step()` line is the standing `spellfix1` one.
- **Timeline** from `trace-up.zip` (Playwright's monotonic seconds) and `browser-console-up.log`:
  1. 1165.96: the bundle-B2 navigation;
  2. 1167.91 (12:21:37.196Z): `Starting application`;
  3. 1168.35 to 1168.44: the step "the local profile opens" sees the `Sidebar` and no wizard. The fix's wait, "the Sidebar, or a late updated-worker reload line" (`upgrade.spec.ts:145`), ends on the Sidebar, **with no late line yet**;
  4. the test goes on (opens the folder and a note, back, Sidebar) and presses Synchronise at 1169.34 (about 12:21:38.6Z). A scheduled sync runs from 12:21:38.694 to .892;
  5. **1169.73 (12:21:39.007Z): `Reloading page to make use of updated COOP/COEP Service Worker.`**, 1.8 s after the app start and 1.3 s after the fix's watch ended;
  6. nothing more for the rest of the attempt: no new `Starting application`, no sync. Only `RevisionService: maintenance` every 30 s, from the old document. That is L22's stuck tab: the self-reload never committed, and the page that started it keeps running but syncs no more. The sync probe's presses started nothing.
- **Classification: the F-b/F-e cause** (upstream's late `updatefound` self-reload, L22, upstream candidate U21), **in a place the fix does not watch.** The fix `a89b86d` assumed that a late line comes before the Sidebar shows, as in F-b and F-e, where the page was stuck on `Loading…`. Here the Sidebar showed first. Not L20, L25 or FLAKE-2; not a product defect of ours.
- **R2's reopen trigger** was worded on F-b's symptom ("a Sidebar timeout after a late updated-worker line"). This is another symptom of the same cause, and it shows that the fix's premise does not hold. **So FLAKE-1 reopens** with F-f.
- **Counts:**
  - late L22 self-reload on CI arm64: 3 (F-b, F-e, F-f), the first since the fix;
  - Pi: 0.
- **Direction for the reopened work** (the planner writes the work order when the orchestrator schedules it; it is not part of FLAKE-2):
  - the B2 phase must watch for a late updated-worker line **until the page can no longer self-reload**, not until the Sidebar. Candidate signals:
    - the page's registration has no `installing` or `waiting` worker, and the active worker is B2's, read after the page's own `registered` line;
    - or a guard before each later action in the B2 phase that applies the documented user reload once if a late line appeared;
  - the "at most one updated-worker reload line over the whole test" rule stays;
  - the same order removes the `.catch(() => undefined)` on the wait at `upgrade.spec.ts:148` (M2-S10 CO-1: a wait that may time out is not a wait);
  - the FL1-U01 unit cases gain F-f's timeline (Sidebar at +0.4 s, the line at +1.8 s).

## Reopened plan: F-f (planner, 2026-12-07)
**Branch:** `feat/FLAKE-1-late-reload-watch`, cut from `main` at `790c0ec`. Work orders: `docs/test-plans/FLAKE-1-work-orders.md`, section "Reopened: F-f (2026-12-07)". The lead predicted this gap in `FLAKE-1-r1` (minor on the late-L22 watch: "the watch ends once the Sidebar is visible").

### New evidence: the browser's worker update check comes seconds after the load, and the line follows it within 40 ms
Read in place from the B2 container's access log (`web-extra-aeee57b8-2.log` in each M2-AC16-03 output directory, the `Service-Worker` request header) and `browser-console-up.log`:

| Occurrence | Run | Load (`GET /`, network) | Update check: `GET /serviceWorker.bundle.js` with `Service-Worker: script` (304) | Updated-worker line | Check after the load | Line after the check |
|---|---|---|---|---|---|---|
| F-b | 47067901271 | 09:16:10.011 | 09:16:14.833 | 09:16:14.853 | 4.82 s | 20 ms |
| F-e | 47513283579 | 11:53:49.706 | 11:53:55.166 | 11:53:55.203 | 5.46 s | 37 ms |
| F-f | 47813167089 | 12:21:35.201 | 12:21:39.000 | 12:21:39.007 | 3.80 s | 7 ms |

- In all three, the only earlier fetch of the worker script after the load is the **page's** `<script>` fetch (`Sec-Fetch-Dest: empty`, through the old worker, 200) about 80 to 110 ms after the load. The **browser's** update check for the registration comes seconds later, and upstream's `updatefound` handler (`packages/app-mobile/web/serviceWorker.ts:275-279` at `v3.7.21`) logs the line at once.
- So the late self-reload is not tied to the app's UI state (Sidebar, sync). It is tied to when the browser checks for the update. The delay fits Chromium postponing the navigation's soft update while the old worker is still handling the page's fetches (a hypothesis about Chromium internals, not needed for the fix).
- Until that check has found B2's worker and B2's worker is active, the page **can** still self-reload. After it, with nothing installing or waiting, it **cannot**: the container serves B2's script unchanged for the rest of the test, so a later check finds identical bytes and installs nothing, and upstream's other self-reloads (not-controlling, COEP degrade, `serviceWorker.ts:233-286`) happen only before the page's `COOP/COEP Service Worker registered` line.
- **Gap in the evidence (fixed by WO-FF3):** attempt 1's CDP timeline (`sw-timeline.json`) and annotations are not in the CI artifact. The JSON was attached by body, which the uploaded output directory does not keep, and `junit.xml` holds only the final attempt's annotations. So F-f's early verdict (most likely `updated-at-navigation`, since no line came before the Sidebar) cannot be checked. FU-F1-1 below.

### D5. The chosen signal: "upstream's worker update is over" (registration state), not a guard before each action
The B2 phase watches for a late updated-worker line **until the page can no longer self-reload**. That is when all of the following hold, judged by a new pure function `selfReloadSettled` (FL1-U03) and cross-checked in the page:
1. **(i) The current document registered.** A console line containing `COOP/COEP Service Worker registered` at or after the last main-frame commit (minus `slack`). The not-registered lines contain `Service Worker not registered` and do not match.
2. **(ii) No self-reload pending.** No line starting `Reloading page to` (updated-worker, not-controlling, degrade COEP) at or after the last main-frame commit. *(Superseded by R5, D5′ (ii): judged by console order, not by a time window around the commit.)*
3. **(iii) A version new since the load is active.** A version first seen at or after the load (minus `slack`), with a first status of `new`, `installing` or `installed`, has reached `activated`. A version first reported as `activated` (the old worker reported by `ServiceWorker.enable`, possibly after the load) never counts.
4. **(iv) Nothing else is pending.** Every other version's latest status is `redundant`.
5. **In the page** (`swRegistrationState`, `swState.ts`): `navigator.serviceWorker.controller` is set, and `getRegistration()` has `active.state === 'activated'`, `installing === null` and `waiting === null`.

**Why this signal:**
- **It is the state that ends the cause.** `updatefound` needs a new installing worker. (iii) to (v) say the update has been found and applied, and none can follow. (i) and (ii) say the page script's other reload paths are behind it.
- **It is proven on F-f's timeline** (FL1-U03, synthetic from the table above). At the Sidebar (+2.4 s after the load), (iii) is missing, so the watch goes on. At +3.82 s, (ii) is missing (the line), so the late branch runs. After the user's reload commits and the new document registers, all hold.
- **The page alone cannot tell A's worker from B2's.** Both have the script URL `/serviceWorker.bundle.js`. So the version identity comes from CDP, and the page read is a cross-check.
- **(iii) is worded so that it is immune to a hazard of the early classifier.** `activeVersionBefore` returns `''` when `ServiceWorker.enable`'s initial `activated` event for A arrives after `loadT`. Then any activation counts as "new". See FU-F1-1.

**Why not the per-action guard** (the other candidate):
- F-f's line came at 12:21:39.007, **0.4 s after** the test pressed Synchronise (about 12:21:38.6). It came during an action, not before one. A guard before each action would have passed, and the sync step would still have failed.
- Guards would have to go into shared flows (`syncWebThenHeadless`, `typeIntoNote`, the page objects) and would still leave a window after the last guard.

### D6. The late branch is kept, and its waits decide instead of swallowing
- The late handling of `a89b86d` stays: `classifyLateSelfReload`, `late-committed` or `late-race` with the documented user reload once, `late-twice` fails. It moves into the new watch step, which ends only on (i) to (v), never on the Sidebar.
- After a late reload, the watch waits for the signal again. A second updated-worker line fails at once (`failFast`).
- The rule "at most one updated-worker reload line" is asserted **over the whole test**: after the data step, not at the end of the profile step.
- **Waits that decide.** `.catch(() => undefined)` is removed from the late wait (`upgrade.spec.ts:148`) and from the early wait (`:117`), which has the same shape (M2-S10 CO-1). Each wait now returns when its classifier has a verdict: a commit, or the classification window has elapsed. A timeout is a failure.
- `sw.stop()` goes in a `finally` (lead nit, `FLAKE-1-r1`). The timeline JSONs are written to the output directory and attached by path, so the CI artifact keeps them for every attempt.

### D7. Folded-in QA follow-ups (each RED first, separate commits)
- **FU-S9-1** (`docs/test-plans/M2-S9.md`, Part C §2): when the press has settled, the button is idle and no delta came, `syncProbe` reads the app's sync report. If it has `Last error:`, the probe's message carries it, for example `no delta request since the press; the app's sync report: … Last error: TypeError: Failed to fetch`. Message only: no pass/fail decision changes, and no extra press.
- **FLAKE-2 lead minor** (`FLAKE-2-r1` item 4): `redactToken` in `tests/contract/support/accessRequests.ts` replaces the value of any query parameter whose key, percent-decoded and lower-cased, is `token` (`TOKEN=`, `Token=`, `%74oken=`, `to%6Ben=`). Other keys stay verbatim.
- **S1 hang hardening** (R4, WO-F3 item 2): every `spawnSync` call under `tests/**` that passes `timeout` also passes `killSignal: 'SIGKILL'`. At planning time there are 16 call sites (`tests/stack/stack.ts` 113, 166, 453; `tests/stack/images.ts` 39; `tests/contract/support/{podman,headless,globalSetup,selftest}.ts`; `tests/e2e/support/{fixtures,unoverlaid}.ts`; three integration tests; three acceptance files). A guard test keeps it so. A mechanism test shows on this Node that a SIGTERM-ignoring child keeps `spawnSync` blocked past its timeout under SIGTERM, and not under SIGKILL. That tests the hypothesis's premise; it does not show that the S1 hang had this cause.

### Tests and work items (reopened)
| ID | What | Layer | Negative control | Order |
|---|---|---|---|---|
| **FL1-U01** (extended) | `classifyLateSelfReload` on F-f's timeline: the early classification just before the Sidebar (+2.2 s after the load), the line at +3.82 s (the app start +1.8 s), no commit and no `GET /` → `late-race` | unit | the same with a commit and a `GET /` after the line → `late-committed`; every existing case unchanged | WO-FF1 |
| **FL1-U03** | `selfReloadSettled({ events, lines, loadT })` → `{ settled, parts }` with (i) to (iv) named | unit | F-f at the Sidebar and at the line → not settled; after the user's reload → settled; C and N paths → settled; the enable-time `activated` after the load, another version pending, the old version not redundant, a not-controlling or degrade line after the last commit, or no `registered` line after the last commit → not settled | WO-FF1/FF2 |
| **FL1-U07** | `parseAccessLog` marks the browser's update check (`Service-Worker: script`) as `updateCheck: true`. It is evidence in the parts, never a condition | unit (`accessLog.test.ts` al-05) | without the header, the entry is unchanged (al-01 to al-04 unchanged) | WO-FF1/FF2 |
| **FL1-E01′** | M2-AC16-03 (B2): a new step "the page can no longer self-reload" watches until D5 holds; a late line takes the late branch and is then watched again; `sw-settled` annotation and JSON; whole-test "at most one line"; no `.catch` on a wait | E2E | S-f2: the signal forced false → fails at the new step after 180 s, with the parts in the message | WO-FF3 |
| **FL1-U04** | `syncProbe` names the app's `Last error:` when no delta came and the press has settled | unit (`syncPress.test.ts` press-09 to press-11) | no `Last error:` → today's exact message; not settled or not idle → the report is not read; press-01 to press-08 unchanged | WO-FF4/FF5 |
| **FL1-U05** | `parseAccessRequests` redacts the value of a `token` key in any case or percent-encoding | unit (`accessRequests.test.ts` ar-07, ar-08) | `tokens=`, `x_token=`, `notatoken=`, `%74okens=` stay verbatim; ar-01 to ar-06 unchanged | WO-FF6/FF7 |
| **FL1-U06** | sk-01: no `spawnSync` call in `tests/**` with a `timeout` and without `killSignal: 'SIGKILL'` (TypeScript AST). sk-02: the mechanism, SIGTERM vs SIGKILL on a SIGTERM-ignoring child | unit (`tests/unit/harness/spawnKill.test.ts`) | sensitivity S-f5: one `killSignal` removed → sk-01 names that file and line | WO-FF8/FF9 |
| **FL1-U03′** (R5) | D5′ (ii) by console order: fl1-u03-11 (repeat4, line 53 ms before its commit) and fl1-u03-14 (line stamped after its commit) → settled | unit | fl1-u03-12 (commit without a later `registered`), fl1-u03-13 (degrade order) → not settled; S-f1b: the old time window → -11 and -14 fail | WO-FF3a/FF3b |
| **FL1-U08** (R7) | `watchSelfReload(deps)` on a virtual clock: early settled, F-f stuck tab → `late-race` plus one user reload, `late-committed` with no user reload, the late wait decides at the line + 60 s | unit (`tests/unit/harness/selfReloadWatch.test.ts`) | a second line → fails fast; never settled → timeout with the parts; a user reload that does not commit → fails; S-f6: the user reload call removed → wo-02 fails | WO-FF3c/FF3d |

### Follow-ups recorded, not in this order
- **FU-F1-1 (planner, after WO-FF3):** the early classifier's `updated-at-navigation` (N) may be a false verdict when `ServiceWorker.enable`'s initial `activated` event arrives after `loadT` (then `previousVersionId` is `''`, and A's own activation looks new). WO-FF3 has the executor record, from the Pi's `sw-timeline.json`, when A's first event arrived relative to `loadT`. If it arrives after the load, the planner orders a `classifySelfReload` change with its own unit RED. D5's watch is immune either way.
- **FU-F1-2:** lead minor `FLAKE-1-r1` on `offline.spec.ts` (`firstVisitState` must never throw or replace the original error). It is a diagnostic-only change, eligible under R1, and is left out here to keep this branch to M2-AC16-03 and the harness.
- **FU-F1-3:** `tests/support/redact.ts` (line 216) and `tests/contract/support/podman.ts` (line 28) match `token=` case-insensitively, but not a percent-encoded key. The central redactor has its own tests and many callers, so it gets its own order.

### CI proof and reopen trigger
- **The proof is the first `main` e2e run that contains this branch** (no feature-branch push). M2-AC16-03 passes at attempt 1 on `ubuntu-26.04-arm` and `ubuntu-26.04`, with an `sw-settled` annotation (and `late-L22` if a late line came). The output directory holds `sw-timeline.json` and `sw-settled.json`.
- *(Second bullet superseded by R7's reopen trigger, 2026-12-07.)* **Reopen trigger, worded on the cause:** FLAKE-1 reopens if M2-AC16-03 fails at the first attempt **after an updated-worker line that the watch did not handle, wherever the failure shows**, or fails at the new step without a `late-race` or `late-committed` verdict.

## Findings (executor)

### F-f WO-FF3 stop: `selfReloadSettled` condition (ii) counts the line that caused the commit (QA executor, Pi arm64, 2026-12-07)
**Stop rule hit:** WO-FF3 R2 (`M2-AC16-03 --repeat-each 5`): 4 passed, **1 failed** (repeat4, attempt 1, 439 s) at the new step, "the page can no longer self-reload, or a late updated-worker reload line", after 180 s. WO-FF3 items 10 (S-f2) and WO-FF4 to WO-FF10 were **not run**. Commits so far: `e32fe9c` (RED), `ed9aea3` (WO-FF2), `28e7026` (WO-FF3 test change).

**Message:** `timed out after 180000 ms waiting for … | settled: (i) … seen; (ii) no self-reload pending … missing (1); (iii) a version new since the load is active: seen (1); (iv) every other version is redundant: seen; registration: not read`.

**Cause, from the failing attempt's own evidence (`test-results/verify/flake-1/f-f/ff3/r2-out/…-repeat4/`: `sw-timeline.json`, `browser-console-up.log`, `web-extra-aeee57b8-2.log`):** the signal is wrong, not the page. This is an early C path (the self-reload committed by itself), and nothing was left pending:
- `loadT` is about 21:27:24.985Z. The browser's update check (`Service-Worker: script`, 304) is at 21:27:40.186 (+15201 ms).
- The updated-worker line is stamped 21:27:40.233 (+15248 ms). The reload was requested at +15249 and the new document **committed at +15301 ms**, so the line is **53 ms before the commit that it caused**.
- The new document logged `registered` at 21:27:42.183 and the app started again. Version 1 is activated, version 0 is redundant, no second line.
- `selfReloadSettled` takes "the last commit" as +15301 ms and counts a `Reloading page to` line at or after `lastCommit - slack` (slack 100 ms) as pending. The line is inside that window, so (ii) stays `missing (1)` forever, and the early step's own classification (`committed`) and the late watch (`lateLines()` only counts lines after `classifiedAt`) do not catch it. Wait 1 therefore runs into its 180 s bound.
- fl1-u03-5 (the C path) did not catch this because its synthetic gap between the line (+300) and the commit (+500) is 200 ms. The other 5 B2 runs passed, so their line-to-commit gaps were probably over 100 ms. Not measured: the console lines carry the arrival time of the recorder, which may be before or after the commit by a few tens of milliseconds.

**For the planner (not implemented, per the stop rule):** D5 (ii) must not use a time window around the commit. Two candidates:
1. Compare by order in the console array instead of by time: a `Reloading page to` line is pending only when it comes **after the last `registered` line** (the new document's `registered` line is the proof that the reload finished). Check against the existing cases: fl1-u03-2, -3, -5, -9 and the F-f timeline keep their verdicts.
2. Or use `lastCommit` itself without the `- slack` for (ii) only, and accept lines up to `slack` after the commit as belonging to the old document. This loses the same race the other way (a line stamped after the commit by delivery lag), so (1) is the sounder one.

Add the synthetic case "the line 53 ms before the commit, then `registered`" to FL1-U03 (the RED for the fix).

**Data of the 6 B2 runs** (R1: `ff3/r1-junit.xml`, `r1-out/`; R2: `ff3/r2-junit.xml`, `r2-out/`; all early path C, no `late-L22`, no `user-reload`; none had the F-f shape, so the late branch was not exercised on the Pi):

| Run | self-reload | `sw-settled` after the load | update check after the load | A's first event vs `loadT` (FU-F1-1) |
|---|---|---|---|---|
| R1 | C, committed at +17237 ms | 19027 ms | +15669 ms | -2 ms |
| R2 repeat0 | C, +16723 ms | 18537 ms | +15494 ms | 0 ms |
| R2 repeat1 | C, +17792 ms | 24255 ms | +15980 ms | -1 ms |
| R2 repeat2 | C, +16907 ms | 19167 ms | +15266 ms | -1 ms |
| R2 repeat3 | C, +15244 ms | 17520 ms | +15031 ms | -1 ms |
| R2 repeat4 | C, +15301 ms | never (the stop above) | +15201 ms | 0 ms |

- FU-F1-1: A's first event arrived at or just before `loadT` (-2 to 0 ms) in all 6 runs, never after it. The hazard (an enable-time `activated` after the load) did not occur on the Pi.
- The Pi's update check comes about 15 s after the load (CI arm64: 3.8 to 5.5 s). So on the Pi the early wait always ends on the commit, and the Sidebar never shows before the line; the F-f shape cannot be reproduced locally with this timing.
- R1: both tests passed (974 s). M2-AC16-01 5.1 min. R2: 1921 s, 4 passed and 1 failed.
- Two small deviations: (a) fl1-u03-8's second input ("the old version never redundant") in WO-FF1 dropped version 0 entirely, which cannot be judged not-redundant; corrected in `ed9aea3` to keep it `activated`. (b) S-f1 was reverted by restoring the file from a copy (the implementation was not yet committed), not by `git checkout`; `git status` was clean afterwards.
- The drafted but uncommitted RED tests for WO-FF4, WO-FF6 and WO-FF8 were taken out of the tree (copies in the executor's scratch) so the branch is clean at the stop.

### WO-FF3e R1 stop: the early classifier returned `unknown` on a C path with no `GET /` after the reload (QA executor, Pi arm64, 2026-12-07)
**State:** WO-FF3a to WO-FF3d are done and committed (see the commit list in the report below). R1 (`ff3e/r1.log`, 798 s, `T=35m`): M2-AC16-01 **passed** (5.1 min); M2-AC16-03 **failed** at attempt 1 (320 s) in the **early** step ("the worker was updated…", `upgrade.spec.ts:131`), so the new watch step never ran. R2, S-f2 and WO-FF4 to WO-FF10 were **not run** (gate: R1 green). Evidence: `ff3e/r1-out/…-chromium/attachments/` (`sw-timeline.json`, `browser-console-up.log`, `web-extra-aeee57b8-2.log`) and `ff3e/r1-junit.xml`.

**Message:** `the worker update: unknown, (i) a reload navigation was requested after the line: seen; (ii) … old version went redundant and the new one activating or activated: seen; (iii) no main-frame navigation committed within 60000 ms: missing (1 committed); (iv) no GET / reached the container after the line: seen; (N) a version other than 0 reached activated: seen; (N/M) no reload requested after the load: missing (1); … (M) no new version installing: missing (1)`.

**Cause, from the attempt's own timeline (relative to `loadT`):** a normal C path (the self-reload committed by itself), but with **no network `GET /` after the reload request**:
- update check (`Service-Worker: script`, 304) +15330; `GET /` 304 at +15389; version 1 `installing` +15639; reload requested +15640; commit +15649; version 0 redundant and version 1 activated at +22611/+22941; one updated-worker line; the new document logged `registered` (22:00:48.727Z) and the app started again.
- `GET /` appears only at +15389, which is 251 ms **before** the request. `classifySelfReload` rule (C) needs a `GET /` at or after `request.t - slack` (+15540), and the line-based rule (C) needs the same. The container's access log has **no `GET /` after +15389** for the rest of the attempt (only the `serviceWorker.bundle.js` 304 at +15672), so the new document was served from the worker's cache and never reached the network.
- It is not the race (R): a main-frame commit happened (iii), so (R) correctly says no, and the verdict falls to `unknown`.
- Previous Pi runs (6 of 6 in WO-FF3 R1/R2) all had a `GET /` after the request, so this is the first observed C path served from cache.

**Not a failure of the F-f signal or of `watchSelfReload`:** the page was healthy and the watch was never reached. The early step's `expect(['committed','race','updated-at-navigation']).toContain(outcome)` is the old classifier's strictness (`a89b86d`-era, RU-12/RU-24), not part of this branch's changes. Whether the page is the same on CI (the worker serving `/` from cache after the update check) is not known.

**For the planner (not implemented, per the stop rule):** the early classifier's (C) should accept the reload committed **without** a `GET /` when the timeline itself proves it: a page-requested reload with a new version `installing` within 100 ms before it, a main-frame commit after the request, and the new version later `activated` (the console line is then optional, as RU-24 already says for the timeline). The race stays excluded by its (iii): no commit. Needs its own unit RED (a synthetic of this run's timeline; the existing swu cases unchanged).

**Other deviations in this round:**
- **Lint fix as its own commit (`6cb08e1`).** WO-FF3d's lint run failed on two errors in `tests/unit/harness/swTimeline.test.ts` that came from the RED commit `e32fe9c` (a second top-level `describe`, and an upper-case title `F-f timeline`); WO-FF1/FF2 never ran lint. "Lint is not clean" is a listed stop for WO-FF3d. I judged it a defect of an earlier commit and not of the extraction, and fixed it structurally (nested the describe, lower-cased the title; no case changed name, body or outcome) in a separate commit before the two GREEN commits, per R6. Say so if you want it handled otherwise.
- **S-f1b first attempt.** My first S-f1b edit added the time filter on top of the resolution check (more lenient), so all 53 cases passed. I discarded it, redid it as ordered (today's filter replaces the check), and the log holds only the valid run: fl1-u03-11 and -14 fail, nothing else.
- **A stray `git stash`.** I stashed all of `tests/` once by mistake while committing the lint fix and restored it at once (`git stash pop`); nothing was lost.

## Planner rulings on the WO-FF3 stop (2026-12-07)
Read with the executor's finding above. Evidence re-read in place: `test-results/verify/flake-1/f-f/ff3/r2-out/…-repeat4/` (`sw-timeline.json`, `browser-console-up.log`, `web-extra-aeee57b8-2.log`), and the `sw-timeline.json` of the other five B2 runs.

### R5. The executor's diagnosis holds; D5 (ii) is judged by console order (D5′)
**Diagnosis checked.** In repeat4, relative to `loadT`:
- update check (`updateCheck: true`, 304) at +15201;
- version 1 `installing` at +15238; the updated-worker line stamped +15248; `frameRequestedNavigation` (reason `reload`) at +15249;
- the new document committed at +15301, and its `registered` line followed (21:27:42.183, about +17.2 s), then a new `Starting application`. Version 1 activated, version 0 redundant, one updated-worker line.
- `selfReloadSettled` takes +15301 as the last commit and counts lines from +15201. The line at +15248 is inside, so (ii) stayed `missing (1)` while the page was in fact settled. The page was fine; the signal was wrong.

**The line-to-reload gap is not small by chance; it varies widely.** From each run's `frameRequestedNavigation` (1 ms after the line in repeat4) to its commit:

| Run | request → commit |
|---|---|
| R1 | 969 ms |
| R2 repeat0 | 1044 ms |
| R2 repeat1 | 1006 ms |
| R2 repeat2 | 975 ms |
| R2 repeat3 | **116 ms** (16 ms clear of the slack) |
| R2 repeat4 | **52 ms** (failed) |

The gap is the reload's own navigation time. Any fixed window around the commit loses on fast reloads, and faster runners (CI) are likely to have shorter gaps. So the executor's option 2 (`lastCommit` without slack) is rejected too: it keeps a cross-stream time comparison (console arrival time against CDP event time), and a line delivered a few ms after the commit it caused would again stay pending forever.

**D5′ (ii), the rule.** It uses the console stream only, no time:
- Take every line in `lines` (the B2 slice since `consoleMark`, **no time filter**) whose text after the `[log] ` prefix starts with `Reloading page to`.
- A line is **resolved** when at least `need` lines containing `COOP/COEP Service Worker registered` come **after it in the array**. `need` is 2 for a line starting `Reloading page to degrade COEP`, and 1 for every other reload line.
- (ii) is `seen` when every reload line is resolved. Otherwise it is `missing (<n>)`, n = the unresolved lines. The part's label becomes `(ii) no self-reload pending (every "Reloading page to" line is followed by a later document's "registered" line)`. It holds no `;`.

**Why it is sound** (upstream `packages/app-mobile/web/serviceWorker.ts:233-286` at `v3.7.21`):
- A document logs `registered` at most once, after `await register(…)`.
- The updated-worker line (`updatefound`) and the not-controlling line come **after** that document's own `registered` line. So any `registered` line after them belongs to a later document: the reload happened, or another navigation replaced the document that asked for it. Either way that request is over.
- The degrade line comes **before** the document's own `registered` line (the script logs it, calls `doReload()` and carries on to `register`). So the first `registered` after it may be the same document's; two are needed.
- A reload line from the new document (a second update) comes after the new document's `registered`, so it stays pending. That is correct.
- Console order is the order the page logged in, and it needs no cross-stream clock. Delivery lag can't flip it.
- **Known edge, failing loudly:** a degrade document that unloads before its `register` resolves leaves only one `registered` after the line. Then (ii) stays `missing` and the step times out with the parts. That is a visible failure, never a false pass. The degrade line has appeared in **no** recorded browser console (grep over `test-results/` and `ci-evidence/`: only in bundles and unit logs).
- **(i), (iii), (iv) and the page cross-check are unchanged.** (i) keeps its time window. An old document's `registered` line that falls inside it cannot settle the page early, because that document's reload line comes after it and stays unresolved until the next document registers.

**New unit cases (FL1-U03, RED first):**
- **fl1-u03-11:** repeat4's timeline (the line 53 ms before the commit it caused, then `registered`) → settled. RED today.
- **fl1-u03-12 NEG:** the same, cut between the commit and the new `registered` → not settled, (i) and (ii) missing. A commit alone does not resolve a line. Green at RED (it pins the rule).
- **fl1-u03-13 NEG:** the degrade order, the line and then the same document's `registered` with no commit → not settled, (ii) missing. Then a commit and a second `registered` → settled. Green at RED.
- **fl1-u03-14:** the delivery-lag inversion: the updated-worker line stamped 20 ms **after** the commit, then the new `registered` → settled. RED today; option 2 would also fail it.

### R6. The two deviations are accepted
- **(a) fl1-u03-8's input, corrected in the GREEN commit `ed9aea3`.** The defect was the planner's. WO-FF1 wrote the N path with version 0's only event as `redundant`, so "version 0 never redundant", read literally, removed version 0 altogether, and a version that is absent cannot be judged not-redundant. The executor kept version 0 `activated`, which is the intent, and named the change in the commit body. Accepted, and no history rewrite. **Rule from now on:** a test-input correction found while going GREEN is its own `test(harness)` commit, before the GREEN commit, naming the defect, so the RED-to-GREEN diff holds no test edits.
- **(b) S-f1 reverted from a saved copy.** The order was wrong: it ran the sensitivity before the GREEN commit, and `git checkout` would have thrown away the uncommitted implementation. The executor's restore was the safe choice, and `git status` was clean after it. Accepted. **Rule from now on:** a sensitivity run happens **after** its GREEN commit. It is reverted with `git checkout -- <file>`, then `git diff --quiet` and an empty `git status --porcelain` are recorded.

### R7. How the late branch is proven: deterministic control flow on the Pi; real components on CI only
**The constraint.** On the Pi the browser's update check comes 15 to 16 s after the load (6 of 6 runs). On CI arm64 it comes at 3.8 to 5.5 s. On the Pi the early wait always ends on the self-reload's commit, so the late branch (`a89b86d`, moved into the new step) has never run, on any machine, since it was written. F-b and F-e came before it, and in F-f it did not run.

**Options weighed.**
- **A delay proxy that holds back the browser's update check** (`Service-Worker: script`) in the B2 phase. It would make F-f's shape on real components. Two premises are unverified: that only the soft-update fetch is delayed (the page's `register()` must still resolve), and that a proxy in front of both the A and the B2 containers keeps one origin across the swap. Proving them takes a spike plus new harness surface, and every e2e run would pay about 90 s more on each runner. **Not now:** recorded as FU-F1-4, with a trigger.
- **CI as the only proof** leaves the branch's control flow unproven until a natural late line. A wiring bug in it (a wrong `lateAt`, a wait that does not decide, a missed user reload, the second-line `failFast`) would surface as an attempt-1 failure on CI, one full cycle later.
- **Chosen: both layers, split by what each can prove.**
  1. **FL1-U08 (new, unit, deterministic, on the Pi).** The step's body moves out of `upgrade.spec.ts` into a harness function, `watchSelfReload(deps)` in `tests/e2e/support/selfReloadWatch.ts`. Its clock, its wait, the event and line sources, the access log, the registration read and the user reload are all injected. Unit cases drive it on a virtual clock with F-f's timeline: the stuck tab (late-race, one user reload), late-committed, a second line, never settled, and a user reload that does not commit. This proves the late branch's **control flow** without a browser. The spec calls the function with real deps, so R1 and R2 prove its **wiring** on real components, on the early path.
  2. **The late branch on real components: CI only.** The first `main` e2e run with a `late-L22` annotation and M2-AC16-03 passing at attempt 1 is the end-to-end proof. Until then, FLAKE-1's F-f status reads **"fixed; late branch proven by unit (FL1-U08) only, not yet end to end"**.

**Reopen trigger (replaces "CI proof and reopen trigger", second bullet).** FLAKE-1 reopens if M2-AC16-03 fails at attempt 1 on any runner:
- after an updated-worker line, wherever the failure shows;
- at the new step, with any message (a timeout there is either a missed late line or a wrong signal, as the WO-FF3 stop was); or
- inside the late branch (`late-unknown`, `late-twice`, a user reload that does not commit).

**FU-F1-4 (delay-proxy E2E of the late branch), with a trigger.** The planner orders a spike, and then the E2E if the spike holds, when either:
- the first natural late branch on CI fails in the late branch; or
- 15 `main` e2e runs after the merge show no `late-L22` annotation on either runner (the natural proof is then too rare to wait for).

### R8. Resume point and time limits
- **Resume at the new WO-FF3a** (`FLAKE-1-work-orders.md`, "Resume after the WO-FF3 stop"). Order: FF3a RED (FL1-U03 additions) → FF3b GREEN (D5′) → FF3c RED (FL1-U08) → FF3d GREEN (the extraction and the wiring) → **WO-FF3 items 7 to 10 re-run** (R1, R2, the record, S-f2) → WO-FF4 to WO-FF10 as written.
- **`28e7026` stays** (the step in the spec). FF3d replaces the step's body with the call. No revert, no history rewrite.
- **The drafted RED tests** for FF4, FF6 and FF8 in the executor's scratch may be reused. Before each RED commit the executor checks them against its order as written. The order wins.
- **Time limits are unchanged.** Measured this round: R1 974 s (`T=35m`, estimate 1150 s); R2 1921 s for 5 tests including the 439 s failure (`T=70m`, estimate 2500 s). FL1-U08 runs on a virtual clock, under 1 min (`T=10m`). The R2 stop rule stays: a timeout at the new step is a STOP, with the output directory kept.

## Planner rulings on the WO-FF3e stop (2026-12-07)
Read with the executor's finding "WO-FF3e R1 stop" above. Evidence re-read in place: `test-results/verify/flake-1/f-f/ff3e/r1-out/…-chromium/` (`sw-timeline.json`, `web-extra-aeee57b8-2.log` with its request headers, `browser-console-up.log`), and the `sw-timeline.json` of the six WO-FF3 B2 runs (`ff3/r1-out/`, `ff3/r2-out/`).

### R9. The diagnosis is refuted: the reload's `GET /` did reach the container. The fault is a cross-stream time comparison
**What the access log shows.** The `GET /` at +15389 is the self-reload's own document request, not an earlier one:
- it is a navigation (`Sec-Fetch-Mode: navigate`) with `Cache-Control: max-age=0`, which is what a reload sends;
- it comes 59 ms after the browser's update check (+15330). In repeat4 the same causal gap (update check → `updatefound` → line → reload → `GET /`) was 57 ms (+15201 → +15258);
- it is followed by the new document's sub-resources: `/environment.js` at +15647, `/serviceWorker.bundle.js` at +15672 (the page's `<script>` fetch), then `/index.css` and `/app.bundle.js`;
- there is no other navigation in that phase. The worker is network-first (`serviceWorker.ts:166-194` at `v3.7.21`: `fetch(request)` first, the cache only on a network error or a non-OK answer), so a document "served from the worker's cache" would also have needed a network error, and none is logged.

**What is late is the test process's stamps, not the network.** Every `SwEvent.t` and every console line's time is `Date.now()` **when the test process handled the message** (`recordSwTimeline`, `ctx.console`). The access log's `ts` is Caddy's own clock. In R1:
- the CDP events and the console line arrived in one burst: version 1 `installing` +15639, the updated-worker line +15639, the reload request +15640, the commit +15649. Before it, nothing from +15363 on;
- a sub-resource of the new document (`/environment.js`) reached the container at +15647, **before** the commit's stamp (+15649). A document cannot request sub-resources before it commits, so the stamps are late;
- the update check → `installing` gap was 309 ms here and 37 ms in repeat4, while the server-side gap check → `GET /` was the same (59 and 57 ms). So the CDP stream was about 250 ms behind the server.
- **Likely mechanism (not needed for the fix):** the access log is read with a **synchronous** `podman logs` (`podmanSync`, `fixtures.ts:671`), every 500 ms during the early wait. That blocks the worker process's event loop, including Playwright's in-process connection, and messages that arrive meanwhile are stamped when the block ends. `podman logs` of an idle, tiny container takes 124 to 152 ms on this Pi (measured today, 5 runs); under the e2e load more is plausible. On x64 run 47911660958 the same kind of burst is visible in the trace (the worker's `Service worker: cached …` lines for requests the container logged at 21:23:59.9 reached the test at 21:24:00.74).

**Correction to the executor's record.** All 7 Pi B2 runs had the reload's `GET /`. R1 is the first in which the reload request was stamped **after** it, by more than the 100 ms slack. In the other six, `GET /` came 9 to 834 ms after the request's stamp (R1 −251 ms).

**This is R5's lesson again:** (C) compares a server timestamp (`GET /`.ts) with a receipt timestamp (`request.t - slack`). Only an order **within one stream** is safe.

**The executor's proposal (accept C without any `GET /`) is rejected.** It would drop the server-side check because of a clock artefact, and it would not fix the same comparison in `classifyLateSelfReload` and in (R)'s part (iv).

**The rule (C′, a same-stream anchor):**
- **`parseAccessLog`** marks a request whose `Sec-Fetch-Mode` header is `navigate` with `navigate: true` (only then, like `updateCheck`). `AccessEntry` and `LogEntry` gain `navigate?: boolean`.
- **In `classifySelfReload`**, when a reload request exists:
  - `check` is the **last** access entry with `updateCheck: true` and `ts <= request.t`. Receipt lag only makes `request.t` later, so this still finds the update check that caused the reload.
  - `navRoots` are the `GET /` entries with `navigate: true` and `check.ts <= ts <= end`. Both are server times.
  - **(C) by the timeline** holds when the reload request, the new version `installing` before it and the main-frame commit after it are as today, **and** `rootRequests.length > 0 || navRoots.length > 0`. When only `navRoots` matched, its third part reads `a navigation GET / after the browser's update check (container clock)`.
  - **(R)'s part (iv)** holds only when `rootRequests` **and** `navRoots` are both empty. The count in its text is the number of distinct entries in the two; the label text stays as it is. A reload whose `GET /` reached the server is no race.
  - Nothing else changes: the line-based (C) rule, (N), (M) and every part's label.
- **In `classifyLateSelfReload`:** `check` is the last `updateCheck` entry with `ts <= at` (`at` is the late line's stamp). The late `GET /` count is the union of today's window and the `navigate` `GET /` entries at or after `check.ts`, up to the window's end. `late-committed`, `late-race` and `late-unknown` use that count.
- **`judgeUserReload` is unchanged.** Its `t0` is `Date.now()` taken directly before `page.reload`, not a receipt stamp, so a server `GET /` can't come before it.

**RED cases** (WO-FF3f): swu-18 to swu-23, fl1-u01-10 to -12, and al-06. FL1-U01″ and FL1-U07′ in the table below.

**FU-F1-5 (follow-up, not this branch):** read the access log with an asynchronous `podman logs`, so that a poll no longer blocks the event loop. That shrinks the receipt lag for every stamp in the harness. It touches a shared fixture used by many specs, so it gets its own order. The C′ rule is still needed, because receipt stamps can lag for other reasons too.

### R10. The deviations
- **(a) `6cb08e1`, the lint fix in its own commit: accepted.** Checked with `git show -w 6cb08e1`: the only non-whitespace changes are the title `F-f timeline` → `f-f timeline` and one closing brace. No case changed. That is the R6 rule applied correctly: an input or structure correction to an earlier commit, in its own commit before GREEN, naming the defect.
  - The defect was the planner's: the WO-FF1 RED order didn't ask for lint.
  - **Rule from now on:** every RED order runs `corepack yarn lint` before its commit, and the RED commit must be lint-clean.
- **(b) The discarded first S-f1b attempt: accepted.** A sensitivity that turns out more lenient than ordered isn't a result. It was thrown away, redone as ordered, and the log holds only the valid run. Say so in Results part 3 (WO-FF10), with the two failing case names.
- **(c) The stray `git stash`: accepted, no harm.** `git stash list` is empty today and the tree is clean.
  - **Rule from now on:** no `git stash` on this branch. Commits stage named paths only (`git add <path>…`).
- **The FF6 draft lacking ar-08:** WO-FF6 as written has ar-08 (the NEG list). Per R8 the order wins: the RED commit has ar-07 **and** ar-08, and its RED run shows ar-07 failing and ar-08 passing.

### Tests and work items added by R9
| ID | What | Layer | Negative control | Order |
|---|---|---|---|---|
| **FL1-U07′** | al-06: `Sec-Fetch-Mode: navigate` → `navigate: true`; any other value or no header → no `navigate` key | unit (`accessLog.test.ts`) | al-01 to al-05 unchanged | WO-FF3f/FF3g |
| **FL1-U01″** | C′: swu-18 (R1's timeline: the reload's `navigate` `GET /` 251 ms before the request's stamp, after the update check) → `committed`; fl1-u01-10 (the late form of the same lag) → `late-committed` | unit (`swTimeline.test.ts`) | swu-19 (no such `GET /`), swu-20 (not `navigate`), swu-21 (`GET /` before the update check) → `unknown`; swu-22 (a race with that `GET /`) → `unknown`, naming (iv), and swu-23 (the same without it) → `race`; fl1-u01-11 (stuck tab with that `GET /`) → `late-unknown`, fl1-u01-12 (fl1-u01-10 without it) → `late-unknown`; S-f7 | WO-FF3f/FF3g |

## main e2e 47911660958 (planner, 2026-12-07): F-g, a committed self-reload whose new document never started (x64)
**Run:** `e2e` 47911660958 at `790c0ec` (the M2-S9 merge; this branch is not in it). Evidence is read in place under `~/joplin-web-app-work/ci-evidence/47911660958/`:
- `run.log`;
- `test-results-e2e-ubuntu-26.04/test-results/e2e/output/m2-s5-upgrade-…-changes-the-service-worker-chromium/`: attempt 1, with `browser-console-up.log`, `web-extra-aeee57b8-2.log` with its request headers, `trace-up.zip` and `error-context.md`;
- both runners' `junit.xml` and `l20-scan.json`.

### F-g: what happened
- **The failure:** M2-AC16-03 on `ubuntu-26.04` (x64), attempt 1, 288 s: `timed out after 180000 ms waiting for the Sidebar, or a late updated-worker reload line` (`upgrade.spec.ts:145`, the wait of `a89b86d`). Page snapshot: the `Loading...` progress bar.
- **The retry passed** (2.2 m, annotation `self-reload` `C committed in 7507 ms after the load`). CI arm64 passed at attempt 1 (`C committed in 4585 ms`).
- **Timeline, from the console, the container's access log and the trace:**
  1. 21:23:53.577: the B2 load (`GET /`, navigate).
  2. 21:23:53.768: the page's `registered` line. 21:23:58.2: `Starting application`; the app syncs.
  3. 21:23:59.786: the browser's update check (`Service-Worker: script`, 304).
  4. 21:23:59.811: `Reloading page to make use of updated COOP/COEP Service Worker.` (+6.2 s after the load).
  5. 21:23:59.816: `GET /` 304, `navigate`, `max-age=0`: **the self-reload reached the container.** Then the new document's `/environment.js`, `/serviceWorker.bundle.js`, `/index.css`, `/notestead-overlay.css` and `/app.bundle.js` (59.905 to 59.925), and `/804.bundle.js` at 21:24:03.070.
  6. 21:24:00.745: the new document's `registered` line.
  7. **Then nothing, for 180 s:** no further request to the container (a normal start goes on with `/794.bundle.js`, `/665.bundle.js`, the `.wasm` and `/528.bundle.js`, as the first load did), no `Starting application`, no console line at all. The old document is gone (no `RevisionService` lines from it, unlike F-f).
- **The early step judged C (committed), correctly, and the failure came after it.**
  - The trace shows the early step's last action, the bundle-marker read, at 21:24:00.740, after the line. So the step ended after the line, with `classifiedAt` later than the line.
  - Its verdict was `committed`. A `race` would have made the test reload (a second `navigate` `GET /`; there is none). `updated-at-navigation` would have ended the step within about a second, and then the line at +6.2 s would have been a late line, which the wait at `:145` would have returned on.
  - So the line was not "late", and the old wait watched only for the Sidebar.

### Classification
- **Not R1's classifier gap (R9).** The classifier gave the right verdict here. On x64 the line and the `GET /` are 5 ms apart.
- **Not F-f's shape** (an uncommitted reload, no `GET /`, the old page still running; L22 as written).
- **Not L20:** `l20-scan.json` has 0 occurrences on both runners. Only the standing `spellfix1` line is in the console.
- **Not L25:** M2-AC15-01 passed at attempt 1 on both runners, `first-visit` `worker-served`.
- **Not a product defect of ours,** as far as the evidence goes: upstream's self-reload, upstream's worker.
- **It is a third shape of upstream's self-reload, called C-stall here:** the self-reload **commits**, the new document registers and fetches its first files, and then it stops before the app starts. The tab shows `Loading...`. The user-facing symptom is L22's ("the tab can stay loading after its automatic reload"). The mechanism text of L22 ("no request reaches the server", "the page that started the reload has opened the profile and keeps syncing") does not hold for it.
- **F-b and F-e were C-stall too.** I re-read their access logs today. Both had the reload's `navigate` `GET /` right after the line, the new document's first files, a `registered` line, and then nothing:
  - F-b: `GET /` at 09:16:14.858, the last request `/804.bundle.js` at 16.495;
  - F-e: `GET /` at 11:53:55.206, the last request `/app.bundle.js` at 55.285.

  The F-b finding above read their `registered` line as part of a stuck reload. **Correction:** in F-b and F-e the reload committed and the new document stalled. Only F-f is the uncommitted race. The unit case fl1-u01-1 keeps its title ("the F-b timeline") but its input is the uncommitted shape: it stays valid as a `late-race` case. Its title is historical.
- **Under the rules:**
  - FLAKE-1 is open (reopened for F-f), and F-g is in its scope: M2-AC16-03, attempt 1, upstream's self-reload;
  - strategy §6: M2-AC16-03 has failed at attempt 1 four times in a week;
  - no HARD STOP: one runner, and the retry passed;
  - it stays visible as flaky in that run's record.

### Counts (CI, M2-AC16-03 attempt-1 failures from upstream's self-reload)
| Shape | Occurrences | Runs |
|---|---|---|
| **C-stall** (committed, the new document never starts the app) | **3**: arm64 2, x64 1 | F-b 47067901271 (late line), F-e 47513283579 (late line), **F-g 47911660958 (early line, x64, the first on x64)** |
| **R-late** (not committed, the old page runs on; L22 as written) | 1: arm64 | F-f 47813167089 |
| Pi (this branch's 7 B2 runs and the earlier local runs) | 0 of either | — |

This replaces "late L22 self-reload on CI arm64: 3 (F-b, F-e, F-f)" above. L20 in this run: 0 and 0. L25 in this run: 0.

### Does this branch's design cover F-g? No
- **On F-g's timing** (the early path): the early step says C. Then the watch waits for `selfReloadSettled` and the page cross-check:
  - If the stall comes with version 1 never activating (plausible: the new document's fetches stop), (iii) never holds. The step times out after 180 s with the parts. That's a loud failure at the new step, and it meets R7's reopen trigger.
  - If the worker does settle, the watch returns. Then "the local profile opens" times out on the Sidebar after 180 s.
- **On F-b's and F-e's timing** (a late line): `late-committed`, so no user reload. Then the same as above.
- In every case it fails, with better evidence than today (`sw-timeline.json` and `sw-settled.json` by path), but it doesn't recover. Nothing in D5/D6 handles "the reload committed and the new document never started the app".

## Planner ruling R11 (2026-12-07): C-stall gets the documented user reload, strictly, and the architect amends L22 before the merge
**Decision.** The watch also waits for **the self-reloaded document to start the app**. If it hasn't started 60 s after its `registered` line, the watch:
1. records the state;
2. applies the documented user reload **once**;
3. requires that reload to commit;
4. waits again for the worker to settle **and** the app to start.

A second stall, or a reload that does not commit, fails, named.

**Why this is not a weakening:**
- The user-facing behaviour is the one L22 already tells users ("the tab can stay loading after its automatic reload. Reload the page once"), and M2-AC16-03's handling of L22 (RU-13, RU-15) is accepted.
- The data step after it is unchanged. It proves that edit Y, made before the upgrade, syncs, and that nothing else changed. The old page was torn down mid-run in C-stall, so that check matters more here, not less.
- The user reload is **not assumed to work.** It must commit (`judgeUserReload`), and the app must start and settle after it. If C-stall is something a reload doesn't cure, the next occurrence fails loudly, with `sw-stall.json`.

**The signal (FL1-U09).** Console order only, like D5′, with no cross-stream time:
- A new pure function `newDocumentStart(lines)` → `{ pending, registered, parts }`.
- `pending` is true when the array has an updated-worker line, the **last** `COOP/COEP Service Worker registered` line comes after it, and no line containing `Starting application` comes after that `registered` line. `registered` is that line (the key the watch times from).
- Only the updated-worker line counts. The not-controlling and degrade lines are out of scope (never seen in this shape).
- The watch times the stall on its own clock (`deps.now()`), from the first probe that saw `pending` for that `registered` line. `stallMs` is 60 000: a normal start after `registered` takes about 4.5 s on x64 and about 12 s on the Pi.
- The watch's success becomes `selfReloadSettled` **and** the page cross-check **and** not `pending`.

**Diagnostics first.** Before the user reload the watch attaches `sw-stall.json`: the settled parts, the registration state (read; a read error is recorded, not thrown), the timeline, and every access entry since the load relative to `loadT`, with `updateCheck` and `navigate`. The `C-stall` note is recorded before any throw.

**For the architect (blocks this branch's merge, as L3 did for M2-S9).** Amend L22's mechanism text:
- There are two shapes, and the user-facing advice is the same for both:
  - (a) the automatic reload never reaches the server, and the old page keeps running (F-f);
  - (b) the reload reaches the server, and the new page stops loading before the app starts, while the old page is gone (F-b, F-e, F-g: 3 on CI, arm64 and x64).
- Shape (b) was not shown to be fixed by one manual reload until a CI run records a `C-stall` annotation with M2-AC16-03 passing. Say "expected to complete it" until then.
- Check whether U21 (reload on `controllerchange`) still claims to address (b).

Docs only. The test change does not wait for it, but the merge does.

**Cause (FU-F1-6, characterise, not this branch's order).** Unknown. A working hypothesis: the new document's fetches wait on version 1's activation, which waits on the old version. The first `sw-stall.json` from CI decides whether a spike is needed.

### Reopen trigger and CI proof (extends R7)
- **FLAKE-1 also reopens** if M2-AC16-03 fails at attempt 1:
  - inside the C-stall handling (the user reload does not commit, or a second stall);
  - or at "the local profile opens" after the watch has returned.
- **End-to-end proof of the C-stall handling:** the first `main` run with a `C-stall` annotation and M2-AC16-03 passing at attempt 1. Until then the status line reads **"F-f: fixed; late branch and C-stall handling proven by unit (FL1-U08, FL1-U09) only, not yet end to end"**.
- FU-F1-4's trigger (15 `main` runs without `late-L22`) is unchanged and does not count `C-stall`.

### Tests and work items added by R11
| ID | What | Layer | Negative control | Order |
|---|---|---|---|---|
| **FL1-U09** | `newDocumentStart` (fl1-u09-1 to -5); `watchSelfReload` with `stallMs`: wo-08 (F-g: early C, the new document never starts → one user reload at ≥ `registered` + 60 s, then settled), wo-09 (F-b/F-e: `late-committed`, then the stall → one user reload) | unit (`swTimeline.test.ts`, `selfReloadWatch.test.ts`) | wo-10 (the user reload does not commit → fails, named, diagnostics kept), wo-11 (a second stall → fails, named), wo-12 (the app starts 59 s after `registered` → no user reload, the watch waits for it); wo-01 to wo-07 keep their outcomes; S-f8 | WO-FF3h/FF3i |
| **FL1-E01″** | M2-AC16-03 passes `stallMs: 60_000`; a `C-stall` annotation and `sw-stall.json` on a stall | E2E | S-f2 unchanged (the signal forced false still fails at the new step) | WO-FF3i, WO-FF3j |

## Results part 3 (QA executor, Pi arm64, 2026-12-07 to 2026-12-08): F-f, F-g and the folded-in follow-ups
Environment as part 1 (Node 24, Playwright 1.61.1 with chromium-1228, 1 worker, `NOTESTEAD_KEEP_IMAGE=1`). Logs under `test-results/verify/flake-1/f-f/<order>/` (git-ignored). No `.only`, no skip, no fixed sleep; every RED commit is lint-clean (R10); no `git stash`; every sensitivity was reverted with `git checkout -- <file>` and the clean state recorded in its log.

**Status line (R11, verbatim): F-f: fixed; late branch and C-stall handling proven by unit (FL1-U08, FL1-U09) only, not yet end to end.**

### Per order
| Order | What | Commit(s) | Result | Logs |
|---|---|---|---|---|
| FF1 / FF2 | `selfReloadSettled`, `swRegistrationState`, `updateCheck` (earlier part of the branch) | `e32fe9c` RED, `ed9aea3` | RED 11 failed / 38 passed; GREEN 49 passed; S-f1 failed fl1-u03-1, -5 and -7 and was reverted | `ff1/red.log`, `ff2/unit.log`, `ff2/S-f1.log` |
| FF3 (stopped) | first E2E; R2 repeat4 timed out at the new step | `28e7026` | stop recorded in "Findings (executor)"; ruling R5 | `ff3/` |
| FF3a RED | FL1-U03′, (ii) by console order | `f271b4e` | only fl1-u03-11 and -14 failed, 2 failed / 46 passed | `ff3a/red.log` |
| FF3b GREEN | D5′ (ii) | `3a7f42e` | 53 passed. **S-f1b**: fl1-u03-11 and -14 failed, nothing else (2 failed / 51 passed). **The first S-f1b attempt was discarded:** its edit added the time filter on top of the resolution check (more lenient than ordered) and all 53 cases passed, so it proved nothing. It was redone as ordered; the log holds only the valid run | `ff3b/unit.log`, `ff3b/S-f1b.log` |
| FF3c RED | FL1-U08, `watchSelfReload` | `39db737` | wo-01 to wo-07 all failed on the stub, 7 failed / 7 | `ff3c/red.log` |
| FF3d GREEN | the extraction, wired into M2-AC16-03; lint fix in its own commit first | `6cb08e1`, `85b5e6a`, `bc5628b` | 60 unit passed, lint clean. **S-f6**: wo-02, wo-04 and wo-06 failed (3 failed / 4 passed) and was reverted | `ff3d/unit.log`, `ff3d/lint.log`, `ff3d/S-f6.log` |
| FF3e | R1 re-run | none | **stop**: M2-AC16-03 failed in the early step (classifier `unknown`); refuted by R9 (a cross-stream time comparison, not a missing `GET /`) | `ff3e/` |
| FF3f RED | C′: al-06, swu-18 to -23, fl1-u01-10 to -12 | `137ae5a` | exactly al-06, swu-18, swu-22, fl1-u01-10 and fl1-u01-11 failed (5 failed / 58 passed); swu-19 to -21, -23 and fl1-u01-12 green at RED; lint clean | `ff3f/red.log`, `ff3f/lint.log` |
| FF3g GREEN | C′ in `parseAccessLog`, `classifySelfReload`, `classifyLateSelfReload` | `8ff63c6` | 99 passed (`swTimeline`, `accessLog`, `selfReloadWatch`, `singleTab`), lint clean. **S-f7** (drop `|| navRoots.length > 0` from (C)): only swu-18 failed (1 failed / 98 passed) | `ff3g/unit.log`, `ff3g/lint.log`, `ff3g/S-f7.log` |
| FF3h RED | FL1-U09: `newDocumentStart` (stub), wo-08 to wo-12 | `5a51b4f` | fl1-u09-1 to -5 failed on `not implemented (FL1-U09 RED)`, wo-08 to wo-12 failed on their assertions (10 failed / 64 passed); wo-01 to wo-07 kept every assertion; lint clean | `ff3h/red.log`, `ff3h/lint.log` |
| FF3i GREEN | `newDocumentStart`, stall handling in `watchSelfReload` | `83f4b37` (the spec needed no change beyond FF3h) | 80 passed, lint clean. **S-f8** (drop `stalled()` from the first wait): wo-08, wo-10 and wo-11 failed (3 failed / 77 passed); wo-12 stayed green | `ff3i/unit.log`, `ff3i/lint.log`, `ff3i/S-f8.log` |
| FF3j | E2E re-run | none | R1 2 passed (793 s); R2 5 of 5 passed (1828 s); **S-f2** failed at the new step after 180 s, as stated (603 s, below). No SQLite or L20 line in any of the three logs | `ff3j/r1.log`, `r2.log`, `S-f2.log`, `*-junit.xml`, `*-out/`, `r2-data.txt` |
| FF4 / FF5 | FU-S9-1 | `8a2909e` RED, `c50dcce` | RED only press-09 failed (1 failed / 10 passed); GREEN 11 passed, lint clean | `ff4/`, `ff5/` |
| FF6 / FF7 | `redactToken` | `f16374e` RED, `10ef7fd` | RED only ar-07 failed (ar-08 and ar-01 to -06 passed); GREEN 8 passed, lint clean | `ff6/`, `ff7/` |
| FF8 / FF9 | `spawnSync` SIGKILL | `2346363` RED, `ded98b8` | RED sk-01 failed listing **16** call sites (the count D7 planned), sk-02 passed (SIGTERM returned after about 6 s, SIGKILL under 5 s); GREEN both pass. **S-f5** (remove `killSignal` from `podmanSync`): sk-01 failed naming only `tests/stack/stack.ts:113` | `ff8/`, `ff9/` |

**S-f2** (`selfReloadSettled` forced to `{ settled: false, parts: ['S-f2'] }`, M2-AC16-03 alone): failed once at the new step, `timed out after 180000 ms waiting for the page can no longer self-reload, or a late updated-worker reload line | settled: S-f2; registration: not read` (`selfReloadWatch.ts:63`). Reverted with `git checkout`; `grep -rn S-f2 tests` finds nothing; clean state.

**The 16 call sites of FF8** (changed in FF9): `tests/acceptance/m1-s8/shellcheck.test.mts:37`, `tests/acceptance/m2-s4/network-tag.test.mts:13`, `tests/acceptance/support/repo.mts:62`, `tests/contract/support/globalSetup.ts:22`, `headless.ts:66`, `podman.ts:38`, `selftest.ts:76`, `tests/e2e/support/fixtures.ts:275`, `unoverlaid.ts:107`, `tests/integration/harness/c1r2-killed-run.test.ts:68`, `cn3-builtin-fixtures.test.ts:41`, `not-run-reporter.test.ts:34`, `tests/stack/images.ts:39`, `tests/stack/stack.ts:113`, `:166`, `:453`.

### The 6 B2 runs of FF3j (R1, R2 repeat0 to repeat4)
Times are ms after `loadT` unless marked. A passing run keeps only `sw-timeline.json` and `sw-settled.json` (no console log), so the new document's `registered` to `Starting application` time is not recoverable from a passing run; the last column bounds it from above.

| Run | self-reload annotation | `sw-settled` | update check | update check to the reload's navigation `GET /` | request to commit | A's first event (FU-F1-1) | last commit to settled |
|---|---|---|---|---|---|---|---|
| R1 | C, committed at +16275 | 24690 | +15333 | 206 ms | 763 ms | -2 | 8415 ms |
| R2 repeat0 | C, +18325 | 25880 | +16140 | 1531 ms | 1666 ms | -1 | 7555 ms |
| R2 repeat1 | **R, L22 race; the user's reload committed in 1336 ms** | 84617 | +15912 (later checks at +44170 and +52756) | no `GET /` at all | no commit (request +15978) | 0 | 7573 ms after the user reload's commit (+77044) |
| R2 repeat2 | C, +15809 | 24612 | +15669 | 63 ms | 82 ms | -1 | 8803 ms |
| R2 repeat3 | C, +15559 | 24058 | +15430 | 58 ms | 83 ms | -1 | 8499 ms |
| R2 repeat4 | C, +18227 | 25797 | +16283 | 1304 ms | 1101 ms | -6 | 7570 ms |

- **No `late-L22` and no `C-stall` annotation in any of the 6 runs** (and none in the S-f2 run). The late branch and the stall handling were not exercised on the Pi. On the Pi the browser's update check comes 15 to 16 s after the load, so the early wait always ends on the commit or the race.
- **R2 repeat1 is the first early L22 race (R) observed locally** (previously 0 of either on the Pi). It is the early path, so the existing handling ran as designed: the classifier said `race` with all four parts (no commit, no `GET /` after the line), the documented user reload was applied (+76.9 s, the window's end), it committed in 1336 ms (`ERR_ABORTED`, a main-frame navigation and a `GET /`), the watch settled 7.6 s after it, and the test passed in 368 s. The access log shows two more update checks (+44170, +52756) with no reload. Not a stop; recorded with `r2-out/…-repeat1/sw-timeline.json` and `sw-settled.json`.
- **The Pi's start margin under `stallMs`.** The only console log of a self-reloaded document is the S-f2 run's (`S-f2-out/…/browser-console-up.log`): `registered` 23:19:03.911, `Starting application` 23:19:12.445, **8.5 s**. Document A's start in the same run took 12.1 s (23:16:01.493 to 23:16:13.591). Both are far under `stallMs` (60 s). The "last commit to settled" column (7.6 to 8.8 s) agrees.
- **FU-F1-1:** A's first event arrived between -6 ms and 0 ms of `loadT` in all 6 runs, never after it.
- **R9 in practice:** in all six runs the reload's navigation `GET /` is at or after the update check (206, 1531, 63, 58 and 1304 ms) and, in the five C runs, the request's receipt stamp came 27 ms (R1: stamp +15512, `GET /` +15539) or more before or after it; the gaps from update check to `GET /` and from request to commit vary by a factor of 20 between runs (58 to 1531 ms; 82 to 1666 ms) on the same machine, which is why C′ compares inside the access log.

### RU-16 at the head `ded98b8`, one job at a time (`ru16/`)
| Command | Result | Duration | Log |
|---|---|---|---|
| `corepack yarn test:acceptance` | 329 tests, 329 pass, 0 fail, 0 skipped (327 at part 2) | 875 s | `ru16/acceptance.log` |
| `corepack yarn lint` (eslint, tsc x3) | clean | 100 s | `ru16/lint.log` |
| `corepack yarn jest tests/unit/harness tests/integration/harness` | 57 suites, 578 tests pass (49 suites, 436 tests at part 2) | 36 s | `ru16/jest-harness.log` |
| `corepack yarn check:workflows` | OK | 4 s | `ru16/check-workflows.log` |

**Test history** (`git log --format='%h %s%n%b' main..HEAD -- tests/`): 19 commits, every one `Agent: qa-specialist`. No other agent touched `tests/**`.

### Occurrences under the ties
L20: none. L22 (early R path, handled): 1 (R2 repeat1). L25: none (M2-AC15 was not run in this part). `late-L22`: none. `C-stall`: none. SQLite failures: none. No hang and no run reached its `T`.

### Deviations
1. FF3j's R1 and S-f2 were run with the commands as written; R1 additionally got `--workers=1` (the config already sets 1 worker locally, so no difference).
2. FF3i's `ready()` also refreshes the settled parts when the page is still pending (a pure call, no registration read), so a timeout message carries current parts instead of stale ones. wo-05 and wo-07 keep their assertions.
3. FF3i: after a stall's user reload the watch deletes the stall clock entry of the old `registered` line, so a reload whose new document never logs a `registered` line gets a fresh 60 s before it counts as a second stall (otherwise the old line's elapsed time would fail it at once).
4. FF8's sk-02 passes its SIGTERM options by name (a variable), because sk-01 reads object-literal arguments only and that call is the control, not a call site.
5. The scratch `*.done` marker files of earlier sessions were present; one of them (`ru16.done`) made my first poll return early. I deleted it and re-polled; the run itself was not affected.

### Per criterion
| Criterion | Status |
|---|---|
| FL1-U01 (F-f), FL1-U01″ (C′) | PASS (fl1-u01-8 to -12, swu-18 to -23; S-f7) |
| FL1-U03, FL1-U03′ | PASS (fl1-u03-1 to -14; S-f1, S-f1b) |
| FL1-U04 (FU-S9-1) | PASS (press-09 to -11) |
| FL1-U05 (`redactToken`) | PASS (ar-07, ar-08) |
| FL1-U06 (`spawnSync` SIGKILL) | PASS (sk-01, sk-02; S-f5) |
| FL1-U07, FL1-U07′ (`updateCheck`, `navigate`) | PASS (al-05, al-06) |
| FL1-U08 (`watchSelfReload`) | PASS (wo-01 to wo-07; S-f6) |
| FL1-U09 (`newDocumentStart`, C-stall) | PASS by unit (fl1-u09-1 to -5, wo-08 to wo-14; S-f8, S-f9). **Not exercised end to end.** Redo 1 (below): wo-13 and wo-14 pin the fresh stall clock after the user reload |
| FL1-E01′, FL1-E01″ (M2-AC16-03 on the Pi) | PASS: R1 and R2 5 of 5 on the new step; S-f2 failed at it as stated. Late branch and C-stall handling not exercised (no `late-L22` or `C-stall` on the Pi) |
| M2-AC16-01 | PASS (R1) |
| RU-16 | PASS |

## Planner check of Results part 3 (2026-12-08): CHANGES before the lead, redo items 1 and 2
**Verdict (2026-12-08): not yet PASS-to-lead.** The executor's record holds against the evidence. Two redo items remain: one untested decision branch in the watch (item 1), and three L22 claims that go beyond the evidence (item 2). Both are small. The planner re-checks only these, and then the branch goes to the lead.

**Status line (R11, unchanged): F-f: fixed; late branch and C-stall handling proven by unit (FL1-U08, FL1-U09) only, not yet end to end.**

### What I checked
- **Ownership by path** (`main..HEAD`, 30 commits):
  - every commit under `tests/**` and `docs/test-plans/**` is `Agent: qa-specialist`;
  - the three architect commits (`6771993`, `fc869c7`, `4771ae7`) touch only `docs/architecture/**`, `docs/adr/**` and `docs/backlog/**`;
  - no other agent touched `tests/**`.
- **Test-first order:** every GREEN follows its RED (`137ae5a`→`8ff63c6`, `5a51b4f`→`83f4b37`, `8a2909e`→`c50dcce`, `f16374e`→`10ef7fd`, `2346363`→`ded98b8`).
  - The RED commits' non-test changes are what the orders allowed: `navigate?: boolean` on two types in `137ae5a`; in `5a51b4f`, the `newDocumentStart` stub, `stallMs`, `stall: null` and the spec's `stallMs: 60_000`.
  - In `5a51b4f`, the removed lines of `selfReloadWatch.test.ts` are only the input changes the order listed. No assertion was removed.
  - `ded98b8` removes 16 lines and adds 16. Each changed call gains only `killSignal: 'SIGKILL'`.
- **Hygiene:** the diff of `main..HEAD -- tests/` adds no `.only`, `.skip`, `fixme`, `waitForTimeout` or sleep. The one `setTimeout` is inside sk-02's child process, which bounds its own life; the test does not wait on a timer.
- **Logs** (`test-results/verify/flake-1/f-f/`), read in place:
  - `ff3j/r1.log`: 2 passed, 793 s. It started after `83f4b37` (23:27:50) and ended at 23:41:22, so it ran with the stall handling.
  - `ff3j/r2.log`: 5 passed, 1828 s. `r2-junit.xml` holds five `self-reload` annotations: C at 18325, 15809, 15559 and 18227 ms, and repeat1 `R L22 race; manual reload committed in 1336 ms`. Each has a `sw-settled` annotation.
  - `ff3j/S-f2.log`: failed at `selfReloadWatch.ts:63` with `… | settled: S-f2; registration: not read`.
  - `ff3i/S-f8.log`: wo-08, wo-10 and wo-11 failed, 77 passed.
  - `ff9/S-f5.log`: sk-01 failed with `[ "tests/stack/stack.ts:113" ]` only. sk-02 passed (8095 ms).
  - `ru16/*.log`: acceptance 329 pass, 0 fail, 0 skipped (875 s); lint exit 0; harness jest 57 suites, 578 tests; `check:workflows` OK. All four ran one after the other, after `ded98b8` (00:35:12): they ended at 00:50:10, 00:51:50, 00:52:26 and 00:52:30.
- **Not re-run end to end after the E2E runs:**
  - `c50dcce` changes only a message;
  - `10ef7fd` changes the redaction in contract support;
  - `ded98b8` adds a kill signal that matters only when a timeout fires.

  Unit, acceptance and lint cover them. The first `main` run exercises them on both runners. Accepted.

### Rulings on the five deviations
1. **The extra `--workers=1` on R1:** accepted. It is the configured local value, so the run is the same.
2. **`ready()` refreshes the settled parts while pending:** accepted.
   - It is a pure call, and `ready()` returns `undefined` on that path either way, so no decision changes. Only the timeout message becomes current.
   - wo-05 and wo-07 keep their assertions.
3. **The stall clock entry of the old `registered` line is deleted after a stall's user reload:** accepted as correct, and **necessary for a wider reason than recorded**. It is **not tested.** That is redo item 1.
   - **Why it is needed.** The user-reloaded document's own `registered` line normally arrives after `deps.userReload()` returns. The order only requires the reload to commit, and on the Pi the page logs `registered` about 0.1 to 1 s after the commit.
   - Until that line arrives, `newDocumentStart` still reports the old line as `pending`, and its clock entry is already 60 s old or more. Without the delete, the first probe of the final wait would therefore throw "a second stall" at once. That is a false failure in the ordinary case, not only when the new document never registers.
   - **No hang.** The final wait has `stallMs` (60 s) on a fresh entry and `timeoutMs` (180 s) on top.
   - **No false pass.** `ready()` needs `pending` false, **and** `selfReloadSettled` (i), a `registered` line after the last main-frame commit. A reloaded document that never registers cannot settle. It fails as a second stall 60 s after the reload.
   - **Untested.** The unit fake pushes the new `registered` line inside `userReload()`, before the next probe, so the window is never exercised. A planner sensitivity, **S-f9**, removed the delete: all 12 `selfReloadWatch` cases still passed (`f-f/planner/S-f9-dev3.log`; reverted with `git checkout`, and the tree was clean afterwards).
   - A decision branch that no test notices when it is removed does not meet the standard.
4. **sk-02 passes its SIGTERM options through a variable:** accepted.
   - That call is the control, not a call site, and the comment says so.
   - **Recorded limit:** sk-01 sees object literals only. I grepped every `spawnSync(` under `tests/**`, and sk-02's `termOptions` is the only non-literal options argument that has a `timeout`.
   - A new non-literal options object with a timeout is a review item until the guard reads it.
5. **The stale `ru16.done` marker:** accepted. The run was not affected; the log times above are in order, after the head commit. In future orders the executor deletes its `*.done` marker before each launch.

### The start margin under `stallMs`
Accepted, on more evidence than the one direct reading.
- In all six FF3j runs the watch could settle only after `newDocumentStart` stopped reporting `pending`, that is after `Starting application` followed the new `registered` line. The new `registered` line comes after the commit.
- So "last commit to settled" (7.6 to 8.8 s) is an upper bound on `registered` → `Starting application` in **each of the six runs**.
- With the direct reading (8.5 s in S-f2) and A's start (12.1 s), the Pi's worst case so far is at least 6.8 times below 60 s. CI x64 is about 4.5 s.
- **Revisit trigger:** a CI `sw-stall.json` whose access entries show the new document still fetching its chunks (`/794`, `/665`, the `.wasm`, `/528`) in the last 10 s before the stall. That would be a slow start, not C-stall, so `stallMs` would be too tight.

### L22, U21, ADR-0005 and M6-AC8 against R11
- **M6-AC8 (`6771993`): matches R11.**
  - It accepts a `C-stall` only when followed by one committed user reload after which the app starts.
  - "The local profile opens, and the data synced under A is intact" still applies.
  - "Anything else fails" covers a second stall and a reload that does not commit.
- **ADR-0005's note: matches R11.** It says "proven" for the uncommitted case and "expected … not yet proven" for (b). It drops "the new bundle is already running".
- **U21: matches R11.**
  - It states the second shape, with its cause not established and recovery not confirmed.
  - The fix claims only the first shape.
  - Filing waits for the first `sw-stall.json`.
- **L22: (a), (b), the cause of (b), the counts, Detection and Remedy match R11 and the evidence.** Three statements go beyond it (redo item 2):
  1. **"Neither shape touches the server or what the browser has already stored."**
     - For (a), M2-AC16-03's data step shows the data intact after the user reload (RU-13, RU-15, R2 repeat1).
     - For (b), there is no such evidence. In F-b, F-e and F-g the attempt failed before the data step, and the retry ran in a fresh browser context. R11 says the old page is torn down mid-run in (b), which is why the data step matters more there.
     - Until the end-to-end proof run below, this must be stated for (a) only, and for (b) as "expected, shown by the same run".
  2. **"Signature of (b) (FL1-U09, `newDocumentStart`): the reload's navigation `GET /` …, the new page's first files and its `registered` line, then no `Starting application` for 60 s".**
     - `newDocumentStart` reads console order only: an updated-worker line, a later `registered` line, and no `Starting application` after it. The watch times the 60 s on its own clock, from the first probe that saw it pending.
     - The `GET /` and the first files are what the access logs of F-b, F-e and F-g showed. `sw-stall.json` records them, but nothing checks them.
     - The text must keep "what the test checks" separate from "what the logs showed".
  3. **"… and it is not specific to arm64"** and U21's version line "Linux arm64 and x64".
     - (a) has been seen on arm64 only (CI F-f, the Pi's R2 repeat1, the M2-S5 runs). (b) has been seen on both.
     - Say so per shape. The counts bullet is already exact.

  Nothing else in the three architect commits claims more than the evidence. I did not re-review `fc869c7`'s or `4771ae7`'s other content; it does not come from R11.

### Redo list
1. **QA executor: wo-13 and wo-14 for deviation 3** (`tests/unit/harness/selfReloadWatch.test.ts` only).
   - **`setup`:** gains `over.reloadRegisteredAfterMs?: number | null`. The default is 400, today's value, so wo-01 to wo-12 are unchanged. `null` means the reload's document never logs `registered`. When it is set, the `Starting application` line moves to that offset + 50 (unless `startAfterReload === false`).
   - **wo-13, the reload's document registers after the reload returns:** `setup(r4Stall(), load + 15_400, { reloadRegisteredAfterMs: 3_000 })`.
     - It resolves, and `r.stall?.userReload.committed` is `true`.
     - `calls.userReload` has length 1, and there is exactly one `C-stall` note.
     - `r.settledAfterMs` ≥ `calls.userReload[0] - load + 3_050`.
   - **wo-14 NEG, the reload's document never registers:** `{ reloadRegisteredAfterMs: null, startAfterReload: false }`.
     - It rejects with `/a second stall after the user's reload \(C-stall\)/`.
     - Afterwards `h.clock.t` ≥ `calls.userReload[0] + 60_000`: the reloaded document got its fresh 60 s.
   - **Run:** `selfReloadWatch.test.ts`: all 14 pass, then lint.
   - **Sensitivity S-f9** (never committed): remove the `firstSeen.delete` line. **wo-13 and wo-14 must fail** (wo-13 rejects at once as a second stall; wo-14's clock check fails), and nothing else. Revert with `git checkout`, and check the tree is clean.
   - **Logs** in `f-f/redo1/`.
   - **Commit:** `test(harness): the stalled tab's reload gets a fresh stall clock (FLAKE-1 F-g)`. The body says the code exists since `83f4b37`, so these are pinning cases, proven by S-f9 instead of a RED.
   - **Then:** `corepack yarn jest tests/unit/harness tests/integration/harness` (578 + 2) and record it in Results part 3's per-criterion table under FL1-U09.
2. **Architect: L22 (and U21's version line), docs only.** Make the three corrections in the subsection above, with no other change.

**After both,** the planner checks the two commits, then PASS-to-lead.

### CI proof the first `main` e2e must show (consolidates R7, R11 and the work orders' "After the merge")
- **The run:** the first `main` `e2e` run that contains this branch.
- **On both runners** (`ubuntu-26.04-arm`, `ubuntu-26.04`), M2-AC16-03 passes at **attempt 1**, with:
  - a `self-reload` annotation;
  - an `sw-settled` annotation;
  - `sw-timeline.json` and `sw-settled.json` in every attempt's output directory.
- The contract and e2e jobs are otherwise green, because the folded-in changes (`syncProbe`, `redactToken`, the kill signal) run there for the first time end to end.
- **If a `late-L22` annotation appears** with a pass at attempt 1, that is the late branch's end-to-end proof. Record it and its `sw-timeline-late.json`.
- **If a `C-stall` annotation appears** with a pass at attempt 1, that is the end-to-end proof of the C-stall handling and of L22 (b)'s "one manual reload". Record its `sw-stall.json` for FU-F1-6. The architect then changes "expected" to "proven" in L22, ADR-0005 and U21, and states (b)'s data claim from that run's data step.
- **The status line changes** only with those annotations. With both it reads "F-f: fixed; late branch and C-stall handling proven end to end". With one, the other stays "by unit only".
- FU-F1-4's trigger (15 `main` runs without `late-L22`) is unchanged and does not count `C-stall`.

### Reopen trigger (consolidates R7 and R11)
FLAKE-1 reopens if M2-AC16-03 fails at attempt 1, on either runner, in any of these ways:
1. after an updated-worker line that the watch did not handle, wherever the failure shows;
2. at "the page can no longer self-reload" without a `late-race` or `late-committed` verdict (a timeout with parts);
3. inside the C-stall handling (the user reload does not commit, or a second stall);
4. at "the local profile opens" after the watch has returned;
5. with `sw-timeline.json` or `sw-settled.json` missing from an attempt's output directory.

**Also:**
- Any harness hang (a run that reaches its job timeout with no output) is a HARD STOP under R4. R4's observation stays open: the kill signal hardens the suspected path but does not prove the cause.
- The `stallMs` revisit trigger above reopens FLAKE-1 too.

## Redo 1 record (QA executor, 2026-12-08): the stall clock after the user reload, wo-13 and wo-14
- **Change:** `selfReloadWatch.test.ts` only. `setup` gains `reloadRegisteredAfterMs?: number | null` (default 400, so wo-01 to wo-12 are unchanged; `null` = the reload's document never logs `registered`; otherwise `Starting application` follows at that offset + 50 unless `startAfterReload === false`).
  - **wo-13:** `reloadRegisteredAfterMs: 3_000`. Resolves, `userReload.committed` true, one user reload, one `C-stall` note, `settledAfterMs` >= reload offset + 3_050.
  - **wo-14 NEG:** `reloadRegisteredAfterMs: null, startAfterReload: false`. Rejects with the second-stall message, and `clock.t` >= reload + 60_000.
- **No RED:** the code exists since `83f4b37`; these are pinning cases, proven by S-f9 instead.
- **S-f9** (deleted the `firstSeen.delete(start.registered)` line in `selfReloadWatch.ts`, never committed): exactly wo-13 and wo-14 failed, 12 passed (`f-f/redo1/S-f9.log`). Reverted with `git checkout --`; `git status --short` was empty of the support file (`f-f/redo1/S-f9-clean.txt` lists only the test file under edit).
- **Runs:** `selfReloadWatch.test.ts` 14 passed (`f-f/redo1/u-14.log`); `corepack yarn lint` exit 0 (`f-f/redo1/lint.log`); `corepack yarn jest tests/unit/harness tests/integration/harness`: 57 suites, 580 tests passed (`f-f/redo1/harness-jest.log`).

## Planner re-check of redo items 1 and 2 (2026-12-08): PASS-to-lead
**Verdict: PASS-to-lead.** Both redo items match the order of `7dbd519`. The status line (R11) is unchanged. The CI proof and the reopen trigger above still apply.

### Redo item 1 (QA executor: `841aad3` test, `2733108` record)
- **The scope matches the order.** `841aad3` touches only `tests/unit/harness/selfReloadWatch.test.ts`, and `2733108` touches only this plan.
  - `setup` gains `reloadRegisteredAfterMs`. Its default of 400 leaves wo-01 to wo-12 byte-identical in behaviour.
  - wo-13 and wo-14 carry the ordered inputs and assertions.
  - One extra: `null` also suppresses `Starting application`. This is accepted. A document that never registers cannot start the app, and wo-14 sets `startAfterReload: false` anyway.
- **"Pinning cases proven by S-f9, not RED":** this is what the order asked for. The commit body says so.
- **S-f9** (`f-f/redo1/S-f9.log`): exactly wo-13 and wo-14 failed, and 12 passed, in the two ways the order predicted.
  - wo-13 rejected at once as "a second stall after the user's reload (C-stall)".
  - wo-14's clock check fell about 59.5 s short (`…173100` against `≥ …232600`).
  - `S-f9-clean.txt` lists only the test file that was being edited, so the support file was restored.
- **Runs:**
  - `u-14.log`: 14 passed.
  - `harness-jest.log`: 57 suites, 580 tests (578 + 2).
  - The table row for FL1-U09 is updated.
- **The lint deviation is accepted.** The order said "all 14 pass, then lint", not "lint before each commit", and the second commit is docs-only.
  - **Finding:** `redo1/lint.log` is empty and records no exit code, so it is not evidence on its own. I re-ran both checks at `964f17a`:
    - `corepack yarn lint`: exit 0 (`f-f/planner/recheck/lint.log`);
    - `selfReloadWatch.test.ts`: 14 passed, exit 0 (`f-f/planner/recheck/u-14.log`).
  - Future orders: the executor appends `exit $?` to every log.
- **Trailer:** the executor's commits name `Claude Sonnet 5.5` in `Co-Authored-By`. That is the model that actually ran them (the executor role), so no change is needed.

### Redo item 2 (architect: `964f17a`)
`964f17a` touches only `docs/architecture/ARCHITECTURE.md`, in four places, and nothing else.
1. **Data claim:** stated for (a) only, with evidence RU-13, RU-15 and R2 repeat1.
   - For (b) it reads "expected but not yet shown", and gives the reason: the attempts failed before the data step, and the retry ran in a fresh context.
   - It names its proof: the first CI `C-stall` pass, through the same data step.
2. **Signature of (b):** "what the test checks" (console order, and the watch's own clock from the first pending probe) is now separate from "what the access logs showed" (`GET /` and the first files: recorded in `sw-stall.json`, not checked).
3. **Platforms per shape:** (a) arm64 only so far, (b) arm64 and x64.
   - "Not specific to arm64" is gone from L22.
   - U21's version line follows.
   - The remaining "arm64 and x64" mentions are L20 (line 292), U21's second-shape paragraph (correct for (b)), U25 and U26. None of them comes from R11.

**Next:** the lead's review of `feat/FLAKE-1-late-reload-watch`.

## M2 close-out record (QA, 2026-12-14): L25 occurrences, the reopen trigger and M2-AC15-02
- **Why this section exists:** lead review `docs/reviews/M2-closeout-r1.md` C4.
- **Source:** the job logs of every e2e run since 2026-11-13, kept with the scripts in `~/joplin-web-app-work/ci-evidence/m2-closeout/`, plus the x64 artifacts of the three M2-AC16-03 runs below. The method is in `docs/test-plans/M2-closeout.md` §1.
- **Two of the L25 occurrences and two of the three reopen triggers** came from scheduled or `main` runs that nobody reviewed, so this is their first record.

### L25 occurrences, renumbered in run order
Every one was attempt 1 and its retry passed. No run failed `first-visit-claim` on both attempts, and the Pi count is still 0 (FL1-C01 0 of 60), so no HARD STOP. The time after each `first-visit-claim` is how long after the last navigation started version 0 activated.

| # | Run (event, date) | Runner | Classification | Earlier number |
|---|---|---|---|---|
| 1 | 47020085200 (schedule, 2026-12-03) | `ubuntu-26.04-arm` | F-d, unclassified (no diagnostic yet) | 1 |
| 2 | 47813167089 (push, 2026-12-07) | `ubuntu-26.04` | `first-visit-claim`, 21 ms | 2 (above) |
| 3 | **47832817596** (schedule, 2026-12-07) | `ubuntu-26.04-arm` | `first-visit-claim`, 15 ms | **new** |
| 4 | 48027924330 (push, 2026-12-08) | `ubuntu-26.04-arm` | `first-visit-claim`, 8 ms | STATUS "3" |
| 5 | 49036979990 (push, 2026-12-12) | `ubuntu-26.04-arm` | `first-visit-claim`, 20 ms | STATUS "4" |
| 6 | **49145487812** (push, 2026-12-13) | `ubuntu-26.04-arm` | `first-visit-claim`, 15 ms | **new** |
| 7 | 50810881928 (push, `feat/M3-S6-data-api-gateway` at `aca95e4`, 2026-12-21) | `ubuntu-26.04-arm` | `first-visit-claim`, 28 ms (`/` and `/environment.js` missing); the retry failed on L20 only, so no HARD STOP | added 2026-12-21 (`M3-S6.md` §Results). The e2e runs between 2026-12-16 and this one have not been audited, so the number is provisional |

- **Count: 6.** arm64 5, x64 1.
- **The review window**, from 47693369621, the first run with the diagnostic:
  - arm64: **4 in 19 first attempts on `main`** (21.1 %, Wilson 95 % 8.5 to 43.3 %), or 4 in 28 counting the branch runs;
  - x64: 1 in 19.
- **Above the L25 review line** (about 1 in 10) on arm64. The architect's mitigation question is the user's decision D2 in `M2-closeout-r1`.

### M2-AC15-02: the same cache-fill signature, outside the tie
M2-AC15-02 failed at "Cache Storage `v1` holds every cacheable path of the online load" in three runs, each at attempt 1 with the retry passing:
- 46141997311 (schedule, `ubuntu-24.04-arm`);
- 47646950299 (schedule, `ubuntu-26.04-arm`);
- 49129361057 (M2-S12a branch, `ubuntu-26.04`);
- **51149954918** (push, `feat/M3-S6d-gateway-budgets` at `5060e71`, 2026-12-22, `ubuntu-26.04`): **both attempts failed**, the first time for this test. Added 2026-12-22.
  - `/` was missing from `v1` after 60 s, with every other path cached and the page controlled.
  - Both traces show the L25 `N N` shape: the first `/` comes from the network, then upstream's `Reloading page to make use of updated COOP/COEP Service Worker.`, then a network-served reloaded `/` with no worker-side fetch.
  - Still unclassifiable (no diagnostic). Not L20 (`l20-scan.json` 0), and not caused by the branch (headless only). The evidence is in `~/joplin-web-app-work/ci-evidence/51149954918/`.
  - The L25 HARD STOP's wording doesn't cover M2-AC15-02, but its reason (both attempts on one runner) holds in substance, so QA asks the orchestrator to escalate. The two options are bringing M2-AC15-02 under the tie, and adding the `first-visit` diagnostic now (the open QA follow-up).

The test has no `first-visit` diagnostic, so these are ordinary failures that cannot be classified. A QA follow-up adds the diagnostic. Whether M2-AC15-02 comes under the L25 tie is the user's call.

### The reopen trigger fired three times on x64 (§"Reopen trigger")
All three are M2-AC16-03 at attempt 1, with the retry passing, on heads that contain the reopen merge `b5f373c`. Evidence: `~/joplin-web-app-work/ci-evidence/<run>/x64/test-results/e2e/output/m2-s5-upgrade-M2-S5-bundle-1313e--changes-the-service-worker-chromium/`. **The artifacts expire between 2027-01-08 and 2027-01-13.**

| Run (event) | What the evidence shows | Trigger item |
|---|---|---|
| 48354783568 (schedule, 2026-12-09, `5558e5e`) | `sw-settled.json`: settled after 7.2 s, `stall: false`. Then "the local profile opens" timed out after 60 s waiting for the `Add title` placeholder (`NoteScreen.waitOpen`, `upgrade.spec.ts:178`). The app had started (`browser-console-up.log`) | 4 |
| 49009638682 (schedule, 2026-12-12, `c22ee93`) | **The first CI C-stall.** `sw-stall.json`: "Starting application after it: missing". The user reload was applied and the watch settled after 68.7 s (`stall: true`). Then the same `Add title` timeout | 3/4 |
| 49264905186 (push, M2-S13 branch, 2026-12-14) | `Reloading page to make use of updated COOP/COEP Service Worker.` at 11:11:54. A `GET /` reached the container, but no main-frame navigation committed. The old page kept running, and the watch's verdict was `unknown`. The test ran to its 25-minute timeout (1 508 s), and no `sw-settled.json` was written. This is L22 shape (a), the uncommitted reload, **seen on x64 for the first time** | 1, 2, 5; and the wait was not bounded |

- **Status:** FLAKE-1 **meets its reopen rule**. The timing of the reopen is the user's decision D4 (`M2-closeout-r1`).
- **What has to be done before the artifacts expire**, whatever is decided: FU-F1-6, characterising the C-stall from 49009638682's `sw-stall.json`.
- **Not yet shown:**
  - the C-stall "handled and passed" proof that L22 (b), ADR-0005 and U21 wait for. 49009638682 handled the stall but failed at the next step;
  - the late-branch end-to-end proof.
- **L22 counts for the architect:** shape (b) has one handled x64 occurrence (49009638682). Shape (a) has its first x64 occurrence (49264905186).


## M2-AC15-02 `first-visit` diagnostic: first CI record (QA, 2026-12-23)
This follows §"M2-AC15-02 gets the `first-visit` diagnostic" (merged to `main` in `5278d18`). It is placed here, not at the end of the file, so that this branch merges cleanly with that section.
- **Runs:** CI on the diagnostic branch's head `ee5e38b`, before the merge: ci `51289103325` and e2e `51289111226`, both green.
- **Source:** each runner's `test-results/e2e/junit.xml` in the `test-results-e2e-ubuntu-26.04[-arm]` artifact. They are kept in `~/joplin-web-app-work/ci-evidence/51289111226/` (outside the repo).

| Runner | Test | Attempts | Duration | `first-visit` | Other annotations |
|---|---|---|---|---|---|
| `ubuntu-26.04` (x64) | M2-AC15-02 NEG | 1, passed (no retry, no failure) | 50.3 s | `worker-served (documents N N W; controller set; / cached)` | `offline-reload-error: page.reload: net::ERR_FAILED`; self-reload committed 4538 ms after the load; SW settled at 7215 ms |
| `ubuntu-26.04-arm` (arm64) | M2-AC15-02 NEG | 1, passed (no retry, no failure) | 49.4 s | `worker-served (documents N N W; controller set; / cached)` | `offline-reload-error: page.reload: net::ERR_FAILED`; self-reload committed 5363 ms after the load; SW settled at 8275 ms |
| `ubuntu-26.04` (x64) | M2-AC15-01 (context) | 1, passed | 98.8 s | `worker-served (documents N W; controller set; / cached)` | |
| `ubuntu-26.04-arm` (arm64) | M2-AC15-01 (context) | 1, passed | 102.8 s | `worker-served (documents N N W; controller set; / cached)` | |

- **Reading:**
  - Both CI runners recorded the annotation, so the diagnostic works in CI.
  - In this run, M2-AC15-02's first visit was worker-served with one more document than on the Pi (`N N W` against the Pi's `N W`): the worker's self-reload, also seen in M2-AC15-01's `N N W` shapes.
  - There is no M2-AC15-02 occurrence to classify. The count of classified M2-AC15-02 cache-fill failures stays at 0. The two of 51149954918 remain unclassified, since they predate the diagnostic.

### M2-AC15-02: first classified occurrence, both attempts (QA, 2026-12-24)
- **Run:** e2e `51442099978` (push, `feat/M4-S1a-mcp-skeleton` at `df13159`, `ubuntu-26.04` x64). The branch changes only `packages/headless`, `packages/mcp` and `packages/data-api-client`; the web bundle is the same pinned build.
- **Evidence:** the x64 artifact `test-results-e2e-ubuntu-26.04` is in `~/joplin-web-app-work/ci-evidence/51442099978/x64-SSGD/a/`, with `MANIFEST-x64.sha256`. It expires on 2027-01-22. Each attempt's `error-context.md`, `browser-console-*.log` and `trace-*.zip` are under `test-results/e2e/output/m2-s5-offline-*`.
- **Results:**
  - M2-AC15-02 failed both attempts at "Cache Storage `v1` holds every cacheable path of the online load". Only `/` was missing; the 60 s poll is unchanged.
  - M2-AC15-01 failed attempt 1 the same way, and its retry passed with `worker-served (documents N W; controller set; / cached)`.
  - arm64 had no failure in this run.

| Attempt | `first-visit` | Self-reload line after "registered" | Version 0 activated after the reload navigation started |
|---|---|---|---|
| M2-AC15-01 attempt 1 | `first-visit-claim (documents N N; controller set; / not cached; last document (the 2. main-frame document) not served by the worker …)` | 0 ms (23:15:32.212, same millisecond) | 6 ms |
| M2-AC15-02 attempt 1 | the same, `N N` | 5 ms (23:19:29.459 → .464) | 7 ms |
| M2-AC15-02 attempt 2 (retry) | the same, `N N` | 1 ms (23:21:25.152 → .153) | 4 ms |

**What the diagnostic tells us about the cause:**
1. **M2-AC15-02's cache-fill failure is L25's mechanism (H-d), not a separate defect.** Every failed attempt, in both tests, has the same shape:
   - the first `/` comes from the network, with no worker yet;
   - upstream's COOP/COEP worker registers;
   - upstream's page reloads at once (`Reloading page to make use of updated COOP/COEP Service Worker.`, 0 to 5 ms after `registered`);
   - the reload navigation starts **4 to 7 ms before** worker version 0 activates.
   A navigation is only intercepted by a worker that is active when it starts, so the second `/` is network-served too. The worker never sees a request for `/`, so it never puts `/` into `v1`. It later claims the page (controller set), which is why every other path is cached and the page looks controlled.
2. **The window is a few milliseconds, and the passing runs sit on the other side of it.** In the passing runs (`N W` or `N N W`), the worker is active before the reload starts and serves the last document.
3. **Not a cache write, a poll or a harness fault.** No request for `/` reached the worker, so no length of poll could pass. Only another online navigation served by the worker would cache `/`, and R1 keeps that banned. The criterion is unchanged.
4. **Both attempts on one runner is consistent with chance.** Since `m2-done`, M2-AC15-02 failed at attempt 1 on x64 in 9 runs out of about 65 (§"M3 close-out audit" and its top-up), about 14 %. If the attempts are independent, two in a row is about 2 %, so about 1.4 such runs are expected in about 70. Two have been seen (51149954918 and this one). That is not enough to show the attempts are correlated.
5. **The x64 skew holds:** arm64 has had 0 M2-AC15-02 cache-fill failures since `m2-done`. This shows only that the race is lost more often on the x64 runners. The diagnostic times the activation; it doesn't say why.

**Status under the decisions:**
- **M2-AC15-02 (outside the tie):** this is the **first classified occurrence**. That makes 2 both-attempts runs (51149954918, unclassified; 51442099978, `first-visit-claim`) and 10 x64 runs in all since `m2-done` (9 before plus this one), 0 on arm64.
  - The user's decision of 2026-12-23 holds: the failure is recorded, stays red, is never re-run to green, and there is **no HARD STOP**.
  - The classification answers the open question in §"M2-AC15-02: the same cache-fill signature, outside the tie". It is the L25 race, so bringing M2-AC15-02 under the L25 tie, or under R3's option 2 for both tests, is now a decision on evidence. That decision is the user's, through the orchestrator.
- **L25 (M2-AC15-01):** occurrence **11**, qualifying (`first-visit-claim` at the cache-fill poll, attempt 1, retry passed on the same runner). **No HARD STOP:** the HARD STOP needs both attempts on one runner. **The total is now 11: arm64 6, x64 5.**

### M3 close-out audit (QA, 2026-12-23): artifacts collected, and the FLAKE-1 area since `m2-done`
- **49009638682 arm64 is collected:** `test-results-e2e-ubuntu-26.04-arm` (698 files, 49 MB; it expires 2027-01-11) is in `~/joplin-web-app-work/ci-evidence/49009638682/arm64/`, with `MANIFEST-arm64.sha256` beside it. It holds M2-AC16-03's `sw-settled.json` and `sw-timeline.json`. Its x64 copy was collected earlier (`…/x64/`). This closes the collection item of §"FLAKE-1 reopened". FU-F1-6 still has to be done.
- **The audit:** every e2e run from 2026-12-16 to 2026-12-23 was swept. Method and counts are in `docs/test-plans/M3-closeout.md` §3. In short, for this file:
  - **L25 (M2-AC15-01 `first-visit-claim`):** 3 occurrences that were not recorded, all x64 and at attempt 1 with the retry passing:
    - 49843179065 (the M3-S1 branch);
    - 50537473329 (the M3-F4 branch);
    - 51284171398 (`main`).

    All three read `documents N N; controller set; / not cached`. With occurrence 7 (50810881928, arm64, attempt 1), that is 4 since `m2-done`. **The total is now 10: arm64 6, x64 4.** No run failed `first-visit-claim` on both attempts, so there is **no HARD STOP**. 50810881928's retry failed on L20 only; its block was re-read.
  - **M2-AC15-02's cache-fill failure (outside the tie):** 7 x64 runs, 0 on arm64:
    - at attempt 1 with the retry passing: 50329773869 and 50556492166 (branches), and 50775273915, 51032920513 (nightly), 51084933917 and 51145139569 (`main`);
    - on both attempts: 51149954918 (already recorded).

    All are before the diagnostic (`5278d18`), so none can be classified. That is 7 of 60 x64 first attempts (11.7 %).
  - **The reopen trigger (M2-AC16-03 at attempt 1, retry passing):** 4 more, all x64:
    - 50410070894, 50782762890 and 51284171398: `the local profile opens` timed out at 60 s on `Add title` after the worker update, the 48354783568 shape (item 4);
    - 51019933279: the worker update verdict was `unknown` (the reload was requested, but no main-frame navigation committed within 60 s), the 49264905186 shape.

    Their `sw-settled.json` files are in each run's x64 artifact. They expire from about 2027-01-17; collecting them is a follow-up (`M3-closeout.md` §4).
  - **Top-up (same day):** two more M2-AC15-02 cache-fill failures on x64 at attempt 1, with the retry passing:
    - 51320423126 (the M3-S9 branch, `aef3bb8`);
    - 51306718797 (the `main` nightly, `a7447fb`).

    Both heads predate the diagnostic, so neither can be classified. **That makes 9 x64, 0 arm64** since `m2-done` (`M3-closeout.md` §3.3).
  - **Ordinary failures, not counted:** 50528549342 (the M3-F4 branch, both runners). M2-AC6, M2-AC15-01 and M2-AC16-03 failed on both attempts with `fetch failed (ECONNREFUSED)` from the Data API probe, the port defect M3-F4 fixed.

### Correction after the close-out review (`M3-closeout-r1` C1, QA, 2026-12-23): a fifth x64 trigger, and a new shape
- **Nightly 51306718797** (`main`, `a7447fb`, `ubuntu-26.04`): M2-AC16-03 failed at attempt 1 after **1407 s** (23.5 min) with the verdict `unknown`:
  - (i) a reload navigation was requested after the line: seen;
  - (ii) afterwards the old version went redundant and the new one activating or activated: **missing**;
  - (iii) no main-frame navigation committed within 60 s: seen.

  The gated step then hit its 3300 s budget (`Timed out waiting 3300s for the test suite to run`). So the retry never ran (Playwright: `1 did not run`), and the nightly is red.
- **Count:** this is a reopen-trigger occurrence (an attempt-1 failure inside the late branch). **x64 since `m2-done`: 5, arm64 0.** The close-out first read this run as 0.
- **New shape:** an attempt that lasts about 9 times as long as M2-AC16-03's usual run (about 160 s) and so takes the retry's budget with it. The earlier `unknown` occurrence (51019933279) failed inside the normal time. FU-F1-4 and the watch's bound (§"FLAKE-1 reopened", "bound the watch for the uncommitted-reload case") are the open items this belongs to. The artifact of the run (`test-results-e2e-ubuntu-26.04`) holds `sw-*.json`. It expires around 2027-01-21 and is on the collection list in `M3-closeout.md` §4.

## FLAKE-1 reopened (user decision 2026-12-16, M2 milestone review)
- **Reopened now, QA owner, alongside M3's first story** (`docs/backlog/STATUS.md`, "User decisions 2026-12-16"). The trigger is the three x64 runs in "M2 close-out record" above.
- **First, whatever else is scheduled:** collect the artifacts of 49009638682 (the first CI C-stall, `sw-stall.json`, for FU-F1-6) and of 48354783568 and 49264905186 before **2027-01-08**. The x64 copies are already in `~/joplin-web-app-work/ci-evidence/<run>/x64/` (downloaded 2026-12-14); the arm64 artifacts of those runs are not.
- **Scope for the reopened plan:**
  - classify the three failures;
  - bound the watch for the uncommitted-reload case (49264905186 waited 25 min);
  - FU-F1-4, FU-F1-5 and FU-F1-6;
  - the FLAKE-1 r2 lead minors.
- **L25 is not reopened:** the user did not select it. Its tie stays as written, and M2-AC15-02 is not brought under it. Adding the `first-visit` diagnostic to M2-AC15-02, so that its failures can at least be classified, stays a QA follow-up.
- **No new trigger in the `main` runs after the close-out data:** 49278873188 (push), 49372849270 and 49672125360 (nightlies) had no M2-AC16-03, M2-AC15-01 or M2-AC15-02 failure on either runner.

## FL1-C01 in the scheduled nightly (CC-CHAR, QA, 2026-12-16)
- FL1-C01 now runs in the nightly's own `e2e-characterisation` step on both runners, pending the ci-cd change of `docs/test-plans/CC-CHAR.md` (D1, D2).
  - This answers the point "No CI characterisation run is requested now" above: the user asked for it on 2026-12-16.
  - It asserts its controls only, as before. The 30 rows and their classes per runner go into the L25 record here (CC-CHAR D6).
- **Duration watch:** 13.5 to 16 min on the Pi against a 25-min timeout.
  - A CI run over 12.5 min is a QA review item.
  - Over 20 min is a hard stop: QA rules on N before the next nightly.

## M2-AC15-02 gets the `first-visit` diagnostic (user decision 2026-12-23, "Diagnose, then merge")
- **The decision:** after e2e 51149954918 (M2-AC15-02 failed its cache-fill poll on both x64 attempts; §"M2-AC15-02: the same cache-fill signature, outside the tie"), the user chose on 2026-12-23 to **add L25's first-visit diagnostic to M2-AC15-02 now (test-only)** and to merge M3-S6d (`5b7a0df`). **No HARD STOP.**
- **Unchanged:** the L25 tie (it still qualifies M2-AC15-01 only), and M2-AC15-02 is not brought under it. A future M2-AC15-02 cache-fill failure is recorded here with its classification, stays visible as red or flaky, and is never re-run to green.
- **The change** (branch `fix/FLAKE-1-ac15-02-diagnostic`; `tests/e2e/m2-s5/offline.spec.ts` and a comment in `tests/e2e/support/upgradeFlows.ts`):
  - M2-AC15-02 starts with `startUnlocked(…, 'neg', { recordFirstVisit: true })`, as M2-AC15-01 does. That records the context's main-frame documents and the page's CDP service-worker timeline.
  - A cache-fill failure in `waitForCacheFilled` is rethrown with ` | first-visit: <outcome> (<parts>)` and a `first-visit` annotation. This is the existing WO-F2c wrapper, unchanged, which applies whenever the recorder is on.
  - After a successful online step, the `first-visit` annotation is recorded and the recorder is stopped before the cache is deleted, exactly as in M2-AC15-01's online step.
  - **It never decides pass or fail:**
    - no assertion was added, changed or weakened;
    - the poll's timeout, paths and step order are the same;
    - R1's bans hold (no extra online reload, no longer or repeated poll, no dropped path).
- **Run on the Pi** (arm64, 1 worker, the pinned v3.7.21 bundle from `e2e` 51149954918's `web-bundle` artifact, checked against `SHA256SUMS`):
  - command: `NOTESTEAD_WEB_ARTIFACT=… corepack yarn playwright test tests/e2e/m2-s5/offline.spec.ts --workers=1`;
  - result: 2 passed in 16.7 min (`test-results/flake1-ac1502-qa/offline.log`, gitignored);
  - M2-AC15-01 passed (5.4 min), with `first-visit: worker-served (documents N N W; controller set; / cached)`;
  - M2-AC15-02 passed (1.9 min), with `first-visit: worker-served (documents N W; controller set; / cached)` and `offline-reload-error: page.reload: net::ERR_FAILED`.
- **Not exercised on the Pi:** the failure branch (a real cache-fill miss), which is rare on the Pi. It is the same code path M2-AC15-01 has used in CI since 47693369621, and it classified occurrences 2 to 7.
- **Lint:** exit 0.
- **Next:** CI runs of this branch and of `main` record M2-AC15-02's `first-visit` annotation on both runners. QA adds classified M2-AC15-02 occurrences to the list above.


## M2-AC15-02 folded into the L25 tie (user decision 2026-12-24)
- **The decision** (`docs/backlog/STATUS.md`, "User decision 2026-12-24"): M2-AC15-02 comes under the L25 tie. From now on, a failure of **M2-AC15-01 or M2-AC15-02 on both attempts on one runner** in one CI run is a **HARD STOP**.
- **Before the decision:** e2e `51442099978` (`df13159`, x64, both attempts, `first-visit-claim`; §"M2-AC15-02: first classified occurrence") came first. It stays recorded as M2-AC15-02's first classified occurrence and is **not** counted as a HARD STOP.
- **How QA applies the tie to M2-AC15-02**, the same as for M2-AC15-01:
  - **What qualifies:** a failure at its cache-fill poll whose message and `first-visit` annotation carry `first-visit-claim`, with nothing else failing in that test except a qualifying L20 failure, which is counted under L20.
  - **What doesn't qualify:** a failure with `worker-served` or `other`, or anywhere else in the test. That is an ordinary failure and is investigated.
  - **A qualifying failure** is recorded as an L25 occurrence, with the run, the runner, the test, the attempt and the annotation's parts. It stays visible as red or flaky and is never re-run to green. R1's bans hold for both tests: no extra online reload, no longer or repeated poll, no dropped path.
- **Numbering:** one L25 list for both tests, with the test named in each row. The all-time count stays 11 (arm64 6, x64 5) for M2-AC15-01. M2-AC15-02's classified occurrences start at 1 (`df13159`, both attempts, before the decision). Its 10 earlier unclassified x64 cache-fill failures since `m2-done` stay as recorded and are not renumbered.
- **For the architect (not blocking):** the L25 tie text in `docs/architecture/ARCHITECTURE.md` (L25, "Test-run policy") still names M2-AC15-01 only, and it is the architect's file. QA asks for it to be amended to the decision. One clause needs a ruling: does the "second Pi occurrence" HARD STOP count M2-AC15-02's Pi occurrences too? Until it is ruled, QA counts Pi occurrences of both tests and reports each one at once, as the tie already asks.

## M4 close-out (QA, 2026-12-26): L25 occurrences and FLAKE-1 triggers since `m3-done`
These come from the sweep of 46 e2e runs (`M4-closeout.md` §3), and are listed in date order. Each one is `first-visit-claim` at the cache-fill poll with nothing else failing in the test, at attempt 1 with the retry passing, unless the row says otherwise.
- **M2-AC15-01** (continuing the count):
  - #11 51442099978 x64 (recorded);
  - #12 51718829725 x64, on `main`;
  - #13 51761694802 x64;
  - #14 51775581298 x64;
  - #15 51782755261 arm64;
  - #16 51797454511 arm64;
  - #17 51906960834 arm64;
  - #18 51911969856 x64.
  - **All-time:** 18, arm64 9 and x64 9.
- **M2-AC15-02** (classified):
  - #1 51442099978 x64, both attempts, before the decision (recorded);
  - #2 51741178879 arm64;
  - #3 51761694802 arm64;
  - #4 51782755261 x64;
  - #5 51875811900 x64, on `main`;
  - #6 51890230871 x64;
  - #7 51942858800 arm64, on `main` (`240baa1`).
  - #2 and #3 are the first M2-AC15-02 failures ever on arm64.
- **HARD STOP:** not met. No both-attempt failure after 2026-12-24, and no Pi run.
- **Review line:** M2-AC15-01 on x64 is at 5 in 46 first attempts (10.9 %), above about 1 in 10. That is for the M4 milestone review (`M4-closeout.md` D-1).
- **FLAKE-1 triggers (M2-AC16-03 attempt 1):**
  - 51562565200 arm64: `unknown` at 145 s, the retry passed. M3 had no arm64 trigger.
  - 51851522763 x64: attempt 1 hung 1509 s until the test timeout, with verdict `unknown`, and the step's 3300 s budget cut the retry off. This is the swPhase hang, in the same family as H-COI-HANG.
  - 51897331182 x64: `unknown` at 137 s, the retry passed.
- **Artifacts kept** (`MANIFEST-*.sha256` beside each):
  - the M3 x64 trigger runs (§"M3 close-out audit") are now in `~/joplin-web-app-work/ci-evidence/<run>/x64-flake1/`;
  - the three M4 trigger runs are in `…/<run>/<runner>-e2e/`.
  - FU-F1-4 to FU-F1-6 stay open.
