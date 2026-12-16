# Test plan: CC-CHAR the `@characterisation` specs in the scheduled nightly

**Owner:** QA specialist. **Implementer:** ci-cd specialist (`.github/**`). **Branch:** `ci/CC-CHAR`.
**Input:** user decision 2026-12-16 ("the `@characterisation` specs run on the scheduled nightly"); M2 close-out r2 condition 1 (QA scopes, then ci-cd wires); the ci-cd specialist's findings 1 to 3 at `d40a8f8` (`docs/worklog/CC-CHAR.md`).

## Decisions

### D1. Scope: H-SWU-01 and FL1-C01 run in the nightly. M2-AC37 (`S1-37-*`) does not run on CI.
| Spec | What it asserts | Duration (Pi) | Timeout | Nightly |
|---|---|---|---|---|
| `H-SWU-01` (`tests/e2e/harness/sw-update.spec.ts`, M2-S5 RU-25, L22) | three user-facing invariants (the expected bundle runs, a user reload of a stuck tab commits, a worker controls the page); records `sw-switches` | 2.1 to 5 min | `longSpecTimeoutMs` (25 min) | **yes** |
| `FL1-C01` (`tests/e2e/harness/first-visit-cache.spec.ts`, FLAKE-1 F-d, L25) | controls only (30 rows recorded; a visit with both reload lines has `/` cached); records the rate | 13.5 to 16 min (959 s, 957 s) | `longSpecTimeoutMs` (25 min) | **yes** |
| `S1-37-CAL/HELD/NEG/BULK/BULKCTL` (`tests/e2e/search-1/search-index-overlap.spec.ts`, SEARCH-1 M2-AC37) | controls only (attempt count, CAL's hold proof); records the rates | 42 to 53 min each at the campaign grid (25 attempts of 1.5 to 2.6 min) | `cells.length * 4 + 10` min (38 to 90 min); CI-T-03 exemption | **no: Pi only** |

**M2-AC37 does not run on CI at all.** This narrows the user's decision of 2026-12-16, and the orchestrator tells the user. Reasons:
- **No CI budget fits a campaign.** A test and its CI retry must fit the 55-minute global timeout (CI-T-04), so no CI-run test may set more than 25 minutes (CI-T-03). The default plans need 38 (CAL) to 90 minutes. Even a single HELD attempt has a 14-minute timeout, and its first attempt includes the 30 s quiet wait and the stack's first sync.
- **A CI-sized subset would measure nothing.** The verdict is a rate. HELD gave 8 of 25 on the Pi (Wilson 95 % 17.2 to 51.6 %); one to three attempts cannot tell "reproduces" from "fixed upstream". The release offsets (8.0 to 10.4 s after the arming click) were calibrated on the Pi's 36 s headless cycle. CI's 5 to 10 s cycle needs its own calibration (CAL), which is itself a 7-attempt run.
- **A campaign can turn the nightly red for reasons outside its question.** The BULK run failed on one L20 SQLite error in a 53-minute run, with every attempt valid.
- **What stays:** M2-AC37 is signed off on arm64 (SEARCH-1, "QA sign-off"), and its finding is L26/U27. The CI signal for the same defect is M2-AC6's timeline (M2-AC35) under the L26 tie, on every CI run on both runners. That signal is already counting occurrences (`ubuntu-26.04-arm` 1 in 6).
- **If the user wants M2-AC37 on CI anyway,** it needs a separate campaign job with its own budget: its own global timeout constant, its own step and job limits, and its own CI-T checks. It also needs a CI calibration first (CAL on each runner). That is a new QA story plus ci-cd work, and is not part of CC-CHAR.

### D2. How the nightly picks them: a separate, schedule-only step `e2e-characterisation`. This differs from `d40a8f8`.
`d40a8f8` set `NOTESTEAD_CHARACTERISATION_TESTS` on the gated `e2e` step. That would add both specs (about 16 min of test time on the Pi, perhaps 8 to 12 min of wall time on CI with 2 workers) to a step that already takes 35 to 43 min of its 55-minute global timeout. A retry of FL1-C01 would then push the run past the deadline. It would also make the nightly's gated run differ from every push run, and the M2-AC6/L26, L25 and DNS tallies count the gated run.

Instead:
- the gated `e2e` step stays exactly as it is on every event;
- a new step, `id: e2e-characterisation`, runs only on `schedule` and runs `corepack yarn playwright test --grep @characterisation` with `NOTESTEAD_CHARACTERISATION_TESTS: '1'` and its own results directory (`NOTESTEAD_E2E_OUT: test-results/e2e-characterisation`);
- the step has its own budget: `timeout-minutes: 60`, the same 55-minute global timeout inside it (CI-T-02 now checks both steps), and two attempts of each 25-minute spec fit (CI-T-04);
- the job ceiling grows to cover it: F8 sums 75 + 60 + 60 + 25 + 20 = **240** minutes (was 180).

On CI the step selects exactly H-SWU-01 and FL1-C01 (CC-04).

### D3. `S1-37-*` stays Pi-only through a second tag, `@pi-campaign`, which the config excludes whenever `CI` is set.
- The five S1-37 tests carry `@characterisation @pi-campaign @search-1`.
- `playwright.config.ts` excludes `@pi-campaign` unless `NOTESTEAD_CHARACTERISATION_TESTS=1` **and** `CI` is unset. No variable a workflow can set brings them into a CI run.
- On the Pi, the SEARCH-1 commands are unchanged (`NOTESTEAD_CHARACTERISATION_TESTS=1 … --grep S1-37-HELD`).

### D4. The CI-T-03 exemption is revised, not loosened (`tests/acceptance/support/characterisationTimeouts.mts`).
The budget rule is unchanged: every timeout that a CI-run spec sets is at most `longSpecTimeoutMs`, and only an exact (file, expression) pair of a spec that CI can never select may exceed it. Two things change: what "CI can never select" is tied to, and how strictly it is checked.

| | SEARCH-1 ruling (before) | CC-CHAR D4 (now) |
|---|---|---|
| E1 | expression unchanged | unchanged |
| E2 | every test `@characterisation` | every test **`@pi-campaign`** (a `@characterisation`-only test in the file withdraws the exemption: the nightly would run it) |
| E3 | config excludes `@characterisation` without the variable (locally, with `CI`) | config excludes **`@pi-campaign`**: locally by default, with `CI`, and **with `CI` and every opt-in variable at `1`** (characterisation, network, plugin-drift, Firefox: the most a workflow can enable) |
| E4 | no `.github/` file or `package.json` script mentions `NOTESTEAD_CHARACTERISATION_TESTS`, `--grep-invert`, `grepInvert` | none of them mentions **`pi-campaign`**, `--grep-invert`, `grepInvert`, **`playwright test --config`/`-c`**, or **sets or unsets `CI`** (a YAML `CI:` key, `CI=`, `unset CI`, `env -u CI`) |

- The old E4 had to fall the day the nightly ran characterisation tests, and the nightly now does (D1).
- The new E3 is stronger than the old one: it checks the nightly's own environment.
- The new E4 also closes two bypasses the old one missed: another config file, and a run that clears `CI`.
- CI-T-03b holds a negative control for each condition, and positive controls for the nightly step, a `jest -c` script and prose that says "for CI:".
- **Note for ci-cd:** E4 matches comments too, so `e2e.yml` must not name the tag.

### D5. The characterisation step decides the nightly (no `continue-on-error`).
- H-SWU-01's assertions are user-facing invariants. A failure is a user-visible defect (a tab that does not recover, the wrong bundle, no worker), not a measurement.
- FL1-C01 asserts only its controls, so its failure means the harness is broken.
- Either one belongs in a red nightly, not a hidden one.
- The flake policy (strategy §6) applies as for any test: CI retries once, and a test that is flaky twice in a week becomes a bug.
- The rates (`sw-switches`, FL1-C01's rows) are recorded, never asserted.
- The nightly is not a merge gate, so this blocks no PR.

### D6. Watch rules for the first nightlies (QA reads them; no code)
- **FL1-C01's CI duration.** Above 12.5 min (50 % of its timeout, as for M2-AC7a) is a QA review item. Above 20 min is a hard stop: QA rules on N (30 visits) before the next nightly.
- **The `e2e-characterisation` step's wall time.** Above 40 min is a review item.
- **H-SWU-01 counts.** Its `sw-switches` counts (C, R, N, M, unknown) per runner go into M2-S5's L22 record, and FL1-C01's rows go into FLAKE-1's L25 record.

## Acceptance criteria → tests
| Criterion | Test ID(s) | Layer | Fixture | Negative control | Data-level check |
|---|---|---|---|---|---|
| CC-AC1 the nightly runs H-SWU-01 and FL1-C01, in a schedule-only `e2e-characterisation` step that decides the job; no other step enables them (D2, D5) | CC-01, CC-02, **CC-03** (`tests/acceptance/cc-char/nightly-characterisation.test.mts`, rules C1 to C7 in `tests/acceptance/support/nightlyCharacterisation.mts`) | acceptance (static, real `e2e.yml`) | inline workflows; the real `e2e.yml` | CC-02: 21 cases. Among them, `d40a8f8`'s shape is flagged twice: C7 (the gated step enables the variable) and C1 (no separate step). | parsed YAML (step `if:`, env, run, order, timeout) |
| CC-AC2 on CI the step selects exactly H-SWU-01 and FL1-C01, never an `S1-37-*` test or an exempt spec; on the Pi, all seven (D1, D3) | **CC-04** | acceptance (real `playwright test --list`) | the real config and specs | the Pi selection (CI unset) lists the five S1-37 tests, so the CI exclusion is shown to be the `CI` condition | the listed test IDs |
| CC-AC3 the characterisation step has its own budget: the global timeout ends Playwright 4 min before it does, and the job ceiling covers it (D2) | **CI-T-02** (both steps), CI-T-04; **M2-AC18-03-16** (F8 sums every Playwright step) | acceptance | real `e2e.yml`, `tests/e2e/support/timeouts.ts` | M2-AC18-03-13/14 (F8 controls); CI-T-02 names the step | numbers |
| CC-AC4 the exemption holds only for a spec CI can never select (D4) | **CI-T-03, CI-T-03a, CI-T-03b** (`tests/acceptance/ci-m2-s2/timeouts.test.mts`) | acceptance | real config, specs, `.github/`, `package.json` | CI-T-03b: 19 synthetic cases (E1 to E4) plus positive controls; sensitivity runs below | the config's `grepInvert` in three environments |
| CC-AC5 the existing rules accept the new step and nothing else: M1-S8-E02 lets exactly `--grep @characterisation` through on `e2e-characterisation` only; F2 lets that step write its own results directory | M1-S8-E02-*, M2-AC18-03-00…16, NT-03, PD-02 | acceptance | real `e2e.yml` | the existing E02 and F2 controls are unchanged for every other step | parsed YAML |

## Brief for the ci-cd specialist (replaces `d40a8f8`'s change)
In `.github/workflows/e2e.yml`, job `test`:
1. **Remove** `NOTESTEAD_CHARACTERISATION_TESTS` and its comment from the gated `e2e` step. The gated step is unchanged from before `d40a8f8`.
2. **Add** this step directly after the `e2e` step, and before `firefox-characterisation` (F4 wants Firefox after every gated Playwright step):
   ```yaml
         - name: E2E characterisation specs (nightly only)
           id: e2e-characterisation
           if: ${{ github.event_name == 'schedule' && !cancelled() && steps.setup.outcome == 'success' && steps.bundle-check.outcome == 'success' && steps.podman.outcome == 'success' && steps.browser.outcome == 'success' }}
           timeout-minutes: 60
           env:
             NOTESTEAD_WEB_ARTIFACT: ${{ runner.temp }}/web-bundle
             NOTESTEAD_NETWORK_TESTS: ${{ steps.network.outputs.enabled == 'true' && '1' || '0' }}
             NOTESTEAD_PLUGIN_DRIFT: ${{ github.event_name == 'schedule' && '1' || '0' }}
             NOTESTEAD_CHARACTERISATION_TESTS: '1'
             NOTESTEAD_E2E_OUT: test-results/e2e-characterisation
             NOTESTEAD_FIREFOX: '0'
             NOTESTEAD_FIREFOX_OFF_REASON: 'M2-AC18 Firefox is a non-gating characterisation (ADR-0007 A6)'
           run: corepack yarn playwright test --grep @characterisation
   ```
   - No `continue-on-error` (D5).
   - The `NETWORK`/`PLUGIN_DRIFT` lines are there because NT-03 and PD-02 require them on every non-Firefox Playwright step.
   - **Do not write the string `pi-campaign` anywhere under `.github/`**, comments included (E4).
3. **Job `test` `timeout-minutes: 180` → `240`** (F8: 75 + 60 + 60 + 25 + 20).
4. Optional, not checked: add the characterisation JUnit to the job summary (`test-results/e2e-characterisation/junit.xml`) if `.github/scripts/e2e-summary.ts` takes a second `--junit`.

The upload gate, `scan-l20` and the upload already cover `test-results/`. QA prototyped exactly this diff locally and then reverted it, so nothing was committed under `.github/`. With it, these pass (71 of 71): `timeouts`, `plugin-drift-tag`, `network-tag`, `nightly-characterisation`, `ac18-firefox-ci`, `ac22-e2e-workflow` and `ac8-check-workflows`. The other workflow suites (`e2e-browser-gate`, `dns-2/*`, `m1-s8/*`) passed in the first prototype run.

**After the merge:** the first scheduled nightly is the CI evidence. The orchestrator fetches its `test-results-e2e-<runner>` artifacts, and QA records the results under D6 (there is no `workflow_dispatch` path for this step by design).

## Out of scope
- M2-AC37 on CI (D1). Firefox for the characterisation specs. Running the characterisation specs on push, PR or dispatch.
- Any change to H-SWU-01's or FL1-C01's assertions.

## Disputes
(none)

## Results
### RED (QA, 2026-12-16, Pi arm64, at `551fae1` plus this change; `node_modules` symlinked from the main checkout and removed afterwards)
- `node --test --test-concurrency=1 tests/acceptance/{ci-m2-s2/timeouts,cc-char/nightly-characterisation,m1-s8/ac22-e2e-workflow,m2-s7/ac18-firefox-ci,m2-s4/network-tag,m2-s12b/plugin-drift-tag}.test.mts`: **46 of 47 pass, 73 s, exit 1**. The one failure is **CC-03**, for the right reason (`d40a8f8`'s shape). Log: `test-results/verify/cc-char/red.log`.
  ```
  C7: test step 12 (e2e) sets NOTESTEAD_CHARACTERISATION_TESTS to "${{ github.event_name == 'schedule' && '1' || '0' }}": only the e2e-characterisation step may enable it (the gated run stays the same run on every event)
  C1: test: expected exactly one step with id e2e-characterisation, found 0
  ```
- The finding-3 failures at `d40a8f8` are gone under D4: CI-T-03 and CI-T-03a pass.
- **Sensitivity** (reverted after each run):
  - removing `@pi-campaign` from one S1-37 test makes CI-T-03 and CI-T-03a fail with `E2 … 1 of 5 tests are not tagged @pi-campaign`;
  - dropping the config's `!env.CI` condition makes them fail with `E3 … does not exclude @pi-campaign with CI set and every opt-in variable at '1'`.
- **Prototype:** the brief's diff applied locally, and reverted (logs `prototype.log`, `prototype2.log` in the session scratchpad).
  - Run 1 found that the step needs the `NETWORK`/`PLUGIN_DRIFT` lines (NT-03, PD-02) and must not name the tag in a comment (E4). The brief includes both.
  - Run 2: 71 of 71 pass.
- `eslint --max-warnings 0` on the touched files, `tsc -p tests/acceptance/tsconfig.json` and `tsc -p tsconfig.json`: clean.

### First scheduled nightly (QA, 2026-12-16): D6 watch rules read
Run [49820176214](https://github.com/TheScriptingGuy/notestead/actions/runs/49820176214) (`e2e.yml`, schedule) on `1e5e566`, the CC-CHAR merge. Conclusion **success**. Logs and artifacts: `~/joplin-web-app-work/ci-evidence/49820176214/`.

| Check (STATUS, D6) | `ubuntu-26.04` (x64) | `ubuntu-26.04-arm` | Verdict |
|---|---|---|---|
| `e2e-characterisation` step green, with exactly H-SWU-01 and FL1-C01 | 2 passed; junit 2 tests, 0 failures; `not-run.json` count 0 | same | OK |
| Step wall time < 40 min | 8.1 min | 3.9 min | OK |
| FL1-C01 < 12.5 min (review) / 20 min (hard stop) | 6.0 min | 2.3 min | OK |
| H-SWU-01 duration | 2.6 min | 1.4 min | n/a |
| Gated `e2e` tallies unchanged | 98 passed (46.5 min) | 97 passed + 1 flaky (31.6 min; NET01, see M2-S12b) | OK: 98 tests per runner, the same total as the previous nightly 49672125360 (97 passed + NET04's drift failure). Wall time 46.5 / 31.6 min, against 38.9 / 42.6 min then (job-to-runner mapping not read for the old run); no trend from one run |
| Job < 240 min | 80 min | 57 min | OK |
| `sw-switches` counts (into M2-S5's L22 record) | `C 2, R 0, N 2, M 2, unknown 0` | `C 3, R 0, N 2, M 1, unknown 0` | recorded |
| FL1-C01 rows (into FLAKE-1's L25 record) | 30 visits: both lines 14, only-updated 16, neither 0, controlled 30, `/` cached 27, not cached 3 (all 3 controlled) | 30 visits: both lines 19, only-updated 11, neither 0, controlled 30, `/` cached 30 | recorded |
| `dns-timeline.json` includes the characterisation stack, not double-counted | 9 stacks, `e2e-characterisation/stack` once, 0 stalls | same, 0 stalls | OK |
| L20 scan | 0 occurrences | 0 occurrences | OK |

Firefox smoke (non-gating, outside CC-CHAR): M2-AC18-02 failed on both attempts on each runner, M2-AC18-01 passed. This is the same as the previous nightly 49672125360 (M2-AC18-02 failed on both runners, and M2-AC18-01 also failed on one), so it is not new with CC-CHAR. It stays in the non-gating Firefox characterisation (user decision 2026-12-16).

