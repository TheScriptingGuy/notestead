# ADR-0007: Test strategy and harness

## Status
**Accepted** at gate 1 (2026-10-04, tag `plan-approved-v1`), amended the same day, on 2026-10-16 for M1 as built, on 2026-11-29 (A5, ADR-0012: container CI on Ubuntu 26.04), and on 2026-12-01 (A6: Firefox is a non-gating characterisation), and on 2026-12-25 (A7: the contract layer runs as shards, E2E runs in its own job, and an aggregating job reads all results; per-shard timeouts and the re-shard trigger) (see Amendments). Proposed in Phase A (2026-10-03). The QA specialist owns and expands it in `docs/testing/strategy.md` once the plan is approved.

## Context
- **Upstream has no tests for the web build and no CI job builds it** (findings §1). Our suite is therefore the only gate between an upstream bump and the user's notes.
- **The user's plugin repo shows what to keep and what to fix.**
  - Keep: negative controls, "type like a user" helpers, a hand-written `jest.fn` mock module with a reset helper, fake timers with a pinned clock.
  - Fix: UI-only assertions, fixed sleeps, per-file isolation, logs never attached, x64 only.
- **Upstream patterns worth reusing as patterns:**
  - Playwright fixtures with a fresh profile per test and log attachment (`upstream:packages/app-desktop/integration-tests/util/test.ts`)
  - page objects built on `getByRole` (`…/models/*.ts`)
  - the CLI process tests (`upstream:packages/app-cli/app/cli-integration-tests.test.ts`, execa + `--profile`)

  We reuse them as patterns only, never by copying the code.
- **The Joplin Server test hooks** (`POST /api/debug {createTestUsers|clearDatabase}`, `JOPLIN_IS_TESTING=1`, `GET /api/ping`) were exercised in S2/S3.
- **S2 finding:** `APP_ENV=dev` is ignored by the `joplin/server:3.7.2` image, because its CMD runs env=prod and the env comes from `--env`. The working recipe is `node dist/index.js --env dev --env-file /dev/null`.
- **The Pi** has 8 GB and 4 cores, and the desktop session (Chromium, Claude) already uses ~2.5 GB.

## Decision
### Layers
| Layer | Scope | Tooling | Runs where |
|---|---|---|---|
| **Unit** | MCP tool handlers, body sanitizer, supervisor state machine and `SyncStrategy` scheduling, Data API client, config parsing, redaction | Jest + ts-jest. A hand-written mock Data API module (`tests/mocks/dataApi.ts`, `jest.fn` defaults plus `resetDataApiMock()`). Fake timers with a pinned clock. | every commit, Pi + CI |
| **Integration** | Supervisor ↔ real `joplin` CLI child process on a temp profile. No Joplin Server unless the test needs sync. Covers config import, server start/stop, token rotation, redaction, guards on the real REST API. | Jest + execa; temp profile per test | Pi + CI |
| **Contract** | Real HTTP between real components: a throwaway `joplin/server:<pin>` ↔ `web` proxy ↔ `headless` ↔ MCP | Jest + `podman`/`docker` CLI via a small `tests/stack` helper | Pi + CI |
| **E2E** | A real browser against the real `web` container (served bundle + proxy) with server and headless running | Playwright, Chromium (1 worker on the Pi) | Pi + CI |

**Contract suites:**
- **`proxy`:** the S2 checklist C1–C8 plus R1–R3, and since gate 1 C9/C10 and the tunnel-mode client-IP check with R5-neg (S6), including the negative controls (no Host rewrite → `Invalid origin`; passing `X-Real-IP` through → limiter bypass; `CF-Connecting-IP` from an untrusted peer → ignored). A fixture container at the trusted address stands in for cloudflared, so no Cloudflare account is needed in tests.
- **`rest-shape`:** snapshots of response *shapes* (keys and types, not values) for every route we use.
- **`mcp-upstream`:** `tools/list` snapshot of the upstream allow-listed tools (names, descriptions and input schemas).
- **`headless`:**
  - sync round trip
  - E2EE decrypt
  - search finds newly synced notes
  - attachments
  - no settings clobbered
  - `syncVersion` check

**E2E cross-surface flows** (the M1 walking skeleton grows into these):
- REST/MCP creates → web shows.
- Web edits → MCP `read_note` returns the edit.
- Conflict: both sides edit → conflict note visible on both.
- E2EE unlock in the web app.
- Plugin install (repo and `.jpl`), including the user's repeating-todos plugin.
- Offline reload; bundle upgrade.

### Fixtures and isolation
*Amended 2026-10-16: the E2E stack is one per run, the fixture is `headlessService`, and a serial rule applies. See Amendments (2026-10-16).*

- **`joplinServer`** (per worker): a container from the pinned tag, run with the command `node dist/index.js --env dev --env-file /dev/null` and `JOPLIN_IS_TESTING=1`.
  - The rate-limiter contract tests (M1-AC11) start a second server **without** `JOPLIN_IS_TESTING`.
  - **Per test:** a fresh user is created through the admin API (`admin@localhost`, created by `createTestUsers`). This isolates tests without restarting the server.
  - `clearDatabase` runs only in worker teardown.
- **`headless`** (per test that needs it): a fresh profile directory and a fresh supervisor process (integration) or container (contract/E2E). It is configured for the test's user.
- **`e2eeAccount`:** a CLI "other device" profile that runs `e2ee enable --password` **inside `joplin batch` together with `sync`** and seeds notes. S3 found that a standalone `e2ee enable` doesn't persist the key in CLI 3.7.1. The fixture also seeds a to-do with `todo_due`, a tag and an attachment, then syncs *(opt-in through `e2eeSeed.extras` since M2-S2; see Amendments (2026-10-16) A2)*. It is rebuilt per test (~9 s on the Pi, measured in S3), or once per worker for read-only tests.
- **`webApp`:** a fresh browser context per test (fresh OPFS/service worker), with a page object for the app. It is served on `127.0.0.1` (not `localhost`), because `environment.js` turns on dev mode for any origin containing "localhost" (`upstream:packages/app-mobile/web/public/environment.js:2`).
- **`mcpClient`:** `@modelcontextprotocol/sdk` client over streamable HTTP with the test bearer token.

### Rules (enforced by lint and the lead's process checklist)
- Assert on **data** through the Data API or MCP in addition to the UI.
- Use `expect.poll`/`waitFor` only. ESLint bans `page.waitForTimeout`, `setTimeout`-based sleeps in tests, `.only` and `.skip`/`test.fixme`.
- Every acceptance criterion with a meaningful failure mode has a **negative control**.
- **On failure, attach:**
  - server logs (`podman logs`)
  - supervisor logs (already redacted)
  - browser console
  - Playwright trace
  - Caddy access log (redacted)
- **No retries locally.** CI uses `retries: 1` with a flaky report, and a test that is flaky twice in a week becomes a bug.
- **Never point a test at the user's real server.** The harness refuses any `JOPLIN_SERVER_URL` that isn't a container it started.

### Where things run
- **CI (GitHub Actions):** `ubuntu-24.04` (x64) and `ubuntu-24.04-arm` (arm64) run lint, unit, integration, contract and E2E. *(Amended 2026-11-29, A5: the contract and E2E job, which starts podman stacks, runs on `ubuntu-26.04` and `ubuntu-26.04-arm`.)* The web bundle is built **once on x64** (ADR-0001) and both architectures consume it as an artifact.
- **Pi:** the same commands, one heavy job at a time, Playwright with `workers: 1`.
  - Locally, Playwright uses the installed Chromium (`~/.cache/ms-playwright`). An explicit `executablePath` is allowed when the revision differs, which S4 proved works.
  - CI uses the official multi-arch Playwright container image at the pinned Playwright version. *(Superseded 2026-10-16: Chromium is installed on the runner. See Amendments (2026-10-16).)*

## Alternatives considered
- **Reuse upstream tests as-is (run upstream's Jest/Playwright suites against our build).** Upstream has no web-build tests. Its lib tests are coupled to the monorepo (hard-coded `app-cli/tests` paths, findings §5), and the desktop Playwright suite targets Electron. Only the patterns transfer.
- **UI-only E2E (as in the plugin repo).** Brittle and blind to data loss. Rejected.
- **Mocked Joplin Server.** Fast, but it would not catch the proxy, CORS and origin behaviour that S2 showed to be the riskiest interface. A real server container is cheap (213 MB RSS; Caddy 12 MB; measured in S2).

## Consequences
- The contract and E2E layers need podman/docker. The Pi runs them serially and in full, but slowly (minutes).
- Per-test users keep the server warm and tests independent.

## Upgrade impact
- The suite is the bump gate (ADR-0005). Snapshot diffs in `rest-shape` and `mcp-upstream` make upstream interface changes visible in the bump PR, so they are never silent.

## Verification
- **S2:** the proxy checks are scripted and reproducible (`docs/spikes/S2/`).
- **S3:** the CLI integration patterns and timings.
- **S4:** Playwright on the Pi with OPFS/COEP.
- **M1 acceptance criteria:** the walking skeleton on both architectures.

## Amendments (2026-10-04, gate 1)
- The `proxy` contract suite gains C9 (Cloudflare Access headers not forwarded), C10 (`no-store, no-transform`) and the tunnel-mode client-IP test with negative control R5-neg (ADR-0002 rule 4, S6). Real-Cloudflare checks happen only in the user's manual smoke test (M5-AC11); automated tests never need a Cloudflare account.

## Amendments (2026-10-16, M1 as built)
These record deviations that the M1 reviews accepted "pending architect" (`docs/reviews/M1-S6-r1.md` C3, `M1-S8-r1.md` §5, `M1-closeout-r1.md` C2). The 2026-10-04 text above stays as history. Where they disagree, this section wins.

### A1. One compose stack per Playwright run (replaces the per-worker `joplinServer` and `clearDatabase` in worker teardown)
- **Playwright's globalSetup** (`tests/e2e/support/globalSetup.ts`) runs the real-server guard (M1-AC19). It then brings up **one compose stack for the whole run** (`tests/stack/`): `server`, `web`, a default E2EE account and its headless service. Every service must be `healthy` before any test starts, or the run aborts and names the service (M1-AC18 and its NEG). *(Note 2026-10-25, CI-M2-S2 F to H: for `headless`, "healthy" means its supervisor's `/healthz` returns 200, which happens only after the first sync and decryption succeed (`tests/stack/compose.headless.yaml`, M1-AC15).)* Its teardown removes everything the run created.
- **The workers never own the stack.** They attach to it through `NOTESTEAD_E2E_STACK` (worker fixture `stack`, which re-runs the guard). `joplinServer` stays a worker fixture, but it is a view of the shared server (`url`, `proxiedUrl`, `publicUrl`, `request`), not a container per worker.
- **`clearDatabase` is not used.** The whole stack is thrown away at the end of each run.
- **Reuse mode.** A `JOPLIN_SERVER_URL` that names a stack the harness started attaches to that stack and never tears it down. Any other value aborts before a request is made (unchanged rule).
- **Isolation stays per test.** Each test gets a fresh server user (`e2eeAccount`), a fresh headless compose project and profile volume (`headlessService`), and a fresh `BrowserContext` and OPFS (`webApp`). A test that needs a differently configured service gets its **own extra container** next to the shared ones. The example is `webWithoutHostRewrite` for the M1-AC21 NEG, which never touches the shared `web`.
- **The contract layer is separate and unchanged in spirit.** `jest.contract.config.js` uses one worker. Its globalSetup builds the images once, and suites start their own labelled containers (`tests/contract/support/`). Harness self-tests run an inner Playwright process with `tests/harness/playwright.selftest.config.ts` (`workers: 1`).
- **Why:** "healthy before any test starts" can only hold literally if the stack exists before the workers do, and one stack is cheaper on the Pi. Per-test users and per-test headless projects keep the tests independent.

### A2. The headless fixture is named `headlessService`
Playwright reserves `headless` for its own browser option, so a fixture with that name breaks the fixture types. Read every `headless` fixture reference in this ADR and in `docs/backlog/M*.md` as `headlessService`. It depends on `e2eeAccount`, re-registers the Data API token in teardown (a CLI restart rotates it), and attaches `supervisor.log` on failure. `dataApi` is built on it.

`e2eeAccount` currently seeds a folder and one note only, not the to-do with `todo_due`, tag and attachment that §Fixtures promises. QA adds those when the first story asserts on them (M2-S2/S3 or M4). Until then, tests must not assume them.

*Amended 2026-11-13 (M2-S2 as built, plan D7; `docs/reviews/M2-S2-r1.md`):* the seed extras exist since M2-S2 and are **opt-in**. The `e2eeSeed` option is `{ notes: number; extras?: boolean }`, and the default stays `{ notes: 1 }` (`tests/e2e/support/fixtures.ts`, `tests/stack/stack.ts` `SeedOptions`).
- **With `extras: true`,** the "other device" also seeds, in the same `batch` as the E2EE enable and sync: a to-do with `todo_due`, a tag on note 1 and a text attachment. They are validated by `M2-S2-SEED-01`.
- **Why opt-in:** the default seed stays byte-identical, so M1-S7 and M2-S1 keep their exact seeds (M2-AC2 compares the seeded bodies byte for byte, and an attachment link would change a body). The default seed also stays fast.
- **Rule:** a test that asserts on a to-do, tag or attachment from the seed sets `extras: true`. Tests on the default seed must not assume them. Read §Fixtures' "also seeds a to-do … then syncs" with this condition.

### A3. Serial rule for tests that disrupt shared services
- A test that **stops, restarts or reconfigures a shared service** of the run's stack (`server`, `web`, or the default headless service) must do one of two things. Either it runs in a **serial Playwright project** (its own `projects` entry with `workers: 1`, or `fullyParallel: false` plus `test.describe.configure({ mode: 'serial' })`, and with no other project running at the same time), or it brings up **its own containers or its own stack**.
- Prefer its own containers (the `webWithoutHostRewrite` pattern). Use the serial project only when the shared service itself is under test.
- **This already matters in CI.** `playwright.config.ts` sets `workers: 1` only locally. In CI (`CI` set) it uses Playwright's default worker count, which is more than one on the GitHub runners.
- In M1 no `tests/e2e` spec disrupts a shared service. The one test that stops the server, the M1-AC20 self-test (`tests/harness/selftest/attachments.spec.ts`), runs under the single-worker self-test config.
- **Enforcement:** the QA test plan names each disruptive test and how it is isolated, and the lead checks it in review. Writing a lint rule for this is not worth it yet.

### A4. CI installs Playwright's pinned Chromium on the runner (replaces "the official Playwright container image" in §Where things run)
- **As built** (M1-S8, `.github/workflows/e2e.yml`, step "Playwright's Chromium"): the contract and E2E jobs run directly on `ubuntu-24.04` and `ubuntu-24.04-arm`. They install the browser with `corepack yarn playwright install --with-deps chromium`. That is the browser revision that the repo's pinned `@playwright/test` (`package.json`, 1.59.1; 1.61.1 from A5) expects, with the OS packages from Playwright's own dependency list. It is the same revision the matching container image would carry.
- **`NOTESTEAD_CHROMIUM` is never set in CI.** With `CI` set, `tests/e2e/support/chromium.ts` uses the pinned Playwright browser and never falls back to another revision. The acceptance test `M1-S8-E07` checks that the workflow installs only Playwright's own Chromium and sets no `NOTESTEAD_CHROMIUM`. Locally, the S4 rule is unchanged: the installed revision, through `executablePath` when it differs.
- **Why not the container image:** the harness's globalSetup starts the stack with rootless podman compose. A job container can't host nested rootless podman unless we grant it privileges we must not grant (`docs/worklog/M1-S8.md` §ADR deviations).
- **Upgrade impact:** a Playwright bump changes the CI browser revision in the same commit, because it's tied to the lockfile. `--with-deps` also pulls apt packages at job time, which is a moving input. If that breaks a run, the fix is in CI, not in the product.
- **Verification:** M1-S8 X1–X9 on runs 38874722165 and 38881804121 (`docs/test-plans/M1-S8.md`). Both runners showed 3/3 E2E with no retry.

## Amendment A5 (Accepted by the user on 2026-11-29; DNS2-AC3, ADR-0012)
This amendment replaces the runner names in §Where things run and the Playwright version in A4.
- **Container CI runs on Ubuntu 26.04.** The `e2e.yml` job `test`, which is the only job that starts podman stacks or installs Playwright, runs on `ubuntu-26.04` (x64) and `ubuntu-26.04-arm` (arm64).
  - The reason: Ubuntu 24.04's podman 4.9.3 with aardvark-dns 1.4.0 loses DNS answers for 5 to 75 s, per nameserver and per client (DNS-2's AC2 finding). The Pi, on podman 5.4.2, shows none.
  - Jobs that start no containers (`ci.yml`, `web-bundle.yml`, the `bundle` job) may stay on `ubuntu-24.04`. The web bundle is still built once on x64 (ADR-0001).
- **A4 then reads:** the browser comes from `corepack yarn playwright install --with-deps chromium` at the pinned `@playwright/test` **1.61.1**. Ubuntu 26.04 needs Playwright 1.61 or later. Locally, the S4 rule is unchanged.
- **Detection:** the DNS-2 AC1 evidence step and the `dns-watch` probe stay in every run. A run whose AC1 block does not show podman 5.x and aardvark-dns ≥ 1.14 on both runners does not count as DNS-2 AC4 evidence.
- **Upgrade impact:** the runner label floats weekly. A podman change on the image shows up in the AC1 block, and any return of the stalls shows up in the probe's episodes and in the scan.

## Amendment A6 (2026-12-01, M2-S7 / M2-AC18: Firefox; **Accepted** by the user on 2026-12-01, O9)
**Finding** (M2-S7 "Results, part 2", commit `f4d161f`; logs `test-results/verify/m2-s7/wo7/`). The Pi ran Playwright 1.61.1 with its Firefox 151.0 (`firefox-1532`). M2-AC18-01 and -02 fail because the app never reaches the sync wizard within 180 s. The console shows:
- `OPFS syncer: xClose() async error`;
- `sqlite3_step() rc=-1` on `INSERT folders` and `INSERT logs`;
- `Startup failure … set up welcome utils`.

No assertion was changed. S6 proves that the project really runs Firefox. Two facts matter for reading it:
- **Upstream says Firefox works:** "It also runs in Firefox, but startup is slow" (`upstream:readme/apps/web.md:13` at `v3.7.21`). So this is a defect against upstream's own claim, not an unsupported browser.
- **Playwright's Firefox is a patched build**, not stock Firefox. Until stock Firefox reproduces the failure, we can't tell an upstream defect from an artefact of the automation build.

The worker's `respondWith() … non-Response value 'undefined'` is a separate, smaller upstream defect. When a fetch throws and nothing is cached, the handler returns `cache.match(request)`, which is `undefined` (`upstream:packages/app-mobile/web/serviceWorker.ts:184-193`). It only affects the connectivity check, which is allowed to fail (L15).

**Ruling:**
1. **No fix of ours.** Reuse-never-fork: we don't patch upstream's database layer or worker, and there is no shim we could add to a static bundle for an OPFS write failure.
2. **x64 evidence first, without a red job (answer to (a)).** On the M2-S7 branch, and later on `main`:
   - **The gated E2E step runs Chromium only:** `NOTESTEAD_FIREFOX: '0'` with `NOTESTEAD_FIREFOX_OFF_REASON: 'M2-AC18 Firefox is a non-gating characterisation (ADR-0007 A6)'`, which D5's gate already allows and records.
   - **A separate step `firefox-characterisation`** follows it, after the Firefox install step, with `continue-on-error: true` and `if: !cancelled()` plus the setup conditions. It runs `NOTESTEAD_FIREFOX=1 … playwright test --project firefox-smoke` against the same stack image. It writes its outcome (`passed`/`failed`, each test's first error line, Firefox version, runner) to the job summary and to `test-results/e2e/firefox-characterisation.json` in the artifact. It never changes the job's conclusion.
   - **The specs are unchanged.** They assert a working app: no weakened assertion, and no inverted "expect it to fail" test. A failure is visible every run and blocks nothing. A pass is flagged in the summary as **"Firefox passes: review L11 and M2-AC18"**, for the planner.
   - The Firefox install step keeps no `continue-on-error`. If Firefox can't even be installed, that is a CI defect, and the characterisation step reports `not-run` with the reason.
   - **The first push with this is the x64 evidence run.** It needs the user's approval as every branch push does. It may be pushed before O9 is answered, because it changes nothing on `main`.
3. **M2-AC18 (answer to (b); the rewording in `docs/backlog/M2.md`, accepted 2026-12-01):** the Firefox smoke is a **non-gating characterisation** on both runners in every e2e run, and its result is recorded per run.
   - Firefox is listed in **L11** as not working in our tests (ARCHITECTURE §9).
   - The stock-Firefox check joins the Safari manual checklist (M2-AC18-06).
   - The upstream issue is **U24**, a draft the user files once stock Firefox reproduces the failure.
   - **Promotion back to gating** is a later planner decision, after the characterisation passes in 3 consecutive e2e runs on both runners.
   - **Per runner (note, 2026-12-05, M2-S7 RU-17):** results and promotion are read per runner. After 3 consecutive `passed` records on `ubuntu-26.04` on `main`, the planner may propose gating Firefox on x64 only, with arm64 staying a characterisation (the planner's D14 amendment; the first x64 pass is e2e run 47067901271).
4. **Alternatives:**
   - Keep Firefox gated: CI stays red until upstream fixes it, so rejected.
   - Remove Firefox from CI: an upstream fix would go unnoticed, so rejected.
   - Tests that assert the failure: brittle, and they would pass on a half-broken app, so rejected.
   - Patch upstream: rejected (1).

**QA and ci-cd (once ruled, before O9):**
- QA amends D6, M2-AC18-03 and the gate rules for the two-step layout:
  - the E2E step does not require Firefox's success;
  - the characterisation step has `continue-on-error: true`, and that is its only allowed `continue-on-error` among the test steps;
  - its outcome file is uploaded.
- ci-cd implements it.
- The user accepted O9 on 2026-12-01, so the merge of M2-S7 no longer waits on it.

## Amendment A7 (2026-12-25, M4-CI1 rulings: contract shards and the E2E job)
This rules on Q1 and Q2 in `docs/test-plans/M4-CI1.md` (ADR-0004 R-S2 §10 scheduled the sharding). It is an architect ruling about CI layout. No test changes what it asserts, and nothing user-facing changes. GitHub runners only; the Pi is not involved.

**Context.**
- The last green run's contract layer took 74.6 min (x64) and 79.5 min (arm64), in one serial step with a 120 min limit.
- A full `e2e.yml` run takes about 2.5 h end to end.
- QA's two-shard split by story directory gives about 41 min per shard on arm64.

**1. Q1: E2E runs in its own job, one per runner, beside the contract shards. One aggregating job reads every job's results.**
- **The layout per runner** (x64 and arm64):
  - the contract shard jobs (`shard` × `runner`);
  - **one** E2E job (`runner` only, no shard dimension), which carries the E2E layer (`id: e2e`) and the Firefox characterisation (A6).
  - They run in parallel once the shared build has produced its artifacts.
- **Why not E2E inside one shard's job.**
  - That job would take about 87 min while its sibling takes 41, so the run would end with the slower of the two. A separate job brings the wall time down to about the longest single job (E2E about 46 min, a shard about 41 min).
  - A red E2E and a red contract shard then show as separate checks.
  - E2E keeps the same job shape whatever the shard map does.
- **The job summary and the upload gate read all jobs, through one aggregating job.** A final job `needs:` every contract shard job and the E2E job, with `if: ${{ !cancelled() }}`. It downloads their result artifacts (per W5, each name includes the shard or `e2e` and the runner) and:
  - builds the run's summary (`e2e-summary.ts`, over every shard's and E2E's `jest-results.json`);
  - evaluates whatever gate reads the results;
  - fails when any expected result artifact is missing. A shard that never produced results is a failure, not a smaller green.
- **QA's change:** W4 is narrowed to the separate-job form. The E2E step lives in a job without a shard dimension. E2E pinned to one shard (`matrix.shard == '<name>'`) becomes a NEG. QA adds a rule that the aggregating job `needs:` every shard and E2E job and fails on a missing artifact, with a NEG.

**2. Q2: AC2's 80 min is a measurement on the merging run, not the step limit. The limit is 90 min per shard, and the re-shard trigger is 70 min measured.**
- **Why not a hard 80.** A step cut off at its limit fails the run and hides the files it hadn't reached (`ci-step-budgets.md`, the 75.2 min cut-off). Growth then shows up as a red run, not as a warning.
  - The existing pattern for the unsharded layer kept the limit (120) well above the trigger (105), so growth is seen before it breaks anything. Shards keep that pattern.
- **The values:**
  - **Each shard's contract step:** `timeout-minutes: 90`. That is about twice today's 41 min. It catches a hung run in half the old limit without cutting healthy growth short.
  - **The re-shard trigger:** a measured shard step time of **70 min** on any runner. The ci-cd-specialist records it in `ci-step-budgets.md` and rebalances or adds a shard before the next story merges.
  - **AC2** stays as written: under 80 min on the run that merges M4-CI1, measured from the job's step timings and recorded.
  - **The E2E job:** its own limit, the E2E step's current limit carried over unchanged.
  - **Each job's `timeout-minutes`** is recomputed from its steps, per the CC-contract-budget comment.
- **QA's change:** W6 becomes "each shard's contract step has `timeout-minutes` present and ≤ 90". AC2's 80 min is checked as CI evidence on the merging run, not by W6.

**Alternatives considered.**
- **Reuse the current layout (one serial contract step).** It fits today (74–80 of 120 min), but it leaves no headroom for the rest of M4 and keeps the 2.5 h turnaround. The sharding was scheduled for that reason (R-S2 §10).
- **Q1: E2E pinned to one shard.** Rejected (§1).
- **Q2: a hard 80 min limit.** Rejected (§2).
- **More than two shards now.** Not needed. Each extra shard repeats about 1.5 min of setup and one runner slot. The 70 min trigger decides when a third one is due.

**Consequences.**
- `e2e.yml` gains the shard matrix, the E2E job and the aggregating job. That is the ci-cd-specialist's implementation in M4-CI1.
- QA narrows W4, adjusts W6 and adds the aggregator rule.
- `docs/backlog/M4.md` notes this under M4-CI1.

**Verification:** `CS-07`/`CS-08` with the amended W rules; AC2's measured times on the merging run.

