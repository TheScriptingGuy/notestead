# Review M3 close-out r1

Verdict: CHANGES_REQUESTED

Reviewed `docs/test-plans/M3-closeout.md` (QA's matrix and tie audit), M3-S1 Finding F2, `docs/backlog/STATUS.md`, and the evidence under `~/joplin-web-app-work/ci-evidence/`. I checked CI run ids with `gh`.

- **The product side is sound.**
  - All 25 criteria (M3-AC1 to M3-AC25, plus F4) map to passing tests on both runners.
  - The "no HARD STOP" conclusion holds. I re-derived it from the run logs, and it survives the corrections below.
- **The audit has factual gaps.** Two failures that I found in the logs are missing from the record, and one of them is recorded wrongly. QA must correct them before the milestone review closes. These are documentation fixes. No new test runs are needed.
- **F2** is sound, and I support landing the fix before `m3-done`.

## Code findings

There is no product change in the close-out. These are findings on the test record, and they are owned by QA.

### C1 (major) §3.3 gets nightly 51306718797 (x64) wrong, and its FLAKE-1 count is off by one
- **What the record says.** §3.3 says this run had "96 passed, 1 flaky, 1 did not run" and "FLAKE-1 trigger 0".
- **What the log shows** (`topup/51306718797.log`):
  - The gated E2E step hit its time budget: `Timed out waiting 3300s for the test suite to run`, and `96 passed (55.0m)`.
  - The test that "did not run" is **M2-AC16-03**. Its attempt 1 had failed after **1407 s** (23.5 min), with `the worker update: unknown, … (ii) the old version went redundant and the new one activating or activated: missing …`. That is the `unknown` verdict of the FLAKE-1 reopen trigger, the same shape as 51019933279.
  - Its retry never started, because the step budget had run out. The nightly on `main` was red because of that.
- **Consequences:**
  - The FLAKE-1 trigger count on x64 becomes **5**, not 4.
  - The attempt-1 duration is itself new. M2-AC16-03 normally fails or passes in about 160 s, so a 1407 s attempt that then uses up the step's budget is a new failure shape, and the plan should name it.
  - The run's red status needs an explanation in §3.3, as the S9 run has.
- **Effect on HARD STOP.** None. FLAKE-1 has no HARD STOP, the tie is already reopened, and the test did not fail on both attempts for the L25 rule (it is not M2-AC15-01). Even so, the numbers and the account of the nightly must be right.

### C2 (major) Two contract and Jest failures on `main` are not recorded
My sweep of the 136 logs for failures on `main` (pushes and nightlies) since `m2-done` found the following. The close-out only swept `ac2-sigterm-*`.
- **ci 51313021672** (`main`, `b04266e`, a docs-only commit): arm64 Jest failed. `tests/integration/m3-s7/snapshots.test.ts` `ac14-i05`, line 393: the "other device" real-CLI batch exited 1 (`otherDevice: 1`, expected 0). The next `main` CI run (51329922215) passed. The close-out does not mention it.
  - This is an unclassified intermittent in the test that proves M3-AC14's restore path.
  - QA must read the log, classify it (a test-side race or a runner or network cause), and fix or record it.
- **Nightly 50607620717** (`main`, `d903b9c`, 2026-12-20, x64): `ac8-restart` (`token-rotation.test.ts:84`, `clipperAfter[1]`). This is the same asynchronous `log-clipper.txt` write race that M3-S5 recorded on arm64 only (50755855667) and fixed in `b9180ff`. The x64 occurrence on `main` was never recorded. Since the fix is in and 3694571 passes, nothing is open, but the record should say so.
- **Why it matters here.** F2 itself came to light two days late for this reason. A short sweep rule should be stated in the close-out: for the window, list every contract-layer and Jest failure on `main` and nightlies.

### C3 (minor) the Pi clauses of L25 and L26
- ARCHITECTURE says the L25 HARD STOP is "both attempts on one runner, or a second Pi occurrence". The matrix addresses the Pi for L26 ("no Pi E2E run of M2-AC6 in M3") but not for L25. Add one sentence: the Pi count for L25 is unchanged because no Pi E2E run of M2-AC15-01 was made in M3, if that is true.
- The coordinator's brief names only "both attempts"; the architecture text is the authority.

### C4 (nit) test ID collision
M3-S9's `ac10-c1` to `c6` share their prefix with M1-S4's `ac10-c1` to `c10`. In CI logs both appear as `ac10-c*`, which I had to disentangle. A distinct prefix (`ac10-egress-…`) or a plan note would avoid misreading.

### Verified and correct
- **The matrix covers every criterion.** Rows for M3-AC1 to M3-AC25 plus F4 are all present and map to passing tests. M3-AC15 and M3-AC23 to M3-AC25 use the A17 to A19 wording, and M3-AC10 uses A20's.
- **CI run ids.** I checked each with `gh`:
  - `3694571`: ci 51307135817 and e2e 51307135783 are success on both runners.
  - `aef3bb8`: ci 51320423116 is success. e2e 51320423126 failed on x64, and the log shows exactly the S9 rows `ac10-c1`/`c2` passing and `ac2-sigterm-syncing` failing, as the matrix says.
  - `315318e`: ci 51291234436 and e2e 51291234247 are success.
  - `73fa489`: ci 51045235701 and e2e 51045235639 are success.
  - `5060e71`: ci 51149955034 is success. e2e 51149954918 failed on x64, as disclosed.
  - 50755855733 (success) and 50755855667 (arm64 failed, disclosed) check out too.
  - The job logs of `3694571` give 175 suites and 1504 tests, 40 contract suites and 191 tests, and 92 Chromium tests on both runners. These match the matrix.
- **Story-branch CI that is red is disclosed.** 50426863539 and 50426863554 (S3) failed. The matrix lists them and relies on the `3694571` column for the pass. I accept that, since the "Current" column is the evidence, and the plan's G2 addendum says so.
- **Waivers and deferrals** are justified: G1 to G3 are closed in the plans, and M5-AC8's re-run of the `ac10` rows against `deploy/compose.yaml` (A20 §3) belongs to the story that builds the deploy file. The `fg10`, `git grep`, `itemsThatNeedSync` and markup-language re-checks are per-bump procedures, which is the right owner.

## The tie audit against the user's rules

I re-derived the counts from `out/l20.tsv`, `parsed.txt` and the logs.
- **L20** (HARD STOP at a third occurrence in one runner's share of a run, x64 included, per ARCHITECTURE and `M2-closeout`): 18 listed plus the S9 top-up gives x64 10 and arm64 9. No runner had more than one in a run, and the most in any run is two (one per runner: 50775273915 and 51284171398). **No HARD STOP.** Confirmed.
- **L25** (HARD STOP: M2-AC15-01 failing `first-visit-claim` on both attempts on one runner, or a second Pi occurrence): all four M3 occurrences passed on retry, and none was on the Pi. **No HARD STOP.** Confirmed, subject to C3's sentence.
- **L26** (HARD STOP: M2-AC6 `overlap` on both attempts on one runner, or any Pi occurrence): the only M2-AC6 failures in the window are 50528549342, the Data API probe's `ECONNREFUSED`, which was the M3-F4 port defect. I grepped `parsed.txt` and found no other. **No HARD STOP.** Confirmed.
- **Overall: "no HARD STOP" is confirmed.** C1 changes one FLAKE-1 count and does not touch any HARD STOP rule.

## F2 (`ac2-sigterm-syncing`, x64): the classification is sound

- **Mechanism.** In Linux, a thread-group leader reads `Z` as soon as the main thread exits, but the parent is not notified until every thread has gone. `/proc/<pid>/stat` field 20 (`num_threads`) shows the remaining threads, and a leader with `num_threads == 1` is the moment it becomes reapable. For `ppid`, the kernel reports 0 only when the task is no longer alive in the process tree (it is being released), whereas an orphan shows its new parent's pid. Both of QA's readings follow from that, and they are consistent with the spike's control: an unreaped single-thread zombie reads `Z` and `num_threads=1`.
- **Evidence.** In 51320423126 the child was read gone while the supervisor was still running (the `order` proof), the reaped-children ticks grew by 114, and `ppids` stayed `[21136]`. For 50783072839 the single `ppid 0` read is the release instant. Both agree with a measurement artifact.
- **Limit of the evidence.** The thread count was not recorded in either CI trace, so the cause for those two runs is inferred from the spike on the Pi (4 to 8 threads while `Z`, 19 to 84 ms). An event loop in the supervisor that stalled for about 180 ms on a loaded runner would look the same. The fix addresses this: with `num_threads` in the trace, the next occurrence will show whether the leader was at 1 thread for over 100 ms (a real delay, so the tolerance needs revisiting) or not.
- **The proposed fix is acceptable** (thread count from field 20, the zombie clock starting at `Z` with one thread, ppid 0 as "being released", the 100 ms tolerance, the `order` and `reap record` proofs and the controls unchanged). Conditions:
  - The negative controls stay meaningful: an unreaped zombie reads `num_threads=1`, so the `ac2-init` and no-init controls are still caught. QA must run both and show them failing, at RED.
  - The clock now starts later. A leader stuck at `Z` with `num_threads > 1` forever would never start it, so keep the existing "child gone within the stop budget" assertion as the backstop, and say so in the plan.
  - Replay the two saved traces through the new analysis as a unit test, as RED evidence (the fix passes them) and with a mutated trace that must still fail.
- **Timing: land it before `m3-done`.** It is a small, test-only change. M3-AC2 is the milestone's own criterion, the tag will assert it passes on x64, and the nightly would otherwise stay intermittently red on `main` with a rule that forbids re-running to green. If QA cannot land it in time, carry it to M4's first story and record it in the tag notes as a known intermittent. I would not hold the tag for it beyond that.

## STATUS follow-ups: before the tag, and carried

**Before tagging `m3-done`** (all QA, all short):
1. Correct §3.3 and the FLAKE-1 counts (C1).
2. Classify and record ci 51313021672's `ac14-i05` failure, and record nightly 50607620717's `ac8-restart` (C2).
3. Land the F2 fix, or explicitly carry it with a note (above).
4. Add the first CI result of the merged head: ci 51345148107 and e2e 51345148500 (`169f2d9`) were still running. The tag must point at a head whose `main` CI is green or fully classified. The earlier `main` e2e 51329922362 was also pending.
5. State the L25 Pi clause (C3).

**Carry into M4 or M5** (no effect on the tag):
- M5-AC8 re-run against `deploy/compose.yaml` (A20 §3) and the M5-S4 note about listing every front proxy in `TRUSTED_PROXIES`.
- The M5 backup guide's credentials warning (snapshots hold the sync password).
- FLAKE-1 artifacts (FU-F1-6) and the per-bump procedures.
- M4's decision on reporting the headless's conflict copies (L34, A19).
- The unrecorded L20 and L25 occurrences: they are now in the audit, so the record is the close-out file.
- CC-CHAR and the other M2 close-out items were closed in M2's own record.

## Process findings
- **P1 (pass).** All tests under `tests/` in the window carry `Agent: qa-specialist`, as the close-out states. The close-out is docs-only and made no test runs.
- **P2 (pass).** QA found and recorded F2 and the unrecorded L20 and L25 occurrences itself, and kept the "never re-run to green" rule.
- **P3 (finding).** The audit method swept `e2e.yml` for ties but not contract or Jest failures on `main`, which is why C1 and C2 exist. Add a sweep step to the method for the next milestone.
- **P4 (note).** `main` CI on the merged head is still running.

## Verification
- `gh run view` on 15 run ids (conclusions and jobs, listed above).
- Read the F2 section and the spike scripts, the audit's `l20.tsv`, `parsed.txt` and logs, ARCHITECTURE's HARD STOP text, and STATUS.
- I swept the 136 logs for failing tests on `main` and nightlies, then read the three failure logs (51306718797, 51313021672, 50607620717).
- I ran no tests (docs-only review).
