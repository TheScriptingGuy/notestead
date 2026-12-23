# M3 close-out: acceptance matrix and milestone-review data (DRAFT)

QA specialist, 2026-12-23. Written on `feat/M3-S9-egress-confinement` at `9f2007d`: every M3 story through S8 is merged to `main` (`3b37698`), and S9 is lead-approved (`docs/reviews/M3-S9-r1.md`) but not merged. This is docs-only; no test run was made for it. S9's x64 rows are in (CI on `aef3bb8`). The tie audit of §3 is done and topped up (§3.3), except `main` 51329922362, which was still running.

## 0. Summary
- **Product:** every M3 acceptance criterion (M3-AC1 to M3-AC25) passes on arm64.
- **x64:** every criterion except M3-AC10 passes on x64 in one CI run on `3694571`, a head that contains every M3 story through S8: ci `51307135817` and e2e `51307135783`. M3-AC10 passes on x64 in CI on `aef3bb8` (below).
  - The M3 Jest suites (unit and integration) pass on both runners: 175 suites, 1504 tests each.
  - Every M3 contract suite passes on both runners: 40 suites, 191 tests each.
  - Gated Chromium E2E: 92/92 at attempt 1 on both.
- **M3-AC10 (S9):** PASS on the Pi and on both CI runners at `aef3bb8`: ci `51320423116`, e2e `51320423126`. That run's only x64 contract failure was M3-S1's `ac2-sigterm-syncing`. It is classified as a test-side measurement (`M3-S1.md` Finding F2), with no supervisor defect, so it does not block S9.
- **Gaps in the record** (§2.1): M3-S2 and M3-S3 signed off with an x64 condition on their final heads, and those rows were never written into their plans. The `3694571` run above meets both conditions. Both plans now say so (G1, G2).
- **Ties** (the audit of every e2e run from 2026-12-16 to 2026-12-23, §3, with the top-ups of §3.3 and §3.6): **no HARD STOP condition is met.**
  - **L20:** 19 occurrences with the top-up, x64 10 and arm64 9. No run had more than one per runner; at most two in a run (50775273915, 51284171398).
  - **L25:** 4 since `m2-done` (x64 3, arm64 1), a total of 10.
  - **L26:** 0.
  - **M2-AC15-02 (outside the tie):** 9 x64 runs with the top-up, none classifiable.
  - **M3-S1 `ac2-sigterm-syncing` (contract, not a tie):** 2 x64 failures, a test-side tracer measurement (Finding F2). **The fix has landed** on `main` (`e138819`). It passes on both CI runners (ci 51356045612, e2e 51356045788 on `45eaa0c`) and on every later run (§3.6).
  - **FLAKE-1 reopen trigger:** 5 more, all x64 (one is nightly 51306718797's 1407 s `unknown` attempt, whose retry the step's budget cut off; r1 C1).
  - **Not recorded before this audit:** 17 of the 18 L20 occurrences, 3 of the 4 L25 occurrences, 6 of the 7 M2-AC15-02 runs and all 4 triggers.
- **Test ownership:** all 69 commits to `tests/` from `m2-done` to `9f2007d` (merges excluded) carry `Agent: qa-specialist`.

## 1. Sources and method
- **Story plans:**
  - `docs/test-plans/M3-S1.md` … `M3-S9.md` and `M3-F4.md`;
  - `M3-S6.md` holds both S6a and S6b;
  - `FLAKE-1.md` (the L25 list and M2-AC15-02).
- **STATUS:** `docs/backlog/STATUS.md` on `main` at `ae25128`.
- **CI job logs**, read with `gh run view --job <id> --log`:
  - `3694571`: `~/joplin-web-app-work/ci-evidence/s8-3694571-logs/`;
  - `315318e` (S7): `…/s7-315318e-logs/`;
  - each suite's PASS line, and the Jest, contract and Playwright totals, are read from the logs.
- **Artifacts:** e2e `51289111226` (the M2-AC15-02 annotations) and `51291234247`, both in `~/joplin-web-app-work/ci-evidence/<run>/`.
- **"Current evidence"** is the `3694571` run. Every M3 test file except `tests/contract/m3-s9/` was in it, and each passed on both runners: the job logs list all 55 M3 unit and integration files and all 17 M3 contract files as PASS.

## 2. Acceptance matrix
Columns:
- **Tests:** the files; the test IDs are in each plan's "Acceptance criteria → tests" section (S8 and S9: "Rows").
- **arm64:** the Pi sign-off.
- **Story CI:** the run on the story's head.
- **Current:** ci `51307135817` and e2e `51307135783` on `3694571`, x64 and arm64.
- **Recorded:** whether the x64 row is written in the story's own plan.

| Criterion | Story | Tests (layer) | arm64 | Story CI (x64 + arm64) | Current | Recorded? |
|---|---|---|---|---|---|---|
| M3-AC1 state machine | S1 | `unit/m3-s1/supervisor-lifecycle` (unit) | PASS (Pi `3020b89`) | e2e 49843179065, ci on `e1faa47`; F1 test fix after 49859218560 | PASS | yes, `M3-S1.md` §Results |
| M3-AC2 SIGTERM, no zombie | S1 | `integration/m3-s1/*`, `contract/m3-s1/shutdown` | PASS | as above | PASS | yes |
| M3-AC3 cycle order | S2 | `unit/m3-s2/cycle-order`, `config-and-check`; `contract/m3-s2/cycle-real-cli`, `cycles-container` | PASS (Pi `02e4ee0`) | e2e on `0794e10`, ci on `9957b37` (not the final head) | PASS | yes, now: `M3-S2.md` "x64 condition met" (**G1**) |
| M3-AC4 queueing, 503 `Retry-After` | S2 | `unit/m3-s2/queue`, `triggers`, `rate-limited`; contract as above | PASS | as above | PASS | yes, now (**G1**) |
| M3-AC19 `/healthz` during cycles | S2 | `unit/m3-s2/healthz`; contract `cycles-container` | PASS | as above | PASS | yes, now (**G1**) |
| M3-AC20 serve-back (A8) | S2 | `unit/m3-s2/serve-only`; `integration/m3-s2/serve-back`, `probe-log-and-429` | PASS | as above | PASS | yes, now (**G1**) |
| M3-AC5 decrypted after one cycle | S3 | `unit/m3-s3/resource-hold`; `contract/m3-s3/e2ee-decrypt` | PASS (Pi `2080173`) | e2e 50426863539, ci 50426863554 on `5ee82e1` (contract and E2E on the final product code; Jest before the D1–D3 test fixes) | PASS | yes, now: `M3-S3.md` "x64 condition met" (**G2**) |
| M3-AC6 search freshness | S3 | `unit/m3-s3/search-ready`, `search-probe`; `contract/m3-s3/search-freshness` | PASS | as above | PASS | yes, now: `M3-S3.md` "x64 condition met" (**G2**) |
| M3-AC21 no-E2EE accounts, E2EE errors | S3 | `unit/m3-s3/e2ee-classify`; `contract/m3-s3/e2ee-config` | PASS | as above | PASS | yes, now: `M3-S3.md` "x64 condition met" (**G2**) |
| M3-AC7 secrets via stdin | S4 | `unit/m3-s4/token-secrets`; `contract/m3-s4/secrets-container` | PASS | ci 50498295871, e2e 50498295859 on `a1a77e6` | PASS | yes, `M3-S4.md` §Results |
| M3-AC8 fresh token per start | S4 | `contract/m3-s4/token-rotation`; `integration/m3-s4/relay-and-clipper` | PASS | as above | PASS | yes |
| M3-AC18 `sync-auth` | S4 | `unit/m3-s4/sync-auth`, `session-probe-shape`; `integration/m3-s4/sync-auth`; `contract/m3-s4/sync-auth` | PASS | as above (the arm64 failure there was F4, fixed in M3-F4) | PASS | yes |
| F4-AC1–AC4 (the port fix) | F4 | `unit/m3-f4/port-check`; `contract/m3-f4/port-squat` | PASS | e2e 50537473329 | PASS | yes, `M3-F4.md` §CI |
| M3-AC9 `/healthz`, `/status` | S5 | `unit/m3-s5/*`; `integration/m3-s5/status-markers`, `pin-refusal`; `contract/m3-s5/status-container` | PASS | ci 50755855733, e2e 50755855667 on `0f7b484` (an arm64 M3-S4 test race, fixed test-side) | PASS | yes, `M3-S5.md` §Results |
| M3-AC22 degraded `reason` | S5 | `unit/m3-s5/reason*`, `e2ee-log`; `integration/m3-s5/reason` | PASS | as above | PASS | yes |
| M3-AC11 gateway routing | S6a | `unit/m3-s6/gateway-*`; `contract/m3-s6/gateway-container` | PASS | ci 51045235701, e2e 51045235639 on `73fa489` | PASS | yes, `M3-S6.md` §CI on `73fa489` |
| M3-AC13 no token in access logs | S6a | `unit/m3-s6/access-log`; contract as above | PASS | as above | PASS | yes |
| M3-AC12 `file:` guard | S6b | `unit/m3-s6b/file-guard`, `file-guard-upstream`; contract as above | PASS | as above | PASS | yes |
| M3-AC17 re-escaping | S6b | `unit/m3-s6b/escape`, `gateway-bodies`, `gateway-buffering`; contract as above | PASS | as above | PASS | yes |
| M3-AC23 LAN only | S6c | `contract/m3-s6c/lan-only` | PASS (Pi `6477b89`) | ci 51111317121, e2e 51111317128 on `6477b89` | PASS | yes, `M3-S6c.md` §CI |
| M3-AC24 in-flight body budget | S6d | `unit/m3-s6d/budget`, `budget-never-releases` | PASS (Pi `5060e71`) | ci 51149955034, e2e 51149954918 on `5060e71` (the x64 E2E failure was M2-AC15-02, outside S6d; §3) | PASS | yes (`eeadb9b`) |
| M3-AC25 CLI temp files on the volume | S6d | `integration/m3-s6d/cli-tmp`; `contract/m3-s6d/cli-tmp` | PASS | as above | PASS | yes |
| M3-AC14 profile snapshots | S7 | `integration/m3-s7/snapshots`; `contract/m3-s7/snapshot-image` | PASS (Pi `315318e`) | ci 51291234436, e2e 51291234247 on `315318e` | PASS | yes (`cabf7df`, this branch) |
| M3-AC15 conflicts (A19 wording) | S8 | `contract/m3-s8/conflicts` | PASS (Pi `3694571`; mutation run `ae076d2`) | ci 51307135817, e2e 51307135783 on `3694571` | PASS | yes (`26ebe2f`, this branch) |
| M3-AC16 settings integrity, NEG | S8 | `contract/m3-s8/settings-integrity` | PASS | as above | PASS | yes (`26ebe2f`) |
| M3-AC10 egress confinement (A20 wording) | S9 | `contract/m3-s9/egress` | PASS (Pi `aef3bb8`, 6/6, 418 s) | ci 51320423116, e2e 51320423126 on `aef3bb8`: PASS on x64 (30.8 s) and arm64 (23.4 s) | PASS (`aef3bb8`) | yes, `M3-S9.md` §"Results on x64" |

### 2.1 Gaps found (with owners)
- **G1 (QA): M3-S2's final head.** `M3-S2.md` signs off "conditional on CI x64 and arm64 passing on `02e4ee0`". That row was never written. The suites are unchanged in substance since then and pass on both runners at `3694571` (Current column). **Done:** `M3-S2.md` §"x64 condition met".
- **G2 (QA): M3-S3's Jest layer on x64.** `M3-S3.md` asks for "one CI run on the pushed `6ff91d4` or later" for the Jest layer. `3694571` is later and is green on both runners (175/175 suites). **Done:** `M3-S3.md` §"x64 condition met".
- **G3: S9's x64 rows.** Done: `M3-S9.md` §"Results on x64", and the matrix row above.

## 3. Milestone-review data for the standing ties
### 3.0 Method
- **Runs:** every `e2e.yml` run created from 2026-12-16 (the `m2-done` tag, 06:38Z) to 2026-12-23. That is 70 runs, listed in `~/joplin-web-app-work/ci-evidence/m3-closeout/all-runs.tsv` and `runs.tsv`.
  - **Not counted:** 7 cancelled runs that started no job (`total_count` 0 from the jobs API), and 3 runs still going (51320423126 S9, 51329922362 `main`, and nightly 51306718797).
  - **Counted:** 60 runs, 120 runner jobs: 42 branch pushes, 11 `main` pushes and 7 nightlies. Every job ran the full gated Chromium set, so there are **60 first attempts per runner, 18 of them on `main`**.
  - **Overlap with M2:** M2's close-out ended at 49264905186, and its round 2 added 49278873188, 49372849270 and 49672125360. No other run fell between them and 2026-12-16.
- **Logs:** `gh run view <id> --log`, in `…/m3-closeout/logs/`, covered by `MANIFEST.sha256`.
- **Scripts:** M2's `parse.py`, `l20.py` and `summ.py`, unchanged, plus `block.py`, which prints one failure block. They are in `…/m3-closeout/tools/` and ran with `python3 -I` from outside the data directory.
- **Output:** `…/m3-closeout/out/`: `parsed.txt`, `l20.tsv` and `summ.tsv`.
- **Counting rules:** M2's (`M2-closeout.md` §1), with the user's decision of 2026-12-16: every run counts, nightlies included, and L20's third-occurrence HARD STOP applies on x64 too.
- **Sweep step, added after r1 (P3):** for the window, list every failing test of every layer on `main` pushes and nightlies, and read each one. That covers Jest (`ci.yml`), contract and E2E (`e2e.yml`). The tie scripts parse only Playwright blocks, which is how C1, C2 and F2 were missed at first. §3.4 holds the result.

### 3.1 Counts
| Tie / item | x64 (`ubuntu-26.04`) | arm64 (`ubuntu-26.04-arm`) | HARD STOP? | Runs |
|---|---|---|---|---|
| **L20** (a gated Chromium attempt with `browser SQLite failures in this test`) | **9** of 60 first attempts (15 %; 4 on `main`) | **9** occurrences: 8 at attempt 1, plus 50810881928's retry (2 on `main`) | **No.** The most in one run is 2, one per runner (50775273915 and 51284171398, both `main`). No runner had two in one run. | x64: 50026033199 (nightly, NET02), 50295165496, 50307687741, 50755855667, 50775273915, 50820829093, 51045235639, 51097339486 (H-COI-02, startup), 51284171398. arm64: 50371647700, 50437287910 (M2-AC8, startup), 50447243513, 50498295859, 50528549342, 50775273915, 50810881928 (retry), 51111317128, 51284171398 |
| **L25** (M2-AC15-01 `first-visit-claim`) | **3**, all at attempt 1 with the retry passing; 1 on `main` (1 in 18) | **1** (occurrence 7, attempt 1); 0 on `main` | **No.** No run failed `first-visit-claim` on both attempts. | x64: 49843179065, 50537473329, 51284171398. arm64: 50810881928. **Total since the diagnostic: 10 (arm64 6, x64 4).** |
| **L26** (an M2-AC6 search-poll `overlap` failure) | 0 | 0 | **No.** No qualifying failure; no Pi E2E run of M2-AC6 in M3. | The only M2-AC6 failures were in 50528549342 (both runners, both attempts). Those were the Data API probe's `ECONNREFUSED`, the M3-F4 port defect, so they are ordinary failures. Passes with `overlap` were not counted: that needs the artifacts' timelines. |
| **M2-AC15-02** cache-fill failure (outside the tie) | **7**: 6 at attempt 1 with the retry passing, 1 on both attempts (51149954918, recorded); 4 on `main`, one of them a nightly | 0 | n/a (the user's decision of 2026-12-23: diagnose; no HARD STOP) | 50329773869, 50556492166, 50775273915, 51032920513, 51084933917, 51145139569, 51149954918. All are before the diagnostic (`5278d18`), so none can be classified. Since then: 51289111226, `worker-served` on both runners |
| **FLAKE-1 reopen trigger** (M2-AC16-03 at attempt 1) | **4**, all with the retry passing; 1 on `main` | 0 | n/a (FLAKE-1 is already reopened) | 50410070894, 50782762890 and 51284171398: `Add title` timed out after the worker update (the 48354783568 shape). 51019933279: the worker update verdict was `unknown`, with no navigation committed (the 49264905186 shape). 50528549342 is the M3-F4 `ECONNREFUSED`, ordinary. |
| **Firefox smoke** (M2-AC18, not gating) | not swept per run | not swept per run | n/a | `3694571`: x64 1 failed; arm64 1 failed and 1 flaky |

### 3.2 Reading (for the milestone review; the decisions are the user's)
- **L20 is more frequent than in M2.**
  - M2's close-out counted 14 in 122 jobs (about 11 %). M3 has 18 in 120 jobs (15 %), with x64 equal to arm64.
  - Two of the 18 failed at startup (`openDatabase`).
- **L25 on x64:** 3 in 60 x64 first attempts (5 %), against 1 in 19 in M2's window. On `main`, 1 in 18 on x64 and 0 in 18 on arm64, below the tie's review line of about 1 in 10.
- **M2-AC15-02 fails at attempt 1 on x64 in 7 of 60 runs** (11.7 %, one on both attempts), and 0 on arm64. The diagnostic is now in place. The next x64 failure will say whether it is L25's `first-visit-claim`.
- **The FLAKE-1 trigger:** 4 x64 occurrences in 60 (6.7 %), on top of M2's 3. All are x64, and all are the two shapes already known.

### 3.3 Top-up (QA, 2026-12-23): e2e 51320423126 (S9, `aef3bb8`) and nightly 51306718797 (`main`, `a7447fb`)
Same method and scripts; the logs are in `…/m3-closeout/logs/`. `main` 51329922362 was still running here; it is counted in §3.6.

| Item | 51320423126 x64 | 51320423126 arm64 | 51306718797 x64 | 51306718797 arm64 |
|---|---|---|---|---|
| Gated Chromium | 90 passed, 2 flaky | 92 passed | 96 passed, 1 flaky (M2-AC15-02), 1 did not run: M2-AC16-03's retry. The step hit its 3300 s budget (`Timed out waiting 3300s for the test suite to run`, `96 passed (55.0m)`); **the run is red for that** | 98 passed |
| L20 | **1**: M2-AC19-E02, attempt 1 | 0 | 0 | 0 |
| L25 / L26 / FLAKE-1 trigger | 0 / 0 / 0 | 0 / 0 / 0 | 0 / 0 / **1**: M2-AC16-03 attempt 1 failed after **1407 s** with the verdict `unknown` ((i) a reload requested: seen; (ii) the old version redundant and the new one activating or activated: missing; (iii) no main-frame navigation committed within 60 s: seen). The retry never started | 0 / 0 / 0 |
| M2-AC15-02 cache-fill | **1**, attempt 1; not classifiable (`aef3bb8` predates `5278d18`) | 0 | **1**, attempt 1; not classifiable (`a7447fb` predates it) | 0 |
| Contract | 196/197: `ac2-sigterm-syncing` (M3-S1 F2) | 197/197 | (not swept) | (not swept) |

**Totals with the top-up** (62 runs, 62 first attempts per runner, 19 of them on `main`):
- **L20:** x64 10, arm64 9. No HARD STOP.
- **L25:** x64 3, arm64 1. No HARD STOP.
- **L26:** 0.
- **M2-AC15-02:** x64 9 (14.5 %; 5 on `main`), arm64 0.
- **FLAKE-1 trigger:** x64 5, arm64 0. (r1 C1: §3.3 first read the nightly as 0. The `did not run` test was this trigger's retry.)
- **A new failure shape, for FLAKE-1:** an M2-AC16-03 attempt that lasts 1407 s (23.5 min, against about 160 s normally), then uses up the gated step's 3300 s budget, so the retry can't run. Recorded in `FLAKE-1.md`.

**M3-S1 `ac2-sigterm-syncing`, a contract test, not a tie:** x64 2, in 50783072839 (`main` nightly) and 51320423126; arm64 0. Contract failures were not swept in §3.1, so the earlier contract record covers only the `ac2-sigterm-*` grep made for Finding F2.

### 3.4 Contract and Jest failures on `main` and nightlies (r1 C2; the sweep step of §3.0)
**Swept:** the 20 `ci.yml` runs on `main` since `m2-done` (`…/m3-closeout/ci-main-runs.tsv`; 18 success, 1 failure, 1 running), and the contract layer of the 19 `main` e2e runs with logs (18 in §3.1, plus nightly 51306718797). This matches the lead's sweep of 136 logs.

| Run | Layer, runner | Test | Classification |
|---|---|---|---|
| ci **51313021672** (`main`, `b04266e`, a docs-only commit, 2026-12-23) | Jest integration, arm64 | `tests/integration/m3-s7/snapshots.test.ts` `ac14-i05`, line 393: the "other device" real-CLI batch (`sync`, `use`, `mknote`, `sync` on a fresh profile against the filesystem target) **exited 1** (`otherDevice: 1`, expected 0). The steps before it passed: the documented restore, the old CLI opening the restored profile | **Unclassified.** Neither the job log nor the artifact (`test-results-ci-ubuntu-24.04-arm`, kept in `~/joplin-web-app-work/ci-evidence/51313021672/arm64/`) holds the batch's output, because the assertion carries only the exit code. The next `main` ci (51329922215) passed. The test passed on x64 in the same run, on every other CI run since the M3-S7 merge, and 3 times on the Pi. **Owner: QA.** **Next step:** a test-side diagnostic: on a non-zero exit, `ac14-i05` puts the batch's last output lines (scrubbed) into the failure message. No assertion changes. Then classify the next occurrence. Recorded in `M3-S7.md`. |
| e2e nightly **50607620717** (`main`, `d903b9c`, 2026-12-20) | contract, x64 | `tests/contract/m3-s4/token-rotation.test.ts` `ac8-restart`, line 84, `clipperAfter[1]` | **The known `log-clipper.txt` write race, already fixed.** It is M3-S5's classification (ii): the CLI writes its request log asynchronously. M3-S5 recorded it on arm64 only (50755855667). The fix `b9180ff` (polling for the line) landed on 2026-12-21, after `d903b9c`. Nothing is open: `3694571` and later pass. Recorded in `M3-S5.md`. |
| e2e nightly **50783072839** (`main`, `a60e427`, 2026-12-21) | contract, x64 | `tests/contract/m3-s1/shutdown.test.ts` `ac2-sigterm-syncing`, the ppid check | **M3-S1 Finding F2:** a host-tracer read during the child's own release. **Fixed:** merged to `main` as `e138819` (§3.6). |

### 3.6 Top-up 2 (QA, 2026-12-23): the last pending `main` runs and the F2 fix's CI
Same method and scripts (`summ.py`, `l20.py`, `parse.py`). The logs are in `~/joplin-web-app-work/ci-evidence/m3-closeout/topup2/`. Every run below is at attempt 1 (`run_attempt` 1, every job green, no re-run).

| Run | Head | Gated Chromium x64 / arm64 | L20 / L25 / L26 / FLAKE-1 trigger / M2-AC15-02 | Contract x64 / arm64 | Jest x64 / arm64 |
|---|---|---|---|---|---|
| e2e **51329922362** | `main`, `ae25128` | 92/92 / 92/92, no flaky | 0 / 0 / 0 / 0 / 0 | 191/191 / 191/191 | (ci 51329922215: passed, §3.4) |
| ci **51345148107** | `main`, `169f2d9` | | | | 1504/1504 / 1504/1504 |
| e2e **51345148500** | `main`, `169f2d9` | 92/92 / 92/92, no flaky | 0 / 0 / 0 / 0 / 0 | 197/197 / 197/197 | |
| ci **51356045612** | `fix/M3-S1-F2-tracer`, `45eaa0c` | | | | 1514/1514 / 1514/1514 |
| e2e **51356045788** | `fix/M3-S1-F2-tracer`, `45eaa0c` | 92/92 / 92/92, no flaky | 0 / 0 / 0 / 0 / 0 | 197/197 / 197/197 | |

- **No new occurrence of any tie, of the FLAKE-1 trigger or of M2-AC15-02.** The totals of §3.3 stand over 65 runs (21 on `main`): L20 x64 10 and arm64 9; L25 x64 3 and arm64 1; L26 0; M2-AC15-02 x64 9; FLAKE-1 trigger x64 5. No HARD STOP.
- **Firefox smoke (M2-AC18, not gating; not swept per run, as in §2):** it failed in all three e2e runs, at the same tests as on `3694571`: M2-AC18-02, and on some runners M2-AC18-01, with `WEB-SQLITE-1` (browser SQLite failures) and `locator.waitFor` timeouts. That is no change from §2's row, and it is not counted.
- **M3-S1 F2, x64 PASS.** All four `ac2-sigterm-*` and `ac2-init*` tests pass on both runners in all three e2e runs. The x64 traces of 51356045788 (artifact `test-results-e2e-ubuntu-26.04`, kept in `~/joplin-web-app-work/ci-evidence/51356045788/x64/`) now carry the thread count and show F2's shape on CI:

| Case | Child | First `Z` | `Z` with one thread | Gone | Window, old clock / new clock | Reap record |
|---|---|---|---|---|---|---|
| `ac2-sigterm-serving` | `server start` | +33.4 ms | +42.7 ms | +45.3 ms | 11.9 ms / 2.6 ms | 117 ≥ 116 |
| `ac2-sigterm-syncing` | `sync` | +61.5 ms | +68.7 ms | +69.1 ms | 7.6 ms / 0.4 ms | 126 ≥ 124 |

  In both, the leader read `Z` with more than one thread for 7 to 9 ms before it became reapable, and the supervisor reaped it within 3 ms after that. This is the mechanism the lead asked the next trace to show. These windows are far below 100 ms; the two failures recorded earlier were the long tail of the same pre-reapable window.

### 3.5 The Pi clauses of the HARD STOPs (r1 C3)
- **L25** (ARCHITECTURE §9: M2-AC15-01 `first-visit-claim` on both attempts on one runner, **or a second Pi occurrence**):
  - the Pi count stays **0**;
  - the only Pi E2E run of M2-AC15-01 in M3 was QA's FLAKE-1 diagnostic run of 2026-12-23 (`FLAKE-1.md`, "M2-AC15-02 gets the `first-visit` diagnostic"). It passed, with `first-visit: worker-served (documents N N W; controller set; / cached)`.
- **L26** (any Pi occurrence): no Pi E2E run of M2-AC6 was made in M3. The count stays 0.

## 4. Open follow-ups (each with an owner)
1. **QA: top up the audit** with `main` e2e 51329922362 and the merged head's first CI: ci 51345148107 and e2e 51345148500 on `169f2d9`. **Done** (§3.6): all green, no new occurrence.
2. **QA: G1 and G2.** Done: the addenda are in `M3-S2.md` and `M3-S3.md` ("x64 condition met").
3. **G3:** done (S9's x64 rows).
4. **QA, in M5-S4: M5-AC8's re-run** of `ac10-c1` to `c4` and `c6` against `deploy/compose.yaml` (ADR-0003 A20 §3). It needs a way to start that file's `headless` on the test stack. Lead S9 r1 M1: keep `c1` paired with `c2` and `c6`.
5. **QA: FLAKE-1's artifacts.**
   - 49009638682 arm64 is now collected (`FLAKE-1.md`, §"M3 close-out audit").
   - Still to collect: the x64 `sw-*.json` of the 5 new trigger runs: the 4 of §3.1 and nightly 51306718797 (§3.3). They expire from about 2027-01-17.
   - FU-F1-6 is still open.
6. **Pin bumps (QA, per bump):**
   - the A16 `fg10` oracle procedure (`M3-S6.md`);
   - the O-S6c-1 `git grep`;
   - the A19 re-check of `BaseItem.itemsThatNeedSync` (`M3-S8.md`);
   - the A20 markup-language extraction (`M3-S9.md`, Q-S9-1).
7. **Architect, carried from M3-S3:** a note on M3-AC20 pointing to the A9 §4 exception (`M3-S3.md` §Sign-off). Check it is done.
8. **SE / CI, carried from M3-S3:** the arm64 runner's 300 s upstream fetch timeout (`M3-S3.md` §Sign-off). Together with M2-AC28-C02-PROMISOR, the same theme: fetching the upstream cache in CI.
9. **QA, before the next pin bump: record the 17 L20 and 3 L25 occurrences** that were not recorded before this audit, in the L20 and L25 records. This file is the record for now.

10. **M3-S1 Finding F2's test-side fix: landed** (`main` `e138819`; lead approved in `docs/reviews/M3-S1-F2-r1.md`). The host tracer reads `num_threads`; the zombie clock starts at `Z` with one thread; a ppid of 0 counts as "being released"; the stop-budget backstop is kept. The tolerance and both reap proofs are unchanged. RED, the replay and the negative controls are recorded in `M3-S1.md`. x64: PASS (§3.6).

## Disputes
(none)
