# M2-S8 work orders

These orders implement `docs/test-plans/M2-S8.md`. Read it first: the feasibility survey, decisions D1 to D8, the AC table, the sensitivity runs and the limitation ties are the design. Part A is for the **QA executor (Sonnet)**. Part B (senior engineer) exists **only if** Part A stops on a product failure; none is expected, because the proxy already redirects (`deploy/web/Caddyfile`, M1-AC10 C6) and upstream's web build can publish.

## Sequence and owners
| # | Order | Owner | Commits | Gate to the next |
|---|---|---|---|---|
| 0 | WO-0 pre-flight | QA executor | none | clean state, versions recorded, path filters checked |
| 1 | WO-1 unit RED: M2-S8-U01, U02 | QA executor | `test(harness)` | RED logged: missing exports only |
| 2 | WO-2 spec RED: H01, E01, E02, C01 to C03 | QA executor | `test(e2e)`, `test(contract)` | RED logged: missing harness exports only |
| 3 | WO-3 harness GREEN (`shareLink`, `publicFront`, `publishTest`, `PublishDialog`) | QA executor | `test(harness)` | unit green; H01 green; `coep-probe.spec.ts` still green |
| 4 | WO-4 contract run (C01 to C03) and S1, S4 | QA executor | none | green; S1, S4 fail where stated |
| 5 | WO-5 E2E run (E01, E02) twice and S2, S3 | QA executor | none | green twice; S2, S3 fail where stated |
| 6 | WO-6 strategy entry, record, RU-16, **HARD STOP** | QA executor | `docs(testing)`, `docs(test-plans)` | planner check |
| 7 | (only if WO-4 or WO-5 stopped on a `deploy/**` cause) SE order written by the planner | senior engineer | `fix(web)` + worklog | the named failing test green, nothing else changed |
| 8 | x64 evidence (Q3), lead review, merge | orchestrator, QA, lead | | |

---

# Part A: QA executor (Sonnet)

## Rules for every order
- **Branch:** `feat/M2-S8-published-note-links`. WO-0 checks it.
- **Commit trailer**, at the end of every message:
  ```
  Agent: qa-specialist
  Co-Authored-By: Claude Opus 5.5 (1M context) <noreply@anthropic.com>
  Claude-Session: https://claude.ai/code/session_01HDZtZf644tRb9aJyBFPmyj
  ```
  If the orchestrator's dispatch names your model, use it in `Co-Authored-By`.
- **Commit subjects:** `test(...)`, `docs(testing)` or `docs(test-plans)` only. Never push. Stage by path, never `git add -A`.
- **Paths:** write only `tests/**`, `docs/testing/**` and `docs/test-plans/M2-S8*.md` (the `## Results` and `## Findings (executor)` sections only). Never `deploy/**`, `packages/**`, `upstream/**`, `.github/**`, ADRs, the architecture, the backlog or STATUS. `playwright.config.ts` and `jest*.config.js` should not need a change; if one does, say why in the record.
- **Test-first history:** each RED order is its own commit, before the code that makes it pass. Before a RED commit, `corepack yarn eslint --max-warnings 0 <its files>` is clean and `corepack yarn tsc -p tsconfig.json` reports **only** the missing modules or exports the RED is about. Never a stub.
- **A GREEN commit never edits a RED test's assertions.** A GREEN commit that touches a shared harness module (`tests/stack/stack.ts`, `tests/e2e/support/fixtures.ts`, `coepProbe.ts`, `projects.ts`, `globalSetup.ts`) also runs `corepack yarn jest tests/unit/harness tests/integration/harness`; all must pass.
- **Tests:** no `.only`, `.skip`, `fixme`, `waitForTimeout` or sleeps. Wait with `waitFor` (`tests/support/poll.ts`) or `expect.poll`. Type like a user (`typeLikeUser`, real clicks). Never weaken an assertion. **The AC table is planner-owned:** a reading that differs from it is a stop, not an edit.
- **Never reach a real server.** Only the throwaway `joplin/server` of the stack; `joplin.example.test` is mapped to `publicFront` and nowhere else. No internet besides the standing L15 connectivity check.
- **Never download a browser.** Never run `playwright install`.
- **Resources:** one heavy job at a time (contract run, E2E run, image builds), Playwright 1 worker, long runs in the background with a timeout. Keep the test images (`NOTESTEAD_KEEP_IMAGE=1`); the orchestrator removes them after sign-off.
- **The L20 tie applies to every E2E run:** a qualifying SQLite failure is recorded (database, startup failed or not), never re-run to get green; a **third occurrence in one run is a HARD STOP**.
- **Run environment (every heavy command):**
  ```sh
  cd ~/Joplin-Web-App
  export NOTESTEAD_WEB_ARTIFACT=$HOME/joplin-web-app-work/ci-evidence/44916780204/extracted/web-bundle-v3.7.21
  export NOTESTEAD_KEEP_IMAGE=1
  run() { log=$1; shift; mkdir -p "$(dirname "$log")"; s=$(date +%s); LANG=C.UTF-8 timeout "${T:-100m}" "$@" > "$log" 2>&1; c=$?; echo "# duration $(( $(date +%s) - s )) s; exit $c" >> "$log"; return $c; }
  e2e_pre() { [ -d test-results/e2e/stack ] && mkdir -p test-results/verify/m2-s8/stale-stack && mv test-results/e2e/stack "test-results/verify/m2-s8/stale-stack/$(date +%s)"; [ -d test-results/e2e/output ] && mkdir -p test-results/verify/m2-s8/prev-output && mv test-results/e2e/output "test-results/verify/m2-s8/prev-output/$(date +%s)"; true; }
  ```
  Logs go under `test-results/verify/m2-s8/<order>/`. If `NOTESTEAD_WEB_ARTIFACT` is missing, record what you used instead (as in M2-S7 WO-0).

## WO-0 pre-flight
1. `git status` clean; branch `feat/M2-S8-published-note-links`; `git log --oneline -1` at or after the planner's commit.
2. Record `node --version`, `podman --version`, `corepack yarn playwright --version` (1.61.1), `ls ~/.cache/ms-playwright` (chromium-1228), `openssl version`.
3. `podman ps -a` shows no test stack. One you did not start: **stop and report** it.
4. `podman images`: record whether `localhost/notestead-web:stack-test`, the headless and the device images exist.
5. **Path filters:** read `tests/acceptance/m1-s8/ac22-e2e-workflow.test.mts` and `.github/workflows/e2e.yml`/`ci.yml` and record whether a new `tests/e2e/m2-s8/*.spec.ts`, `tests/e2e/harness/*.spec.ts` and `tests/contract/m2-s8/*.test.ts` are matched on both runners. If not, **stop and report** (a ci-cd step, not yours).

## WO-1 unit RED (M2-S8-U01, U02)
1. `tests/unit/harness/shareLink.test.ts` against `shareIdFromLink(link: string, webOrigin: string): string` from `tests/e2e/support/shareLink.ts`; it throws an `Error` quoting the link on any rejection. Cases (plan D3): the exact form with a 32-character id → the id; `…/shares/<id>/`; `…?x=1`; `…#f`; another origin; `https://` for an `http://` origin; `…/joplin-server/api/shares/<id>`; `…/shares/`; an id with `-` or `_`; two links joined by a newline.
2. `tests/unit/harness/publicFront.test.ts` against `frontRequestFor(incoming: { method: string; url: string; headers: Record<string, string | string[] | undefined> }, serverPort: number)` from `tests/e2e/support/publicFront.ts`, returning `{ host: '127.0.0.1'; port: number; method: string; path: string; headers: Record<string, string | string[]> } | null`. Cases: `GET /shares/abc?note_id=x` with `Host: joplin.example.test` → same method, path and query, `Host` kept, port = `serverPort`; `connection`, `keep-alive`, `proxy-connection`, `transfer-encoding`, `upgrade` removed; `Host: joplin.example.test:443` accepted and kept as sent; `Host: other.example.test` → `null`; no `Host` → `null`.
3. Run: `run test-results/verify/m2-s8/wo1/red.log corepack yarn jest tests/unit/harness/shareLink.test.ts tests/unit/harness/publicFront.test.ts`. RED reason: the modules do not exist.

Commit `test(harness): M2-S8 share link and public front units (RED)`.

## WO-2 spec RED
Write the specs exactly as the AC table says; import what WO-3 will add (`publishTest` from `tests/e2e/support/publicFront.ts`, `PublishDialog` from the page objects, `shareIdFromLink`).
1. **`tests/e2e/harness/public-front.spec.ts` (H01).**
2. **`tests/e2e/m2-s8/publish.spec.ts` (E01, E02).** Titles start with the test ID and quote the AC part. Per test:
   - context: `appContexts.open(stack.webUrl, 'm2s8', { ignoreHTTPSErrors: true })`, `clipboard-read` and `clipboard-write` granted for the app origin only; the context's network recorder allows the prefix `https://joplin.example.test/` and nothing else new;
   - `openUnlockedWebApp(app, stack.webUrl, `${stack.webUrl}/joplin-server`, account)`;
   - **E01 steps, each a `test.step` named after what it proves:** (1) control: server copy of A has `encryption_applied: 1` and no marker in clear, server share list empty; (2) open A, `PublishDialog.open()`; the heading "Publish Note" and the E2EE warning text (plan, Feasibility) are visible; (3) `copyShareableLink()`; `links()` returns exactly one link; `shareIdFromLink`; (4) server share list: exactly one share, `id`, `type` 1, `note_id` A; (5) server copy of A: `is_shared: 1`, `encryption_applied: 0`, marker present; (6) headless sync, then `GET /notes/<A>?fields=id,is_shared,body`: `is_shared` 1, body sha256 = the seed's; (7) outside: `ctx.request.get(link, { maxRedirects: 0 })` → 302, exact `Location`, body has neither marker nor title; (8) inside: `followLink(link)` → the new page; it ends at `https://joplin.example.test/shares/<id>`, final status 200, `getByText(marker)` visible, `location.origin` is not the app origin; collect every response of that page whose URL is on the app origin: none has status 200; annotate `share-hop` with their status and `fromServiceWorker()`; the front's hit log has `GET /shares/<id>` 200; (9) annotate `clipboard` (plan D6), never failing.
   - **E02:** open B, open the dialog, check the heading, close it (Escape or the dialog's close button, whichever upstream offers; say which), `syncWebThenHeadless`; then the data assertions of the table; then a made-up 32-alphanumeric id: outside 302 with the exact `Location`; inside the new page (open it with `ctx.newPage()` + `goto`, since there is no link button) ends on the front with status 404 and shows neither A's nor B's marker.
   - Timeouts from `tests/e2e/support/timeouts.ts`; if a new constant is needed, add it there with its measured reason (WO-5).
3. **`tests/contract/m2-s8/published-links.test.ts` (C01 to C03).** One stack (`createStack('m2s8')`): one server, the default web, the `/`-ending web, the sub-path web, the C03 mutant web. The published note is created as in `ac10-c6` (PUT the item through the proxy with user1's session, then `POST /joplin-server/api/shares`), with a per-run marker in its body and a per-run title.
   - C02's variants as listed in the AC table, sent as raw paths with `tests/contract/support/http.ts` `request` (it sends the path verbatim; confirm in the record that Node did not normalise any of them, by reading the web container's access log for each). Assert per variant D5's invariant; pin the canonical `GET`/`HEAD` to 302; attach `c02-statuses.json` (variant, status, `Location`, content type, body length; never the body).
   - C03's Caddyfile: read `deploy/web/Caddyfile`, replace exactly the line `redir {$JOPLIN_SERVER_PUBLIC_URL}/shares/{re.share.1} 302` by `import joplin_server_proxy`, assert one replacement happened, write it to the stack's work dir, start the web with `startWeb({ caddyfile })`. Assert 200 and the marker on the canonical path.
4. RED run: `corepack yarn tsc -p tsconfig.json` and eslint on the new files show only the missing exports; record the output. Do not run the contract or E2E suites yet.

Commits: `test(e2e): M2-AC14 publish from the web UI (RED)` (both E2E files); `test(contract): M2-AC14 share redirect and NEG sweep (RED)`.

## WO-3 harness GREEN
1. `tests/e2e/support/shareLink.ts`: `shareIdFromLink` (pure).
2. `tests/e2e/support/publicFront.ts`:
   - `frontRequestFor` (pure);
   - `startPublicFront(serverPort)`: HTTPS on `127.0.0.1:0`, the certificate made as `coepProbe` makes it. **Move** the certificate code into one shared module (`tests/e2e/support/selfSigned.ts`) used by both; `coepProbe.ts` keeps its behaviour. Pipes method, path, query and body to the server; 421 for `null`; a hit log as plan D2;
   - `publishTest = base.extend<…>` with a worker `publicFront` (after `stack`; the server port from `stack.serverUrl`) and a worker `browser` override adding `--host-resolver-rules=MAP joplin.example.test:443 127.0.0.1:<port>` exactly as `coepTest` does (the project's launch arguments kept; Chromium only, else throw).
3. Page objects (`tests/e2e/support/pages/joplinWebApp.ts`): `NoteScreen.openPublishDialog()` (`menuAction('Publish/unpublish')`) returning `PublishDialog`, with `heading()`, `encryptionWarning()`, `copyShareableLink()` (presses the button, then waits until the "Links" header and at least one link are shown and the button is enabled again, bounded by the sync timeout), `links()` (texts of the link buttons under "Links"), `followLink(link)` (clicks it and returns the new `Page` from `context.waitForEvent('page')`), `close()`. Role-based locators; characterise the DOM once with the trace and say in the record which roles the link buttons have.
4. Run: the two unit files (green), `corepack yarn jest tests/unit/harness tests/integration/harness` (green), then `e2e_pre; T=40m run test-results/verify/m2-s8/wo3/h01.log corepack yarn playwright test tests/e2e/harness/public-front.spec.ts tests/e2e/harness/coep-probe.spec.ts` (both green: the shared certificate module changed nothing for M2-S7).

Commits: `test(harness): share link parser and public front for M2-S8`; `test(harness): publish dialog page object`.

**Stop:** `coep-probe.spec.ts` changes outcome; the server answers H01's ping with `Invalid origin` (the Host is not kept: fix the harness, never the expected value).

## WO-4 contract run and S1, S4
1. `T=60m run test-results/verify/m2-s8/wo4/contract.log corepack yarn test:contract tests/contract/m2-s8`. Expected: C01, C02, C03 green.
2. **S1** and **S4** (plan table), each a temporary edit, run with the same command (log `wo4/S1.log`, `wo4/S4.log`), each must fail where stated; revert with `git checkout`, `git status` clean after each.
3. **Stop and report (possible SE step):** any C02 variant returns the marker or a 200 HTML body; any C01 row has a different `Location` (for example `//shares`). Record the variant, status and the web access-log line; do not change the test.

## WO-5 E2E run and S2, S3
1. `e2e_pre; T=60m run test-results/verify/m2-s8/wo5/run1.log corepack yarn playwright test tests/e2e/m2-s8/`, then the same as `run2.log`. Both green. Record per test: duration, the `share-hop`, `clipboard` and any L20 annotations, the link target (new page expected).
2. **S2** and **S3** (plan table), temporary edits, logs `wo5/S2.log`, `wo5/S3.log`, each must fail at the stated step; revert, `git status` clean.
3. **Stop and report:**
   - "Publish/unpublish" is missing from the menu, the dialog shows an error, or no link appears: an upstream or configuration cause; attach the console and network logs (redacted) and the trace;
   - the link is not under `<origin>/joplin-server/shares/` (for example the server's public URL): upstream's link construction differs from the plan's reading; stop;
   - the new page lands on `just-one-client.html` or the app (L3 or the worker answered the navigation itself): a finding;
   - a 200 on the app origin in the link's page;
   - a third L20 occurrence in one run.

## WO-6 strategy, record, RU-16
1. `docs/testing/strategy.md` §4, a "Since M2-S8" bullet: `publicFront` and `publishTest` (D2), the shared self-signed certificate module, and the rule that a test following a link to the server's public URL uses the front, never `context.route`. Commit `docs(testing): public front stand-in (M2-S8)`.
2. **RU-16** at the head: `corepack yarn test:acceptance` (full), `corepack yarn lint`, `corepack yarn jest tests/unit/harness tests/integration/harness`; logs under `test-results/verify/m2-s8/ru16/`. All pass.
3. Append `## Results (QA executor, Pi arm64, <date>)` to `docs/test-plans/M2-S8.md`: per test ID the command, duration, log path and outcome; the RED logs; S1 to S4; the C02 status table; the annotations of WO-5; RU-16. Findings in `## Findings (executor)`. Commit `docs(test-plans): M2-S8 executor record`.
4. **HARD STOP** and report to the orchestrator: the commits, the per-test results, any finding.

---

# Part B: senior engineer (only if the planner writes an order after a WO-4/WO-5 stop)
None expected. If written, it names one failing test ID as the target, the `deploy/**` file to change, and the regression set (`tests/contract/m1-s4`, `tests/contract/m2-s8`, and the E2E specs the planner lists). The SE never edits `tests/**`; disagreements go under `## Disputes` in the plan.

# Part C: QA verify (after WO-6 and any Part B)
The planner checks the record, then: x64 rows from the e2e and ci runs on a head containing this branch (Q3), per-criterion verdicts appended to the plan, `git log --format='%h %s%n%b' -- tests/` shows no non-QA commit, Disputes resolved.
