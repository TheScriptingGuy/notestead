# FLAKE-1 work orders

These orders implement `docs/test-plans/FLAKE-1.md`. Read its findings F-a to F-d and decisions D1 to D4 first. All orders are for the **QA executor (Sonnet)**. Rulings R1 to R4 (plan, 2026-12-06) added WO-F2b and WO-F2c and extended WO-F3. No senior-engineer or ci-cd work is indicated.

## Sequence
| # | Order | Commits | Gate to the next |
|---|---|---|---|
| 0 | WO-0 pre-flight | none | clean state, versions recorded |
| 1 | WO-F1a RED: FL1-U01 | `test(harness)` | fails for the stated reason |
| 2 | WO-F1b GREEN: the late-race classification and FL1-E01 | `test(harness)`, `test(e2e)` | unit green; M2-AC16-01 and -03 green twice on the Pi |
| 3 | WO-F2 characterisation of F-d (FL1-C01, trace reading) | `test(harness)` | the record, then **HARD STOP** for the planner (Q1) |
| 4 | WO-F2b RED: FL1-U02 (ruling R1, 2026-12-06) | `test(harness)` | fails for the stated reason |
| 5 | WO-F2c GREEN: `classifyFirstVisitCache`, FL1-E02 diagnostic, FL1-C01 rerun | `test(harness)`, `test(e2e)` | unit green; M2-AC15-01/-02 green twice on the Pi; S2 fails as stated |
| 6 | WO-F3 record, F-c trace comparison, S1 hang, RU-16 | `docs(test-plans)` | planner check |

## Rules
Part A's rules of `docs/test-plans/M2-S7-work-orders.md` apply (trailers, commit subjects, paths, RED-first, no sleeps, no `.only`/skip, never weaken an assertion, one heavy job at a time, 1 worker, never download a browser, keep the test images). In addition:
- **Branch:** `feat/FLAKE-1-sqlite-attempt1`.
- **Paths:** `tests/**`, `docs/test-plans/FLAKE-1*.md` (`## Results` and `## Findings (executor)` only).
- **`offline.spec.ts`:** only the diagnostic of WO-F2c may change in it (ruling R1). Not allowed: an extra online reload, a longer or repeated cache-fill poll, dropping `/` (or any path) from the wanted paths, a `try`/`catch` that turns the failure into a pass, any change to M2-AC15-02. Anything else waits for the architect's ruling on Q2b (R3) and a new planner order. *(Ruled 2026-12-06: L25; no further change to `offline.spec.ts` is ordered; a `first-visit-claim` failure is handled under the L25 tie, see `FLAKE-1.md`, "FL1-E02 handling under L25".)*
- **The L20 tie applies to every run:** a qualifying SQLite failure is recorded, never re-run to get green; a third occurrence in one run is a HARD STOP.
- **RU-16 before handing back:** `corepack yarn test:acceptance` (full), `corepack yarn lint` and `corepack yarn jest tests/unit/harness tests/integration/harness` pass on the Pi at the head, logs under `test-results/verify/flake-1/`.
- Run environment: as M2-S7 Part A (`NOTESTEAD_WEB_ARTIFACT`, `NOTESTEAD_KEEP_IMAGE=1`, `run`, `e2e_pre`), with logs under `test-results/verify/flake-1/<order>/`.

## WO-0 pre-flight
`git status` clean on `feat/FLAKE-1-sqlite-attempt1`; Playwright 1.61.1 with chromium-1228; no leftover test stack (report one you did not start). Copy nothing from `~/joplin-web-app-work/ci-evidence/` into the repo; read it in place.

## WO-F1a RED (FL1-U01)
In `tests/unit/harness/swTimeline.test.ts`, new cases against an exported `classifyLateSelfReload(events, accessEntries, lines, classifiedAt, windowMs)` in `tests/e2e/support/swTimeline.ts` (or the same cases against an extended `classifySelfReload`; say which in the record):
- the F-b timeline (synthetic, from `browser-console-up.log` times: load at t=0, the app synced by +4.2 s, an updated-worker line at +4.7 s after `classifiedAt` = +1 s, a `register` but no main-frame navigation committed and no `GET /` within the window) → `late-race`;
- the same with a committed main-frame navigation and a `GET /` after the line → `late-committed`;
- no updated-worker line after `classifiedAt` → `none`;
- two updated-worker lines after `classifiedAt` → `late-twice` (the test fails on it);
- every existing `classifySelfReload` case unchanged.

RED reason: the export does not exist. Commit `test(harness): FLAKE-1 late self-reload classification (RED)`.

## WO-F1b GREEN (FL1-E01)
1. Implement `classifyLateSelfReload` (pure; reuses the timeline types).
2. In `tests/e2e/m2-s5/upgrade.spec.ts`, path B2 only:
   - record `classifiedAt` when the step "the worker was updated" ends;
   - the step "the local profile opens" waits for the Sidebar **or** a late updated-worker line (one `waitFor`, bounded by `appStartTimeoutMs`); on a late line, classify after the window (60 s, as the early race) and, on `late-race`, apply `userReload` once (the documented L22 action), assert it committed, and annotate `late-L22` with its parts; on `late-committed`, annotate and go on; on `late-twice`, fail;
   - the rule "at most one updated-worker reload line" is asserted over the whole test (from `consoleMark` to the end of the step), in addition to where it is today;
   - nothing in the data step changes.
3. Run: `e2e_pre; T=60m run test-results/verify/flake-1/f1/ac16.log corepack yarn playwright test tests/e2e/m2-s5/upgrade.spec.ts`, twice. Record each run's annotations (`self-reload`, `user-reload`, `late-L22`). A late race may or may not occur locally; that is fine: the unit test is the proof of the decision, the E2E runs are the proof that nothing else changed.
4. **Sensitivity (temporary, never committed):** make `classifyLateSelfReload` always return `late-twice`; M2-AC16-03 must fail at the new assertion. Revert.

Commits: `test(harness): classify a late worker self-reload (FLAKE-1 F-b)`; `test(e2e): M2-AC16-03 handles a late L22 self-reload (FLAKE-1 F-b)`.

**Stop:** an existing `swTimeline.test.ts` case changes outcome; M2-AC16-01 changes behaviour; any SQLite failure other than one L20 occurrence.

## WO-F2 characterisation of F-d
1. **Trace reading** (no repo change): open `trace-off.zip` of F-d (`~/joplin-web-app-work/ci-evidence/47020085200/test-results-e2e-ubuntu-26.04-arm/test-results/e2e/output/m2-s5-offline-…-chromium/`) by unzipping it into a scratch directory under `~/joplin-web-app-work/spikes/FLAKE-1/` (never into the repo) and reading its event files (`*.trace`, `*.network`: JSON lines). Report, with timestamps relative to the first navigation: every main-frame navigation; for each `GET /` whether it was served by the worker; the first moment `navigator.serviceWorker.controller` was set (the `swController` poll's evaluation results); the worker's version states if present. Compare with the retry's trace in the same artifact if it is there, or with F-c's trace (x64, both reload lines expected).
2. **FL1-C01** `tests/e2e/harness/first-visit-cache.spec.ts`, tag `@characterisation` (so it runs only with `NOTESTEAD_CHARACTERISATION_TESTS=1`, strategy and M2-S5 RU-25): on one extra `web` (`extraWebs.start({ role: 'web-extra' })`), N = 30 fresh contexts (`appContexts.open`, then closed), each waits until the app's sync wizard shows (no login), then records: the two reload lines (present or not), the controller, whether the `/` document request was `fromServiceWorker`, and `swCacheKeys` contains `/` after a bounded `expect.poll` (30 s). Attach one JSON with the 30 rows and the counts. Assertions: only the control (every visit with both reload lines has `/` cached) and that 30 rows were recorded; never the rate. Commit `test(harness): first-visit cache characterisation (FLAKE-1 F-d)`.
3. Run once on the Pi: `NOTESTEAD_CHARACTERISATION_TESTS=1`, `e2e_pre; T=90m run test-results/verify/flake-1/f2/first-visit.log corepack yarn playwright test tests/e2e/harness/first-visit-cache.spec.ts`.
4. **HARD STOP** after the run: append the trace findings and the counts to `## Results` and report. The planner answers Q1 and decides with the architect (Q2b); do not change `offline.spec.ts`.

## WO-F2b RED (FL1-U02)
In `tests/unit/harness/swTimeline.test.ts`, new cases against an exported `classifyFirstVisitCache(input)` in `tests/e2e/support/swTimeline.ts`, `input` = `{ documents: { fromServiceWorker: boolean; t: number }[]` (the main-frame documents of the online phase in order, `t` = when its navigation started, from the CDP `frameStartedLoading`/`frameRequestedNavigation` events), `events: SwEvent[]`, `controlled: boolean`, `rootCached: boolean }`, returning `{ outcome: 'first-visit-claim' | 'worker-served' | 'other'; parts: string[] }`:
- the F-d timeline (synthetic, from the trace: documents `N` at 0 and `N` at +123 ms; a version `activated` at +130 ms; controlled; `/` not cached) → `first-visit-claim`; its parts name the last document, the activation time relative to it, and the controller;
- `N W` and `N N W` (the Pi's two normal patterns), `/` cached → `worker-served`;
- `N N`, controlled, `/` not cached, the version `activated` 500 ms **before** the last navigation started → `other` (H-d refuted: the worker was active and still did not serve the document);
- `N N`, controlled, `/` not cached, no `activated` event at all → `other` (strict: no signature, no verdict);
- `N N` with `controlled: false` → `other`;
- every existing case in the file unchanged.

RED reason: the export does not exist. Commit `test(harness): FLAKE-1 first-visit cache classification (RED)`.

## WO-F2c GREEN (FL1-E02, FL1-C01 rerun)
1. Implement `classifyFirstVisitCache` (pure; `slack` as in the file). An activation counts for H-d when it is at or after the last document's navigation start minus `slack`.
2. **The seam:** the `off` context must be recorded from before its first navigation. `startUnlocked` (`tests/e2e/support/upgradeFlows.ts`) opens the context, then navigates; give it an **optional** parameter (default off) that starts `recordSwTimeline(ctx.page)` between `appContexts.open` and `openUnlockedWebApp` and returns the recorder on `Started`. No other caller changes behaviour (M2-AC16-* do not pass it). Confirm `watchDocuments` is already active on that context (FL1-C01 uses `documentPolicies`); say so in the record.
3. **`offline.spec.ts`, M2-AC15-01 only:** pass the option; wrap the `Cache Storage v1 holds every cacheable path` poll so that **if it fails**, the same error is thrown again with ` | first-visit: <outcome> (<parts>)` appended, and annotate `first-visit` with the outcome and parts; **if it passes**, annotate `first-visit` too (expected `worker-served`). The outcome never decides pass or fail. Stop the recorder at the end of the online step. Nothing else in the file changes (see Rules).
4. **FL1-C01:** record the same CDP timeline per visit and add `firstVisit` (the classifier's outcome) to each row and the counts. The control gains one line: no visit with `/` cached is classified `first-visit-claim`. Run it once on the Pi (`NOTESTEAD_CHARACTERISATION_TESTS=1`, `T=90m`, log `f2c/first-visit.log`): the real-data negative control of the classifier; it also shows whether the recorder changes the 30/30 picture (report it if it does: that is a finding, not a pass).
5. **M2-AC15-01/-02:** `e2e_pre; T=60m run test-results/verify/flake-1/f2c/ac15.log corepack yarn playwright test tests/e2e/m2-s5/offline.spec.ts`, twice; record the `first-visit` annotation of each run.
6. **Sensitivity S2 (temporary, never committed):** make the cache-fill poll want an extra path that is never cached (for example `'/__flake1_s2__'`). M2-AC15-01 must fail at that poll, after 60 s, with the message carrying `first-visit: worker-served` (or `other`), never `first-visit-claim`. Revert with `git checkout`; `grep -r __flake1_s2__ tests` finds nothing.

Commits: `test(harness): classify a first visit the worker did not serve (FLAKE-1 F-d)`; `test(e2e): M2-AC15-01 reports the first-visit cache state (FLAKE-1 F-d)`; FL1-C01's change may go with the first.

**Stop:** an existing unit case changes outcome; M2-AC15-01 or -02 fails twice in a row on the Pi; FL1-C01 gives any `first-visit-claim` row (that is the first reproduction on the Pi: stop and report, with the row and its trace); any SQLite failure other than one L20 occurrence.

## WO-F3 record
1. **F-c trace comparison** (no repo change; WO-F2 step 1 asked for it and the record used no comparison trace): unzip F-c's `trace-off.zip` (`~/joplin-web-app-work/ci-evidence/47067901271/test-results-e2e-ubuntu-26.04/test-results/e2e/output/m2-s5-offline-M2-S5-offlin-15ff2-line-edit-syncs-once-online-chromium/`, CI x64, the test body passed) into `~/joplin-web-app-work/spikes/FLAKE-1/fc-trace/` and report, as for F-d: the main-frame documents (`N`/`W`), the reload lines, whether `/` was in `v1`. Expected `N W` or `N N W`; anything else is a finding.
2. **The S1 hang** (plan R4): read `test-results/verify/flake-1/f1/S1.log` and whatever was noted when its stack was cleaned up; record the last thing it did (globalSetup, stack start, image build, browser launch, test body) and a cause if one shows. A cause in `tests/**` is a finding for the planner; none found is recorded as an open observation.
3. **RU-16** at the head: `corepack yarn test:acceptance` (full), `corepack yarn lint`, `corepack yarn jest tests/unit/harness tests/integration/harness`; logs under `test-results/verify/flake-1/f3/`. A hang of the S1 kind here is a HARD STOP.
4. Append to `## Results` in `docs/test-plans/FLAKE-1.md` (a part 2, dated): per item the command, duration, log path and outcome; the WO-F2b RED log; S2's result; FL1-C01's new counts with the `firstVisit` column; the two M2-AC15 runs' annotations; items 1 to 3. Commit `docs(test-plans): FLAKE-1 executor record`. Stop and report.

## After the merge (QA, not the executor's order)
The first `main` e2e run that contains this branch: M2-AC16-03 on `ubuntu-26.04-arm` passes at the first attempt (any `late-L22` annotation recorded), and M2-AC15-01 on both runners carries a `first-visit` annotation. Recorded in the plan (ruling R2); a first-attempt failure with the F-b signature reopens FLAKE-1.
