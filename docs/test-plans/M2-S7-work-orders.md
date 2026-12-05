# M2-S7 work orders

These orders implement `docs/test-plans/M2-S7.md`. Read that plan first: Finding F1 (the effective-COEP table), decisions D1 to D9, the AC table and the harness items are the design. Part A is for the **QA executor (Sonnet)**, Part B for the **senior engineer**, Part C for the **ci-cd-specialist**, Part D for QA verify. The orchestrator dispatches each part separately.

## Sequence and owners
| # | Order | Owner | Commits | Gate to the next |
|---|---|---|---|---|
| 0 | Q1 ruling: amend M2-AC17, the limitation (L11 or new), U23 | architect | `docs(backlog)`, `docs(architecture)` | the AC text and the limitation number exist |
| 1 | WO-0 pre-flight | QA executor | none | clean state, versions recorded |
| 2 | WO-1 static and unit tests (RED): M2-AC17-05, M2-AC18-03, -04, -05, `extraWebArgs` | QA executor | `test(acceptance)`, `test(harness)` | RED logged, each for its stated reason |
| 3 | WO-2 harness specs and AC specs (RED) | QA executor | `test(e2e)` | RED logged: missing harness exports only |
| 4 | WO-3 harness GREEN (H-COI-01..05) | QA executor | `test(harness)` | unit green; `coep-probe.spec.ts` green |
| 5 | WO-4 the Chromium AC run and the sensitivity runs | QA executor | none | M2-AC17-01..04 green; S1..S5 each fail where stated |
| 6 | WO-5 Safari checklist and strategy entry | QA executor | `docs(testing)` | M2-AC18-05 green |
| 7 | WO-6 record, **HARD STOP** | QA executor | `docs(test-plans)` | planner check |
| 8 | SE-1 the COEP section in `deploy/web/README.md` | senior engineer | `docs(deploy)` + worklog | M2-AC17-05 green |
| 9 | CC-1 Firefox in `e2e.yml` | ci-cd | `ci:` + worklog | M2-AC18-03 green, M1-S8 and CI-EBG suites green |
| 10 | Q2: Firefox download on the Pi (user), then WO-7 Firefox local run | orchestrator → user; QA executor | none / `docs(test-plans)` | M2-AC18-01/02 green on arm64, or recorded PENDING-CI |
| 11 | proof push and CI evidence; VERIFY | orchestrator (push), QA | `docs(test-plans)` | every AC green on both runners |
| 12 | lead review, merge | lead, orchestrator | | |

Row 0 comes first because the README test (M2-AC17-05) names the limitation, and the spec titles quote the amended AC. If the architect picks Q1 (b), **stop the whole sequence**: the plan is re-planned.

---

# Part A: QA executor (Sonnet)

## Rules for every order
- **Branch:** `feat/M2-S7-coi-browser-matrix`. WO-0 checks it.
- **Commit trailer**, at the end of every message:
  ```
  Agent: qa-specialist
  Co-Authored-By: Claude Opus 5.5 (1M context) <noreply@anthropic.com>
  Claude-Session: https://claude.ai/code/session_01HDZtZf644tRb9aJyBFPmyj
  ```
  If the orchestrator's dispatch names your model, use it in `Co-Authored-By`.
- **Commit subjects:** `test(...)`, `chore(...)`, `docs(testing)` or `docs(test-plans)` only. Never push. Stage by path, never `git add -A`.
- **Paths:** write only `tests/**`, `playwright.config.ts`, `docs/testing/**` and `docs/test-plans/M2-S7*.md` (the RED, GREEN, `## Results` and `## Findings (executor)` sections only). Never `.github/**`, `deploy/**`, `packages/**`, `upstream/**`, ADRs, the architecture, the backlog or STATUS.
- **Test-first history:** a RED order is its own commit, before the code that makes it pass. Before the RED commit, `corepack yarn eslint --max-warnings 0 <its files>` is clean and `corepack yarn tsc -p tsconfig.json` (and `-p tests/acceptance/tsconfig.json`) reports **only** the missing modules or exports the RED is about. Never a stub.
- **A GREEN commit never edits a RED test's assertions.** If it touches a shared harness module (`tests/stack/stack.ts`, `tests/e2e/support/fixtures.ts`, `projects.ts`, `globalSetup.ts`, `playwright.config.ts`), it also runs `corepack yarn jest tests/unit/harness tests/integration/harness` and the M1-S8 and CI-e2e-browser-gate acceptance suites. All must pass.
- **Tests:** no `.only`, `.skip`, `fixme`, `waitForTimeout` or sleeps. Wait with `waitFor` (`tests/support/poll.ts`) or `expect.poll`, or a CDP event. Never weaken an assertion. **F1's table is planner-owned:** if a reading differs from it, stop (WO-4 stop conditions), do not change the expected value.
- **Never download a browser.** Firefox is Q2's (user's) decision. Never run `playwright install`.
- **No internet in tests:** the probe images are local (D2). The only external request remains upstream's connectivity check.
- **Resources:** one heavy job at a time, Playwright 1 worker, long runs in the background with a timeout. Keep the test images (`NOTESTEAD_KEEP_IMAGE=1`); the orchestrator removes them after sign-off.
- **Run environment (every heavy command):**
  ```sh
  cd ~/Joplin-Web-App
  export NOTESTEAD_WEB_ARTIFACT=$HOME/joplin-web-app-work/ci-evidence/44916780204/extracted/web-bundle-v3.7.21
  export NOTESTEAD_KEEP_IMAGE=1
  run() { log=$1; shift; mkdir -p "$(dirname "$log")"; s=$(date +%s); LANG=C.UTF-8 timeout "${T:-100m}" "$@" > "$log" 2>&1; c=$?; echo "# duration $(( $(date +%s) - s )) s; exit $c" >> "$log"; return $c; }
  e2e_pre() { [ -d test-results/e2e/stack ] && mkdir -p test-results/verify/m2-s7/stale-stack && mv test-results/e2e/stack "test-results/verify/m2-s7/stale-stack/$(date +%s)"; [ -d test-results/e2e/output ] && mkdir -p test-results/verify/m2-s7/prev-output && mv test-results/e2e/output "test-results/verify/m2-s7/prev-output/$(date +%s)"; true; }
  ```
  Logs go under `test-results/verify/m2-s7/<order>/`.

## WO-0 pre-flight
1. `git status` clean; `git rev-parse --abbrev-ref HEAD` is `feat/M2-S7-coi-browser-matrix`; `git log --oneline -1` is at or after the planner's commit.
2. Record: `node --version`, `podman --version`, `corepack yarn playwright --version` (must be 1.61.1), `ls ~/.cache/ms-playwright` (r1228 present; record whether any `firefox-*` exists), `openssl version`.
3. `podman ps -a` shows no test stack. If one is there that you did not start, **stop and report** it (strategy §8, leftover stacks).
4. `podman images` has `localhost/notestead-web:stack-test` and the headless and device images (or the run builds them; record which).

## WO-1 static and unit tests (RED)
Files (each its own `describe` with inline positive and negative samples before the real file, as `tests/acceptance/support/browserGate.mts` does):
1. `tests/acceptance/m2-s7/ac17-coep-docs.test.mts`, **M2-AC17-05**: on `deploy/web/README.md`:
   - the `COEP` table row still says `credentialless` is the default;
   - a section whose heading contains `COEP` (or "cross-origin isolation") that mentions, case-insensitively: `service worker`; `require-corp`; `credentialless`; `Cross-Origin-Resource-Policy`; the word `reload`; and the limitation id from the architect's row-0 ruling (e.g. `L11`; read it from `docs/architecture/ARCHITECTURE.md`, do not hard-code a guess).
   - RED reason: the section does not exist yet.
2. `tests/acceptance/m2-s7/ac18-firefox-ci.test.mts`, **M2-AC18-03**: rules of plan D6 as pure functions in `tests/acceptance/support/firefoxGate.mts` (parse with `jobsOf` from `browserGate.mts`; extend `GateStep` with `env` and `continueOnError` if needed, without changing existing results), applied to `e2e.yml`'s `test` job:
   - a step whose `run` matches `corepack yarn playwright install --with-deps firefox` (Firefox only), with an `id`, no `continue-on-error`, no `|| true`, after the apt-source step of CI-EBG-2 and after the Chromium step;
   - the step `browser` is still Chromium-only;
   - the E2E step (`playwright test`) has `NOTESTEAD_FIREFOX` equal to `'1'`, or an expression that yields `'0'` only together with a non-empty `NOTESTEAD_FIREFOX_OFF_REASON`; its `if:` has a top-level `&&` term `steps.<firefox id>.outcome == 'success'` (not under `||`) when the value can be `'1'`;
   - the contract step's `if:` does not reference the Firefox step;
   - no step sets `NOTESTEAD_CHROMIUM`.
   - RED reason: no Firefox step.
3. **Narrow M1-S8-E07** (`tests/acceptance/m1-s8/ac22-e2e-workflow.test.mts:260`): it checks the step whose `run` installs Chromium (`/\bplaywright\s+install\b.*\bchromium\b/`), not the first `playwright install` step, so a later Firefox step does not trip it. Its assertions on that step are unchanged. Same commit as item 2, subject `test(acceptance): narrow M1-S8-E07 to the Chromium install step (M2-S7 D6)`. It must stay green on today's `e2e.yml`.
4. `tests/acceptance/m2-s7/ac18-safari-checklist.test.mts`, **M2-AC18-05**: `docs/testing/manual/safari.md` has the headings `Prerequisites`, `Steps`, `Expected results`, `Results`, a step for each of: load, sync, unlock, open a note, external image without CORP, external image with CORP; and a results table header with `Date`, `Safari`, `OS`, `COEP`, `Result`. RED reason: the file does not exist.
5. `tests/unit/harness/browserProjects.test.ts`, **M2-AC18-04**: imports `e2eProjects` and a new `browserGate(env, firefoxExecutableExists)` from `tests/e2e/support/projects.ts` and asserts plan D5's cases (table row M2-AC18-04). RED reason: `browserGate` missing; `e2eProjects` has no Firefox project.
6. `tests/unit/harness/extraWebArgs.test.ts`, **H-COI-03**: a new pure `extraWebRunArgs(state, opts)` exported from `tests/stack/stack.ts` (the argv `upExtraWeb` passes to `podman run`) contains `-e COEP=require-corp` when `coep: 'require-corp'`, and no `COEP` at all when `coep` is omitted. RED reason: missing export.

Commits: (1) `test(acceptance): M2-AC17-05 COEP docs (RED)`; (2+3) `test(acceptance): M2-AC18-03 Firefox in e2e.yml (RED); narrow M1-S8-E07`; (4) `test(acceptance): M2-AC18-05 Safari checklist (RED)`; (5+6) `test(harness): browser gate and extra-web COEP args (RED)`.

Run and keep the logs: each new file fails, each for its RED reason above; M1-S8 suite still green.

## WO-2 harness and AC specs (RED)
1. `tests/e2e/support/coepProbe.ts` (types and the `coepTest = test.extend(...)` declaration only come in WO-3; in WO-2 the specs import names that do not exist yet).
2. `tests/e2e/harness/coep-probe.spec.ts`: **H-COI-01** and **H-COI-02** as in the plan's harness table.
3. `tests/e2e/m2-s7/coep-credentialless.spec.ts`: **M2-AC17-01** and **M2-AC17-03**. `tests/e2e/m2-s7/coep-require-corp.spec.ts`: **M2-AC17-02** and **M2-AC17-04**. Shared steps in `tests/e2e/m2-s7/support.ts` (inside `tests/e2e`, QA-owned), one function per load reading: `expectLoad(page, probe, { load: 'U'|'B'|'W'|'C', coep: 'credentialless'|'require-corp' }, expected)`. The expected values are a constant table in that file, **copied from F1's table with its row letters**, so a reviewer compares them line by line.
   - Order inside 01/02: context (worker allowed) → first document reading (U) → `openUnlockedWebApp` → OPFS check (`opfsPaths` holds a `joplin.sqlite` file) → new note typed (title with run tag; body: run tag line plus `![nocorp](https://probe.notestead.test/<token>/nocorp.png)`, the same for `corp-cross` and `corp-same`, each on its own line) → `syncWebThenHeadless` → data assertions (D4) → reload → load W readings with the note open → `restartWorkerCold` → load C readings with the note open.
   - Order inside 03/04: context with `serviceWorkers: 'block'` → `swController` is `null` → load B readings on the first document → login, unlock, OPFS, probe note, sync, data (D4) → open the note → load B image readings → reload → load B again (still no controller).
   - Each load's readings are attached as `coep-<load>.json` (headers, `crossOriginIsolated`, image results, hit counts), on success too: they are the AC's evidence.
   - Every test calls `network.allow('https://probe.notestead.test/')` on its context.
4. `tests/e2e/m2-s7/firefox-smoke.firefox.spec.ts`: **M2-AC18-01** and **M2-AC18-02** (`test.use({ e2eeSeed: { notes: 2 } })` for 02). Uses the plain `test` from `fixtures.ts`; no Chromium-only API (no CDP, no `--host-resolver-rules`).

Commit: `test(e2e): M2-S7 COEP modes and Firefox smoke (RED)`. RED reason in the log: TypeScript reports only the missing exports of `coepProbe.ts`, `fixtures.ts` (`coep`, `serviceWorkers`, `ignoreHTTPSErrors` options) and `NoteScreen.viewerExternalImages`. Do **not** run the E2E specs in WO-2 (they cannot compile).

## WO-3 harness GREEN
Implement H-COI-01 to H-COI-05 exactly as the plan's harness table and D2, D5 say:
1. `coepProbe` (worker): `openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:prime256v1 -nodes -days 1 -subj /CN=probe.notestead.test -addext subjectAltName=DNS:probe.notestead.test` into `mkdtemp`; `https.createServer` on `127.0.0.1:0`; images from `writePng` 7 × 5; `/plain.html`; per-token hit log; teardown closes the server and removes the directory. A missing `openssl` fails with that message.
2. `coepTest = test.extend` in `coepProbe.ts`: the worker fixture plus a worker-scoped `launchOptions` override that appends `--host-resolver-rules=MAP probe.notestead.test:443 127.0.0.1:<port>` to the incoming `launchOptions.args` and keeps everything else.
3. `extraWebRunArgs` + `extraWebs.start({ coep })`; `appContexts.open(url, label, { serviceWorkers, ignoreHTTPSErrors })` (defaults unchanged for every existing caller).
4. `effectiveDocumentPolicy`, `restartWorkerCold` in `tests/e2e/support/swPhase.ts` (Chromium only; it throws a clear error on another browser).
5. `NoteScreen.viewerExternalImages(prefix)` and the settle wait.
6. D5: `browserGate` and the `firefox-smoke` project in `projects.ts`; Chromium launch options moved from the top-level `use` into the two Chromium projects in `playwright.config.ts` (the result for Chromium must be identical: compare `corepack yarn playwright test --list` before and after, same count, and the globalSetup Chromium line); globalSetup prints and writes `browsers.json`, and fails per D5.

Run: WO-1's unit tests and `extraWebArgs` green; `corepack yarn jest tests/unit/harness tests/integration/harness` green; M1-S8 and CI-e2e-browser-gate acceptance suites green; then `e2e_pre; T=40m run test-results/verify/m2-s7/wo3/coep-probe.log corepack yarn playwright test tests/e2e/harness/coep-probe.spec.ts` green.

Commits: `test(harness): coepProbe fixture and swPhase helpers (H-COI-01, -02, -04)`, `test(harness): extra-web COEP and context options (H-COI-03)`, `test(harness): browser gate and firefox-smoke project (H-COI-05, M2-AC18-04)`.

## WO-4 the Chromium AC run and the sensitivity runs
1. `e2e_pre; T=60m run test-results/verify/m2-s7/wo4/ac17.log corepack yarn playwright test tests/e2e/m2-s7/coep-credentialless.spec.ts tests/e2e/m2-s7/coep-require-corp.spec.ts` (the Firefox spec is not collected: `NOTESTEAD_FIREFOX` unset). Record per test the duration and the four `coep-<load>.json` attachments.
2. Sensitivity runs S1 to S5 of the plan, one at a time, each as an uncommitted edit, reverted with `git checkout -- <file>` after; `git status` clean after each. Record the failing assertion line of each. S6 needs Firefox, so it moves to WO-7.
3. **Stop conditions (report, do not fix):**
   - any reading that differs from F1's table (header, isolation or image), even once;
   - a "blocked" image whose request never reached the probe server, or a hit log that is empty for a whole load;
   - `restartWorkerCold` never sees `stopped`;
   - a test that passes and fails on two identical runs (run the four tests a second time if anything looked uneven; flaky is a bug);
   - the run needs more than 60 minutes.

## WO-5 Safari checklist and strategy entry
1. `docs/testing/manual/safari.md`, per plan D7 and M2-AC18-05: prerequisites (an HTTPS origin, for example the user's Cloudflare hostname; `COEP` value; a test account, never real notes); steps; the expected result per step for each mode, taken from F1 (Safari: `crossOriginIsolated` true only after upstream's degrade to `require-corp`; external images render only with `CORP: cross-origin`); an empty results table.
2. `docs/testing/strategy.md`: in §4, the `coepProbe` fixture and the host-map rule (D2); in §7, the Firefox gate (D5) and the CI Firefox step (D6); in §5, "the effective policy is asserted per load (D1)".

Commit: `docs(testing): M2-S7 Safari checklist and strategy entries`. M2-AC18-05 is green after it.

## WO-6 record, HARD STOP
Append `## Results (QA executor, Pi arm64, <date>)` to `docs/test-plans/M2-S7.md`: per test ID PASS/FAIL, command, duration, log path; the RED log paths of WO-1 and WO-2; the sensitivity table with the failing line of each; the Chromium line printed by globalSetup; `browsers.json`. Mark M2-AC17-05 RED (SE), M2-AC18-03 RED (ci-cd), M2-AC18-01/02 PENDING (Q2 or CI), M2-AC18-06 MANUAL. Commit `docs(test-plans): M2-S7 executor record`. **Stop and report** to the orchestrator.

## WO-7 (after Q2 only) Firefox on the Pi
Only if the user approved the download and the orchestrator says it is done: `NOTESTEAD_FIREFOX=1`, `e2e_pre; T=40m run test-results/verify/m2-s7/wo7/firefox.log corepack yarn playwright test --project firefox-smoke`. Then sensitivity S6. If Firefox does not start for missing system libraries, **stop**: record the error, install nothing; arm64 Firefox evidence then comes from CI. Append the results; commit `docs(test-plans): M2-S7 Firefox on the Pi`.

## WO-8 (after the planner's rulings RU-3 and RU-4) two evidence attachments
1. `tests/e2e/harness/coep-probe.spec.ts` attaches `browser.version()` of the `coepTest` browser (RU-3).
2. `reloadWarm` returns the first reload's document reading, and the AC17 worker flows attach it as `coep-W-pre.json`, **not asserted** (RU-4).

Run `coep-probe.spec.ts` and the two worker specs once (WO-4 env, `e2e_pre` first). Commit `test(harness): M2-S7 W-pre and probe-browser evidence (RU-3, RU-4)`; append the counts (how many W-pre readings were from a stopped worker) to `## Results`. No assertion changes.

---

# Part B: senior engineer

## SE-1 the COEP section in `deploy/web/README.md`
- **Goal:** M2-AC17-05 green. Documentation only; no change to the Caddyfile, the entrypoint or the default (`credentialless` stays).
- **Content:** what `COEP` governs (the first load and browsers or contexts without a service worker); that upstream's service worker then decides the policy (a freshly started worker serves `require-corp`, a running one `credentialless`, whatever `COEP` says; plan F1); what that means for external images in notes (without `Cross-Origin-Resource-Policy: cross-origin` they may not show until a reload; with it they always show); when to choose `require-corp` (Safari, which has no `credentialless`); and the limitation id from the architect's ruling.
- **Commands:** `node --test --test-concurrency=1 --test-reporter=spec tests/acceptance/m2-s7/ac17-coep-docs.test.mts` (must go from RED to GREEN); `corepack yarn lint`.
- **Rules:** do not edit `tests/**`; disagreements go under `## Disputes` in the plan. Worklog `docs/worklog/M2-S7.md`. Commit `docs(deploy): COEP and the service worker (M2-AC17)` with `Agent: senior-engineer`.
- **Stop:** if the test demands wording you think is wrong, write a Dispute and stop.

### SE-1 notes from the planner (2026-12-01, after WO-6)
- The test (`tests/acceptance/m2-s7/ac17-coep-docs.test.mts`) reads the limitation id from `docs/architecture/ARCHITECTURE.md`: today **L24** (PROPOSED). Name `L24` in the section. The COEP table row must keep `credentialless` as the default.
- Words the section must contain (case-insensitive): `service worker`, `require-corp`, `credentialless`, `Cross-Origin-Resource-Policy`, `reload`, and `L24`, under a heading that contains `COEP` or "cross-origin isolation". Follow L24's wording for users (ARCHITECTURE §9) rather than restating F1's table.
- L24 waits for the user's confirmation (O8). Write the section as if confirmed; if the user rejects O8, the section is revised with the story.

---

# Part C: ci-cd-specialist

## CC-1 Firefox in `e2e.yml`
- **Goal:** M2-AC18-03 green; M1-S8 (`tests/acceptance/m1-s8/*.test.mts`) and CI-e2e-browser-gate (`tests/acceptance/ci-e2e-browser-gate/*.test.mts`) stay green.
- **Change (plan D6):** in job `test`, a step `Playwright's Firefox` (`id: firefox`), `corepack yarn playwright install --with-deps firefox`, after the apt-source step and after `browser`, no `continue-on-error`; the E2E step gets `NOTESTEAD_FIREFOX: '1'` and `&& steps.firefox.outcome == 'success'` in its `if:`; the contract step is unchanged. Optionally, the job summary prints `test-results/e2e/browsers.json`.
- **Before editing, check** that Playwright 1.61.1 ships a Firefox build for `ubuntu-26.04` x64 and arm64 (Playwright's browser download table for that version; no download from the Pi). If arm64 has none, **stop and report**: the fallback (that runner `NOTESTEAD_FIREFOX: '0'` with `NOTESTEAD_FIREFOX_OFF_REASON`) is the planner's decision.
- **Commands:** `node --test --test-concurrency=1 --test-reporter=spec 'tests/acceptance/m2-s7/ac18-firefox-ci.test.mts' 'tests/acceptance/m1-s8/*.test.mts' 'tests/acceptance/ci-e2e-browser-gate/*.test.mts'`; `actionlint` as the repo pins it.
- **Rules:** `.github/**` only; do not edit `tests/**`; worklog `docs/worklog/M2-S7-ci.md` (or a CI section of `docs/worklog/M2-S7.md`, coordinate with SE through the orchestrator). Commit `ci(e2e): install Playwright's Firefox for the M2-AC18 smoke` with `Agent: ci-cd-specialist`. Never push.

### CC-1 notes from the planner (2026-12-01, after WO-6)
- **CI-EBG reads the Chromium step only** (`tests/acceptance/support/browserGate.mts`, `5d9dd09`, ruling RU-1): the existing gate and apt rules apply to the step that installs `chromium`. The Firefox step is checked by `tests/acceptance/m2-s7/ac18-firefox-ci.test.mts` (support `tests/acceptance/support/firefoxGate.mts`): run it first and read its failing message.
- **Keep the two installs as two steps.** One step installing `chromium firefox` fails both M1-S8-E07 (the Chromium step stays Chromium-only) and M2-AC18-03.
- **The Firefox step must come after the apt-source step** (CI-EBG-2's reason applies: `--with-deps` runs apt) and after `browser`; no `continue-on-error`, no `|| true`.
- **The E2E step:** `NOTESTEAD_FIREFOX: '1'` and `&& steps.firefox.outcome == 'success'` as a top-level term of its `if:`. **The contract step:** unchanged; do not set `NOTESTEAD_FIREFOX` or `NST_SELFTEST_OUT` there (RU-2).
- If Playwright 1.61.1 has no Firefox for `ubuntu-26.04-arm`, stop and report before editing (the `'0'` plus `NOTESTEAD_FIREFOX_OFF_REASON` fallback is the planner's decision).
- Optional: print `test-results/e2e/browsers.json` in the job summary; the upload gate already uploads it under `test-results/**`.
- The proof run on the story head is the AC18 x64 and arm64 evidence; the push needs the orchestrator (and the user's approval for a branch push, as for earlier proof runs).

---

# Part E: Firefox after ADR-0007 A6 (planner, 2026-12-01)
Design: `docs/test-plans/M2-S7.md` §Firefox after ADR-0007 A6 (D6′, D10 to D14). **The Firefox specs (`tests/e2e/m2-s7/firefox-smoke.firefox.spec.ts`) do not change.** Part A's rules apply to WO-9 to WO-11.

## Sequence
| # | Order | Owner | Commits | Gate to the next |
|---|---|---|---|---|
| E1 | WO-9 RED: M2-AC18-03 rules F1 to F7, M2-AC18-05 (stock Firefox), M2-AC18-07, M2-AC18-08, the L20 exclusion | QA executor | `test(acceptance)`, `test(harness)` | each fails for its stated reason |
| E2 | WO-10 GREEN: `NOTESTEAD_E2E_OUT`, the record tool, the L20 exclusion, the checklist section | QA executor | `test(harness)`, `docs(testing)` | all green except M2-AC18-03 F2 to F6 (they wait for CC-2) |
| E3 | WO-11 record, stop | QA executor | `docs(test-plans)` | planner check |
| E4 | CC-2 the characterisation layout in `e2e.yml` | ci-cd | `ci:` + worklog | M2-AC18-03 green; M1-S8, CI-EBG, DNS-2 `dns2-g*` suites green |
| E5 | proof push (user approval) and CI evidence | orchestrator; ci-cd downloads; QA records | `docs(test-plans)` | §Proof push holds on both runners |
| E6 | VERIFY, lead review | QA, lead | | merge waits for O9 |

## WO-9 RED
1. **M2-AC18-03 rewritten** (`tests/acceptance/m2-s7/ac18-firefox-ci.test.mts`, support `tests/acceptance/support/firefoxGate.mts`). Rules, each with a passing and a failing inline sample, then applied to `e2e.yml`'s `test` job:
   - **F1** (unchanged from D6): exactly one Firefox install step: pinned Playwright, `--with-deps firefox`, Firefox only, an `id`, no `continue-on-error`, no `|| true`, after `browser` and after the apt-source step.
   - **F2** every `playwright test` step **without** `--project firefox-smoke` (the gated steps): `NOTESTEAD_FIREFOX` is the literal `'0'`; `NOTESTEAD_FIREFOX_OFF_REASON` is non-empty and contains `ADR-0007 A6`; its `if:` contains no `steps.<firefox id>.`; no `continue-on-error`; no `NOTESTEAD_E2E_OUT`.
   - **F3** exactly one step with `id: firefox-characterisation`; its `run` is `playwright test` with `--project firefox-smoke` and no other `--project`; env `NOTESTEAD_FIREFOX: '1'` and `NOTESTEAD_E2E_OUT: test-results/e2e-firefox`; `continue-on-error: true`; a `timeout-minutes`; its `if:` has the top-level `&&` terms `!cancelled()`, `steps.setup.outcome == 'success'`, `steps.bundle-check.outcome == 'success'`, `steps.podman.outcome == 'success'` and `steps.<firefox id>.outcome == 'success'`, none under `||`.
   - **F4** order: the characterisation step comes after every gated E2E step and before the upload gate step (`node tests/harness/upload-gate.ts`).
   - **F5** among the test steps (Playwright or contract), the characterisation step is the only one with `continue-on-error`.
   - **F6** a report step runs `node tests/harness/tools/firefox-characterisation.ts`, with `if: always()` (top-level), `continue-on-error: true`, after the upload gate and before the upload step; its command or env carries `steps.<firefox id>.outcome`, `steps.firefox-characterisation.outcome` and `matrix.runner`; it writes `--out test-results/e2e/firefox-characterisation.json` and appends to `$GITHUB_STEP_SUMMARY`.
   - **F7** (unchanged): the contract step does not reference the Firefox step and sets neither `NOTESTEAD_FIREFOX` nor `NST_SELFTEST_OUT`; no step sets `NOTESTEAD_CHROMIUM`.
   - Also a sample of **CC-1's layout** (`NOTESTEAD_FIREFOX: '1'` on the gated step, no characterisation step) must give F2 and F3 findings.
   - RED reason on today's `e2e.yml`: F2 (`NOTESTEAD_FIREFOX` is `'1'`), F3, F6. F1 and F7 pass.
   - M1-S8-E08 must stay green on the samples' logic: the gate is after the **last** test step, and the characterisation step is a test step (F4 puts it before the gate). Check that `playwrightSteps` in `ac22-e2e-workflow.test.mts` counts it; if E08's "last test step" would not see it, narrow nothing, report it.
2. **M2-AC18-05** (`ac18-safari-checklist.test.mts`): require the section `Stock Firefox (U24)` with the version, the sync-wizard outcome and the console line (D13). RED: the section is missing.
3. **M2-AC18-07** `tests/unit/harness/firefoxCharacterisation.test.ts`: imports `characterise(inputs)` and `markdown(record)` from `tests/harness/tools/firefox-characterisation.ts` (pure functions; the CLI wrapper reads files and env). Cases: both passed → `passed` and the flag; one failed → `failed`, its first error line, no flag; JUnit missing → `not-run` with reason; one test missing → `not-run`; install `failure` → `not-run`, reason names the install; step `skipped` → `not-run`; a skipped test → `not-run`, never `passed`; a first error line with `?token=abc` loses the query; a 2 000-character error is cut to 300; the Firefox version comes from `browsers.json` (`null` when absent). RED: module missing.
4. **M2-AC18-08** `tests/unit/harness/e2eOut.test.ts`: imports `e2ePaths(env)` from a new `tests/e2e/support/e2eOut.ts`; unset → today's paths exactly (`test-results/e2e/output`, `test-results/e2e/junit.xml`, `playwright-report`, `test-results/e2e/not-run.json`, `test-results/e2e/browsers.json`, `test-results/e2e/stack`); `test-results/e2e-firefox` → all six under it (HTML report at `test-results/e2e-firefox/playwright-report`); `/tmp/x`, `../x`, `test-results/../x` → refused with the variable's name. RED: module missing.
5. **L20 exclusion**: a case in the existing L20 scan unit tests (`tests/unit/harness/`, next to the `sens` case) that a `web-sqlite.json` under `test-results/e2e-firefox/` is not counted and the output names the exclusion. RED: it is counted today.

Commits: `test(acceptance): M2-AC18-03 rules for the Firefox characterisation (RED)`; `test(acceptance): M2-AC18-05 stock Firefox section (RED)`; `test(harness): Firefox record, E2E output dir, L20 exclusion (RED)`. Log every RED under `test-results/verify/m2-s7/wo9/`.

## WO-10 GREEN
1. `tests/e2e/support/e2eOut.ts` and its use in `playwright.config.ts`, `globalSetup.ts` (results root and `browsers.json`), `notRunReporter.ts`, the redacting reporter (its pending and complete markers in the same directory). With `NOTESTEAD_E2E_OUT` unset, `--list` and a WO-3-style comparison show the same paths as before.
2. `tests/harness/tools/firefox-characterisation.ts` (D11), CLI: `node tests/harness/tools/firefox-characterisation.ts --runner <r> --install <outcome> --step <outcome> --junit test-results/e2e-firefox/junit.xml --browsers test-results/e2e-firefox/browsers.json --out test-results/e2e/firefox-characterisation.json`, Markdown on stdout. Argument names are QA's contract with CC-2; keep them.
3. `scan-l20.ts` exclusion (D12).
4. `docs/testing/manual/safari.md` section `Stock Firefox (U24)`; `docs/testing/strategy.md` §7: the characterisation layout (D6′), D10, D12, D14.
5. **Local proof of the layout** (one heavy job at a time): `e2e_pre`, then `NOTESTEAD_FIREFOX=1 NOTESTEAD_E2E_OUT=test-results/e2e-firefox T=40m run test-results/verify/m2-s7/wo10/firefox.log corepack yarn playwright test --project firefox-smoke` (expected: the two tests fail as in WO-7); then `node tests/harness/upload-gate.ts` (exit 0; the e2e-firefox run is complete); then the tool with `--install success --step failure` (expected record `failed`, both first error lines, version 151.0); then `node tests/harness/tools/scan-l20.ts test-results` (the Firefox SQLite failures excluded and named).
6. Regression: `corepack yarn jest tests/unit/harness tests/integration/harness`; the M1-S8, CI-EBG, DNS-2 and M2-S7 acceptance suites (M2-AC18-03 F2, F3, F6 still RED until CC-2, nothing else); `corepack yarn lint`.

Commits: `test(harness): NOTESTEAD_E2E_OUT for a second Playwright run (D10)`; `test(harness): Firefox characterisation record (D11)`; `test(harness): L20 scan leaves out the Firefox characterisation (D12)`; `docs(testing): stock Firefox check and the characterisation layout`.

**Stop conditions:** the upload gate does not treat `test-results/e2e-firefox/` like `test-results/e2e/`; the Firefox run passes locally (then the record and L11 need the planner before anything else); any change needed in a Firefox spec; any Chromium path changes with the variable unset.

## WO-11 record, stop
Append `## Results, part 3 (Firefox characterisation layout)` to the plan: RED and GREEN logs, the local record JSON (paste it), the L20 output line, the regression counts. Commit `docs(test-plans): M2-S7 Firefox characterisation record`. Stop and report.

## CC-2 (ci-cd) the characterisation layout in `e2e.yml`
- **Goal:** M2-AC18-03 (F1 to F7) green; M1-S8 (`tests/acceptance/m1-s8/*.test.mts`), CI-e2e-browser-gate and DNS-2 (`tests/acceptance/dns-2/*.test.mts`) stay green; `actionlint` clean.
- **Change (D6′):**
  1. The gated E2E step: `NOTESTEAD_FIREFOX: '0'`, `NOTESTEAD_FIREFOX_OFF_REASON: 'M2-AC18 Firefox is a non-gating characterisation (ADR-0007 A6)'`; remove `&& steps.firefox.outcome == 'success'` from its `if:`.
  2. A step `Firefox characterisation (non-gating, ADR-0007 A6)`, `id: firefox-characterisation`, right after the gated E2E step: `continue-on-error: true`; `if: ${{ !cancelled() && steps.setup.outcome == 'success' && steps.bundle-check.outcome == 'success' && steps.podman.outcome == 'success' && steps.firefox.outcome == 'success' }}`; `timeout-minutes: 25`; env `NOTESTEAD_WEB_ARTIFACT` (as the E2E step), `NOTESTEAD_FIREFOX: '1'`, `NOTESTEAD_E2E_OUT: test-results/e2e-firefox`; run `corepack yarn playwright test --project firefox-smoke`.
  3. After the upload gate, before `Job summary`: a step `Firefox characterisation record (report, never blocking)`, `if: always()`, `continue-on-error: true`, run `node tests/harness/tools/firefox-characterisation.ts --runner "${{ matrix.runner }}" --install "${{ steps.firefox.outcome }}" --step "${{ steps.firefox-characterisation.outcome }}" --junit test-results/e2e-firefox/junit.xml --browsers test-results/e2e-firefox/browsers.json --out test-results/e2e/firefox-characterisation.json >> "$GITHUB_STEP_SUMMARY"`. Pass the outcomes through `env:` instead if actionlint or the repo's workflow rules prefer it; F6 accepts either.
  4. The Firefox install step and the contract step unchanged.
- **Check before editing:** the job's `timeout-minutes` leaves room for the extra step (a second stack plus two Firefox tests that each wait up to 180 s: about 15 min on x64, more on arm64). If not, report the numbers; do not cut the E2E budget.
- **Notes:** CI-EBG reads the Chromium step only (RU-1); E08 requires the upload gate after the last test step, which the characterisation step is; the record step is written after the gate like L20's, and its input (the e2e-firefox JUnit) was inspected by the gate.
- **Commands:** `node --test --test-concurrency=1 --test-reporter=spec 'tests/acceptance/m2-s7/*.test.mts' 'tests/acceptance/m1-s8/*.test.mts' 'tests/acceptance/ci-e2e-browser-gate/*.test.mts' 'tests/acceptance/dns-2/*.test.mts'`; `actionlint` as pinned.
- **Rules:** `.github/**` only; do not edit `tests/**`; worklog `docs/worklog/M2-S7.md` (CI section). Commit `ci(e2e): Firefox as a non-gating characterisation step (ADR-0007 A6)` with `Agent: ci-cd-specialist`. Never push. **Stop** if a rule of M2-AC18-03 conflicts with another workflow test: write it under `## Disputes` in the plan.

### CC-2 amendments after the planner's check (2026-12-02; RU-8 to RU-12)
- **GO.** The QA side is in (`350f46a`…`235c247`); M2-AC18-03-10 is the one RED test and it waits for this order.
- The tool's arguments are final: `--runner --install --step --junit --browsers --out` (the comment at the top of `tests/harness/tools/firefox-characterisation.ts`). F6 reads them from the step's `run` or `env`.
- The characterisation step **must** set `NOTESTEAD_WEB_ARTIFACT` like the gated step: M1-S8-E02 treats a `--project` run as a full-run step (RU-10).
- The upload gate stays **after** the characterisation step (F4 and M1-S8-E08 both check it, RU-9). The record step goes after the gate and **before the one `actions/upload-artifact` step** of the job (F6).
- Do not add `NOTESTEAD_NETWORK_TESTS` to the characterisation step (the Firefox specs have no `@network` test; the default leaves them unfiltered either way).
- The full acceptance set to run before the commit: `'tests/acceptance/m2-s7/*.test.mts' 'tests/acceptance/m1-s8/*.test.mts' 'tests/acceptance/ci-e2e-browser-gate/*.test.mts' 'tests/acceptance/dns-2/*.test.mts'`: 115 of 115 expected.

### CC-3 (ci-cd) after the ci run 46949411205 (RU-15, RU-16)
- **Change:** in `e2e.yml` job `test`, the step `firefox-characterisation` gets `NOTESTEAD_NETWORK_TESTS: ${{ steps.network.outputs.enabled == 'true' && '1' || '0' }}` (the same expression as the gated E2E step). The CC-2 amendment "do not add `NOTESTEAD_NETWORK_TESTS`" is **withdrawn** (my error). Nothing else changes.
- **Before the commit (RU-16):** `corepack yarn test:acceptance` passes in full on the Pi (320 of 320 expected, NT-03 included), plus `corepack yarn lint` and `actionlint`. Keep the log under `test-results/verify/m2-s7/cc3/`.
- Commit `ci(e2e): the Firefox characterisation step reads the network flag (M2-S4 NT-03)` with `Agent: ci-cd-specialist`. Never push.

### Before any later proof push (RU-16)
The orchestrator pushes only after a full `corepack yarn test:acceptance`, `corepack yarn lint` and `corepack yarn jest tests/unit/harness tests/integration/harness` passed on the Pi at that head, each with its log path in the dispatch report.

## Proof push: what it must show (per runner, `ubuntu-26.04` and `ubuntu-26.04-arm`, the same head SHA)
Recorded by QA with the run URL, head SHA and runner image (strategy §7); evidence under `test-results/ci/<run-id>/` and `~/joplin-web-app-work/ci-evidence/<run-id>/`.
1. **Job conclusion `success`** with the characterisation step's outcome `failure` (or `success`) and conclusion `success`: the Firefox result does not decide the job. The gated E2E step's outcome is `success`.
2. **Chromium only in the gated run:** `test-results/e2e/browsers.json` has Firefox off with the A6 reason; the gated JUnit has the Chromium tests only (60 at this head) and no `firefox-smoke` test; `not-run.json` count 0.
3. **M2-AC17-01 to -04 pass**, each with its `coep-*.json` readings equal to F1's table, and `coep-worker-phase.json` showing `stopped` then `running`. The harness spec `coep-probe.spec.ts` passes.
4. **Firefox installed and run:** the install step `success`; `test-results/e2e-firefox/` has its own `junit.xml` with exactly M2-AC18-01 and -02, `browsers.json` with Firefox on (151.0), and the stack logs.
5. **The record:** `test-results/e2e/firefox-characterisation.json` in the artifact with `result` `failed` or `passed` (never `not-run` on a run where the install succeeded), the Firefox version, both tests and their first error lines; the job summary shows the same block. If `passed` on either runner, the bold flag line is there and **the planner is told before anything else** (L11 and M2-AC18 need review).
6. **No side effects:** the upload gate `success`; the L20 line excludes the Firefox directory and names the exclusion; the DNS-2 AC4 checks of that run (`dns2-gate --mode ac4`) still read the gated run's web logs; the job time is inside its budget (record the step durations).
7. **The acceptance and unit layers** (`ci.yml`) are green at the same head, including M2-AC18-03, -04, -05, -07, -08.

The x64 Firefox result is new evidence for U24: QA records whether x64 fails the same way (`rc -1` on the first inserts) as the Pi and arm64. A difference between the runners goes to the architect.


## WO-12 (QA executor) after the proof-run check (RU-17, RU-19, RU-20)
Part A's rules apply. RED first, then GREEN only where the GREEN is QA's.
1. **F6 runner source (RU-19), RED:** in `tests/acceptance/support/firefoxGate.mts`, F6 fails when `--runner` takes its value from an env variable named `RUNNER_*` or `GITHUB_*` (resolve `"$NAME"` in the `run` against the step's `env`); inline samples: today's record step (`RUNNER_NAME`) fails, `NOTESTEAD_RUNNER: ${{ matrix.runner }}` passes, `--runner "${{ matrix.runner }}"` passes. RED reason on `e2e.yml`: `RUNNER_NAME`.
2. **F8 job timeout (RU-20), RED:** the `test` job's `timeout-minutes` ≥ sum of its contract, gated E2E and characterisation steps' `timeout-minutes` + 20, and each of those steps has one (parse the job's own `timeout-minutes` in `jobsOf`; keep existing results unchanged). Inline samples both ways. RED reason on `e2e.yml`: 150 < 180.
3. **Checklist (RU-17), docs:** `docs/testing/manual/safari.md`'s `Stock Firefox (U24)` section asks for the check on the Pi (Linux arm64, the distribution's Firefox) **and** on an x64 machine, each with its own results row; extend M2-AC18-05 to require both rows (RED, then the doc).
4. Run `corepack yarn test:acceptance` in full (RU-16): expected all pass except the two new RED cases on `e2e.yml` (F6 runner source, F8), which wait for CC-4. Lint clean.

Commits: `test(acceptance): M2-AC18-03 F6 runner source and F8 job timeout (RED)`; `test(acceptance): M2-AC18-05 stock Firefox on arm64 and x64 (RED)`; `docs(testing): stock Firefox check on arm64 and x64`. Append `## Results, part 5` (logs, counts). Stop and report.

## CC-4 (ci-cd) after WO-12 (RU-19, RU-20)
- **Changes in `e2e.yml` job `test`:** (1) the record step passes the runner label as `NOTESTEAD_RUNNER: ${{ matrix.runner }}` (`--runner "$NOTESTEAD_RUNNER"`), never `RUNNER_NAME`; (2) the job's `timeout-minutes` is at least the sum of the contract, gated E2E and characterisation steps' ceilings + 20 (today 180). No step ceiling is lowered.
- **Before the commit (RU-16):** `corepack yarn test:acceptance` 100 % green on the Pi (the two WO-12 RED cases turn green), `corepack yarn lint`, `actionlint`.
- Commit `ci(e2e): runner label in the Firefox record; job timeout covers the step ceilings` with `Agent: ci-cd-specialist`; worklog CI section. Never push. **No new proof push**: the first `main` e2e run after the merge is the evidence (RU-19).

---

# Part D: QA verify (after rows 8 to 11)
- Pi: the four AC17 specs and the harness spec (WO-4 command), the static and unit suites, and the Firefox project if Q2 was approved. A full local regression (170-minute bound, strategy §7) because this story moves the launch options and adds a project.
- CI: the proof run on the story head; per runner, the E2E JUnit, `browsers.json`, the four `coep-*.json` per AC17 test, and the Firefox results. Evidence under `test-results/ci/<run-id>/` and `~/joplin-web-app-work/ci-evidence/<run-id>/`.
- `git log --format='%h %an %s%n%b' -- tests/` after the SE and ci-cd commits: report any `tests/**` change not made by QA.
- Resolve every Dispute; append `## Results` per AC; sign off or not.
