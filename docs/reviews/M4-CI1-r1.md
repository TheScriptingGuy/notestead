# Review M4-CI1 r1: sharding the contract layer

Verdict: APPROVE

Reviewed head `6e8ceac` against `d8104a5`: the QA RED and RED2 commits, ADR-0007 A7, the ci-cd commits (`9c0552c`, `a58f0b7`, `e7b77a7`, `c7699ff`) and QA's VERIFY. I read the CI evidence recorded for e2e 51701405394 on `e7b77a7` and did not re-run it.

The workflow is correct. I found no way for the suite to look green while skipping tests, and QA's guard changes do not loosen the DNS-2 or E03 protections. There are no blockers or majors. F2 can be a follow-up (my reasoning is below).

## Code findings

### Can the suite look green while skipping tests? No, as built
- **Missing or empty results fail the run.**
  - The `results` job (`needs: [bundle, shard, test]`, `if: !cancelled()`) downloads one directory per artifact, with no `name` and no `merge-multiple`. A missing artifact is therefore a missing directory.
  - `resultProblems` expects `test-results-contract-<shard>-<runner>` for every shard and runner in the map, plus `test-results-e2e-<runner>`. It requires a `contract/jest-results.json` with `numTotalTests >= 1`, or an `e2e/junit.xml` with a `<testsuite>`. It also fails on an unexpected artifact.
  - A shard that is in the map but missing from the workflow matrix produces a missing artifact. A shard in the matrix but not in the map fails `check`. W-rows and the E03 guard pin both sides.
- **The bundle-skipped exit is narrow.** The early `exit 0` fires only when `needs.bundle.result == skipped` (a same-repo pull request, whose push run is the test run). `shard` and `test` are skipped then too, so nothing was supposed to run. A failed bundle job is not "skipped", so the download and the check run, and they fail on the missing artifacts. QA's F1 (c5a3c20) pinned this: W8 allows only that one early exit.
- **The upload gate stays in every job that produces results.** The gate step is `if: always()`. The upload needs `always() && steps.gate.outcome == 'success'`, so an unfinished or unredacted run uploads nothing and then fails the `results` check. The `results` job uploads nothing itself.
- **A partial shard cannot pass.** `--json --outputFile` is written when Jest finishes. A killed or timed-out step leaves no file, so the artifact check fails. The contract step also fails its own job.
- **Per-shard coverage.** `check` makes each contract file belong to exactly one shard, in the same pass the `files` command uses (the same `covers` function). QA's measurement shows 27 plus 20 files, 116 plus 118 tests, 234 in total, each file once.

### F2 (a failing `files` command expands to nothing): follow-up, not a merge blocker
- **What happens.** In `run: ... --runTestsByPath $(node .github/scripts/contract-shards.ts files "${{ matrix.shard }}") ...`, a failure of the command substitution does not trigger `bash -e` (the exit status is yarn's). The list expands to nothing, and `--runTestsByPath` with no paths makes Jest run every contract file. Each shard would run all 47 files.
- **Why it is not a false green.**
  - The result is more tests, not fewer. A wrong shard name or a broken map still runs everything. The 90-minute step limit would then fail the job loudly (a full serial run measured 74.6 to 79.5 minutes before the shards, so even that run would be close to the limit).
  - The `check` step runs first in the same job, with the same Node and the same map, so a broken map or script fails there.
  - QA's E03 guard runs `contract-shards.ts files` for each shard in the workflow matrix at test time (`shardFiles` asserts exit 0), so a typo in the matrix fails before merge.
- **The residual risk** is a runtime-only failure of `files` after a passing `check`, which is very unlikely. It costs time, not coverage.
- **Recommended fix (a small follow-up for ci-cd, `F-CI1-1`):** assign the list first, where `-e` applies, and test it:
  ```
  files=$(node .github/scripts/contract-shards.ts files "${{ matrix.shard }}")
  [ -n "$files" ] || { echo "::error::the shard has no files"; exit 1; }
  corepack yarn test:contract --verbose --runTestsByPath $files --json --outputFile=...
  ```
  The E03 guard's `isShardStep` regexp matches the `$(…)` form, so QA must adjust that row in the same change. If another push to this branch is needed anyway, include it. Otherwise it should not hold the merge, because a re-run costs about an hour of CI.

### Guard changes by QA: nothing loosened
- **DNS-2 (`runnerEvidence.mts`).** Each check now takes a job id (default `test`), so the shard jobs carry the same read-only evidence steps. The order rule changed from "before `contract`" to "before the first of `contract` or `e2e`". That is the right generalisation: in the shard job the first test step is `contract`, in the E2E job it is `e2e`, and the step must still be after `podman`. The read-only command checks (`checkReadOnlyStep`, the required commands) are untouched.
- **E03 (`ac22-e2e-workflow.test.mts`).**
  - Coverage of every contract file on every runner now counts a shard step through the script's own `files` output for the job's matrix shards. It still requires `--runTestsByPath`, forbids any extra path filter on a shard step, and still requires `NOTESTEAD_WEB_ARTIFACT` when a `m1-s7` file is covered.
  - The coverage check uses the same function as production, which is a weaker independent proof. The independent half is `check` (`CS-` rows) and the artifact list in the results check. Acceptable.
- I read both diffs in full, and I ran no acceptance tests myself (QA reports 11/11 for the M4-CI1 file).

### Timeouts
- The shard job is 120 minutes with a 90-minute contract step: measured 36.5 to 41.7 minutes, with a re-shard trigger at 70. The E2E job drops from 300 to 180 minutes (60 + 60 nightly + 25 = 145, plus about 20 minutes of setup). The `results` job is 15 minutes (it took 9 seconds). All are consistent with `ci-step-budgets.md`.
- A shard's job time can exceed its step time because of setup. For example the arm64 `b` job took 54.0 minutes because a Chromium apt install took 11.6 minutes that run. QA and ci-cd both note this, and it is not a contract issue.

### `ci-step-budgets.md`: accurate
- The job table, the step limits, the map and the trigger agree with the workflow. The measurements (40.2, 36.5, 38.3 and 41.7 minutes, 116 plus 118 tests, 27 plus 20 files, `results` 9 s, whole workflow 54 minutes against about 2.5 hours) match QA's plan, and the arithmetic of the 234 tests is right.

### Minors
- **m1 (minor): job names changed.** The E2E job is now `e2e (<runner>)` where it was `test (<runner>)`, and shard jobs are `contract <shard> (<runner>)`. The job id `test` is kept for the guards, but every tool that reads job names (QA's sweep scripts, the `gh` parsing in the close-out tooling, and any notes that cite `test (ubuntu-26.04)`) needs updating. QA should record the new names in the test strategy.
- **m2 (cosmetic, F3 / `F-CI1-2`): `results` prints nothing on success.** Add a line such as "6 of 6 expected result artifacts present". Agreed.
- **m3 (minor, for a later rebalance): per-runner shard times differ most on arm64** (5.2 minutes between `a` and `b`), inside the 15-minute rule. No action now.

## Process findings
- **P1 (pass), test-first.** QA's RED (`0cca1ef`, `7e8ce74`) precedes the architect's A7 ruling (`2c16e11`, merged `234cf6f`), and QA's RED2 (`e327b2d`, `f48c543`) precedes ci-cd's `9c0552c` to `a58f0b7`. The RED was revised after A7 changed the design (a separate E2E job, shard limit 90), and the revision came before the implementation.
- **P2 (pass), ownership.** No ci-cd commit touches `tests/**`. QA owned the guard changes (`runnerEvidence.mts`, the E03 and DNS-2 tests, the M4-CI1 acceptance test and its support module). The ci-cd also edited `.github/scripts/e2e-summary.ts` (allowed, it is CI tooling) so that the results step can pass repeated `--jest` and `--junit` arguments.
- **P3 (pass), worklog and docs.** The worklog and `ci-step-budgets.md` are consistent with the workflow, and AC2's measurement is recorded from a real run with job-step timings, not estimated.
- **P4 (pass), approval and security.** Actions stay pinned by commit SHA, each job has `permissions: contents: read`, nothing was published, and no secrets or settings changed. The `results` job reads only gated artifacts.
- **P5 (note), QA's findings.** F1 (fixed in VERIFY), F2 (the follow-up above) and F3 (cosmetic) are all recorded in the test plan with owners.

## Verification
- Read the diff `d8104a5...HEAD` for the workflow, `contract-shards.ts`, the shard map, `e2e-summary.ts`, the two guard files and `runnerEvidence.mts`.
- Read the A7 text, QA's plan and results, and `ci-step-budgets.md`.
- Checked which commits touch `tests/**`: none from ci-cd.
- I ran no tests, workflow or CI job. The measured values are as recorded for e2e 51701405394.
