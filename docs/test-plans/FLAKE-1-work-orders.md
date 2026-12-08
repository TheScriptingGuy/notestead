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

---

## Reopened: F-f (2026-12-07)
These orders implement "Reopened plan: F-f" in `docs/test-plans/FLAKE-1.md`. Read its evidence table and D5 to D7 first. All orders are for the **QA executor (Sonnet)**. No senior-engineer or ci-cd work is indicated.

### Sequence
| # | Order | Commits | Gate to the next |
|---|---|---|---|
| 0 | WO-FF0 pre-flight | none | clean state, versions recorded |
| 1 | WO-FF1 RED: FL1-U01 (F-f), FL1-U03, FL1-U07 | `test(harness)` | fails for the stated reasons only |
| 2 | WO-FF2 GREEN harness: `selfReloadSettled`, `swRegistrationState`, `updateCheck` | `test(harness)` | unit green, S-f1 failed as stated and reverted |
| 3 | WO-FF3 E2E (stopped at R2, 2026-12-07; resumed at 3a): M2-AC16-03 watches until the page can no longer self-reload | `test(e2e)` | R1 and R2 green on the Pi, S-f2 failed as stated and reverted |
| 3a | WO-FF3a RED: FL1-U03′, (ii) by console order (ruling R5, after the WO-FF3 stop) | `test(harness)` | only fl1-u03-11 and -14 fail, as stated |
| 3b | WO-FF3b GREEN: D5′ (ii) | `test(harness)` | unit green, S-f1b failed as stated and reverted |
| 3c | WO-FF3c RED: FL1-U08, `watchSelfReload` (ruling R7) | `test(harness)` | all 7 wo-* cases fail on the stub, as stated |
| 3d | WO-FF3d GREEN: the extraction, wired into M2-AC16-03 | `test(harness)`, `test(e2e)` | unit and lint green, S-f6 failed as stated and reverted |
| 3e | WO-FF3e: WO-FF3 items 7 to 10 re-run (stopped at R1, 2026-12-07: rulings R9, R10) | none (record only) | R1 and R2 green on the Pi, S-f2 failed as stated and reverted |
| 3f | WO-FF3f RED: C′, a same-stream anchor for the reload's `GET /` (FL1-U01″, FL1-U07′; ruling R9) | `test(harness)` | only the cases named RED fail, as stated |
| 3g | WO-FF3g GREEN: C′ in `parseAccessLog`, `classifySelfReload`, `classifyLateSelfReload` | `test(harness)` | unit and lint green, S-f7 failed as stated and reverted |
| 3h | WO-FF3h RED: FL1-U09, the self-reloaded document must start the app (C-stall; ruling R11) | `test(harness)` | only the cases named RED fail, as stated |
| 3i | WO-FF3i GREEN: `newDocumentStart`, the stall handling in `watchSelfReload`, `stallMs` in the spec | `test(harness)`, `test(e2e)` | unit and lint green, S-f8 failed as stated and reverted |
| 3j | WO-FF3j: WO-FF3e re-run (R1, R2, S-f2), logs in `ff3j/` | none (record only) | R1 and R2 green on the Pi, S-f2 failed as stated and reverted |
| 4 | WO-FF4 RED / WO-FF5 GREEN: FU-S9-1 (FL1-U04) | `test(harness)` ×2 | RED as stated, then green |
| 5 | WO-FF6 RED / WO-FF7 GREEN: `redactToken` (FL1-U05) | `test(harness)` ×2 | RED as stated, then green |
| 6 | WO-FF8 RED / WO-FF9 GREEN: `spawnSync` SIGKILL (FL1-U06) | `test(harness)` ×2 | RED lists the call sites, then green; S-f5 failed as stated and reverted |
| 7 | WO-FF10 RU-16 and the record | `docs(test-plans)` | planner check |

### Rules
The rules at the top of this file apply, with these changes:
- **Branch:** `feat/FLAKE-1-late-reload-watch`.
- **Logs:** `test-results/verify/flake-1/f-f/<order>/`, for example `f-f/ff3/r1.log`.
- **Allowed paths:** `tests/**` and `docs/test-plans/FLAKE-1*.md`. In the docs you may write only `## Results part 3` and `## Findings (executor)`.
- **`offline.spec.ts` is not touched.** FU-F1-2 is not in these orders.
- **Unit runs name the test files.** For example `corepack yarn jest tests/unit/harness/swTimeline.test.ts tests/unit/harness/accessLog.test.ts`.
- **`yarn test:acceptance` does not take a directory.** RU-16 runs it without arguments (the full suite).
- **After every run, copy that run's `junit.xml` and output directory** into the run's log directory before the next run starts. The JUnit file is overwritten by the next run; WO-F2c lost one run's annotation this way.
- **The L20 and L25 ties apply.** A qualifying occurrence is recorded and never re-run to get green.
- **HARD STOP:** a run with no output for its whole `T` bound (R4).

Run environment, as M2-S7 Part A:

```
cd /home/wessell/Joplin-Web-App
export NOTESTEAD_WEB_ARTIFACT=$HOME/joplin-web-app-work/ci-evidence/44916780204/extracted/web-bundle-v3.7.21
export NOTESTEAD_KEEP_IMAGE=1
run() { log=$1; shift; mkdir -p "$(dirname "$log")"; s=$(date +%s); LANG=C.UTF-8 timeout "${T:-100m}" "$@" > "$log" 2>&1; c=$?; echo "# duration $(( $(date +%s) - s )) s; exit $c" >> "$log"; return $c; }
e2e_pre() { [ -d test-results/e2e/stack ] && mkdir -p test-results/verify/flake-1/f-f/stale-stack && mv test-results/e2e/stack "test-results/verify/flake-1/f-f/stale-stack/$(date +%s)"; [ -d test-results/e2e/output ] && mkdir -p test-results/verify/flake-1/f-f/prev-output && mv test-results/e2e/output "test-results/verify/flake-1/f-f/prev-output/$(date +%s)"; true; }
```

### Time limits (from measured Pi durations)
**Measured** (FLAKE-1 WO-F1b, `test-results/verify/flake-1/f1/run{1,2}-junit.xml`):
- M2-AC16-01: 306.5 s and 308.7 s.
- M2-AC16-03: 329.1 s and 312.9 s.
- Run totals: 1028 s (image builds) and 775 s (images kept). So the setup and teardown overhead is 392 s and 154 s.
- RU-16 (`f3/`): acceptance 829 s, lint 90 s, harness jest 30 s.

**Budget units:**
- 330 s per AC16 test.
- 400 s of setup (an image build assumed).
- 90 s extra per B2 test in case the late branch runs: the 60 s window plus one user reload.

| Run | Estimate | `T` |
|---|---|---|
| R1: `upgrade.spec.ts`, both tests, once | 400 + 330 + 330 + 90 = 1150 s (19 min) | `35m` |
| R2: M2-AC16-03 `--repeat-each 5` | 400 + 5 × (330 + 90) = 2500 s (42 min) | `70m` |
| S-f2: M2-AC16-03 once, expected to fail at the new step | 400 + about 250 s to the step + 180 s wait + 60 s teardown = 890 s (15 min) | `30m` |
| Unit / harness jest | under 2 min | `10m` |
| RU-16 acceptance (full) | 829 s | `30m` |
| RU-16 lint, harness jest, `check:workflows` | 90 s, about 40 s, 4 s | `10m` each |

The earlier `T=90m` shortfall (M2-S4 F2-6: 20 tests at 4.3 to 5.1 min each plus the stack start) came from not budgeting per test. Here every limit leaves at least 1.5× the estimate. A run killed by its `T` is recorded with its count of finished tests, and it is not repeated with a bigger `T` without asking the planner.

### WO-FF0 pre-flight
- `git status` is clean on `feat/FLAKE-1-late-reload-watch`, and `HEAD` contains `790c0ec`.
- Playwright is 1.61.1 with chromium-1228, and Node is 24 (record `node -v`).
- No leftover test stack: `podman ps -a --filter label=io.github.thescriptingguy.notestead.test=stack` is empty. Report any stack you did not start.
- Read F-f's evidence in place (`~/joplin-web-app-work/ci-evidence/47813167089/ubuntu-26.04-arm/…/m2-s5-upgrade-…-chromium/`). The planner's trace extract is in `~/joplin-web-app-work/spikes/FLAKE-1/ff-trace/`. Copy nothing into the repo.

### WO-FF1 RED (FL1-U01 F-f, FL1-U03, FL1-U07)
All synthetic, in the existing helpers' style (`wv`, `requested`, `started`, `navigated`, `get`, `consoleLine`).
- Times are relative to `load` (= `loadT`, the B2 navigation start).
- Console lines are ISO-stamped, as `ctx.console` holds them.
- The **import line** of each test file includes the new exports in the RED commit. RED is then a missing export, not a `ReferenceError` from a missing import (lead's RED-quality minor in `FLAKE-1-r1`).

**F-f's timeline** (from FLAKE-1.md, evidence table). Name it `ffEvents` / `ffLines`:
- **CDP events:**
  - `wv(load - 50, '0', 'activated')` (A, reported by `ServiceWorker.enable`)
  - `navigated(load + 50)`
  - `wv(load + 3_810, '1', 'installing')`
  - `requested(load + 3_830)`, `started(load + 3_835)`
  - `wv(load + 3_900, '0', 'redundant', 'stopped')`, `wv(load + 3_905, '1', 'activating')`, `wv(load + 4_700, '1', 'activated')`
  - nothing committed after `load + 50`
- **Console lines:**
  - `COOP/COEP Service Worker registered http://127.0.0.1:1/` at `load + 120`
  - `Starting application …` at `load + 2_000`
  - `Synchronizer: Operations completed:` at `load + 3_700`
  - the updated-worker line at `load + 3_820`
- **Access log:**
  - `get(load + 10)`, `get(load + 90, '/serviceWorker.bundle.js', 200)`
  - the update check `{ …get(load + 3_800, '/serviceWorker.bundle.js', 304), updateCheck: true }`
  - no `GET /` after `load + 3_820`
- **The Sidebar showed at `load + 2_400`.** The early classification ended at `classifiedAt = load + 2_200`.

**`tests/unit/harness/swTimeline.test.ts`:**
- **fl1-u01-8:** `classifyLateSelfReload(ffEvents, access, ffLines, load + 2_200, 60_000)` → `late-race`, and its parts name `1 updated-worker line 1620 ms after the classification`. This case passes on today's code, because the classifier was never the gap. Record it as green at RED time.
- **fl1-u01-9:** the same plus `navigated(load + 3_950)` and `get(load + 3_960)` → `late-committed`. Also green at RED time.
- **New `describe('self-reload settled (FLAKE-1 F-f, FL1-U03)')`** against `selfReloadSettled({ events, lines, loadT }): { settled: boolean; parts: string[] }`. The parts are labelled `(i)` to `(iv)` as in FLAKE-1.md D5, each `seen` or `missing (…)`.
  - **fl1-u03-1 F-f at the Sidebar:** events and lines cut at `load + 2_400` → `settled: false`; the parts match `/\(iii\)[^;]*missing/`. *This is the proof that the old watch ended too early.*
  - **fl1-u03-2 F-f at the line:** cut at `load + 3_840` → `false`; the parts match `/\(ii\)[^;]*missing/`.
  - **fl1-u03-3 F-f after the user's reload:** the full timeline plus `navigated(load + 64_000)` and a `registered` line at `load + 64_100`, cut at `load + 64_200` → `true`.
  - **fl1-u03-4:** the same without the `registered` line after `load + 64_000` → `false`, `(i)` missing.
  - **fl1-u03-5 the Pi's C path:**
    - `wv(load - 50, '0', 'activated')`, `navigated(load + 40)`, `registered` at `load + 100`
    - `wv(load + 280, '1', 'installing')`, the updated-worker line at `load + 300`, `requested(load + 305)`, `navigated(load + 500)`
    - `wv(load + 520, '0', 'redundant', 'stopped')`, `registered` at `load + 600`, `wv(load + 700, '1', 'activated')`
    - cut at `load + 800` → `true`. Cut at `load + 650` → `false`, `(iii)` missing.
  - **fl1-u03-6 the N path:** `wv(load + 60, '1', 'installing')`, `navigated(load + 50)`, `registered` at `load + 120`, `wv(load + 150, '0', 'redundant')`, `wv(load + 200, '1', 'activated')`, no line → `true`.
  - **fl1-u03-7 NEG, the enable-time hazard:** A's only event `wv(load + 20, '0', 'activated')` (after the load, never installing), `navigated(load + 50)`, `registered` at `load + 120` → `false`, `(iii)` missing.
  - **fl1-u03-8 NEG, something else pending:** the N path plus `wv(load + 900, '2', 'installed')` → `false`, `(iv)` missing. The N path with `'0'` never redundant → `false`, `(iv)` missing.
  - **fl1-u03-9 NEG, a self-reload line after the last commit:** the N path plus `Reloading page to make use of COOP/COEP Service Worker.` at `load + 130` → `false`, `(ii)` missing. The same with `Reloading page to degrade COEP.`.
  - **fl1-u03-10:** a line containing `COOP/COEP Service Worker not registered, a secure context is required.` does **not** satisfy `(i)`.
- **Every existing case in the file is unchanged.**

**`tests/unit/harness/accessLog.test.ts`:**
- **al-05:** a line whose `request.headers` has `"Service-Worker": ["script"]` gives `updateCheck: true` on its entry.
- The same line without that header has no `updateCheck` key: `toEqual` with the al-01 shape.
- al-01 to al-04 are unchanged.

**RED run:** `T=10m run test-results/verify/flake-1/f-f/ff1/red.log corepack yarn jest tests/unit/harness/swTimeline.test.ts tests/unit/harness/accessLog.test.ts`.
- **Expected:** fl1-u03-1 to -10 fail on the missing export `selfReloadSettled` (a TypeError: not a function, or the module has no such export); al-05 fails on the missing `updateCheck`.
- fl1-u01-8, fl1-u01-9 and every old case pass.
- Any other failure is a STOP.

Commit `test(harness): FLAKE-1 F-f timeline, the self-reload settled signal and the update check (RED)`.

### WO-FF2 GREEN harness
1. **`tests/e2e/support/swTimeline.ts`:** implement `selfReloadSettled` exactly as D5 (i) to (iv). It is pure and reuses `slack`, `SwEvent` and `updatedWorkerLine`.
   - **The last commit** is the last main-frame `frameNavigated` with `path !== 'blank'` at or after `loadT - slack`, or `loadT` when there is none.
   - **The registered-line match** is `includes('COOP/COEP Service Worker registered')`.
   - **The reload-line match** is: the text after the `[log] ` prefix starts with `Reloading page to`.
   - **A version is "new since the load"** when its first event is at or after `loadT - slack` and has status `new`, `installing` or `installed`.
2. **`tests/e2e/support/swState.ts`:** add `swRegistrationState(page): Promise<{ controlled: boolean; active: string | null; installing: boolean; waiting: boolean }>`. It goes through `inPage` (bounded, navigation-tolerant), reads `navigator.serviceWorker.controller` and `getRegistration()`, and returns values only.
3. **`tests/e2e/support/accessLog.ts`:** set `updateCheck: true` when `request.headers['Service-Worker']?.[0] === 'script'`. Leave the key out otherwise.
4. **Run:** `T=10m run test-results/verify/flake-1/f-f/ff2/unit.log corepack yarn jest tests/unit/harness/swTimeline.test.ts tests/unit/harness/accessLog.test.ts`. Everything must pass.
5. **Sensitivity S-f1** (temporary, never committed): make condition (iii) always `seen`. **fl1-u03-1 must fail**, and fl1-u03-7 with it. Record which cases failed (`ff2/S-f1.log`). Revert with `git checkout tests/e2e/support/swTimeline.ts`; `git status` is clean.

Commit `test(harness): judge when upstream's worker update is over (FLAKE-1 F-f)`.

**Stop:** an existing case changes outcome; S-f1 does not fail fl1-u03-1.

### WO-FF3 E2E (FL1-E01′), `tests/e2e/m2-s5/upgrade.spec.ts`, B2 only unless stated
1. **The early step** ("the worker was updated", today's `:109-136`):
   - Replace the wait at `:117` and its `.catch(() => undefined)` with a wait that **decides**. Its probe returns the classification when the outcome is `committed` or `updated-at-navigation`, or when `Date.now() >= (lineAt() ?? loadT) + 60_000` (the window has elapsed; the classifier's verdict then stands). It returns `undefined` otherwise, with `timeoutMs: appStartTimeoutMs`.
   - Nothing else in the step changes (allowed outcomes, user reload, annotations, `classifiedAt`).
2. **Write the timeline JSONs as files.** Attach `sw-timeline.json`, `sw-timeline-late.json` and the new `sw-settled.json` with `attachText(test.info(), name, json)` from `../support/fixtures.ts`. It writes into the output directory and attaches by path, so CI keeps every attempt's JSON. The content is unchanged and value-free.
3. **A new step right after it:** `the page can no longer self-reload: upstream's worker update is over, or a late self-reload is handled (FLAKE-1 F-f)`.
   - `settledNow()`: `selfReloadSettled({ events: sw.events, lines: ctx.console.slice(consoleMark), loadT })`. When `settled` is true, also `swRegistrationState(ctx.page)`, which must give `controlled`, `active === 'activated'`, `!installing`, `!waiting`. Keep the last result's parts and the registration state in a variable.
   - **Wait 1:** `waitFor('the page can no longer self-reload, or a late updated-worker reload line', …)` returns `'late'` when `lateLines().length > 0` (lines after `classifiedAt`, as today) and `'settled'` when `settledNow()` holds, with `timeoutMs: appStartTimeoutMs`, `intervalMs: 500`. **On timeout, rethrow** the same error with ` | settled: <parts>; registration: <state>` appended. There is no `.catch`.
   - **On `'late'`:** move today's late branch (`:146-158`) here unchanged, except its wait (`:148`). That wait loses `.catch(() => undefined)` and **decides**: its probe returns when the outcome is `late-committed`, or when `Date.now() >= <the late line's time> + 60_000` (then `late-race`, `late-unknown` or `late-twice` stand). It uses `timeoutMs: appStartTimeoutMs`. The `expect` on the allowed outcomes, the user reload and the `late-L22` annotation stay as they are.
   - **Then wait 2:** `waitFor('the page can no longer self-reload after the late reload', settledNow-probe, { timeoutMs: appStartTimeoutMs, intervalMs: 500, failFast: () => (lines().length > 1 ? 'a second updated-worker reload line' : undefined) })`, rethrowing on timeout with the parts as in wait 1.
   - **Annotate** `sw-settled`: `settled <ms> ms after the load (<parts>; registration <state>; update check at +<ms> if seen, from the access log's updateCheck)`. Attach `sw-settled.json` with the parts, the registration state, the late outcome if any, and the timeline relative to `loadT`.
4. **The step "the local profile opens":** delete the B2 watch at `:140-160` (it moved into step 3). The step is then the same for B and B2, except the whole-test check moves (item 5).
5. **The whole test:**
   - Wrap everything from `recordSwTimeline` to the end of the data step in `try { … } finally { await sw?.stop(); }` (lead nit).
   - After the data step, B2 only, assert `ctx.console.slice(consoleMark).filter(l => l.endsWith(updatedWorkerLine)).length` `toBeLessThanOrEqual(1)` with the message `at most one updated-worker reload line over the whole test`. The same check at the end of the profile step is removed. The early step's own check at `:122` stays.
6. **M2-AC16-01 (B)** must behave as before. It has no recorder and none of the B2 steps.
7. **R1:** `e2e_pre; T=35m run test-results/verify/flake-1/f-f/ff3/r1.log corepack yarn playwright test tests/e2e/m2-s5/upgrade.spec.ts`. Both tests must pass. Then copy `test-results/e2e/junit.xml` → `ff3/r1-junit.xml` and `test-results/e2e/output` → `ff3/r1-out/`.
8. **R2:** `e2e_pre; T=70m run test-results/verify/flake-1/f-f/ff3/r2.log corepack yarn playwright test tests/e2e/m2-s5/upgrade.spec.ts -g "M2-AC16-03" --repeat-each 5`. All 5 must pass. Copy as in R1 (`r2-junit.xml`, `r2-out/`).
9. **For each of the 6 B2 runs, record:**
   - the early `self-reload` annotation, `sw-settled` (ms after the load and parts), `late-L22` if any, and `user-reload` if any;
   - from `sw-timeline.json`, **when A's first event arrived relative to `loadT`** (FU-F1-1: negative = before the load);
   - from the access log's `updateCheck`, the update check's time relative to the load.

   A late line on the Pi is **not** a stop: it is the first local reproduction. Record it with its full JSON, and keep the output directory.
10. **Sensitivity S-f2** (temporary, never committed): make `selfReloadSettled` return `{ settled: false, parts: ['S-f2'] }`. Run `e2e_pre; T=30m run test-results/verify/flake-1/f-f/ff3/S-f2.log corepack yarn playwright test tests/e2e/m2-s5/upgrade.spec.ts -g "M2-AC16-03"`.
    - M2-AC16-03 **must fail at the new step** after 180 s.
    - The message must start with `timed out after 180000 ms waiting for the page can no longer self-reload` and carry ` | settled: S-f2`.
    - Revert with `git checkout`; `grep -rn "S-f2" tests` finds nothing, and `git status` is clean.

Commit `test(e2e): M2-AC16-03 watches until the page can no longer self-reload (FLAKE-1 F-f)`.

**Stop:**
- any existing unit case changes outcome;
- M2-AC16-01 fails or changes its annotations;
- M2-AC16-03 times out at the new step in R1 or R2 (keep `sw-settled.json` and the whole output directory, and report: either the signal is wrong or this is the M case);
- S-f2 fails anywhere but the new step, or hangs;
- any SQLite failure other than one L20 occurrence (tie).

### Resume after the WO-FF3 stop (planner, 2026-12-07)
Rulings R5 to R8 in `docs/test-plans/FLAKE-1.md` ("Planner rulings on the WO-FF3 stop"). Read R5 (D5′) and R7 first. `28e7026` stays. Nothing is reverted.

**Rule changes for every order from here on (R6):**
- A test-input correction found while going GREEN is its own `test(harness)` commit **before** the GREEN commit, and it names the defect.
- A sensitivity run (S-…) happens **after** its GREEN commit. It is reverted with `git checkout -- <file>`, and `git diff --quiet` plus an empty `git status --porcelain` are recorded in its log.

**Logs** for the resumed orders: `test-results/verify/flake-1/f-f/ff3a/`, `ff3b/`, `ff3c/`, `ff3d/`, and `ff3e/` for the E2E re-run. The first round's `ff3/` stays untouched.

#### WO-FF3a RED (FL1-U03′), `tests/unit/harness/swTimeline.test.ts`
Add four cases to `describe('self-reload settled (FLAKE-1 F-f, FL1-U03)')`. They use its helpers (`load`, `wv`, `requested`, `started`, `navigated`, `consoleLine`, `registered`, `settledAt`). **No existing case changes.**

**repeat4's timeline** (from `ff3/r2-out/…-repeat4/`, times relative to `load`). Name it `r4Events` / `r4Lines`:
- **Events:**
  - `wv(load - 50, '0', 'activated')`, `navigated(load + 530)`
  - `wv(load + 15_223, '1', 'new')`, `wv(load + 15_238, '1', 'installing')`
  - `requested(load + 15_249)`, `started(load + 15_249)`, `wv(load + 15_253, '1', 'installed')`
  - `navigated(load + 15_301)`
  - `wv(load + 15_400, '0', 'redundant', 'stopped')`, `wv(load + 15_420, '1', 'activating')`, `wv(load + 15_900, '1', 'activated')`

  The three after the commit are synthetic: the recorded JSON ends at the classification. The run's end state (version 1 activated, version 0 redundant) is from the executor's record.
- **Lines:** `registered(load + 617)`, `consoleLine(load + 2_000, 'Starting application ...')`, `consoleLine(load + 15_248)` (the updated-worker line), `registered(load + 17_198)`.

**The cases:**
- **fl1-u03-11:** `settledAt(r4Events, r4Lines, load + 17_300)` → `settled: true`. **RED today:** (ii) `missing (1)`.
- **fl1-u03-12 NEG, a commit alone does not resolve a line:** the same cut at `load + 16_000` → `false`. The text matches both `/\(i\)[^;]*missing/` and `/\(ii\)[^;]*missing/`. **Green at RED.**
- **fl1-u03-13 NEG, the degrade order** (upstream logs it **before** the document's own `registered`):
  - Base: the N path events of fl1-u03-6, and lines `consoleLine(load + 110, 'Reloading page to degrade COEP.')`, `registered(load + 120)`.
  - Cut at `load + 300` → `false`, matching `/\(ii\)[^;]*missing/`.
  - Then add `navigated(load + 400)` and `registered(load + 500)`, and cut at `load + 600` → `true`.
  - **Green at RED.**
- **fl1-u03-14, the delivery-lag inversion:** `r4Lines` with the updated-worker line at `load + 15_321` (20 ms **after** the commit) instead of `+15_248`. Cut at `load + 17_300` → `true`. **RED today.**

**RED run:** `T=10m run test-results/verify/flake-1/f-f/ff3a/red.log corepack yarn jest tests/unit/harness/swTimeline.test.ts`.
- **Expected:** exactly fl1-u03-11 and fl1-u03-14 fail, each on `settled` being `false`.
- Every other case passes, including -12 and -13.
- Anything else is a STOP.

Commit `test(harness): a self-reload line is resolved by a later document's registered line (FLAKE-1 F-f, RED)`.

#### WO-FF3b GREEN (D5′ (ii)), `tests/e2e/support/swTimeline.ts`
1. In `selfReloadSettled`, (ii) uses `input.lines` in array order, **with no time filter**:
   - parse each line's text as today (strip the stamp and the `[level] ` prefix);
   - for each line whose text starts with `Reloading page to`, count the lines **after it** whose text includes `COOP/COEP Service Worker registered`;
   - the line is unresolved when that count is below `need`: 2 when the text starts with `Reloading page to degrade COEP`, 1 otherwise;
   - the part reads `(ii) no self-reload pending (every "Reloading page to" line is followed by a later document's "registered" line): seen`, or `…: missing (<n unresolved>)`. No `;` in the part.
2. (i), (iii), (iv), the last-commit computation and the other parts stay as they are.
3. Update the function's header comment: D5′, why console order, the degrade `need` of 2, and the known loud edge (FLAKE-1.md R5).
4. **Run:** `T=10m run …/ff3b/unit.log corepack yarn jest tests/unit/harness/swTimeline.test.ts tests/unit/harness/accessLog.test.ts`. All green.
5. Commit `test(harness): judge a pending self-reload by console order, not by time (FLAKE-1 F-f)`.
6. **Sensitivity S-f1b** (after the commit, never committed): put back today's time filter for (ii) only (lines at or after `lastCommit - slack`).
   - Expected: **fl1-u03-11 and fl1-u03-14 fail**, and nothing else does.
   - Log: `ff3b/S-f1b.log`. Revert per R6.

**Stop:** any existing case changes outcome; S-f1b fails other cases, or not these two.

#### WO-FF3c RED (FL1-U08), `tests/unit/harness/selfReloadWatch.test.ts` (new)
**The interface.** Create `tests/e2e/support/selfReloadWatch.ts` holding the interface and a stub. It is pure harness code: no Playwright import, and no clock or timer of its own.

```ts
import type { WaitOptions } from '../../support/poll.ts';
import type { LateSelfReloadOutcome, LogEntry, SwEvent } from './swTimeline.ts';

export interface RegistrationState { controlled: boolean; active: string | null; installing: boolean; waiting: boolean }
export interface WatchDeps {
	loadT: number;
	classifiedAt: number;   // when the early step ended
	windowMs: number;       // 60_000
	timeoutMs: number;      // appStartTimeoutMs
	intervalMs: number;     // 500
	now: () => number;
	waitFor: <T>(what: string, probe: () => Promise<T | undefined>, opts: WaitOptions) => Promise<T>;
	events: () => SwEvent[];
	lines: () => string[];  // ctx.console.slice(consoleMark)
	access: () => Promise<LogEntry[]>;
	registration: () => Promise<RegistrationState>;
	userReload: () => Promise<{ committed: boolean; parts: string[]; ms: number }>;
	note: (type: string, description: string) => void;
	attach: (name: string, json: string) => Promise<void>;
}
export interface WatchResult {
	settledAfterMs: number;
	parts: string[];
	registration: RegistrationState | null;
	late: { outcome: LateSelfReloadOutcome; parts: string[]; userReload: { committed: boolean; parts: string[]; ms: number } | null } | null;
}
export const watchSelfReload = async (_deps: WatchDeps): Promise<WatchResult> => { throw new Error('watchSelfReload: not implemented (FL1-U08 RED)'); };
```

**The test file's helpers:**
- The `swTimeline.test.ts` style helpers, copied locally.
- A **virtual clock** `clock = { t }`.
- A **virtual `waitFor`.** It mirrors `tests/support/poll.ts` on `clock.t`:
  - it probes; it returns a defined value;
  - then it calls `failFast` and throws `while waiting for <what>: <msg>`;
  - otherwise it advances `clock.t += intervalMs`, until `timeoutMs` has passed, then throws `timed out after <timeoutMs> ms waiting for <what>`.
  - It never uses real timers.
- A **script** of timed items `{ at, event? , line?, entry? }`:
  - `events()`, `lines()` and `access()` return the items with `at <= clock.t`, in script order;
  - lines are ISO-stamped with `consoleLine(at, text)`.
- **Fakes:**
  - `registration()` returns `{ controlled: true, active: 'activated', installing: false, waiting: false }` unless the case overrides it.
  - `userReload()` records `clock.t` in `calls.userReload`. It pushes `navigated(clock.t + 300)` and `registered(clock.t + 400)` into the script, advances `clock.t += 500`, and returns `{ committed: true, parts: ['fake'], ms: 500 }`, unless the case overrides it.
  - `note` and `attach` push into arrays.
- **Defaults:** `windowMs 60_000`, `timeoutMs 180_000`, `intervalMs 500`, `now = () => clock.t`.
- **F-f's timeline:** `ffEvents`/`ffLines` and access as in WO-FF1. **repeat4's:** `r4Events`/`r4Lines` as in WO-FF3a.

**The cases.** Each NEG uses `rejects.toThrow(<regex>)`, so the stub fails it too.
- **wo-01 early path, no late branch:**
  - Script: repeat4; `classifiedAt = load + 15_400`; the clock starts there.
  - The result has `late: null`, and `calls.userReload` is empty.
  - `settledAfterMs` is in `[17_198, 17_698]`: the watch waited for the new document's `registered` line.
  - Notes: exactly one `sw-settled`, and no `late-L22`. Attachments: `sw-settled.json` only.
- **wo-02 F-f stuck tab:**
  - Script: F-f; `classifiedAt = load + 2_200`; the clock starts there.
  - `late.outcome` is `late-race`.
  - `calls.userReload` has exactly one entry, **at or after `load + 3_820 + 60_000`**: the late wait decided at the window, not earlier.
  - Then settled. One `late-L22` note, starting `late self-reload, L22 race`. Attachments include `sw-timeline-late.json` and `sw-settled.json`.
- **wo-03 late-committed:**
  - Script: F-f plus `navigated(load + 3_950)`, `get(load + 3_960)` and `registered(load + 5_000)`.
  - `late.outcome` is `late-committed`, and `calls.userReload` is empty.
  - `settledAfterMs < 10_000`: the late wait returned on the commit, not at the window.
  - One `late-L22` note, starting `late self-reload committed by itself`.
- **wo-04 NEG, a second line:**
  - wo-02, with a `userReload` fake that also pushes, after the new `registered`, `wv(clock.t + 450, '2', 'installing')` and a second updated-worker line at `clock.t + 600`.
  - Rejects with `/while waiting for the page can no longer self-reload after the late reload: a second updated-worker reload line/`.
- **wo-05 NEG, never settled:**
  - F-f without the updated-worker line and without version 1's `activated`.
  - Rejects with `/^timed out after 180000 ms waiting for the page can no longer self-reload, or a late updated-worker reload line \| settled: .*\(iii\)[^;]*missing/`.
- **wo-06 NEG, the user reload does not commit:**
  - wo-02 with `userReload` returning `committed: false`.
  - Rejects with `/the user's reload of the stuck tab \(late L22 race\) did not commit/`.
  - The `late-L22` note **and** `sw-timeline-late.json` were recorded before the rejection (diagnostics kept).
- **wo-07 NEG, the page cross-check:**
  - wo-01 with `registration()` always `waiting: true`.
  - Rejects with a message that contains `| settled: ` and `"waiting":true`.

**RED run:** `T=10m run test-results/verify/flake-1/f-f/ff3c/red.log corepack yarn jest tests/unit/harness/selfReloadWatch.test.ts`.
- **Expected:** all 7 fail. wo-01 to wo-03 fail on `watchSelfReload: not implemented (FL1-U08 RED)`. wo-04 to wo-07 fail on the rejection message not matching.
- The suite itself loads (no `Cannot find module`).
- Anything else is a STOP.

Commit `test(harness): the self-reload watch as a function, driven on a virtual clock (FLAKE-1 F-f, RED)`.

#### WO-FF3d GREEN, `selfReloadWatch.ts` and `upgrade.spec.ts`
1. **Implement `watchSelfReload`** by moving the body of the step "the page can no longer self-reload…" (`upgrade.spec.ts:149-200` at `28e7026`) into it:
   - `Date.now()` → `deps.now()`; `waitFor` → `deps.waitFor`;
   - `sw!.events` → `deps.events()`, read on every probe;
   - the console → `deps.lines()`; the access log → `deps.access()`;
   - `swRegistrationState` → `deps.registration()`; `userReload(…)` → `deps.userReload()`;
   - annotations → `deps.note`; `attachText` → `deps.attach`.
2. **The same waits, timeouts, `failFast`, rethrow format, annotation types and texts, and JSON shapes.** Only these change:
   - the two `expect`s become thrown errors:
     - `the late self-reload is not late-race or late-committed: <outcome>, <parts>`;
     - `the user's reload of the stuck tab (late L22 race) did not commit: <parts>`;
   - the `late-L22` note and `sw-timeline-late.json` are recorded **before** either throw.
3. **In `upgrade.spec.ts`,** the step body becomes one call to `watchSelfReload` with the real deps:
   - `now: Date.now`, `waitFor` from `../support/poll.ts`;
   - `events: () => sw!.events`, `lines: () => ctx.console.slice(consoleMark)`, `access: () => extraWebs.accessLog(s.web)`;
   - `registration: () => swRegistrationState(ctx.page)`;
   - `userReload: () => userReload(ctx.page, sw!.events, () => extraWebs.accessLog(s.web), { timeoutMs: appStartTimeoutMs })`;
   - `note: (type, description) => { test.info().annotations.push({ type, description }); }`;
   - `attach: (name, json) => attachText(test.info(), name, json)`.

   Remove the imports that become unused. Nothing else in the spec changes.
4. **Run:** `T=10m run …/ff3d/unit.log corepack yarn jest tests/unit/harness/selfReloadWatch.test.ts tests/unit/harness/swTimeline.test.ts tests/unit/harness/accessLog.test.ts`. All green. Then `T=10m run …/ff3d/lint.log corepack yarn lint`, which must be clean.
5. **Commits:**
   - `test(harness): the self-reload watch as a function (FLAKE-1 F-f)` (the support file);
   - `test(e2e): M2-AC16-03 calls the self-reload watch (FLAKE-1 F-f)` (the spec).
6. **Sensitivity S-f6** (after the commits, never committed): in the `late-race` branch, skip the `deps.userReload()` call and treat the reload as committed.
   - Expected: **wo-02 fails**. Record which cases fail (`ff3d/S-f6.log`; wo-06 may fail too).
   - Revert per R6.

**Stop:** an existing case changes outcome; S-f6 leaves wo-02 green; lint is not clean.

#### WO-FF3e, WO-FF3 items 7 to 10 re-run (logs in `ff3e/`)
- Run, in this order and with the same commands and limits as WO-FF3:
  - **R1** (`T=35m`);
  - **R2** (`T=70m`, `--repeat-each 5`);
  - **S-f2** (`T=30m`). S-f2's revert follows R6. Its expected message is unchanged.
- **After each run,** copy its JUnit file and output directory as in WO-FF3 (`ff3e/r1-junit.xml`, `ff3e/r1-out/`, …).
- **Record item 9's data** for each of the 6 B2 runs, plus one more column: **request → commit**, from `sw-timeline.json`, the self-reload's `frameRequestedNavigation` to its commit.
- **Stop rules are as WO-FF3.** A timeout at the new step is a STOP: keep the output directory and report.
- No commit: the data goes into `## Results part 3` (WO-FF10).

Then continue with **WO-FF4** as written. The drafted RED tests in the executor's scratch (`ff4-9/`) may be reused only after checking each one against its order. The order wins.

**WO-FF10 additions:**
- `## Results part 3` also covers FF3a to FF3e, S-f1b and S-f6.
- The per-criterion table gains FL1-U03′ and FL1-U08.
- The ruling-R7 status line goes in verbatim: **"F-f: fixed; late branch proven by unit (FL1-U08) only, not yet end to end"**.

### Resume after the WO-FF3e stop (planner, 2026-12-07)
Rulings R9 and R10 in `docs/test-plans/FLAKE-1.md` ("Planner rulings on the WO-FF3e stop"). Read R9 first. Nothing is reverted: FF3a to FF3d (`f271b4e` to `bc5628b`) stand.

**Rule changes for every order from here on (R10), on top of R6's:**
- Every RED order runs `T=10m run …/<order>/lint.log corepack yarn lint` before its commit. The RED commit must be lint-clean.
- No `git stash`. Stage named paths only (`git add <path>…`).

**Logs:** `test-results/verify/flake-1/f-f/ff3f/`, `ff3g/`, and `ff3j/` for the E2E re-run. `ff3e/` stays untouched.

#### WO-FF3f RED (FL1-U01″, FL1-U07′)
**1. `tests/unit/harness/accessLog.test.ts`, al-06** (after al-05; no existing case changes):
- `access({ uri: '/', status: 304, headers: { 'Sec-Fetch-Mode': ['navigate'] } })` parses to `{ method: 'GET', path: '/', status: 304, ts: 1763700000500, navigate: true }` (`toEqual`).
- With `'Sec-Fetch-Mode': ['no-cors']`, and with no such header, the entry has no `navigate` key (`'navigate' in entry` is `false`).

**2. `tests/unit/harness/swTimeline.test.ts`.** A new nested `describe('same-stream anchor for the reload\'s GET / (FLAKE-1 F-f, R9)')` **inside** `describe('self-reload classifier')` (one top-level describe; lower-case titles). Helpers, local to the block: `ld = 100_000`; `nav = (ts, status = 304) => ({ ...get(ts, '/', status), navigate: true })`; `chk = (ts) => ({ ...get(ts, '/serviceWorker.bundle.js', 304), updateCheck: true })`. Cast the access entries to `LogEntry` if the types need it (import the type).

**R1's timeline** (`ff3e/r1-out/…/sw-timeline.json`, times relative to `ld`). Name it `r1Events` / `r1Access`:
- **Events:** `wv(ld - 2, '0', 'activated')`, `navigated(ld + 441)`, `wv(ld + 15_351, '1', 'new')`, `wv(ld + 15_639, '1', 'installing')`, `requested(ld + 15_640)`, `started(ld + 15_640)`, `wv(ld + 15_641, '1', 'installed')`, `navigated(ld + 15_649)`, `wv(ld + 22_611, '0', 'redundant', 'stopped')`, `wv(ld + 22_611, '1', 'activating')`, `wv(ld + 22_941, '1', 'activated')`.
- **Access:** `get(ld - 259)` (the harness's readiness probe: no `navigate`), `nav(ld + 30, 200)`, `get(ld + 110, '/serviceWorker.bundle.js', 200)`, `chk(ld + 15_330)`, `nav(ld + 15_389)`, `get(ld + 15_672, '/serviceWorker.bundle.js', 304)`.
- **Call:** `classifySelfReload(events, access, ld + 15_639, 60_000, { t: ld, previousVersionId: '0' })`.

**The cases:**
- **swu-18:** `r1Events`, `r1Access` → `committed`, and the parts contain `a navigation GET / after the browser's update check (container clock)`. **RED today** (`unknown`).
- **swu-19 NEG:** without `nav(ld + 15_389)` → `unknown`. **Green at RED.**
- **swu-20 NEG:** that entry as `get(ld + 15_389, '/', 304)` (no `navigate`) → `unknown`. **Green at RED.**
- **swu-21 NEG:** the update check moved to `chk(ld + 15_400)` (after the `GET /`, still before the request) → `unknown`. **Green at RED.**
- **swu-22 NEG, the race is tightened:** `r1Events` without `navigated(ld + 15_649)`, with `r1Access` → `unknown`, and the parts match `/\(iv\)[^;]*missing/`. **RED today** (`race`).
- **swu-23 control:** swu-22 without `nav(ld + 15_389)` → `race`. **Green at RED.**

In `describe('late self-reload classifier')` (its `t0`, `classifiedAt`, `lateLine`, `early`, `stuck`, `lateRequest` helpers; add a local `nav`/`chk` as above):
- **fl1-u01-10, the late form of the lag:** events `[wv(t0 - 3_000, '0', 'activated'), wv(lateLine - 30, '1', 'installing'), lateRequest(lateLine + 5), started(lateLine + 10), navigated(lateLine + 15)]`; access `[get(t0 + 5), chk(lateLine - 310), nav(lateLine - 250)]`; lines `[...early, consoleLine(lateLine)]` → `late-committed`. **RED today** (`late-unknown`).
- **fl1-u01-11 NEG:** `stuck` with the same access → `late-unknown`. **RED today** (`late-race`).
- **fl1-u01-12 NEG:** fl1-u01-10 without `nav(lateLine - 250)` → `late-unknown`. **Green at RED.**

**3. Types.** If `LogEntry`/`AccessEntry` reject `navigate`, add `navigate?: boolean` to both in the RED commit (type only, no logic). That is the only production-of-the-harness change allowed in it.

**RED run:** `T=10m run test-results/verify/flake-1/f-f/ff3f/red.log corepack yarn jest tests/unit/harness/swTimeline.test.ts tests/unit/harness/accessLog.test.ts`.
- **Expected:** exactly al-06, swu-18, swu-22, fl1-u01-10 and fl1-u01-11 fail, each on its outcome (or, for al-06, the missing `navigate` key). Every other case passes.
- Anything else is a STOP. Then lint (R10).

Commit `test(harness): judge the reload's GET / against the update check on the server's clock (FLAKE-1 F-f, RED)`.

#### WO-FF3g GREEN (C′)
1. `tests/e2e/support/accessLog.ts`: `navigate: true` when `request.headers['Sec-Fetch-Mode']` is an array whose first value is `navigate`; otherwise no key. Header comment: FL1-U07′.
2. `tests/e2e/support/swTimeline.ts`, exactly as R9 "The rule (C′)" says:
   - `classifySelfReload`: `check`, `navRoots`, (C) by the timeline with `rootRequests.length > 0 || navRoots.length > 0` and the third part's text when only `navRoots` matched; (R)'s (iv) needs both empty, counting distinct entries; labels unchanged; the line-based (C), (N) and (M) unchanged.
   - `classifyLateSelfReload`: `check` = the last `updateCheck` entry with `ts <= at`; the `GET /` count is the union (distinct entries) of today's window and the `navigate` `GET /` entries from `check.ts` to `at + windowMs`.
   - Header comments: why (receipt stamps against server stamps, R9), in two or three lines.
3. **Run:** `T=10m run …/ff3g/unit.log corepack yarn jest tests/unit/harness/swTimeline.test.ts tests/unit/harness/accessLog.test.ts tests/unit/harness/selfReloadWatch.test.ts tests/unit/harness/singleTab.test.ts`. All green. Then `…/ff3g/lint.log corepack yarn lint`, clean.
4. Commit `test(harness): judge the reload's GET / against the update check on the server's clock (FLAKE-1 F-f)`.
5. **Sensitivity S-f7** (after the commit, never committed): in `classifySelfReload`'s (C) remove `|| navRoots.length > 0`.
   - Expected: **swu-18 fails**, and nothing else does.
   - Log `ff3g/S-f7.log`. Revert per R6.

**Stop:** an existing case changes outcome; S-f7 fails other cases, or not swu-18.

#### WO-FF3h RED (FL1-U09, ruling R11)
Read R11 and "main e2e 47911660958" in `FLAKE-1.md` first. Logs in `ff3h/`.

**1. Types and stubs (the only non-test changes allowed in this commit):**
- `tests/e2e/support/swTimeline.ts`: `export const newDocumentStart = (_lines: string[]): { pending: boolean; registered: string | null; parts: string[] } => { throw new Error('newDocumentStart: not implemented (FL1-U09 RED)'); };`
- `tests/e2e/support/selfReloadWatch.ts`:
  - `WatchDeps` gains `stallMs: number; // 60_000`;
  - `WatchResult` gains `stall: { parts: string[]; userReload: { committed: boolean; parts: string[]; ms: number } } | null`;
  - the current implementation returns `stall: null`. No other change.
- `upgrade.spec.ts` passes `stallMs: 60_000` (it must typecheck).

**2. `swTimeline.test.ts`, a new nested `describe('new document start (FLAKE-1 F-g, FL1-U09)')`** inside the top-level describe. It uses a local `consoleLine(t, text)` and `registered(t)` as in the F-f describe, with `s = 'Starting application net.cozic.joplin-mobile'`.
- **fl1-u09-1:** `[registered(1), consoleLine(2, s), consoleLine(3), registered(4)]` → `pending: true`, and `registered` equals the line at index 3.
- **fl1-u09-2:** the same plus `consoleLine(5, s)` → `pending: false`.
- **fl1-u09-3:** `[registered(1), consoleLine(2, s), consoleLine(3)]` (no `registered` after the line) → `pending: false`.
- **fl1-u09-4:** `[registered(1)]` with no updated-worker line → `pending: false`.
- **fl1-u09-5:** `[registered(1), consoleLine(2, 'Reloading page to make use of COOP/COEP Service Worker.'), registered(3)]` → `pending: false` (only the updated-worker line counts).

**3. `selfReloadWatch.test.ts`, input changes for realism**, listed in the commit body. Every committed document in a real run logs `Starting application`; the scripts lacked it because nothing read it until now.
- `setup` passes `stallMs: 60_000` in `deps`.
- `over` gains `startAfterReload?: boolean`. The default `userReload` fake pushes `ln(clock.t + 450, 'Starting application ...')` after `reg(clock.t + 400)`, unless `startAfterReload === false`. That is before `afterReload`'s items, so wo-04 is unchanged.
- `r4Script` gains `ln(load + 17_250, 'Starting application ...')`.
- wo-03's added items gain `ln(load + 5_100, 'Starting application ...')`.
- **wo-01 to wo-07 keep every assertion as it is.**

**4. New cases** (a NEG uses `rejects.toThrow(<regex>)`). `r4Stall` is `r4Script()` without the `+17_250` `Starting application` line.
- **wo-08, F-g, the early C-stall:**
  - `setup(r4Stall, load + 15_400)`.
  - `r.late` is `null`. `r.stall` is not null, with `r.stall.userReload.committed === true`.
  - `calls.userReload` has length 1, and `[0] >= load + 17_198 + 60_000`.
  - Exactly one `C-stall` note, matching `/^self-reloaded document stalled before the app started; the user's reload committed/`.
  - `names(attachments)` equals `['sw-stall.json', 'sw-settled.json']`.
- **wo-09, F-b/F-e, late-committed, then the stall:**
  - `ffScript()` plus `ev(navigated(load + 3_950))`, `en(get(load + 3_960))` and `reg(load + 5_000)`, with no `Starting application` after it; `classifiedAt = load + 2_200`.
  - `r.late.outcome` is `late-committed`.
  - `calls.userReload` has length 1, and `[0] >= load + 5_000 + 60_000`.
  - One `late-L22` note and one `C-stall` note.
  - `names(attachments)` equals `['sw-timeline-late.json', 'sw-stall.json', 'sw-settled.json']`.
- **wo-10 NEG, the user reload does not commit:** wo-08 with `reloadCommitted: false`.
  - Rejects with `/the user's reload of the stalled tab \(C-stall\) did not commit/`.
  - Afterwards the notes have one `C-stall`, and the attachments contain `sw-stall.json`.
- **wo-11 NEG, a second stall:** wo-08 with `startAfterReload: false`. Rejects with `/a second stall after the user's reload \(C-stall\) \| settled: /`.
- **wo-12, the boundary (negative control):** `r4Script()` with its `Starting application` line at `load + 76_198` (59 s after `registered`) instead of `+17_250`.
  - `calls.userReload` is empty, and `r.stall` is `null`.
  - `r.settledAfterMs >= 76_198`: the watch waited for the app to start.

**RED run:** `T=10m run test-results/verify/flake-1/f-f/ff3h/red.log corepack yarn jest tests/unit/harness/swTimeline.test.ts tests/unit/harness/selfReloadWatch.test.ts`.
- **Expected:** fl1-u09-1 to -5 fail on `newDocumentStart: not implemented (FL1-U09 RED)`. wo-08 to wo-12 fail on their assertions (the current watch settles at about +17.4 s, or +5.2 s for wo-09, with no user reload).
- wo-01 to wo-07 and every other case pass.
- Anything else is a STOP. Then lint (R10).

Commit `test(harness): the self-reloaded document must start the app, one user reload on a stall (FLAKE-1 F-g, RED)`.

#### WO-FF3i GREEN (C-stall)
1. **`newDocumentStart`** in `swTimeline.ts`, as R11 "The signal" says:
   - parse the texts as `selfReloadSettled` does;
   - take the last updated-worker line, the last `registered` line, and whether a `Starting application` line follows that `registered` line;
   - parts: `updated-worker line: seen|none`, `a registered line after it: seen|missing`, `Starting application after it: seen|missing`.
2. **`watchSelfReload`:**
   - **`stalled()`:**
     - `newDocumentStart(deps.lines())`;
     - if `pending`, remember `deps.now()` the first time that `registered` line is seen (a `Map` keyed by the line);
     - true when `deps.now() - firstSeen >= deps.stallMs`.
   - **`ready()`:** not `pending`, **and** `settledNow()`. Check `pending` first, so the registration is read only when it matters.
   - **First wait's probe:** late line → `'late'`; `stalled()` → `'stall'`; `ready()` → `'settled'`.
   - **The wait after the late branch:** `stalled()` → `'stall'`; `ready()` → `'settled'`; the same `failFast`.
   - **On `'stall'` from either wait:**
     1. compute the settled parts;
     2. read the registration (catch an error, record it as `registration error: <message>`);
     3. attach `sw-stall.json`: `{ parts, registration, timeline: events relative to loadT, access: every entry relative to loadT, with updateCheck and navigate }`;
     4. `userReload = await deps.userReload()`;
     5. note `C-stall`: `self-reloaded document stalled before the app started; the user's reload ${committed ? `committed in ${ms} ms` : 'did not commit'} (<newDocumentStart parts>; <settled parts>; registration <json>; <userReload parts>)`;
     6. if not committed, throw `the user's reload of the stalled tab (C-stall) did not commit: <userReload parts>`;
     7. then a final wait. Its probe: `stalled()` → `'stall'`; `ready()` → `'settled'`; the same `failFast`. On `'stall'`, throw through `rethrowWith(new Error("a second stall after the user's reload (C-stall)"))`.
   - **Result:** `stall: { parts, userReload }` or `null`. The `sw-settled` note gains `; C-stall` after the `late …` part when a stall was handled. The JSON gains `stall: true|false`.
   - **Header comment:** R11 and why console order.
3. **`upgrade.spec.ts`:** `stallMs: 60_000` (already there from FF3h). Nothing else changes.
4. **Run:**
   - `T=10m run …/ff3i/unit.log corepack yarn jest tests/unit/harness/selfReloadWatch.test.ts tests/unit/harness/swTimeline.test.ts tests/unit/harness/accessLog.test.ts`. All green.
   - Then `…/ff3i/lint.log corepack yarn lint`, clean.
5. **Commits:**
   - `test(harness): one user reload when the self-reloaded document never starts the app (FLAKE-1 F-g)` (the support files);
   - `test(e2e): M2-AC16-03 watches for a stalled self-reload (FLAKE-1 F-g)`, only if the spec changed beyond FF3h.
6. **Sensitivity S-f8** (after the commits, never committed): in the first wait's probe, remove the `stalled()` check.
   - Expected: **wo-08 fails**. Record which other cases fail (`ff3i/S-f8.log`; wo-10, wo-11 and wo-12 may).
   - Revert per R6.

**Stop:** an existing case changes outcome; S-f8 leaves wo-08 green; lint is not clean.

#### WO-FF3j, the E2E re-run (replaces WO-FF3e's remaining runs; logs in `ff3j/`)
- **R1** (`T=35m`), **R2** (`T=70m`, `--repeat-each 5`) and **S-f2** (`T=30m`), with WO-FF3's commands. Copy each run's JUnit file and output directory as before.
- **Record for each of the 6 B2 runs:**
  - item 9's data;
  - request → commit;
  - **update check → reload `GET /`** (both from the access log);
  - **`registered` → `Starting application`** of the self-reloaded document (from `browser-console-up.log` or the `sw-settled` note).

  The last one is the Pi's real start time, the margin under `stallMs`.
- **Stop rules as WO-FF3:**
  - a timeout at the new step is a STOP, with the output directory kept;
  - any `C-stall` or `late-L22` annotation on the Pi is **not** a stop. Record it with its `sw-stall.json` or `sw-timeline-late.json`, and report it at the end. It would be the first on the Pi.
- No commit: the data goes into `## Results part 3` (WO-FF10).

Then continue with **WO-FF4** as written. WO-FF6's RED has ar-07 **and** ar-08 (R10).

**WO-FF10 additions (on top of FF3e's):**
- `## Results part 3` covers FF3a to FF3d and FF3f to FF3j, S-f1b (the valid run only, with the note that a too-lenient first attempt was discarded), S-f6, S-f7 and S-f8, and FF3e's R1 stop (`ff3e/`).
- The per-criterion table gains FL1-U01″, FL1-U07′, FL1-U09 and FL1-E01″.
- The status line is R11's, verbatim: **"F-f: fixed; late branch and C-stall handling proven by unit (FL1-U08, FL1-U09) only, not yet end to end"**.

### WO-FF4 RED (FL1-U04), `tests/unit/harness/syncPress.test.ts`
- Extend the `deps` helper with a `calls.report` counter. **No existing assertion changes.**
- **press-09:** state `{ presses: maxPresses, pressedAt: 0, report: '' }`, no delta, idle, `now = 10 * pressSettleMs`, report `'Completed: 07/12/2026 12:00 (1s)\nLast error: TypeError: Failed to fetch'`:
  - the probe's result matches `/^no delta request since the press; the app's sync report: /` and contains `Last error: TypeError: Failed to fetch`;
  - `calls.press` is 0.
- **press-10 NEG:** the same with report `'Completed: 07/12/2026 12:00 (1s)'` → exactly `'no delta request since the press'`.
- **press-11 NEG:**
  - no delta, `presses: 1`, `now = pressSettleMs - 1` (not settled) → exactly `'no delta request since the press'` and `calls.report` is 0;
  - the same with `idle: false` and `now = 10 * pressSettleMs` → the same message, `calls.report` 0.
- **RED run:** `T=10m run test-results/verify/flake-1/f-f/ff4/red.log corepack yarn jest tests/unit/harness/syncPress.test.ts`. **Only press-09 fails** (the message lacks the report). press-10 and -11 pass at RED: they pin today's behaviour.

Commit `test(harness): the web sync probe names upstream's sync error (FU-S9-1, RED)`.

### WO-FF5 GREEN
- In `syncProbe` (`tests/e2e/support/syncPress.ts`), in the no-delta branch, when no re-press is made, **and** the button is idle, **and** `now - pressedAt >= pressSettleMs`: read `d.report()`. If it matches `/Last error:/`, return `` `no delta request since the press; the app's sync report: ${report}` ``. Otherwise return today's message.
- No other branch changes, and no page-object change (upstream's report `Text` holds `Completed:` and `Last error:` together, `side-menu-content.tsx:650-675` at `v3.7.21`).
- Run the file: everything green (`ff5/unit.log`).

Commit `test(harness): the web sync probe names upstream's sync error (FU-S9-1)`.

### WO-FF6 RED (FL1-U05), `tests/unit/harness/accessRequests.test.ts`
- **ar-07:** each of these has `secretvalue` replaced, with the key kept as written:
  - `/api/ping?TOKEN=secretvalue` → `/api/ping?TOKEN=***`
  - `/api/ping?Token=secretvalue&y=2` → `/api/ping?Token=***&y=2`
  - `/api/ping?%74oken=secretvalue` → `/api/ping?%74oken=***`
  - `/api/ping?x=1&to%6Ben=secretvalue` → `/api/ping?x=1&to%6Ben=***`
  - `/api/ping?%54%4F%4B%45%4E=secretvalue` → `/api/ping?%54%4F%4B%45%4E=***`

  `JSON.stringify` of all the results does not contain `secretvalue`.
- **ar-08 NEG:** `?tokens=a`, `?x_token=b`, `?notatoken=c`, `?%74okens=d`, `?token` (no `=`), and a malformed `?%E0%A4%A=e` stay verbatim. A malformed key is not decoded and does not throw.
- **RED run:** `ff6/red.log`. **ar-07 fails**; ar-08 and ar-01 to ar-06 pass.

Commit `test(harness): redact a token query key in any case or percent-encoding (FLAKE-2 minor, RED)`.

### WO-FF7 GREEN
- `redactToken` splits the query (from `?` to `#`) on `&`. For each pair it decodes the key with `decodeURIComponent` inside a `try` (keeping the raw key on error), lower-cases it, and when it equals `token` replaces the value with `***`. Everything else is rebuilt verbatim.
- Update the file's header comment.
- Run the file: green (`ff7/unit.log`).

Commit `test(harness): redact a token query key in any case or percent-encoding (FLAKE-2 minor)`.

### WO-FF8 RED (FL1-U06), new `tests/unit/harness/spawnKill.test.ts`
- **sk-01 guard:**
  - Parse every `tests/**/*.ts` and `tests/**/*.mts` (skip `node_modules`) with the `typescript` compiler API (`ts.createSourceFile`).
  - For each `CallExpression` whose callee is the identifier `spawnSync`, or a property access named `spawnSync`, find the object-literal arguments.
  - If one has a `timeout` property, it must also have `killSignal` with the string literal `'SIGKILL'`.
  - The failure lists every offender as `path:line`.
- **sk-02 mechanism:** the child is `process.execPath -e "process.on('SIGTERM', () => {}); setTimeout(() => process.exit(0), 6000)"`.
  - `spawnSync(child, { timeout: 2000, killSignal: 'SIGTERM' })` returns after **≥ 5500 ms**: SIGTERM does not bound it.
  - With `killSignal: 'SIGKILL'`, it returns in **< 5000 ms** with `signal === 'SIGKILL'`.
  - Jest timeout 30 s. The child exits by itself, so no run can hang.
- **RED run:** `T=10m run test-results/verify/flake-1/f-f/ff8/red.log corepack yarn jest tests/unit/harness/spawnKill.test.ts`.
  - **sk-01 fails** and lists the call sites. FLAKE-1.md D7 counts 16 at planning time. Record the list; a different count is reported, not a stop.
  - **sk-02 passes.**
  - **If sk-02 fails, STOP:** the premise of the hardening is false on this Node. Report the measured times.

Commit `test(harness): spawnSync timeouts must kill (FLAKE-1 S1, RED)`.

### WO-FF9 GREEN
1. Add `killSignal: 'SIGKILL'` to every call site sk-01 listed, and change nothing else in those calls.
2. Run `T=10m run test-results/verify/flake-1/f-f/ff9/unit.log corepack yarn jest tests/unit/harness/spawnKill.test.ts`. Green.
3. **Sensitivity S-f5** (temporary, never committed): remove `killSignal` from `podmanSync` in `tests/stack/stack.ts`. **sk-01 must fail naming `tests/stack/stack.ts:` and that line only.** Revert, and `git status` is clean.

Commit `test(harness): spawnSync timeouts send SIGKILL (FLAKE-1 S1 hardening)`.

**Note:** the e2e runs of WO-FF3 happen before this change. R4's open observation stays open. Any hang in WO-FF10 is still a HARD STOP.

### WO-FF10 RU-16 and the record
1. **RU-16 at the head**, one job at a time, logs in `f-f/ru16/`:
   - `T=30m run …/acceptance.log corepack yarn test:acceptance`
   - `T=10m run …/lint.log corepack yarn lint`
   - `T=10m run …/jest-harness.log corepack yarn jest tests/unit/harness tests/integration/harness`
   - `T=10m run …/check-workflows.log corepack yarn check:workflows`

   All must pass. The harness jest count rises by the new cases; give the numbers.
2. **Test history:** `git log --format='%h %s%n%b' main..HEAD -- tests/`. Every commit is `Agent: qa-specialist`.
3. **Append `## Results part 3 (QA executor, Pi arm64, <date>): F-f`** to `docs/test-plans/FLAKE-1.md`:
   - per order: the command, the duration, the log path and the outcome;
   - the RED logs and what failed;
   - S-f1, S-f2 and S-f5 with their failure lines;
   - the six B2 runs' annotations and the FU-F1-1 data point (A's first event relative to `loadT`, per run);
   - the update-check times;
   - any deviation.

   Then a per-criterion table: FL1-U01 (F-f), FL1-U03, FL1-U04, FL1-U05, FL1-U06, FL1-U07, FL1-E01′, M2-AC16-01, M2-AC16-03, RU-16.
4. Commit `docs(test-plans): FLAKE-1 F-f executor record`. Stop and report.

### After the merge (QA planner, not the executor's order)
- The first `main` e2e run that contains this branch must show M2-AC16-03 passing at attempt 1 on both runners, with `sw-settled` (and `late-L22` if any) and `sw-*.json` files in every attempt's output directory.
- Record it in FLAKE-1.md.
- The reopen trigger is ruling R7's in FLAKE-1.md (it replaces the second bullet of "CI proof and reopen trigger"). R11 extends it (inside the C-stall handling, or at "the local profile opens" after the watch). A `C-stall` annotation with M2-AC16-03 passing at attempt 1 is the C-stall handling's end-to-end proof; record its `sw-stall.json` for FU-F1-6. A `late-L22` annotation with M2-AC16-03 passing at attempt 1 is the late branch's end-to-end proof; record it, and count the `main` runs without one for FU-F1-4's trigger (15).
