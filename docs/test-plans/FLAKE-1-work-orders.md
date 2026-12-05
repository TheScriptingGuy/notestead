# FLAKE-1 work orders

These orders implement `docs/test-plans/FLAKE-1.md`. Read its findings F-a to F-d and decisions D1 to D4 first. All orders are for the **QA executor (Sonnet)**. No senior-engineer or ci-cd work is indicated.

## Sequence
| # | Order | Commits | Gate to the next |
|---|---|---|---|
| 0 | WO-0 pre-flight | none | clean state, versions recorded |
| 1 | WO-F1a RED: FL1-U01 | `test(harness)` | fails for the stated reason |
| 2 | WO-F1b GREEN: the late-race classification and FL1-E01 | `test(harness)`, `test(e2e)` | unit green; M2-AC16-01 and -03 green twice on the Pi |
| 3 | WO-F2 characterisation of F-d (FL1-C01, trace reading) | `test(harness)` | the record, then **HARD STOP** for the planner (Q1) |
| 4 | WO-F3 record | `docs(test-plans)` | planner check |

## Rules
Part A's rules of `docs/test-plans/M2-S7-work-orders.md` apply (trailers, commit subjects, paths, RED-first, no sleeps, no `.only`/skip, never weaken an assertion, one heavy job at a time, 1 worker, never download a browser, keep the test images). In addition:
- **Branch:** `feat/FLAKE-1-sqlite-attempt1`.
- **Paths:** `tests/**`, `docs/test-plans/FLAKE-1*.md` (`## Results` and `## Findings (executor)` only).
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

## WO-F3 record
`## Results (QA executor, Pi arm64, <date>)` in `docs/test-plans/FLAKE-1.md`: per item the command, duration, log path, and outcome; the RED log; the sensitivity result; the RU-16 full-suite counts. Commit `docs(test-plans): FLAKE-1 executor record`. Stop and report.
