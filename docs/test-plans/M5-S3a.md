# M5-S3a test plan: the dispatched dry run builds, packs and gates

Fix story from the user's first dispatched dry run on `main`: run 52718516105 at `0e35da5`, `workflow_dispatch` with `dry_run: true`, before A6 (so `NOTESTEAD_RELEASES` was unset). The run concluded **success**, but only `release-pr-dry-run` and `plan` ran. `release-please` was skipped, as it should be for a dispatch. So were `build-images`, `pack-mcp` and `prepublish-gate`, which is the defect, and `publish`, as it should be. Job results: `~/joplin-web-app-work/spikes/M5-S3/dry-run-52718516105-jobs.json`. Log, query strings and tokens redacted: `dry-run-52718516105.log`.

**Cause.** `build-images` and `pack-mcp` have `needs: plan` and no `if:`. GitHub then evaluates `success()`, which is false when any job above them, transitively, was skipped. `plan` needs `release-please`, which a dispatch skips, so they were skipped even though `plan` itself (`always() && …`) succeeded. `prepublish-gate` followed. The push path is not affected, because release-please runs there.

**Why the M5-S3 rows passed.** QA's simulator gave each job `success()` = "every *direct* need succeeded". GitHub's rule is transitive. `rw-dr3` (the dry run packs, gates and builds) therefore passed on a workflow that does none of it. This is a QA harness defect. It is fixed here and self-tested on the real case.

## How to run
- Rows: `corepack yarn jest tests/unit/m5-s3 tests/unit/harness` (unit, static, evaluated; no network).
- Re-check of every rule on the real file with the intended fix and with wrong fixes: `node ~/joplin-web-app-work/spikes/M5-S3/s3a-fixable.mts` (QA evidence, not a row).

## Acceptance criteria → tests

| Criterion | Test IDs | Layer | Fixtures | Negative control | Data-level assertion | Owner |
|---|---|---|---|---|---|---|
| The simulator follows GitHub's job-status rules | `hx-rs03` (4 cases) | unit (harness) | synthetic job graphs | a skipped grandparent skips a job without a status function; `always() && needs.b.result == 'success'` lifts that; a failed grandparent makes `success()` false and `failure()` true; with no failure, `failure()` is false | job results `success` / `skipped` / `failure` per job | QA (done) |
| A dispatched dry run runs `plan`, `release-pr-dry-run`, `build-images`, `pack-mcp` and `prepublish-gate`, and skips `release-please` and `publish` | `rw-dr4`, `rw-dr3` | unit (static, evaluated) | release.yml under `dry_run: true` and the default inputs on `main`, and `dry_run: true` on a branch, each with `NOTESTEAD_RELEASES` on and unset (the real run was before A6) | **NEG:** `hx-rs-n48`, the fixture with release.yml's shape at `0e35da5` (no `if:` under `plan`): `rw-dr4` and `rw-dr3` fire | each named job ran / was skipped in the simulated run; `rw-dr3`: the steps that run include `yarn pack`, `npm publish --dry-run`, `check:prepublish`, `release:assets`, `release:npm-sbom`, `release:notes`, and the images.yml call runs | ci-cd |
| A push to `main` that only updates the release PR builds nothing | `rw-dr4` (second part) | unit (static, evaluated) | the release-PR-only push | **NEG:** `hx-rs-n51`, bare `always()` on `build-images` | none of `plan`, `build-images`, `pack-mcp`, `prepublish-gate` runs | ci-cd |
| The fix doesn't widen the publish gate | `rw-dr1`, `rw-gate`, `rw-npm`, `rw-dr2` (unchanged, now under the corrected model); `rw-fail` (new) | unit (static, evaluated) | the M5-S3 dry-run, never-publish and variable scenarios; for `rw-fail`, the positive push with each job above `publish` failing in turn, its outputs kept | **NEG:** `hx-rs-n49`, bare `always()` on `publish`: `rw-dr1`, `rw-dr4`, `rw-fail`. `hx-rs-n50`, `always() &&` prefixed to publish's event, variable and output gate: `rw-fail` (it publishes after a failed build). `hx-rs-n52`, `always()` on the gate without the build results, with publish trusting the gate's result: `rw-fail`. `hx-rs-n3`/`n4` recast with `always() && needs.prepublish-gate.result == 'success'` | no publishing step, environment job or release-please in any dry-run or never-publish scenario; `publish` doesn't run when any job above it failed | ci-cd |
| release-please reads every commit of the first release (found in the run's evidence, below) | `rp07` | unit (real git history) | `release-please-config.json`; `git rev-list --count <last v* tag or bootstrap-sha>..HEAD` | **NEG:** `hx-rp07` on a throwaway repository: one less than the count fails; unset with a smaller default fails; after a `v*` tag only the commits since the tag count | `commit-search-depth` ≥ the commit count (1613 at `0e35da5`; release-please's default is 500) | ci-cd (config) |

**The shape that passes** (`hx-rs00` on the fixture, and `s3a-fixable.mts` on the real file):
- `build-images` and `pack-mcp`: `if: always() && needs.plan.result == 'success'`.
- `prepublish-gate`: `if: always() && needs.plan.result == 'success' && needs.build-images.result == 'success' && needs.pack-mcp.result == 'success'`.
- `publish`: unchanged. It has no status function, so its implicit `success()` already needs every job above it to have succeeded on the push path. Don't add `always()` there.

## Re-check of every M5-S3 rule under the corrected model
`s3a-fixable.mts`, output `s3a-fixable.txt`:
- **The real file at `0e35da5`:** only `rw-dr3` (7 findings) and `rw-dr4` (18) are red. Every other rule has 0 findings: `rw-on`, `rw-perm`, `rw-env`, `rw-dr1`, `rw-dr2`, `rw-fail`, `rw-conc`, `rw-sec`, `rw-gate`, `rw-npm`, `sg`, `np`, the pipeline rows, `rw-ftag` and `rw-vfy`.
- **With the intended fix** (above) applied in memory, every rule has 0 findings.
- **Wrong fixes**, each caught:
  - bare `always()` on `publish`: `rw-dr1`, `rw-dr4`, `rw-fail`, `rw-gate`;
  - `always() &&` before publish's gate: `rw-fail`;
  - `always()` on the gate without the build results: `rw-fail`;
  - bare `always()` on the builds only: `rw-dr4`, `rw-dr3`;
  - release-please without its variable gate: `rw-gate`.
- **Note on the old NEGs.** `hx-rs-n3` (the string-input pitfall) and `hx-rs-n4` (step-level gating only) no longer fired once the model was right. In their old form GitHub skips `publish` anyway, under a skipped release-please. They now carry `always() && needs.prepublish-gate.result == 'success'`, which is the form a careless fix would take, and they fire again.

## The run's release-please evidence (R-M5-S3 Q2)
- **Good:** `release-please release-pr --dry-run` would open one PR, "chore(main): release 0.1.0-rc.1", on `release-please--branches--main`. Its notes have Features (39), Bug Fixes (10) and Performance Improvements (2). It updates 4 files: `CHANGELOG.md`, `version.txt` (new), `packages/mcp/package.json` (GenericJson, the `extra-files` entry) and `.release-please-manifest.json`. Tail: `dry-run-52718516105-tail.txt`; full log: `dry-run-52718516105.log`, lines 1174–1260.
- **`version.txt`, for ci-cd:** the `simple` release type always writes a root `version.txt` (its `version-file`, default `version.txt`). Nothing in the repository reads it; the `version.txt` matches in the tree are upstream Joplin's `.sync/version.txt`. It's harmless, but it's a new root file on every release PR. Either keep it, and the release checklist says why, or choose a release type or option that doesn't write it. A ci-cd config decision; there is no row.
- **Not good (new finding, row `rp07`): the notes are truncated.**
  - The CLI listed 52 commits, and QA's oracle (`tests/support/releaseNotesOracle.ts`, full history) lists 96 for the same config at the same commit.
  - The 44 missing ones are exactly the oldest. Every commit the CLI listed is at most 500 commits behind HEAD, and the newest missing one is 510 behind.
  - The cause is release-please's `commit-search-depth`, default 500. 1613 commits follow `bootstrap-sha`, so release-please never reads the M2 and M3 work (for example `385718ba3 fix(web): proxy waits up to 10 s…` and the `feat(headless)` gateway commits).
  - It also means the CLI run doesn't show that `a3cc6dc`, `1f842ba`, `e1910f8` and `79546b0` stay out: they are beyond 500 too. `rp02` (the oracle) still shows it.
  - **Fix (ci-cd):** set `"commit-search-depth"` at the top level of `release-please-config.json` to at least the count, with room for the commits until the first release (for example 2500). After the first release, the `v*` tag bounds the search, and `rp07` counts from there.
  - Comparison: `spikes/M5-S3/s3a-notes-compare.mts` (output `s3a-notes-compare.txt`).

## Out of scope
- Running the corrected dispatch: after the merge, the orchestrator asks the user for one more `dry_run` dispatch on `main`. Its job list must match `rw-dr4`.
- The M5-S3 round-2 rows (`rw-ftag`, `rw-vfy`, C2, `rp06`, `dc04`): already on `main` from M5-S3, unchanged here.

## RED evidence (2026-12-30, Pi arm64, on `0e35da5` plus these tests)
- **Whole unit layer (P1):** `corepack yarn jest --verbose tests/unit packages/` (integration, acceptance and fixtures ignored): 246 suites, **2673 tests, 3 failed, 2670 passed**, 265 s. Log: `~/joplin-web-app-work/spikes/M5-S3/s3a-unit-layer.log`.
- **Failing for the right reason (3):**
  - `rw-dr4`: in all six dry runs (three dispatches × `NOTESTEAD_RELEASES` on/unset), `build-images`, `pack-mcp` and `prepublish-gate` are skipped. That is 18 findings, matching run 52718516105.
  - `rw-dr3`: in the dry run, no step runs `yarn pack`, `npm publish --dry-run`, `check:prepublish`, `release:assets`, `release:npm-sbom` or `release:notes`, and the images.yml call doesn't run (7 findings).
  - `rp07`: `commit-search-depth is unset (default 500), but 1613 commits follow bootstrap-sha: release-please would miss the 1113 oldest`.
- **Pass:** every harness self-test (`hx-rs00` on the fixed fixture, `hx-rs03`, `hx-rs-n48`–`n52`, the recast `n3`/`n4`, `hx-rp07`); `rw-fail` on the real file, since publish's implicit `success()` already stops it; and every other M5-S3 row.
- **Lint and types:** `corepack yarn lint`, exit 0 (`s3a-lint.log`).

## Disputes

## Results (VERIFY, 2026-12-30, Pi arm64, head `12d3607`)
ci-cd's fix, `12d3607` `fix(release): …`, changes `.github/workflows/release.yml` (3 `if:` lines), `release-please-config.json` (`"commit-search-depth": 2500`) and its worklog. `version.txt` is kept, ci-cd's decision. `git log 1998ddc..12d3607 -- tests/` is empty: nothing in `tests/**` was changed by anyone else.

| Row | Result | Command | Duration | Evidence |
|---|---|---|---|---|
| `rw-dr4` | PASS | `corepack yarn jest --verbose tests/unit/m5-s3 tests/unit/harness` | 32 s (991/991) | `~/joplin-web-app-work/spikes/M5-S3/s3a-verify-rows.log` |
| `rw-dr3` | PASS | same | — | same |
| `rw-fail` | PASS | same | — | same |
| `rp07` | PASS (2500 ≥ 1615 commits since `bootstrap-sha` at `12d3607`) | same | — | same |
| No-publish rows under the corrected model: `rw-dr1`, `rw-gate`, `rw-npm`, `rw-env`, `rw-perm`, `rw-sec`, `rw-dr2` (control) | PASS | same | — | same |
| Every other M5-S3 row (`rw-on`, `rw-conc`, `sg01`–`05`, `np01`–`04`, `rw-ver`/pipeline, `rw-ftag`, `rw-vfy`, `rp01`–`06`, `dc01`–`04`) and every harness self-test | PASS | same | — | same |
| Re-check on the real file, with the wrong-fix controls | PASS: every rule has 0 findings on `12d3607`; each wrong fix applied on top still trips its rules | `node ~/joplin-web-app-work/spikes/M5-S3/s3a-fixable.mts` | < 5 s | `s3a-verify-fixable.txt` |
| publish's locks | PASS: in 21 scenarios publish never runs. Its own `if:` alone, with release-please's outputs forged as a created release, is false in all 21. The positive control publishes. | `node ~/joplin-web-app-work/spikes/M5-S3/s3a-publish-locks.mts` | < 5 s | `s3a-publish-locks.txt` |
| Whole unit layer (P1) | PASS: 246 suites, 2673/2673 | `corepack yarn jest --verbose tests/unit packages/` (integration, acceptance and fixtures ignored) | 257 s | `s3a-verify-unit.log` |
| Workflow lint | PASS: actionlint clean, every `uses` pinned, every job declares its permissions | `corepack yarn check:workflows` | < 1 min | `s3a-verify-workflows.log` |
| x64 and arm64 CI | in progress at sign-off: `ci` 52723953680, `e2e` 52723953701, `build-images` 52723953688 | — | — | the orchestrator reads them before the merge |

The 21 publish scenarios:
- every dispatch: `dry_run` true, false and default, on `main` and on a branch, each with the variables unset, `NOTESTEAD_RELEASES=on`, and both on (18);
- a push to `main` with `NOTESTEAD_RELEASES` unset, set to `off`, or with only `NOTESTEAD_NPM` on (3).

**The diff, read by QA.** No gate widened:
- `build-images` and `pack-mcp` use `always() && needs.plan.result == 'success'`, so they run only when `plan` ran and succeeded. `plan`'s own `if:` is unchanged: a push with a created release, or a dispatch with `dry_run`. On a push that only updates the release PR, `plan` is skipped and so are they (`rw-dr4`, second part).
- `prepublish-gate` requires `plan`, `build-images` and `pack-mcp` to have succeeded.
- `publish` is unchanged and has no status function. Its implicit `success()` needs every job above it, release-please included, to have succeeded. Its own `if:` needs a `push` to `main`, `NOTESTEAD_RELEASES == 'on'` and `release_created`. On a dispatch both locks hold independently. With the variable unset, release-please and publish's own `if:` are both false.
- `rw-fail`: on the release push, a failure of any job above publish stops it.

**Finding, minor, not blocking (ci-cd may take it or leave it).** `always()` also holds when the run is cancelled. If a run is cancelled after `plan` has succeeded, `build-images` and `pack-mcp` still start (and the gate after them), so the cancel doesn't stop the builds. GitHub recommends `!cancelled() && needs.plan.result == 'success'` for this. Publish is not affected: its implicit `success()` is false on a cancel. The rows pass either way, because the simulator has no cancel scenario. No row is added, because it's not a release-safety property.

**Acceptance for the user's re-dispatched dry run after the merge** (`workflow_dispatch` on `main`, `dry_run: true`; the orchestrator fetches the run with `gh run view <id> --json jobs`):
- **Jobs that run, each `success`:** `release-pr-dry-run`, `plan`, `build-images` (with its called jobs, named `build-images / …`, on both arches), `pack-mcp` and `prepublish-gate`.
- **Jobs that skip:** `release-please` and `publish`.
- The run concludes `success`. No job has `id-token`, `packages` or `contents: write`, and no environment approval is requested.
- **Release notes:** the `release-pr-dry-run` log's commit set equals QA's oracle at the dispatched commit. Compare by sha with `node ~/joplin-web-app-work/spikes/M5-S3/s3a-notes-compare.mts <log>`; both "only" lists must be empty.
  - At `12d3607` the oracle has **97 entries: feat 71, fix 24, perf 2**. That is the 96 of `0e35da5` plus `12d3607` itself.
  - After the merge, the count is the oracle's at the merged commit: 97 if no other releasable commit lands first. Merge commits and docs-only commits add none.
  - The PR title is still "chore(main): release 0.1.0-rc.1", with the same 4 updated files.
  - A count below the oracle's means release-please still stops early (`commit-search-depth`): a defect.

**Sign-off (QA):** M5-S3a passes on arm64. Every row passes, no gate widened, and publish can't run on a dispatch or with the variable unset. The one finding (`!cancelled()`) is minor and not blocking. Two conditions remain: the x64/arm64 CI runs above go green before the merge, and after the merge the user's re-dispatched dry run meets the acceptance list above. QA checks that run's job list and notes count when the orchestrator fetches it.
