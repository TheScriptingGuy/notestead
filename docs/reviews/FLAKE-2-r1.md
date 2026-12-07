# Review FLAKE-2, round 1

Verdict: APPROVE

FLAKE-2 is a QA-only story. It fixes the plugin-support helper race that failed M2-AC9-02 on arm64 CI with "There are unsaved changes.". The helper is split into `openPluginsSection` and `enablePluginSupportOn`, and the new wait is sound. H01 characterises the cause and N01 is a real negative control. The C02 parser keeps the query and redacts `token`. Only QA paths changed, and the RED commits come before the fixes. There are no blockers or majors. The minors below are follow-ups.

## Code findings

1. **minor** `tests/e2e/support/plugins.ts` (`enablePluginSupportOn`, the `Save changes` wait).
   - Problem: the wait is `getByRole('button', { name: 'Save changes', exact: true, disabled: true })`. It runs after `noneInstalled()`, so it can't pass before the click has dirtied the state. The comment correctly says one `setState` sets `settings` and `changedSettingKeys` together. If nothing becomes dirty, the button is already disabled and the wait passes at once. That is correct, because nothing is pending.
   - Failure scenario: no hang when nothing is dirty. The only residual risk is a pass in the instant before the 100 ms timer fires, if upstream ever disables the button before it saves. At v3.7.21 the button is disabled only while `changedSettingKeys` is empty, which is cleared by the save.
   - Fix: none. This is credit. E01 covers the "Back opens no prompt" outcome after the helper returns.

2. **minor** `tests/e2e/harness/plugin-support-save.spec.ts` (N01).
   - N01 is a real negative control. The clock is paused, so upstream's 100 ms save cannot fire. The helper then must reject on the `Save changes` wait (`/Save changes/`, 5 s). It does not rely on a sleep. If the wait were removed, `enablePluginSupportOn` would resolve and `rejects.toThrow` would fail.
   - Residual: N01 ends with `clock.resume()` after the assertion. If the assertion throws, the resume is skipped. The page is discarded per test, so this is harmless.
   - Fix: optional `try/finally`. Not required.

3. **minor** `tests/e2e/harness/plugin-support-save.spec.ts` (`hold`).
   - `pauseAt(now + 1_000)` fixes the clock in the future of the page's own time, so timers scheduled afterwards do not fire until `resume()`. The `clock.install()` before the first navigation is the debatable choice. QA recorded it as FU-F2-1 with a watch condition and a concrete experiment. That is adequate.

4. **minor** `tests/contract/support/accessRequests.ts` (`redactToken`).
   - The regex `([?&]token=)[^&#]*` is case-sensitive and does not cover a percent-encoded key such as `%74oken=`. Caddy already redacts, and the parser is described as defence in depth. The `ar-05` tests cover the first, middle and no-token cases and assert that the secret value is absent.
   - Failure scenario: a `Token=` or encoded spelling would pass through unredacted. This is unlikely, because the Data API reads only `token`, and the C02 variants carry no real token.
   - Fix (follow-up): add the `i` flag, or drop all query values from the report output if the parsed URIs are ever printed. No change is needed now.

5. **nit** `tests/contract/m2-s8/published-links.test.ts` (C02 matching).
   - It counts at least as many matching `(method, uri)` entries as there are variants with that pair, and filters by `ts >= sweepStart - 1000`. This is correct for the two-listener logging described in the comment, and it is stricter than the old substring match. The time filter relies on the container and host sharing a clock, which is true for podman on one kernel.

6. **nit** `tests/e2e/support/timeouts.ts` and `joplinWebApp.ts`.
   - `popupEventTimeoutMs = 30_000` is a pure rename with unchanged behaviour. Good.

## Process findings

1. **Test-first order: OK.**
   - `96f2a4f` (RED: H01, N01) comes before `f8ed97c` (helper fix).
   - `dc590fd` (RED: parser unit tests) comes before `4ffc978` (parser and C02).
   - The docs commits come after.

2. **Ownership: OK.**
   - All 10 commits carry `Agent: qa-specialist`.
   - The diff touches only `tests/**` and `docs/test-plans`, `docs/testing`. It touches no `packages/`, `deploy/` or ADR files.
   - `docs/test-plans/FLAKE-1.md`, `M2-S7.md` and `M2-S10.md` are QA-owned.

3. **Discipline: OK.** I found no `.only`, `.skip`, `waitForTimeout` or weakened assertions in the new and changed files.

4. **Follow-ups recorded: OK.**
   - FU-F2-1 is a QA task: watch H01/N01/E01 in the L20 scans, with a concrete experiment trigger.
   - FU-F2-2 is for the architect: update the L20 text and rate data.
   - The post-merge CI proof is stated: M2-AC9-02 at attempt 1 on both runners, plus H01/N01/E01.

5. **Worklog and evidence: minor.**
   - Evidence is under `test-results/verify/flake-2/`, which is gitignored. It is referenced from the test plan, but it is not reviewable from git.
   - Fix: none required, since this is the project's convention.
   - I did not run the e2e suite. The order forbids it, so the arm64 and x64 proof of the helper fix rests on QA's logs (`spec-x5.log`) and on the post-merge CI proof.

## Verification

- `git log` and `git diff main...HEAD --name-only` show only tests and docs paths, with the `Agent:` trailers checked.
- `grep` for `.only`, `.skip` and `waitForTimeout` in the touched specs and helpers: no hits.
- `corepack yarn jest tests/unit/harness tests/integration/harness`: 54 suites and 498 tests passed, including the six `accessRequests` unit tests.
- `corepack yarn lint`: exit 0 with no findings printed. I could not re-read the log tail separately, because the output got mixed with the grep step.
- E2E and contract suites: not run, by instruction. Their results are taken from QA's logs and are unverified by me.
