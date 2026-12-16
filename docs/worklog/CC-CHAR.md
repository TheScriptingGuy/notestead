# CC-CHAR: characterisation specs in the nightly

## ci-cd (CC-CHAR)
- Decision (user, 2026-12-16): the `@characterisation` specs (M2-AC37 S1-37-*, H-SWU-01, FL1-C01) run in the scheduled nightly only.
- Change: `.github/workflows/e2e.yml`, gated step `E2E layer, every Playwright spec`, adds `NOTESTEAD_CHARACTERISATION_TESTS: ${{ github.event_name == 'schedule' && '1' || '0' }}` (same shape as `NOTESTEAD_PLUGIN_DRIFT`). `playwright.config.ts` reads `env.NOTESTEAD_CHARACTERISATION_TESTS === '1'`, so `'0'` keeps the exclusion. The Firefox step is unchanged.
- Findings:
  1. The tests turn the nightly red on failure: the specs are not annotated non-gating. H-SWU-01 asserts three user-facing invariants; FL1-C01 and S1-37-* are documented as record-only (controls asserted only).
  2. `S1-37-CAL/HELD/NEG/BULK/BULKCTL` are a Pi campaign (25 attempts of 1.5 to 2.6 min, test timeout `cells.length*4+10` min each, capped 65 to 90 min by the campaign grid). Five such tests cannot fit the 55 min Playwright global timeout (`ciGlobalTimeoutMs`) or the 60 min step limit. The nightly E2E step needs 35 to 43 min today (runs 49143302289, 49672125360), so headroom is 17 to 25 min. Enabling the flag as is will make the nightly fail on the global timeout.
  3. The acceptance suite `tests/acceptance/ci-m2-s2/timeouts.test.mts` (CI-T-03, CI-T-03a, condition E4) fails by design when a workflow mentions the variable ("needs a CI budget, not an exemption"). QA owns that test and the exemption list.
- Needed before merge (decisions, not done here): QA revises E4/the exemption for S1-37 and gives it a CI-sized grid (fewer cells via `S1_37_*` env, or a separate `--grep` scope), or the user limits the nightly to H-SWU-01 and FL1-C01; and the e2e step budget (`timeout-minutes: 60`, global 55 min) is raised for the nightly, with the CI-T-02/04 constants moved in step.
- Evidence (symlinked node_modules, removed afterwards): `corepack yarn check:workflows` OK; `eslint --max-warnings 0 .github` clean; `node --test` on ci-m2-s2, m2-s12b, m2-s4, m1-s3, m1-s8: all pass except CI-T-03 and CI-T-03a (E4), the expected failure in finding 3.

## ci-cd (CC-CHAR round 2, per docs/test-plans/CC-CHAR.md brief)
- Supersedes the `d40a8f8` change. `.github/workflows/e2e.yml`:
  1. `NOTESTEAD_CHARACTERISATION_TESTS` and its comment removed from the gated `e2e` step (unchanged from before `d40a8f8`).
  2. New schedule-only step `e2e-characterisation` after `e2e` and before the Firefox step, exactly as specified: `playwright test --grep @characterisation`, `timeout-minutes: 60`, own results directory `test-results/e2e-characterisation`, no `continue-on-error`, NETWORK/PLUGIN_DRIFT env lines for NT-03/PD-02.
  3. Job `test` `timeout-minutes` 180 to 240 (F8: 75 + 60 + 60 + 25 + 20).
  4. The tag name for the Pi-only campaign does not appear under `.github/` (grep clean; E4).
- Optional item 4 (JUnit in the job summary) not done: not checked, left for a later story.
- Evidence (symlinked node_modules, removed afterwards): `corepack yarn check:workflows` OK; `eslint --max-warnings 0 .github` clean; `node --test --test-concurrency=1` on ci-m2-s2 (CI-T-02/03/03a/03b), cc-char (CC-01..04), m1-s8 (incl. E02), m1-s3, m2-s7 ac18-firefox-ci (F2, F8), m2-s4 network-tag (NT-03), m2-s12b plugin-drift-tag (PD-01/02), ci-e2e-browser-gate: 117/117 pass. The first nightly is the CI evidence (no dispatch path by design).
