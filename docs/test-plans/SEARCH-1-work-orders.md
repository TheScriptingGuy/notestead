# SEARCH-1 work orders

These orders implement `docs/test-plans/SEARCH-1.md`. Read its planning survey (P1 to P4), decisions D1 to D9, the AC table, the sensitivities and the harness items H1 to H5 first. All orders are for the **QA executor (Sonnet)**, except G1, G2 and WO-T (planner) and the asks A1 to A5 (architect, orchestrator). No senior-engineer or ci-cd work is indicated. AC39 is not ordered: it is defined at AC38.

The cheap, decisive evidence comes first: AC36 in Node (minutes), then AC35's recorder and two local M2-AC6 runs, then a **hard stop**. The browser campaign (AC37, hours on the Pi) starts only after the planner has checked both.

## Sequence
| # | Order | Commits | Time limit (`T`) | Gate to the next |
|---|---|---|---|---|
| 0 | WO-0 pre-flight | none | 5 min | clean state, versions recorded |
| 1 | WO-1 AC36: the Node characterisation, S-36a, S-36b | `test(integration)` | 10 min per run | I01 to I06 green; S-36a and S-36b failed as stated and reverted |
| 2 | WO-2 RED: AC35 unit (S1-35-U01 to U08) | `test(harness)` | 10 min | fails for the stated reason only |
| 3 | WO-3 GREEN: the recorder, the tally tool, M2-AC6 wired, two Pi runs, S-35a | `test(harness)`, `test(e2e)` | 10 min unit, 30 min per E2E run | unit green; M2-AC6 green twice with a timeline; S-35a as stated |
| G1 | **HARD STOP**: record part 1; planner check; orchestrator decides A4 | `docs(test-plans)` | | planner's go for WO-4 |
| 4 | WO-4 RED: AC37 harness unit (S1-37-U01, U02) and the spec | `test(harness)`, `test(e2e)` | 10 min | fails for the stated reasons only |
| 5 | WO-5 GREEN: harness, S1-37-CAL, S-37a | `test(harness)`, `test(e2e)` | 10 min unit, 60 min CAL | CAL recorded; hold proven; S-37a as stated |
| G2 | **HARD STOP**: CAL numbers to the planner; the planner writes the campaign grid and the per-variant `T` into the plan | (planner) `docs(test-plans)` | | grid committed; A1 answered |
| 6 | WO-6 campaign: HELD, NEG, BULK, BULKCTL (one run each, one at a time) | none | G2 grid: 75, 84, 100, 100 min | each run recorded; stop rules |
| 7 | WO-7 record, RU-16, strategy entry | `docs(test-plans)`, `docs(testing)` | 20 min per RU-16 command | planner writes the finding (AC38) |
| T | WO-T the CI tally (planner) | `docs(test-plans)` | | after A4 |

## Rules
Part A's rules of `docs/test-plans/M2-S7-work-orders.md` apply (trailers, commit subjects, paths, RED-first, no sleeps, no `.only`/skip/`fixme`/`waitForTimeout`, never weaken an assertion, one heavy job at a time, 1 worker, never download a browser, keep the test images). In addition, or instead:
- **Branch:** `feat/SEARCH-1-e2ee-search-index` for WO-0 to G1 (merged); `feat/SEARCH-1-ac37-browser` from WO-4 on (G2 ruling 1). Never switch, never push.
- **Trailers**, at the end of every commit message:
  ```
  Agent: qa-specialist
  Co-Authored-By: Claude Opus 5.5 (1M context) <noreply@anthropic.com>
  Claude-Session: https://claude.ai/code/session_01HDZtZf644tRb9aJyBFPmyj
  ```
  If the orchestrator's dispatch names your model, use it in `Co-Authored-By`.
- **Paths:** write only `tests/**`, `docs/testing/strategy.md` (WO-7 only) and `docs/test-plans/SEARCH-1*.md` (`## Results` and `## Findings (executor)` only). Never `package.json`, `yarn.lock`, `jest*.config.js`, `playwright.config.ts`, `.github/**`, `packages/**`, `deploy/**`, `upstream/**`, `patches/**`, ADRs, the architecture, the backlog or STATUS. **No new dependency** (plan D1): if anything seems to need one, stop.
- **Upstream is read-only.** Read `~/joplin-web-app-work/upstream-joplin` (at `v3.7.21`) and `packages/headless/node_modules/@joplin/lib` (the CLI copy); never edit either. Read CI evidence in place under `~/joplin-web-app-work/ci-evidence/`; the only things copied into the repo are WO-2's marker lines.
- **Lint before every commit:** `corepack yarn eslint --max-warnings 0 <the commit's files>` clean and `corepack yarn tsc -p tsconfig.json` clean, except, for a RED commit, **only** the missing modules or exports the RED is about. Never a stub. Keep both outputs in the order's log directory (`lint-<commit>.log`).
- **A GREEN commit never edits a RED test's assertions.** If it touches a shared harness module (`tests/stack/stack.ts`, `tests/e2e/support/fixtures.ts`, `projects.ts`, `globalSetup.ts`), it also runs `corepack yarn jest tests/unit/harness tests/integration/harness` and the M1-S8 and CI-e2e-browser-gate acceptance suites; all must pass. The plan needs none of these touched; if you find you must, say why in the record.
- **Name the test files directly** in every command (`corepack yarn jest tests/integration/search-1/searchEngineTrigger.test.ts`, `corepack yarn playwright test tests/e2e/m2-s3/search.spec.ts`). Never a bare `yarn test` or a whole-suite Playwright run, except the RU-16 commands of WO-7.
- **Sensitivity edits** are temporary and never committed: each carries a marker comment `SEARCH1-SENS-<id>`; revert with `git checkout -- <file>` and prove it with `grep -rn SEARCH1-SENS tests` printing nothing (log it). **No `git stash`.**
- **Characterisation tests assert only their controls** (data present, hold proven, attempt count), never a rate.
- **The L20 tie applies to every E2E run:** a qualifying SQLite failure is recorded and never re-run to get green; a third occurrence in one run is a HARD STOP.
- **M2-AC6 is not weakened:** its waits, timeouts, retyping and assertions stay as they are; only the recorder and the `onAttempt` callback are added. CI's `retries: 1` is untouched.
- **Run environment (every heavy command):**
  ```sh
  cd ~/Joplin-Web-App
  export NOTESTEAD_WEB_ARTIFACT=$HOME/joplin-web-app-work/ci-evidence/44916780204/extracted/web-bundle-v3.7.21
  export NOTESTEAD_KEEP_IMAGE=1
  V=test-results/verify/search-1
  run() { log=$1; shift; mkdir -p "$(dirname "$log")"; s=$(date +%s); LANG=C.UTF-8 timeout --kill-after=30 "${T:-30m}" "$@" > "$log" 2>&1; c=$?; echo "# duration $(( $(date +%s) - s )) s; exit $c" >> "$log"; return $c; }
  e2e_pre() { [ -d test-results/e2e/stack ] && mkdir -p $V/stale-stack && mv test-results/e2e/stack "$V/stale-stack/$(date +%s)"; [ -d test-results/e2e/output ] && mkdir -p $V/prev-output && mv test-results/e2e/output "$V/prev-output/$(date +%s)"; true; }
  ```
  **Every log ends with its `# duration …; exit N` line**: a log without it is not evidence. Long runs go in the background with their `T`; wait for them to exit, never poll with a sleep. Logs go under `$V/<order>/`, named in each order.
- **Time limits** are sized from measured durations: AC36's set-up measured 2.6 s (planner probe, 2.8 s with one search), so 10 min covers Jest's start on the Pi with margin; M2-AC6 measured 200 s on the Pi (`M2-S3.md`, headless cycle 36.1 s), so 30 min covers it plus the stack's start. The campaign's `T` comes from CAL (G2); a run that hits its `T` is a finding, never re-run with a larger `T` without the planner.

## WO-0 pre-flight
1. `git status` clean; `git rev-parse --abbrev-ref HEAD` is `feat/SEARCH-1-e2ee-search-index`; `git log --oneline -1` is at or after the planner's commit.
2. Record in `$V/wo0/preflight.log`: `node --version`, `podman --version`, `corepack yarn playwright --version` (1.61.1), `ls ~/.cache/ms-playwright`, `grep '"version"' packages/headless/node_modules/@joplin/lib/package.json` (3.7.1), `ls packages/headless/node_modules/sqlite3/lib/binding/` (an arm64 binding), `git -C ~/joplin-web-app-work/upstream-joplin describe --tags` (`v3.7.21`), `ls -d "$NOTESTEAD_WEB_ARTIFACT"`.
3. `podman ps -a` shows no test stack. One you did not start: **stop and report** it.

## WO-1 AC36: the Node characterisation (S1-36-I01 to I06)
A characterisation of upstream's existing code has no implementation to wait for, so there is no separate RED commit. Its "can fail" proof is S-36a and S-36b, run **before** the commit.

1. **Loader, H4:** `tests/integration/search-1/upstreamLib.ts`.
   - `const req = createRequire(join(findRepoRoot(), 'packages/headless/package.json'))`; load the modules of plan P3 through `req('@joplin/lib/…')` and `req('sqlite3')`, `req('@joplin/utils/dist/Logger')` (paths as probed; `DatabaseDriverNode` is a named export). Declare small local interfaces for what the test calls; no `any` without the eslint comment the repo uses.
   - Rebind the shim's four timer functions to the globals (D2), right after `shimInit`.
   - `withProfile()`: `mkdtemp` under `os.tmpdir()`, a new `JoplinDatabase` on `db.sqlite` in it, `Setting.reset()` first, the constants of P3, `BaseModel.setDb`, `loadKeychainServiceAndSettings([KeychainServiceDriverDummy])`, a **new** `SearchEngine` (not the singleton) with `setDb`, and the `BaseModel.dispatch` mirror (H4). Teardown closes the DB and removes the dir.
   - `drive(promise)` as H4 says. Its iteration cap (for example 20 000) fails with a message naming what it waited for.
2. **Tests,** `tests/integration/search-1/searchEngineTrigger.test.ts`: `jest.useFakeTimers({ now: new Date('2026-12-08T00:00:00Z'), doNotFake: ['setImmediate', 'nextTick', 'queueMicrotask'] })` per test, `useRealTimers` after. A spy on `shim.setTimeout` counts the calls with `interval === 10000` (the "timer count"). Each test makes its own folder and a note whose body holds a unique word.
   - **I01 defect** (story sequence): `scheduleSyncTables()` (count 1) → encrypted save (H5) → advance 10 s → the run starts → the `deleteProcessedChanges` hook (H5) does the decrypted save (H5; its dispatch goes through the mirror) → `drive` the run to the end → assert the count is still 1 and the run's handle was the only one → advance 60 s → `search(word)` is `[]` → `scheduleSyncTables()` → count 2 → advance 10 s, `drive` → `search(word)` returns the note.
   - **I02 control 1:** the decrypted save in the `ItemChange.waitForAllSaved` hook instead (before the first read). After the same run, the note is found with the count still 1.
   - **I03 control 2:** the decrypted save after `syncTables()` resolved and the handle is `null`. The count becomes 2; found 10 s later.
   - **I04 non-E2EE:** in the `deleteProcessedChanges` hook, a plain note saved as the sync does (`SOURCE_SYNC`, `isNew: true`, `encryption_applied: 0`). Assert the count is still 1 (the trigger was dropped). Write `{ variant: 'plain', foundBeforeHeal: boolean, foundAfterHeal: boolean }` to `test-results/search-1/ac36-results.json` (merge with the other tests' rows; I01 to I03 write theirs too).
   - **I05 hook shape:** wrap `ItemChange.modelSelectAll` (record calls whose SQL reads `item_changes` and their row counts), `waitForAllSaved`, `deleteProcessedChanges` and `syncTables`; in each of I01 to I04, assert per run the order of H5/the plan's I05 row. Put it in a helper the four tests call, plus one test `I05` that runs a plain run and asserts the shape alone.
   - **I06 pin guard:** as the plan's row. Its failure message: `pin changed: redo SEARCH-1.md P3 (CLI copy vs web pin) before updating this guard`.
3. **Runs** (each with `T=10m`):
   - `run $V/wo1/ac36-1.log corepack yarn jest tests/integration/search-1/searchEngineTrigger.test.ts`, then again as `ac36-2.log` (two green runs; the fake clock must make them identical; compare `ac36-results.json`).
   - **S-36a:** in the test, before I01's sequence, replace `scheduleSyncTables` on the instance with a version that, while a run is in progress, sets a `pending` flag and re-arms when the run ends (`SEARCH1-SENS-36a`). I01 must fail at the "count still 1" assertion, or at the empty search. Log `s36a.log`. Revert, grep, log.
   - **S-36b:** move I01's decrypted save from the `deleteProcessedChanges` hook to the `waitForAllSaved` hook (`SEARCH1-SENS-36b`). I01 must fail at the empty search. Log `s36b.log`. Revert, grep, log.
4. Lint as the rules say. Commit `test(integration): SEARCH-1 M2-AC36 upstream search-index trigger characterisation`.

**Stop (and report, with the log):**
- The lib does not load under Jest, or loading it needs a new dependency, a config change or an edit under `node_modules`.
- **I01 finds the note without the heal** (the defect does not reproduce in Node): **HARD STOP**. The hypothesis is refuted as stated; do not start WO-2.
- I02 or I03 fails; I05's order differs from H5 (upstream's shape is not what the plan read).
- S-36a or S-36b passes.
- The two runs differ.

## WO-2 RED: AC35 unit (S1-35-U01 to U08)
1. **Fixtures:** for each failure of P1, the marker lines only, `grep -E` with the D3 patterns from the failure's `browser-console.log` into `tests/fixtures/search-1/<run>-markers.log`. Check by reading that every kept line is a D3 marker (no `token`, no `?`, no note text). Record the grep command in the commit message body.
2. `tests/unit/harness/searchIndexTimeline.test.ts` against `reduceConsole` and `classifyTimeline` from `tests/e2e/support/searchIndexTimeline.ts`: U01 to U07 as the plan's table (the synthetic samples are built in the test from U01's fixture by shifting times, not as new fixture files). U01's expected numbers are the plan's P1 row; do not change them.
3. `tests/unit/harness/searchTimelineTally.test.ts` against `tallyTimelines(files)` from `tests/harness/tools/search-timeline-tally.ts`: U08.
4. Run `T=10m run $V/wo2/red.log corepack yarn jest tests/unit/harness/searchIndexTimeline.test.ts tests/unit/harness/searchTimelineTally.test.ts`. RED reason: the two modules do not exist. Any other failure: fix the test, not the expectation.
5. Lint (only the two missing modules may be reported). Commit `test(harness): SEARCH-1 search-index timeline and tally (RED)`.

## WO-3 GREEN: the recorder, the tally, M2-AC6 (S1-35-E01)
1. Implement H1 and the tally tool (`node tests/harness/tools/search-timeline-tally.ts <dir…>` prints a table and writes `--out <json>`; it reads `search-index-timeline.json` files under the given dirs and the runner name from the path or a `--runner` flag). Unit green: `T=10m run $V/wo3/unit.log corepack yarn jest tests/unit/harness/searchIndexTimeline.test.ts tests/unit/harness/searchTimelineTally.test.ts`. Commit `test(harness): search-index timeline and tally (SEARCH-1 M2-AC35)`.
2. H2 in `tests/e2e/support/pages/joplinWebApp.ts` (optional callback only). In `tests/e2e/m2-s3/search.spec.ts`, M2-AC6 only: stamp `query` events through `onAttempt` (label `W`) and for the NEG query (label `W+x`); wrap steps 0 to 7 in `try { … } finally { await writeSearchTimeline(…) }`, where the writer catches its own errors and annotates `search-timeline-error` (it must never throw out of the `finally`). Record the headless and web cycle annotations into the timeline. Nothing else in the spec changes.
3. Runs: `e2e_pre; T=30m run $V/wo3/ac6-1.log corepack yarn playwright test tests/e2e/m2-s3/search.spec.ts`, then `ac6-2.log`. After each, copy the test's `search-index-timeline.json` to `$V/wo3/ac6-<n>-timeline.json` and record: the verdict (P1 predicts `no-overlap` on the Pi), the gap from the previous sync's first `createLocal` to the target's, the headless cycle, and the page-to-receipt skew of D3 (from the `Start at` offsets).
4. **Upload-gate check:** run the upload gate as CI does (`node tests/harness/upload-gate.ts`, `.github/workflows/e2e.yml:349`) and log it as `$V/wo3/gate.log`; the timeline must pass it unchanged.
5. **S-35a:** make `writeSearchTimeline` throw at its start (`SEARCH1-SENS-35a`); `e2e_pre; T=30m run $V/wo3/s35a.log corepack yarn playwright test tests/e2e/m2-s3/search.spec.ts`. M2-AC6 must pass with the annotation `search-timeline-error`. Revert, grep, log.
6. Lint. Commit `test(e2e): M2-AC6 records its search-index timeline (SEARCH-1 M2-AC35)`.

**Stop:** M2-AC6 fails on the Pi (record its timeline and verdict: it would be the first Pi occurrence; do not re-run); a timeline holds anything outside the D3 whitelist; the gate rejects or redacts the timeline; any unit case changes outcome between RED and GREEN other than by the missing modules.

## G1 HARD STOP
Append `## Results` part 1 to `docs/test-plans/SEARCH-1.md`: per test ID, PASS/FAIL, command, duration (from the log's last line), log path; the two `ac36-results.json` rows; S-36a, S-36b, S-35a; the two Pi timelines' fields of WO-3 step 3. Commit `docs(test-plans): SEARCH-1 record part 1 (AC35, AC36)`. Stop and report. The planner checks; the orchestrator decides A4 (an early AC35 + AC36 merge for the CI tally).

## WO-4 RED: AC37 harness and spec
1. `tests/unit/harness/searchAttempt.test.ts` (S1-37-U01) against `classifyAttempt(record)` from `tests/e2e/support/searchAttempt.ts`: `defect` (overlap, field control listed, stale check missing a note REST holds and the note list shows, heal listed); `indexed` (stale check lists all); `invalid:early-sync` (a `Starting scheduled sync` between the upload and the arming click), `invalid:field-control`, `invalid:rest` (REST lacks the note or its word); `heal-failed`.
2. `tests/unit/harness/holdRequest.test.ts` (S1-37-U02) against `holdRequest(context, matcher)` from `tests/e2e/support/holdRequest.ts`, with a fake context and `Route` (records `continue` calls and their order against `release()`).
3. `tests/e2e/search-1/search-index-overlap.spec.ts`: five tests, titles starting with the ID and a space (`S1-37-CAL `, so `--grep "S1-37-BULK "` does not match BULKCTL): `S1-37-CAL`, `S1-37-HELD`, `S1-37-NEG`, `S1-37-BULK`, `S1-37-BULKCTL`, each tagged `@characterisation @search-1`, `test.describe.configure({ mode: 'default' })`, each with `test.setTimeout(attempts × 4 min + 10 min)`. Fixtures: `stack`, `joplinServer`, `e2eeAccount`, `headlessService`, `dataApi`, `webApp`, `webNetwork`. The attempt loop, per attempt `k` (fresh words, a fresh notebook from the headless per BULK attempt):
   1. wait for index idle (D7/H3: the last `syncTables: End` is after the last `createLocal`, decryption end, arm and heal, and no run started for 30 s; bound 120 s);
   2. HELD/NEG/CAL: install the hold for the target's content path; headless `POST /notes` (test-made body, plain words); `syncHeadlessOnce`; server copy encrypted;
   3. arming click (`createNotebook('SEARCH-1 arm <run>-<k>')`), stamp `arm`; release at the cell's offset (HELD), or after the arming run's `End` + 2 s (NEG); stamp `release`;
   4. BULK/BULKCTL: no hold; the headless creates the N notes and syncs; then `syncWebOnce`;
   5. quiescence (no `syncTables` start for 30 s, bound 120 s), the target decrypted in REST and listed in the web note list;
   6. D4's three steps; `classifyAttempt`; the AC35 timeline of the attempt.
   Attach `attempts.json` (one row per attempt: variant, cell, verdict, outcome, the D3 offsets) and `calibration.json` (CAL). Assertions: the controls only (each attempt's data preconditions; the attempt count; in CAL, the hold proof).
4. Run the unit RED and `corepack yarn tsc -p tsconfig.json`: RED reason, the two modules and the spec's imports of them only. Do **not** run the spec. Log `$V/wo4/red.log`, lint. Commits: `test(harness): SEARCH-1 attempt classification and request hold (RED)`; `test(e2e): SEARCH-1 M2-AC37 search-index overlap characterisation (RED)`.

## WO-5 GREEN: harness, S1-37-CAL, S-37a
1. Implement H3. Unit green (`T=10m`, `$V/wo5/unit.log`). Commit `test(harness): SEARCH-1 attempt classification and request hold`.
2. **CAL** (5 HELD attempts at offsets {8.0, 8.5, 9.0, 9.5, 10.0} s after the arming click, then 2 BULK attempts at N = 20 and N = 40): `e2e_pre; NOTESTEAD_CHARACTERISATION_TESTS=1 T=60m run $V/wo5/cal.log corepack yarn playwright test tests/e2e/search-1/search-index-overlap.spec.ts --grep S1-37-CAL`. Record from `calibration.json`: λ (arming click → run start − 10 s), Δ (release → target decryption start), sync start → target `createLocal`, run length, per-note download and decryption cost at N = 20 and 40, minutes per attempt per variant, and each attempt's verdict and outcome.
3. **The hold proof** (part of CAL's assertions): for every held attempt, the target's content response (both the `page` and the `sw` entries) arrives after `release`; at least one attempt's `createLocal` is after `release`.
4. **S-37a:** one CAL attempt with the hold disabled (`SEARCH1-SENS-37a`); expected `no-overlap` and `indexed`. Log `s37a.log`. Revert, grep, log.
5. Lint. Commit `test(e2e): SEARCH-1 M2-AC37 characterisation (calibration green)`.

**Stop:** the hold does not delay the response (`context.route` does not reach the worker's fetch): **HARD STOP**, report what the network recorder saw; the planner re-plans D5. Also stop on: λ > 2 s, or Δ spread > 1 s over the 5 attempts; any `heal-failed`; any `defect` with `no-overlap`; a CAL attempt over 6 min.

## G2 HARD STOP
Append CAL's numbers to `## Results` part 2 and stop. **The planner** then writes `## Campaign grid` into the plan: HELD's five offsets (centred on 10 s + λ − Δ, so the decryption starts inside the run, ± 0.2 s steps), BULK's N₀ (D6) and its five values, and each variant's `T` = ⌈1.5 × CAL's minutes per attempt × attempts⌉ + 15 min, never over 150 min. Provisional caps until then: HELD 75 min, NEG 75 min, BULK 110 min, BULKCTL 45 min. The architect's answer to A1 is needed before WO-6.

## G2 ruling (planner, 2026-12-08)
G2 is passed. The details are in `SEARCH-1.md`: "G2 planner check" under Results, `## Campaign grid`, and D5's and D7's amendments of 2026-12-08. In short:
- The calibration is accepted: the hold is proven and the defect was seen once at 10.0 s.
- D5 is amended to the press-Synchronise flow.
- The eight deviations of part 2 are ruled on (1 to 3, 7 and 8 accepted; 4 to 6 accepted with a planner change already committed in the spec).
- The grid below replaces the provisional caps.
- A1 is answered (M2-AC37 amended), so WO-6 may start.

The planner's spec changes, committed with the ruling (`tests/e2e/search-1/search-index-overlap.spec.ts`):
1. `plainBody()` guards every `POST /notes` body.
2. `decrypt-end` counts as an arming event in the quiescence rule.
3. `attempts.json` is written after every attempt.
4. `S1_37_TEST_TIMEOUT_MIN` sets Playwright's timeout.

## WO-6 campaign
One command per run, in this order, each in the background with its `T`. Start the next only after the previous one has exited and its stack is gone (`podman ps -a`; the exited `byparr` container is not a test stack). Before each run, write its env to `$V/wo6/<run>-env.log` (`env | grep -E '^(S1_37_|NOTESTEAD_)' | grep -v TOKEN`), because `run` truncates the log.
```sh
e2e_pre; NOTESTEAD_CHARACTERISATION_TESTS=1 S1_37_HELD_OFFSETS=9.6,9.8,10.0,10.2,10.4 S1_37_HELD_REPS=5 S1_37_TEST_TIMEOUT_MIN=65 T=75m  run $V/wo6/held.log    corepack yarn playwright test tests/e2e/search-1/search-index-overlap.spec.ts --grep S1-37-HELD
e2e_pre; NOTESTEAD_CHARACTERISATION_TESTS=1 S1_37_NEG_ATTEMPTS=25                                S1_37_TEST_TIMEOUT_MIN=74 T=84m  run $V/wo6/neg.log     corepack yarn playwright test tests/e2e/search-1/search-index-overlap.spec.ts --grep S1-37-NEG
e2e_pre; NOTESTEAD_CHARACTERISATION_TESTS=1 S1_37_BULK_NS=20,23,25,28,30 S1_37_BULK_REPS=5       S1_37_TEST_TIMEOUT_MIN=90 T=100m run $V/wo6/bulk.log    corepack yarn playwright test tests/e2e/search-1/search-index-overlap.spec.ts --grep "S1-37-BULK "
e2e_pre; NOTESTEAD_CHARACTERISATION_TESTS=1 S1_37_BULKCTL_ATTEMPTS=25                            S1_37_TEST_TIMEOUT_MIN=90 T=100m run $V/wo6/bulkctl.log corepack yarn playwright test tests/e2e/search-1/search-index-overlap.spec.ts --grep S1-37-BULKCTL
```
After each run:
- Copy `attempts.json` to `$V/wo6/<run>-attempts.json`. It is written after every attempt, so it also exists after a timeout.
- Keep the first `defect` attempt's trace and console, redacted, as the fixture attaches them.
- Record the run's line under Results part 3 (attempts, k/n per cell, invalid count, duration) before starting the next run.

**Stop rules (stop the campaign, record, report):**
- D7's "against the hypothesis" events, that is, any row whose `against` is not `null`:
  - a `defect` with `no-overlap` or `undetermined`;
  - any `defect` in NEG or BULKCTL;
  - any `heal-failed`.
- More than 4 `invalid` attempts in one run.
- A **masked miss**: an `invalid` attempt whose stale check listed fewer notes than it expected (`stale.listed < stale.expected`), when **any** of these holds:
  - the attempt is in NEG or BULKCTL;
  - its verdict is not `overlap`;
  - its heal did not list every note.

  Every other masked miss (HELD or BULK, `overlap`, healed) is not a stop. It is counted apart as "invalid, would-be defect", **never** added to k, and reported with the rate as an upper bound (k + masked)/(n + masked).
- A run hits its `T` or its Playwright timeout.
- The L20 tie's third occurrence; a leftover stack you did not start.
- A harness failure in an attempt (a thrown step, not an outcome): stop; do not re-run.

HELD with 0 defects is **not** a stop: run the other variants and record it (D7, A5). Never re-run an attempt, a cell or a run, and never change an env value, without the planner.

## WO-7 record, RU-16, strategy
1. **RU-16** at the head, each with `T=20m`, logs `$V/wo7/`: `corepack yarn lint`; `corepack yarn jest tests/unit/harness tests/integration/harness tests/integration/search-1`; `corepack yarn test:acceptance`.
2. `docs/testing/strategy.md`: one entry under the integration layer: "upstream characterisation tests load the pinned CLI's `@joplin/lib` (no separate dependency), rebind the shim's timers for Jest's fake timers, and carry a pin guard (SEARCH-1 D1, D2)". Commit `docs(testing): upstream characterisation through the CLI's @joplin/lib (SEARCH-1)`.
3. Append `## Results` part 3: per variant, the attempts table (cell, verdict, outcome), k/n per variant and cell, Wilson 95 % intervals, the invalid attempts and why, run durations, log paths; the RU-16 results. Add `## Findings (executor)` for anything unplanned. Commit `docs(test-plans): SEARCH-1 executor record`. Stop and report: the planner writes `## Finding` (AC38) and hands it to the architect.

## WO-T the CI tally (planner)
After A4's merge (or SEARCH-1's), for each e2e run on `main`: download `test-results-e2e-<runner>` with `~/joplin-web-app-work/tools/gh run download <run> -R TheScriptingGuy/notestead` into `~/joplin-web-app-work/ci-evidence/<run>/`, run `node tests/harness/tools/search-timeline-tally.ts ~/joplin-web-app-work/ci-evidence/<run>/… --out ~/joplin-web-app-work/ci-evidence/search-1-tally.json`, and append the table to the plan (runner × verdict × pass/fail, D8's two counts, headless-cycle lengths of overlap attempts). Any M2-AC6 failure with `no-overlap` is reported at once.

*WO-T closed 2026-12-12 (the user's O11 decision).* The final tally covers e2e runs 48027924330 to 48861242551, in `docs/test-plans/SEARCH-1.md`, "Results part 4". From then on, M2-AC6's CI attempts are classified and counted under the L26 tie (`docs/test-plans/M2-S3.md`, "L26 tie for M2-AC6"). The milestone-close review reads that count.
