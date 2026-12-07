# M2-S9 work orders

These orders implement `docs/test-plans/M2-S9.md`. Read it first: the feasibility survey, decisions D1 to D9, the AC table, the sensitivity runs and the limitation ties are the design.
- **Part A** is for the **QA executor (Sonnet)**.
- **Part B (senior engineer): not needed**, unless WO-5 stops on E01's branding step (plan D9). The behaviour under test is upstream's, and our overlay already covers `just-one-client.html` and `closed.html`.
- **Part C** is the QA verify.

## Sequence and owners
| # | Order | Owner | Commits | Gate to the next |
|---|---|---|---|---|
| 0 | WO-0 pre-flight | QA executor | none | clean state, versions recorded, path filters and the `web` access log checked |
| 1 | WO-1 unit RED: U01 | QA executor | `test(harness)` | RED logged: missing module only |
| 2 | WO-2 spec RED: E01, E02, N01, N02 | QA executor | `test(e2e)` | tsc and eslint show only the missing harness exports |
| 3 | WO-3 harness GREEN (`singleTab.ts`, the static-page objects) | QA executor | `test(harness)` | U01 green; harness suites green |
| 4 | WO-4 H01 characterisation, 5 runs, record | QA executor | `test(harness)`, `docs(test-plans)` | record committed; D5's rules applied. **Stop on `inconsistent`** |
| 5 | WO-5 E2E runs (twice) and S1 to S6 | QA executor | none | **stopped 2026-12-07** at S4 and S5 (see the plan's "Planner ruling on the WO-5 stop"); S1, S2, S3, S6 passed as stated and stand |
| 5a | WO-5a unit RED: `isNoteContentPut`, `uploadAttempts` (U01 st-19 onwards) | QA executor | `test(harness)` | RED logged: missing exports only |
| 5b | WO-5b spec RED: E02 per D4′ | QA executor | `test(e2e)` | tsc and eslint show only the missing exports |
| 5c | WO-5c harness GREEN: `blockNoteUpload` and the two pure helpers | QA executor | `test(harness)` | U01 green; harness suites green; tsc, lint clean |
| 5d | WO-5d E2E runs (twice) and S4a, S4b, S5′ | QA executor | none | all four tests green twice at the new head; each S fails where stated |
| 6 | WO-6 strategy entry, record, RU-16, **HARD STOP** (amended 2026-12-07) | QA executor | `docs(testing)`, `docs(test-plans)` | planner check |
| 7 | Architect: L3, M2-AC19's line, the upstream candidate, M5-AC9 (the plan's "Asks for the architect"). **Required: H01 had 5 `lost` runs** | architect (orchestrator dispatches) | `docs(architecture)`, `docs(backlog)` | before the merge; independent of WO-5a to WO-6 (no shared files), so the orchestrator may dispatch it before or after them |
| 8 | Part C verify, x64 (Q2), lead review, merge | QA, orchestrator, lead | | |

WO-4 runs before the E2E pair because it shakes down most of E01's flow (two tabs, the close, the refresh, the take-over) on the real stack. Its outcome gates L3's wording, not the specs.

---

# Part A: QA executor (Sonnet)

## Rules for every order
- **Branch:** `feat/M2-S9-single-tab`. WO-0 checks it.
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
  - `docs/test-plans/M2-S9*.md`, and in it only the `## Characterisation (WO-4)`, `## Results` and `## Findings (executor)` sections.

  Never write `packages/**`, `deploy/**`, `upstream/**`, `.github/**`, ADRs, the architecture, the backlog or STATUS. `playwright.config.ts` and `jest*.config.js` should not need a change; if one does, say why in the record.
- **Test-first history:** each RED order is its own commit, before the code that makes it pass.
  - Before a RED commit, `corepack yarn eslint --max-warnings 0 <its files>` is clean, and `corepack yarn tsc -p tsconfig.json` reports **only** the missing modules or exports the RED is about.
  - Never commit a stub.
- **A GREEN commit never edits a RED test's assertions.** A GREEN commit that touches a shared harness module (`tests/stack/stack.ts`, `tests/e2e/support/fixtures.ts`, `branding.ts`, `localProfile.ts`, `pages/joplinWebApp.ts`) also runs `corepack yarn jest tests/unit/harness tests/integration/harness`, and all must pass. Prefer new files (`singleTab.ts`, `pages/staticPages.ts`) over edits to shared ones.
- **Tests:**
  - No `.only`, `.skip`, `fixme`, `waitForTimeout` or sleeps.
  - Wait with `waitFor` (`tests/support/poll.ts`) or `expect.poll`, each with a `message`. **No `.catch(() => undefined)` on a wait or an assertion** (M2-S10 CO-1). A wait that may legitimately time out is not a wait; ask.
  - Type like a user (`typeBody`, real clicks by role). Before acting in a tab, call `page.bringToFront()` on it, as a user switching tabs would.
  - Never weaken an assertion.
  - **The AC table is planner-owned:** if your reading differs from it, stop; don't edit the table.
- **Never reach a real server.** Use only the throwaway `joplin/server` of the stack. No internet besides the standing L15 connectivity check.
- **Never download a browser.** Never run `playwright install`.
- **Resources:**
  - one heavy job at a time (E2E runs, image builds);
  - Playwright with 1 worker;
  - long runs in the background with a timeout;
  - keep the test images (`NOTESTEAD_KEEP_IMAGE=1`); the orchestrator removes them after sign-off.
- **The L20 tie applies to every E2E run.** Record a qualifying SQLite failure (its database, whether startup failed, and **which tab**: from the tab recorder's labelled console). Never re-run to get green. A **third occurrence in one run is a HARD STOP**. Handover failures and a missing edit are classified as the plan's L20 tie says, **not** as L20.
- **Run environment (every heavy command):**
  ```sh
  cd ~/Joplin-Web-App
  export NOTESTEAD_WEB_ARTIFACT=$HOME/joplin-web-app-work/ci-evidence/44916780204/extracted/web-bundle-v3.7.21
  export NOTESTEAD_KEEP_IMAGE=1
  run() { log=$1; shift; mkdir -p "$(dirname "$log")"; s=$(date +%s); LANG=C.UTF-8 timeout "${T:-100m}" "$@" > "$log" 2>&1; c=$?; echo "# duration $(( $(date +%s) - s )) s; exit $c" >> "$log"; return $c; }
  e2e_pre() { [ -d test-results/e2e/stack ] && mkdir -p test-results/verify/m2-s9/stale-stack && mv test-results/e2e/stack "test-results/verify/m2-s9/stale-stack/$(date +%s)"; [ -d test-results/e2e/output ] && mkdir -p test-results/verify/m2-s9/prev-output && mv test-results/e2e/output "test-results/verify/m2-s9/prev-output/$(date +%s)"; true; }
  ```
  Logs go under `test-results/verify/m2-s9/<order>/`. If `NOTESTEAD_WEB_ARTIFACT` is missing, record what you used instead (as in M2-S7 WO-0). The branding step needs it (`servedBundleCommit`).

## WO-0 pre-flight
1. `git status` is clean, the branch is `feat/M2-S9-single-tab`, and `git log --oneline -1` is at or after the planner's commit.
2. Record `node --version`, `podman --version`, `corepack yarn playwright --version` (1.61.1) and `ls ~/.cache/ms-playwright` (chromium-1228).
3. `podman ps -a` shows no test stack. If there is one you did not start, **stop and report** it.
4. `podman images`: record whether `localhost/notestead-web:stack-test`, the headless image and the device image exist.
5. **Path filters.** Read `tests/acceptance/m1-s8/ac22-e2e-workflow.test.mts`, `.github/workflows/e2e.yml` and `ci.yml`. Record whether these are matched on both runners:
   - a new `tests/e2e/m2-s9/*.spec.ts`;
   - a new `tests/e2e/harness/*.spec.ts`;
   - a new `tests/unit/harness/*.test.ts`.

   If any is not, **stop and report** (it is a ci-cd step, not yours).
6. **The stack `web` access log (plan D2).** Read `tests/stack/compose.yaml` and the `web` image's Caddy configuration under `deploy/` (read only). Record whether the stack's `web` writes Caddy JSON access lines (`"logger":"http.log.access…"`) to stdout. Confirm it with the newest `test-results/**/stack/*web*.log` you have, or with `node tests/stack/cli.ts up` plus one `curl -s http://127.0.0.1:<web port>/manifest.json`, then `podman logs` and `cli.ts down`. If it does not, **stop and report**: D2's data side would need the `extraWebs` variant, which is the planner's call.

## WO-1 unit RED: U01
`tests/unit/harness/singleTab.test.ts` tests these pure functions from `tests/e2e/support/singleTab.ts`:
- `redirectEvidence(entries: AccessEntry[], fromTs: number, toTs: number): { root: number; index: number; justOneClient: number }` (`AccessEntry` from `accessLog.ts`). It counts `GET` only, and the bounds are inclusive.
- `editRoute(entries: NetEntry[], noteId: string, fromMs: number, toMs: number): 'uploaded-before-switch' | 'attempted-not-uploaded' | 'local-only'` (`NetEntry` from `network.ts`; `at` is ISO).
- `dialogProblems(dialogs: { message: string; ts: number }[]): string[]`.

**Cases** (the plan's U01 row):
1. `redirectEvidence`:
   - a window with `GET /just-one-client.html` ×2 and no `/` → `{ root: 0, index: 0, justOneClient: 2 }`;
   - a `GET /` inside the window → `root: 1`, and one just outside on either side is not counted;
   - a `GET /index.html` → `index: 1`;
   - a `HEAD /` is not counted;
   - other paths (`/manifest.json`, `/joplin-server/api/…`) are ignored.
2. `editRoute`, for note id `0123…ef` (32 hex):
   - a `PUT` to `http://127.0.0.1:1/joplin-server/api/items/root:/<id>.md:/content` with status 200 inside the window → `uploaded-before-switch`;
   - the same path percent-encoded (`root%3A%2F<id>.md%3A%2Fcontent`) → `uploaded-before-switch`;
   - status absent with a `failure` → `attempted-not-uploaded`;
   - another id, a `GET` on the same path, or a 200 `PUT` outside the window → `local-only`;
   - an empty list → `local-only`.
3. `dialogProblems`:
   - [] → [];
   - fence 2's message (`At present, Joplin Web can only be open in one tab at a time. Please close the other instance of Joplin.`) → one problem naming `lockToSingleInstance` (fence 2);
   - any other message → one problem quoting at most 80 characters of it.

**Run:** `run test-results/verify/m2-s9/wo1/red.log corepack yarn jest tests/unit/harness/singleTab.test.ts`. The RED reason is that the module does not exist.

Commit `test(harness): M2-S9 single-tab evidence helpers unit (RED)`.

## WO-2 spec RED: E01, E02, N01, N02
**File:** `tests/e2e/m2-s9/single-tab.spec.ts`. Titles start with the test ID and quote the AC part. The fixtures are as in the plan's table. Use `test.setTimeout(longSpecTimeoutMs)` and `requireUpstreamBundle(stack, 'M2-S9')`, as M2-S10 does. Each step is a `test.step` named after what it proves, in the plan's order.

The spec imports these **not-yet-existing** harness exports, which are the RED:
- from `../support/singleTab.ts`: `recordTab`, `redirectEvidence`, `editRoute`, `dialogProblems`, `TabRecord`;
- from `../support/pages/staticPages.ts`: `WaitingPage` (`heading()`, `closeOtherTabsButton()` = `getByRole('button', { name: 'close all other Joplin web client tabs' })`, `refreshButton()` = `getByRole('button', { name: 'refresh', exact: true })`), and `ClosedPage` (`heading()` = `getByRole('heading', { level: 1, name: 'Closed externally' })`).

`recordTab(page, label): TabRecord` keeps `documents` (main-frame responses: `path`, `noRetry: boolean`, `status`, `fromServiceWorker`, `t`; **no other query string**), `dialogs` (accepted at once), and `console` (that page's lines, in `AppContext.console`'s format). Attach each tab's record (`tab-<label>.json`) only on failure, redacted like every attachment.

**Shared helpers inside the spec** (not exported):
- `baseline(fx)`: the seed note through REST (id, title, body), and its server `.md` digest D0 (`serverItemDigest(stack, e2eeAccount, '<id>.md')`).
- `firstLogin(fx)`:
  - `recordTab(webApp.page, 'tab1')`;
  - `openUnlockedWebApp`, then `syncWebOnce`, then `syncHeadlessOnce`, then poll REST until the seed note is decrypted;
  - **S1** = `restSnapshot(dataApi)`;
  - preconditions: tab 1's URL path is `/`, `swController(page)` is not null, and `sidebarButton()` is visible.
- `edit(app, seed)`:
  - `openNote(seed.title)`;
  - `typeBody(' nst-m2s9-<8 random hex>')`, appended;
  - the expected body is `seed.body + typed`;
  - returns the marker, `tEdit` (taken before typing) and the expected body.
- `openSecondTab()`:
  - `t0 = Date.now()`, then `webApp.context.newPage()`, `recordTab(…, 'tab2')`, `goto('/')`;
  - `toHaveURL(<origin>/just-one-client.html?no-retry=1)`;
  - `WaitingPage.heading()` (`staticPages.justOneClient.heading`) and both buttons visible;
  - `t1 = Date.now()`.
- `takeOver(tab1, tab2)`:
  - tab 2 to the front, click `closeOtherTabsButton()`, `tClose = Date.now()`;
  - `expect(tab1).toHaveURL(<origin>/closed.html)` and `ClosedPage.heading()` visible, with a 30 s bound; annotation `close-ms`;
  - `k1 = startsIn(tab2.console).length` (expected 0), then click `refreshButton()`;
  - `toHaveURL(<origin>/)`, `sidebarButton()` visible (`appStartTimeoutMs`), `syncWizard()` hidden;
  - `expect.poll(() => startsIn(tab2.console).length).toBe(k1 + 1)`;
  - no line matching `Reloading page to make use of` in tab 2's console after the click.
- `dataAfter(…)`, plan D3 (i) and (ii):
  - `syncWebOnce(new JoplinWebApp(tab2), webNetwork)`, then `syncHeadlessOnce`, then poll REST until the note's body equals the expected body (60 s, with a message that names the step);
  - `snapshotProblems(compareSnapshots(S1, restSnapshot(dataApi)), { changed: [{ id, fields: ['body', 'updated_time'] }] })` = [];
  - the server digest ≠ D0; `encryptedItemProblems('<id>.md', (await serverItemContent(…)).text, [marker])` = [].
- `accessWindow(from, to)`: `parseAccessLog(containerLog(stack, stack.containers.web, <ISO of from − 5 s>))`, filtered by `ts`. **Poll** it until the expected positive entry is present (for example `justOneClient ≥ 1`), then assert the negative (`root + index === 0`). Never assert an absence before the positive has been seen.

**The four tests:**
- **E01** (`M2-AC19-E01 a second tab of the same context is redirected to the branded just-one-client.html; "close all other … tabs" then "refresh" lets it take over, and the edit made in tab 1 before the switch is present in tab 2 and in REST`):
  1. `baseline`, then `firstLogin`;
  2. `edit`, then `expectStoredLocally(webApp, marker, 'the edit made in tab 1')`;
  3. `openSecondTab`. Tab 1 is still on `/` with `sidebarButton()` visible. Then `accessWindow(t0, t1)`: `justOneClient ≥ 1`, then `root + index === 0`. Annotation `tab2-documents` (the recorder's list);
  4. **branding, tab 2** (the plan's branding row):
     - `htmlBrandingProblems('just-one-client', await tab2.content())` = [];
     - `document.title` = `Error - Notestead for Joplin (unofficial)`;
     - the Source link by role, with its `href`; `link[rel~=license]`;
     - every `iconRefs(html)` href and every `img` `src`, resolved and fetched with `fetchServed`: sha256 = `overlayIconsAt(servedBundleCommit()).get(<basename>)`, and not in `upstreamIconHashes()`. Assert that at least one icon reference was checked (the favicon), so the loop is not vacuous;
  5. `takeOver`, then **branding on tab 1's `closed.html`**: `htmlBrandingProblems('closed', …)` = [], title `Closed - Notestead for Joplin (unofficial)`, the Source link;
  6. annotation `edit-route` = `editRoute(webNetwork entries, id, tEdit, tClose)`;
  7. tab 2: `openNote(seed.title)`; `editorText()` equals the expected body;
  8. `dataAfter`;
  9. `dialogProblems([...tab1.dialogs, ...tab2.dialogs])` = []. The `webNetwork` fixture checks the network policy at teardown.
- **E02** (`M2-AC19-E02 an edit tab 1 never uploaded before the switch is present in tab 2, in REST and on the server`):
  1. `baseline`, then `firstLogin`, then `openSecondTab`;
  2. **pre-warm, online:**
     - `openStaticPage(webApp.context, origin, 'closed')`, then close that page;
     - `expectStoredLocally(webApp, seed.title, 'the seed title (its probe loads /manifest.json)')`;
     - `expect.poll(() => swCacheKeys(tab1))` until it contains `<origin>/closed.html` and `<origin>/manifest.json` (30 s, message "pre-warm: closed.html and manifest.json are in the worker cache v1");
  3. `webApp.context.setOffline(true)`;
  4. tab 1 to the front, `edit`, then `expectStoredLocally(webApp, marker, 'the edit made offline in tab 1')`. Then `serverItemDigest` = D0 (step name **"the server copy is unchanged at the switch"**);
  5. tab 2 to the front, click `closeOtherTabsButton()`; tab 1 is on `/closed.html` with its heading (served from the cache);
  6. `setOffline(false)`. Then `serverItemDigest` = D0 again, under the same step name;
  7. click `refreshButton()`, then the rest of `takeOver` from the `toHaveURL(<origin>/)` check on;
  8. tab 2's editor shows the expected body;
  9. `dataAfter` (step name for the REST poll: **"REST has the edited body"**);
  10. no dialogs.
- **N01** (`M2-AC19-N01 NEG: another browser context on the same origin is not redirected`):
  1. `baseline`, then `firstLogin`;
  2. `other = await appContexts.open(stack.webUrl, 'm2s9-other')`, `recordTab(other.page, 'other')`, `t0`, `goto('/')`;
  3. its URL path stays `/`, and `syncWizard()` is visible (`appStartTimeoutMs`);
  4. tab 1 is still on `/` with `sidebarButton()` visible;
  5. `accessWindow(t0, now)`: `root + index ≥ 1` with status 200 (poll for it);
  6. `dialogProblems` over both = [];
  7. `endOfTestViolations(other.network.entries(), origin, [connectionCheckUrl])` is empty (as M2-S10 does); then `appContexts.close(other)`.
- **N02** (`M2-AC19-N02 NEG: without "close all other … tabs", "refresh" keeps tab 2 waiting and tab 1 keeps the app and the edit`):
  1. `baseline`, then `firstLogin`, then `edit` and `expectStoredLocally`;
  2. `openSecondTab`;
  3. `k = startsIn(webApp.console).length`, `n = tab2.documents.length`, `t2 = Date.now()`. Click `refreshButton()`;
  4. `expect.poll(() => tab2.documents.length)` > n, then `toHaveURL(…just-one-client.html?no-retry=1)` and the heading;
  5. `accessWindow(t2, now)`: `justOneClient ≥ 1`, then `root + index === 0`;
  6. tab 1: path `/`, its open note's `editorText()` equals the expected body, and no `closed.html` in `tab1.documents`;
  7. `startsIn(webApp.console).length === k`;
  8. `expectStoredLocally(webApp, marker, 'the edit, still stored')`;
  9. no dialogs.

**RED:** `corepack yarn tsc -p tsconfig.json` and `corepack yarn eslint --max-warnings 0 tests/e2e/m2-s9/single-tab.spec.ts` show only the missing exports above. Don't run E2E yet. Log both into `test-results/verify/m2-s9/wo2/red.log`.

Commit `test(e2e): M2-AC19 single-tab redirect, take-over and no data loss (RED)`.

## WO-3 harness GREEN
1. Implement `tests/e2e/support/singleTab.ts` (`redirectEvidence`, `editRoute`, `dialogProblems`, `recordTab`, `TabRecord`) and `tests/e2e/support/pages/staticPages.ts` (`WaitingPage`, `ClosedPage`, role-based). Header comments cite `upstream:packages/app-mobile/web/serviceWorker.ts:89-120` and `:70-75`, `web/public/just-one-client.html`, and `utils/lockToSingleInstance.ts` at `v3.7.21`.
2. `recordTab`:
   - main-frame documents from `page.on('response')`, filtered to `response.request().isNavigationRequest()` and `frame() === page.mainFrame()`;
   - dialogs via `page.on('dialog')`, with `accept()`;
   - console via `page.on('console')` and `page.on('pageerror')`, in the `AppContext.console` format.

   It must not change what the context's own recorder does.
3. **Run:**
   - `corepack yarn jest tests/unit/harness/singleTab.test.ts`, which must be green;
   - `corepack yarn jest tests/unit/harness tests/integration/harness`, which must be green;
   - `corepack yarn tsc -p tsconfig.json` and `corepack yarn lint`, both clean.

Commit `test(harness): single-tab recorder, evidence helpers and static-page objects for M2-S9`.

## WO-4 H01 characterisation, 5 runs
1. **`tests/e2e/harness/single-tab-unsaved-edit.spec.ts`**, title `M2-S9-H01 unsaved-edit window at the take-over (record-only)`. It reuses the spec's flow, so move the shared helpers into `tests/e2e/m2-s9/support.ts` if that is simpler (WO-2's assertions must not change; say so in the commit).

   Steps:
   - `baseline`, then `firstLogin`, then `openSecondTab` (**before** the edit);
   - tab 1 to the front, `openNote(seed.title)`, `typeBody(marker)`, `tTyped = Date.now()`;
   - **at once:** tab 2 to the front, click `closeOtherTabsButton()`, `tClick`;
   - tab 1 on `closed.html` (`close-ms`);
   - `refresh` and the take-over;
   - tab 2 `openNote`, `editorText()`;
   - `syncWebOnce`, then `syncHeadlessOnce`, then poll REST until the note's `encryption_applied` is 0 (60 s); read its body.

   Outcome: `kept` if both the editor and REST hold the marker, `lost` if neither does, `inconsistent` otherwise.

   Attach `single-tab-unsaved-edit.json`:
   - `outcome`;
   - `typedToClickMs` (`tClick − tTyped`);
   - `closeMs`;
   - `editRoute` over `[tTyped − 5 s, tClick]`;
   - tab 1's `consoleMarkerLines`;
   - whether tab 1's console shows a note save after `tTyped`, if upstream logs one (record what you find; don't add logging).

   Values: ids, times and the marker only; no other note content.

   **Assertions:** only that the flow completed and the JSON was written. Commit `test(harness): M2-S9 unsaved-edit window characterisation (H01)`.
2. **Run:** `e2e_pre; T=60m run test-results/verify/m2-s9/wo4/h01-x5.log corepack yarn playwright test tests/e2e/harness/single-tab-unsaved-edit.spec.ts --repeat-each 5`. Copy the 5 JSON files to `test-results/verify/m2-s9/wo4/runs/`.
3. **Record** a `## Characterisation (WO-4)` section in `docs/test-plans/M2-S9.md`, with one row per run: outcome, `typedToClickMs`, `closeMs`, `editRoute`, and L20 occurrences. Then the distribution, and D5's reading. Commit `docs(test-plans): M2-S9 unsaved-edit characterisation record`.
4. **Apply D5's rules, which are pre-registered. Don't decide them yourself.**
   - Any `inconsistent`: **stop and report**, after checking the L20 tie for that run.
   - Any `lost`: continue. The orchestrator dispatches the architect (Q1), which blocks the merge, not WO-5.
   - All `kept`: continue, and say so in the record. The planner reads the traces later.
   - **Also stop** on any of these: tab 2 is not redirected; tab 1 never reaches `closed.html`; tab 2 shows the sync wizard after the take-over; a dialog; a handover error (the plan's L20 tie).

## WO-5 E2E runs and S1 to S6
1. Run the spec twice:
   - `e2e_pre; T=60m run test-results/verify/m2-s9/wo5/run1.log corepack yarn playwright test tests/e2e/m2-s9/`, then the same into `run2.log`. Both must be green.
   - Record per test: the duration; the annotations `close-ms`, `edit-route` and `tab2-documents`; any L20 annotation.
2. Run **S1 to S6** (the plan's table). Each is a temporary edit, with its diff at `wo5/S<n>.diff` and its log at `wo5/S<n>.log`, run alone with `-g`. Each must fail at the stated step. Revert with `git checkout tests/` and check that `git status --short` is empty after each.
3. **Stop and report** on any of these:
   - **E01's branding step fails** (a title, the Source link, `rel=license`, or an icon that is not ours). That is the SE step of plan D9: report the exact problem lines. Don't change the test;
   - tab 2 is not redirected, or the access log shows a `GET /` from tab 2; or `tab2-documents` shows a `302` for `/` that is **not** `fromServiceWorker`;
   - tab 1 does not reach `closed.html` within 30 s, or tab 2 does not reach the app after `refresh`;
   - tab 2 shows the sync wizard after the take-over, or the edit is missing in tab 2 (UI or REST) although it was stored locally before the switch. **This is a data-loss finding:** keep the traces, and check the L20 tie first;
   - a conflict note, or any unexpected change in `snapshotProblems`;
   - E02's pre-warm poll does not see both paths, tab 1's offline `closed.html` fails, or the server digest changes while offline. Don't add a reload or a longer poll (the plan's L25 tie);
   - a handover error, or a dialog;
   - a sensitivity that does not fail where stated;
   - a third L20 occurrence in one run.

## Corrections after the WO-5 stop (planner, 2026-12-07)
The plan's "Planner ruling on the WO-5 stop" is the design: D4′ replaces D4, S4a/S4b/S5′ replace S4/S5, and F1 is confirmed. **Do not re-run** WO-0 to WO-4, or S1, S2, S3 and S6: they stand. Every rule of "Rules for every order" applies.

## WO-5a unit RED: the upload helpers
Add to `tests/unit/harness/singleTab.test.ts`, numbering on from st-19. Leave st-1 to st-18 unchanged. They test two new pure exports of `tests/e2e/support/singleTab.ts`:
- `isNoteContentPut(method: string, url: string, noteId: string): boolean`;
- `uploadAttempts(entries: NetEntry[], noteId: string, fromMs: number, toMs: number): ('ok' | 'failed' | 'pending')[]`, in the order of `at`.

**Cases** (note id `0123…ef`, 32 hex, as in st-6 onwards):
1. `isNoteContentPut`:
   - `PUT` on `http://127.0.0.1:1/joplin-server/api/items/root:/<id>.md:/content` → true;
   - the same path percent-encoded (`root%3A%2F<id>.md%3A%2Fcontent`) → true;
   - the same with a query string (`?x=1`) → true (the path decides);
   - `GET` on that path → false; a `PUT` for another id → false;
   - `PUT /joplin-server/api/batch_items` → false;
   - a `PUT` on `…/items/root:/<id>.md:/content/extra` → false (a suffix match, not a substring);
   - a string that is not a URL → false.
2. `uploadAttempts`, over `PUT`s of that path in `[fromMs, toMs]` (bounds inclusive):
   - status 200 or 204 → `ok`;
   - status 409 or 500 → `failed` (refused);
   - `failure` set and no status → `failed`;
   - neither status nor failure (in flight) → `pending`;
   - entries for another id, `GET`s, and entries outside the window are ignored;
   - two entries come back in `at` order (for example `['failed', 'ok']`);
   - an empty list → `[]`.

**Run:** `run test-results/verify/m2-s9/wo5a/red.log corepack yarn jest tests/unit/harness/singleTab.test.ts`. The RED is the two missing exports and nothing else: either the suite fails to compile on exactly those two names, or st-19 onwards fail with "not a function" while st-1 to st-18 pass. Record which in the log. Before committing, `tsc` reports only those two missing exports, and eslint is clean on the file.

Commit `test(harness): M2-S9 upload-attempt helpers for E02's refused upload (RED)`.

## WO-5b spec RED: E02 per D4′
Rewrite only the E02 test in `tests/e2e/m2-s9/single-tab.spec.ts`. E01, N01 and N02, `support.ts` and H01 stay unchanged.
- **Title:** `M2-AC19-E02 an edit whose upload failed before the switch (tab 1 tried and was refused) is present in tab 2, in REST and on the server`.
- **Imports** (missing until WO-5c): `blockNoteUpload` and `uploadAttempts` from `../support/singleTab.ts`. Remove the imports E02 no longer uses (`openStaticPage`, `swCacheKeys`), if nothing else uses them.
- **Header comment:** the E02 line becomes "the same for an edit whose upload tab 1 tried and could not make (refused by a scoped route), so the server lacked it at the switch and tab 2 can only have it from the profile".
- **Steps** (`test.step` names in quotes are exact; the sensitivity rows name them):
  1. `baseline`, `firstLogin`, `openSecondTab` (as now);
  2. step `fault injection: tab 1's upload of this note is refused`: `const block = await blockNoteUpload(webApp.context, b.seed.id)`;
  3. `e = await edit(fx, b.seed)`, then `expectStoredLocally(webApp, e.marker, 'the edit made in tab 1')`;
  4. step `tab 1 tried to upload the edit and could not`:
     - `expect.poll(() => block.hits().length, { timeout: 30_000, intervals: [250], message: 'tab 1 attempted the PUT of the note (sync-as-you-type) and the block refused it' }).toBeGreaterThanOrEqual(1)`;
     - `expect.poll(() => uploadAttempts(webNetwork.entries(), b.seed.id, e.tEdit, Date.now()).filter(a => a !== 'pending').length, { timeout: 30_000, intervals: [250], message: 'the attempt has settled in the network record' }).toBeGreaterThanOrEqual(1)`;
     - then `const attempts = uploadAttempts(…, e.tEdit, Date.now())`: `expect(attempts, 'no upload of the edit went through').not.toContain('ok')`; `expect(attempts, 'at least one upload attempt failed').toContain('failed')`; `expect(editRoute(webNetwork.entries(), b.seed.id, e.tEdit, Date.now()), 'the edit route before the switch').toBe('attempted-not-uploaded')`;
  5. step `the server copy is unchanged at the switch`: `serverItemDigest` sha256 = `b.d0`;
  6. `const { tClose } = await closeOthers(fx, tab1, second)`;
  7. step `tab 1 is gone and the block removed: the server copy is unchanged at the switch`: `await block.remove()`; the digest = `b.d0`; annotation `blocked-puts` = `String(block.hits().length)`;
  8. `refreshTakeOver(fx, second)`; annotation `edit-route` = `editRoute(…, e.tEdit, tClose)`;
  9. `dataAfter(fx, b, s1, e, second.page, 'REST has the edited body')`;
  10. step `no dialog in either tab`.
- No `setOffline` anywhere in E02, and no `.catch` on any wait.

**RED:** `corepack yarn tsc -p tsconfig.json` and `corepack yarn eslint --max-warnings 0 tests/e2e/m2-s9/single-tab.spec.ts` show only the missing `blockNoteUpload` and `uploadAttempts` (plus `isNoteContentPut`, if WO-5a's RED is still open). Log both into `test-results/verify/m2-s9/wo5b/red.log`. Don't run E2E yet.

Commit `test(e2e): M2-AC19-E02 refuses tab 1's upload and proves the attempt (D4′, RED)`.

## WO-5c harness GREEN
1. In `tests/e2e/support/singleTab.ts`:
   - `isNoteContentPut` (method `PUT`, decoded path ends with `/items/root:/<id>.md:/content`; reuse `decoded`);
   - `uploadAttempts`;
   - `blockNoteUpload(context: BrowserContext, noteId: string): Promise<{ hits: () => { at: number; path: string }[]; remove: () => Promise<void> }>`:
     - `context.route(matcher, handler)`, with `matcher = (url: URL) => isNoteContentPut('PUT', url.href, noteId)`;
     - the handler: if `route.request().method() === 'PUT'`, push `{ at: Date.now(), path: <pathname, no query> }`, then `route.abort('connectionfailed')`; otherwise `route.fallback()`;
     - `remove()` calls `context.unroute(matcher, handler)` once and is idempotent.

   Header comment: cite `upstream:packages/lib/services/synchronizer/ItemUploader.ts` (`preUploadItems` batches only never-synced items) and `Synchronizer.ts:624` at `v3.7.21`, and the plan's D4′ (routing is a scoped exception to the observe-only rule).
2. `editRoute` may be refactored to use `isNoteContentPut`, only if st-1 to st-11 stay unchanged and green.
3. **Run:**
   - `corepack yarn jest tests/unit/harness/singleTab.test.ts` (green, all cases);
   - `corepack yarn jest tests/unit/harness tests/integration/harness` (green; record the suite and test counts, which were 54 and 506 before F1);
   - `corepack yarn tsc -p tsconfig.json` and `corepack yarn lint`, both clean.

   Logs go under `test-results/verify/m2-s9/wo5c/`.

Commit `test(harness): scoped upload block and upload-attempt helpers for M2-AC19-E02`.

## WO-5d E2E runs and S4a, S4b, S5′
1. **Twice at the new head:** `e2e_pre; T=60m run test-results/verify/m2-s9/wo5d/run1.log corepack yarn playwright test tests/e2e/m2-s9/`, then the same into `run2.log`. All four tests must pass in both runs. Record per test: duration; `close-ms`, `edit-route`, `blocked-puts` (E02), `tab2-documents` (E01); any L20 annotation, with the tab.
2. **S4a, S4b, S5′** (the plan's table), each a temporary edit with `wo5d/S<n>.diff` and `wo5d/S<n>.log`, run alone with `-g M2-AC19-E02`, reverted with `git checkout tests/`, and `git status --short` empty after each:
   - **S4a:** in `blockNoteUpload`'s handler, `await route.continue()` instead of `route.abort('connectionfailed')` (keep the `hits.push`). Must fail in step `tab 1 tried to upload the edit and could not`, at `no upload of the edit went through`;
   - **S4b:** S4a, plus delete the three assertions of step 4 after the two polls. Must fail at step `the server copy is unchanged at the switch` (step 5), with a digest that differs from D0;
   - **S5′:** delete the `await block.remove()` line. Step "tab 2: the edit is in the editor, exactly" **must pass**, and the test must fail at "one web sync from tab 2 and one headless sync" or at "REST has the edited body". Record which.
3. **Stop and report** on any of these (the ones of WO-5 apply too):
   - `block.hits()` stays 0 for 30 s:
     - record whether `webNetwork` has a `PUT` of the note, and its status;
     - a 2xx `PUT` means the route does not see the worker's request; no `PUT` at all means sync-as-you-type did not fire (record tab 1's console from `tEdit` on);
     - either way the planner decides. Don't lengthen the poll, and don't switch to offline yourself;
   - a hit, but `uploadAttempts` holds `ok`;
   - the server digest differs from D0 at step 5 or 7 in an unedited run;
   - the teardown network policy reports the refused `PUT`. Don't add an `allow` yourself; it is a harness question;
   - the edit is missing in tab 2 although step 4 passed (the plan's data-loss rule; check the L20 tie first);
   - a sensitivity that does not fail where stated;
   - a third L20 occurrence in one run.

## WO-6 strategy, record, RU-16
1. Add a "Since M2-S9" bullet to `docs/testing/strategy.md` §4 covering:
   - "a second tab" is a second page of the **same** context (`context.newPage()`), wrapped in `recordTab`. Another context is another browser profile;
   - the one-client lock is the worker's: a test that opens a second main page in a context gets `just-one-client.html`. Probe pages must use non-main paths (`/manifest.json`, as `expectStoredLocally` does);
   - the redirect is proven from the `web` access log (`redirectEvidence`), positive entry first, then the absence;
   - **(added 2026-12-07, F1)** the stack's `web` access log also holds the container's own healthcheck (`GET /` from 127.0.0.1 with a `Wget` agent, about every 2.5 s). Any access-log assertion on that container reads it through `withoutHealthchecks`;
   - **(added 2026-12-07, D4′)** the network recorders observe and never route; **the one exception is deliberate fault injection**. A test may refuse one method on one path in its own context (`blockNoteUpload`) if the route is counted, the hits are asserted, and the route is removed before the next phase. While a route is active, Playwright disables the HTTP cache for that context. Prefer this to `setOffline` when the test must show that a specific upload was attempted: offline, upstream's sync fails on its first request.

   Commit `docs(testing): two-tab tests and the one-client lock (M2-S9)`.
2. **RU-16** at the head: run `corepack yarn test:acceptance` (full), `corepack yarn lint`, and `corepack yarn jest tests/unit/harness tests/integration/harness`, with logs under `test-results/verify/m2-s9/ru16/`. Everything must pass.
3. Append `## Results (QA executor, Pi arm64, <date>)` to `docs/test-plans/M2-S9.md`, with:
   - per test ID: the command, duration, log path and outcome;
   - the RED logs (WO-1, WO-2);
   - S1, S2, S3, S6 (WO-5), the superseded S4 and S5 with their logs and the ruling, and S4a, S4b, S5′ (WO-5d);
   - the WO-5 and WO-5d annotations. For E01, N01 and N02 only runs 3 and 4 of WO-5 (after F1) and the two WO-5d runs count; for E02 only the WO-5d runs;
   - the RED logs of WO-5a and WO-5b;
   - RU-16;
   - `git log --format='%h %s%n%b' -- tests/` on the branch (every commit `Agent: qa-specialist`).

   Put findings in `## Findings (executor)`. Commit `docs(test-plans): M2-S9 executor record`.
4. **HARD STOP.** Report to the orchestrator: the commits, the per-test results, H01's distribution and any finding.

---

# Part B: senior engineer
**Not needed.** It becomes needed only if WO-5 stops on E01's branding step (plan D9). The planner then writes the requirement against `packages/web-build/overlay.json`, with the problem lines as the target.

# Part C: QA verify (after WO-6, and the architect's L3 step if H01 had a `lost` run)
The planner checks the record. Then:
- the per-criterion verdicts are appended to the plan (redirect, overlaid branding, take-over, no data lost);
- the x64 rows come from the e2e run on a `main` head containing this branch (Q2);
- `git log --format='%h %s%n%b' -- tests/` shows no non-QA commit;
- the Disputes are resolved;
- H01 had `lost` runs, so L3 in `docs/architecture/ARCHITECTURE.md` states the take-over and the boundary, and M2-AC19's line in `docs/backlog/M2.md` matches (the plan's "Asks for the architect", items 1 and 2). The upstream candidate (item 3) is drafted, and M5-AC9 (item 4) covers it.
