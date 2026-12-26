# M4 close-out: acceptance matrix, tie audit and carry-overs

QA specialist, 2026-12-26. Written on `docs/M4-closeout` from `main` `240baa1`. Every M4 story is merged: S1a, S1b, S2, CI1, S6, S7, S3, S4, S5, S8 and S9. This is docs-only: no test was run for it. Artifacts were downloaded and read, nothing else.

This file replaces the running audit that was started at M4-S1a. Its rows are in §3.1 and §3.6, and its totals are corrected: it had stopped after the S1a runs.

## 0. Summary
- **Product: every M4 criterion passes on arm64 and on x64.** That is M4-AC1 to M4-AC24 (AC24 added by R-S7 §2), M4-CI1-AC1 and M4-CI1-AC2.
  - **Pi (arm64):** each story's QA sign-off (§2).
  - **x64 and CI arm64, one run with every M4 test file:** ci `51935741108` and e2e `51935741091` on `9d13049`, the S9 head that `main` merged. `9d13049..240baa1` is docs only (`c06603f`, `46d2389`, the merge, STATUS).
    - Every one of the 72 M4 test files passed on both runners in that run (§2.2).
    - Jest unit and integration: 241 suites, 2407 tests on each runner.
    - Contract: shards a 138, b 134, c 25 and d 44, which makes 341 of 341 on each runner.
    - Gated Chromium E2E: 94 of 94 at attempt 1 on both runners.
- **No criterion lacks x64 evidence.**
  - **Gap G1 (closed here):** the story plans of S1b, S2's final head, S3, S4, S5, S6, S7, S8 and S9 do not hold their own x64 CI rows. Those rows were only in STATUS. Each plan now gets a short pointer to its runs (§2.1).
- **HARD STOP conditions met: none.** The rules are applied as the M3 milestone review accepted them, with the user's widening of L25 on 2026-12-24 (§3.0).
  - **L20:** 13 occurrences (x64 4, arm64 9) in 93 runner jobs (with the `240baa1` top-up), about 14 %. At most 2 in one runner's share of a run (arm64, branch run 51906960834). The HARD STOP is at 3.
  - **L25:** 14 test failures since `m3-done` (M2-AC15-01: x64 5, arm64 3; M2-AC15-02: x64 4, arm64 2), plus 1 more on arm64 in `240baa1`'s run (§3.5). Only one failed on both attempts: `df13159`'s M2-AC15-02, which predates the decision and is not counted. No Pi run.
    - **The review line is crossed:** M2-AC15-01 failed at its first attempt in 5 of 47 x64 runs (10.6 %, with the `240baa1` top-up). The tie asks the architect to reopen the mitigation question above about 1 in 10. That is not a HARD STOP; it is for the milestone review (§3.2).
    - **M2-AC15-02 is no longer x64-only:** arm64 had 3 occurrences, the first ever, one of them on `main`.
  - **L26:** 1, on arm64 (branch run 51806188088, attempt 1 `overlap`, the retry `no-overlap`). No HARD STOP.
  - **FLAKE-1 trigger:** 3 (x64 2, arm64 1). One of them is the swPhase hang (1509 s).
  - **H-COI-HANG:** 2, both x64, one of them on `main` (51875811900).
- **Other failures on `main`:** 15 failing (test, runner) pairs outside the ties, in 7 runs, each classified in §3.4. None is a HARD STOP.
  - 6 are external: GitHub answered 403 or 503.
  - 5 are the SIDEBAR-1 test defect on arm64: 3 are SIDEBAR-1 (a), one of which failed on both attempts (51858739984), and 2 are SIDEBAR-1 (b).
  - 3 are H-SWU-01 in the nightly characterisation step, in 2 nightlies.
  - 1 is H-COI-HANG.
  - **`main`'s own head:** ci 51942858766 on `240baa1` is red on x64. The M1-AC4 test wrapper's NEG-fixture fetch got a 503 from raw.githubusercontent.com, which is external; the `check:no-upstream-copy` step itself ran and passed earlier in the same job. The arm64 job is green. e2e 51942858800 is green; its one flaky test was an arm64 L25 M2-AC15-02 at attempt 1 (§3.5).
- **Not recorded before this audit:**
  - 12 of the 14 L25 failures;
  - all 13 L20 CI occurrences;
  - the L26 occurrence;
  - 2 of the 3 FLAKE-1 triggers;
  - H-COI-HANG's second occurrence;
  - the failures marked "not recorded before" in §3.4 and §3.6, among them a new port collision in a contract fixture.
  
  The second `ac14-i05` was recorded in `M4-S5.md`, but it is still unclassified.
- **Test ownership:** all 51 commits to `tests/` from `m3-done` to `240baa1` (merges excluded) carry `Agent: qa-specialist`.
- **Carry-overs:** 43 items and 3 decisions for the milestone review (§4). None blocks the start of M5. C-Q10 (1)-(2) should land before `m4-done`; they are committed on `fix/M1-AC4-fetch-retry` at `c2a1e2b`, not yet merged. 7 must land before the M5 story or release step they gate: C-Q1, C-P1, C-P2, C-P3, C-M1, C-M2 and C-M3.

## 1. Sources and method
- **Story plans:** `docs/test-plans/M4-S1a.md` … `M4-S9.md` and `M4-CI1.md`, plus `FLAKE-1.md` (L25), `M2-S3.md` (L20, L26) and `M3-S7.md` (`ac14-i05`).
- **STATUS:** `docs/backlog/STATUS.md` at `240baa1`.
- **Reviews:** `docs/reviews/M4-*.md`, all rounds.
- **CI:** every `ci.yml` and `e2e.yml` run created since the `m3-done` tag (`2d9226a`, 2026-12-23 16:55:56Z), on `main` and on branches.
  - **Fetching:** `gh run list -R TheScriptingGuy/notestead`, `gh run view <id> --log` and `gh api …/actions/runs/<id>/jobs`.
  - **Where the evidence is:** `~/joplin-web-app-work/ci-evidence/m4-closeout/`.
    - `all-runs.json`, `runs-all.tsv`, `runs-main.tsv` and `runs-branch.tsv` list the runs.
    - `logs/<run>.log` holds the full logs, and `jobs/<run>.json` the job and step results.
    - `out/` holds the parsed results: `sweep-main.txt`, `sweep-branch.txt`, `ties.tsv` and the JSON beside them.
    - `tools/` holds the scripts: `dl.sh`, `sweep.py`, `ties.py`, `blocks.py` and `filepass.py`. They ran with `python3 -I` from outside the data directory.
    - `MANIFEST.sha256` covers it all.
- **The runs:**
  - **Counted:** 95 completed runs, not cancelled: 46 e2e and 49 ci. Of the e2e runs, 13 are on `main` (10 pushes and 3 nightlies) and 33 on branches. Of the ci runs, 13 are on `main`.
  - **Not counted:**
    - The cancelled e2e 51802579165 (`f5e5968`), a superseded S3 push.
    - Runs created before the tag: ci 51387220307 on `81dfccc` (cancelled), and e2e 51387195563 and ci 51387196586 on `c501828` (the M3 close-out branch).
    - The 2 runs on `240baa1`, which finished after the sweep. They are added in §3.5.
    - ci 51942639503 on `c06603f`, which finished green after the sweep.
  - **One branch run without arm64 E2E:** e2e 51553240353. Its arm64 contract step hit the old 75-minute limit, which `CC-contract-budget` then fixed. That gives 46 gated first attempts on x64 and 45 on arm64.
- **Counting rules:** as in `M3-closeout.md` §3.0.
  - Every run counts, branches and nightlies included.
  - L20 counts a gated Chromium attempt that carries `browser SQLite failures in this test`.
  - L25 counts an M2-AC15-01 or M2-AC15-02 attempt that fails at the cache-fill poll with `first-visit: first-visit-claim`.
  - L26 counts an M2-AC6 attempt whose `search-index-timeline.json` verdict is `overlap`; that verdict was read from the artifact.
  - The FLAKE-1 trigger is an M2-AC16-03 attempt-1 failure.
- **Sweep step (M3 `M3-closeout-r1` P3):** every failing test of every layer on `main`, both pushes and nightlies, was listed and read. That covers Jest unit and integration and the node acceptance tests (`ci.yml`), and the contract shards and Playwright (`e2e.yml`). On branches, only the ties and the failures outside the story's own RED were read.
  - The intended RED runs are not counted as failures. Their failing files are the story's own new or changed rows, as each plan records.

## 2. Acceptance matrix
Columns:
- **Tests:** the files. The test IDs are in each plan's "Acceptance criteria → tests" table.
- **arm64 (Pi):** the QA sign-off, with the commit.
- **Story CI:** the run on the story's final head, with both runners.
- **Current:** ci `51935741108` and e2e `51935741091` on `9d13049`, which contains every M4 story. Every file named passed on x64 and on arm64 there (§2.2).

| Criterion | Story | Tests (layer) | arm64 (Pi) | Story CI (x64 + arm64) | Current |
|---|---|---|---|---|---|
| M4-AC1 SDK client: `initialize`, `tools/list`, `ping`; stdio; through `web` | S1a, S1b | `unit/m4-s1a/http-transport`, `mount`; `contract/m4-s1a/mcp-http`; `contract/m4-s1b/web-route`; `integration/m4-s1b/stdio`; `unit/m4-s1b/url-prefix` | PASS (S1a `4328110`; S1b `82cec53`, `27a4ded`) | S1a: ci 51468776535, e2e 51468776482 (`4e3ce67`), contract 203/203. S1b: ci 51594088859, e2e 51594088727 (`f937e4e`), contract 216/216 | PASS |
| M4-AC2 auth, Origin, rate limits, 413, budget | S1a | `unit/m4-s1a/auth`, `rate-limit`, `budget`, `mount`, `read-only`; `contract/m4-s1a/mcp-http` | PASS (`4328110`) | S1a as above | PASS |
| M4-AC18 exposure gate (`MCP_ENABLED`, `MCP_PUBLIC`, `TRUSTED_PROXIES`) | S1b | `contract/m4-s1b/web-route`, `slow-answer` | PASS (`82cec53`, `27a4ded`) | S1b as above | PASS |
| M4-AC19 ASCII-only JSON bodies | S1a (+S2) | `unit/m4-s1a/ascii-json`, `client-send`, `single-path`; `contract/m4-s1a/mcp-http`, `contract/m4-s2/tools` (`ac19-pt`, `ac19-fb`) | PASS (`4328110`; S2 `43790b1`) | S1a as above; S2 below | PASS |
| M4-AC3 settings, allow-listed tools, NEG unknown tools | S2 | `integration/m4-s2/settings`, `ai-tool-keys`; `unit/m4-s2/settings-and-snapshot`, `passthrough`; `contract/m4-s2/tools` | PASS (`43790b1`, `ef1a0e7`) | ci 51681036955, e2e 51681036958 (`d2041d6`), contract 234/234 | PASS |
| M4-AC4 `mcp-upstream` snapshot | S2 | `contract/m4-s2/tools` (snapshot `cli-3.7.1.json`); `unit/m4-s2/settings-and-snapshot` | PASS | S2 as above | PASS |
| M4-AC21 `search_notes` waits for the index | S2 | `contract/m4-s2/tools` (`ac21-01`) | PASS | S2 as above | PASS |
| M4-AC22 still-encrypted items refused | S2 (+S5) | `unit/m4-s2/encrypted-guard`, `read-image`; `contract/m4-s2/encrypted`; `integration/m4-s2/change-password-fixture`; S5 `ri01` | PASS (S2; S5 `c1d3681`) | S2 as above; S5 below | PASS |
| M4-AC14 `sync_now`, `sync_status`, `cycle` | S6 | `unit/m4-s6/*`; `contract/m4-s6/sync-tools` | PASS (`59db05e`, `247bddd`) | ci 51741178951, e2e 51741178879 (`64ccde7`) | PASS |
| M4-AC20 MCP during a headless cycle | S6 | `unit/m4-s6/sync-now-supervisor`, `unit/m4-s2/refusal-text`; `contract/m4-s6/sync-tools` (`ac20-*`) | PASS | S6 as above | PASS |
| M4-AC7 body sanitizer (O20, O21) | S7 | `unit/m4-s7/sanitizer`, `mcp-sanitizer`, `partial-update`, `shared-normaliser`, `stdio`, `config-and-docs`; `contract/m4-s7/sanitizer` | PASS (VERIFY 2 `a2b57e3`) | ci 51782755206, e2e 51782755261 (`413073b`) | PASS |
| M4-AC24 partial-success texts | S7 | `unit/m4-s7/half-made`, `unit/m4-s3/half-made`, `unit/m4-s5/attach-file`; `contract/m4-s5/attach-trash` | PASS | S7 as above | PASS |
| M4-AC8 no `POST /notes` with a body | S7 | `unit/m4-s7/client-post-notes`; `contract/m4-s7/sanitizer` (`ac8-*`), `contract/m4-s2/tools` (`fb01`), `contract/m4-s3/todos` | PASS | S7 as above | PASS |
| M4-AC5 `create_todo` with `MCP_TIMEZONE` | S3 | `unit/m4-s3/due`, `todo-tools`, `supervisor-timezone`, `config-and-docs`; `contract/m4-s3/todos` | PASS (`91542de`, re-VERIFY `849970f`) | ci 51806188085, e2e 51806188088 (`b2ea8e7`) | PASS |
| M4-AC6 `set_todo_due`, `set_todo_completed` | S3 | `unit/m4-s3/todo-tools`; `contract/m4-s3/todos` | PASS | S3 as above | PASS |
| M4-AC9 notebooks | S4 | `unit/m4-s4/folder-tag-tools`, `builtin-folders`, `stdio-and-config`; `contract/m4-s4/notebooks-tags` | PASS (`0c89490`) | ci 51825529661, e2e 51825529625 (`2226e7f`) | PASS |
| M4-AC10 tags | S4 | as above | PASS | S4 as above | PASS |
| M4-AC11 `reorder_note` | S4 | as above | PASS | S4 as above | PASS |
| M4-AC12 `attach_file`, the 7 MiB cap, O16 | S5 | `unit/m4-s5/attach-file`, `tools`, `stdio-and-config`; `contract/m4-s5/attach-trash`, `e2ee-device` | PASS (`c1d3681`) | ci 51851522756, e2e 51851522763 (`4486c87`): every contract shard green on both runners (the four D1–D4 rows fixed at `c1d3681` included); arm64 E2E green; x64 E2E red only for M2-AC16-03 (the swPhase hang, §3.1; not S5) | PASS |
| M4-AC13 trash and revisions | S5 | `unit/m4-s5/trash-revisions`, `rulings-r-s5`; `contract/m4-s5/attach-trash` | PASS | S5 as above | PASS |
| M4-AC23 `list_conflicts` (L34) | S5 | `unit/m4-s5/conflicts`; `contract/m4-s5/e2ee-device` (`ac23-*`) | PASS | S5 as above | PASS |
| M4-AC15 MCP → web | S8 | `e2e/m4-s8/cross-surface` `M4-AC15-E01` | PASS (Pi RED 1, green on arrival; sensitivity S1 failed as intended) | ci 51870089449, e2e 51870089447 (`19b9ae3`) | PASS |
| M4-AC16 web → MCP, NEG `M4-AC16-N01` | S8 | `e2e/m4-s8/cross-surface` `M4-AC16-E01` | PASS (sensitivity S2 failed as intended) | S8 as above | PASS |
| M4-AC17 hostile inputs, audit line | S9 | `unit/m4-s9/audit`, `hugelist`, `precheck`, `stdio`, `table`; `contract/m4-s9/hostile` (shard d) | PASS (round 4 `9d13049`, `c06603f`) | ci 51935741108, e2e 51935741091 (`9d13049`) | PASS |
| M4-CI1-AC1 at least two disjoint shards, NEG | CI1 | `acceptance/m4-ci1/contract-shards` CS-00 to CS-06; the `check` step in every shard job | PASS (`c5a3c20`, `6e8ceac`) | e2e 51701405394, ci 51701405370 (`e7b77a7`); final head ci 51709952126 green, e2e 51709952150 shards green (its x64 E2E: H-COI-HANG, §3.3) | PASS: CS-00 to CS-10 on both runners; every shard job's `check` step green |
| M4-CI1-AC2 each shard under 80 min on the merging run | CI1 | the step times on the merging run; `docs/delivery/ci-step-budgets.md` | n/a (CI) | e2e 51718829725 on `main` `22b3f43` (the merge): a 40.8 / 41.4, b 41.5 / 36.2 min (x64 / arm64) | the largest shard is b, 39.0 / 41.5 min; all under the 70-minute re-shard trigger (§4, shard rebalancing) |

### 2.1 Gaps found
- **G1 (QA, closed here): x64 rows missing from story plans.**
  - The plans of S1b, S3, S4, S6, S7, S8 and S9 end with an arm64 sign-off and "x64 is CI's". S2's plan has CI rows for `ef1a0e7` only, and S5's for `442d5b1` only. The final heads' runs were in STATUS only.
  - All of them are green, or red only outside the story, as the matrix shows. Each plan now ends with a "CI record (M4 close-out)" pointer to its final-head runs.
  - S5's sign-off condition is met: it asked for x64 evidence of its four fixed rows at `c1d3681` or later, and `4486c87` passed every contract shard on both runners.
- **G2 (none): no criterion needed a new run.**

### 2.2 Per-file check on `9d13049`
- **Command:** `python3 -I tools/filepass.py <the 72 M4 test files> logs/51935741108.log logs/51935741091.log`.
- **Jest (70 files: 52 unit, 5 integration, 13 contract):** all 70 show `PASS` on both runners, and none shows `FAIL`.
- **Playwright:** `e2e/m4-s8/cross-surface.spec.ts` shows both rows as `✓` on both runners.
- **Node acceptance:** `acceptance/m4-ci1/contract-shards.test.mts` shows CS-00 to CS-10 `✔` on both runners (392 of 392 node acceptance tests on x64).
  - The arm64 job also prints `ℹ fail 1` for the separate T90 self-test, which is the expected interlock refusal (`M4-S1a.md` §"CI on `df13159`").

## 3. Tie audit since `m3-done`
### 3.0 The rules applied
These are the rules from the M3 milestone review (STATUS, "M3 milestone review, user, 2026-12-23": "accepted into M4 with the hard-stop rules unchanged"), with the user's decision of 2026-12-24. The wording is ARCHITECTURE §9.

| Tie | HARD STOP | Review at the milestone close |
|---|---|---|
| **L20** (WEB-SQLITE-1) | a **third** occurrence in one run: a local run, or one runner's share of a CI run, on arm64 or x64. Every run counts | rate reviewed; continues until upstream fixes it (U14) |
| **L25** (M2-AC15-01 **and**, from 2026-12-24, M2-AC15-02) | either test failing on **both attempts on one runner** in one CI run, whatever the `first-visit` outcome; **or** a **second Pi occurrence** before the next milestone review. The `df13159` both-attempts failure is recorded and not counted | the architect reopens the mitigation question if the first-attempt rate of either test passes about 1 in 10 on any runner |
| **L26** (M2-AC6 `overlap`) | `overlap` on **both attempts on one runner**, or **any Pi occurrence** | the architect reopens decision (a) above about 1 in 10 |
| **FLAKE-1 trigger** (M2-AC16-03) | none (FLAKE-1 is already reopened) | counted |
| **M2-AC15-02 "x64-only"** | none of its own: it is now part of L25 | counted with L25 |

### 3.1 Counts
The denominators include the `240baa1` top-up (§3.5): 47 x64 and 46 arm64 gated first attempts (14 of each on `main`). At the sweep, before the top-up, they were 46 and 45 (13 of each on `main`).

| Tie / item | x64 | arm64 | HARD STOP? | Runs (`main` in bold) |
|---|---|---|---|---|
| **L20** | **4** (8.5 %; 2 on `main`) | **9** (19.6 %; 3 on `main`) | **No.** The most in one runner's share is **2** (51906960834 arm64: M2-AC27-01 and M2-AC16-02). No share had a third. | x64: 51553240353 M2-AC7b; **51697657668** M2-AC23-E01; 51890230871 M2-S9-H01; **51932646319** (nightly) M4-AC15-E01. arm64: **51697657668** M2-AC12-01; 51761694802 M2-AC20-E01; **51816954017** M2-AC17-03; 51825529625 M2-AC1; **51832378300** M2-AC23-E01; 51897331182 M2-AC19-E02; 51906960834 M2-AC27-01 and M2-AC16-02; 51923290178 M2-AC9-03 |
| **L25, M2-AC15-01** | **5** (10.6 %; 1 on `main`), all at attempt 1 with the retry passing | **3** (6.5 %; 0 on `main`), all at attempt 1 | **No** both-attempt failure; no Pi run | x64: 51442099978 (#11), **51718829725** (#12), 51761694802 (#13), 51775581298 (#14), 51911969856 (#18). arm64: 51782755261 (#15), 51797454511 (#16), 51906960834 (#17). **All-time: 18 (arm64 9, x64 9)** |
| **L25, M2-AC15-02** | **4** (8.5 %; 1 on `main`): 1 on both attempts, before the decision, not counted; 3 at attempt 1 | **3** (6.5 %; 1 on `main`), all at attempt 1, **the first ever on arm64** | **No** (the only both-attempt failure is `df13159`'s, excluded by the decision) | x64: 51442099978 (#1, both attempts), 51782755261 (#4), **51875811900** (#5), 51890230871 (#6). arm64: 51741178879 (#2), 51761694802 (#3), **51942858800** (#7, `240baa1`) |
| **L26** | 0 | **1** (2.2 %): attempt 1 `overlap` (gap 9116 ms), the retry passed with `no-overlap` | **No**: one attempt only; no Pi run | 51806188088 (`feat/M4-S3`, `b2ea8e7`); timeline JSON in `~/joplin-web-app-work/ci-evidence/51806188088/arm64-e2e/` |
| **FLAKE-1 trigger** | **2**: 51851522763 (attempt 1 hung 1509 s to the 1500 s test timeout, verdict `unknown`, and the retry was cut off at 23 s by the step's 3300 s budget; the swPhase hang), 51897331182 (`unknown` at 137 s, the retry passed) | **1**: 51562565200 (`unknown` at 145 s, the retry passed); M3 had 0 on arm64 | n/a | none on `main` |
| **H-COI-HANG** (not a tie; §3.3) | **2**: 51709952150 (1143 s), **51875811900** (1123 s) | 0 | n/a | |

### 3.2 Reading for the milestone review (the decisions are the user's)
- **L20, about 14 % of first attempts:** 13 in 93 jobs. M3 had 15 % (19 in 124).
  - The share has moved to arm64: arm64 9 and x64 4 here, against arm64 9 and x64 10 in M3 (over more runs).
  - At most 2 in one share, as before.
  - 2 of the 13 had another error first: 51816954017 M2-AC17-03 (a 180 s predicate timeout) and 51890230871 M2-S9-H01 (a 180 s wait for the sync dialog). Both look like a stalled app after the SQLite failure (shape B). They are counted under M3's rule.
- **L25 is above the review line on x64.**
  - M2-AC15-01 failed its first attempt in 5 of 47 x64 runs (10.6 %); the line is about 1 in 10. M2-AC15-02 failed in 4 of 47 x64 runs (8.5 %) and 3 of 46 arm64 runs (6.5 %).
  - With both tests together, 9 x64 test failures came in 8 of 47 runs, and 6 arm64 failures in 6 of 46.
  - On `main` alone it is 2 in 14 on x64 (one of each test) and 1 in 14 on arm64 (M2-AC15-02 #7 on `240baa1`).
  - Every one is `first-visit-claim`, the L25 race (H-d), and every retry passed except `df13159`'s.
  - **For the user:** the tie says the architect reopens the mitigation question now. Whether to do so is the milestone review's decision.
- **The L25 Pi clauses:** the Pi count stays **0**. No Pi E2E run of M2-AC15-01 or M2-AC15-02 was made in M4. The only Pi E2E runs were S6's M2-AC3 spec, S8's spec and S9's M4-S8 regression run.
- **L26:** occurrence 3 overall, after 48082814196 and 49145487812, and the first since `m2-done`. It is recorded in `M2-S3.md` §"L26 occurrence 3". It is 1 in 46 on arm64 and 0 in 47 on x64. No Pi run of M2-AC6 was made in M4, so the Pi count stays 0.
- **FLAKE-1:** 3 triggers in 93 jobs.
  - Two are the known `unknown` shape inside the normal time.
  - One (51851522763) is the swPhase hang, which is H-COI-HANG's family. Together with H-COI-HANG, 3 x64 E2E jobs in the window ran out of the step's 3300 s budget on a single hung attempt: 51709952150, 51851522763 and 51875811900. M4-H4 (§4) is the fix: time limits and step logs in `swPhase.ts`.

### 3.3 Harness defects behind the ties (not ties)
- **H-COI-HANG (x64):** H-COI-02 attempt 1 hangs after the cold reload, for 1143 s in 51709952150 and 1123 s in 51875811900 on `main`. It ends with `tracing.stop: Target page, context or browser has been closed` when the suite's 3300 s budget expires, so the test is listed `NOT RUN (counts as failed)`.
  - It is not L20, L25 or L26.
  - The x64 artifacts of both runs are now kept in `~/joplin-web-app-work/ci-evidence/<run>/x64-e2e/`, with a manifest each.
  - **Owner:** QA (M4-H4).
- **BROWSER-CLOSED (the worker's browser is lost):** 51468776482 x64 M2-AC5 at `browser.newContext` (recorded at S1a), and 51890230871 arm64 H-COI-02 at `page.reload` after 8 s, with the retry passing.
  - The second is the same shape as 49145487812, which makes it the third occurrence of the family.
  - **Owner:** QA (M4-H3, still open).

### 3.4 Every other failure on `main` (pushes and nightlies)
Swept:
- **ci:** 13 completed `main` runs from `2d9226a` to `0fcdd98`. All are green; the only acceptance-test "failure" is arm64's T90, which is expected.
- **Contract:** every shard job of the 13 `main` e2e runs is green.
- **Playwright:** every gated and characterisation failure of the 13 `main` e2e runs, read block by block.
- **Firefox:** not tallied. The user dropped the per-run tally at the M3 review.

| Run | Runner, layer | Test | Classification | HARD STOP? |
|---|---|---|---|---|
| e2e **51858739984** (push, `d2f7a8f`, the S5 merge) | arm64, gated E2E | **M2-AC20-E03** (`m2-s10/welcome.spec.ts:241`), **both attempts**: `locator.click` on the `Sidebar` button timed out (60 s) in `syncWebOnce` → `openSidebar` (`joplinWebApp.ts:86`) | **SIDEBAR-1 (a), a test defect.** Both attempts' page snapshots (artifact in `~/joplin-web-app-work/ci-evidence/51858739984/arm64-e2e/`) show the **side menu already open** after Empty trash (`Close side menu`, `Synchronise` and the sync status are visible; the trash is empty and the sync completed). `openSidebar` assumes a closed drawer, and the `Sidebar` button is not accessible while the drawer is open. **This is not a product fault:** the data steps had passed. It is the same call site in 51718829725 and 51772150909 (arm64, attempt 1), and on branches in 51701627677 (x64) and 51846213630 (arm64). That makes 6 runs and 7 attempts, one on x64. **Owner:** QA. **Fix:** `openSidebar` is a no-op when `Close side menu` is visible, with a NEG unit row. No assertion is weakened | **No.** Not a tie; the rule is never to re-run to green, and the red run stays visible |
| e2e 51718829725 (push, `22b3f43`) | arm64, gated | M2-AC20-E03 attempt 1, the retry passed | SIDEBAR-1 (a) | No |
| e2e 51718829725 | x64, gated | M2-AC15-01 attempt 1 | **L25** #12 | No |
| e2e 51697657668 (push, `d8104a5`) | x64 and arm64, gated | M2-AC23-E01 (x64) and M2-AC12-01 (arm64), attempt 1 | **L20** | No (1 per share) |
| e2e 51816954017 (push, `8d0e9cc`) | arm64, gated | M2-AC17-03 attempt 1 | **L20** (shape B suspected, §3.2) | No |
| e2e 51832378300 (push, `084c5fc`) | arm64, gated | M2-AC23-E01 attempt 1 | **L20** | No |
| e2e **51875811900** (push, `0fcdd98`, the S8 merge) | x64, gated | **H-COI-02** NOT RUN: attempt 1 hung 1123 s, and the step budget of 3300 s ran out | **H-COI-HANG** (§3.3), its second occurrence and the first on `main` | No (not a tie) |
| e2e 51875811900 | x64, gated | M2-AC15-02 attempt 1, `first-visit-claim`; the retry passed | **L25** M2-AC15-02 #5 | No (one attempt) |
| e2e nightly 51565990310 (`023a159`) | x64, characterisation (nightly only) | **H-SWU-01** both attempts: `page.goto` 180 s timeout, then `user-facing invariants broken: 1 (B2): unknown` | **The FLAKE-1 `unknown` family** in the characterisation spec. That step is non-gating but has no `continue-on-error` (CC-CHAR), so the nightly is red. **Owner:** QA (M4-H4) | No |
| e2e nightly 51565990310 | arm64, gated | M2-AC27-01 attempt 1: `backToList` waited 60 s for `Sidebar` (`repack-run.spec.ts:146`) | **SIDEBAR-1 (b) = the FLAKE-2 race in `installPluginFromFile`** (`M4-S2.md` §"Flaky retries", strategy §6). An unsaved-changes prompt is left after an install. This run is its earliest occurrence; the M4-S2 record (51624637635) came later the same day | No |
| e2e nightly **51772150909** (`0ffd504`) | x64, gated (`@network`) | **M2-AC24-NET01** both attempts: `GET https://api.github.com/repos/joplin/plugins/git/trees/master answered 403` | **EXTERNAL:** an unauthenticated GitHub API refusal or rate limit. The test already reports it as an outage (`outage: GET ... answered 403`) and already sends `GH_TOKEN` when it is set (`size-cap.spec.ts:14-15`), but `e2e.yml` never sets `GH_TOKEN`, so the nightly calls unauthenticated. **Follow-up (CI):** pass the job's read-only token (C-Q9) | No |
| e2e nightly 51772150909 | arm64, gated | M2-AC20-E03 and M2-AC30-01, attempt 1 each | SIDEBAR-1 (a) and (b). The M2-AC30-01 snapshot shows the Plugins screen with `Discard changes` / `Save changes`, which is FLAKE-2's prompt | No |
| e2e nightly **51932646319** (`0fcdd98`) | x64 and arm64, gated (`@network`) | **M2-AC10** both attempts on both runners; **M2-AC32-NET01** both on arm64, attempt 1 on x64 | **EXTERNAL:** raw.githubusercontent.com answered 503. arm64 M2-AC10 attempt 1 ended at "Installed chip"; its `network.log` shows `plugin.jpl … 503` (artifact in `~/joplin-web-app-work/ci-evidence/51932646319/arm64-e2e/`) | No |
| e2e nightly 51932646319 | x64, gated | M4-AC15-E01 attempt 1 | **L20** (the first on an M4 E2E row on CI; the Pi had one in S9 round 3) | No |
| e2e nightly 51932646319 | both, characterisation | H-SWU-01: x64 attempt 1, arm64 both attempts, each a `page.goto` 180 s timeout | as in 51565990310 | No |
| ci **51942858766** (push, `240baa1`, `main`'s head) | x64, acceptance | **M1-AC4** test wrapper `ac4-no-upstream-copy.test.mts`: its `before` hook fetches upstream `serviceWorker.ts` (the T32 NEG fixture) from raw.githubusercontent.com, which answered **503** (`503 !== 200` at line 43), so T30–T32 were cancelled. The product check itself, the `corepack yarn check:no-upstream-copy` step, ran earlier in the same job and **passed** ("OK. 1062 tracked file(s) ... none matches the 7520 upstream blobs") | **EXTERNAL** (the same as branch ci 51923290184 on `03636fd`, arm64). The Jest layer passed (241 suites, 2407 tests) and the arm64 job is green. **Follow-up (QA):** retry a 5xx on the upstream fetch a bounded number of times and report "outage" separately from a copy finding (C-Q10, landed on `fix/M1-AC4-fetch-retry` at `c2a1e2b`) | No |

**The four failures named in the brief:**
1. 51858739984 arm64 M2-AC20-E03 is classified above as SIDEBAR-1 (a).
2. The x64 M2-AC16-03 swPhase hang is e2e 51851522763 on the S5 branch, a FLAKE-1 trigger (§3.1).
3. H-COI-HANG is 51709952150 on the CI1 branch and 51875811900 on `main` (§3.3).
4. The m3-s7 `ac14-i05` x64 flake is ci **51846213822** on the S5 branch (`442d5b1`), job `test (ubuntu-24.04)`. It failed at `snapshots.test.ts:384` with `otherDevice: 1`, expected 0.
   - This is the **second** occurrence. The first was 51313021672, arm64, on `main` in M3.
   - It is still **unclassified**: the M3 diagnostic, which puts the batch's last output lines in the failure message, never landed, so the log again holds only the exit code.
   - It is recorded in `M3-S7.md`. The diagnostic is carry-over C-Q1 (§4).
- **None of the four is a HARD STOP.**

### 3.5 `main`'s head, `240baa1` (top-up, 2026-12-26)
- **ci 51942858766:** x64 red on M1-AC4, which is external (§3.4). Jest passed 241 suites and 2407 tests on both runners. arm64 is green.
- **e2e 51942858800: success.**
  - Contract a 138, b 134, c 25 and d 44 passed on both runners.
  - Gated Chromium passed 94 of 94 on x64. On arm64 it was 93 passed and 1 flaky.
  - The flaky test is **M2-AC15-02** at attempt 1, with `first-visit-claim` at the cache-fill poll. The retry passed. That makes it **L25 M2-AC15-02 #7**, on arm64 and on `main`.
  - The run had no L20, L26, FLAKE-1 or H-COI-HANG occurrence. Firefox failed, which is non-gating and not tallied.
- **Totals with the top-up:**
  - The window is 47 e2e runs: 47 x64 and 46 arm64 first attempts, 14 of each on `main`.
  - L25 M2-AC15-02 on arm64 is now 3 (6.5 %), and 1 of them is on `main`. No other occurrence count changes, but every rate moves to the new denominators; §0, §3.1, §3.2 and D-1 use them.
  - The x64 M2-AC15-01 rate is 5 of 47 (10.6 %), still above the review line.
- **HARD STOP:** none.
- **For the tag:** on `main`'s head, e2e is green. ci has one classified external failure on x64: M1-AC4 got a 503, its second occurrence (§3.4).
  - QA's recommendation is to land C-Q10's bounded retry and hook split before tagging `m4-done`, then tag on that head's green run.
  - Re-running 51942858766 alone would be a re-run to green. The log of this attempt stays recorded here either way.

### 3.6 Branch runs: failures outside the story's own RED
Only these are read. A story's intended RED rows are not failures.

| Run | Runner, layer | Test | Classification | State |
|---|---|---|---|---|
| ci 51442099967 (`df13159`) | x64, integration | `m3-s2/serve-back` `sb06` EADDRINUSE | fixture port in the ephemeral range | **fixed** (M4-H2, `41c3474`) |
| ci 51442099967 (`df13159`) | both, acceptance | `M1-S1-T04`: the new workspaces had no in-package `*.test.ts` | an S1a gap missed at RED and VERIFY | **fixed** (`8fb858c`); QA's VERIFY now runs T04 for a new workspace (C-Q14) |
| e2e 51468776482 (`4e3ce67`) | x64, gated | M2-AC5 `browser.newContext` closed | BROWSER-CLOSED | open (M4-H3) |
| e2e 51553240353 (`119515c`) | arm64, contract | the step hit 75 min with every file passing | budget | **fixed** (`CC-contract-budget`, then M4-CI1) |
| e2e 51624637635 (`03852c4`) | arm64, gated | `M2-S2-SEED-01` (L28 read race), M2-AC27-01 (SIDEBAR-1 (b)) | test races, recorded in `M4-S2.md` | **open:** both fixes are still to land (C-Q4, C-Q5) |
| e2e 51624637635 / 51651155338 | both, contract | `ac22-01` hung 45 min | test fix in S2 | fixed |
| e2e 51659218349 (`ef1a0e7`) | both, contract | `m3-s8/settings-integrity` `ac16-c1` conflicting with R-S2 §3 | test fix (Q11) | fixed |
| e2e 51651155338 (x64), 51741178879 (arm64) | gated | M2-AC7a: `waitForEvent('filechooser')` timed out (30 s) in `NoteScreen.attachFile` (`joplinWebApp.ts:703`), attempt 1 | **ATTACH-CHOOSER, not recorded before; unclassified.** The attach button's click did not open the chooser within 30 s, on both runners. **Owner:** QA: attach the page snapshot and console at that step, then classify | open (C-Q6) |
| e2e 51701627677 (`8cac477`) | x64, gated | M2-AC20-E03 | SIDEBAR-1 (a), the only x64 one | open |
| e2e 51797454511 (`708225d`) | arm64, gated | M2-AC26-02 `profileSnapshot` `page.evaluate: NotFoundError` (`repackFlows.ts:223`) | **OPFS-WALK race, not recorded before:** an OPFS entry went away during the walk (the app's own write or rotation). A test race. **Owner:** QA: let the walk tolerate an entry that vanished between listing and reading, and record it | open (C-Q7) |
| ci 51846213822 (`442d5b1`) | x64, integration | `m3-s7` `ac14-i05` | §3.4, second occurrence | open (C-Q1) |
| e2e 51846213630 (`442d5b1`) | arm64, gated | M2-AC20-E03 | SIDEBAR-1 (a) | open |
| e2e 51890230871 (`843d2d8`) | x64, contract shard b | **`m3-s3/search-freshness` `ac6-02`** timed out after 600 s: the in-process supervisor's `server start` printed `Server is already running on port 35093` and exited 0 three times, so the state stayed `degraded` | **PORT-COLLISION in a contract fixture, not recorded before.** The fixture's Data API port is in the host's ephemeral range (32768–60999), so the CLI's `tcp-port-used` pre-check connected to another socket on it. That is the third variant in `M3-F4.md` §"Finding" 4. M4-H2 moved only integration fixtures below 32768. **Owner:** QA: extend `fixturePort.ts` to the in-process contract fixtures | open (C-Q8) |
| ci 51923290184 (`03636fd`) | arm64, acceptance | M1-AC4: raw.githubusercontent.com 503 | EXTERNAL | (C-Q10) |

## 4. Carry-overs into M5
Owners: **QA**, **SE** (senior engineer), **CI** (ci-cd), **A** (architect), **U** (the user).

The "Blocks M5?" column has three values:
- **no**;
- **before \<story\>:** it must land before that story merges;
- **decision:** for the milestone review.

**None blocks starting M5.**

### 4.1 QA harness and test defects
| ID | Item | Source | Owner | Blocks M5? |
|---|---|---|---|---|
| C-Q1 | `ac14-i05` diagnostic: on a non-zero `realBatch` exit, put the scrubbed last output lines in the failure message. It is now 2 occurrences, one per runner | M3-closeout §4, §3.4 | QA | **before any M5 story that touches snapshots or a CLI pin bump** (M3-AC14's restore proof) |
| C-Q2 | **M4-H4:** a time limit and step logs on every await in `swPhase.ts`, and the `proc-watch.mjs` D-state fix. Covers H-COI-HANG, the swPhase hang and H-SWU-01 | CI1 review, S5, S7, §3.3 | QA | no. But 3 hangs in 47 x64 jobs each cost a red run; land it early in M5 |
| C-Q3 | **M4-H3:** log the worker browser's `disconnected` event and attach `pw:browser` stderr (BROWSER-CLOSED, 3 occurrences) | running audit | QA | no |
| C-Q4 | SIDEBAR-1 (a): `openSidebar` idempotent when the drawer is open (6 runs) | §3.4 | QA | no. It is the most frequent E2E defect of M4, so land it with C-Q2 |
| C-Q5 | SIDEBAR-1 (b), the FLAKE-2 race in `installPluginFromFile`: wait for the disabled `Save changes`; `backToList` fails fast naming the prompt. Also the L28 bounded file read in `M2-S2-SEED-01`. Both are now past the "second within a week = bug" rule | `M4-S2.md`, strategy §6 | QA | no |
| C-Q6 | ATTACH-CHOOSER (M2-AC7a): diagnose | §3.6 | QA | no |
| C-Q7 | OPFS-WALK race (M2-AC26-02) | §3.6 | QA | no |
| C-Q8 | Contract fixture ports below the ephemeral range (extend M4-H2) | §3.6 | QA | no |
| C-Q9 | `@network` nightly: M2-AC24-NET01 already fails with `outage: ... answered 403` and already sends `GH_TOKEN` when set (`size-cap.spec.ts:14-15`); strategy §5 forbids skipping or retrying it. The gap is that `e2e.yml` sets no `GH_TOKEN`, so the nightly's GitHub API calls are unauthenticated and rate-limited. Fix: pass the job's read-only `GITHUB_TOKEN` as `GH_TOKEN` to the `@network` step. No test change | §3.4, M4-closeout-r1 C4 | CI | no |
| C-Q10 | **M1-AC4 depends on one network fetch.** Occurrences: ci 51923290184, arm64, `03636fd` (S9 branch), and ci 51942858766, x64, `240baa1` (`main`). Both are **EXTERNAL**: raw.githubusercontent.com answered 503 to the test wrapper's NEG-fixture fetch. The repository check itself is a separate step (`check:no-upstream-copy`), and on `240baa1` it ran and passed in the same job, so the 503 is not a gap in what is checked. The `before` hook (`ac4-no-upstream-copy.test.mts:74`) fetches upstream `serviceWorker.ts` at the pinned commit only as the NEG fixture for T32. When the fetch fails, the hook cancels T30 (the repository passes) and T31 as well, although neither needs the network. **Proposed fix (test-only, QA):**<br>(1) Make the fetch a bounded retry with backoff: retry on 5xx, 429 and network errors, up to 5 attempts at 1, 2, 4 and 8 s (about 15 s), and never retry a 404. Once the attempts are spent, fail with `upstream outage: <url> answered <status> after 5 attempts`, so that a reader can tell an outage from a copy finding.<br>(2) Move the fetch from the suite `before` hook into T32's own setup, so that T30 and T31 always run.<br>(3) Optionally, in `ci.yml` (ci-cd), restore the file from an `actions/cache` entry keyed by the pinned commit SHA and pass it as `JOPLIN_UPSTREAM_DIR`, or as a file path the test already accepts. The bytes at a fixed SHA never change.<br>**Rejected:** a pinned fixture committed to the repo. It would be a verbatim upstream copy, which breaks "reuse, never fork" and which this very check exists to flag.<br>NEG rows: a stub server answering 503 twice and then 200 passes; one answering 503 every time fails with the outage text within the bound; one answering 404 fails at once. | §3.4, §3.5 | QA (plus ci-cd for (3)) | **Landed (1) and (2) on `fix/M1-AC4-fetch-retry` at `c2a1e2b`** (not yet merged; rows FR-00..FR-07 against a local stub server with 404 and 403 controls; recorded in `M1-S1.md`). Deviation from (2): only T30 is network-free; T31 still needs the fetch, because its positive control places a git-ignored upstream copy, and dropping that would weaken the control. The retry is on a fixture fetch, not on a test outcome, so it is not a re-run to green (M4-closeout-r1 P4). **Land before `m4-done`.** They are XS and test-only, and they make the tag head green without re-running an outage to green. (3) can follow in M5 |
| C-Q11 | FLAKE-1 artifacts. **Collected in this close-out:** the x64 `test-results-e2e-ubuntu-26.04` of the 5 M3 trigger runs (50410070894, 50782762890, 51284171398, 51019933279, 51306718797) into `~/joplin-web-app-work/ci-evidence/<run>/x64-flake1/`; and the M4 FLAKE-1 and H-COI-HANG runs (51562565200 arm64, 51851522763, 51897331182, 51709952150, 51875811900 x64) into `…/<run>/<runner>-e2e/`, each with a `MANIFEST-*.sha256`. **Still open:** FU-F1-4 to FU-F1-6 (the analysis) | M3-closeout §4 | QA | no |
| C-Q12 | Record the L25 and L26 occurrences in their own records | §3.1 | QA | **done here:** `FLAKE-1.md` §"M4 close-out", `M2-S3.md` L26 |
| C-Q13 | S8 minors: `expectMcpOk`/`mcpJson` quote up to 300 characters (never pass real note text through them); a comment that `sync_status` is read-only in the AC16 NEG; the `sens1` log-name nit; link R-S8 from the plan's Questions | `M4-S8-r1` | QA | no |
| C-Q14 | VERIFY rules adopted in M4, kept for M5: run `M1-S1-T04` for any new workspace; run the reachable earlier contract files; keep test-first order when the orchestrator runs rounds in parallel (S9 P1) | S1a, S2, S9 | QA | no (rules) |

### 4.2 Product follow-ups (SE unless noted)
| ID | Item | Source | Owner | Blocks M5? |
|---|---|---|---|---|
| C-P1 | **TZ passthrough:** M5-S1's `compose.yaml` passes `TZ` (and `MCP_TIMEZONE`) through; add a start line naming an ignored bad `TZ` | S3, `M4-S3-r1` | SE (M5-S1) | **before M5-S1 merges** (part of its compose file) |
| C-P2 | **The stdio bin is `.ts`:** publishing needs a JS build | `M4-S1b-r1` m2 | SE / CI | **before the first npm publish (M5)** |
| C-P3 | **SBOM:** the MCP SDK's roughly 60 transitive packages in the M5 SBOM; `serverVersion = '0.1.0'` follows the package version | `M4-S1a-r1` m2, m4 | CI / SE | **before the M5 release story** |
| C-P4 | **S5 restore gaps:** (1) `restore_from_trash` skips encrypted subtree items silently, so it should say so (`encryptedListText`); (2) an empty "Restored items" notebook is left after a failed note PUT and not mentioned; (3) a trashed notebook whose parent is gone is restored with the stale `parent_id`. That one is for the architect: should `getRestoreFolder` cover notebooks? | `M4-S5-r1` 1–3 | SE, A for (3) | no |
| C-P5 | S5 nits: the attachment cap parser and the 7340032 constant exist three times; the list tools read everything and then slice | `M4-S5-r1` 4–5 | SE | no |
| C-P6 | **S9 C2:** derive the length, cap and built-in coverage tables from the schema, or comment them (the inventory guard stays). **C3:** `prune` forwards undeclared members under a schema node without `properties`. **C6:** the undeclared-member check does not descend into lists of lists of objects. **C5:** the "MCP tool … failed" line sits outside the audit trail (name only; no action) | `M4-S9-r1`, `-r2` | SE | no. C3 and C6 become live if a pin bump serves such a schema: add them to the CLI-bump gates (C-B1) |
| C-P7 | S2 lead minors: m1 the fallback search fetches up to 100 full bodies outside the in-flight budget; m2 `read_image` buffers the whole file when `size` is missing; **m3 `data-api-client` has no per-request timeout** (it can hang stdio); m6 `update_note` is last-write-wins. Also F-S2-2 (the `total` wording) and F-S2-4 (a `(Disabled tool)` unit row). m5, upstream's `isError` text relayed verbatim: **accepted**, R-S2 §13 allows it; no action | `M4-S2-r1`, STATUS | SE (F-S2-4: QA) | no. m3 matters for the M5 stdio packaging; schedule it with C-P2 |
| C-P8 | S1a minors: an oversized batch is told to retry; a read-only refusal uses up the writes allowance; `ApiAccess` is declared twice | `M4-S1a-r1` m1, m3, m6 | SE | no |
| C-P9 | S1b: re-check `process.exit(0)` on stdin end with tools in flight | `M4-S1b-r1` m3 | SE | no |
| C-P10 | S6 minors: m1 `sync_now` before the first success answers `running` at once (say so in the description); m2 a `sync_now` after shutdown began waits for the cap; m3 unknown arguments. m3 is now refused or dropped by S9's argument stage, so check and close it | `M4-S6-r1` | SE | no |
| C-P11 | S7 minors: m2 the lock wait counts as in-flight and delays a cycle drain (bounded); m4 no guard against other writers (L35). Also: code-looking text is judged (README); `<meta refresh>` goes on the version-bump checklist | `M4-S7-r1`, STATUS | SE, QA (checklist) | no |
| C-P12 | S4 minors: "1 notes"; the `permanent` text for an already-trashed notebook; a fake-time unit row for `reorder_note` (QA) | `M4-S4-r1` | SE, QA | no |
| C-P13 | S3: **Q7**, an epoch `due` of 0 clears the alarm (architect: document or refuse); m2, no past-due warning when reopening | S3, `M4-S3-r1` m2, m3 | A, SE | no |

### 4.3 Upstream issues (drafts the user files)
| ID | Item | Source | Owner |
|---|---|---|---|
| C-U1 | `PUT /folders` stores cycles (no `canNestUnder` check) | S4, R-S4 | A drafts, U files |
| C-U2 | `DELETE /tags` leaves `note_tags` rows | S4 | A drafts, U files |
| C-U3 | When a blob is missing on the server, the CLI stores the error answer as the file and treats it as decrypted (S5 D4; an upstream-first candidate) | S5 | A drafts, U files |
| C-U4 | `DELETE /folders` answers 200 for a missing id (R-S4's existence probe works around it) | R-S4 | A (note only) |
| C-U5 | Conflict copies are not served by upstream `/mcp` (U39). Our routing is droppable when upstream adds it | S5 review | A (watch) |

None blocks M5.

### 4.4 Per-pin-bump and per-Caddy-bump gates (QA unless noted)
| ID | Item | Source |
|---|---|---|
| C-B1 | **CLI bump:** the `mcp-upstream` snapshot (M4-AC4); the `ai.tool.*` key list (`kg01`); `fx02` and the `ac22-01` contract (the password-change fixture uses upstream internals, R-S2 §7); re-read `McpServer.handleToolsCall` (§13); check that no upstream tool takes an `ours` name (`td21`); C3 and C6 above | S2, S3, S9 |
| C-B2 | **The 4 MiB note-text cap, re-measured at each pin bump:** S9 measured a 3.9 to 4.6 s stall at 4 MiB on the Pi. If the stall is over 5 s on the new pin, lower the cap (R-S9 addendum 2) | S9 |
| C-B3 | **Caddy or pin bump:** re-check the Caddy defaults against ADR-0003 A21 (every web→headless wait at least 120 s; `read_body_idle 150s`) and run the `m4-s1b` contract suite | S1b |
| C-B4 | From M3, still in force: the A16 `fg10` oracle procedure, the O-S6c-1 `git grep`, the A19 `itemsThatNeedSync` re-check, and the A20 markup-language extraction | M3-closeout §4 |

### 4.5 CI (ci-cd-specialist)
| ID | Item | Source | Blocks M5? |
|---|---|---|---|
| C-C1 | **F-CI1-1:** `--runTestsByPath $(node … files <shard>)` expands to nothing if `files` fails, and then the shard runs every file. Assign the list to a variable first, check that it is non-empty, and QA adjusts the E03 regexp. Still inline at `e2e.yml:283` | CI1 | no, but before the next shard change |
| C-C2 | **F-CI1-2:** `results` prints nothing on success; add "N of N expected result artifacts present" | CI1 m2 | no |
| C-C3 | **Shard rebalancing.** On `9d13049` the shards are a 28.3 / 26.2 min, b 39.0 / 41.5, c 18.2 / 18.1 and d 4.3 / 4.8 (x64 / arm64). Every shard is under the 70-minute re-shard trigger. b carries most of the load: move a file from b to d. The **E2E** step is the tighter one: 38–44 min against its 55-minute (3300 s) budget, and three hangs used up the whole budget (C-Q2). Re-measure when M5 adds E2E rows. Note (CI1 m1): the job names changed to `e2e (<runner>)` and `contract <shard> (<runner>)` (the job id `test` is kept), so anything that reads job names (QA's sweep scripts, the `gh` parsing in the close-out tooling, notes citing `test (ubuntu-26.04)`) must follow; QA records the names in the test strategy | CI1 m3, CI1 m1, `ci-step-budgets.md` | no; re-measure at the first M5 story that adds contract or E2E files |
| C-C4 | From M3: the arm64 runner's 300 s upstream fetch timeout (the same theme as the 503s in §3.4) | M3-closeout §4 | no |

### 4.6 From M3, for M5 stories (unchanged)
| ID | Item | Blocks M5? |
|---|---|---|
| C-M1 | M5-AC8 re-runs `ac10-c1` to `c4` and `c6` against `deploy/compose.yaml` (A20 §3); keep `c1` with `c2` and `c6`. Also the M5-S4 note on listing every front proxy in `TRUSTED_PROXIES` | **before M5-S4 merges** |
| C-M2 | The backup guide warns that snapshots hold the sync password | before the M5 backup-guide story |
| C-M3 | R-S8 Q2: the full `/mcp` path in the M5-AC10 release smoke | before the M5 release smoke story |

### 4.7 For the milestone review (user)
| ID | Decision | Data |
|---|---|---|
| D-1 | **L25:** the M2-AC15-01 x64 rate is 10.6 % of first attempts (5 of 47), above the tie's line of about 1 in 10, and M2-AC15-02 now also fails on arm64 (3 of 46, 6.5 %, 1 on `main`). Reopen the mitigation question, or continue the tie as written | §3.1, §3.2 |
| D-2 | **L20:** continue the tie (about 14 %, at most 2 per share, the share moved to arm64) | §3.1 |
| D-3 | **L26 and FLAKE-1:** continue (1 L26 occurrence; 3 triggers, one a hang) | §3.1 |

## Disputes
(none)
