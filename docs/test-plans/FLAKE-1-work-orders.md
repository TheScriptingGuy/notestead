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
| 3 | WO-FF3 E2E: M2-AC16-03 watches until the page can no longer self-reload | `test(e2e)` | R1 and R2 green on the Pi, S-f2 failed as stated and reverted |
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
- The reopen trigger is in FLAKE-1.md, "CI proof and reopen trigger".
