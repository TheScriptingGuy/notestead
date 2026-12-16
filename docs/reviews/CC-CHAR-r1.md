# Review: CC-CHAR r1

Verdict: APPROVE

H-SWU-01 and FL1-C01 now run in a separate, schedule-only `e2e-characterisation` step that decides the job. The gated `e2e` step is back to its pre-`d40a8f8` shape. M2-AC37 `S1-37-*` stays Pi-only through `@pi-campaign`, which the config excludes whenever `CI` is set. The user accepted that narrowing today. The budget rule is not weakened, and the timeouts add up. I found no blocker or major finding.

## Code findings

1. **minor** `tests/harness/tools/dns-timeline.ts` (run at `.github/workflows/e2e.yml:407` over `test-results`).
   - Problem: the DNS timeline walks every stack directory under `test-results/`. On a nightly it also picks up the stacks that `e2e-characterisation` leaves, grouped under the same runner. The test plan says the tallies count the gated run only. That holds for the M2-AC6/L26 tally, which comes from the gated JUnit and `e2e-summary.ts`, but not for the DNS timeline.
   - Scenario: a nightly's DNS timeline shows extra stacks from H-SWU-01 and FL1-C01. A reader who counts stacks per run over-counts.
   - Fix: none needed in this story. QA should note it when reading the first nightly under D6, or later split the timeline by results directory. The Firefox step already behaves the same way.

2. **nit** `.github/workflows/e2e.yml:337` and following.
   - The characterisation JUnit is not in the job summary. The test plan marks this optional, and ci-cd says it was left for later. The step's result is still visible in the step status and in the uploaded `test-results/e2e-characterisation/junit.xml`.

Checks, with no findings:
- **Budget rule.** The 25-minute per-spec bound is kept. The exemption is still an exact (file, expression) pair, and only for specs CI can never select. E2 is now stricter: a `@characterisation`-only test in the exempt file withdraws the exemption. E3 now checks the nightly's own environment (CI set and every opt-in variable at `1`). E4 also closes the bypasses through another config file and through clearing `CI`.
- **Tag exclusion.** `playwright.config.ts` has `@pi-campaign` stay excluded unless the characterisation variable is `1` and `!env.CI`. GitHub Actions always sets `CI`. A workflow could only defeat this by setting or unsetting `CI`, or by passing another `--config`, and E4 forbids both. `pi-campaign` does not appear under `.github/` (grep clean).
- **Gated run.** The gated `e2e` step has no characterisation variable, so its tallies cannot change. The new step uses its own `NOTESTEAD_E2E_OUT`, has no `continue-on-error`, and runs after the gated step and before Firefox.
- **Timeouts.** The contract step is 75, the gated E2E step 60, the new step 60 and Firefox 25. That is 220, plus 20 for the rest, which gives the job's 240 (F8 passes). Each Playwright step keeps its own 55-minute global timeout. The nightly E2E step needs 35 to 43 min, so there is room for the characterisation step's two 25-minute attempts.
- **Env lines.** NT-03 and PD-02 pass, and the step sets `NETWORK`, `PLUGIN_DRIFT` and `FIREFOX=0` as required.
- **Hardening.** `check:workflows` reports actionlint clean, every `uses` pinned, permissions declared on every job, no forbidden trigger and no YAML alias. `eslint --max-warnings 0 .github` is clean.
- **Step `if`.** `!cancelled()` plus the setup, bundle-check, podman and browser outcomes means a failed gated run still lets the characterisation run. This is deliberate and fine.

## Process findings

None above nit.
- **Test ownership.** QA wrote all test and config changes (`7fe755f`). ci-cd (`bff2beb`) touched only `.github/workflows/e2e.yml` and the worklog. `d40a8f8` is superseded and labelled so in the worklog.
- **Test-first order.** QA's RED commit `7fe755f` comes before `bff2beb`. QA's RED results record CC-03 failing for the right reason (C7 and C1 on `d40a8f8`'s shape), and `bff2beb` makes it pass.
- **Worklog accuracy.** The worklog claims 117/117 and QA's plan says 71/71. My smaller re-run matches: 47/47 across timeouts, CC-01..04, ac22, ac18-firefox-ci, network-tag and plugin-drift-tag.
- **Disputes and scope.** There are no disputes. The scope narrowing (S1-37 Pi-only) is documented in the test plan D1 and accepted by the user.

## What to read in the first scheduled nightly after merge

There is no dispatch path for this step by design. Read these in each runner's `test-results-e2e-<runner>` artifact:
- **Step result.** The `e2e-characterisation` step ran, was green, and selected exactly two tests: H-SWU-01 and FL1-C01. Check `test-results/e2e-characterisation/junit.xml`. No `S1-37-*` test may appear.
- **Gated step unchanged.** The gated `e2e` step's JUnit, tallies and wall time (35 to 43 min before) are unchanged and have no characterisation tests.
- **Wall times.** The characterisation step's wall time is under 40 min (above that is a QA review item). FL1-C01 is under 12.5 min (above that is a review item) and under 20 min (above that is a hard stop).
- **Recorded rates.** H-SWU-01's `sw-switches` counts and FL1-C01's rows are recorded per runner, for M2-S5 L22 and FLAKE-1 L25.
- **Job time.** The total job time is within the 240-minute limit on both runners, with no step-timeout cancellation.
- **DNS timeline.** The extra stacks in `dns-timeline.json` (finding 1) are understood and not counted twice.
- **Flakes.** Any retry or flake in the new step is read under the flake policy (strategy §6).

## Verification

Run in `/home/wessell/joplin-web-app-work/worktrees/CC-CHAR` with `node_modules` symlinked temporarily and removed afterwards.
- `node --test --test-concurrency=1` on `ci-m2-s2/timeouts`, `cc-char/nightly-characterisation`, `m1-s8/ac22-e2e-workflow`, `m2-s7/ac18-firefox-ci`, `m2-s4/network-tag` and `m2-s12b/plugin-drift-tag`: 47 pass, 0 fail.
- `corepack yarn check:workflows`: OK.
- `npx eslint --max-warnings 0 .github`: clean.
- `git diff 551fae1..HEAD -- .github playwright.config.ts` read in full.
- `git log` agent trailers and file lists per commit checked.
- No heavy jobs, no push, no E2E.
