# Review: M2 close-out (branch `docs/M2-closeout`, head `664ff72`), round 1

Verdict: CHANGES_REQUESTED

**Summary.**
- QA's numbers hold. I re-ran `tools/l20.py` and `tools/summ.py` over the 61 logs: both reproduce `out/l20.tsv` (14 rows) and `out/summ.tsv` (122 job rows) exactly, and `MANIFEST.sha256` verifies. The L20 split (arm64 5, x64 9), the L25 denominators (19 / 12 / 22 `main` runs) and the 92 of 92 Chromium result in 49247671512 match.
- **The product is not in question.** Every gating M2 criterion that has run passes on arm64 and x64. Each story has a lead APPROVE (S1 to S13, SEARCH-1, DNS-1, DNS-2, FLAKE-1 to -3). QA owns every `tests/**` commit in M2 (335 of 335).
- **M2 does not yet meet the definition of done.**
  - **M2-AC32** (real plugins) has never run on x64 or on CI arm64.
  - The x64 record of S1 to S3 and S12b is missing from their own plans.
  - `main` e2e 49278873188 on `e1b4a95` is still `in_progress` (the x64 and arm64 test jobs). That is the merge head of all M2 work and has no result.
  - The tie counts for L20, L25 and L26 were never recorded in the plans the ties name. This document is their first record.
- The fixes are small and mostly QA's records. M2-AC32 needs one network dispatch or the 2026-12-15 nightly. Then the `m2-done` tag is available.
- The process failure, 3 FLAKE-1 reopen triggers and 10 tie occurrences unseen, is the larger finding. See P1.

## Verification of QA's figures
- Spot-checked and matching: the L20 table (14 rows, runners and DBs); the per-runner counts (arm64 rows 1, 2, 3, 5, 10; x64 rows 4, 6 to 9, 11 to 14); 22 scheduled runs of 62 rows in `runs.tsv`; 16 of those 22 are cited nowhere in `docs/` (my `grep`); the S12b merge date (2026-12-14, after the last nightly, 49143302289 on 2026-12-13).
- The STATUS L25 count is 4, QA's is 6. I could not get a second source for rows 3 and 6. They come from the unreviewed nightly and push runs, and the per-run listing supports them. I accept the correction.
- Not re-checked: Wilson intervals (arithmetic only), the artifacts under `ci-evidence/<run>/` for L26 occurrence 2 and the FLAKE-1 failures, and the CI-log counts for 22 of 22 nightly M2-AC10 passes.

## Code findings
The deliverable is a docs-only test plan. "Code findings" here covers the content of the matrix and the gaps.

**C1, major: M2-AC32 has no CI result (G5).** `docs/test-plans/M2-closeout.md:76`.
- *Problem:* `NET01` to `NET04` pass on the Pi only. They have not run on x64 or on CI arm64, and the nightly that includes them cannot have run yet (S12b merged 2026-12-14). The definition of done requires the arm64 and x64 pass.
- *Scenario:* `m2-done` is tagged with a criterion that fails on x64, and the M5 gate finds out.
- *Fix:* a `workflow_dispatch` of `e2e.yml` with `network=true` on `main` after `e1b4a95`'s run ends, or the 2026-12-15 nightly. QA records both runners per test. The dispatch needs the user's approval (it was approved for M2-S4, not for this). I would take the nightly unless the user prefers the dispatch.

**C2, major: the x64 record for S1, S2 and S3 is not in their plans (G1, G2).** `M2-S1.md:127,196,236,252`; `M2-S2.md:170,221`; `M2-S3.md:17,507,943,984,1057`.
- *Problem:* the same gap as M1 C1. The tests pass (proof runs 40102184409, 44545010017; re-checked in 49247671512), but the plans say PENDING-CI.
- *Fix:* append an `## x64 (CI)` section to each plan with test IDs per criterion, as in M1-closeout r2.

**C3, major (cheap): the S12b conditional sign-off was not closed (G4).** `M2-S12b.md`: add ci 49238129845 and e2e 49238129869 at `7601be5` (green) as the confirming run. QA.

**C4, major: the tie data are not in the places the ties point to (part of G9).**
- *Problem:* L20 (8 of 14 occurrences), L25 (rows 3 and 6) and L26 (occurrence 2) were never recorded. STATUS L25 numbering is off by one from 47832817596. L26's own "In CI" list misses 45407529185 and 46260194220.
- *Fix:*
  - QA records them in `M2-S3.md` (the L26 table) and the L20 occurrence list.
  - The orchestrator corrects STATUS.
  - The architect updates L20, L22, L25 and L26 in ARCHITECTURE §9.
  - All three already appear in QA's follow-ups. They are blocking here because the milestone review is only valid if the count is.

**C5, minor (G3):** unannotated PENDING-CI lines in S4, S5, S6, S8, S9, S10, S11, S12a, SEARCH-1 and DNS-2. QA, as in M1 C3. They don't block the tag.

**C6, minor (G8):** the DNS-2 reopen watch ("any `lookup server` line in an E2E web log on `main`") was checked only in job logs. The web logs in the artifacts have not been read since AC4, and the lead's DNS-2 minor ("the gate must show the web logs were read") is still open. Owner: ci-cd, with QA. Do this before M3. It doesn't block the tag, because the artifacts exist until January and no `lookup server` line has shown up in any visible log.

**C7, minor (G7):** `@characterisation` specs (H-SWU-01, FL1-C01, S1-37-*) have never run on CI (CC-CHAR, user decision RU-25). M2-AC37 is a characterisation criterion, not gating. I accept "not run on CI" for the tag if the user confirms it (D7 below). Otherwise ci-cd adds the nightly flag.

**C8, closed (G6):** S13-C17 and S13-D08 pass in ci 49278873123 on both runners (acceptance 376 of 376). The plan should drop "not pushed".

**Not a finding:** WEB-SQLITE-1 has no review file. It is a spike and characterisation story, with no code of its own.

## Gap verdicts
| Gap | Blocks `m2-done`? | Owner |
|---|---|---|
| G1 S1/S2 x64 record | Yes (record) | QA |
| G2 S3 x64 record | Yes (record) | QA |
| G3 superseded PENDING-CI lines | No | QA |
| G4 S12b confirming run | Yes (record, small) | QA |
| G5 M2-AC32 on CI | **Yes (evidence)** | QA records; ci-cd confirms the nightly includes `real-plugins.spec.ts`; user approves a dispatch if wanted |
| G6 S13-C17/D08 | Closed | QA (drop "not pushed") |
| G7 characterisation not on CI | No, if the user accepts | ci-cd (CC-CHAR), user |
| G8 DNS-2 web logs | No (before M3) | ci-cd and QA |
| G9 unreviewed runs | Yes for the counts (C4); the standing duty is P1 | QA, orchestrator, architect |

## Process findings

**P1, major: the FLAKE-1 reopen trigger fired three times and nobody noticed, and 8 of 14 L20 and 2 of 6 L25 occurrences went unrecorded.**
- *What happened:* 16 of 22 nightly runs, and two `main` pushes, had no reader. The three triggers (48354783568, 49009638682, 49264905186) went unseen. Only the last, on a story branch, reached STATUS ("watch for recurrence"), without the trigger being named.
- *Whose job:*
  - **QA** wrote the tie and reopen rules and owns the counts. Nothing in QA's duties made a run-by-run tally a standing task.
  - The **orchestrator** dispatches agents. Agents see only what they are given, so a nightly nobody dispatches for is invisible to every agent.
  - **ci-cd** owns the nightly. The tie scans (`scan-l20`) write only to the job summary, not to the log or an artifact. So nothing in the run raised an alarm.
  - **I** review per story and see only the runs a story cites. That is a limit of my role, not a cure for it. My reviews of S7 to S13 did not check a tie ledger because none exists.
- *Failure scenario:* the HARD STOP of L20 (third occurrence in one runner's share of a run) or L25 (both attempts) could fire in a nightly and the first anyone would learn is weeks later, by chance. The QA artifact retention (expires 2027-01-08) could pass.
- *Prevention (proposed, owners):*
  1. **ci-cd:** every e2e run emits a machine-readable tie line (`TIE l20=… l25=… l26=… flake1-trigger=…`) in the job log and as a `ties.json` artifact. On a HARD STOP or reopen trigger, the step prints `::error::` so the run is visibly red. A scheduled `main` run with a trigger should fail loudly, not pass as "flaky".
  2. **QA:** one tie ledger (`docs/testing/tie-ledger.md`), with a row per occurrence, run id, runner and classification. QA's close of each story and each dispatch includes a catch-up over every run since the last ledger row. `tools/` already has the scripts, so the cost is small.
  3. **Orchestrator:** at each dispatch (and at least weekly), run the catch-up query (`gh run list`, `--event schedule`) and hand QA the unreviewed run ids. A trigger is a STATUS line within the same session.
  4. **Lead:** I add "ledger current to the latest `main` run" to my story checklist, and I treat a stale ledger as a major finding.
- *Not blamed:* QA's report is itself the corrective, found and recorded honestly.

**P2, minor: `M2-S12b.md` sign-off was conditional and the condition's result lives only in STATUS.** Same fix as C3.

**P3, nit: STATUS "occurrence 3 / 4" numbering for L25** shifted by one (C4). Orchestrator.

**Process positives.**
- Test ownership is clean: no non-QA commit under `tests/**`, `playwright.config.ts` or Jest configs in `m1-done..main`.
- Per-story APPROVE reviews exist for every M2 story.
- The branch has one docs-only commit, owned by QA, with only `docs/test-plans/M2-closeout.md` changed.
- QA states what it did not check (artifacts, the in-progress run), keeps the evidence manifest, and marks its tie recommendations as the user's call.

## What is needed for the `m2-done` tag
1. `main` e2e 49278873188 on `e1b4a95` ends green (or red with a classified, non-trigger failure). At the time of this review its two test jobs were `in_progress`. QA appends the result. The orchestrator or QA also records any new tie occurrence it contains.
2. M2-AC32 `NET01` to `NET04` pass on both runners (C1). The earliest result is the 2026-12-15 nightly. A dispatch brings it forward if the user approves.
3. QA's records: C2 (S1, S2, S3 x64), C3 (S12b), C8 (drop "not pushed"), and C4 (the tie occurrences in their home plans).
4. The orchestrator corrects STATUS (L25 numbering, the tie counts).
5. The architect updates ARCHITECTURE §9 L20, L22, L25 and L26 with the new counts and shapes. The wording changes are a text edit. The rule changes in the user decisions below wait for the user.
6. Lead round 2 (a records check, no reruns).

Not needed for the tag: G3, G8, G7 (if accepted), the P1 prevention changes, the SE and architect carry-overs, and the user's upstream filings. They stay in the follow-up lists.

## User decisions (milestone review of the standing ties)
These are not conditions of the tag, unless said. QA's recommendations are in `M2-closeout.md` §5. My view on each:

| # | Tie | QA recommends | Lead view |
|---|---|---|---|
| D1 | **L20** | Continue, extend the third-occurrence HARD STOP to x64, count every run | Agree. The x64 rate is now measured (9 in 38 runs on 26.04, at most 2 per run), so a third in one share is a real outlier. The tightening needs P1's ledger, or it can't fire. |
| D2 | **L25** | Reopen the mitigation question with the architect; keep the tie | Agree. The tie's own review line (about 1 in 10) is exceeded on arm64 (4 of 19, Wilson 8.5 to 43 %). The user also decides whether M2-AC15-02 comes under the tie (its cache-fill failures look like the same mechanism). |
| D3 | **L26** | Continue, add an L25-style HARD STOP (both attempts on one runner, or any Pi occurrence) | Agree. It is cheap, and x64 now has an occurrence. The architect also words "ending inside a run" to fit occurrence 2 (ends 52 ms after). |
| D4 | **FLAKE-1** | Reopen, QA owner, alongside M3's first story | Agree on reopening, which is the rule's own consequence (its trigger fired three times). The user decides timing. FU-F1-6 must collect 49009638682's `sw-stall.json` before 2027-01-08 whatever is decided. |
| D5 | **FLAKE-3** | Closed | Agree (0 of 20). |
| D6 | **Firefox smoke (M2-AC18)** | Non-gating, no promotion plan, and count scheduled `main` runs | Agree. The best streak is 2 on x64, and both runners are red. Running it nightly only is the user's option. |
| D7 | **G7 / CC-CHAR** | (none) | The user accepts that `@characterisation` specs (M2-AC37, L22 H-SWU-01, L25 FL1-C01) stay off CI for the tag, or orders ci-cd to add the nightly flag. |
| D8 | **G5 route** | (none) | The user approves a `network=true` dispatch on `main`, or accepts waiting for the nightly. This one does gate the tag's timing. |
| D9 | **P1 prevention** | (none) | The user confirms the duty split (ci-cd emits, QA keeps the ledger, the orchestrator feeds it). |

## Verification
| Command | Result |
|---|---|
| `sha256sum -c MANIFEST.sha256` (ci-evidence/m2-closeout) | all `OK` |
| `python3 -I tools/l20.py logs`, diffed against `out/l20.tsv` | identical, 14 rows; `cut -f4` gives push 6, sched 8 |
| `python3 -I tools/summ.py logs`, diffed against `out/summ.tsv` | identical, 122 rows; 49247671512 is `CH n=92 passed=92` on both runners |
| `awk` over `runs.tsv` for `main` runs between the cited ids | 19 (since 47693369621), 12 (since 48027924330), 22 (since 47513283579): matches the L25, L26 and Firefox denominators |
| Count of `schedule` runs in `runs.tsv` and of those cited in `docs/` (excluding the close-out) | 22 scheduled, 16 uncited |
| `gh run view 49278873188` | `e1b4a95`; `bundle` success; both `test` jobs `in_progress` |
| `gh run list --event schedule --limit 3` | latest nightly 2026-12-13 (49143302289), before the S12b merge on 2026-12-14 |
| `git diff main..HEAD --name-only`, `git log main..HEAD` | one commit; only `docs/test-plans/M2-closeout.md` |
| `ls docs/reviews`, last verdict per story | S1 to S13, SEARCH-1, DNS-1, DNS-2, FLAKE-1 to -3: APPROVE |
| `grep NOTESTEAD_CHARACTERISATION .github` | no match (confirms G7) |
| Lint, types, test layers | not re-run: docs-only branch. ci 49278873123 is green on both runners, including "Lint and type checks" (QA's log read) |
