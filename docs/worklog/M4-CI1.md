# M4-CI1 (ci-cd-specialist): shard the contract layer

## Approach
- Built to QA's seams in `docs/test-plans/M4-CI1.md` (S1, S2, W1 to W9) and ADR-0007 A7.
- `.github/contract-shards.json`: QA's two-shard split by story directory (27 and 20 files).
- `.github/scripts/contract-shards.ts`: `contractFiles`, `loadShardMap`, `shardProblems`, `shardFiles`, `expectedArtifacts`, `resultProblems`, and the `check`, `files <shard>`, `results --dir` commands.
- `e2e.yml`: new job `shard` (runner x shard), job `test` is E2E only, new job `results`.
- `e2e-summary.ts` takes repeated `--jest` and `--junit` (backward compatible), so `results` summarises one artifact each.

## Decisions
- The shard job uploads under `test-results-contract-<shard>-<runner>`, `test` under `test-results-e2e-<runner>`. Each producing job keeps its own upload gate (M1-S8-E08). `results` uploads nothing and has no gate of its own (QA I6).
- The `--runTestsByPath $(files …)` list sits in the middle of the command, before `--json`. M1-S8-E03 tokenizes the line after removing the list, and a list at the end leaves an empty token it reads as a path filter.
- `# shellcheck disable=SC2046` above the contract command: the unquoted `$(…)` is the argument list. Quoting it would break E03's list pattern.
- `results` has `needs: [bundle, shard, test]` and `if: !cancelled()`. A same-repo pull request skips `bundle`, so `shard` and `test` are skipped, and `results` would fail on missing artifacts. It skips the download and the summary when `needs.bundle.result == 'skipped'`, and its results step exits 0 early then (the early exit is inside the script, so W8's rules on the step still hold).
- Limits: shard job 120 (contract 90), E2E job 180 (60 + 60 + 25 plus about 20), results 15.

## Commands and results (arm64 Pi, light only)
- `node --test --test-concurrency=1 --test-reporter=spec tests/acceptance/m4-ci1/contract-shards.test.mts`: 11/11.
- With it: `tests/acceptance/m1-s8/ac22-e2e-workflow.test.mts` (24 together), and `dns-2/*`, `ci-e2e-browser-gate/*`, `m2-s7/ac18-firefox-ci`, `cc-char/*`, `ci-m2-s2/timeouts`, `m1-s8/ac30-ac32-check-workflows`: 87/87.
- `node .github/scripts/check-workflows.ts`: actionlint, shellcheck and the repo rules clean.
- `eslint --max-warnings 0 .github/scripts` and `tsc -p .github/scripts/tsconfig.json`: clean (the worktree has no install; the main checkout's `node_modules` was symlinked temporarily and not committed).
- The aggregator's summary loop was run on a fake download tree.
- Not run: `m1-s8/fu-s6a-1-lint-sleep-modules` (it failed here with the symlinked `node_modules`, and left `__lint_*__` fixture directories that I removed). CI's `ci.yml` is the authoritative run.

## Only a real CI run shows
- The `results` job: `download-artifact` with `pattern: test-results-*` and no `merge-multiple` (one directory per artifact), and the artifact layout it finds.
- The contract step times per shard (AC2, measurement plan in `docs/delivery/ci-step-budgets.md`).
- Four 26.04 shard runners plus two E2E runners at once: runner availability and the image build in each shard job.

## Run evidence (e2e 51701405394 on `e7b77a7`, all green; ci green)
- Contract step times: a x64 40.2 min (116 tests), a arm64 36.5 (116), b x64 38.3 (118), b arm64 41.7 (118). Jobs: 41.1, 37.3, 39.1, 54.0 min. E2E jobs: x64 37.3 (92 tests), arm64 43.1 (92). `results` 9 s. Whole workflow 54 min. Firefox failed on x64 as usual (non-gating).
- `b` on arm64 job time (54.0) is the "Playwright's Chromium" step taking 11.6 min, not the contract step. The contract step is 28 min under the 70 min trigger, so no rebalance now.
- `download-artifact` with `pattern: test-results-*` and no merge gave one directory per artifact: the run's artifacts are `test-results-contract-{a,b}-{ubuntu-26.04,ubuntu-26.04-arm}`, `test-results-e2e-{ubuntu-26.04,ubuntu-26.04-arm}` and `web-bundle-x64`; the `results` job's steps "Download every result artifact", "Run summary" and "Every expected result artifact is present and has its result" all succeeded, and that last step exits 1 on a missing or misnamed directory.
- Method: public jobs API, `curl https://api.github.com/repos/<owner>/<repo>/actions/jobs/<id>` (no token needed; `gh` was not logged in here).
