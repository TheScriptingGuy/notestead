# Review M5-S3a, round 1

Verdict: APPROVE (conditional on CI for `12d3607`, see Verification)

## Summary

The fix is small and correct. `build-images` and `pack-mcp` now run when `plan` succeeded (`always() && needs.plan.result == 'success'`). `prepublish-gate` also requires both build results to be `success`. `publish` is untouched, so no publish gate widened. `commit-search-depth: 2500` covers the repository's history and fixes the truncated release notes. QA found and fixed its own simulator gap test-first (RED `1998ddc`, then fix `12d3607`, then VERIFY `15dc121`). The `always()` versus `!cancelled()` point is a follow-up, not a blocker.

## Code findings

1. **minor** `.github/workflows/release.yml:147,158,204`: `always()` also runs these jobs after a cancelled run, and GitHub recommends `!cancelled()`. Scenario: the user cancels a dispatched dry run, and `plan` already finished, so the build jobs still start and burn runner minutes. The jobs have read-only permissions and publish nothing, and `publish` is not affected. Fix, in a later change: use `!cancelled() && needs.plan.result == 'success'` (same result checks), and add a harness NEG row for it. This is not needed to merge.
2. **nit** `release.yml:146`: the comment is good. It could also say that `publish` deliberately has no status function, because the next editor may "fix" it for symmetry. QA's plan says so, but the workflow is where the next editor will look.
3. **nit** `version.txt`: the `simple` release type writes a root `version.txt` that nothing reads. QA raised it, and ci-cd's choice to keep it is acceptable. Put the reason in the release checklist, as QA suggested.

Gate analysis (no finding):
- `publish` (line 310) still requires push, `main`, `NOTESTEAD_RELEASES == 'on'` and `release_created == 'true'`. It has no `always()` and it keeps `environment: release`. A dispatch can never publish, and a failed or skipped job above it still skips it through the implicit `success()`. QA's `rw-fail` covers that.
- `prepublish-gate` cannot run after a failed or skipped build, because it requires both build jobs' `result == 'success'`. Those jobs have no `id-token`, `packages` or `attestations: write`.
- A push to `main` that only updates the release PR still builds nothing, because `plan` decides that (`rw-dr4`, second part).

## Process findings

1. **minor** The simulator in `tests/support/ghaExpr.ts` modelled only direct `needs`. M5-S3's `rw-dr3` therefore gave false assurance, and the user's real dispatch (run 52718516105) found the defect. This is a QA harness gap, not an implementer error. QA handled it well: a RED commit before the fix, a self-test of the status model (`hx-rs03`), the real run reproduced as 18 findings on the old file, and NEG controls for a bare `always()` and for `always() &&` on `publish`. Lesson for QA: model the full semantics of any engine the harness imitates, and check each simulator against one real run before relying on it.
2. No other findings. Commit order is correct (test, fix, verify). The `Agent:` trailers are right. The ci-cd commit touches no `tests/**`. The worklog entry is brief and accurate. Scope is minimal. The re-dispatch of a dry run on `main` after the merge, with the acceptance list in QA's plan, is the right final check.

## Verification

- `corepack yarn jest tests/unit/m5-s3`: 3 suites, 34/34 passed.
- `corepack yarn check:workflows`: OK (actionlint clean, actions pinned, permissions declared, no forbidden trigger).
- I read the job conditions in `release.yml` and QA's plan. QA's whole unit layer is 2673/2673 (257 s). I did not re-run it, because it is a heavy job.
- CI on `12d3607` was still `in_progress` when I checked: ci 52723953680, e2e 52723953701, build-images 52723953688. **This verdict is conditional on all three finishing green.** This change touches only the workflow and a config file, so I expect green. If any run is red, treat the verdict as CHANGES_REQUESTED until that is explained.
