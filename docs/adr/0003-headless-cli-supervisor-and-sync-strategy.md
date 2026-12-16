# ADR-0003: Headless Data API = pinned `joplin` CLI under a Node supervisor, with a pluggable `SyncStrategy` (default: stop-the-world)

## Status
**Accepted** at gate 1 (2026-10-04, tag `plan-approved-v1`), amended on 2026-10-16 with the sync-success rule as built in M1-S5, and on 2026-12-16 with the M3-S1 rulings A2–A5 (see Amendments). A2 adds one direct, authenticated Joplin Server call, which the user accepted on 2026-12-16 as an exception to the "indirectly through upstream's client" rule (ARCHITECTURE §14.3 O14). Proposed in Phase A (2026-10-03).

Spike S3 (`docs/spikes/S3-headless-sync-strategy.md`):
- Stop-the-world: **GO-WITH-CONDITIONS**, ~16–19 s outage per cycle on the Pi.
- TUI under a PTY: **NO-GO** as a default.

## Context
- **The npm CLI (`joplin@3.7.1`) runs the desktop's Data API.** `joplin server start` runs the same `ClipperServer` + `Api` as desktop (`upstream:packages/app-cli/app/command-server.ts`; `packages/lib/ClipperServer.ts`).
  - It binds `127.0.0.1` only (`ClipperServer.ts:280`).
  - Its port comes from `api.port`.
  - Its token is `api.token`, accepted only as `?token=`.
  - `--quiet` silences console info, but `log-clipper.txt` still receives every request URL (`:215`).
- **In command mode the CLI has a dummy GUI,** so `hasGui()` is false (`upstream:packages/app-cli/app/app.ts:223, 412-433`). These GUI-gated services therefore **don't run**:
  - recurrent sync (`reg.setupRecurrentSync`)
  - the decryption worker
  - resource auto-download
  - search-index updates on note changes (`SearchEngine.scheduleSyncTables` on `NOTE_UPDATE_ONE`)
  - `RevisionService`

  The gates are in `upstream:packages/lib/BaseApplication.ts:428-438, 491-493, 615-620`. The search index is synced at startup. `SearchEngine.search()` doesn't sync tables first (`SearchEngine.ts:810`).
- **`joplin sync`** (`command-sync.ts`):
  - takes a per-profile lock in `os.tmpdir()`
  - runs `ShareService.maintenance()`
  - syncs
  - in command mode downloads all resources (`ResourceFetcher.fetchAll()`)
  - **never** starts the decryption worker

  `--upgrade` would upgrade the sync target (forbidden by ADR-0005).
- **`joplin e2ee decrypt --force`** runs the `DecryptionWorker` until done. It doesn't prompt with `--force` (`command-e2ee.ts:55-80`). It finds the password in the `encryption.masterPassword` setting (`e2ee/utils.ts:142`).
- **Each CLI command loads settings at start and saves them at exit** (`app.ts:428-430`: `Setting.saveAll()`). Two processes on one profile at the same time can overwrite each other's settings (findings §3).
- **`config --import` reads JSON from stdin** (`command-config.ts:21`). Secrets therefore never need to be on a command line.
- **The CLI has no plugin support.** It does not run upstream's AlarmService either (alarms are per-device anyway).

## Decision
1. **`packages/headless`: a TypeScript supervisor.** The container runs it with a reaping init (`--init`/tini as PID 1). It spawns the CLI as **direct children** and reaps them. S3 found that an orphaned `server start` becomes a zombie under a non-reaping PID 1 and hangs the stop phase. that owns one CLI profile (`/data/profile`, mode `0700`) and runs the pinned CLI (`node_modules/.bin/joplin`, from our lockfile) **only as child processes, through public commands**: `config --import`, `sync`, `e2ee decrypt --force`, `server start --quiet`, `version`. It never `require`s CLI or `@joplin/lib` internals.
2. **A `SyncStrategy` interface** isolates how sync happens:
   ```ts
   interface SyncStrategy {
     start(): Promise<void>;                     // bring the Data API up (initial sync first)
     requestSync(reason: 'timer'|'write'|'manual'): Promise<SyncResult>; // coalesces
     withApi<T>(fn: (api: DataApiClient) => Promise<T>): Promise<T>;     // queues during outages
     status(): SyncStatus;
     stop(): Promise<void>;
   }
   ```
   - **Default: `StopTheWorldStrategy`.** Under one mutex, one cycle is:
     1. queue new API calls and drain in-flight ones
     2. SIGTERM `server start`
     3. `joplin sync`
     4. `joplin e2ee decrypt --force`
     5. `server start --quiet` with a fresh token
     6. wait for `/ping`
     7. release the queue
   - The restart is also what refreshes the search index and loads new master keys.
   - **Triggers:** a timer (`SYNC_INTERVAL`, default 300 s), a debounce after write calls (default 30 s), and `sync_now`.
   - **Outage (S3, Pi, small delta):**
     - stop 5–9 ms
     - `sync` 6.0–7.4 s
     - `e2ee decrypt` 4.8–6.0 s
     - start until `/ping` 5.0–5.2 s
     - **total 15.8–18.6 s**

     Each CLI process start costs ~4.5 s on the Pi. The outage is reported by `/status` (`outageMsP50/P95`).
   - **Search readiness:** after `/ping`, the upstream search index catches up ~10 s later (`SearchEngine.scheduleSyncTables` 10 s timer). The supervisor reports `searchReady` separately and holds `search_notes`/`/search` calls until it is true.
3. **Rejected as a default by S3 (kept as a documented experiment only):** run the CLI's interactive mode (`joplin` without a command, which gives `hasGui() = true` and therefore desktop-like services) under a pseudo-terminal. Start the API with `:server start --exit-early` and trigger sync with `:sync`. S3 showed that the API does stay up and the in-process services do run (DecryptionWorker, FTS indexing). But keystroke injection was unreliable: the first attempt misparsed the commands, and in the second `:sync` silently didn't run. There is no machine-readable status. NO-GO.
4. **Not adopted: in-process hooks into CLI internals** (`reg.setupRecurrentSync`, `DecryptionWorker.instance()`, `SearchEngine.scheduleSyncTables`). This would mean a Node host that `require`s `joplin/app/*` and `@joplin/lib` services. It is reconsidered only if the stop-the-world outage proves unacceptable to the user, and then only behind `SyncStrategy` with a dedicated contract suite.
5. **Opt-in Data API gateway** (`DATA_API_GATEWAY=true`): the supervisor exposes the **same REST Data API** (same routes and shapes) to LAN clients through `web` at `/api/*`.
   - It authenticates with a separate **gateway token** (header, or `?token=` for drop-in compatibility with existing Data API clients) and swaps it for the internal `api.token`.
   - Requests during cycles are queued.
   - `POST /notes` bodies referencing `file:` are rejected by default (ADR-0008).
   - This is how the stack delivers "the same REST API the desktop app exposes" without exposing the CLI's port or token.
6. **Configuration** comes from env plus secrets:
   - `JOPLIN_SERVER_URL` (internal path via `web:8089`), the username
   - the secrets `joplin_password` and `e2ee_master_password`
   - the `mcp_token` and `gateway_token` secrets
   - `SYNC_INTERVAL`, `WRITE_DEBOUNCE`, `CYCLE_QUEUE_TIMEOUT`

   They are applied through `config --import` on stdin at every start (idempotent). There is a `/healthz`, plus `/status` on the backend network only.

## Alternatives considered
- **Reuse upstream as-is: `joplin server start` alone.** It never syncs, never decrypts and doesn't index new notes (see Context). It is not a usable service on its own.
- **Reuse the community pattern: `joplin sync` in a loop next to a live `server start`** (jspiers/headless-joplin, gelse/joplin-mcp, jordanburke/joplin-mcp-server).
  - Two processes save settings to the same profile concurrently, so `sync.9.context` and `syncInfoCache` can be clobbered.
  - The serving process never loads new master keys and never re-indexes.
  - Rejected. The anti-pattern is reproduced as a negative control (M3-AC16).
- **TUI under a PTY by default.** No outage, but it is fragile: screen-driven automation, error messages that aren't machine-readable. Opt-in only (see Decision 3).
- **In-process hooks into internals.** No outage, but it couples us to private APIs that change without notice. Deferred (see Decision 4).
- **Build our own Data API on `@joplin/lib`.** That re-implements upstream, and it is unnecessary.
- **Upstream-first fix** that would remove the shim: a CLI `server start --sync-interval N` (or honouring `sync.interval` in server mode) that runs `setupRecurrentSync` + `DecryptionWorker` + `scheduleSyncTables` while serving, plus an `api.bindHost` setting and header token auth. When upstream ships it, a new `SyncStrategy` (`UpstreamDaemonStrategy`) replaces stop-the-world without changing anything else.

## Consequences
- **The REST API, gateway and MCP are briefly unavailable during each cycle,** ~16–19 s on the Pi, i.e. ~5–6 % of the time at the 300 s default. Requests queue, so callers see added latency rather than errors (bounded by `CYCLE_QUEUE_TIMEOUT`, default 60 s).
- **Search reflects REST-created notes only after the next cycle** (limitation L6). The supervisor debounces a cycle after writes to shorten this window.
- **Each cycle costs three CLI process starts** (CPU on the Pi, see S3).
- **The CLI profile holds plaintext secrets and decrypted data** (ADR-0008).

## Upgrade impact
- **The interfaces consumed are CLI commands and flags**, the settings keys `sync.*`, `encryption.masterPassword`, `api.token`, `api.port`, `mcp.enabled` and `ai.tool.*.enabled`, and the files `clipper-pid.txt` and `log-clipper.txt`.
  - *Amended 2026-10-16:* also the `locale` setting, the `Completed:`/`Last error:` report lines of `joplin sync`, and the Joplin Server's public `GET /api/ping` response. See Amendments (2026-10-16).
- **The `headless` contract suite detects drift on every bump:** sync round trip, decrypt, search freshness, settings integrity, token rotation and `syncVersion` guard.

## Verification
- **S3:** CLI install on arm64, E2EE decrypt with `encryption.masterPassword` (non-interactive), search freshness, settings integrity, outage per cycle, internal-network egress.
- **Backlog:** M1-AC14–17, M3-AC1–16.

## Amendments (2026-10-16, M1 as built)
This records the sync-success rule from M1-S5 (`docs/worklog/M1-S5.md` §How sync success is detected). Review `docs/reviews/M1-S5-r1.md` finding 2 accepted it pending the architect, and `docs/reviews/M1-closeout-r1.md` C2 asked for it. The text above stays as history.

### A1. How the supervisor decides that a `joplin sync` succeeded
**The problem.** `joplin sync` (CLI 3.7.1) exits 0 even when the sync failed, and upstream leaves "retryable" network errors out of its report (`upstream:packages/lib/Synchronizer.ts`, the `fetchRequestCanBeRetried` branch of the catch in `start()`; `command-sync.ts` never sets an exit code). For example, against a target that refuses every connection it retries for about 2 minutes and then prints only `Completed: … (112s)` (`docs/test-plans/M1-S5.md` §Findings). Neither the exit code nor the output alone proves that the sync worked.

**The decision.** The verdict lives in `packages/headless/src/syncOutcome.ts`, behind `SyncStrategy`, and it **fails closed**. A sync counts as successful only if all of these hold:
1. The sync target's public `GET <JOPLIN_SERVER_URL>/api/ping` returns HTTP 200 with `{"status":"ok",…}` **right before** the sync. If it doesn't, no sync is started.
2. The `sync` process exits with code 0, not from a signal.
3. Its output has **no `Last error:` line**. This line carries non-retryable errors such as authentication or HTTP failures and an unreachable network.
4. Its output **has the report's `Completed:` line**, matched as `(^|\s)Completed: `, because the report can put it mid-line.
5. The same `/api/ping` returns `ok` again **right after** the sync.

**Making the output stable.** `config --import` sets `locale` to `en_GB` on every start, so the report strings don't depend on `LANG`.

**What follows from the verdict.** `e2ee decrypt --force` must then exit 0 before `server start`. This is a separate requirement, not part of the sync signal. Accounts without E2EE are an open architect decision, tracked in STATUS: `decrypt --force` exits 1 there.

The supervisor reports `ready` only after a successful verdict, decrypt, and the Data API's `/ping` returning `JoplinClipperServer`. In M1 a failed attempt is logged with its reason and retried after 30 s, with the state left at `starting`. M3-AC1 replaces this with backoff and `degraded`, and it should treat an authentication `Last error:` as non-retryable.

**Rejected signals:**
- The `sync.9.context`/`syncInfoCache` settings. They live in the profile's SQLite `settings` table, so reading them means an internal schema or a CLI command outside Decision 1's list. After a restart they also still hold the old value.
- The CLI's `log.txt`, whose message texts are internal.

**Residual window.** The rule can be fooled by a target that drops out and comes back strictly inside one sync, so that retryable errors are swallowed and both pings succeed. The next cycle repairs the data, but the initial `ready` can come too early in that case. This is accepted for M1. M3-AC1 adds a contract case in which `/api/ping` answers while the sync routes fail, and `ready` must never be reported.

**Upgrade impact.** This rule adds three consumed upstream interfaces:
- the Joplin Server `GET /api/ping` response shape;
- the English `Completed:` and `Last error:` report lines of `joplin sync`;
- the `locale` setting key and its value `en_GB`.

If a CLI bump rewords or re-localises the report, or changes the ping shape, the supervisor never becomes ready. That is fail-safe, not silent: the M1-S5 `headless` contract suite (`ac14`/`ac15`, with `ac15-neg`) and `packages/headless/src/syncOutcome.test.ts` fail on the bump. Whoever does the bump should check these strings first when the headless suite times out waiting for `ready`.

**Upstream-first.** If `joplin sync` exited non-zero, or printed the error, on any failed sync, retryable network errors included, conditions 1, 3, 4 and 5 could go. The verdict would then reduce to the exit code. The orchestrator files this proposal (STATUS, M1-S5 follow-ups).

**Verification:**
- `packages/headless/src/syncOutcome.test.ts` (unit, every branch);
- M1-AC15 and `ac15-neg` (contract: a refused target never reaches `ready` within 300 s), on arm64 and x64 (`docs/test-plans/M1-S5.md`, CI run 38881804121).

## Amendments (2026-12-16, M3-S1 rulings)
These answer Q1–Q5 of `docs/test-plans/M3-S1.md` §Questions. Q5 (the reaping init) is recorded in ADR-0006. Upstream sources are read at the pins in `upstream/joplin-version.json`: tag `cli-v3.7.1` for the CLI and `@joplin/lib`, tag `server-v3.7.2` for the server.

### A2. An authenticated pre-check closes the "ping answers, sync fails" case (Q3)
**Status:** accepted by the user on 2026-12-16 (O14) as a narrow exception to CLAUDE.md's rule that the Joplin Server sync API is used only through upstream's client. The exception covers this one request (`POST /api/sessions` for the target check) and nothing else.

**What the CLI offers: nothing that works.** No public CLI signal tells a sync whose requests all failed with retryable errors from a good sync that had nothing to do:
- `Synchronizer.start()` records an error in the report only when `!shim.fetchRequestCanBeRetried(error)` (`upstream:packages/lib/Synchronizer.ts:1245-1248`). `ECONNRESET`, `network timeout` and `Network request failed` count as retryable, and so do `EAI_AGAIN`, `ETIMEDOUT` and `ECONNREFUSED` (`upstream:packages/lib/shim.ts:253-290`). Such errors reach only `logger.error` (`Synchronizer.ts:1236`), and the CLI's logger writes only to `log.txt`: the console target is added for `appType === 'desktop'` only (`upstream:packages/lib/BaseApplication.ts:795-800`).
- The report then has a `Completed:` line and no `Last error:` (`Synchronizer.ts:216-230`). `command-sync.ts` never sets an exit code (`upstream:packages/app-cli/app/command-sync.ts:168-272`). That is exactly what QA's `ac1-ping-only` observed: 28 reset `POST /api/sessions` requests and `Completed: … (111s)`.
- `SyncStartOptions.throwOnError` would surface the error (`Synchronizer.ts:62`, `:418`, `:1215`), but the CLI never sets it.
- No other public command checks the target. `status` reads local tables only (`command-status.ts`, `ReportService.status`). `share list` calls `ShareService.maintenance()`, which swallows errors (`upstream:packages/lib/services/share/ShareService.ts:659-684`). `export-sync-status` is hidden and local. The `checkConfig` probe (`upstream:packages/lib/SyncTargetJoplinServer.ts:83-145`) isn't reachable from the CLI, and `require`ing it would break Decision 1.
- `log.txt` stays rejected (A1): its text is internal and it can hold note titles.

**Decision.** Before every `joplin sync` (the initial one and every cycle), the supervisor checks the target in two steps, and it fails closed:
1. **The A1 ping.** `GET <JOPLIN_SERVER_URL>/api/ping` returns 200 `{"status":"ok",…}`. This is unchanged.
2. **A session probe.** `POST <JOPLIN_SERVER_URL>/api/sessions`:
   - Headers `Content-Type: application/json` and `Accept: application/json`; body `{"email":<sync.9.username>,"password":<joplin_password secret>}`; a 15 s timeout; `redirect: 'manual'`.
   - It passes only on HTTP 200 with a JSON body whose `id` is a non-empty string. This is the same request upstream's client sends first (`upstream:packages/lib/JoplinServerApi.ts:103`), on the same base URL (`sync.9.path`), so it travels the same route as the sync: the `web` proxy and the user's front.
   - The server side is `upstream:packages/server/src/routes/api/sessions.ts:20-37`. The route is public and goes through `limiterLoginBruteForce`.

**The verdict** (`syncOutcome.ts`): A1 condition 1 becomes "ping **and** session probe pass". Conditions 2–5 are unchanged, and the post-sync check (condition 5) stays **ping only**, to keep the login budget below.

**Where the check runs in a cycle.** It runs before the CLI server is stopped. A cycle whose check fails is skipped: the Data API keeps serving, the state stays `serving`, and the failure backoff (A3) applies. A target that is down then never causes an outage. M3-AC3's order is reworded to match.

**Interface for the SE.** The strategy's existing `pingTarget` seam becomes `pingTarget(phase: 'before' | 'after') => Promise<ProbeResult>`.
- The default for `'before'` runs ping, then the session probe. The default for `'after'` runs the ping only.
- An injected `pingTarget` replaces both defaults. QA's unit and integration tests inject a zero-argument function, so they never reach the network and don't need to change.
- The probe goes in `probes.ts`, next to `pingSyncTarget`, with its own `FetchLike` parameter for unit tests.
- `ProbeResult.detail` carries a classification: `unreachable:<code>`, `http:<status>`, `auth:403` or `rate-limited:<retry-after s>`.

**Security** (ADR-0008 holds; nothing new leaves the container):
- The password goes only to `JOPLIN_SERVER_URL`, the destination the CLI already sends it to, over the same internal network. It's read from the in-memory config, never put in argv or env, and never logged.
- The returned session `id` is a bearer credential. It's discarded at once: never stored, never logged, never reused.
- The supervisor logs the method, the path `/api/sessions`, the status and the error code. It never logs headers or bodies. `JOPLIN_SERVER_URL` already has no query and no userinfo (`config.ts`), and the log line still goes through `redact.ts`.
- The Data API token is not involved.
- Session rows expire server-side after 12 h (`upstream:packages/server/src/models/SessionModel.ts:10`). There's no API logout route at server 3.7.2, so we leave them to expire, as upstream's clients do.

**Login budget.** The server allows 10 session logins per minute per client IP, counting every request, not only failures (`upstream:packages/server/src/utils/request/limiterLoginBruteForce.ts`, `bruteForceLimiter.ts`). The client IP is `X-Real-IP`, which our `web` proxy sets per client (`deploy/web/Caddyfile`, `upstream:packages/server/src/utils/requestUtils.ts:166-169`).
- A cycle costs 2 logins: the probe and the CLI's own login. The trigger scheduler (M3-S2) therefore starts cycles at least 30 s apart, which keeps normal operation at ≤ 4 logins per minute.
- `requestSync()` itself (M3-S1) doesn't throttle.
- Restart attempts after crashes aren't spaced (backoff 1, 2, 4, 8, 16 s), so a crash loop can reach the limit (5 attempts × 2 logins in ~31 s). The 429 that follows delays only the headless itself, because the limiter is keyed per client IP. The user's other devices are unaffected as long as the user's front keeps our `X-Real-IP`.
- A 429 from the probe is a failure, not a crash. The next attempt waits `max(backoff, Retry-After)`.
- The throwaway test server sets `JOPLIN_IS_TESTING=1`, which disables the limiter, so the spacing is a unit-tested property (M3-AC3).

**Residual window (narrowed).** A1's accepted window is unchanged in kind: the routes fail after the probe, stay unreachable for the rest of the sync, and the post-sync ping still answers. The next cycle's probe catches it, so the delay is at most one cycle. The case `ac1-ping-only` tests (the routes broken before the sync) is now detected.

**Rejected:**
- **A post-sync session probe as well.** It makes 3 logins per cycle. Restart attempts after crashes (backoff 1, 2, 4, 8 s) aren't spaced, so a crash loop would cross upstream's 10 per minute well before `degraded`. The window it would close is the one A1 already accepts.
- **Timing heuristics** (a failing sync takes ~2 min of retries). A slow server or a large delta looks the same.
- **A sentinel item checked through `joplin status`.** It writes into the user's data, and it can't tell a no-op sync apart.
- **Accepting the case as undetectable** (record it as a known limitation and turn `ac1-ping-only` into a test that documents it, the L6 pattern). A1 promised the contract case, and the user chose detection by accepting O14 on 2026-12-16.

**Upstream-first (replaces A1's proposal, which is more precise now).** U32: give `joplin sync` a non-zero exit code when the synchronizer caught any error, retryable ones included, for example by passing `throwOnError` (or a new `failOnError`) from `command-sync.ts` and by tracking `hasCaughtError` (`Synchronizer.ts:1206`). With that, the session probe, the pings and the report-line parsing could all go. The draft lives in ARCHITECTURE §10.1; the user files it.

**Upgrade impact.** This adds one consumed interface: `POST /api/sessions` (request `{email,password}`, response `{id,user_id}`). It's the first call every Joplin client makes and has been stable since server 2.x (reuse map row 2, stability **High**). If it changes, the supervisor never becomes ready: fail-safe and visible. Detection: the M1-S5 `ac14`/`ac15` contract cases (ready through a real server) and `ac1-ping-only` with its pass-mode positive control.

**Verification:** `ac1-ping-only` (contract, never ready behind the ping-only proxy; positive control ready in pass mode); unit tests of the probe in `packages/headless/src/probes.test.ts` (200 with an id passes; 200 without an id, 403, 429 with Retry-After, 5xx, reset and timeout fail with the right `detail`; no password, session id or body in any log line, NEG: a planted marker in the password is searched for in the output); M3-AC3 (the check before stopping the server, the 30 s spacing).

### A3. Crash versus failure, and what `degraded` does (Q1, Q2)
- **Q2: QA's Interpretation 1 is confirmed.**
  - A **crash** is a CLI child that ends with a non-zero code, or by a signal the supervisor didn't send, or a `server start` that ends without being stopped.
  - A **failure** is an attempt that ends without a crash and without success: the target check fails (A2), the sync verdict is negative (A1), or a probe times out.
  - Failures and crashes share one backoff, `min(2^(n-1) s, 60 s)`, reset by a successful attempt. **Only crashes count toward `degraded`**: 5 in any 120 s window. A sync target that is down or misbehaving only backs off, however long it lasts. Before the first success the state stays `starting`/`syncing`. While serving, a failed cycle is skipped (A2) and the Data API keeps serving the last good data. `/status` (M3-S5) reports the last failure and the age of the last good sync.
- **Q1: `degraded` recovers by itself.**
  - In `degraded` the supervisor stays up, keeps `/healthz` at 503 `{"state":"degraded",…}`, and makes at most one attempt per 60 s.
  - An attempt that succeeds (the Data API serves) returns it to `serving`, sets `/healthz` back to 200 and clears the crash window.
  - Reasons: the typical crash cause on the Pi (an OOM kill under the container memory limit) is often transient. Podman restart policies don't act on a running container, and a healthcheck only reports, so "wait for a restart" would need an operator for a fault that has gone away. At one attempt per 60 s the loop can't burn resources.
  - A crash during `degraded` keeps it there.
  - Later degraded *reasons* that need an operator (`e2ee-password`, M3-AC5; `sync-auth`, A4) use the same at-most-once-per-60 s retry. Retrying is cheap, and it recovers when the fix is made on the server side.

### A4. Authentication failures (Q4)
**The text is derived from the source, not measured.**
- A wrong email or password makes the server throw `ErrorForbidden('Invalid email or password')` (403, `upstream:packages/server/src/models/SessionModel.ts:50`).
- The client turns the JSON `error` into a `JoplinApiError` with that message (`upstream:packages/lib/JoplinServerApi.ts:278-281`). `Synchronizer` adds it to the report as non-retryable, and `reportToLines` prints `error.toString()`. So CLI 3.7.1 prints `Last error: Error: Invalid email or password`, possibly mid-line, because the report lines are joined with spaces (`command-sync.ts:185-188`).
- Variants:
  - an account with MFA: `Error: Invalid authentication code` (`SessionModel.ts:53`);
  - an application ID used as the username: `Error: Invalid application or application password` (`upstream:packages/server/src/models/ApplicationModel.ts:176`);
  - a rate-limited login: `Error: Too many login attempts. Please try again in N seconds.` (429).

**Decision: the supervisor doesn't match on this text.**
- A `Last error:` line of any kind keeps failing the verdict (A1 condition 3), as today.
- Authentication is classified from the A2 probe's **HTTP status** (`403` → `auth:403`). A status code is a more stable interface than an English message, and the probe sees it before the CLI does, without starting `joplin sync`.
- No new consumed string.

**Story placement.**
- M3-S1 needs nothing beyond A2: a 403 is a failure like any other (A3) and backs off.
- Classifying it as `degraded` with reason `sync-auth` is new criterion **M3-AC18 in M3-S4** (secrets and configuration). A wrong `joplin_password` secret is a configuration error, and that story already owns the secret files. M3-AC18 measures the real 403 against the throwaway server.

### A5. Seams fixed by these rulings (for QA and the SE)
- `pingTarget(phase)` (A2). The state names stay as in the AC.
- A `degraded` `/healthz` body may carry `reason` (`crash-loop`, and later `e2ee-password`, `sync-auth`). Tests assert `state`, and `reason` only where an AC names it.
