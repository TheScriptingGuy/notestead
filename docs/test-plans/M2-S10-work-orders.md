# M2-S10 work orders

These orders implement `docs/test-plans/M2-S10.md`. Read it first: the feasibility survey, decisions D1 to D8, the AC table, the sensitivity runs and the limitation ties are the design.
- **Part A** is for the **QA executor (Sonnet)**.
- **Part B** is for the **senior engineer**. It is needed in any case, for the deploy guide's text (D7, R1). It is docs only: no product code changes.
- **Part C** is the QA verify.

## Sequence and owners
| # | Order | Owner | Commits | Gate to the next |
|---|---|---|---|---|
| 0 | WO-0 pre-flight | QA executor | none | clean state, versions recorded, path filters checked |
| 1 | WO-1 unit RED: U01 (`startsIn`) | QA executor | `test(harness)` | RED logged: missing module only |
| 2 | WO-2 `startsIn` GREEN and the characterisation H01, then 10 runs | QA executor | `test(harness)` ×2, `docs(test-plans)` | H01 record committed; D1's stop rules checked. **Stop on (a), (b) or (c)** |
| 3 | WO-3 unit RED: U02, U03 | QA executor | `test(harness)` | RED logged: missing exports only |
| 4 | WO-4 spec RED: E01 to E03, DG-01, DG-02 | QA executor | `test(e2e)`, `test(acceptance)` | RED logged: missing harness exports (E2E); DG-01 fails on the README, DG-02 passes |
| 5 | WO-5 harness GREEN (`welcomeCopies`, `serverAdditions`, `encryptedItemProblems`, `restInventory`, page objects) | QA executor | `test(harness)` | unit green; harness suites green |
| 6 | WO-6 E2E runs (twice) and S1 to S6 | QA executor | none | E01 to E03 green twice; each S fails where stated |
| 7 | WO-7 strategy entry, record, RU-16, **HARD STOP** | QA executor | `docs(testing)`, `docs(test-plans)` | planner check |
| 8 | SE-1 the deploy guide (R1) | senior engineer | `docs(web)` + worklog | DG-01 green; `U-AC16-RB-01` still green |
| 9 | Architect: M2-AC20's line (Q1a) and, if supported, L14 (Q1b); M5-AC9 note (Q2) | architect (orchestrator dispatches) | `docs(backlog)`, `docs(architecture)` | before the merge |
| 10 | Part C verify, x64 (Q3), lead review, merge | QA, orchestrator, lead | | |

SE-1 can run as soon as WO-4 is committed (it needs DG-01 in place to turn green). The orchestrator chooses whether it goes before or after WO-6. The architect step can run as soon as WO-2's record is committed.

---

# Part A: QA executor (Sonnet)

## Rules for every order
- **Branch:** `feat/M2-S10-first-login-welcome-notes`. WO-0 checks it.
- **Commit trailer** at the end of every message:
  ```
  Agent: qa-specialist
  Co-Authored-By: Claude Opus 5.5 (1M context) <noreply@anthropic.com>
  Claude-Session: https://claude.ai/code/session_01HDZtZf644tRb9aJyBFPmyj
  ```
  If the orchestrator's dispatch names your model, use it in `Co-Authored-By`.
- **Commit subjects:** `test(...)`, `docs(testing)` or `docs(test-plans)` only. Never push. Stage by path, never `git add -A`.
- **Paths:** write only these:
  - `tests/**`;
  - `docs/testing/**`;
  - `docs/test-plans/M2-S10*.md`, and in it only the `## Characterisation (WO-2)`, `## Results` and `## Findings (executor)` sections.

  Never write `deploy/**` (that is SE-1), `packages/**`, `upstream/**`, `.github/**`, ADRs, the architecture, the backlog or STATUS. `playwright.config.ts` and `jest*.config.js` should not need a change; if one does, say why in the record.
- **Test-first history:** each RED order is its own commit, before the code that makes it pass.
  - Before a RED commit, `corepack yarn eslint --max-warnings 0 <its files>` is clean, and `corepack yarn tsc -p tsconfig.json` (and `-p tests/acceptance/tsconfig.json` for `.mts`) reports **only** the missing modules or exports the RED is about.
  - Never commit a stub.
- **A GREEN commit never edits a RED test's assertions.** A GREEN commit that touches a shared harness module (`tests/stack/stack.ts`, `tests/e2e/support/fixtures.ts`, `snapshot.ts`, `restQueries.ts`, `pages/joplinWebApp.ts`) also runs `corepack yarn jest tests/unit/harness tests/integration/harness`, and all must pass.
- **Tests:**
  - No `.only`, `.skip`, `fixme`, `waitForTimeout` or sleeps.
  - Wait with `waitFor` (`tests/support/poll.ts`) or `expect.poll`.
  - Type like a user (`typeLikeUser`, real clicks, a right-click for the notebook menu).
  - Never weaken an assertion.
  - **The AC table is planner-owned:** if your reading differs from it, stop; don't edit the table.
- **Never reach a real server.** Use only the throwaway `joplin/server` of the stack. No internet besides the standing L15 connectivity check.
- **Never download a browser.** Never run `playwright install`.
- **Resources:**
  - one heavy job at a time (E2E runs, image builds);
  - Playwright with 1 worker;
  - long runs in the background with a timeout;
  - keep the test images (`NOTESTEAD_KEEP_IMAGE=1`); the orchestrator removes them after sign-off.
- **The L20 tie applies to every E2E run.** Record a qualifying SQLite failure (its database, and whether startup failed). Never re-run to get green. A **third occurrence in one run is a HARD STOP**. For an incomplete welcome copy, see the plan's L20 tie.
- **Run environment (every heavy command):**
  ```sh
  cd ~/Joplin-Web-App
  export NOTESTEAD_WEB_ARTIFACT=$HOME/joplin-web-app-work/ci-evidence/44916780204/extracted/web-bundle-v3.7.21
  export NOTESTEAD_KEEP_IMAGE=1
  run() { log=$1; shift; mkdir -p "$(dirname "$log")"; s=$(date +%s); LANG=C.UTF-8 timeout "${T:-100m}" "$@" > "$log" 2>&1; c=$?; echo "# duration $(( $(date +%s) - s )) s; exit $c" >> "$log"; return $c; }
  e2e_pre() { [ -d test-results/e2e/stack ] && mkdir -p test-results/verify/m2-s10/stale-stack && mv test-results/e2e/stack "test-results/verify/m2-s10/stale-stack/$(date +%s)"; [ -d test-results/e2e/output ] && mkdir -p test-results/verify/m2-s10/prev-output && mv test-results/e2e/output "test-results/verify/m2-s10/prev-output/$(date +%s)"; true; }
  ```
  Logs go under `test-results/verify/m2-s10/<order>/`. If `NOTESTEAD_WEB_ARTIFACT` is missing, record what you used instead (as in M2-S7 WO-0).

## WO-0 pre-flight
1. `git status` is clean, the branch is `feat/M2-S10-first-login-welcome-notes`, and `git log --oneline -1` is at or after the planner's commit.
2. Record `node --version`, `podman --version`, `corepack yarn playwright --version` (1.61.1) and `ls ~/.cache/ms-playwright` (chromium-1228).
3. `podman ps -a` shows no test stack. If there is one you did not start, **stop and report** it.
4. `podman images`: record whether `localhost/notestead-web:stack-test`, the headless image and the device image exist.
5. **Path filters.** Read `tests/acceptance/m1-s8/ac22-e2e-workflow.test.mts`, `.github/workflows/e2e.yml` and `ci.yml`. Record whether these are matched on both runners:
   - a new `tests/e2e/m2-s10/*.spec.ts`;
   - a new `tests/e2e/harness/*.spec.ts`;
   - a new `tests/acceptance/m2-s10/*.test.mts`.

   If any is not, **stop and report** (it is a ci-cd step, not yours).
6. **The Playwright locale.** Read `playwright.config.ts` and `tests/e2e/support/projects.ts`, and record the `locale` of the `chromium` project (or "default"). This is for D3.

## WO-1 unit RED: U01
`tests/unit/harness/welcomeStarts.test.ts` tests `startsIn(lines: string[]): Start[]` from `tests/e2e/support/welcome.ts`, where `Start = { t: number; welcome: 'built' | 'skipped' | 'interrupted' | 'none'; welcomeMs?: number; reloads: { t: number; kind: 'updated' | 'not-controlling' }[] }`, plus `reloadsBeforeFirstStart` on the result if you prefer a wrapper; say which in the record.
- **Fixtures:** lines in the format of `AppContext.console`, for example `2026-11-23T16:03:21.088Z [info] 17:03:21: Starting application net.cozic.joplin-mobile vundefined (prod)`. Copy the shapes from `test-results/verify/m2-s5/diag/swu-default-output/…/browser-console-swu.log`, and redact nothing that isn't there.
- **Cases** (plan, U01 row):
  1. one start that built (`took [[ 1.25s ]]`);
  2. one start that skipped (`took 1.25ms`);
  3. two starts with an `updated` reload line between them;
  4. a `Start` without an `End` before the next start → `interrupted`;
  5. the `Performance: Starting application at 3.83s` line is **not** a start;
  6. a `not-controlling` reload line (`Reloading page to make use of COOP/COEP Service Worker.`);
  7. reload lines before any start.
- **Run:** `run test-results/verify/m2-s10/wo1/red.log corepack yarn jest tests/unit/harness/welcomeStarts.test.ts`. The RED reason is that the module does not exist.

Commit `test(harness): M2-S10 console start parser unit (RED)`.

## WO-2 `startsIn` GREEN, characterisation H01, 10 runs
1. Implement `startsIn` in `tests/e2e/support/welcome.ts` (pure). U01 is green. Commit `test(harness): console start parser for M2-S10`.
2. **H01** `tests/e2e/harness/welcome-first-visit.spec.ts`: record-only, title `M2-S10-H01 first-visit welcome characterisation`. It needs a minimal inventory reader for its record; put `restInventory(dataApi)` and a plain `welcomeFolders(s0, s1)` (the added folders titled as the pin, and the notes and resources under each) in `welcome.ts`. This is harness code, so it isn't RED-first; U02 tests the full `welcomeCopies` later.

   Steps:
   - `test.use({ e2eeSeed: { notes: 2 } })`;
   - S0 = `restInventory` and N0 = `serverItemNames` **before** the context opens;
   - `appContexts.open(stack.webUrl, 'm2s10h')`, then `watchDocuments` and `recordSwTimeline` as `startUnlocked({ recordFirstVisit: true })` does;
   - `openUnlockedWebApp`, `syncWebOnce`, `syncHeadlessOnce`, then poll REST until no added item has `encryption_applied: 1`;
   - attach `welcome-first-visit.json` with the fields in the plan's H01 row, and with the note titles of each copy **as observed**. Values are titles and ids only: no bodies, no secrets.

   Its only assertions are that the flow completed and that the JSON was written. Commit `test(harness): M2-S10 first-visit welcome characterisation (H01)`.
3. **Run:** `e2e_pre; T=120m run test-results/verify/m2-s10/wo2/h01-x10.log corepack yarn playwright test tests/e2e/harness/welcome-first-visit.spec.ts --repeat-each 10`. Copy the 10 JSON attachments to `test-results/verify/m2-s10/wo2/runs/`.
4. **Record** a `## Characterisation (WO-2)` section in `docs/test-plans/M2-S10.md` with:
   - a table, one row per run: copies; notes and resources per copy (complete yes/no); starts; welcome outcome per start; reload lines per start with kind; seconds from each `built` start's welcome `End` to the next reload line; `created_time` gaps between copies; the first-visit outcome;
   - the observed note titles of one copy, against D3's list;
   - the distribution (how many runs gave 1, 2, …);
   - for Q1(b): in every run, does the number of copies equal the number of `built` starts? In every 2-copy run, is there a reload line within about 1 s after the first `built` start's `End`?

   Commit `docs(test-plans): M2-S10 welcome characterisation record`.
5. **Apply D1's stop rules, which are pre-registered. Don't decide them yourself.** Stop and report to the orchestrator on any of these:
   - (a) an incomplete copy;
   - (b) copies > starts;
   - (c) 0 copies;
   - observed titles ≠ D3's list.

   In every stop, check the L20 tie first, and say whether a qualifying L20 failure was in that run. Otherwise continue: the amended wording stands (D1), and the orchestrator dispatches the architect (Q1) in parallel.

## WO-3 unit RED: U02, U03
1. `tests/unit/harness/welcomeCopies.test.ts` covers:
   - `welcomeCopies(s0: Inventory, s1: Inventory, pin: WelcomePin): { copies: Copy[]; others: string[] }`, with `Copy = { folderId: string; complete: boolean; problems: string[]; noteIds: string[]; resourceIds: string[] }`;
   - `welcomeAtPin` (D3: `folderTitle`, the 6 `noteTitles` in order, `resourcesPerNote`), exported from `welcome.ts`;
   - the `Inventory` type that `restInventory` returns: notes `{id,title,parent_id,deleted_time,is_conflict,encryption_applied,resourceIds}`, folders `{id,title,parent_id,deleted_time,encryption_applied}`, tags `{id,title}`, resources `{id,encryption_applied}`.

   The cases are the U02 row of the plan. Problem lines name ids and titles from the pin only, never bodies.
2. U03 (same file or `welcomeServer.test.ts`) covers `serverAdditions(n0: string[], n1: string[], copies: Copy[]): { copyNames: string[]; others: string[] }` (`locks/` ignored) and `encryptedItemProblems(name: string, text: string, titles: string[]): string[]`, with the cases in the U03 row.
3. **Run:** `run test-results/verify/m2-s10/wo3/red.log corepack yarn jest tests/unit/harness/welcomeCopies.test.ts`. The RED reason is the missing exports only.

Commit `test(harness): M2-S10 welcome copy and server addition units (RED)`.

## WO-4 spec RED: E01 to E03, DG-01, DG-02
1. **`tests/e2e/m2-s10/welcome.spec.ts`.** Titles start with the test ID and quote the AC part. `test.use({ e2eeSeed: { notes: 2 } })`. Each step is a `test.step` named after what it proves, in the order of the plan's AC table:
   - **E01:**
     - the control (S0, N0, no "Welcome!" folder);
     - open, configure the sync, then the decryption banner;
     - **D5**: `serverItemNames` equals N0;
     - unlock; `syncWebOnce` to completion; `syncHeadlessOnce`; poll for decryption;
     - REST: `welcomeCopies`: `copies.length` ≥ 1 (the message names L14, U12 and the bump checklist), every copy `complete`, `others` empty; then `compareSnapshots` problems for S0 empty;
     - server: `serverAdditions` `others` empty; every copy `.md` checked with `encryptedItemProblems` (empty); every copy blob `serverItemDigest(…, { headBytes: 5 }).head === 'JED01'`; `info.json` master keys and active key equal to before;
     - the two sides agree (the same folder ids);
     - `startsIn(ctx.console)`: starts ≥ 1 and copies ≤ starts;
     - the side menu lists "Welcome!" exactly `copies.length` times (`JoplinWebApp.folderCount('Welcome!')`, new);
     - annotate `welcome-copies`.
   - **E02:**
     - the first login as in E01, with copies counted;
     - N_before and S_before;
     - the start count k;
     - `ctx.page.reload()`, then the app is back (the note list, or the wizard **not** shown);
     - `startsIn` has k + 1 starts;
     - `syncWebOnce`, then `syncHeadlessOnce`;
     - `serverItemNames` minus `locks/` equals N_before, and the `restInventory` diff is empty;
     - annotate the new start's welcome outcome.
   - **E03:**
     - the first login and full sync;
     - for each "Welcome!" folder: `JoplinWebApp.deleteNotebook('Welcome!')` (new: a right-click; the menu heading `Notebook: Welcome!`; **Delete**; the dialog's **OK**). With duplicate titles, act on the first match each time and assert the count decreases by one;
     - `syncWebOnce`, then `syncHeadlessOnce`: every copy item has `deleted_time` > 0 (REST with `include_deleted=1`), and S0 is intact;
     - `JoplinWebApp.emptyTrash()` (new: a right-click on "Trash"; **Empty trash**; the dialog's **Empty trash**);
     - `syncWebOnce`, then `syncHeadlessOnce`: no copy folder or note through REST (`include_deleted=1`), none of their `.md` names on the server, and S0 intact;
     - annotate `welcome-resources-after-empty`.
   - **Every test** ends with the network-policy check that `appContexts` contexts need (as M2-S8 E01 step 10: `endOfTestViolations`). It must be empty.
2. **`tests/acceptance/m2-s10/first-login-guide.test.mts`** (DG-01, DG-02). Export the checker `firstLoginGuideProblems(text: string): string[]` from the same file (or from `tests/acceptance/support/` if one exists for M2-S5; say which). Its requirements are the DG-01 row. DG-02 runs it on the inline fixtures. Model it on `tests/acceptance/m2-s5/runbook.test.mts`.
3. **RED:**
   - `corepack yarn tsc -p tsconfig.json` and eslint on the E2E file show only the missing harness exports (`welcomeCopies`, `serverAdditions`, `encryptedItemProblems`, `deleteNotebook`, `emptyTrash`, `folderCount`). Don't run E2E yet.
   - `run test-results/verify/m2-s10/wo4/dg.log node --test tests/acceptance/m2-s10/first-login-guide.test.mts`: DG-01 **fails** on today's README (no heading, and "an extra copy of the welcome notebook"); DG-02 **passes**.

Commits: `test(e2e): M2-AC20 first-login welcome notebooks (RED)`; `test(acceptance): M2-AC20 first-login section of the deploy guide (RED)`.

## WO-5 harness GREEN
1. Implement these in `tests/e2e/support/welcome.ts`: `welcomeAtPin` (cite `WelcomeUtils.ts` and `welcomeAssets.js` at `v3.7.21` in a comment), `welcomeCopies`, `serverAdditions`, `encryptedItemProblems`, and `restInventory` (through `allItems`; resources per note from `/notes/:id/resources`, for added notes only). Reuse `snapshot.ts` and `restQueries.ts`; don't change their exported behaviour.
2. Page objects in `tests/e2e/support/pages/joplinWebApp.ts`, with role-based locators modelled on `editNotebook`:
   - `folderCount(title)`;
   - `deleteNotebook(title)`;
   - `emptyTrash()`.

   Record the dialog's button names as seen in the trace.
3. Change H01 to use `welcomeCopies` instead of `welcomeFolders`, if that is simpler. Its record fields must not change.
4. **Run:**
   - `corepack yarn jest tests/unit/harness/welcomeStarts.test.ts tests/unit/harness/welcomeCopies.test.ts`, which must be green;
   - `corepack yarn jest tests/unit/harness tests/integration/harness`, which must be green.

Commit `test(harness): welcome copies, server additions and notebook deletion for M2-S10`.

## WO-6 E2E runs and S1 to S6
1. Run the specs twice:
   - `e2e_pre; T=60m run test-results/verify/m2-s10/wo6/run1.log corepack yarn playwright test tests/e2e/m2-s10/`, then the same into `run2.log`. Both must be green.
   - Record per test: the duration, the `welcome-copies` and `welcome-resources-after-empty` annotations, E02's new-start welcome outcome, and any L20 annotations.
2. Run **S1 to S6** (the plan's table). Each is a temporary edit, with its log at `wo6/S<n>.log`, and each must fail at the stated step. Revert with `git checkout` and check that `git status` is clean after each. S1 needs `clearSiteData` from `localProfile.ts`; S2 and S3 use the headless `dataApi` POST.
3. **Stop and report** on any of these:
   - an extra server name that is neither a copy's nor `locks/` (for example a revision item or a `.sync/` file): record its name and type, and don't widen `serverAdditions`;
   - a welcome item not encrypted, or any server name changing at D5: **this would be a security finding**, so stop at once;
   - E02 adds a copy after a plain reload;
   - the notebook menu has no "Delete", or "Empty trash" is missing;
   - a third L20 occurrence in one run.

## WO-7 strategy, record, RU-16
1. Add a "Since M2-S10" bullet to `docs/testing/strategy.md` §4 covering:
   - `welcome.ts`: `startsIn` and `welcomeCopies`;
   - the rule that a test diffing an account after a **first web login** (a fresh profile) allows only `welcomeCopies` copies, by id and never by title;
   - that a "Starting application" count uses the `startsIn` marker (one per start).

   Commit `docs(testing): welcome copies and start counting (M2-S10)`.
2. **RU-16** at the head: run `corepack yarn test:acceptance` (full), `corepack yarn lint`, and `corepack yarn jest tests/unit/harness tests/integration/harness`, with logs under `test-results/verify/m2-s10/ru16/`.
   - Everything passes **except DG-01**, if SE-1 has not run yet. Record that as expected RED; nothing else may fail.
   - If SE-1 has run, everything passes, including DG-01 and `U-AC16-RB-01`.
3. Append `## Results (QA executor, Pi arm64, <date>)` to `docs/test-plans/M2-S10.md`, with:
   - per test ID: the command, duration, log path and outcome;
   - the RED logs;
   - S1 to S6;
   - the WO-6 annotations;
   - RU-16;
   - `git log --format='%h %s%n%b' -- tests/` on the branch (every commit `Agent: qa-specialist`).

   Put findings in `## Findings (executor)`. Commit `docs(test-plans): M2-S10 executor record`.
4. **HARD STOP.** Report to the orchestrator: the commits, the per-test results, the characterisation distribution and any finding.

---

# Part B: senior engineer (SE-1, the deploy guide, R1)
- **Target:** `U-AC20-DG-01` (`tests/acceptance/m2-s10/first-login-guide.test.mts`) turns green. `U-AC16-RB-01` (`tests/acceptance/m2-s5/runbook.test.mts`) stays green.
- **File:** `deploy/web/README.md` only, plus `docs/worklog/M2-S10.md`.
  1. Add a `## First login` section, with the content listed in plan D7.1, in plain user language. Name the notebook "Welcome!" and give the steps: side menu, right-click or long-press, **Delete**, **OK**, then optionally **Empty trash**, with its warning and the 90-day default. Include the master password advice (L18). Link `docs/architecture/ARCHITECTURE.md` L14 and L18 if that fits the file's style.
  2. Make the rollback section's welcome sentence number-neutral (D7.2). For example: "A recovered browser profile is a fresh one, so the app adds one or more extra copies of the welcome notebook to your account."
- **Never edit `tests/**`.** If the checker's requirements seem wrong, write a `## Disputes` entry in `docs/test-plans/M2-S10.md`, and QA decides.
- **Commit:** `docs(web): first-login welcome notebooks in the deploy guide`, with the trailer `Agent: senior-engineer`. Record the commands and the DG-01 output in the worklog.
- **Run:** `node --test tests/acceptance/m2-s10/first-login-guide.test.mts tests/acceptance/m2-s5/runbook.test.mts` and `corepack yarn lint`.

# Part C: QA verify (after WO-7, SE-1 and the architect's amendment)
The planner checks the record. Then:
- the full acceptance suite runs green, with DG-01 now passing;
- the x64 rows come from the e2e and ci runs on a head containing this branch (Q3);
- per-criterion verdicts are appended to the plan;
- `git log --format='%h %s%n%b' -- tests/` shows no non-QA commit;
- the Disputes are resolved;
- M2-AC20's line in `docs/backlog/M2.md` matches what E01 asserts (D1).

---

# Correction work order (planner check, 2026-12-07)

## CO-1 (QA executor): E03's post-Empty-trash wait becomes an assertion; E01/E02 record the console markers
The ruling is in `docs/test-plans/M2-S10.md`, "Planner check of WO-0 to WO-7". The rules of Part A apply: the run environment, the L20 tie, one heavy job at a time, no sleeps, staging by path, and no push.
1. **E03, the step "the Trash: right-click, Empty trash, confirm"** (`tests/e2e/m2-s10/welcome.spec.ts`):
   - Replace
     ```ts
     await expect.poll(() => app.trashedFolderCount(welcomeAtPin.folderTitle), { timeout: 60_000, intervals: [250] }).toBe(0).catch(() => undefined);
     ```
     with an assertion that has a message and no `.catch`:
     ```ts
     await expect.poll(() => app.trashedFolderCount(welcomeAtPin.folderTitle), { timeout: 60_000, intervals: [250], message: 'after Empty trash the Trash lists no "Welcome!" notebook (upstream finishes the deletion after the dialog closes, Finding 1)' }).toBe(0);
     ```
   - Keep the comment, but reword "Readiness, not an assertion" to "The guide's step finishes in the UI before the sync (Finding 1)".
   - No other line of E03 changes.
2. **E01 and E02: the marker lines.** Add a `welcome-console-markers` annotation built with H01's filter (`/Starting application \S+ v|set up welcome utils|Reloading page to make use of/`, timestamped lines only, no other content). Put it next to `welcome-copies` in E01 and `welcome-second-start` in E02. It is record-only, and no assertion changes. If the filter would be duplicated, export it from `welcome.ts` and use it in H01 too, with H01's record field unchanged.
3. **Commit:** `test(e2e): E03 asserts the Trash is empty after Empty trash; E01/E02 record the console markers`, with the trailer of Part A. `corepack yarn eslint --max-warnings 0` on the touched files and `corepack yarn tsc -p tsconfig.json` must be clean first.
4. **Runs (Pi, one at a time):**
   - `e2e_pre; T=30m run test-results/verify/m2-s10/co1/e03.log corepack yarn playwright test tests/e2e/m2-s10/ -g 'M2-AC20-E03'`, which must pass.
   - `e2e_pre; T=30m run test-results/verify/m2-s10/co1/e01.log corepack yarn playwright test tests/e2e/m2-s10/ -g 'M2-AC20-E01'`, which must pass, with the new annotation present.
   - **S5' (sensitivity, a temporary edit):** remove **both** `await app.emptyTrash();` and the new poll. Run E03 alone into `co1/S5b.log`. It must fail at "web sync, headless sync: no welcome folder or note is left" (REST with `include_deleted=1`), without the 60 s silent wait (compare its duration with `wo6/S5.log`).
   - **S7 (new, a temporary edit):** keep the poll and remove only `await app.emptyTrash();`. Run E03 alone into `co1/S7.log`. It must fail at the new poll's message.
   - Revert each edit with `git checkout tests/`, and check that `git status --short` is empty after each.
5. **Record:** append `### CO-1 (QA executor, <date>)` under `## Results` in `docs/test-plans/M2-S10.md`, with per run the command, duration, outcome, log path and annotations, including the marker lines and whether any welcome-task line is missing. Apply the L20 tie as before. Commit `docs(test-plans): M2-S10 CO-1 record`.
6. **Stop and report** if:
   - E03 fails at the new poll in an unedited run: that is a finding about upstream's Trash UI, so don't lengthen the timeout;
   - S5' or S7 fails anywhere other than the step named;
   - there is a third L20 occurrence in one run.
