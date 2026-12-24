# M4 close-out record (running audit)

- **Owner:** the QA specialist.
- **What this file is:** a running record of CI occurrences for the standing ties and the harness defects during M4, started at the first M4 story (M4-S1a). It plays the role that `M3-closeout.md` §3 played for M3, so that the M4 close-out audit doesn't have to rebuild it from logs.
- **What it isn't, yet:** the acceptance matrix and the summary come with the close-out.
- **Counting rules:** as in `M3-closeout.md` §3.0. Every run counts, nightlies included. A tie's HARD STOP applies only when the tie's own wording is met. The per-test analysis lives in `FLAKE-1.md` (L25, M2-AC15-02, the FLAKE-1 trigger) and in each story's test plan.

## Ties and failures per run (since `m3-done`)

| Run | Head | Runner | Gated Chromium | L20 (`l20-scan.json`) | L25 (M2-AC15-01 `first-visit-claim`) | L26 | M2-AC15-02 cache-fill | FLAKE-1 trigger (M2-AC16-03) | Jest and contract | Notes |
|---|---|---|---|---|---|---|---|---|---|---|
| e2e 51442099978, ci 51442099967 (push) | `df13159` (`feat/M4-S1a-mcp-skeleton`) | x64 (`ubuntu-26.04` e2e, `ubuntu-24.04` ci) | 90 passed, 1 flaky, 1 failed | 0 | **1**, attempt 1, retry passed (occurrence 11) | 0 | **1**, both attempts, `first-visit-claim`: the first classified one | 0 (passed at attempt 1) | ci: `M1-S1-T04` red on `sb06` (`serve-back` EADDRINUSE, harness race, first occurrence), which also hides the S1a package-test gap | Firefox smoke: WEB-SQLITE-1 (non-gating) |
| the same | the same | arm64 (`ubuntu-26.04-arm` e2e, `ubuntu-24.04-arm` ci) | 92 passed | 0 | 0 (`worker-served`, `N W`) | 0 | 0 (`worker-served`, `N N W`) | 0 | ci: `M1-S1-T04` red on the S1a package-test gap (`packages/data-api-client` has no `*.test.ts`). T90 is the expected interlock refusal (`OK: the T90 interlock refused (exit 1)`). Contract: 42 of 42 suites | Firefox smoke: WEB-SQLITE-1 (non-gating) |
| e2e 51468776482, ci 51468776535 (push) | `4e3ce67` (the M4-S1a merge candidate, CI triage merged) | x64 | 91 passed, 1 flaky (M2-AC5) | 0 | 0 (`worker-served`, `N W`) | 0 | 0 (`worker-served`, `N W`) | 0 | ci green; contract 203 of 203 | **M2-AC5** attempt 1 failed after 14 s at `browser.newContext: Target page, context or browser has been closed`, and the retry passed in a new worker. **Not L20** (`l20-scan.json` 0; it failed before any page existed). Classified **BROWSER-CLOSED** below. Firefox smoke: M2-AC18-01 and -02 timed out on the sync wizard dialog (non-gating) |
| the same | the same | arm64 | 92 passed | 0 | 0 (`N N W`) | 0 | 0 (`N N W`) | 0 | ci green; contract 203 of 203 | Firefox smoke: M2-AC18-02 WEB-SQLITE-1, both attempts (non-gating) |

**Evidence** (outside the repo):
- `~/joplin-web-app-work/ci-evidence/m4-s1a/df13159/` holds the four job logs and the ci x64 artifact.
- `~/joplin-web-app-work/ci-evidence/51442099978/x64-SSGD/` and `…/arm64-jOzt/` hold the e2e artifacts, with `MANIFEST-x64.sha256` and `MANIFEST-arm64.sha256`. They expire on 2027-01-22.
- `~/joplin-web-app-work/ci-evidence/m4-s1a/4e3ce67/logs/` holds the 51468776482 job logs. `~/joplin-web-app-work/ci-evidence/51468776482/x64-wgFw/` and `…/arm64-iP3L/` hold its e2e artifacts, with manifests.

## Running totals since `m3-done`
- **L20:** x64 0, arm64 0. **L25:** x64 1, arm64 0, which makes the all-time count 11 (arm64 6, x64 5). **L26:** 0.
- **M2-AC15-02 cache-fill:** x64 1 (both attempts, classified `first-visit-claim`), arm64 0. **FLAKE-1 trigger:** 0.
- **HARD STOP conditions met:** none.
  - **User decision 2026-12-24:** M2-AC15-02 is folded into the L25 tie (`FLAKE-1.md` §"M2-AC15-02 folded into the L25 tie"). From then on, a failure of M2-AC15-01 **or** M2-AC15-02 on both attempts on one runner is a HARD STOP.
  - `51442099978`'s both-attempts M2-AC15-02 failure (`df13159`) predates the decision. It is recorded and not counted as a HARD STOP.
  - No M2-AC15-01 or M2-AC15-02 failure since (51468776482: `worker-served` on both runners).
- **BROWSER-CLOSED** (no tie; below): 1 on x64 (51468776482, M2-AC5, attempt 1).

## Harness defects seen in M4

**BROWSER-CLOSED: a lost Playwright browser (not a tie; QA follow-up).**
- **In 51468776482 x64:** M2-AC5 (`tests/e2e/m2-s2/todos.spec.ts:26`) started its per-test headless service, whose supervisor was `ready` at 01:24:33. At its first `browser.newContext` (`tests/e2e/support/fixtures.ts:307`), 14 s in, it failed: the worker-scoped Chromium was already gone.
  - Every earlier test in that Playwright worker passed (2 workers on CI).
  - The retry ran in a fresh worker with a fresh browser and passed.
  - Nothing in the app could have caused it, since no page existed yet. The artifact has no browser stderr, so the cause of the exit (a crash, the OOM killer, or a disconnect) can't be told.
- **History:** this is the second of its shape. The first is arm64 `H-COI-02` in 49145487812 (`page.reload: Target page, context or browser has been closed`), still unclassified (`M2-closeout.md` 6).
- **Follow-up (QA harness, M4-H3):** log the worker browser's `disconnected` event with a timestamp and attach the browser process's stderr (Playwright's `pw:browser` debug output, value-free) to the next failing test. A future occurrence can then be classified. Until then each occurrence is recorded here and never re-run to green.

| ID | First seen | What | Owner, state |
|---|---|---|---|
| M4-H2 | ci 51442099967 x64 (`df13159`) | `tests/integration/m3-s2/serve-back.test.ts` `sb06`: the port that `freePort()` chose (41123, inside the ephemeral range) was taken before the fixture `server start` bound it. The fixture got EADDRINUSE 5 times, and the supervisor went `degraded` (`M4-S1a.md` §"CI on `df13159`" 2) | QA. **Fixed** on `feat/M4-S1b-mcp-web-stdio`: RED `649173a` (`tests/unit/harness/fixture-port.test.ts` fp01–fp04), then the fix. `tests/support/fixturePort.ts` picks from a 200-port block per Jest worker, starting at 20000, below `ip_local_port_range`, and checks the port is bindable. All 10 integration files that used a bind-0 `freePort` now use it. Full `corepack yarn test` 189 of 189 suites, `corepack yarn lint` clean (Pi, 2026-12-24). CI proof: the next runs carry no EADDRINUSE on a fixture port |
| (S1a gap) | ci 51442099967 both runners | the two new workspaces had no in-package `*.test.ts` (`M1-S1-T04`, M1-AC1). Missed in QA's RED seams and VERIFY (`M4-S1a.md` §"CI on `df13159`" 1) | the senior engineer is fixing it. QA's VERIFY now runs `M1-S1-T04` for stories that add a workspace |
