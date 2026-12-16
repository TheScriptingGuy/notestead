# M2 close-out: acceptance matrix and milestone-review data

QA specialist, 2026-12-14. Branch `docs/M2-closeout`, cut from `main` `e1b4a95` (all M2 stories merged). This is a docs-only task. No local test run was made: the evidence comes from CI logs and artifacts read with the `gh` CLI, and from the story plans and STATUS. It is modelled on the M1 close-out (`docs/reviews/M1-closeout-r1.md`, `-r2.md`).

Contents:
1. The sources and the method.
2. The acceptance matrix, and the gaps in the record.
3. The milestone-review data for the standing ties: L20, L25, L26, the FLAKE-1 area, FLAKE-3 and the Firefox smoke.
4. The follow-ups carried into M3 and later, each with an owner.
5. QA's recommendation per tie. **These are recommendations for the user to decide; none of them is a decision.**

## 0. Summary
- **Product:** every gating M2 acceptance criterion passes on arm64 and x64 in CI. The latest `main` e2e run with a result, 49247671512 at `5038a21`, ran 92 of 92 Chromium tests at attempt 1 on both runners. `ci` 49278873123 at `e1b4a95` is green on both runners, with lint and types.
- **Gaps in the record** (section 2.1):
  - The x64 rows of M2-S1, M2-S2 and M2-S3 were never written into their own plans, which still say PENDING-CI.
  - M2-AC32's `@network` tests have never run on CI.
  - The three `@characterisation` specs have never run on CI, because no workflow sets `NOTESTEAD_CHARACTERISATION_TESTS`.
  - Superseded PENDING-CI lines are not annotated.
  - **Many CI runs were never reviewed**, mostly the nightly ones. They hold unrecorded L20, L25 and L26 occurrences and three FLAKE-1 reopen triggers.
- **Ties:**
  - **L20:** 14 qualifying Chromium occurrences in CI since the 2026-11-13 decision: arm64 5, x64 9. No run had three on one runner.
  - **L25:** 6 occurrences (arm64 5, x64 1). On arm64 that is 4 in 19 first attempts on `main` since the diagnostic, above the tie's ~1 in 10 review line.
  - **L26:** 2 occurrences (arm64 1, x64 1, the x64 one new). That is 1 in 12 first attempts on `main` per runner.
  - **FLAKE-1:** its reopen trigger has fired three times on x64.
  - **FLAKE-3:** 0 recurrences in 20 first attempts.
  - **Firefox:** 0 of 3 on both runners. The longest run of consecutive green results on `main` is 2 on x64.

## 1. Sources and method
- **STATUS:** `docs/backlog/STATUS.md` at `e1b4a95`: the M2 row and the bullets from 2026-11-13 to 2026-12-14.
- **Story plans:** `docs/test-plans/M2-S1.md` … `M2-S13.md`, `SEARCH-1.md`, `DNS-1.md`, `DNS-2.md`, `CI-M2-S2-x64-arm64.md`, `FLAKE-1.md`, `FLAKE-3.md`, `WEB-SQLITE-1.md`.
- **Architecture:** `docs/architecture/ARCHITECTURE.md` §9, L20, L22, L25 and L26 (their tie rules and review lines).
- **Reviews:** `docs/reviews/M2-S11-r1.md`, `M2-S12a-r1.md`, `M2-S12b-r1.md`, `M2-S13-r1.md`, and the earlier reviews cited in STATUS.
- **CI job logs:**
  - **Which runs:** every `e2e.yml` run created on or after 2026-11-13: 61 completed runs, from 44545010017 (2026-11-19) to 49264905186 (2026-12-14), on `main` (push and schedule) and on story branches. 122 runner jobs in all.
  - **How they were fetched:** `gh run view <id> --log`.
  - **Where they are kept:** `~/joplin-web-app-work/ci-evidence/m2-closeout/logs/`. `MANIFEST.sha256` covers the 61 logs and `runs.tsv`.
  - **The scripts:** in `…/m2-closeout/tools/`. `parse.py` lists every Playwright failure block. `l20.py` lists the Chromium blocks with `browser SQLite failures`. `summ.py` gives the per-job Chromium and Firefox counts.
  - **Their output:** in `…/m2-closeout/out/`: `parsed.txt`, `l20.tsv`, `summ.tsv`.
- **Not included:** the in-progress `main` run 49278873188 (`e1b4a95`). It was still running when this was written.
- **CI artifacts read directly** (with `gh run download`, into `~/joplin-web-app-work/ci-evidence/<run>/`):
  - 49145487812, both runners: the `search-index-timeline.json` files and `l20-scan.json`.
  - 48354783568, 49009638682 and 49264905186, x64: M2-AC16-03's `sw-*.json` and `browser-console-up.log`.
- **`ci.yml` 49278873123** at `e1b4a95` (log only): the S13-C17/D08 rows, the acceptance totals and the lint step.
- **What counts as an L20 occurrence here.** A gated Chromium test attempt whose failure block contains `browser SQLite failures in this test`. The failure lines quoted in the block give the database: `INSERT logs` is the log database, and anything else is the main one.
  - The CI job logs do not carry the `scan-l20` table, which goes only to the job summary. So "startup failed" is judged from the failure point: a test that never reached the sync wizard.
  - Firefox records are excluded, as the tie excludes them.
- **What a "first attempt" is.** One per runner job. Retries (`-retry1`) are not counted. Rates are given with a 95 % Wilson interval.
- **Test ownership in M2:** `git log m1-done..main --no-merges` on `tests/`, `playwright.config.ts` and the Jest configs gives 335 commits, all `Agent: qa-specialist`.

## 2. Acceptance matrix

"Recorded" means the x64 row is written per criterion in the story's own plan. The arm64 column is the Pi sign-off plus the CI arm64 runner.

| Criterion | Story | arm64 | x64 | Run id / plan section | x64 recorded in the story plan? |
|---|---|---|---|---|---|
| M2-AC1, AC1 NEG | S1 | PASS (Pi, 2026-10-20/21) | PASS | e2e 40102184409 (proof run 5; only the aggregate "E2E 16/16 x64" in `DNS-1.md` §Results and `CI-M2-S2-x64-arm64.md` §Proof run 5). Re-checked here: main e2e 49247671512, attempt 1, both runners | **No.** `M2-S1.md:127`, `:196`, `:236`, `:252` still say PENDING-CI (**G1**) |
| M2-AC2, AC2 NEG | S1 | PASS | PASS | as above | **No** (**G1**) |
| M2-AC3, AC4, AC5 (+ L1 NEG) | S2 | PASS (Pi, 2026-10-21) | PASS | as above; 49247671512 | **No.** `M2-S2.md:170`, `:221` (**G1**) |
| M2-AC6 + NEG | S3 | PASS (Pi, `fc326a2`) | PASS | proof run e2e 44545010017 (x64 and arm64 at attempt 1, checked in the job log); 49247671512. Under the L26 tie (§3.3) | **No.** `M2-S3.md:17`, `:507`, `:943`, `:984`, `:1057` say PENDING-CI; the proof run is only in STATUS (**G2**) |
| M2-AC7a, M2-AC7b | S3 | PASS | PASS | 44545010017. AC7a 1.4 min on x64 and 1.7 min on arm64 (job log), against a 12.5-minute gate | **No** (**G2**) |
| M2-AC8 | S3 | PASS | PASS | 44545010017 | **No** (**G2**) |
| WSQ-01…03 (the L20 characterisation, part of S3) | S3 | PASS | PASS | 44545010017; 49247671512 | **No** (**G2**) |
| M2-AC9 (NEG 1, NEG 2) | S4 | PASS | PASS | e2e 44764451854 and 44764658420; `M2-S4.md` §Results (CI) | Yes |
| M2-AC10 `@network` | S4 | PASS | PASS | 44764658420 (dispatch), plus **22 of 22 nightly runs PASS on both runners** (2026-11-21 to 12-13, read in the logs here) | Yes (the dispatch) |
| M2-AC11, AC12, AC13 (+ NEG) | S6 | PASS | PASS | e2e 44916780202; `M2-S6.md` §Results (CI) | Yes |
| M2-AC15-01, -02 NEG | S5 | PASS | PASS | e2e 46125470188; `M2-S5.md` §Results (CI). AC15-01 is under the L25 tie (§3.2) | Yes |
| M2-AC16-01, -02 NEG, -03 | S5 | PASS | PASS | 46125470188. FLAKE-1 area (§3.4) | Yes |
| M2-AC17-01…04 | S7 | PASS | PASS | e2e 47067901271; `M2-S7.md` Results part 4 | Yes |
| M2-AC18, the Firefox smoke (non-gating characterisation) | S7 | **criterion met**: it runs in every e2e run, never gates, and is recorded per runner. The smoke itself is mostly red (§3.6) | criterion met | 47067901271 and every later run; `M2-S7.md` part 4 and "After the merge" | Yes. The per-run tally stops at 47813167089 (**G9**) |
| M2-AC14 + NEG | S8 | PASS | PASS | e2e 47704875993; `M2-S8.md` §x64 | Yes |
| M2-AC19 | S9 | PASS | PASS | e2e 47911660958; `M2-S9.md` §9 | Yes |
| M2-AC20 | S10 | PASS | PASS | e2e 47813167089; `M2-S10.md` §x64 | Yes |
| M2-AC21, M2-AC40 | S11 | PASS | PASS | e2e 48978902550, ci 48978902541; `M2-S11.md` §Results on x64 and arm64 CI | Yes |
| M2-AC22…AC28 | S12a | PASS | PASS | e2e 49138502217, ci 49138502188; `M2-S12a.md` §x64 sign-off run | Yes |
| M2-AC29…AC31 | S12b | PASS | PASS | e2e 49227983903 (`09d3647`). The sign-off was conditional on `ci` being green at a head with `748e500`. That run is ci 49238129845 and e2e 49238129869 at `7601be5`, green, recorded only in STATUS | **Partly** (**G4**) |
| M2-AC32 real plugins (`NET01…NET04`, `@network`) | S12b | PASS on the Pi (NET01 after QA's fix; NET02, NET03). NET04 is nightly only | **Never run**, on x64 or on CI arm64. No scheduled run has happened since the merge. `rp-01`/`PD-*` (acceptance) pass on CI | `M2-S12b.md` §Results (VERIFY) | **No** (**G5**) |
| M2-AC33, M2-AC34 | S13 | PASS | PASS | ci 49251693793. S13-C17 and S13-D08 (not pushed at sign-off) pass on both runners in main ci 49278873123, recorded here (acceptance 376/376 on both) | **Partly**: the plan says "not pushed" (**G6**, closed by this record) |
| M2-AC35 | SEARCH-1 | PASS | PASS | e2e 48027924330; `SEARCH-1.md` §QA sign-off | Yes |
| M2-AC36 | SEARCH-1 | PASS | PASS | `ac36-results.json`, identical on `ubuntu-24.04` and `-arm` (48027924330) | Yes |
| M2-AC37 browser characterisation | SEARCH-1 | PASS (Pi campaign) | **Never run on any CI runner** (`@characterisation`) | `SEARCH-1.md` Parts 2 and 3 | "Not planned" by A5 and D9 (**G7**) |
| M2-AC38 | SEARCH-1 | DONE (O11) | n/a | `SEARCH-1.md` Results part 4 | n/a |
| M2-AC39 | SEARCH-1 | **n/a**: the user chose documentation only (O11 (a)) | n/a | same | n/a |
| DNS1-AC1…AC4 | DNS-1 | PASS | PASS | 40102184409; `DNS-1.md` §QA sign-off | Yes |
| DNS1-AC5a | DNS-1 | PASS | PASS | 40102184409 | Yes |
| DNS1-AC5b | DNS-1 | moved to DNS2-AC4 (user, 2026-10-25) | | | |
| DNS2-AC1, AC2, AC5 | DNS-2 | PASS | PASS | R-3 46481747200, E1/E2; `DNS-2.md` RU-D20 | Yes |
| DNS2-AC3 | DNS-2 | decided (ADR-0012, user 2026-11-29) | n/a | | n/a |
| DNS2-AC4 | DNS-2 | PASS | PASS | 46543383254, 46747074555, 47020085200; `DNS-2.md` §AC4 verdict | Yes. The standing reopen watch is only partly checked (**G8**) |
| FLAKE-1 CI proofs (R2; reopen merge) | FLAKE-1 | PASS | PASS | 47693369621 (R2); 48015986849 (M2-AC16-03 at attempt 1, both runners). The late branch and the C-stall handling were proven by unit tests only | Yes. **The reopen trigger has fired since** (§3.4) |
| FLAKE2-H01/E01/N01 | FLAKE-2 | PASS | PASS | 47895196234 | Yes (`M2-S4.md`, FLAKE-2) |
| M2-AC14-E01/E02 after the fix | FLAKE-3 | PASS | PASS | 49028752038 (attempt 1 on both) | Yes (`FLAKE-3.md`) |

**Definition-of-done items:**
- Lint and type checks are clean on `main`: ci 49278873123, step "Lint and type checks", on both runners.
- No `tests/**` commit in M2 by anyone but QA (§1).
- The `ci.yml` arm64 `tests 1 / fail 1` block is the T90 interlock NEG, which is designed to fail. It is not a failure.

### 2.1 Gaps found (with owners)
*Status after round 1 (2026-12-14): G1, G2, G3, G4 and G6 are closed by QA records, and G9's counts are recorded in their home plans (§6). Update 2026-12-16: G5 is closed, because M2-AC32 ran in the nightlies (§7). G7 is decided (CC-CHAR goes to the nightly). G8 remains open.*

- **G1 (QA, major for the record, as in M1 close-out C1):** `M2-S1.md` and `M2-S2.md` have no x64 row per criterion.
  - x64 passed in proof run 5 (40102184409). STATUS line 12 says "the M2-S1/M2-S2 x64 rows pass".
  - It is on record only as aggregate counts in `DNS-1.md` and `CI-M2-S2-x64-arm64.md`.
  - **Fix:** append an `## x64 (CI)` record to each plan, citing 40102184409 and the current main e2e 49247671512, with the test IDs. Annotate the PENDING-CI lines.
- **G2 (QA, major for the record):** `M2-S3.md` never recorded its x64 proof run, e2e 44545010017 and ci 44545009964 at `ac0f397`. That covers 25 of 25 on both runners, the M2-AC7a gate and L20 0/0.
  - The "Results at a glance" row still reads "x64 (CI) PENDING-CI".
  - **Fix:** as for G1.
- **G3 (QA, minor, as in M1 C3):** superseded PENDING-CI lines carry no "(superseded …)" pointer. They are in:
  - `M2-S4.md:307`, `:654`, `:699`, `:932`;
  - `M2-S5.md:9`, `:359`, `:392`, `:506`, `:591`, `:612`, `:700`, `:726`;
  - `M2-S6.md:8`, `:269`, `:327`;
  - `M2-S8.md:113`, `:148`, `:229`;
  - `M2-S9.md:172`, `:318`;
  - `M2-S10.md:207`–`:209`;
  - `M2-S11.md:182`;
  - `M2-S12a.md:670`;
  - `SEARCH-1.md:269`;
  - `DNS-2.md:97`, `:704`, `:705`, `:940`.
- **G4 (QA, minor):** `M2-S12b.md`'s conditional sign-off needs its confirming run, ci 49238129845 and e2e 49238129869 at `7601be5` (both green), recorded in the plan.
- **G5 (QA + ci-cd):** M2-AC32 `NET01`–`NET04` have never run on CI, and its x64 row is empty.
  - The first scheduled e2e run after the M2-S12b merge must include them.
  - ci-cd confirms that the nightly `network` set includes `m2-s12b/real-plugins.spec.ts`, and that CC-DRIFT's NET04 runs there.
  - QA records both runners.
  - Until then M2-AC32 is **PASS on arm64 (Pi), x64 not run**.
- **G6 (closed here):** S13-C17 and S13-D08 pass in ci 49278873123 on `ubuntu-24.04` and `-arm`.
- **G7 (ci-cd CC-CHAR, open since 2026-11-27, user decision RU-25):** no workflow sets `NOTESTEAD_CHARACTERISATION_TESTS`, so three `@characterisation` specs have never run on CI:
  - `H-SWU-01` (`harness/sw-update.spec.ts`);
  - `FL1-C01` (`harness/first-visit-cache.spec.ts`);
  - `S1-37-*`, M2-AC37 (`search-1/search-index-overlap.spec.ts`).

  The x64 behaviour of L22 (H-SWU-01) and L25 (FL1-C01) is therefore known only from the gated tests' flakes.
- **G8 (QA + ci-cd):** DNS-2's standing reopen rule is "any `lookup server` line in an E2E web log on `main`".
  - **What was checked:** the job logs of all 61 runs. They show only the deliberate contract NEG `dns1-c1-neg` (2 lines per run).
  - **What was not checked:** the E2E web logs themselves, which live in the artifacts and the job summary. QA has not read them since AC4 (47020085200). The lead's DNS-2 minor ("the gate must show the web logs were read") is still open.
- **G9 (process, orchestrator + QA):** runs nobody reviewed.
  - **Which runs:**
    - 16 of the 22 nightly `schedule` runs and two `main` pushes, 49092417711 and 49145487812, are cited in no plan, review, worklog or STATUS line (`grep -r <run id> docs/`, excluding this file);
    - the red M2-S4 merge run 44779362601 (x64 M2-AC9-02 failed on both attempts, the FLAKE-2 signature before FLAKE-2 existed).
  - **What they hide:** 8 L20 occurrences, 2 L25 occurrences, L26 occurrence 2, two of the three FLAKE-1 reopen triggers, and an unclassified arm64 `H-COI-02` flake (49145487812: `page.reload: Target page, context or browser has been closed`).
  - **The Firefox count** in `M2-S7.md` skipped the scheduled runs and stops at 47813167089.
  - **Two more M2-AC6 failures before the timeline existed** are missing from L26's "In CI" list: 45407529185 and 46260194220, both arm64 and scheduled.

## 3. Milestone-review data for the standing ties
### 3.1 L20 (WEB-SQLITE-1): CI occurrences since the 2026-11-13 decision
Window: all 61 e2e runs from 2026-11-19 to 2026-12-14, on the runners `ubuntu-24.04` and `-arm` until 2026-11-30, and `ubuntu-26.04` and `-arm` after that. Every occurrence below was attempt 1 and its retry passed: CI shows each one as flaky.

| # | Run (event, branch) | Runner | Test | Failing statement | DB | Startup | Recorded before? |
|---|---|---|---|---|---|---|---|
| 1 | 45349458461 (push, M2-S5) | 24.04-arm | M2-AC9-03 | `rc 10`, `SELECT note_tags` | main | no (teardown) | yes (`M2-S5.md:560`) |
| 2 | 45822332014 (schedule) | 24.04-arm | M2-AC1 | `rc -1`, `INSERT logs` | log | no | **no** |
| 3 | 46432548708 (schedule) | 24.04-arm | M2-AC16-03 | `rc 10`, `INSERT logs` | log | no | **no** |
| 4 | 47067901271 (push, M2-S7) | 26.04 | M2-AC15-01 | `rc 10`, `INSERT logs` | log | no | yes (F-c) |
| 5 | 47266491423 (schedule) | 26.04-arm | M2-AC9-03 | `rc -1`, `INSERT logs` | log | no | **no** |
| 6 | 47266491423 (schedule) | 26.04 | M2-AC16-01 | `rc -1`, `SELECT notes` | main | no | **no** |
| 7 | 47517748320 (schedule) | 26.04 | M2-AC17-02 | `rc 10`, `SELECT resources` | main | no | **no** |
| 8 | 47704875993 (push, main) | 26.04 | M2-AC9-03 | `rc -1`, `INSERT logs` | log | no | yes (`M2-S8.md`) |
| 9 | 47813167089 (push, main) | 26.04 | M2-AC7b | `rc -1`, `INSERT logs` | log | no | STATUS only ("candidate") |
| 10 | 47832817596 (schedule) | 26.04-arm | M2-AC16-03 | `rc -1`, `INSERT logs` | log | no | **no** |
| 11 | 49009638682 (schedule) | 26.04 | FLAKE2-H01 | `rc 10`, `INSERT logs` | log | no | **no** |
| 12 | 49009638682 (schedule) | 26.04 | M2-AC17-02 | `rc -1`, `INSERT logs` | log | no | **no** |
| 13 | 49129361057 (push, M2-S12a) | 26.04 | M2-AC9-01 | `rc -1`, `INSERT logs` | log | no | yes (`M2-S13.md`) |
| 14 | 49251693767 (push, M2-S13) | 26.04 | M2-AC26-02 | `rc -1`, `INSERT notes` | main | **yes**: the app never reached the sync wizard (180 s) | yes (`M2-S13.md`) |

**Counts per runner:**
- **arm64: 5** in 61 jobs (8.2 %, Wilson 3.6–17.8 %). On 24.04-arm: 3 in 23 jobs. On 26.04-arm: 2 in 38.
- **x64: 9** in 61 jobs, all on 26.04: 9 in 38 jobs, of which 8 jobs had at least one (21.1 %, Wilson 11.1–36.4 %). On 24.04: 0 in 23.
- **Per gated Chromium test executed** (approximately per app start):
  - x64 26.04: 9 / 2 762 (0.33 %, Wilson 0.17–0.62 %);
  - arm64 26.04: 2 / 2 762 (0.07 %).

**By database and startup:**
- log database: 10;
- main database: 4, of which 3 reads and 1 write (`INSERT notes`);
- startup impaired: 1 (#14, x64).
- 13 of the 14 were detected only by the teardown WS-1 check, with the test body passing.
- No CI occurrence showed shape A (a lost edit).

**Most in one runner's share of a run:** 2, on x64 (49009638682). The arm64 most is 1. So **no HARD STOP condition** (a third occurrence) was reached on any runner.

**Local Pi occurrences since 2026-11-13**, as recorded in the plans and STATUS (not recounted here):
- M2-S4: 3, at most 1 per run;
- M2-S5: story total 7 including CI, at most 2 per run;
- M2-S6: 1 in the SE's dev run;
- FLAKE-1: F-a;
- FLAKE-2: H01 2 in 24 starts;
- M2-S9: 2 in about 66 starts;
- SEARCH-1: 1;
- M2-S12b: 1 for QA (M2-AC27-01, `rc -1 COMMIT` plus `openDatabase`, a startup failure) and 1 in the SE's run (M2-AC26-02).

No local run reached a third occurrence.

**Reading the numbers.**
- The x64 rate is no longer unknown. On the 26.04 images it is **higher than arm64**: 9 against 2 occurrences in the same 38 runs. The intervals barely overlap per job.
- The earlier ARCHITECTURE wording ("x64 rate unknown", the arm64-only HARD STOP) no longer matches the data.
- The FLAKE-2 follow-up FU-F2-1 ("clock install after startup if H01 shows 2 in 5") is not triggered: 1 H01 occurrence on CI in 38 x64 runs.

### 3.2 L25 (first visit not cached): count and status
- **Tie rule** (ARCHITECTURE L25):
  - **HARD STOP:** if M2-AC15-01 fails `first-visit-claim` on both attempts on one runner in one run, or on a second Pi occurrence.
  - **Review:** the architect reopens the mitigation question above about 1 in 10 first attempts on any runner.
- **Occurrences** (all attempt 1, all with the retry passing):

| # | Run (event) | Runner | Classification | Recorded before? |
|---|---|---|---|---|
| 1 | 47020085200 (schedule, 2026-12-03) | 26.04-arm | F-d, unclassified (before the diagnostic) | yes |
| 2 | 47813167089 (push, 2026-12-07) | 26.04 | `first-visit-claim` (version 0 activated 21 ms after the navigation) | yes |
| 3 | 47832817596 (schedule, 2026-12-07) | 26.04-arm | `first-visit-claim` (15 ms) | **no** |
| 4 | 48027924330 (push, 2026-12-08) | 26.04-arm | `first-visit-claim` (8 ms) | yes (STATUS "occurrence 3") |
| 5 | 49036979990 (push, 2026-12-12) | 26.04-arm | `first-visit-claim` (20 ms) | yes (STATUS "occurrence 4") |
| 6 | 49145487812 (push, 2026-12-13) | 26.04-arm | `first-visit-claim` (15 ms) | **no** |

- **Corrected count: 6** (arm64 5, x64 1). STATUS has 4. The STATUS numbering ("occurrence 3", "4") shifts by one from 47832817596 on.
- **No HARD STOP condition:** no run failed on both attempts, and the Pi count is still 0 (FL1-C01 0 of 60).
- **Rate in the window since the diagnostic** (from 47693369621 onward):
  - **arm64: 4 in 19 first attempts on `main`, 21.1 % (Wilson 8.5–43.3 %).** Counting the branch runs too, 4 in 28 (14.3 %, Wilson 5.7–31.5 %). **Above the ~1 in 10 review line either way.**
  - x64: 1 in 19 on `main` (5.3 %, Wilson 0.9–24.6 %), and 1 in 28 counting branches.
- **Same assertion, outside the tie:** M2-AC15-02 (NEG) failed at the same cache-fill assertion ("Cache Storage `v1` holds every cacheable path of the online load") three times:
  - 46141997311, arm64, schedule;
  - 47646950299, arm64, schedule;
  - 49129361057, x64, M2-S12a branch.

  M2-AC15-02 has no `first-visit` diagnostic, so under today's rules these are ordinary failures that cannot be classified. They are very probably the same mechanism. See the follow-ups (QA).

### 3.3 L26 (synced note missing from web search): the tie data
- **Window:** e2e runs from 48027924330, where AC35's recorder is on `main`. The review counts one first attempt per e2e run on `main` (`M2-S3.md` L26 rules).
- **Occurrences:**

| # | Run (event, head) | Runner | Attempt | Verdict and timing | Other failures in the test | Recorded before? |
|---|---|---|---|---|---|---|
| 1 | 48082814196 (schedule, `8a6075a`) | 26.04-arm | 1 (retry `no-overlap`, pass) | `overlap`: decryption starts 121 ms into the run and ends 126 ms before its end | none | yes |
| 2 | **49145487812** (push, `ec2ab6d`, 2026-12-13) | **26.04 (x64)** | 1 (retry `no-overlap`, pass) | `overlap`. Target `createLocal` 19:35:34.129 UTC; run 19:35:34.992 → 35.287 (`Inserted` 1); decryption 19:35:35.168 → 35.339, which **starts 176 ms into the run and ends 52 ms after it**; no later run. Headless cycle 7 014 ms, gap 9 248 ms | none: no `web-sqlite` attachment, and `l20-scan.json` has 0 qualifying and 0 non-qualifying | **no** (new) |

- Evidence for occurrence 2: `~/joplin-web-app-work/ci-evidence/49145487812/x64/test-results/e2e/output/m2-s3-search-M2-S3-search--27272--no-note-returns-no-results-chromium/` (`search-index-timeline.json`, `error-context.md`, `trace.zip`, `browser-console.log`). The error is the search-poll timeout ("timed out after 180000 ms waiting for the search to list the note titled …"). All three qualifying conditions hold.
- **Rate on `main`:** 12 runs, from 48027924330 to 49247671512.
  - arm64: **1 in 12** (8.3 %, Wilson 1.5–35.4 %);
  - x64: **1 in 12** (8.3 %, Wilson 1.5–35.4 %).
  - Counting the branch runs too: 1 in 21 on each runner (4.8 %, Wilson 0.8–22.7 %).
- **Against the review line:** both point estimates are below the ~1 in 10 line, but the intervals are wide.
- **The A2 refutation rule was not triggered:** no `no-overlap` or `undetermined` failure.
- **For the architect:**
  - Occurrence 2, and the earlier x64 failure 46481747200 (+28 ms in `SEARCH-1.md`), ended **after** the index run ended. AC37's campaign gave "decryption ending inside a run 8 of 8, after it 0 of 17".
  - So the L26 wording "ending inside a run" needs a qualifier. Either the boundary is within the timing resolution, or the trigger is "a decrypted save during the run" whose `ItemChange` lands before the run's end. The test verdict ("intersects the last run") is not affected.
- **The architect's suggestion: an L25-style HARD STOP for L26.** Today L26 has no HARD STOP count. The L25 pattern would be:
  - M2-AC6 failing `overlap` on **both attempts on one runner** in one CI run (a red `main`);
  - **or any Pi occurrence**: the Pi has never overlapped (cycle about 36 s, P1), so a Pi occurrence would mean the model is wrong.

  This is a user decision (§5).

### 3.4 FLAKE-1 area (M2-AC16-03, M2-AC15-01/-02, L22)
**Since the FLAKE-1 reopen merge** (`b5f373c`; first `main` run 48015986849), M2-AC16-03 has failed at attempt 1 three times, all on x64. Each one meets the reopen trigger in `FLAKE-1.md` §"Reopen trigger":

| Run (event) | What happened | Trigger item | Recorded before? |
|---|---|---|---|
| 48354783568 (schedule, 2026-12-09, `5558e5e`) | The watch settled normally (`sw-settled.json`: `stall: false`, settled after 7.2 s). Then "the local profile opens" timed out: `NoteScreen.waitOpen`, the `Add title` placeholder, 60 s, `upgrade.spec.ts:178`. The app had started (`browser-console-up.log`) | 4 | **no** |
| 49009638682 (schedule, 2026-12-12, `c22ee93`) | **The first CI C-stall**: `sw-stall.json` has "Starting application after it: missing". The user reload was applied (`sw-settled.json` `stall: true`, settled after 68.7 s). Then the same failure at "the local profile opens" (`Add title`, 60 s) | 3/4 | **no** |
| 49264905186 (push, M2-S13 branch, 2026-12-14) | `Reloading page to make use of updated COOP/COEP Service Worker.` at 11:11:54. A `GET /` reached the container, but **no main-frame navigation ever committed**. The old page kept running (notification lines every 5 minutes). The watch's verdict was `unknown`, and the test ran to the **25-minute test timeout** (1 508 s). No `sw-settled.json` was written. This is the shape L22 calls (a), the uncommitted reload, **seen on x64 for the first time** | 1, 2, 5; plus a 25-minute wait that the watch did not bound | STATUS only ("watch for recurrence") |

- The evidence is in `~/joplin-web-app-work/ci-evidence/{48354783568,49009638682,49264905186}/x64/…/m2-s5-upgrade-M2-S5-bundle-1313e--changes-the-service-worker-chromium/`. **The artifacts expire on 2027-01-08 to 2027-01-13** (`expires_at`): FU-F1-6 must collect 49009638682's `sw-stall.json` before then.
- **Before the reopen merge** (for completeness), CI M2-AC16-03 attempt-1 failures:
  - 46129527154 and 46245643358 (24.04);
  - 47067901271, 47513283579, 47813167089, 47911660958 (26.04; F-b, F-e, F-g, …);
  - 47646950299 (x64, schedule, "element(s) not found"): **unrecorded**.
- **M2-AC15-02:** see §3.2. **x64 `M2-AC15-02`** in 49129361057 had the cache-fill signature; the run was red for other reasons (the recorder flake). It was never classified.
- **L22 counts to update** (architect):
  - shape (b) C-stall now has an x64 occurrence that was handled by the user reload (49009638682). The test then failed later, so it is not the "C-stall and pass" proof that L22 waits for;
  - shape (a) has its first x64 occurrence (49264905186). L22 still says "(a) arm64 only so far".

### 3.5 FLAKE-3 recurrence
- **On heads that contain the fix** (from 49028752038 onward, excluding the M2-S12a branch runs cut before it): **0 recurrences of M2-AC14-E01 in 20 first attempts** (10 runs × 2 runners; Wilson 0–16.1 %).
- **The only recurrence** after the fix merged is x64 49138502217, on the M2-S12a branch that predated it. It is already classified in `M2-S12a.md`.

### 3.6 The Firefox smoke (M2-AC18), toward gating (ADR-0007 A6, D14 per runner)
- **Counting rule:** a "green" record is a step with no failed test. Flaky-then-passed counts as green, as the planner counted 47513283579. A "clean" record is both tests passing at attempt 1.
- **Window:** every e2e run on `main` from the M2-S7 merge (47513283579) to 49247671512: **22 runs, including 10 scheduled ones**, which the `M2-S7.md` tally had left out.

| Runner | Green on `main` | Clean | Longest run of consecutive greens | Current run of greens | All runs, branches included |
|---|---|---|---|---|---|
| x64 (`ubuntu-26.04`) | 6 of 22 | 2 | **2** (48354783568, 48615721346, both scheduled) | **0** (the last 4 are red) | 9 green of 33 |
| arm64 (`ubuntu-26.04-arm`) | 4 of 22 | 1 | 1 | **0** | 6 green of 33 |

- Sequence on `main`, oldest first (G = green, R = red, f = a flaky test):
  - x64: `Gf R Rf R R G R Gf R Rf Rf R R G Gf R Rf Gf Rf R R Rf`
  - arm64: `Rf Gf R R R Rf R R R R G Rf Rf Rf R Gf R R R Gf R R`
- Nearly every failure carries `browser SQLite failures in this test (WEB-SQLITE-1)`, usually at startup on the log database, or a 180 s wait that ends in it.
- **Promotion (3 consecutive green on a runner) has never been reached on either runner.** Since 49092417711 (2026-12-13) it is red on both, except one flaky-green arm64 nightly.

## 4. Open follow-ups carried into M3 and later
Owners: QA, SE (senior engineer), ci-cd, architect, orchestrator, user. "Open per STATUS" means STATUS lists the item and I found no commit closing it. I did not re-verify the code for those.

**QA**
1. G1–G4 records (above). This is the M2 close-out r1 fix, before the `m2-done` tag.
2. G5: record M2-AC32 NET01–NET04 from the first nightly after the M2-S12b merge.
3. **Reopen FLAKE-1** (if the user agrees, §5):
   - classify 48354783568, 49009638682 and 49264905186;
   - make the watch bound the uncommitted-reload case (no 25-minute wait);
   - FU-F1-6: characterise the C-stall from 49009638682's `sw-stall.json` before 2027-01-11;
   - FU-F1-4 (delay proxy) and FU-F1-5 (async access-log read);
   - the FLAKE-1 r2 lead minors: stall-clock key by index, assert `appStartTimeoutMs` ≥ the stall window, and the `FLAKE-1.md` index.
4. Add the `first-visit` diagnostic to M2-AC15-02, so its cache-fill failures can be classified (§3.2). Bringing it under the L25 tie is a user decision.
5. Triage the unclassified arm64 `H-COI-02` flake (49145487812).
6. Record the 8 unrecorded L20 occurrences, L25 occurrences 3 and 6, and L26 occurrence 2 in their home plans (`M2-S3.md` L26 table, `FLAKE-1.md`, the L20 occurrence list). This document is their first record.
7. Carried from STATUS, open:
   - `search-timeline-tally.ts` checks only the verdict, not conditions 1 and 3;
   - `scan-l20.ts` ignores excused startup lines;
   - the `activeVersionBefore` guard;
   - the M2-S10 C4 nit (`End at` without `took`);
   - the CI-EBG r1 C2 `browserGate.mts` tightening and P1 note;
   - CI-M2-S2/DNS-1 WO-F1 (dns-1 device logs path), r5 C2, and r1–r3 minors;
   - M2-S1 r1 C3 (`chromium-serial` tests reported only as "did not run") is closed: the not-run reporter fails the run and names them (M2-S5 D9, `playwright.config.ts` header);
   - M2-S11 r1 minor 2: optional unit tests for the new E2E helpers;
   - FLAKE-3 lead nits: deduplicate the `serverNote` request, and `linkShownAt` is taken after step 3;
   - SEARCH-1 lead nits: release-offset wording, `holdRequest.dispose()` masking, repo-level Actions variables;
   - M2-S6 lead minors: the strip background in dark themes and notches, modals in the placement tests, the allowlist substring match.
8. **M3-AC1** contract test (ping answers but sync fails), and the "one headless sync" helper moving to M3's manual trigger. Both before M3/M4.
9. **M3-S1:** `supervisor.test.ts:70`/`:109` timeouts. This is the QA plan; the SE makes the change.
10. **M4:** C1-R6 (a token rotated mid-test is registered only at teardown).

**ci-cd**
1. **CC-CHAR** (G7): a nightly run with `NOTESTEAD_CHARACTERISATION_TESTS=1`. It is open since 2026-11-27 and is the only route to x64 data for L22 and L25 and to AC37 on CI.
2. **Tie counts in the job log or as a persisted artifact**, not only in the job summary:
   - L20 (`scan-l20`), the L26 line (SEARCH-1 follow-up), and the L25 and FLAKE-1 annotations.
   - Every run, scheduled ones included, is then countable with `gh run view --log` (G9).
3. The DNS-2 follow-ups:
   - the AC4 gate must show that the web logs were read (G8);
   - F-AL-1 (`.github/actionlint.yaml`);
   - the evidence step uses the floating `node:22-bookworm-slim`;
   - the `podman/action.yml` comment still says 4.9;
   - F-GATE-1.
4. CC-NET: `changed()` should include the network tests when the git diff fails. The ADR-0005 bump procedure needs a manual `network: true` dispatch on the final bump head.
5. Confirm that the nightly runs M2-AC32 NET01–NET04 (G5).
6. Optional: `not-run.json` in the job summary (M2-S5).

**SE**
1. The M2-S12b r1 minors:
   - the misleading skip line for un-awaited `commands.register`;
   - the legacy two-argument `menuItems.create`;
   - the literal-form-only `scanMenus`;
   - the page-checkbox toggle race;
   - the pax-`size` refusal on `index.js` with no fallback.
2. The M2-S13 r1 minors:
   - `import` does not refuse a dev-marked artifact;
   - `href` parsing handles double quotes only (add a comment);
   - "development build" is matched page-wide (add a comment).
3. The M2-S12a r1 nit: the regex `rewriteImports` in `toolBuild.ts`.
4. `docs/worklog/WEB-SQLITE-1.md` still claims that Chromium occurrences never show the `OPFS syncer` line (FLAKE-2, FU-F2-2).
5. **M5-S4:** the runbook note on L22 ("reload once if the tab stays loading").
6. **Before M5-S4 / M5 pre-publish** (unchanged since M1, open per STATUS):
   - `provenance.ts`: the source URL from the SSH alias;
   - `Cache-Control` on static 404s;
   - the OCI labels overriding Caddy's;
   - ADR-0009 A4: the sqlite3 checksum gap;
   - `verify` hash-checks screenshots;
   - tarball reproducibility;
   - release-please `bootstrap-sha`/`exclude-paths` (M5-S3).

**Architect**
1. **L20 text:**
   - x64 measured (§3.1), with the HARD STOP scope (§5);
   - the SEARCH-1 and M2-S12b occurrences in the rate data.
2. **L22:**
   - shape (a) seen on x64 (49264905186);
   - shape (b) handled once on x64 (49009638682).
3. **L25:**
   - the count is 6, not 4;
   - the review line is exceeded on arm64: reopen the mitigation question (§5).
4. **L26:**
   - occurrence 2 (x64);
   - the "ends inside the run" wording (§3.3);
   - two more pre-timeline CI failures (45407529185, 46260194220);
   - annotate `M2.md:129`;
   - the HARD STOP proposal (§5).
5. Carried, open per STATUS:
   - M2-S8 Q1 (an L9 sentence: published notes are stored unencrypted) and Q2 (rule 6, the query string and Caddy's path cleaning);
   - L11 Firefox x64 wording;
   - M2-S10 C3 (the L18 "deploy guide" sentence is stale);
   - ADR-0007 A2 (`e2eeAccount` seeds are opt-in);
   - an ADR-0007 note that the Pi follows Playwright's Chromium;
   - L5/L14 ("one or two copies");
   - the FLAKE-3 question (a link followed within about 1 s may reach the server before the shared copy);
   - M2-S2/S3: empty and huge bodies are done (M2-S11);
   - before M3/M4: the non-E2EE account case (`e2ee decrypt --force` exits 1) and the optional "no init" in `/status`.

**Orchestrator**
1. G9: make a per-run triage of every e2e run (scheduled ones included) a standing duty, or route it to QA, so that ties are counted as they happen.
2. STATUS: correct the L25 numbering (§3.2) and add the counts in §3.
3. Keep the CI-e2e-browser-gate C1/C3/C4 nits, M2-S1 r1 P1/P2 and the process notes (P1, P2, P-R1) listed until closed.

**User**
1. File the upstream issues and proposals in your hands:
   - WEB-SQLITE-1 A and B, plus C with the single-browser figures (U14);
   - U13/L18;
   - U21 and U25 (together);
   - U22 (Caddy stale-on-error);
   - U24 (Firefox OPFS);
   - U26 (flush on take-over; can now be filed);
   - U27 (search index, optionally with a small PR);
   - U28, U29, U30, U31;
   - the CLI `sync` lock release (`command-sync.ts:160-165`);
   - `joplin sync`'s exit code;
   - the web "Joplin Server URL" field losing focus;
   - the Playwright trace merge on Node 24;
   - `tkwidgets` licence field.
2. The L19 E2EE download-limit test, which is your call (M2-S3).
3. The EUIPO TMview check, and confirming the Docker Hub and npm accounts, before the first public release.
4. The repeating-todos plugin's licence mismatch (GPL-3.0 LICENSE, MIT in `package.json`): FYI from M2-S4.

## 5. QA recommendations per tie (for the user to decide)

| Tie | Recommendation | Why |
|---|---|---|
| **L20** (WEB-SQLITE-1) | **Continue, and tighten.** | Upstream has not fixed L20 (U14), so the tie must stay. **Tighten (a):** apply the "third occurrence in one runner's share of a run = HARD STOP" rule to x64 too. The x64 rate is now measured: 9 in 38 runs on 26.04, at most 2 per run. At that rate a third in one run is a real outlier (a Poisson estimate from about 0.24 per job gives P(≥ 3) ≈ 0.2 %). **Tighten (b):** count every e2e run, scheduled runs included, through ci-cd item 2. 8 of the 14 occurrences were never recorded. |
| **L25** | **Reopen** the mitigation question (architect), and keep the tie and its HARD STOP meanwhile. | The tie's own review rule is met. On arm64, 4 of 19 first attempts on `main` (21 %, Wilson 8.5–43.3 %) and 4 of 28 counting branches, against "about 1 in 10". No HARD STOP fired. The user-facing harm is small (offline needs one more online visit), so reopening means the architect re-weighs a mitigation, not a block. QA adds the diagnostic to M2-AC15-02 so that its failures with the same signature can be counted. |
| **L26** | **Continue, and tighten:** adopt the architect's L25-style HARD STOP. | 1 in 12 first attempts on `main` per runner (8.3 %, Wilson 1.5–35.4 %) is under the line but poorly known, and x64 now has an occurrence. The HARD STOP would be: `overlap` failures on both attempts on one runner in one run (a red `main`), or any Pi occurrence. That adds a cheap guard against a rate jump. Nothing else in the tie changes. |
| **FLAKE-1** | **Reopen** (QA owner) before more E2E work lands on the upgrade path. | The reopen trigger fired three times on x64 since the reopen merge, two of them in unreviewed nightly runs. One was a 25-minute wait the watch did not bound, and one is the first CI C-stall, whose data L22 and U21 are waiting for. The artifacts expire from 2027-01-08. M3 (headless) does not depend on it, so it can run alongside M3's first story. |
| **FLAKE-3** | **Continue (closed).** | 0 of 20 first attempts since the fix. |
| **Firefox smoke (M2-AC18)** | **Continue as non-gating, and do not plan promotion.** Write the counting rule so that scheduled `main` runs count. | Never 3 green in a row on either runner. The best was 2 on x64, in 22 `main` runs, and both runners have been red since 2026-12-13 with WEB-SQLITE-1 (U24). A fresh look makes sense only at a Firefox, Playwright or upstream change that touches OPFS. An option for the user, not a recommendation: run the smoke nightly only, to save about 6 minutes per e2e job. |

## 6. Round 1 fixes (QA, 2026-12-14; lead review `docs/reviews/M2-closeout-r1.md`)
Docs only: no test run and no push. All the evidence is in `~/joplin-web-app-work/ci-evidence/m2-closeout/`. `logs/` now also holds `ci-49238129845.log` and `ci-49278873123.log`.

### What QA recorded
| Finding | Where | What |
|---|---|---|
| **C2** (G1, G2) | `M2-S1.md`, `M2-S2.md`, `M2-S3.md`: new section "x64 (CI) record (M2 close-out, 2026-12-14)" | Each criterion on x64 and arm64, with durations, from proof runs 40102184409 (S1, S2) and 44545010017 (S3), plus the `main` re-check 49247671512. Every result is at attempt 1. x64 sign-off YES for all three stories. Every PENDING-CI line in the three plans is annotated "Superseded 2026-12-14". |
| **C3** (G4) | `M2-S12b.md`: "Confirming CI run for the conditional sign-off" | ci 49238129845 (Jest 1082 of 1082 on both runners, so U06 passes; acceptance 351 of 351) and e2e 49238129869 (Chromium 92 of 92 on both, no retry) at `7601be5`, which contains `748e500` and `abaedac`. The sign-off is now unconditional for M2-AC29 to M2-AC31. |
| **C4**, L20 | `M2-S3.md`: "L20 occurrences on CI since the 2026-11-13 decision" | All 14 CI occurrences, with database, startup, test, `rc` and statement. 8 of them are marked as recorded for the first time. |
| **C4**, L26 | `M2-S3.md` §"L26 occurrences" | Occurrence 2 (49145487812, x64) added to the table, with its condition check and the window at the close-out (1 in 12 per runner on `main`). The two missing pre-timeline failures, 45407529185 and 46260194220, are added. |
| **C4**, L25 and FLAKE-1 | `FLAKE-1.md`: "M2 close-out record" | The six L25 occurrences in run order, with the renumbering. The three M2-AC15-02 cache-fill failures. The three reopen-trigger runs, with their evidence and the expiry dates. The L22 shape counts. |
| **C8** (G6) | `M2-S13.md` | The S13-C17 and S13-D08 cells now show PASS from main ci 49278873123, and the "not pushed" cells are gone. A short section records the run. |
| **C5** (G3) | `M2-S4.md`, `M2-S5.md`, `M2-S6.md`, `M2-S8.md`, `M2-S9.md`, `M2-S10.md`, `M2-S11.md`, `M2-S12a.md`, `SEARCH-1.md`, `DNS-2.md` | Each superseded PENDING-CI line (31 lines in these ten plans) now ends with "*(Superseded 2026-12-14, M2 close-out: …, see §…)*". The original text is kept as history. |

### `main` e2e 49278873188 (`e1b4a95`, the merge head of all M2 work)
**Not finished.** At 12:07 UTC both test jobs (`ubuntu-26.04`, `ubuntu-26.04-arm`) were `in_progress`; the `bundle` job succeeded. Its result, and any tie occurrence in it, is still to be appended. That is r1's tag condition 1.

### Corrections for the orchestrator: `docs/backlog/STATUS.md`
1. **L25 numbering.**
   - Line 193 (e2e 48027924330): "**L25 occurrence 3** (arm64)" becomes **occurrence 4**.
   - Line 202 (e2e 49036979990): "**L25 occurrence 4**" becomes **occurrence 5**, and "L25 count is now 4 (arm64 3, x64 1)" becomes "**6 (arm64 5, x64 1)**".
   - Add occurrence 3 (47832817596, scheduled, arm64) and occurrence 6 (49145487812, push, arm64).
   - Source: `FLAKE-1.md`, "M2 close-out record".
2. **L20.** The x64 count in STATUS stops at 2, or 3 with 47813167089's "candidate". It becomes 14 CI occurrences since 2026-11-13: arm64 5, x64 9, at most 2 per runner-run, no HARD STOP. 47813167089 is confirmed. Source: `M2-S3.md`, "L20 occurrences on CI".
3. **L26.** Line 197 has "occurrence 1, … rate arm64 1/6, x64 0/6". Add occurrence 2 (49145487812, x64) and the window of 1 in 12 per runner on `main`.
4. **FLAKE-1.** The reopen trigger fired on 48354783568, 49009638682 (the first CI C-stall) and 49264905186. The artifacts expire 2027-01-08 to 2027-01-13. Line 206 calls the last one only "watch for recurrence".
5. **Firefox x64 tally.** "x64 pass 1 of 3" (line 180) is stale. It is 0 of 3 on both runners, with a best streak of 2 on x64, counting scheduled runs (§3.6).
6. **New flake for the QA queue:** arm64 `H-COI-02` in 49145487812 ("Target page, context or browser has been closed"), not yet classified.
7. **The S12b and S13 open items** are closed by C3 and C8 (above).

### Corrections for the architect: `docs/architecture/ARCHITECTURE.md` §9
These are text corrections to match the counts. Rule changes wait for the user (r1 D1 to D4).
1. **L20, "x64" bullet (line 299):** "The x64 *rate* is still unknown" no longer holds.
   - x64 had 9 qualifying occurrences in 38 e2e runs on `ubuntu-26.04` (8 runs with at least one), against arm64's 2 in the same 38 runs. Before 26.04: arm64 3 in 23, x64 0 in 23.
   - The x64 split is 7 on the log database and 2 on the main one (reads `SELECT notes` and `SELECT resources`), plus 1 main-database write that impaired startup: `INSERT notes`, M2-AC26-02, 49251693767.
   - Add the arm64 CI occurrences to the rate data (`M2-S3.md` table #1, #2, #3, #5, #10).
2. **L20, test-run policy (line 311):** "the HARD STOP rule above stays arm64-only until the x64 rate is known". The x64 rate is now measured, at most 2 per run. Whether the rule extends to x64 is the user's decision D1.
3. **L22:**
   - "Shape (a) has been seen on arm64 only so far": the first x64 shape (a) is 49264905186 (uncommitted reload, a 25-minute timeout).
   - "Counts in FLAKE-1 … up to `main` e2e 47911660958": add CI (b) x64 49009638682, which the C-stall handling recovered and which then failed at "the local profile opens". It is still not the "C-stall and pass" proof.
   - Add (a) x64 1.
   - The cause of (b): FU-F1-6's `sw-stall.json` now exists (49009638682, expires 2027-01-11).
4. **L25, "Evidence" bullet (line 337):** "The CI rates are unknown: one known occurrence on each runner" no longer holds.
   - The count is 6: arm64 5, x64 1.
   - Since the diagnostic, arm64 has 4 in 19 first attempts on `main` (21.1 %, Wilson 8.5 to 43.3 %), above the review line. x64 has 1 in 19.
   - The mitigation question is the user's D2.
5. **L26, "In CI" (line 359):**
   - "three times before the AC35 timeline existed" becomes five: add 45407529185 and 46260194220, both scheduled runs on `ubuntu-24.04-arm`;
   - add **occurrence 2**: 49145487812, `ubuntu-26.04`, attempt 1, `overlap`, retry passed;
   - the window is 1 in 12 per runner on `main`.
6. **L26, "Measured" (line 355):** "the deciding condition … ending inside a run (8 of 8)". Occurrence 2's decryption ended 52 ms after the run's end, and 46481747200's ended 28 ms after it. Qualify the wording: within the timing resolution, or "a decrypted save during the run".

### Still open after round 1
- **C1 / G5, M2-AC32 NET01 to NET04 on CI:** waits for the user's choice between a `network=true` dispatch and the nightly (D8). QA records both runners when it runs.
- **Tag condition 1:** the result of e2e 49278873188.
- **Tag conditions 4 and 5:** the STATUS and ARCHITECTURE corrections above (orchestrator, architect).
- **Not blocking the tag:** G7 (D7, CC-CHAR), G8 (C6: DNS-2 web-log watch, ci-cd and QA, before M3), the user decisions D1 to D9, and the follow-ups in §4.

## 7. Round 2 inputs (QA, 2026-12-16): the merge-head run, the first nightlies, and the user's decisions
Docs only, no push. The three new logs are in `~/joplin-web-app-work/ci-evidence/m2-closeout/logs/`, and `MANIFEST.sha256` is regenerated over all 64 e2e run logs, the two `ci-*.log` files and `runs.tsv` (67 entries; the stale in-progress row of 49278873188 was replaced by its final row).

### `main` e2e 49278873188 (`e1b4a95`, push): green (tag condition 1 met)
- **Gated Chromium:** 92 of 92 on `ubuntu-26.04` and on `ubuntu-26.04-arm`, with no retry and no failed attempt. So no L20, L25 or L26 occurrence and no FLAKE-1 trigger.
- **Firefox (non-gating):** red on both runners (WEB-SQLITE-1): x64 1 failed and 1 passed; arm64 1 failed and 1 flaky.

### Nightlies 49372849270 (2026-12-14) and 49672125360 (2026-12-15), both at `e1b4a95`
Both conclude `failure`, only because of M2-AC32-NET04 (below). The Chromium totals per runner are 98 tests, including the `@network` ones.
- **M2-AC32 (C1 / G5): PASS on x64 and arm64.** NET01, NET02 and NET03 pass at attempt 1 on both runners in both nightlies. The table is in `M2-S12b.md`, "M2-AC32 on CI: the first two nightlies".
- **NET04 failed on both attempts on both runners in both nightlies. Classified as real upstream drift**, not a test bug.
  - Every attempt reports `plugin changed upstream: io.github.jackgruber.backup 1.5.1 → 1.6.0`.
  - `joplin/plugins` master published Backup 1.6.0 in `a306e27060` at 2026-12-14 05:14 UTC, after our pin commit `f049daa9`. The `_publish_hash` is now `sha256:8e25344c…`; the pin is `sha256:21c8a868…`.
  - This is the drift alarm (ADR-0011 R14) working as designed.
  - **Follow-up (QA): re-pin Backup to 1.6.0** after a Pi check that 1.6.0 is still refused for `child_process` in `index.js` (NET03's NEG). Otherwise the nightly stays red and masks other failures.
- **M2-AC10:** PASS on both runners in both nightlies.
- **Other failures in these nightlies:**
  - **arm64 `M2-AC20-E03`** (49372849270, job 151950202824), attempt 1, 118 s. At step "web sync, headless sync" after Empty trash, `syncWebOnce` could not click the `Sidebar` button (`locator.click`, 60 s, `joplinWebApp.ts:86`, `welcome.spec.ts:241`). The retry passed. There are no browser SQLite failure lines in the block, so it is not L20. **Unclassified; it goes to the QA flake queue** with H-COI-02. The artifact is in that run until about 2027-01-13.
  - **Firefox (non-gating), WEB-SQLITE-1:** red on both runners in both nightlies. 49372849270: x64 1 failed and 1 flaky, arm64 1 failed and 1 passed. 49672125360: x64 1 failed and 1 passed, arm64 2 failed.
- **No tie occurrence in either nightly:** no L20 line in any Chromium block, and no M2-AC6, M2-AC15 or M2-AC16-03 failure.

### Updated windows (with the three new `main` runs)
- **L20:** still 14 CI occurrences. x64 has 9 in 41 runs on 26.04, arm64 2 in 41 on 26.04 (5 in 64 overall).
- **L25:** arm64 4 in 22 first attempts on `main` since the diagnostic (18.2 %, Wilson 7.3 to 38.5 %); x64 1 in 22 (4.5 %).
- **L26:** 1 in 15 first attempts on `main` per runner (6.7 %, Wilson 1.2 to 29.8 %).
- **Firefox:** 0 of 3 on both runners. Three more red results on each runner, so there is still no streak.

### The user's decisions (2026-12-16; `docs/backlog/STATUS.md`, "User decisions 2026-12-16")
Recorded where the rules live.

| Decision | Recorded in |
|---|---|
| **L20:** continue the tie. The third-occurrence HARD STOP now also applies to **x64**, and **every run counts**, nightlies and branch runs included | `M2-S3.md`, "Tie rules after the M2 milestone review" (the old x64 bullets are marked superseded); `docs/testing/strategy.md`, the WEB-SQLITE-1 rule |
| **L26:** continue, plus the L25-style HARD STOP (a qualifying `overlap` failure on both attempts on one runner in one run, or any Pi occurrence) | `M2-S3.md`, same section; `docs/testing/strategy.md`, the L26 tie |
| **FLAKE-1:** reopened now, alongside M3, QA owner. Collect 49009638682's artifacts before 2027-01-08 | `FLAKE-1.md`, "FLAKE-1 reopened" |
| **L25 reopen: not selected.** The tie stays as written, and M2-AC15-02 is not brought under it | `FLAKE-1.md` and `M2-S3.md` (notes) |
| **P1 process fix** (tie ledger, per-run tie summary, weekly run review): **not selected** | this section; `M2-S3.md` (note) |
| **Characterisation specs** (M2-AC37, H-SWU-01, FL1-C01) go on the scheduled nightly (ci-cd CC-CHAR). That closes G7 as a decision, and the work is open for ci-cd | this section |
| Network dispatch approved but not needed (the nightlies ran M2-AC32). FLAKE-3 stays closed. Firefox stays non-gating, with no promotion plan | this section |

### What still blocks `m2-done`
QA sees nothing QA-owned still blocking. Against the lead's r1 list:
1. 49278873188 is green. **Met.**
2. M2-AC32 has run on both runners. **Met** for the behaviour (NET01 to NET03). NET04 is red because of real upstream drift, which is a pin to update, not a criterion failure. Whether the tag waits for the re-pin, so that the nightly is green again, is the lead's and the orchestrator's call. QA recommends re-pinning first (small, QA-owned, one Pi check), so that the first M3 nightlies start green.
3. QA records C2, C3, C4 and C8. **Done** (§6).
4. STATUS corrections. **Done** by the orchestrator (`340c534`).
5. **The ARCHITECTURE §9 corrections** for L20, L22, L25 and L26 (§6 list) and the two new tie rules (L20 x64 HARD STOP, L26 HARD STOP). **Open, architect.**
6. Lead round 2.

Not blocking the tag:
- G8 (DNS-2 web-log watch, before M3);
- CC-CHAR (ci-cd);
- the Backup re-pin, if the lead accepts the tag with the drift alarm red;
- the M2-AC20-E03 and H-COI-02 flakes (QA queue);
- the FLAKE-1 reopen (with M3);
- the follow-ups in §4.

## Disputes
(none)
