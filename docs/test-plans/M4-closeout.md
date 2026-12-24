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

**Evidence** (outside the repo):
- `~/joplin-web-app-work/ci-evidence/m4-s1a/df13159/` holds the four job logs and the ci x64 artifact.
- `~/joplin-web-app-work/ci-evidence/51442099978/x64-SSGD/` and `…/arm64-jOzt/` hold the e2e artifacts, with `MANIFEST-x64.sha256` and `MANIFEST-arm64.sha256`. They expire on 2027-01-22.

## Running totals since `m3-done`
- **L20:** x64 0, arm64 0. **L25:** x64 1, arm64 0, which makes the all-time count 11 (arm64 6, x64 5). **L26:** 0.
- **M2-AC15-02 cache-fill:** x64 1 (both attempts, classified `first-visit-claim`), arm64 0. **FLAKE-1 trigger:** 0.
- **HARD STOP conditions met:** none.
  - L25's needs M2-AC15-01 to fail on both attempts on one runner.
  - M2-AC15-02 stays outside the tie under the user's decision of 2026-12-23 (diagnose; no HARD STOP).

## Harness defects seen in M4

| ID | First seen | What | Owner, state |
|---|---|---|---|
| M4-H2 | ci 51442099967 x64 (`df13159`) | `tests/integration/m3-s2/serve-back.test.ts` `sb06`: the port that `freePort()` chose (41123, inside the ephemeral range) was taken before the fixture `server start` bound it. The fixture got EADDRINUSE 5 times, and the supervisor went `degraded` (`M4-S1a.md` §"CI on `df13159`" 2) | QA; fix to move the integration fixtures' Data API ports below the ephemeral range, RED first. Open |
| (S1a gap) | ci 51442099967 both runners | the two new workspaces had no in-package `*.test.ts` (`M1-S1-T04`, M1-AC1). Missed in QA's RED seams and VERIFY (`M4-S1a.md` §"CI on `df13159`" 1) | the senior engineer is fixing it. QA's VERIFY now runs `M1-S1-T04` for stories that add a workspace |
