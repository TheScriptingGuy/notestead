# ADR-0003: Headless Data API = pinned `joplin` CLI under a Node supervisor, with a pluggable `SyncStrategy` (default: stop-the-world)

## Status
**Accepted** at gate 1 (2026-10-04, tag `plan-approved-v1`), amended on 2026-10-16 with the sync-success rule as built in M1-S5, and on 2026-12-16 with the M3-S1 rulings A2–A5 (see Amendments), and A6 (2026-12-16, Q6: health and availability during cycles), and on 2026-12-18 with the M3-S2 rulings A7 (interval ranges, the drain bound, probe logging, the gateway's 503, the minimal `/status`) and the M3-S2 VERIFY rulings A8 (serve-back whenever an attempt after the first success ends with no server running; the timer's origin; the `Retry-After` cap; the `CYCLE_QUEUE_TIMEOUT` range), and on 2026-12-18 with the M3-S3 rulings A9 (attachment blobs fetched by the serving process, with M3-AC5's wording decided by the user as O16 = A: a read of a pending attachment file waits for it, at most `CYCLE_QUEUE_TIMEOUT`; `searchReady`; the `e2ee-password` and `e2ee-decrypt` classification; an optional master-password secret for accounts without E2EE; restart after fixing a secret), and on 2026-12-19 with A10 (MCP part decided by the user as O17 = A; the M3-S3 follow-up D2: decrypt failures that are not about keys; `degraded` is a signal, not a gate; encrypted items on our surfaces), and A11 (M3-S4 rulings: `sync-auth` while serving reads 503; only Joplin Server's JSON 403 is `sync-auth`; `log-clipper.txt` is never relayed; `crash-loop` reason placed in M3-S5), and A12 (M3-F4 rulings: the Data API port moves from 41184 to 8091, outside the kernel's ephemeral range; a startup check warns when an operator's range covers it). On 2026-12-20 it was amended with A13 (M3-S5 rulings: the `syncVersion` guard reads the installed `@joplin/lib` and exits 3 whenever it can't confirm the pin, checked by a `joplin version` contract oracle; the meaning of the `/status` fields; which `degraded` reason applies, and a configuration reason that ends when its own step passes). On 2026-12-21 it was amended with A14 (M3-S6 rulings: the gateway forwards only the documented Data API routes, authenticates every request before reading its body, drops CORS, caps bodies at 10 MiB and multipart uploads at 100 MiB, rejects every `file:` in the guarded fields after HTML and URL decoding, and logs no query; whether it is reachable through a front proxy is the user's decision O19; M3-S6 is split into S6a, S6b and S6c), and later that day with A15 (the user's O19 = B: the gateway is LAN only, judged by the TCP peer against `TRUSTED_PROXIES`; `http(s):` downloads in `POST /notes` are left to egress confinement, limitation L32; a 160 MiB in-flight body budget and the CLI's `TMPDIR` on the data volume, new story M3-S6d; I-S6-16 confirmed). On 2026-12-22 it was amended with A16 (the M3-S6b r1 B1 ruling: the `file:` guard's normalisation becomes a superset rule, stated as a principle, implemented as a repeated round of removal, HTML decoding and percent-decoding with a 16-round bound; a non-string value is checked as its JSON and its `String()` text; the pin-bump review procedure when the `fg10` oracle fails). Later that day it was amended with A17 (the M3-S6c rulings: a front-proxied `/api` request never enters the gateway route, so its answer is the static handler's, equal in every header but `Date`; a two-entry `TRUSTED_PROXIES` in the contract; the CLI's error bodies are relayed unchanged, upstream-first U37). The same day it was amended with A18 (the M3-S6d rulings: the guard's CPU cost is accepted as limitation L33, with a ready AC if it ever needs a bound; `/data/cli-tmp` is a real `0700` directory, and a symlink there makes the supervisor exit 73; when a body reservation is released). On 2026-12-23 it was amended with A19 (the M3-S8 rulings: a conflict copy stays on the side whose edit lost, as upstream never syncs it, so M3-AC15 is reworded; the anti-pattern's settings loss is the live server's whole-cache `Setting.saveAll`). Later that day it was amended with A20 (the M3-S9 rulings: M3-AC10's gateway case uses one Markdown and one HTML note, because upstream extracts images by the note's markup language; `node` `fetch` and a podman-network host stand in for `curl` and the LAN; M5-AC8 re-runs the egress rows against `deploy/compose.yaml`). On 2026-12-24 it was amended with A21 (every `web` proxy timeout that can expire while a request waits for its answer must exceed the largest `CYCLE_QUEUE_TIMEOUT` plus a margin; Caddy's `read_body_idle` is set to 150 s; a re-check of Caddy's timeout defaults at each Caddy or Joplin pin bump). A2 adds one direct, authenticated Joplin Server call, which the user accepted on 2026-12-16 as an exception to the "indirectly through upstream's client" rule (ARCHITECTURE §14.3 O14). Proposed in Phase A (2026-10-03).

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
     - *(A8 §3, 2026-12-18)* **The timer is start-to-start.** It falls due `SYNC_INTERVAL` after the start of the last cycle the trigger scheduler started, whatever its trigger. A due time that falls inside a running cycle is absorbed by that cycle (not queued), and the next one is one interval later. This is upstream's own rule: desktop's recurrent sync is a fixed-rate `setInterval` (`upstream:packages/lib/registry.ts:258-271`).
   - **Outage (S3, Pi, small delta):**
     - stop 5–9 ms
     - `sync` 6.0–7.4 s
     - `e2ee decrypt` 4.8–6.0 s
     - start until `/ping` 5.0–5.2 s
     - **total 15.8–18.6 s**

     Each CLI process start costs ~4.5 s on the Pi. The outage is reported by `/status` (`outageMsP50/P95`).
   - **Search readiness:** after `/ping`, the upstream search index catches up ~10 s later (`SearchEngine.scheduleSyncTables` 10 s timer). The supervisor reports `searchReady` separately and holds `search_notes`/`/search` calls until it is true.
     - *(A9 §2–§3, 2026-12-18)* How the supervisor learns it (a floor of 11 s after `/ping`, then a `GET /search?query=id:<X>` probe for the newest note created since the last confirmed start), the 120 s fail-open bound, and the hold's single `CYCLE_QUEUE_TIMEOUT` bound.
3. **Rejected as a default by S3 (kept as a documented experiment only):** run the CLI's interactive mode (`joplin` without a command, which gives `hasGui() = true` and therefore desktop-like services) under a pseudo-terminal. Start the API with `:server start --exit-early` and trigger sync with `:sync`. S3 showed that the API does stay up and the in-process services do run (DecryptionWorker, FTS indexing). But keystroke injection was unreliable: the first attempt misparsed the commands, and in the second `:sync` silently didn't run. There is no machine-readable status. NO-GO.
4. **Not adopted: in-process hooks into CLI internals** (`reg.setupRecurrentSync`, `DecryptionWorker.instance()`, `SearchEngine.scheduleSyncTables`). This would mean a Node host that `require`s `joplin/app/*` and `@joplin/lib` services. It is reconsidered only if the stop-the-world outage proves unacceptable to the user, and then only behind `SyncStrategy` with a dedicated contract suite.
5. **Opt-in Data API gateway** (`DATA_API_GATEWAY=true`): the supervisor exposes the **same REST Data API** (same routes and shapes) to LAN clients through `web` at `/api/*`.
   - It authenticates with a separate **gateway token** (header, or `?token=` for drop-in compatibility with existing Data API clients) and swaps it for the internal `api.token`.
   - Requests during cycles are queued.
   - `POST /notes` bodies referencing `file:` are rejected by default (ADR-0008).
   - This is how the stack delivers "the same REST API the desktop app exposes" without exposing the CLI's port or token.
   - *(A14, 2026-12-21)* "Same routes" means the documented Data API (`rest_api.md`: `ping`, `notes`, `folders`, `tags`, `resources`, `search`, `events`, `revisions`), with upstream's shapes. `mcp`, `auth`, `master_keys` and `services` are not forwarded. Every request needs the gateway token, and CORS headers are dropped.
6. **Configuration** comes from env plus secrets:
   - `JOPLIN_SERVER_URL` (internal path via `web:8089`), the username
   - the secrets `joplin_password` and `e2ee_master_password` (*A9 §5, 2026-12-18:* the latter is optional; absent means the account doesn't use E2EE)
   - the `mcp_token` and `gateway_token` secrets
   - `SYNC_INTERVAL`, `WRITE_DEBOUNCE`, `CYCLE_QUEUE_TIMEOUT` (ranges: A7 §1, M3-AC4; `HEALTH_STALL_AFTER`: A6)

   They are applied through `config --import` on stdin at every start (idempotent). There is a `/healthz`, plus `/status` on the backend network only.

## Alternatives considered
- **Reuse upstream as-is: `joplin server start` alone.** It never syncs, never decrypts and doesn't index new notes (see Context). It is not a usable service on its own.
- **Reuse the community pattern: `joplin sync` in a loop next to a live `server start`** (jspiers/headless-joplin, gelse/joplin-mcp, jordanburke/joplin-mcp-server).
  - Two processes save settings to the same profile concurrently, so the sync's progress is lost. *(Corrected 2026-12-23, A19 §2.)* As measured in M3-S8: the live `server start` rewrites every known setting from its in-memory copy (`Setting.saveAll`), which still holds the `sync.9.context` it read at its own start. So it reverts what a parallel `joplin sync` wrote, and the next sync restarts its delta from a stale cursor. Any other setting the sync changes, `syncInfoCache` among them, is exposed in the same way, but only `sync.9.context` was observed being reverted.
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

**Where the check runs in a cycle.** It runs before the CLI server is stopped. A cycle whose check fails is skipped: the Data API keeps serving, the state stays `serving`, and the failure backoff (A3) applies. A target that is down then never causes an outage. *(A8 §1, 2026-12-18)* If no `server start` is running when the check fails (after the first success), the attempt serves back without syncing, so "keeps serving" holds there too. M3-AC3's order is reworded to match.

**Interface for the SE.** The strategy's existing `pingTarget` seam becomes `pingTarget(phase: 'before' | 'after') => Promise<ProbeResult>`.
- The default for `'before'` runs ping, then the session probe. The default for `'after'` runs the ping only.
- An injected `pingTarget` replaces both defaults. QA's unit and integration tests inject a zero-argument function, so they never reach the network and don't need to change.
- The probe goes in `probes.ts`, next to `pingSyncTarget`, with its own `FetchLike` parameter for unit tests.
- `ProbeResult.detail` carries a classification: `unreachable:<code>`, `http:<status>`, `auth:403` or `rate-limited:<retry-after s>`.

**Security** (ADR-0008 holds; nothing new leaves the container):
- The password goes only to `JOPLIN_SERVER_URL`, the destination the CLI already sends it to, over the same internal network. It's read from the in-memory config, never put in argv or env, and never logged.
- The returned session `id` is a bearer credential. It's discarded at once: never stored, never logged, never reused.
- The supervisor logs the method, the path `/api/sessions`, the status and the error code. It never logs headers or bodies. *(Amended 2026-12-18, A7 §3: only failed probes, 429 included, are logged; a passed check is not.)* `JOPLIN_SERVER_URL` already has no query and no userinfo (`config.ts`), and the log line still goes through `redact.ts`.
- The Data API token is not involved.
- Session rows expire server-side after 12 h (`upstream:packages/server/src/models/SessionModel.ts:10`). There's no API logout route at server 3.7.2, so we leave them to expire, as upstream's clients do.

**Login budget.** The server allows 10 session logins per minute per client IP, counting every request, not only failures (`upstream:packages/server/src/utils/request/limiterLoginBruteForce.ts`, `bruteForceLimiter.ts`). The client IP is `X-Real-IP`, which our `web` proxy sets per client (`deploy/web/Caddyfile`, `upstream:packages/server/src/utils/requestUtils.ts:166-169`).
- A cycle costs 2 logins: the probe and the CLI's own login. The trigger scheduler (M3-S2) therefore starts cycles at least 30 s apart, which keeps normal operation at ≤ 4 logins per minute.
- `requestSync()` itself (M3-S1) doesn't throttle.
- Restart attempts after crashes aren't spaced (backoff 1, 2, 4, 8, 16 s), so a crash loop can reach the limit (5 attempts × 2 logins in ~31 s). The 429 that follows delays only the headless itself, because the limiter is keyed per client IP. The user's other devices are unaffected as long as the user's front keeps our `X-Real-IP`.
- A 429 from the probe is a failure, not a crash. The next attempt waits `max(backoff, Retry-After)`.
  - *(A8 §4, 2026-12-18)* `Retry-After` is honoured up to **3600 s**; a larger value counts as 3600 s. It guards against a broken or hostile header parking the supervisor for days. Upstream's limiter sends at most its block duration, which is far below this.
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

## Amendment (2026-12-16, Q6: health and availability during cycles)
This answers Q6 of `docs/test-plans/M3-S1.md` (branch `feat/M3-S1-supervisor`, §New question and the QA sign-off's finding 3), which must be settled before M3-S2 makes cycles periodic. It is an architect ruling: it touches no upstream interface and no CLAUDE.md rule. It builds on A2 (the target check runs before the server is stopped) and A3 (crash versus failure, `degraded`), which arrive with M3-S1's merge; on `main` before that merge the letters A2–A5 are not yet present.

### A6. `/healthz` is service health, the Data API's outage stays inside the supervisor, and a failed cycle serves the last good data again
**The problem.** As built in M3-S1, `/healthz` projects every state other than `serving` with a `lastSync` onto 503 (`packages/headless/src/healthServer.ts`, `healthBody`). Once M3-S2 runs a cycle every `SYNC_INTERVAL`, every cycle (16–19 s on the Pi, S3) reads 503 `starting`. The test stack's healthcheck (interval 2 s, retries 3) turns `unhealthy` after ~6 s of it, and a production healthcheck shaped like it would too. Four consequences, in falling order of weight:
1. An operator who configures restart-on-unhealthy (podman `--health-on-failure=restart`, quadlet `HealthOnFailure=`, docker "autoheal", a Kubernetes liveness probe) gets a container killed mid-`joplin sync` every 5 min, which is exactly the interrupted-settings-save hazard ADR-0003 exists to avoid.
2. Monitoring flaps every cycle, which trains the user to ignore it.
3. The harness's readiness rule ("headless is ready when `/healthz` is 200", `tests/stack/restartReady.ts`) and M1-AC18's self-test would misread a cycle as "not ready" or a failure.
4. "Starting" is simply false after the first success.

A second gap was found while reading the cycle loop for this ruling (`packages/headless/src/stopTheWorldStrategy.ts` on `feat/M3-S1-supervisor`, `recover`/`attempt`): once a cycle has stopped `server start`, an attempt that then fails or crashes (a negative A1 verdict, a crash of `sync` or `decrypt`) leaves the Data API **down until a later attempt succeeds**. A target that drops out mid-sync and stays down for hours therefore takes the Data API and MCP down for hours, although A3 says that "the Data API keeps serving the last good data". A2's check-before-stop removed this for a target that is already down when the cycle starts, not for one that fails during the sync. The health semantics can't be decided without it, because it decides how long a "cycle" outage can last.

**Decision.**

**1. Two questions, two places.**
- `/healthz` answers *"is this service working as intended, or does it need attention?"*. Container healthchecks, compose and monitoring use it.
- *"Is the CLI's Data API up at this instant?"* is not a probe question, because no consumer should route away from `headless` during a cycle: the supervisor stays up and queues the calls (Decision 2, M3-AC4). It is answered by `/status` (`apiUp`, `outageSince`, M3-AC9) and by the `/healthz` body's `state`.
- **No separate readiness endpoint** (`/readyz`). Its only consumers would be load balancers and Kubernetes readiness probes, and both would do the wrong thing with it: take `headless` out of service every 5 min while it is queueing correctly. If a future Kubernetes chart needs one, it maps both its readiness and liveness probes to `/healthz` and gives the startup probe a long budget for the initial sync.

**2. The `/healthz` projection** (replaces the M1-S5/M3-S1 rule "everything but `serving` is 503"; `GET` and `HEAD`, `Cache-Control: no-store`, as built):

| Supervisor situation | HTTP | Body |
|---|---|---|
| No successful attempt yet (`starting`, `syncing`, the initial backoff) | 503 | `{"state":"starting"}` (M1-AC15 unchanged) |
| Data API up (`serving`), whatever the last attempt's result | 200 | `{"state":"ready","lastSync":…}` (M1-AC15 unchanged) |
| After the first success, the Data API down inside an attempt (a requested cycle, a crash recovery, a serve-back) for at most `HEALTH_STALL_AFTER` | 200 | `{"state":"syncing","lastSync":…,"since":…}` |
| The same outage, longer than `HEALTH_STALL_AFTER` | 503 | `{"state":"stalled","lastSync":…,"since":…}` |
| `degraded` (A3; reasons `crash-loop`, `e2ee-password`, `sync-auth`) | 503 | `{"state":"degraded","reason":…}` (A5) |
| `stopping` | 503 | `{"state":"stopping"}` |

- `lastSync` is the end of the last successful sync (unchanged meaning); `since` is when the Data API went down (ISO-8601 UTC).
- `HEALTH_STALL_AFTER`: default **900 s**, accepted range 300–3600 s; outside it the supervisor refuses to start, naming the setting (as for `CYCLE_QUEUE_TIMEOUT`). Reason for the default: the longest legitimate outage we know is A1's retrying sync (~112 s) plus decrypt and restart (~10 s), or a large attachment delta; 900 s leaves room for a Pi downloading a few hundred MB, and still turns a wedged `sync` or `decrypt` (they have no timeout of ours) into a visible signal within 15 min.
- **`stalled` is a signal, not an action.** The supervisor logs it once and does not kill the child. Killing a long legitimate `joplin sync` drops its settings save at exit (`app.ts:428-430`, Context), so the next attempt redoes the whole delta and can loop. The operator (or a deliberately configured restart-on-unhealthy) decides.
- A target that stays down is **not** unhealthy: cycles are skipped before the stop (A2), the Data API keeps serving, and `/healthz` stays 200 `ready`. Restarting the container can't fix that, and after a restart the initial attempt would fail its check and serve nothing. How stale the data is shows in `/status` (`lastSync`, `lastSync.result`, `lastSync.error`). Whether the user wants staleness to turn `/healthz` unhealthy is open question **O15** (ARCHITECTURE §14.2); this ruling's default is no.

**3. Serve-back: a failed or crashed attempt after the first success ends with the Data API serving again.**
- Invariant: *after the first successful attempt, the Data API is down only inside an attempt.*
- When an attempt that has stopped `server start`, or found none running at its start (a crash recovery, *wording A8 §2, 2026-12-18*), ends in a failure or a crash, the supervisor, before it waits out the backoff, runs `joplin e2ee decrypt --force` (only if `joplin sync` ran in that attempt, so items it fetched are not served encrypted; *A8 §1 generalises this to "only if a decrypt is pending"*; its result is logged, and a crash counts as a crash) and then `server start --quiet` with a fresh token and waits for `/ping`, exactly the tail of a successful cycle. The state returns to `serving`, `lastSync` keeps its value, and `/status.lastSync.result` is `failed` with the reason. The next attempt follows the existing backoff and starts with A2's check, so a target that is still down causes no further outage.
- A crash of `server start` during serve-back is a crash (A3): it counts toward `degraded`. ~~The Data API stays down until an attempt succeeds.~~ *(Superseded by A8 §1, 2026-12-18.)* The Data API stays down until the next attempt, which serves back even when its target check fails. A `server start` that keeps crashing is the one case in which the outage can outlast attempts; `degraded` (503) or `stalled` covers it.
- The initial attempt has no last good data: before the first success nothing is served, and `/healthz` keeps 503 `starting` (M1-AC15 holds).
- Cost: a serve-back adds ~5–10 s (one or two CLI starts on the Pi) to the failed attempt's outage. It needs no login, so A2's budget is unchanged.

**4. What callers see during an outage** (the supervisor is up throughout, so nothing in front of it changes):
- **The `web` proxy** (`/mcp`, `/api` → supervisor `:8090`) relays as it does now. It uses **no active health check** (Caddy `health_uri`) on these upstreams, and any response-header timeout it sets on them must exceed 90 s, the largest `CYCLE_QUEUE_TIMEOUT` (M3-AC4) and `MCP_SYNC_WAIT_MAX` (M4-AC14). *(Widened 2026-12-24 by A21: this applies to every proxy timeout that can expire while a request waits for its answer, Caddy's `read_body_idle` included, not only the response-header timeout.)* `web`'s own health doesn't depend on `headless`, and nothing `depends_on` `headless` being healthy.
- **Data API gateway** (M3-S6) and internal Data API calls: queued; after `CYCLE_QUEUE_TIMEOUT`, `503` with `Retry-After` and a JSON body `{"error":"Notestead is syncing with the Joplin Server; retry in N s"}`. `Retry-After` is an integer number of seconds: `clamp(ceil((outageMsP50 − elapsed) / 1000), 5, 60)`, with 20 s standing in for `outageMsP50` before the first measured cycle.
- **MCP** (M4): the MCP endpoint stays available during cycles. `initialize`, `ping`, notifications, `tools/list`, `sync_status` and `sync_now` answer without waiting for the Data API; `tools/list` is served from the upstream list captured at the last successful `server start`, never fetched per request. `tools/call` for every other tool queues like any Data API call. On queue timeout it returns a **tool result with `isError: true`** (HTTP 200, a JSON-RPC result, not a JSON-RPC or HTTP error) whose text says that Notestead is syncing with the Joplin Server, that nothing was changed, and to retry in N s (the same N as `Retry-After`). Reason: MCP clients surface HTTP 5xx and JSON-RPC errors as a broken connection, and some disable the server; a tool error reaches the model, which can retry. A cycle outage is **not** "passthrough unavailable": it never triggers ADR-0004's REST fallback, which would hit the same stopped Data API.

**5. Healthcheck settings** (compose `healthcheck`, ADR-0006 amendment 2026-10-05). With 200 during cycles, the cycle length no longer constrains them; what constrains them is the Pi under a cycle's CPU load (three CLI starts) and the probe's own cost (each probe execs a Node process).
- **Production** (`deploy/compose.yaml`, M5-AC16): `interval: 30s`, `timeout: 10s`, `retries: 3`, `start_period: 30m` (the initial sync of a large E2EE account on a Pi), no `start_interval` (not portable across podman-compose and docker compose). **No restart-on-unhealthy is configured, and the deploy guide advises against adding one**: after startup, `/healthz` is 503 only for `degraded` (which retries by itself, A3), `stalled` (where a kill loses the sync's settings save) and `stopping`.
- **Test stack** (`tests/stack/compose.headless.yaml`, QA's): `interval: 2s`, `timeout: 5s`, `retries: 3`, `start_period: 600s` stay. They now double as a regression trap: a cycle that reads 503 turns the container `unhealthy` within ~6 s.
- Readiness in tests: a test that needs the Data API up waits for the body `state: "ready"` (or `/status.apiUp`), **never for HTTP 200 alone**, since 200 now also means `syncing`. QA updates `waitForReady` (`tests/contract/support/headless.ts`) and the harness rules in `tests/stack/restartReady.ts` with M3-S2's RED; their `lastSync`-after-restart rule is unaffected (it only applies before the first success, where 200 still means `ready`).

**Alternatives considered.**
- **Keep 503 during cycles and stretch the healthcheck** (`retries × interval` > the longest cycle). It needs an upper bound on the cycle, which doesn't exist (a slow sync, a large delta), so it would either be ~10 min blind or still flap. It also keeps "starting" as a false body. Rejected.
- **Reuse upstream as-is.** Upstream has no health endpoint for the CLI; `GET /ping` on the Data API answers only while `server start` runs, so it is down for every cycle by construction. It is what *we* use internally for "API up" (Decision 2 step 6), not a service health signal.
- **A separate `/readyz` (503 during cycles) next to a 200-always `/livez`.** The conventional split, but every consumer of a readiness signal would route away from a supervisor that queues correctly; the instant "API up" fact is in `/status` for those who want it. Rejected (Decision 1).
- **200 for any state but `degraded`, with no stall rule.** A wedged `sync` would be green forever. Rejected.
- **Kill the cycle at `HEALTH_STALL_AFTER`.** Rejected (see "a signal, not an action").
- **No serve-back (keep the API down until a sync succeeds).** Simpler, and the data can't get older than the last success either way; but MCP and the gateway would be down for as long as the target is, contradicting A3 and L7. Rejected.
- **MCP returns HTTP 503 with `Retry-After`.** Correct HTTP, but MCP clients treat it as a transport failure rather than something the model can act on. Rejected for MCP; kept for the REST gateway, whose clients are HTTP clients.

**Consequences.**
- A healthy, periodically cycling `headless` stays `healthy`; `unhealthy` after startup now means "needs a look": a crash loop, a wrong secret, or a stall.
- The Data API's longest normal outage is one attempt (plus serve-back after a failure), not "until the target is back".
- The `/healthz` body contract gains two states (`syncing`, `stalled`) and the field `since`. M1-AC15's two cases are unchanged.
- Tests can no longer read "HTTP 200" as "Data API up" (see 5).
- One new setting, `HEALTH_STALL_AFTER`.

**Upgrade impact.** None upstream: no new consumed interface. The serve-back reuses commands from Decision 1 (`e2ee decrypt --force`, `server start --quiet`).

**Verification** (M3-S2 carries all of it; criteria in `docs/backlog/M3.md`):
- **M3-AC19** (`/healthz` during cycles): the projection table, unit under fake timers including the stall boundary; contract on the Pi with several timer cycles, a peer polling `/healthz` every 100 ms and podman's health status.
- **M3-AC20** (serve-back): integration with fixture children and a contract case with a target that fails mid-sync.
- **M3-AC4** (amended): the `Retry-After` value rule and the gateway's 503 body.
- **M4-AC20** (MCP during a cycle) and **M5-AC16** (production healthcheck settings, no restart-on-unhealthy, the guide's advice).

## Amendment (2026-12-18, M3-S2 rulings)
These answer Q-S2-1 … Q-S2-5 of `docs/test-plans/M3-S2.md` §Questions for the architect (branch `feat/M3-S2-sync-timer` at `5537468`). They are architect rulings: none touches an upstream interface, a CLAUDE.md rule or a user-facing default, so none needs the user. Settings refused at start use the existing configuration exit code 64 (`exitCodes.config`, `packages/headless/src/supervisor.ts`) and a log line naming the setting, as for `CYCLE_QUEUE_TIMEOUT` and `HEALTH_STALL_AFTER`.

### A7. Interval bounds, the drain bound, probe logging, the gateway's 503 and the minimal `/status`

**1. `SYNC_INTERVAL` and `WRITE_DEBOUNCE` have ranges, and a value outside them is refused (Q-S2-1).**
- `SYNC_INTERVAL`: whole seconds, **30–86400**, default 300. Below 30 the A2 spacing would silently turn the setting into 30, so the configured value would be a lie; we say so at start instead. The upper bound catches the likely unit mistake (300000 meant as milliseconds is 3.5 days without a sync). 3600, which the tests use to keep cycles out of the way (M3-S2 I7), stays valid.
- `WRITE_DEBOUNCE`: whole seconds, **1–3600**, default 30. A value below 30 is meaningful (the debounce counts from the last write; the cycle it asks for is then deferred by the A2 spacing if needed), so only zero, negatives, fractions and absurd values are refused.
- *(A8 §4, 2026-12-18)* `CYCLE_QUEUE_TIMEOUT`: whole seconds, **1–90**, default 60. The upper bound is gate 1 (M3-AC4); 1 is the smallest value that still queues, and M3-AC4's NEG uses it.
- Outside the range, or not a whole number: exit 64, the log names the setting. No CLI command runs.

**2. The drain (step 2) is bounded by `CYCLE_QUEUE_TIMEOUT`, counted from the start of the drain; on expiry the stop goes ahead (Q-S2-2).**
- One setting, not two. The bound only matters for an in-flight call to the CLI's own `127.0.0.1` Data API that takes longer than a minute, which in practice is a hung call; a fixed bound would add a knob without a use. It also keeps the gate 1 arithmetic in one place (≤ 90 s).
- **Calls are queued from step 2, not during the target check.** The A2 check between steps 1 and 2 can take up to its 15 s probe timeout; calls arriving during it run at once, so a skipped cycle costs callers no latency.
- **On expiry** the supervisor logs one warning (the number of calls still in flight and the drain time; no paths, no query strings) and proceeds with step 3. The in-flight call is not retried by the supervisor, because it may already have had effects; its connection error reaches its caller unchanged (the gateway maps it to 502 in M3-S6). Each queued call keeps its own `CYCLE_QUEUE_TIMEOUT` timer from its arrival, so a call queued at the start of an overrunning drain gets its 503 at about the moment the stop begins. That is the bound working as intended.
- **Alternative rejected:** skipping the cycle when the drain overruns, so an in-flight call is never cut. A hung call would then block sync forever.
- **The outage starts at step 3.** `/status.apiUp` turns false, `outageSince` and the `/healthz` `since` are set, and the outage measurement (`outageMsP50/P95`, the A6 §4 `Retry-After` p50, M3-AC4's p95) starts at the SIGTERM to `server start`, and ends when `/ping` answers (step 7). During the drain the Data API is still up and `/healthz` still reads `ready`.

**3. A2's probe logging is amended: only failed probes are logged, 429 included (Q-S2-3).** This replaces A2's security bullet "The supervisor logs the method, the path `/api/sessions`, the status and the error code" as follows:
- A **failed** target check logs one line with the step that failed (`GET /api/ping` or `POST /api/sessions`), the HTTP status or the error code (`ECONNRESET`, `timeout`, …) and, for a 429, the `Retry-After` value. Never headers, bodies, the password, the session id or a query string; the line still goes through `redact.ts`.
- A **passed** check is not logged per probe: at the 30 s spacing that is up to two lines a minute of noise. The cycle's own log line ("cycle N ok/failed/skipped, outage X ms") already records that the check passed, because a skipped cycle says why.
- QA's `pl01` encodes exactly this; no test asserts a line for a passed probe, and none is to be added.

**4. The REST gateway maps the queue timeout to HTTP 503; MCP does not (Q-S2-4).** QA's proposal is accepted for the gateway and declined for MCP, because A6 §4 already decided MCP's shape.
- **Gateway (M3-S6):** a request whose `withApi` call is refused after `CYCLE_QUEUE_TIMEOUT` answers `503` with the `Retry-After` header (integer seconds, the A6 §4 rule, the same N as the strategy's `retryAfter`), `Content-Type: application/json` and the body `{"error":"Notestead is syncing with the Joplin Server; retry in N s"}`, **through `web`** (the proxy relays the header and the status unchanged). Its request never reached the CLI. Added to **M3-AC11** as a contract case with a slow-sync fixture; control: the same request after the cycle returns 200 with a body equal to a direct call.
- **MCP (M4):** unchanged from A6 §4 and **M4-AC20**: an HTTP 200 JSON-RPC result with `isError: true` and the same N in its text, never an HTTP 5xx. Nothing new in M4.
- M3-S2 tests the rejection at `strategy.withApi` (QA's I3), which is the only surface that exists in S2.

**5. M3-S2 delivers a minimal `/status`; M3-S5 completes it (Q-S2-5).** Confirmed, with the field names fixed now so that S5 extends and never renames:
- S2's `/status` (backend network only, no auth, not published by `web`, as M3-AC9) returns at least `{ apiUp, outageSince?, lastSync: { startedAt, finishedAt, result, error? } }`, using **M3-AC9's names** (`startedAt`/`finishedAt`, not a single `at`). S2 may also return `state` and `lastSuccessAt` with M3-AC9's meaning.
- `apiUp` is true exactly while `server start` answers `/ping` (between step 7 and the next step 3, see point 2). `outageSince` is present exactly when `apiUp` is false **after the first success**, and equals the `/healthz` `since`. Before the first success `apiUp` is false and `outageSince` is absent, as `/healthz` `starting` has no `since`.
- `/status.lastSync` describes the **last attempt** (`result: "ok" | "failed"`; a skipped cycle is `failed`), whereas the `/healthz` body's `lastSync` stays the end of the last **successful** sync (A6), which M3-AC9 also names `lastSuccessAt`. The names stay as they are; the M3-AC9 text says which is which.
- `lastSync.error` is **our classification**, never CLI output or a server message: for example `target:unreachable:ECONNRESET`, `target:auth:403`, `target:rate-limited:30`, `verdict:no-completed`, `verdict:last-error`, `crash:sync:exit-1`, `crash:decrypt:SIGKILL`. CLI output can carry note titles (A2, `log.txt` rejected), and `/status` must not.
- M3-S5 adds the remaining M3-AC9 fields and the `syncVersion` refusal.

**Upgrade impact.** None: no new consumed upstream interface.

**Verification.**
- Point 1: new unit cases in M3-S2 (QA): `SYNC_INTERVAL` 29 and 86401 refused naming the setting, 30 and 86400 accepted; `WRITE_DEBOUNCE` 0 and 3601 refused, 1 and 3600 accepted; a fraction refused.
- Point 2: `o04` (as committed; the injected check is instant, so "from the trigger" and "from the drain start" coincide), plus a QA case that a call made while an injected slow check runs executes at once (not queued).
- Point 3: `pl01` as committed.
- Point 4: M3-AC11's new contract case (M3-S6).
- Point 5: `h10`, `h11`, `sb01`–`sb03` and `ac19-healthz-cycles` as committed (they read `apiUp`, `outageSince`, `lastSync.result` and `lastSync.error`); M3-AC9 in M3-S5.

## Amendment (2026-12-18, M3-S2 VERIFY rulings)
These answer the architect items of `docs/test-plans/M3-S2.md` §Results, "Review of the engineer's interpretations and follow-ups" (items 1, 2, 5, 6 and 7; story head `0794e10`) and the engineer's follow-ups in `docs/worklog/M3-S2.md`. They are architect rulings: no upstream interface, CLAUDE.md rule or user-facing default changes, so none needs the user. §1 is a product change inside M3-S2; §2–§4 record behaviour as built.

### A8. Serve-back whenever an attempt ends with no server running; the timer's origin; caps and ranges

**1. Every attempt after the first success that does not succeed ends with the Data API serving, including one whose target check fails (item 2, worklog follow-up 1).**

*The gap.* As built at `963a5ef` (`packages/headless/src/stopTheWorldStrategy.ts`, `runAttempt`), a failed A2 check returns before `serveBackIfNeeded`. If no `server start` is running at that moment, the Data API stays down for as long as the target does. Three paths lead there, all after the first success:
- a serve-back `server start` that crashed (A6 §3, `sb04`/`h12`);
- a `server start` that ended on its own while serving (`serverDied_`, an OOM kill for example);
- a main-path `server start` that crashed after a good sync and decrypt (no serve-back in that attempt, `triedServer`).

That contradicts A2 ("a failed check skips the cycle and the Data API keeps serving") and A6 §3's invariant ("after the first successful attempt, the Data API is down only inside an attempt"). It is the same failure mode A6 §3 exists to close: a target that is down for hours takes MCP and the gateway down for hours.

*The rule.* At the end of an attempt whose outcome is a failure or a crash, the supervisor **serves back** before its backoff wait when all of these hold:
- (a) there has been a successful attempt since this supervisor started (`lastSync` is set);
- (b) no `server start` is running;
- (c) this attempt has not itself started a `server start` (one that crashed in this attempt is not started again in the same attempt; the next attempt does it);
- (d) the supervisor is not stopping.

Where the attempt failed doesn't matter: the target check, `config --import`, `sync`, the verdict or `decrypt`. The only new case is the failed check; the others are A6 §3 as built.

*The serve-back steps,* in this order. They are the tail of a successful cycle without `sync`:
1. **`e2ee decrypt --force`, only if a decrypt is pending.** *Decrypt pending* is a flag of the strategy: set when a `sync` child is started, cleared when an `e2ee decrypt --force` child exits 0. This replaces A6 §3's "only if `joplin sync` ran in that attempt". It gives the same result in every A6 §3 case, and it also covers a serve-back two attempts after a sync whose decrypt crashed, so fetched items are never served encrypted when a decrypt could fix them. A crash here is logged and counted (A3), and the steps go on.
2. **`config --import` on stdin with a fresh token,** unless this attempt has already imported a token that no server has used (as built: a cycle imports after the old server's exit). A crash here is counted, and the serve-back ends without a server.
3. **`server start --quiet`, then wait for `/ping`.** A crash is counted (A3). The Data API then stays down until the next attempt, which serves back again.

*What it does not do:*
- It runs no `sync`, no post-sync ping and no session probe. The attempt's only target request is its A2 check, so the login budget (A2) is unchanged.
- It does not change the attempt's result. `/status.lastSync` is `{result: "failed", error: <the attempt's label>}` (for example `target:unreachable:ECONNREFUSED`), the backoff counter grows as for any failure, and the wait is `max(backoff, Retry-After)` (A2, §4), or 60 s in `degraded`.
- It is not a measured cycle. Only successful cycles feed `outageMsP50/P95` (A7 §2, QA's I1).
- It never runs before the first success (M1-AC15, M3-AC20's NEG).

*Projection while it runs* (A6 §2, A7 §5):
- The outage that began at the stop (or when the server died) continues across attempts. `/healthz` is 200 `{"state":"syncing","lastSync","since"}`, and `since` and `/status.outageSince` keep their **original** value until `/ping` answers. `stalled` applies from `since` + `HEALTH_STALL_AFTER`, and `degraded` after 5 crashes in 120 s.
- When `/ping` answers: state `serving`, `/healthz` 200 `{"state":"ready","lastSync":<unchanged>}`, `apiUp` true, `outageSince` absent, and queued calls run on the new server with the new token.
- The next attempt starts with the A2 check as usual. If it fails while the served-back server runs, it is an ordinary skipped cycle with no CLI child (`o02`).

*Cost.* One CLI start for the server, plus one for the import and one for a pending decrypt. A crash loop is bounded by A3: backoff 1→60 s, then `degraded` with one attempt per 60 s.

*Alternatives.*
- **Keep the gap and let `degraded` cover it** (the S2 build). Rejected: with a target that is simply down and a server that crashed once, there is no crash loop. The supervisor sits in `syncing`, then `stalled` after 15 min, with the Data API down for the whole target outage. That is exactly what A6 §3 rejected.
- **Serve back immediately when the server dies on its own,** outside any attempt. Rejected: it adds a second code path. The next attempt comes after the first backoff step (1 s) anyway, and with this rule it serves whether or not the target is up.
- **Always decrypt in a serve-back.** Simpler, but it adds ~5 s of CPU on the Pi to every serve-only attempt in a loop. The pending flag costs one boolean.

*Scope.* **M3-S2, now.** It is a product gap in a criterion this story owns (M3-AC20), and the change is small: call the serve-back on the check-failure path, and replace `syncRan` with the pending flag. Recorded as a new M3-AC20 sub-criterion.

**2. Wording: A6 §3 covers an attempt that found no server running (item 1).** A6 §3's first bullet is amended in place: serve-back applies to an attempt that stopped `server start` *or found none running at its start* (a crash recovery). It is the behaviour as built and accepted by QA, and §1 makes it general.

**3. The timer is start-to-start (item 7).** Confirmed as built (`packages/headless/src/triggers.ts`). The timer falls due `SYNC_INTERVAL` after the start of the last cycle the scheduler started, whatever its trigger. A due time inside a running cycle is absorbed, and the next is one interval later; missed ticks are dropped, not queued. This matches upstream's fixed-rate recurrent sync (`upstream:packages/lib/registry.ts:258-271`, `shim.setInterval`). Consequence, accepted: a cycle that lasts almost as long as the interval leaves a short serving window before the next one. At the default 300 s and S3's ~16–19 s outages this does not arise; a user with very large deltas raises `SYNC_INTERVAL`. Crash-recovery attempts (the backoff loop) are not scheduler cycles and don't move the timer. Decision 2 carries the line.

**4. Caps and ranges (items 5 and 6).** Both are as built and are now written into A2 and A7 §1:
- A 429's `Retry-After` is honoured up to **3600 s** (A2).
- `CYCLE_QUEUE_TIMEOUT` takes whole seconds **1–90**, default 60. Anything else exits 64 naming the setting (A7 §1).

**5. Note for M3-S5 (item 4 of QA's review).** `/status.lastSync.error` must be shown, by test, never to carry CLI or server text. The labels are built from our own words (`labelDetail`, `crashLabel`, `SyncVerdict.label`), but no QA test pins it yet. It goes into M3-AC9 as a grammar-plus-marker case; see `docs/backlog/M3.md`.

**Upgrade impact.** None: no new consumed upstream interface. §1 reuses Decision 1's commands.

**Verification** (QA adds the cases to `docs/test-plans/M3-S2.md`; the IDs are suggestions):
- §1, **integration** (`tests/integration/m3-s2/serve-back.test.ts`, `fixture-cli.mjs`):
  - `sb06` serve-only after a crashed serve-back server. First success. A cycle passes its check and gets a negative verdict, the serve-back `server start` crashes (`serverCrashStarts: 1`), and the injected check fails from then on. Expect:
    - the next attempt runs exactly `config --import` (a new token on stdin, none in argv) and `server start`; no `sync`, and no decrypt (the serve-back's decrypt exited 0);
    - `/ping` answers from the new pid, and 3 queued `GET /notes` return 200 from that pid with the new token;
    - `/healthz` `{ready, lastSync: <unchanged>}`, `/status.lastSync.result` `failed` with a `target:` label;
    - exactly one check call (`pingTarget('before')`) in that attempt;
    - no `sync` child for 3 further failing attempts.
  - `sb07` pending decrypt. As `sb06`, but the cycle's `sync` crashes and the serve-back's `decrypt` crashes too. The serve-only attempt runs exactly one `e2ee decrypt --force`, before `server start`. **Control:** `sb06` runs none.
  - `sb08` server dies while serving. First success, then the fixture server exits on its own (`kill` of its pid, not by the supervisor), with the check failing. The Data API answers `/ping` again after the first backoff step without a `sync` child, and the state is `serving`.
- §1, **unit** (fake timers):
  - `h13`: during `sb06`'s shape, `/healthz` stays 200 `syncing` with the **same** `since` across the failed attempt (and `/status.outageSince` equals it), then 200 `ready` once the serve-only server answers.
  - `h14`: a serve-only server that crashes every time reaches `degraded` after the 5th crash within 120 s, then makes ≤ 1 attempt per 60 s, each with one `server start` and never a `sync`. A success returns it to `serving`.
  - **NEG** `sb05b`: in the initial attempt a failing check starts no server, and `/healthz` stays 503 `starting`. `o02` stays as the NEG for "a server is running": a failing check starts no CLI child.
- §1, **contract** (optional, QA decides; heavy): in `ac20-serve-back`'s reset mode, `kill` the CLI server's pid inside the container. `/status.apiUp` is true again within 30 s, `GET /notes/:id` returns the seeded note, and there is no `sync` child.
- §3: `t10` (unit). `SYNC_INTERVAL=60`, a `sync` that takes 70 s. Timer cycles start at 60 s and 180 s: not back to back at ~131 s, and not at 191 s. A `write` cycle at t resets the next timer to t + 60.
- §4:
  - `ra05` (unit): `rate-limited:7200` makes the next check wait 3600 s (none before, ± slack). **Control:** `rate-limited:3599` waits 3599 s.
  - `q04` (unit): `CYCLE_QUEUE_TIMEOUT` of 0, −1, 1.5, `x` or empty exits 64 naming the setting, before any CLI command. **NEG:** 1 is accepted (90 is `q03`'s).

## Amendment (2026-12-18, M3-S3 rulings)
These answer Q-S3-1 … Q-S3-8 and finding F-S3-1 of `docs/test-plans/M3-S3.md` (branch `feat/M3-S3-e2ee-search` at `2544c2a`). Upstream is read at the pins in `upstream/joplin-version.json` (tag `cli-v3.7.1` for the CLI and `@joplin/lib`; `v3.7.21` for the docs under `readme/`). §1 corrects the mechanism behind F-S3-1 and left the wording of M3-AC5 to the user (**O16**), because every option changes either the promise or the outage; *the user chose option A on 2026-12-18* (ARCHITECTURE §14.3). §2–§7 are architect rulings: they change no user-facing default and no CLAUDE.md rule; §4 adds a supported configuration (an account without E2EE) without changing any existing behaviour for E2EE accounts.

### A9. Attachment blobs, search readiness, E2EE classification, accounts without E2EE

**1. F-S3-1: attachment blobs arrive *seconds after* the cycle, fetched by the serving `server start`, not one cycle late (Q-S3-8).**

*What the code does* (read at `cli-v3.7.1`; not traced):
- `joplin sync` downloads blobs after the sync with `ResourceFetcher.fetchAll()` (`upstream:packages/app-cli/app/command-sync.ts:250-254`), which only queues resources whose metadata is already decrypted (`Resource.needToBeFetched`: `encryption_applied = 0 AND fetch_status = IDLE`, `upstream:packages/lib/models/Resource.ts:111-119`). A resource that arrives in this cycle still has encrypted metadata then, so its blob is not fetched. QA's reading is right up to here.
- `e2ee decrypt --force` decrypts the metadata and skips the missing blob (`upstream:packages/lib/services/DecryptionWorker.ts:254-258`). It emits `resourceMetadataButNotBlobDecrypted` (`:265-266`), whose handler schedules a fetch 1 s later (`upstream:packages/lib/BaseApplication.ts:330-332`, `upstream:packages/lib/services/ResourceFetcher.ts:283-290`), but the command ends with `process.exit(0)` first (`upstream:packages/app-cli/app/app.ts:431-436`).
- **Every CLI process, `server start` included, starts the `ResourceFetcher` at boot, outside the `hasGui()` gates** (`upstream:packages/lib/BaseApplication.ts:924-931`; `ResourceFetcher.start()` → `autoAddResources(10)`, `ResourceFetcher.ts:261-264`, refilled by `processQueue_`, `:204-214`). So the `server start` of step 6 finds the resource (metadata now decrypted, `fetch_status` idle), downloads its blob through upstream's own sync client, and on `downloadComplete` with `encrypted: true` schedules the `DecryptionWorker` 1 s later (`BaseApplication.ts:324-328`, `ResourceFetcher.ts:155`, `DecryptionWorker.ts:100-109`), which decrypts the blob in that process. `sync.resourceDownloadMode` defaults to `always` (`upstream:packages/lib/models/settings/builtInMetadata.ts:458-459`), so no `resources_to_download` condition applies.
- *Consistent with QA's RED logs* (`test-results/contract/m3-s3/…`, not a measurement): `ac5-01` read the file 0.2 s after `/ping` (ENOENT, the 500); in `ac6-neg-l6` the second cycle's decrypt printed `Decrypted items: 0` although the seed's attachment blob had not been decrypted in the first cycle, and in `ac5-02` the second decrypt counted only the 6 new items. Under the "one cycle late" model each would have counted the seed's blob. Under this model the serving process had already fetched and decrypted it.

*Consequences:* the file of an attachment synced in cycle N becomes readable a few seconds after cycle N's `/ping`, while the Data API serves (time not yet measured; it grows with the blob size). Until then `GET /resources/:id/file` answers 500 (ENOENT) and the resource reads `encryption_blob_encrypted: 1`. A download that fails (the target blips) leaves `fetch_status = ERROR`, and upstream never retries it by itself; only a GUI "retry" (`upstream:packages/lib/services/ReportService.ts:334-348`) or a remote change of the resource (`upstream:packages/lib/Synchronizer.ts:1082`) resets it. That is pre-existing upstream behaviour for every CLI user, but serve-back (A6 §3, A8 §1) during a target outage makes it likelier. Stated as limitation **L28**; upstream-first **U33**.

*Options for M3-AC5* (**O16**, decided by the user on 2026-12-18: **option A**):
- **A. Keep the cycle; reads of a pending file wait for it (recommended; chosen).** The cycle stays as it is (no extra outage, no extra login of ours). Notestead's file reads (M3-S6 gateway `GET /resources/:id/file`, M4-S5 attachment tools, and in M3-S3 the strategy seam below) **hold** a call for one resource while that resource reads `encryption_applied: 0` and `encryption_blob_encrypted: 1`, polling `GET /resources/:id?fields=encryption_applied,encryption_blob_encrypted` every 1 s, inside the call's one `CYCLE_QUEUE_TIMEOUT` bound from its arrival (§3); on expiry, the 503 / `isError` shape of A6 §4 with the text "the attachment is still being downloaded". M3-AC5 then reads "after one cycle … attachments have their files: a read of the file made right after the cycle waits until it is ready (at most `CYCLE_QUEUE_TIMEOUT`)". Seam: `strategy.withApi(fn, { resource: id })`. Raw reads of the CLI's port are not held (nothing outside the container reaches it, ADR-0008).
- **B. A second `sync` and `decrypt` in every cycle.** The supervisor can't tell from public signals which cycles brought new resource metadata (only the decrypt's text says so), so it would run in every cycle: +~11 s outage on the Pi per cycle (16–19 s → 27–30 s, L7) and a third login per cycle by our cycle (A2's budget: ≤ 6 per minute at the 30 s spacing, still below 10). Large blobs then download inside the outage.
- **C. Keep the gate closed after `/ping` until the cycle's new attachments are ready, capped at 30 s.** It keeps "after one cycle" literal for small files, adds the download time to the outage of cycles with attachments, and needs the same per-resource polling as A for every resource in the cycle's window.
- Not an option: changing `sync.resourceDownloadMode`. The `encryption_applied = 0` condition is independent of it.

*Decision (O16 = A, 2026-12-18).* The cycle is unchanged. The hold is the strategy seam `withApi(fn, { resource: id })`: while the resource reads `encryption_applied: 0` and `encryption_blob_encrypted: 1` the call is held, polling every 1 s, and `fn` runs when the blob is decrypted; the call's single `CYCLE_QUEUE_TIMEOUT` timer from its arrival (§3; default 60 s, at most 90 s) bounds queue and file wait together, then the A6 §4 / A7 §4 rejection with the text "the attachment is still being downloaded" (503 at `withApi` and on the gateway, `isError` in MCP). A resource whose download failed (L28) is rejected at the bound, never served as an error body or encrypted bytes. Calls without `{ resource }` and resources already decrypted are never held. M3-AC5, M3-AC11 and M4-S5 carry it. `ac5-01`/`ac5-02` read the file through the seam (QA updates them; options B and C are not built). A8 §1's decrypt-pending flag needs no "blob pending" counterpart under A or C: the blob is fetched and decrypted by whichever `server start` runs next, serve-back included.

**2. `searchReady` (Q-S3-1): a time floor from upstream's index timer, plus an exact probe through two documented interfaces.**

*Facts* (`cli-v3.7.1`): every CLI process arms `SearchEngine.scheduleSyncTables()` at boot (`upstream:packages/lib/BaseApplication.ts:935`), a 10 s timer (`upstream:packages/lib/services/search/SearchEngine.ts:179-190`), armed before `server start` binds its port. The run processes note changes in ascending change id, in batches of 10, each committed with its `lastProcessedChangeId` (`SearchEngine.ts:222-275`), and indexes each note's *current* row, skipping conflicts, encrypted, locked and trashed notes (`:243-246`). Two documented interfaces observe it without reading content or internals:
- `GET /events?cursor=<n>` lists item changes (`item_type`, `item_id`, `type`) after a cursor (`readme/api/references/rest_api.md:534-542` at `v3.7.21`; `upstream:packages/lib/services/rest/routes/events.ts`).
- The search filter `id:<note id>` (`readme/apps/search.md:38`) is answered from the index table (`notes_normalized`, `upstream:packages/lib/services/search/queryBuilder.ts:226-249, 289-292`), so `GET /search?query=id:<X>` returns X **only once X is indexed**.

*The rule.* `searchReady` is `false` whenever `apiUp` is `false` and from every `server start` (cycle, serve-back, initial) until both hold:
1. **Floor:** at least **11 s** have passed since `/ping` answered (upstream's 10 s timer, armed before the bind, plus 1 s). After the floor the run has started; for small deltas it has finished.
2. **Probe:** let *W* be the change window `(indexedCursor, cursorAtPing]`, where `cursorAtPing` is the `cursor` of `GET /events` (no cursor parameter) read right after `/ping`, and `indexedCursor` is the `cursorAtPing` of the last `server start` whose readiness was confirmed (0 after a supervisor start). The supervisor pages `GET /events?cursor=…&fields=id,item_type,item_id,type` through *W* (at most 500 pages) and takes the note **creations** in it (`item_type` 1, `type` 1), newest first. The first of at most 10 candidates that still reads as indexable (`GET /notes/:id?fields=id,is_conflict,encryption_applied,is_locked,deleted_time` answers 200 with all four 0) is *X*. If there is an *X*, the probe passes when `GET /search?query=id:<X>&fields=id` returns it, polled every 500 ms from the floor. If there is none (an update-only cycle, or more than 500 pages), the floor alone decides.

  Then `indexedCursor := cursorAtPing`. *W* covers both notes synced in the cycle and notes written through REST while the previous server served (L6), because those changes happened after the previous `cursorAtPing`.

*Why X found means "caught up":* X is the newest creation in *W*, the run takes changes in ascending id, and it indexes each note's current row at its first change in the run. So every note created in *W* is indexed with its current content once X is. **Residual:** a note that was only *updated* in *W* after X's creation can be found with its previous content for the length of one or two batches; and in update-only cycles the floor alone decides, which a very large delta can outrun. Both last seconds and affect only search freshness, never data.

*Fail-open bound.* If the probe has not passed **120 s** after `/ping`, `searchReady` turns true with one warning line (no note id, no query). A flag stuck at false would turn every search into a 503 (§3); late freshness is the lesser harm.

*Cost and privacy.* A few `GET` requests per cycle to `127.0.0.1` with the internal token; ids and flags only, no titles or bodies, nothing logged but counts. The probe is cancelled when the gate closes or the server stops.

*Rejected:* (a) the floor alone: correct for the S3-sized delta, early on large initial syncs, the case where an AI client most likely searches right after setup; (b) a sentinel note: writes into user data (A2); (c) `log.txt` (`Updated FTS table`): internal text, can hold titles (A1, A2); (d) the profile database (`item_changes` against `searchEngine.lastProcessedChangeId`): exact, but an internal schema and a second reader of the live profile, against CLAUDE.md's published-interfaces rule (A1 rejected it for settings).

*Seam:* `probeSearchIndex?: (api, ctx: { pingAt, indexedCursor }) => Promise<{ ready: boolean; cursorAtPing?: number }>`, injectable like `pingTarget`; unit tests drive it, the default implements the rule. `/status.searchReady` is the flag (M3-AC9's field).

**3. The search hold's bound (Q-S3-3): QA's proposal is accepted.** A call made with `withApi(fn, { search: true })` (and under option A, `{ resource: id }`) has **one** timer, `CYCLE_QUEUE_TIMEOUT`, from its arrival, covering the queue (gate closed) and the index (or blob) wait. On expiry it gets the A6 §4 / A7 §4 rejection (`{ status: 503, retryAfter, body }` at `withApi`; HTTP 503 on the gateway; an `isError` result in MCP), `fn` never runs. While the gate is open and only the index is awaited, `Retry-After` is `clamp(ceil((pingAt + 15 s − now) / 1000), 5, 60)`. Gate 1 (≤ 90 s) holds unchanged.

**4. Classifying `e2ee-password` (Q-S3-2) and the `/status` label (Q-S3-6).**
- *No non-text signal exists.* `e2ee decrypt --force` exits 1 both for a wrong password (`Master key is not loaded`, thrown via `upstream:packages/lib/services/DecryptionWorker.ts:168-172`) and for an account with no master key (`:157-180`); `app.ts:421-428` maps every command error to exit 1. The Data API is not running during the decrypt step, its `/master_keys` route is undocumented, and checking a master key ourselves would re-implement upstream's crypto.
- *Decision: one consumed English line, the A1 precedent.* `joplin sync` prints `/!\ Your password is needed to decrypt some of your data. …` exactly when an enabled master key is not unlocked by the configured password, wrong or missing (`upstream:packages/app-cli/app/command-sync.ts:256-257`; `masterKeysWithoutPassword`, `upstream:packages/lib/services/e2ee/utils.ts:397-409`, via `findMasterKeyPassword`, `:142-153`), and never for an account without master keys. The supervisor matches `(^|\s)/!\\ Your password is needed to decrypt some of your data\.` in the attempt's `sync` output under `locale` `en_GB` (A1). A4's "no CLI text" rule stands where a status code exists (`sync-auth`); here none does.
- *Classification* (a new `classifyE2ee` next to `judgeSync`, after a positive verdict):

  | `e2ee_master_password` | `sync` printed the line | decrypt | outcome |
  |---|---|---|---|
  | set | no | exit 0 | success path |
  | set | yes | exit 1 | **`e2ee-password`** |
  | set | no | exit 1 | **`e2ee-decrypt`** (§5) |
  | set | any | signal, other code, spawn error | crash (A3), as today |
  | absent | yes | not run | **`e2ee-password`** (the secret is missing) |
  | absent | no | not run | success path (§5) |

  A set secret with the line printed and decrypt exiting 0 (a legacy key unlocked through the password cache) is the success path: decrypt is what decides.
- *Behaviour:* `e2ee-password` and `e2ee-decrypt` are **configuration failures, not crashes** (QA's I-S3-2): the state becomes `degraded` with that `reason` at the first occurrence (`/healthz` 503 `{"state":"degraded","reason":"e2ee-password"}`, A6), attempts continue at one per 60 s (A3), the supervisor never exits for it, the crash window is untouched. A serve-back in this state **skips its decrypt** (it can only fail again); the pending flag stays set. Before the first success nothing is served (M1-AC15).
- *Labels* (Q-S3-6): `/status.lastSync.error` is `e2ee:password` or `e2ee:decrypt`. M3-AC9's grammar gains the family `e2ee:(password|decrypt)`.
- *Fail-safe on a bump:* if upstream rewords the line, a wrong password becomes `e2ee-decrypt` (still `degraded`, still no crash loop, a less precise reason); `ac5-neg` fails on the reason and points the bump's reviewer here.

**5. Accounts without E2EE (Q-S3-4): the `e2ee_master_password` secret becomes optional.**
- **Absent** means "this account does not use E2EE": `config --import` sets `encryption.masterPassword` to `""` (clearing an old value), and the cycle and the serve-back skip `e2ee decrypt`. If the account does use E2EE after all, the `sync` line of §4 classifies it as `e2ee-password` and the log says to provide the secret. An empty secret file is still refused at start (exit 64), as today.
- **Set on an account without master keys** gives `e2ee-decrypt`, with one log line saying that decrypt found no key to unlock and that the secret should be removed if the account doesn't use E2EE (other causes: see the CLI log). ~~It fails closed rather than serving, because the same exit also covers an unexpected decrypt error on an E2EE account, where serving would hand out encrypted items as if they were current.~~ *(Corrected 2026-12-19, A10 §2: after the first success the Data API serves in every state, `degraded` included, so this does not fail closed. It is `degraded` because it is a fault an operator must see, and because the same exit also covers decrypt errors on an E2EE account; the items synced in such an attempt are served still encrypted, marked `encryption_applied: 1`. The log line is reworded by A10 §4.)*
- A user who turns E2EE on later adds the secret and restarts (§6).
- Unchanged for E2EE accounts with the secret set: the cycle is exactly M3-AC3's.

**6. Recovery once a secret is fixed (Q-S3-5): restart the container; the supervisor does not re-read secrets.**
- Podman and compose secrets are fixed for a container's lifetime, and file-backed ones are bind mounts that keep the old inode when an editor replaces the file, so a re-read would work for some edits and silently not for others. Restarting (`podman compose up -d`) is the documented, uniform path. The `degraded` log line and the deploy guide (M5) say so.
- A3's one-per-60 s retry still recovers from fixes made *outside* the container: for `e2ee-password`, the master password changed on another device to the secret's value (the next `sync` brings the re-encrypted key); for `sync-auth`, the account's password (M3-AC18).
- *Test:* after a wrong-password run reaches `degraded`, a supervisor restarted on **the same profile** with the right secret reaches `ready` and serves every item decrypted. This proves the wrong-password run left the profile and the account usable.

**7. Search and file holds on every surface (Q-S3-7).** The hold belongs to the strategy (`withApi`), and every surface that searches uses it: MCP `search_notes` (upstream's tool through the passthrough, and the REST fallback) goes through `withApi(fn, { search: true })` (new **M4-AC21**), and so does the gateway's `GET /search` (added to **M3-AC11**). With O16 = A (2026-12-18), the gateway's `GET /resources/:id/file` (M3-AC11) and the M4-S5 attachment reads use `{ resource: id }`.

**8. Login budget (A2) restated.** The serving `server start` logs in once (upstream's client, `upstream:packages/lib/JoplinServerApi.ts:86-115`; sessions are per process, `upstream:packages/lib/SyncTargetJoplinServer.ts:27`) when it has blobs to fetch (§1). A cycle that brings attachments therefore costs 3 logins (probe, `sync`, server), ≤ 6 per minute at the 30 s spacing, still below upstream's 10. This was already true before this ruling; it is now written down.

**Upgrade impact.** New consumed interfaces (reuse map row 4):
- the `sync` line `/!\ Your password is needed to decrypt some of your data.` under `en_GB` (§4);
- `GET /events` with `cursor`, and the `id:` search filter (both documented, §2);
- upstream's 10 s `scheduleSyncTables` timer at process start, as a floor (behaviour, §2);
- the `server start` process fetching and decrypting pending blobs at boot (behaviour, §1).

A bump that changes them fails these tests: `ac5-neg` (the line), `ac6-01`/`ac6-02` and `sr*` (search readiness), `ac5-01`/`ac5-02` (blobs). Failures are fail-safe (§2's 120 s bound, §4's fallback to `e2ee-decrypt`).

**Upstream-first.**
- **U33:** retry failed resource downloads automatically (for example, `ResourceFetcher.start()` resetting `FETCH_STATUS_ERROR` with a backoff, or `joplin sync` retrying them).
- **U34:** machine-readable E2EE state from the CLI: distinct exit codes for "master key not loaded" and "no master key", or `e2ee status --json`. That would replace §4's text match.
- U3 (indexing and decryption while `server start` runs) would remove §2.

**Verification** (QA adds the cases; the IDs are suggestions):
- §1 (O16 = A): `ac5-01`/`ac5-02` read the file through `withApi(fn, { resource: id })` and get the original bytes with no retry in the test; unit `rh01` (a held file read runs once the fake resource reads `encryption_blob_encrypted: 0`), `rh02` (expiry → 503 shape, `fn` never ran), NEG `rh03` (a resource with `encryption_blob_encrypted: 0` is not held). **Measurement (QA, next contract run, every option):** after `ac5-01`'s `ready`, poll the resource for 60 s and record the time to `encryption_blob_encrypted: 0` and the file's 200; this confirms §1's mechanism.
- §2: `ac6-01`, `ac6-02`, `sr01`–`sr03` as committed; new unit `sr04` (never true before `pingAt` + 11 s), `sr05` (the probe never passes → true at `pingAt` + 120 s, one warning, no note id in it), `sr06` (no candidate → true at the floor), `sr07` (`indexedCursor` advances only on a confirmed start: a start stopped before readiness keeps the old window).
- §3: unit `sr08` (a held search call with the flag stuck false → 503 at `CYCLE_QUEUE_TIMEOUT` from arrival, `fn` never ran; control: the flag turning true at `CYCLE_QUEUE_TIMEOUT` − 1 s runs it).
- §4: `ac5-neg` as committed (with I-S3-2); unit table `e2ee01`–`e2ee06` for `classifyE2ee` (every row above), plus the labels `e2ee:password`/`e2ee:decrypt` and a serve-back in `e2ee-password` that starts no decrypt.
- §5: contract `ac21-plain` (an account without E2EE, no master secret: `ready`, items readable, no `e2ee decrypt` child), `ac21-nosecret` (an E2EE account, no secret: `degraded: e2ee-password`, no decrypt child, items not in plaintext in the profile), `ac21-plain-secret` (an account without E2EE with a secret: `degraded: e2ee-decrypt`, never `crash-loop`).
- §6: contract `ac5-recover` (§6's test).
- §7: M4-AC21 (M4-S2) and M3-AC11's new case (M3-S6).

## Amendment (2026-12-19, M3-S3 follow-up D2)
This answers D2 of `docs/test-plans/M3-S3.md` (QA's note under "QA decisions") and the lead's view on it in `docs/reviews/M3-S3-r1.md` (C5 and "View on QA's D2 note"), on `main` at `eece3db`. Upstream is read at `cli-v3.7.1` (CLI and `@joplin/lib`) and `v3.7.21` (`readme/`). §1–§2 and §4 are architect rulings that change no user-facing default. §3 changes what MCP clients see for a still-encrypted note, so it was put to the user as **O17**; *the user chose A on 2026-12-19* (ARCHITECTURE §14.3).

### A10. Decrypt failures that are not about keys, what `degraded` promises about the data, and encrypted items on our surfaces

**1. What upstream does** (read at `cli-v3.7.1`, not traced).
- *Most non-key decrypt errors do not exit 1 at all.* `e2ee decrypt` calls `DecryptionWorker.start()` with no options (`upstream:packages/app-cli/app/command-e2ee.ts:59`), so `errorHandler` is `'log'` (`upstream:packages/lib/services/DecryptionWorker.ts:146`). An error while decrypting or saving one item (a damaged cipher text, a failed write) is logged as a warning and the loop goes on (`:290-292`); the command prints its counts and exits 0. After 2 failed attempts the item is skipped in later runs (`:48`, `:232-237`) unless `--retry-failed-items` is passed (`command-e2ee.ts:119`), which the supervisor does not do. **So exit 0 already does not mean "everything is decrypted"**, and a supervisor in `ready` can serve such items.
- *Exit 1 (with `--force`) comes from:* (i) no master key loaded and none in the profile, a plain account with the secret set (`DecryptionWorker.ts:158-180`; `command-e2ee.ts:61`); (ii) `masterKeyNotLoaded`, before the loop or for one item whose key isn't loaded (`DecryptionWorker.ts:169-172`, `:283-286`; `command-e2ee.ts:69-76` rethrows it under `--force`), which without the `sync` line means a key that `masterKeysWithoutPassword` skips, a disabled one (`upstream:packages/lib/services/e2ee/utils.ts:397-409`); (iii) an error outside the per-item `try`: the item query, `ResourceService.autoSetFileSizes`, the blob count, or the application's own start (`app.ts:421-428` maps all of them to exit 1). (i) and (ii) are permanent until the configuration or the account changes. Only (iii) can be transient, and its typical causes (a full disk, an I/O error, a damaged profile) rarely clear within seconds.
- *No non-text signal tells them apart.* The exit code is 1 in every case, and the Data API isn't running during the step. A9 §4 and U34 stand.
- *How the Data API and upstream's tools treat an item that is still encrypted* (any of the cases above):
  - `GET` returns it with `encryption_applied: 1` (a documented field, `readme/api/references/rest_api.md:200`, `:296`, `:349`, `:441`, `:493`) and with an empty title and body.
  - `PUT` through REST is refused: the route merges the stored row, which carries `encryption_applied: 1`, and saves with `userSideValidation` (`upstream:packages/lib/services/rest/routes/notes.ts:543-572`, `…/rest/utils/defaultAction.ts:32-35`), which throws "Encrypted items cannot be modified" (`upstream:packages/lib/models/BaseItem.ts:1018-1019`).
  - Search never returns it (encrypted notes aren't indexed, A9 §2).
  - Upstream's AI tools, which our MCP passes through (ADR-0004): `read_image` refuses an encrypted resource (`upstream:packages/lib/services/ai/tools/global/readImage.ts:61-62`), but `read_note` returns the empty title and body without a flag (`…/global/readNote.ts:32-60`), and `update_note` saves a partial patch **without** `userSideValidation` (`…/global/updateNote.ts:62`, `:105`) and reports success. The edit is never uploaded while the row is encrypted (`itemsThatNeedSync` selects `encryption_applied = 0`, `BaseItem.ts:739`, `:757`), and the next successful decrypt saves the item from its cipher text over it (`BaseItem.ts:575-586`), so **the write is silently lost**. `delete_note` (`…/global/deleteNote.ts:24-30`) and `manage_tags` (`…/global/manageTags.ts:46`) load the row the same way; their effect on an encrypted note was not traced.

**2. Ruling on D2: the classification stays as A9 §4 has it; "data may be encrypted" is a per-item fact, not a state.**
- **Unchanged:** the A9 §4 table, the 60 s retry in `degraded` (A3), and the serve-back skipping its decrypt in `e2ee-*` states with the pending flag left set. The item that a transient (iii) leaves encrypted is decrypted by the next attempt's decrypt, at most about 60 s later.
- **Option (a), one serve-back decrypt for `e2ee-decrypt` when the secret is set and the line is absent: rejected.**
  - The row it targets is mostly the permanent cases (i) and (ii); (i) is a supported configuration error (M3-AC21 `ac21-plain-secret`). In those, the extra decrypt fails again in every attempt, once a minute. It runs before the serve-back's `server start` (A8 §1, step 1), so it adds a CLI start and the decrypt's work (about 5 s on the Pi) to every outage.
  - When it would help, a transient (iii), an immediate retry often meets the same fault, and A3's next attempt comes at most 60 s later anyway.
  - It splits one attempt into two results: a serve-back decrypt that succeeds leaves `/healthz` at `degraded: e2ee-decrypt` with nothing wrong, until the next attempt.
- **Variant considered: retry the cycle's decrypt once inside the cycle, before classifying** (only on entering the state, so the permanent cases pay once). Better than (a) on semantics, but it buys the same small gain for a rare cause and adds a branch to the cycle that QA must cover. Rejected for now; it becomes worth having if a pin bump makes (iii) common (for example a decrypt that throws on one bad item).
- **Option (c), a non-text distinction: none exists** at the pin (§1). U34 is the upstream fix.
- **Option (b) is right, but per item, not per state:**
  - `degraded` is a **signal, not a gate**. Fail-closed holds only before the first success (M1-AC15: nothing is served). After it, the Data API serves in every state (A6 §3, A8 §1). A9 §5's "fails closed" sentence was wrong and is corrected in place.
  - Items can read `encryption_applied: 1` in three cases: in `e2ee-password`/`e2ee-decrypt`, the items synced in those attempts; in `ready`, an item whose own decryption failed (§1, L30); and, for attachment blobs only, the seconds after a cycle (A9 §1, already held by `{ resource }`).
  - So the contract for every consumer is: **an item that reads `encryption_applied: 1` is not content.** `/healthz` and `/status` say why, when there is a configuration or key reason (§4).

**3. Our surfaces** (the MCP part decided by the user as **O17 = A**, 2026-12-19).
- **Gateway (M3-S6): no change.** It passes the Data API through, and the Data API marks encrypted items as desktop's Data API does. The gateway's documentation (M5 deploy guide) states the rule of §2.
- **MCP: an encrypted-item guard (O17 = A, decided 2026-12-19).**
  - *Scope:* every tool that addresses an existing note, notebook, tag or attachment by id: upstream's `read_note`, `update_note`, `delete_note` and `manage_tags` (by `note_id`) through the passthrough, the REST fallback of the same names, and our REST tools of M4-S3–S5.
  - *Rule:* inside the call's `withApi`, before the tool runs, our server reads `GET /<notes|folders|tags|resources>/:id?fields=id,encryption_applied`. If it reads `encryption_applied: 1`, the call returns an `isError` tool result (HTTP 200, as M4-AC20) with the text `<Note|Notebook|Tag|Attachment> <id> is still encrypted on this Notestead server (its decryption has not succeeded yet), so it can't be read or changed. Retry after the next successful sync; if it persists, /healthz shows why.` The tool is not run: no request reaches upstream `/mcp` or a write route. A 404 there runs the tool unchanged, so the client sees upstream's own "not found". A resource that reads `encryption_applied: 0` with `encryption_blob_encrypted: 1` is A9 §1's hold, unchanged.
  - *Lists:* `list_notebooks`, `list_tags` and our list tools return upstream's result unchanged. When at least one listed item reads `encryption_applied: 1` (one paged `GET` of `id,encryption_applied` after the tool), the result carries one more text content item: `<N> of the listed <notebooks|tags|notes> are still encrypted on this Notestead server; their titles show as empty.` `search_notes` needs nothing (encrypted notes are never indexed).
  - *Why:* without it, an AI client reads a still-encrypted note as an empty one, and `update_note` on it reports success while the write is later lost (§1). Both are the kind of LLM-facing misreport ADR-0008 exists to prevent.
  - *Alternatives:* **reuse upstream as-is** (pass everything through): rejected for the two harms above. **Leave encrypted items out of results:** rejected, because it hides that the item exists and breaks ids the client already holds. **Gate the whole MCP service on `e2ee-*`:** rejected, because it doesn't cover the per-item case in `ready`, and it would take down every note in order to protect a few.
  - *O17 = B* (pass through as upstream does) was not chosen.
- **`/status`:** carries `reason` while `state` is `degraded`, with `/healthz`'s values (§4).

**4. What the SE changes, and where.** No fix story: M3-S3 as merged matches A9, and nothing in it is wrong against this ruling except the wording of one log line.
- **M3-S5 (health and status, next after M3-S4):**
  - *The `e2ee-decrypt` log text* (lead's C5). It must say that `e2ee decrypt` **did not complete** and that the sync showed no password warning; that if the account does not use E2EE, the `e2ee_master_password` secret should be removed and the container restarted; and that otherwise the CLI log has the cause. It must no longer claim that decrypt "found no master key". Suggested: `e2ee decrypt did not complete and the sync showed no password warning; if this account does not use E2EE, remove the e2ee_master_password secret and restart the container, otherwise see the CLI log`. The existing unit expectation (`/remove the e2ee_master_password secret.*retrying in 60 s$/`) still holds.
  - *`/status.reason`:* present exactly while `state` is `degraded`, one of `crash-loop`, `e2ee-password`, `e2ee-decrypt`, `sync-auth` (the last from M3-S4), equal to `/healthz`'s `reason`; absent otherwise. This also closes QA's follow-up that crash-loop `degraded` carries no `reason`: from M3-S5, `/healthz` carries `reason: "crash-loop"` too.
- **M4-S2 (MCP passthrough):** M4-AC22, the guard of §3 (O17 = A). M4-S3–S5 inherit it for their tools.
- **Docs now (this amendment):** M3-AC20 and M3-AC21 notes, L29's wording, new L30, U35 and O17 (decided A, 2026-12-19).

**Upgrade impact.** One more consumed interface for MCP: the documented `encryption_applied` field of notes, folders, tags and resources (reuse map rows 6 and 7). A bump that drops it or stops refusing writes to encrypted items fails M4-AC22. If upstream lands U35, the passthrough part of the guard becomes redundant but harmless; the bump's reviewer may retire it for those tools. Nothing changes for the CLI interfaces of A9.

**Upstream-first.** **U35:** the AI tools `read_note`, `update_note`, `delete_note` and `manage_tags` should refuse a note with `encryption_applied` set, as `read_image` already does, and `update_note` should save with `userSideValidation`. U34 (machine-readable E2EE state) would let a later ruling tell (iii) from (i)/(ii).

**Verification** (QA adds the cases to the stories' test plans; the IDs are suggestions):
- §2: nothing new. `sb09` (M3-S3) already proves the behaviour, including that the Data API serves in `e2ee-decrypt`.
- §4, M3-S5:
  - unit `e2ee-log01`: the `e2ee-decrypt` line contains "did not complete", "remove the e2ee_master_password secret" and "see the CLI log", and does not contain "found no master key"; no secret value appears in it (planted marker). Control: the `e2ee-password` line is unchanged.
  - integration `st-reason01`: in `sb09`'s shape, `/status` reads `state: "degraded"`, `reason: "e2ee-decrypt"`, `apiUp: true`, equal to `/healthz`'s reason. **NEG:** in `ready`, `/status` has no `reason` key. Plus a crash-loop case reading `reason: "crash-loop"` on both endpoints.
- §3, M4-S2 (O17 = A):
  - unit (mocked Data API): `read_note`, `update_note`, `delete_note` and `manage_tags` on an id that reads `encryption_applied: 1` return the `isError` text, and the upstream client mock records **no call**. **NEG:** a decrypted note with an empty title and body (`encryption_applied: 0`) is read normally and the tool is called, which proves the guard keys on the flag and not on emptiness. A 404 at the pre-check runs the tool (upstream's "not found" text).
  - unit: a list with one encrypted notebook carries the extra content item with N = 1; a list with none carries no extra item.
  - contract (real CLI): a note that is still encrypted in the headless profile while the Data API serves. QA chooses the setup; one that uses only public behaviour: after the first success, another device changes the master password, then creates a note. The next cycle classifies `e2ee-password` and serves that note back still encrypted. `read_note` and `update_note` on it return the `isError` text, and after a restart with the new password, the note reads its original content. **Control:** a note seeded before the change reads normally.

## Amendment (2026-12-19, M3-S4 rulings)
These answer Q-S4-1 … Q-S4-4 of `docs/test-plans/M3-S4.md` (branch `feat/M3-S4-secrets-config` at `9d509ca`). Upstream is read at `server-v3.7.2` (the pinned test server) and `cli-v3.7.1`. They are architect rulings within decisions already taken (A4, A6, M3-AC18; O15's scope); none changes a user-facing default. *Numbering:* A10 is the M3-S3 follow-up D2 ruling on branch `docs/M3-S3-d2-followup`, which merges to `main` separately; this is A11.

### A11. `sync-auth` while serving, which 403s are `sync-auth`, `log-clipper.txt`, and the crash-loop reason

**1. Q-S4-2: a refused session probe after the first success is `degraded`/`sync-auth`, `/healthz` 503. QA's I-S4-3 and `au04` stand.**
- A6's table projects `degraded` onto 503 whatever the Data API is doing, and A6 §5 says what 503 after startup means: *needs a look: a crash loop, a wrong secret, or a stall*. A password that the server refuses is the "wrong secret" case. `e2ee-password` while serving already reads 503 the same way (A9 §4).
- **Why this is not O15's case.** O15 covers a target that is unreachable or failing: it heals by itself when the server comes back, and nobody can do anything about it on the Notestead side, so 503 would only invite a useless restart. A refused password almost never heals by itself: someone must correct the `joplin_password` secret (and restart, A9 §6) or the account's password on the server. Until then sync has stopped for good, and MCP keeps serving data that grows older every hour. Container health is the only alert channel most users have; with 200 they would learn of it only by reading `/status`. The signal is worth the `unhealthy` flag.
- **Restart-on-unhealthy stays advised against** (A6 §5, M5-AC16): a restart can't fix this either, and after one the initial attempt fails its check and serves nothing (M1-AC15). The `degraded` log line says so in plain words (A11 §4).
- **Behaviour** (as `au04` encodes): the A2 check runs before the stop, so nothing is stopped; the Data API keeps serving; the state is `degraded` with `reason: "sync-auth"` at the first refusal (I-S4-4); `/status.lastSync.error` is `target:auth:403`; one attempt per 60 s; the first passing check runs a normal cycle and returns to `serving` and 200 `ready`, without a restart.
- *Known imprecision, accepted:* on a server with LDAP login, an LDAP outage can make `POST /api/sessions` answer the same 403 for an LDAP-backed user (`upstream:packages/server/src/models/UserModel.ts:223-244` then returns no user; `SessionModel.ts:50` throws `Invalid email or password`; not traced). That reads `sync-auth` until LDAP is back, and then clears at the next 60 s attempt by itself.

**2. Q-S4-4: which responses are `sync-auth`.**
- **`auth:403` (and so `sync-auth`) requires Joplin Server's own error shape:** status 403 **and** a body that parses as a JSON object with a string `error` field. That is what the server sends for every API error (`upstream:packages/server/src/middleware/routeHandler.ts:110-115`), and it is the shape upstream's client already relies on (`upstream:packages/lib/JoplinServerApi.ts:272-281`), so it is as stable as the sync protocol (reuse map row 2). The probe reads the body only for this check; it never logs or keeps it (ADR-0008 amendment 2026-12-16).
- **Any other 403 is `http:403`, a plain failure** (A3 backoff, never `degraded`): a front proxy, WAF or Cloudflare Access page, and the server's own `invalidOrigin` refusal, which it sends as plain text (`routeHandler.ts:95-96`; a proxy Host misconfiguration, ADR-0002). Telling the user to fix the password for those would send them the wrong way. This tightens the as-built probe (`packages/headless/src/probes.ts`: any 403 → `auth:403`).
- **These are `sync-auth`, as QA proposes:** a wrong email or password; an account with MFA (`Invalid authentication code`, `SessionModel.ts:52-58`; an unattended client can't send a code); a wrong application id or application password (`upstream:packages/server/src/models/ApplicationModel.ts:170-176`); a server with local login turned off (`UserModel.ts:224-226`, `LOCAL_AUTH_ENABLED`). All are fixed in the credentials. The `degraded` log line names the fix without echoing any value: correct the `joplin_password` secret (or the account's password on the server); on an account with MFA or without local login, use an application id and application password as the sync username and password.
- **A `401` is `http:401`, a plain failure.** Joplin Server's login never answers 401 (`SessionModel` throws `ErrorForbidden`), so a 401 comes from something in front of it. A redirect to a login page is followed and ends as a 200 without a session id: `http:200`, a plain failure, as built. A 429 stays `rate-limited:<s>` (A2, M3-AC18's NEG).

**3. Q-S4-1: `log-clipper.txt` is never relayed; M3-AC8's clause means "if any line of it were relayed".**
- The supervisor relays its children's stdout and stderr and redacts `token=` in every relayed line (ADR-0008). It does not read, relay or collect `<profile>/log-clipper.txt`: it truncates it at each CLI start, so the file holds at most the current token, which never leaves the container. Relaying it would add every Data API request to the log (against A7 §3's "no probe noise") for no diagnostic value the relay doesn't already give.
- Anything that ever collects the file (a future support bundle, a test artifact) must pass it through `redact.ts` first (CLAUDE.md: never collect that log unredacted). No such collector exists today.
- M3-AC8's wording is corrected to say this. QA's I-S4-6 and its tests (`rr01`, `rr02`, `ac8-*`) already test exactly that.

**4. Q-S4-3: `reason: "crash-loop"` lands in M3-S5, not in M3-S4.**
- A10 §4 (branch `docs/M3-S3-d2-followup`) adds M3-AC22 to M3-S5: `/status.reason`, and `reason: "crash-loop"` on `/healthz` and `/status`. One criterion, one story, one set of tests, so S4 and S5 don't both touch the body contract.
- In M3-S4: the SE adds `'sync-auth'` to the reason type and the `/healthz` body (seam 1); crash-loop `degraded` keeps its body as built. No S4 test asserts `reason` for a crash loop, either present or absent (A5's rule; `tests/unit/m3-s2/healthz.test.ts:153` checks `state` only, so it survives M3-S5).
- **The `sync-auth` log line** says, without any value: the server refused the sync username or password; what to correct (A11 §2); that the Data API keeps serving the last synced data; that it retries every 60 s; and that restarting the container doesn't help unless a secret was changed. No test asserts its wording (QA's seam 2).

**Upgrade impact.** One more consumed shape: Joplin Server's JSON error body (`{"error": string, …}`) on `POST /api/sessions`. If the server changes it, a wrong password reads `http:403` (a plain failure that backs off, never ready while it lasts: fail-safe), and `ac18-wrong-password` fails on the missing `sync-auth`, which points the bump's reviewer here.

**Verification** (QA adds the cases; the IDs are suggestions; no committed test changes):
- §1: `au04` and `ac18-wrong-password` as committed.
- §2, unit (`tests/unit/m3-s1/session-probe.test.ts` or a new M3-S4 file): `sp-403-html` a 403 with an HTML body → `http:403`; `sp-403-text` a 403 with the plain-text body `Invalid origin` → `http:403`; `sp-403-json-noerror` a 403 with JSON `{}` → `http:403`; **control:** a 403 with `{"error":"Invalid authentication code"}` → `auth:403`; `sp-401` → `http:401`. In each `http:*` case: never `degraded`, the 1 s backoff, no body text in any log line (a planted marker in the body).
- §2, integration (`tests/integration/m3-s4`): a stand-in mode `proxy-403` (`text/html`) → never `degraded`, attempts back off 1, 2, 4 … s; **control:** `forbidden` (the JSON 403) → `degraded`/`sync-auth`.
- §3: `rr01`, `rr02`, `ac8-restart`, `ac8-cycle` as committed.
- §4: nothing in S4; M3-AC22's tests in S5.

## Amendment (2026-12-19, M3-F4 rulings)
These answer Q-F4-1 and Q-F4-2 of `docs/test-plans/M3-F4.md` (branch `fix/M3-F4-port-held` at `f3ae601`). Upstream is read at `cli-v3.7.1`. The change is internal to the `headless` container: no new setting, no sysctl, no upstream patch, and nothing a user configures. That is why the architect rules here and does not ask the user.

### A12. The Data API port sits outside the kernel's ephemeral range: 127.0.0.1:8091 instead of 41184

**1. The defect (QA's finding, accepted as stated).**
- 41184 lies inside Linux's default `net.ipv4.ip_local_port_range` (32768–60999). Every new network namespace starts with that default, whatever the host uses, so the `headless` container has it too.
- Between a cycle's stop and the next `server start`, the kernel may give 41184 to any loopback client in the container as its source port. Examples are the compose healthcheck's `fetch` of `:8090`, and the supervisor's own `/ping`, which self-connects when source = destination.
- Such a client socket blocks `listen()` for as long as it lives, including 60 s of TIME_WAIT. Client sockets carry no SO_REUSEADDR, so the server's own SO_REUSEADDR doesn't help. The result is EADDRINUSE, a crash (A3), and after five crashes `degraded`.
- An old server never keeps serving with an old token: nothing listens while the port is held. The defect is an outage, not a leak.

**2. Upstream facts this rests on (`cli-v3.7.1`).**
- `api.port` is a public, CLI-only integer setting ("Specify the port that should be used by the API server"; `upstream:packages/lib/models/settings/builtInMetadata.ts:2127-2135`). `config --import` sets it like any other key.
- When `api.port` is set, `ClipperServer.start()` uses it as is and does **no** port scan (`upstream:packages/lib/ClipperServer.ts:151-154`). It then calls `listen(port, '127.0.0.1')` (`:280`).
- The scan `findAvailablePort` (41184 upward for `env` prod, 27583 upward for dev; `upstream:packages/lib/randomClipperPort.ts`) runs only when `api.port` is unset. It must stay unused:
  - it would move the server to a port the supervisor doesn't ping;
  - its `tcp-port-used` connects are themselves loopback clients.
- `server start` first runs `isRunning()`, a `connect()` to `api.port` (`ClipperServer.ts:137-142`, `command-server.ts:47-51`). A self-connect there needs a source port equal to the destination port. With the destination outside the range, that can't happen.
- The supervisor already imports `api.port` on every `config --import`, including the initial one at each container start (`packages/headless/src/stopTheWorldStrategy.ts:87`). A profile volume that still holds 41184 from an earlier version is therefore overwritten at the first start after the upgrade. No migration is needed.

**3. Q-F4-2: the fix is (a), plus (c) reduced to a startup check that only logs. Option (b) is not required.**
- **(a) The default Data API port becomes `8091`** (`defaults.dataApiPort` in `packages/headless/src/supervisor.ts`). Why this port:
  - it is outside the default range (32768–60999);
  - it is also outside the ranges operators commonly widen to: 49152–65535 (IANA dynamic), and 9000–65500 or 10000–65535 (common DB/high-load tunings);
  - it is above 1024 (the CLI runs non-root);
  - it is clear of upstream's dev start port 27583;
  - it sits next to the container's other internal listeners: `web` `:8080`/`:8089`, the supervisor `:8090`.
  - Every port a Notestead container listens on now lies below 32768. This is a standing rule for future listeners (ADR-0006).
  - With this fix the kernel can never give the Data API port to a client socket, so the self-connect and the healthcheck's TIME_WAIT both become impossible. The fix needs no sysctl and no upstream change. The port never leaves the container, so users see no difference.
- **(c) A startup check that never blocks.** Once, before the first `config --import`, the supervisor:
  - reads `/proc/sys/net/ipv4/ip_local_port_range` and `/proc/sys/net/ipv4/ip_local_reserved_ports` (a comma-separated list of ports and `lo-hi` ranges, possibly empty);
  - logs exactly **one warning line** if the Data API port is inside the range and not reserved, and logs nothing otherwise.
  - The line says that a local client can take the port between cycles and make `server start` fail with EADDRINUSE. It names the two remedies: remove the container's `ip_local_port_range` override, or reserve the port (`--sysctl net.ipv4.ip_local_reserved_ports=8091`, compose `sysctls:`). It contains no secret.
  - If either file can't be read or parsed (a runtime without them, gVisor), the supervisor logs nothing and carries on.
  - The check is a pure function (the port and the two file contents in, the line or nothing out), so it can be unit-tested. It never changes the state, `/healthz` or the crash count. It runs once only, because an unprivileged container can't change its own sysctls while it runs.
  - The supervisor does **not** pick a port dynamically. A fixed port keeps the gateway (M3-AC11), the tests and the docs simple. The warning plus the reserve sysctl covers the rare widened range.
- **(b) `ip_local_reserved_ports` is not part of the default deployment.** It would add a line to every user's compose file and `docker run` command for a port that (a) already moves out of reach. It stays the documented remedy in the warning, for operators who widen the range. The M5 run docs mention it next to the healthcheck advice.
- **Rejected, as QA says:** retry or back off on EADDRINUSE (the port stays taken for up to 60 s, and every new client can take it again), and pinging less often (lower odds, same defect).

**4. Must the port be configurable? No.**
- The container's network namespace is private (no pod, ADR-0006). The only other listeners in it are ours, so there is nothing to collide with.
- The one case a different port would solve, an operator range that covers 8091, is solved better by reserving the port. That needs no new setting and no support surface.
- `dataApiPort` stays a code-level option for tests (integration tests already pass `freePort()`). No env var is added. If a real need appears later, adding a `DATA_API_PORT` setting is a user-facing change and comes back as an open question.

**5. If the operator's range was widened to cover 8091.**
- The defect returns, as rare as before (odds per connection about 1 in the size of the range; only connections made while no server holds the port count).
- The startup warning names the cause and both remedies before anything fails. If an EADDRINUSE happens anyway, the crash counting and `degraded` of A3 apply unchanged.
- Host networking (`network_mode: host`) is unsupported and out of scope. It would put the Data API on the host's loopback (against ADR-0006/0008), and the host's range would apply.

**6. The healthcheck and the readiness ping stay as they are.**
- Neither can take a port outside the range. The ping's destination port is outside the range too, so it can't self-connect.
- The ping interval (250 ms) stays as built. A 10 ms poll is no longer an F4 risk, but changing it remains a dispute-first change (M3-S2 process note).
- The production healthcheck advice (M5-AC16: a lighter command, or a longer timeout with retries) is a separate matter and stays open.

**7. Q-F4-1: wording.** QA's broader cause is right. The holder is any socket in the container's network namespace, not only a process the supervisor spawned. The final F4 criteria are below. QA copies them into the test plan.
- **F4-AC1.** After any stop the supervisor performs, no process listens on the Data API port until the supervisor starts the next `server start`. *(contract; control: the watcher saw ≥ 1 listener)*
- **F4-AC2.** Every `server start` the supervisor spawns is reaped (gone from `/proc`, zombies included) before the next one starts. *(contract)*
- **F4-AC3.** A `server start` the supervisor spawns never fails with EADDRINUSE because of any socket in the container's network namespace. With the container's default sysctls, the Data API port (default 8091) lies outside `ip_local_port_range`, so the kernel can never give it to a client socket as its source port. *(contract: `f4-c01` port facts, with P = 8091 and P outside the range; `f4-c02` the magnified loopback sweep around 41184 shows no EADDRINUSE, three `ready`, the E2EE note served. Negative controls: `f4-k01-*` (the mechanism) and `f4-k01-reserved`.)*
- **F4-AC4.** At start the supervisor logs exactly one warning line when the Data API port is inside the container's `ip_local_port_range` and not in `ip_local_reserved_ports`. The line names both remedies and carries no secret. It logs no such line otherwise, and nothing when the files are unreadable. The warning never changes the state, `/healthz` or the crash count. *(unit: the pure check over range and reserved-list strings, including the boundaries `lo`/`hi`, a single port, a `lo-hi` entry, an empty list, unparsable input. Contract: one headless run with `--sysctl net.ipv4.ip_local_port_range="1024 60999"` → the line appears; negative controls: the default run (`f4-c01`) shows no line, and the widened range plus `--sysctl net.ipv4.ip_local_reserved_ports=8091` shows no line.)*

**Seams (for QA and the SE).**
- The SE changes:
  - `defaults.dataApiPort` to 8091;
  - adds the check (§3);
  - updates the `41184` mentions in `packages/headless/README.md` and the comment in `supervisor.ts`.
- QA owns the test side and decides the details:
  - the harness constant `dataApiPort` in `tests/contract/support/headless.ts`;
  - the in-container fixtures that hard-code 41184 (better: they take the port as an argument);
  - the watcher's `ports`;
  - the comments in `tests/stack/compose*.yaml`;
  - the unit harnesses that pass 41184 explicitly (they may keep doing so; they test no default).
  - `f4-c02` keeps its window around 41184 on purpose: the defect's original port, inside the default range.
- Integration tests that run the supervisor on the host keep `freePort()`. The host's loopback and its range are out of scope.

**Upgrade impact.**
- One more consumed behaviour: a set `api.port` is used as is, with no scan (reuse map row 5 already lists `api.port`).
- If upstream started scanning anyway, or ignored `api.port`, the CLI would listen on 41184+ while the supervisor pings 8091. The initial attempt would then never become ready, which fails safe (nothing reachable serves), and `f4-c01` and every contract `ready` wait would fail on the bump.

**Upstream-first.** Nothing to propose: upstream's setting already does what we need. A note for the docs at most: the CLI's default 41184 is inside Linux's ephemeral range, and a headless `server start` that restarts often should set `api.port` below 32768.

**Verification.** F4-AC1–AC4 as worded in §7: `f4-k01-*`, `f4-c01`, `f4-c02`, `f4-c03`, `ac19-healthz-cycles` and `ac20-serve-back` with `ports: [dataApiPort]`, plus QA's new unit and contract cases for F4-AC4. The IDs are QA's to choose.

## Amendment (2026-12-20, M3-S5 rulings)
These answer Q-S5-1 … Q-S5-7 of `docs/test-plans/M3-S5.md` (branch `feat/M3-S5-health-status` at `d958ad5`) and the lead's M3-S4 nit 2 (`docs/reviews/M3-S4-r1.md`), and they confirm QA's I-S5-1. Upstream is read at `cli-v3.7.1`, and the installed `joplin@3.7.1` / `@joplin/lib@3.7.1` package was checked on the Pi. §0–§6 are architect rulings: they are internal, or they give the meaning of fields the backlog already names, so they don't need the user. §7 is the user's decision (**O18**, ARCHITECTURE §14.2). This amendment only records the default that holds until the user decides.

### A13. The `syncVersion` guard, what the `/status` fields mean, and which `degraded` reason applies

**0. I-S5-1 is confirmed: `/status.state` uses `/healthz`'s words.** The values are `starting`, `ready`, `syncing`, `stalled`, `degraded` and `stopping`. The field is computed from the same `status()` snapshot with the same stall rule (`healthBody`), so at the same moment it equals the `/healthz` body's `state`. `SyncState` (`serving`, `cycling`, …) stays internal, and no consumer ever sees it. This gives one vocabulary for the two endpoints of one server, and A10 §4's verification ("in `ready`, `/status` has no `reason` key") already reads it this way.

**1. Q-S5-1: how the CLI's `syncVersion` is read, and failing closed.**

*Facts (verified on 2026-12-20). The test plan's premise needs one correction:*
- **`joplin version` does print the value.** The line is `Sync Version: 3` (`upstream:packages/lib/versionInfo.ts:100`, `Setting.value('syncVersion')`). It is the same value `MigrationHandler.checkCanSync` compares with the target's `info.json` (`upstream:packages/lib/services/synchronizer/MigrationHandler.ts:70-80`), and the line has been there since at least 2020.
  - The line is translated: a profile created under `LANG=fr_FR.UTF-8` prints `Version de Synchro : 3`.
  - The command needs a profile. It creates one: database, migrations, profile version 53.
  - It took 3.8–4.6 s on the Pi.
- **The constant** is `Setting.constants_.syncVersion` (`upstream:packages/lib/models/Setting.ts:306`). In the published package it is `node_modules/@joplin/lib/models/Setting.js:1277`, `    syncVersion: 3,`. That is the only line in the whole published `@joplin/lib` that matches `^\s*syncVersion:\s*\d+,?\s*$`. `@joplin/lib`'s `package.json` has no `exports` map, so the file can be resolved.
- **Nothing else exposes the value.**
  - `joplin config syncVersion` fails with `Unknown key`: the command calls `Setting.settingMetadata` (`upstream:packages/app-cli/app/command-config.ts:77`, `Setting.ts:580`), which knows only settings, not constants.
  - No REST route exposes it.
  - The plugin API's `joplin.versionInfo()` returns it, but only inside a plugin.

*Decision.*
- **The runtime reader is `readCliSyncVersion(cliPackageDir)`** (QA's seam 3).
  - It resolves `@joplin/lib/package.json` **from the `joplin` package directory** with `createRequire(<cliPackageDir>/package.json)`. That is the copy the CLI itself loads, not whichever one happens to be hoisted next to the supervisor. It works under ts-jest (CommonJS) and in the image.
  - It reads `<lib dir>/models/Setting.js` **as text** and returns the integer from the single line that matches `^\s*syncVersion:\s*(\d+),?\s*$` (multiline).
  - It throws if there are no matches, more than one, or the file can't be read.
  - It never `require`s upstream code, so the supervisor loads none of the lib's module graph and runs none of its side effects. It starts no child process.
- **Why not `joplin version` at start.** It is the published interface, but:
  - it adds a CLI start (about 4 s on the Pi) to every container start;
  - it needs a throwaway profile on a writable path (the root filesystem is read-only, M3-AC7);
  - its output is translated text.

  Running it on the real profile is ruled out: a newer CLI would migrate the profile before ADR-0005 §4's pre-upgrade snapshot.
- **Why not `require` `Setting.js`.** That loads the lib's module graph into the supervisor (memory on the Pi, an uninitialised `shim`, side effects) to read one integer.
- **The drift oracle (contract).** The internal file read sits behind `readCliSyncVersion` and is checked against the published interface. In the built image, the test runs `joplin --profile <throwaway dir on a writable path> version` with `LC_ALL=C.UTF-8 LANG=C.UTF-8` (the default locale, English). The `Sync Version: N` line must be present, N must equal `readCliSyncVersion` for the installed package, and N must equal the pin. The check runs in every contract run, so it also runs on every bump PR (M6-AC2 reuses it). It catches the one way the text read could fail open: a stale `syncVersion: 3,` literal left in `Setting.js` after the real constant has moved.
- **Every case the guard can't confirm exits 3** (QA's proposal, accepted):
  - the CLI's value differs from the pin's;
  - the CLI's value can't be read (the lib isn't found, the file is missing, zero or several matches);
  - the pin can't be read (the file is missing, the JSON is invalid, or `syncVersion` is not a positive integer).

  The supervisor logs exactly one line. It names `syncVersion` and then either gives both values and the pin file's path, or says which of these could not be read and from which path (never file content).

  It is 3, not 64, for this reason: 64 means "a setting the operator gave is wrong", while the pin and the CLI ship inside the image, so the fix is a different image. One code for "the version guard refused" also keeps monitoring simple.

  The order is: the configuration checks (exit 64) first, then the guard, then the health endpoint and the first CLI child (I-S5-3 holds). `exitCodes.syncVersion = 3`, and README §Exit codes lists it.
- **Out of scope here:**
  - The web ref's `syncVersion` is checked at build time (M6-AC2).
  - The target's `info.json` version: upstream's `checkCanSync` refuses a target with a higher or lower version (`outdatedClient` / `outdatedSyncTarget`), and the supervisor never passes `--upgrade` (ADR-0005 §3). Such a sync fails as an ordinary failed attempt.
- **Upstream-first, U36:** `joplin version --json` printing `{version, profileVersion, syncVersion}` (the object the plugin API's `versionInfo()` already returns). It would remove both the text read and the oracle.

**2. Q-S5-2: values that don't exist yet are `null`, and the percentiles are integers.**
- The keys M3-AC9 writes without `?` are **always present**. Before a value exists, it is `null`:
  - `lastSync` until the first attempt has ended;
  - `lastSuccessAt` until the first success;
  - `nextSyncAt` while no attempt is due (§3);
  - `outageMsP50` and `outageMsP95` until the first measured cycle.

  A missing value is never `0` (that would read as "no outage"), never `""` and never absent.
- `reason`, `outageSince` and `lastSync.error` are `?` fields. They stay **absent** when they don't apply (A7 §5, A10 §4).
- The types:
  - `outageMsP50`/`outageMsP95`: integer milliseconds (`Math.round`).
  - `queuedRequests`: an integer ≥ 0.
  - `cliVersion`: the installed `joplin` manifest's version string (I-S5-4 confirmed).
  - `syncVersion`: the integer from §1. It is always present, because the supervisor only runs if the guard passed.

**3. Q-S5-3: `nextSyncAt` is when the next attempt of any kind is due to start.**
- **What it means:** the time of the next sync attempt, whatever starts it:
  - a scheduler cycle: the timer, the write debounce or a pending manual request, pushed to the 30 s spacing (`Triggers`, A2);
  - a retry: A3's backoff, `max(backoff, Retry-After)` (A2), or 60 s in `degraded`.
- **Its value in each situation:**

  | Situation | `nextSyncAt` |
  |---|---|
  | Idle and serving | the scheduler's earliest due time after the spacing (QA's `Triggers.nextDueAt()`) |
  | Waiting to retry (between initial attempts, after a failure, in `degraded`) | the retry's due time |
  | An attempt is running (from its start to the end of its serve-back, if any) | `null` |
  | `stopping` | `null` |

  This replaces the Q-S5-2 premise that there is "no `nextSyncAt` before the first success": between initial attempts the retry time is known.
- **Why "any kind":** the consumer's question (MCP `sync_status` in M4, or a user asking when a phone edit will arrive) is "when does the headless service next talk to the server?". During a backoff, the scheduler's own time would be wrong, because a request made then joins the retry (`triggers.ts`, `request` while `busy()`). A8 §3 (retries are not scheduler cycles and don't move the timer) is unchanged: it fixes the timer's origin, not this field.
- **Implementation hint:** the strategy keeps the deadline of the wait it is in, and `/status` uses it while the strategy is waiting to retry. While idle, it uses the scheduler's due time.

**4. Q-S5-4: `queuedRequests` counts the calls waiting to start.**
- **Counted:** every `withApi` call that has arrived and whose `fn` has not started. That is the closed-gate queue plus every `{ search }` / `{ resource }` hold, including a hold whose readiness check is still running.
- **Not counted:**
  - calls that are running, including calls still in flight during a drain (A7 §2: they run, and an overrun is already logged);
  - calls refused at `CYCLE_QUEUE_TIMEOUT` (they leave the count when refused);
  - calls cancelled at shutdown.
- **Reason:** it answers "how many callers are waiting for us", which is what a gateway or MCP caller's latency depends on.
- **Note for QA:** a hold that is satisfied at once (`rh03`'s NEG) may sit in the set for one microtask. A test reads the count after `fn` has started, or after the refusal.

**5. Q-S5-5: the last 25 measured cycles; p50 is the existing median, p95 is nearest-rank.**
- **The window** is the gate's existing ring of the last 25 measured outages. Only successful cycles count (A7 §2, A8 §1), and the initial attempt does not (nothing was served before it). The ring is kept in memory and is empty after each start, so the fields are `null` again (§2).
- **The same samples feed `Retry-After`** (A6 §4), so `/status` and a 503 agree.
- **p50** is the gate's existing median (the mean of the two middle values when the count is even), rounded.
- **p95** is nearest-rank: `sorted[ceil(0.95 × n) − 1]`. It is always an observed value, so no interpolation choice is involved. Below 20 samples it is the maximum, and with 25 samples it is the 24th.
- **Examples:** `st05`'s three samples give p50 20 000 and p95 30 000.

**6. Q-S5-6 and the lead's M3-S4 nit: one reason at a time; a reason ends with a success or when the step that decided it passes.**
- **Which reason applies.** The most recent degrading event decides. A degrading event is either:
  - a configuration failure (`sync-auth`, `e2ee-password`, `e2ee-decrypt`), noted at the end of the attempt as built; or
  - a crash that leaves ≥ 5 crashes in the 120 s window (A3). This now also counts while the state is already `degraded`, and it sets `crash-loop`.

  Within one attempt, the serve-back's crashes come before the attempt's configuration failure is noted (`attempt` → `serveOnly` → `recover`). An attempt that fails on configuration therefore ends with that configuration reason, which is the cause the operator has to fix.

  | Case | Reason |
  |---|---|
  | In `e2ee-decrypt`, then attempts whose only failures are crashes reaching 5 in 120 s | `crash-loop` |
  | In `crash-loop`, then a `sync-auth` refusal | `sync-auth` |
  | In `sync-auth`, then the target is down: a non-degrading failure that never reaches the session probe (unreachable, 429, `http:*`) | `sync-auth` is **kept** |
- **When a reason ends.** A reason is not stale just because a later attempt failed differently. It is stale when evidence disproves it:
  - **A success** clears any reason and leaves `degraded` (as built).
  - **A configuration reason is cleared when a later attempt passes the step that decided it:**
    - `sync-auth` when the session probe passes (the server accepted the login);
    - `e2ee-password` and `e2ee-decrypt` when an `e2ee decrypt --force` exits 0.

    If that attempt still fails afterwards, the state is what the failure alone gives: `degraded` with `crash-loop` if the window holds ≥ 5 crashes. Otherwise it is **not** `degraded`: A6's projection of an ordinary failure applies (after the first success the serve-back, then 200 `ready`), with A3's backoff. The supervisor logs one line, `degraded (<reason>) cleared: <the step> passed`, with no values.
  - **`crash-loop`** ends only with a success, or when a configuration reason replaces it. The crash window is A3's, and only a success clears it.
- **Why:**
  - Keeping a reason across a failure that never reached its deciding step is correct: nothing has shown that the configuration is right, and A6 already says that a target that is down is not unhealthy.
  - Keeping it after its own step has passed is not correct. For example, `sync-auth`'s log and the 503 would keep telling the user to correct a password the server has just accepted.
  - This narrows A3's "`degraded` lasts until an attempt succeeds" for configuration reasons only (A9 §4 had reused A3's rule for them). Crash loops are unchanged.
- The lead's nit 2 is resolved this way. The unreachable case it names is intended behaviour, and the disproved case is the change.

**7. Q-S5-7: publishing the endpoints through `web` is not in M3-S5, and it is the user's decision (O18).**
- M3-S5 builds and tests only the default: neither endpoint is published (`ac9-status-container`). M3-AC9's "unless the user explicitly opts in" stays a promise. No opt-in exists until the user chooses one, and any opt-in comes back as its own criterion and test.
- The options and the recommendation are in ARCHITECTURE §14.2 O18. In short:
  - **A:** no opt-in in v1 (recommended);
  - **B:** opt-in, `/healthz` only, without a token, for an external uptime monitor;
  - **C:** opt-in, `/healthz` and `/status` behind the gateway token.

  `/status` is never published without a token: it names the exact upstream CLI version and the sync timing.

**Alternatives considered.**
- *§1, reuse upstream as-is (`joplin version`) at runtime:* rejected for the cost and the profile hazard above. It is kept as the contract oracle instead.
- *§1, `require` the constant:* rejected (see above).
- *§1, no runtime guard, checked only at build time (`check:pin`, M6-AC2):* rejected. A rebuilt image or a local install with a different `@joplin/lib` inside the floating `~3.7` range (ADR-0005 Context) would never be checked again before it talks to the user's server.
- *§2, absent keys instead of `null`:* rejected. A client can't tell "not yet" from "not supported", and M3-AC9 writes these keys without `?`.
- *§3, the scheduler's time only:* rejected, because it is wrong during every backoff.
- *§5, an interpolated p95:* rejected. It gives a value that was never observed, and with fewer than 20 samples it depends on the interpolation formula.
- *§6, the first reason wins until a success:* rejected. It hides a new `sync-auth` behind an old `crash-loop`.
- *§6, also clearing a reason on any non-degrading failure:* rejected. `degraded` would then have no reason, which breaks M3-AC22's invariant, or it would end without evidence.

**Consequences.**
- One new exit code (3).
- `/status` has a fixed shape with `null` for values that don't exist yet.
- `degraded` for a configuration reason can now end without a success, which needs small changes in `stopTheWorldStrategy.ts` (`setState`, the probe pass, a decrypt that exits 0).
- The size of M3-S5 stays S.

**Upgrade impact.** §1 adds one consumed upstream **internal**: the text of `@joplin/lib/models/Setting.js`, its `syncVersion:` line. It also adds one published interface, used **only as a test oracle**: the `Sync Version:` line of `joplin version`.
- If upstream moves the constant or changes the line, the reader throws, and the supervisor exits 3 at every start. That fails closed and is visible, and the bump PR catches it in `vg01` and the oracle contract case before any release.
- A stale literal is caught by the oracle.
- Reuse map row 8 (ARCHITECTURE §6) names both.
- §2–§7 consume nothing new.

**Verification** (the IDs are QA's to choose):
- §0: `st02`, `rs06` and `st-reason03`, as committed.
- §1:
  - `vg01` as committed.
  - **Reader NEGs (unit):** a fixture package whose `Setting.js` says `syncVersion: 4,` gives 4. A fixture with no matching line, and one with two, throws. A `joplin` package that has no resolvable `@joplin/lib` throws.
  - **Refusal (integration):** `pv01`–`pv03` as committed, plus an unreadable pin (missing, invalid JSON, `syncVersion: "3"`) and an unreadable CLI value. Each one exits 3 with one line saying what could not be read, starts no CLI child and opens no health port.
  - **Oracle (contract):** in the image, `joplin version` on a throwaway profile under `LANG=C.UTF-8` prints `Sync Version: N`, and N equals `readCliSyncVersion()`, which equals the pin.
- §2: a unit case before the first attempt ends, and one between a failed initial attempt and its retry. Every M3-AC9 key is present; `lastSync`, `lastSuccessAt`, `outageMsP50` and `outageMsP95` are `null`; `outageSince` and `reason` are absent; the percentiles are integers once measured.
- §3:
  - `st07` as committed.
  - **Unit:** during an attempt, `null`. During the backoff after a failed cycle, the retry's due time (± slack). In `degraded`, the last attempt's end plus 60 s. Between initial attempts, the retry time. In `stopping`, `null`.
- §4: `st04` as committed, plus a `{ search: true }` hold and a `{ resource }` hold that each count 1 while held and 0 once `fn` has started, and a call in flight during a drain that counts 0.
- §5: `st05` and `st06` as committed, with p95 now exact: 30 000 ± 250 for three samples. A unit case with 26 samples shows that the first is dropped and that p95 is the 24th sorted value.
- §6 (unit, with integration at QA's discretion):
  - `crash-loop` → `sync-auth`;
  - `e2ee-decrypt` → `crash-loop` through crash-only attempts;
  - **the lead's nit:** `sync-auth` followed by an unreachable target keeps `sync-auth` and 503;
  - **the disproved case:** `sync-auth`, then a probe that passes and a negative verdict. The result is no `reason` key, not `degraded`, `/healthz` 200 `ready` after the serve-back, `lastSync.error` a `verdict:` label, and one "cleared" log line.
  - **`e2ee-decrypt` cleared:** a decrypt that exits 0, then a `server start` crash with fewer than 5 crashes in the window, leaves `degraded`.
  - **NEG:** `crash-loop` followed by only non-crash failures stays `crash-loop`.
- §7: `ac9-status-container` as committed (the default only).

## Amendment (2026-12-21, M3-S6 rulings)
These answer Q-S6-1 … Q-S6-13 of `docs/test-plans/M3-S6.md` (branch `feat/M3-S6-data-api-gateway` at `6d402a0`) and decide QA's proposed split. Upstream is read at `cli-v3.7.1` (the CLI and `@joplin/lib`) and `v3.7.21` (`readme/`). The user decided **O18 = A** on 2026-12-21: `/healthz` and `/status` stay internal, and the gateway publishes only `/api/*`. §1–§10 are architect rulings. They narrow the gateway to the interfaces the gate-1 reuse map already names (ARCHITECTURE §6 row 6), and they change no user-facing default and no CLAUDE.md rule. §11 is the user's decision (**O19**). This amendment records only the default that holds until the user decides.

### A14. The Data API gateway: routes, authentication, headers, caps, the `file:` guard, logs, and the front-proxy question

**Upstream facts these rulings rest on** (`cli-v3.7.1`):
- **Route table.** `Api` routes the first path segment through `resourceNameToRoute_`: `ping`, `notes`, `folders`, `tags`, `resources`, `master_keys`, `search`, `services`, `auth`, `events`, `revisions`, `mcp` (`upstream:packages/lib/services/rest/Api.ts:114-127`). `parsePath` trims the leading slashes (`ltrimSlashes`) and splits on `/`, without percent-decoding or dot-segment normalisation (`Api.ts:164-175`). `ClipperServer` takes the path from the legacy `url.parse(request.url, true)` (`upstream:packages/lib/ClipperServer.ts:217`). That parser turns `\` into `/` before the query.
- **Documented routes.** `readme/api/references/rest_api.md` documents `ping`, `search`, `notes`, `folders`, `resources`, `tags`, `revisions` and `events`. `auth` is documented separately as the web clipper's pairing flow (`readme/dev/spec/clipper_auth.md`). `master_keys`, `services` and `mcp` are not part of the Data API reference.
- **`auth`.** `POST /auth` creates a pairing token. `GET /auth/check?auth_token=` returns **the Data API token itself** once a GUI has accepted the pairing. `GET /auth/check?token=` answers whether a token is valid (`upstream:packages/lib/services/rest/routes/auth.ts`). All three need no token (`Api.ts:255-262`). `ClipperServer` refuses them from `http(s)` origins (`ClipperServer.ts:25-42, 219-223`).
- **`master_keys`** is `defaultAction` on master keys (`routes/master_keys.ts`). That means read, create, change and delete of the account's E2EE key records, which then sync to every device.
- **`mcp`** is upstream's JSON-RPC endpoint (`routes/mcp.ts`). Our MCP server (ADR-0004) fronts it with the body sanitizer, `MCP_READ_ONLY`, the rate limits, trash-by-default and O17's encrypted-item refusal.
- **CORS.** Every answer carries `Access-Control-Allow-Origin: *`, and `OPTIONS` is answered 200 before any token check (`ClipperServer.ts:165-175, 243-245`).
- **Multipart.** A body is multipart only when `Content-Type` starts with `multipart/form-data`, case-sensitively (`ClipperServer.ts:247`). The note `POST` handler then receives the first `props` field as its body (`:255`).
- **Error bodies.** Every error body, including a 404, carries the error's stack trace (`ClipperServer.ts:225-238`).
- **`file:` downloads.** `POST /notes` downloads the image URLs found in the note after `markdownUtils.unescapeLinkUrl` (`%20`, `%28`, `%29`) and takes the scheme from WHATWG `new URL()` (`upstream:packages/lib/services/rest/routes/notes.ts:260-293`, `upstream:packages/lib/urlUtils.ts:15-26`). WHATWG parsing drops leading C0 controls and spaces, and removes ASCII tab, LF and CR anywhere. So `%20file:///…` and a `file:` split by a tab are both still `file:`.

**1. Q-S6-1: how `web` reaches the gateway.** The upstream is fixed at `headless:8090`, the compose service name. There is no setting for it, just as `web:8089` is fixed for `headless`. The `/api` upstream gets the same `transport http { dial_timeout 10s }` as the Joplin Server proxy (ADR-0012), no active health check, and no `response_header_timeout` of 90 s or less (A6 §4). An operator who renames the service is outside the supported compose file.

**2. Q-S6-2: the accepted values.** For `DATA_API_GATEWAY` (in `web` and in `headless`) and for `GATEWAY_ALLOW_FILE_URLS` (`headless`):
- Unset or empty means off. Exactly `true` means on. Exactly `false` means off.
- Any other value is refused at start: exit 64, with one line naming the variable and the accepted values. It is compared exactly, with no case folding and no trimming, as `PLUGIN_REPACKAGER` is.
- `GATEWAY_ALLOW_FILE_URLS` is validated even while the gateway is off, so a typo shows before the day it matters.
- A `web` with the gateway on in front of a `headless` with it off answers the supervisor's `404 {"error":"not found"}`. That is a configuration mismatch, not a leak, and the deploy guide (M5-S4) sets both from one `.env` value.

**3. Q-S6-3 and Q-S6-9: the token and authentication.**
- **Format.** `/run/secrets/gateway_token` has one trailing newline stripped, as every secret does (I-S6-3). The result must match `^[A-Za-z0-9._~-]{32,512}$`, the URL-unreserved characters. Otherwise the supervisor exits 64 with one line naming `gateway_token` and the rule, never the value. This way the `?token=` form needs no percent-encoding, and a token can't be broken by `+`-as-space or `&`. The docs suggest `openssl rand -hex 32`, which gives 64 hex characters.
- **Credentials presented.**
  - Each `Authorization` header whose scheme is `Bearer`, matched case-insensitively (RFC 9110 §11.1), followed by one or more spaces and a non-empty token with no further whitespace.
  - Each query parameter whose name, decoded as Node's `querystring` decodes it (upstream's own parser), is `token`, with its decoded value.
- **The rule.** At least one credential is presented, and **every** presented credential equals the gateway token. Anything else is 403:
  - none presented, or `Bearer` without a token, or another scheme (`Basic`) and no `?token=`;
  - any presented value that differs, including the internal `api.token`;
  - a Bearer and a `?token=` that disagree, or two `token` parameters that disagree.
  - An `Authorization` header with another scheme next to a valid `?token=` is ignored, not refused. It may belong to a proxy in front.
- **Comparison.** Compare the SHA-256 digests of the presented value and the gateway token with `crypto.timingSafeEqual`. The comparison runs in constant time whatever the lengths, and it never throws.
- **The 403.**
  - The status is 403 with `Content-Type: application/json` and exactly `{"error":"Invalid or missing gateway token"}` for every case, so there is no oracle.
  - It never echoes a presented value.
  - It is answered **before the body is read**, with `Connection: close`. An unauthenticated client can't make the supervisor buffer anything.
- **Every method needs the token, `OPTIONS` and `GET /ping` included.** Upstream lets `/ping` through without a token. Through the gateway nothing is unauthenticated, so the gateway tells no one on the network that it exists.
- **The forwarded request** carries exactly one `token`, the current internal one, appended after every other parameter. Those keep their order and their raw spelling. Every parameter named `token` in the client's query is removed.

**4. Q-S6-5: which routes are forwarded. Only the documented Data API.**
- **The allow-list** is `ping`, `notes`, `folders`, `tags`, `resources`, `search`, `events` and `revisions`. These are `rest_api.md` exactly, and ARCHITECTURE §6 row 6, which gains `events`.
- **Not forwarded:**
  - `mcp`: it would bypass every MCP protection in ADR-0004 and ADR-0008, and `/mcp` already publishes MCP properly.
  - `auth`: its `check?auth_token=` answer is the internal token, and its `check?token=` answer is a validity oracle. The CLI has no GUI to accept a pairing, and the gateway has its own token.
  - `master_keys`: through it, a client could delete or replace the account's E2EE keys on every device.
  - `services`.
  - Any route upstream adds later. A new route is exposed only by a reviewed change to this list (ADR-0005 bump review).
- **How the route is decided.**
  - The gateway takes the request path after the `/api` prefix, up to the first `?`. It decides on **that exact string**, which it also forwards unchanged, and it never normalises the path. Use `http.request({ path })` with the string. Never build the target with WHATWG `new URL()`, which would resolve `notes/../mcp` to `mcp` after the check.
  - The route is upstream's rule: leading `/`s trimmed, the text up to the next `/`. It is compared exactly, case-sensitively and without percent-decoding, against the list.
  - A path that contains `\` is never forwarded, because the legacy parser rewrites it.
- **What a client sees for anything else.** After authentication, the gateway's own `404`, `Content-Type: application/json`, `{"error":"Not Found"}`. Nothing is forwarded.
  - This covers `/api`, `/api/`, `/api/mcp`, `/api/MCP`, `/api/%6dcp`, `/api/auth/check`, `/api/master_keys` and `/api/\mcp`.
  - A path whose route is allowed is forwarded as it is, dot segments included. For example `/api/notes/../mcp` reaches the notes route with id `..`, which is harmless.
- **Effect on QA's rows.** `ac11-equal` and `rl01` change their unknown-route case to "the gateway's 404, never forwarded". The negative cases above are added as unit rows. The contract keeps one unknown-route control (`/api/nstnosuchroute`, 404, absent from `log-clipper.txt`), and M3-AC13's access-line control still has its line.

**5. Q-S6-12: CORS, `OPTIONS`, and which headers cross the gateway.**
- **Forwarded to the CLI:** only `Content-Type` (as received, when present), a recomputed `Content-Length` and the `Host` of `127.0.0.1:8091`. Never `Authorization`, `Cookie`, `Origin`, `Referer` or any `Cf-*` header.
- **Relayed to the client:**
  - only `Content-Type`, `Content-Disposition` and `Content-Length`, plus the gateway's own `Retry-After` on its 503;
  - every `Access-Control-*` header is dropped;
  - `web` adds `Cache-Control: no-store, no-transform` (ADR-0008).
- **`OPTIONS`** is authenticated like any method. A browser preflight never carries the token, so it gets the 403, and no other origin can call the gateway from a page. An authenticated `OPTIONS` is forwarded like any request, with the CORS headers dropped from its answer.
- **Why.** The gateway serves scripts and tools, not pages on other origins. `*` would let any page in the user's browser read decrypted notes once it holds the token. This narrows upstream's behaviour and is stated as limitation **L31**.
- **`web`** strips `Cookie`, `Cf-Access-Jwt-Assertion`, `Cf-Access-Authenticated-User-Email` and `Cf-Access-Client-Secret` before `headless`, as it does for the Joplin Server (ADR-0002 rule 3). It passes `Authorization` through.

**6. Q-S6-4: caps, the order of the checks, and timeouts.**
- **The order** for each request:
  1. authenticate (§3, 403);
  2. route (§4, 404);
  3. body under the cap (413);
  4. for a notes `POST`, the `file:` guard (§7, 400);
  5. for a non-multipart `POST`/`PUT`, the escape (ADR-0013);
  6. `withApi(fn, { write?, search?, resource? })` (§8, A9 §7);
  7. forward, then relay. A connection error gives 502 (A7 §2).
- **The caps** are counted on the client's bytes as received, after de-chunking and before escaping. Each request is buffered completely before `withApi`, because a held request must not hold the client's upload open for up to 90 s.
  - **10 MiB** (10 485 760 bytes) for every body that upstream does not treat as multipart, and for every request to the `notes` route. This is the MCP cap in ADR-0008. `gatewayMaxBodyBytes` exports this value.
  - **100 MiB** (104 857 600 bytes) for multipart requests to the other routes, which in practice means `POST`/`PUT /resources`. It is exported as `gatewayMaxUploadBytes`. Through the Cloudflare Tunnel, Cloudflare's own limit (100 MB on Free and Pro, reuse map row 11) applies first.
  - A `Content-Length` over the cap gets 413 at once. A chunked body gets 413 as soon as it passes the cap. Both answer `Content-Type: application/json` and `{"error":"Request body too large: the gateway accepts at most N bytes"}` with `Connection: close`, and are never forwarded.
- **`web` sets no cap of its own.** The supervisor is the single place.
- **Timeouts on `:8090`.** `headersTimeout` stays at 10 s. With the gateway on, `requestTimeout` (receiving the whole request) rises to 300 s, so a 100 MiB upload over a slow link isn't cut. No timeout of ours applies to the answer beyond `CYCLE_QUEUE_TIMEOUT` (the hold) and A7 §2 (the drain). The existing 10 s value would cut legitimate uploads, so the SE changes it. QA adds a unit row: a body that is still arriving after 11 s completes.

**7. Q-S6-10: the `file:` guard rejects every `file:` in the four fields, after the decodings upstream's URL handling can apply.**
> *Revised 2026-12-22 by A16.* The three normalisation steps below are **superseded** by A16 §1 (the principle) and §2 (a repeated round of removing backslashes, whitespace, controls and format characters, decoding HTML references, and percent-decoding), with A16 §3 for which texts are checked. They are kept here as the record of the M3-S6b build. Everything else in §7 stands.
- **Scope.** Every `POST` whose route (§4) is `notes`, whatever its id, link, query or `Content-Type`.
- **What is checked.**
  - The body is decoded once as UTF-8 and parsed with `JSON.parse`. This is the same text and the same parser upstream uses, so duplicate keys resolve alike, and the `file:` spelling is checked as `file:`.
  - The top-level `body`, `body_html`, `image_data_url` and `base_url` are checked. A non-string value is checked as its JSON text.
- **Each value is normalised in this order before the check.**
  1. Decode HTML character references as HTML5 does: decimal and hex numeric references, with or without the `;`, and the **named** references (`&colon;`, `&Tab;`, `&NewLine;`, …). Use a maintained HTML5 decoder, for example `entities` (BSD-2-Clause).
  2. Replace `%20`, `%28` and `%29` as `unescapeLinkUrl` does.
  3. Remove every ASCII tab, LF and CR.
- **The check.** The value is refused if it then contains `file:`, case-insensitively, **anywhere**.
  - Prose such as "Profile: …" or "see file: x" is a false positive, and that is accepted. A word-boundary rule would be unsafe: `![](%20file:///…)` has a scheme character before `file:` and is still downloaded (WHATWG strips the leading space).
  - The 400's text gives the way out, so a false positive costs one more call, not a rephrase. The answer is `Content-Type: application/json` with `{"error":"POST /notes: <field> contains \"file:\"; the gateway refuses it because POST /notes copies file: URLs into the note. Create the note without <field>, then set it with PUT /notes/:id, which never downloads files (or set GATEWAY_ALLOW_FILE_URLS=true)"}`. `<field>` is the first offending field. The note text is never echoed.
- **A body that isn't valid JSON** is forwarded. Upstream's `JSON.parse` of the same text fails too, so nothing is downloaded, and ADR-0013 keeps its outcome.
- **Multipart to the notes route.** A notes `POST` that upstream would read as multipart (`Content-Type` starting with `multipart/form-data`) is **refused with 400** while the guard is on. `{"error":"POST /notes through the gateway takes a JSON body"}`. The documented `POST /notes` is JSON, so the gateway needs no multipart parser, and no parser of ours can disagree with `multiparty` about which `props` field counts. With `GATEWAY_ALLOW_FILE_URLS=true` it is forwarded byte for byte. QA's multipart-`props` variants therefore all expect 400, the clean twin included, and `fg06` expects the multipart variant forwarded.
- **Out of scope.** `PUT /notes/:id` is not guarded (ADR-0008: it never downloads), and `http(s):` downloads are left to the egress confinement (M3-S9).

**8. Q-S6-8: gateway writes arm the write debounce.** Every forwarded request whose method is not `GET`, `HEAD` or `OPTIONS` runs as `withApi(fn, { write: true })`, whatever the CLI answers. A write that the CLI rejects costs at most one early cycle, which is harmless. A request the gateway itself refused (403, 404, 413, 400) never reached the CLI and arms nothing. QA adds a unit row with a negative control (a `GET` arms nothing).

**9. Q-S6-6 and Q-S6-11: logs.**
- **The supervisor's access line.** One line per gateway request, whatever its outcome, 403/404/413/400/503/502 included, through the supervisor's logger and so through the Redactor:
  ```
  gateway <METHOD> <path> <status> <ms> ms
  ```
  - `<path>` is the request path as received, `/api` prefix included, without the query. It is cut at 200 characters with `…`, and every byte outside printable ASCII is percent-encoded.
  - No header, query value, body or token appears. Example: `gateway GET /api/notes/4f1c…/tags 200 41 ms`.
- **`web`'s access log and error log drop the whole query** of requests to `/api`, `/api/*`, `/mcp` and `/mcp/*`. The logged `uri` keeps the path. Its query is removed or replaced by one fixed marker, for example by a `regexp` filter on `request>uri`. The query of a search (`query=`) is note content, and CLAUDE.md says to redact query strings. M1-AC10's filter for `/joplin-server/*` (only `token` redacted) is unchanged. QA adds a contract check to M3-AC13: `web`'s log line of a `GET /api/search?query=<marker>` holds neither the marker nor the token.

**10. Q-S6-7: a `web` with the gateway off** answers `/api` and `/api/*` exactly as today, with the static handler's 404. `:8089` never serves `/api/*`, on or off.

**11. Q-S6-13: the gateway behind a front proxy (the Cloudflare Tunnel). The user decides this (O19).**
- **The facts.**
  - ADR-0008 says that through the tunnel gateway clients must use `Authorization: Bearer`, because query strings reach Cloudflare's request logs. Nothing enforces that yet.
  - Refusing a `?token=` request in `web` cannot undo the exposure: the token has already passed Cloudflare by then.
  - What the decision changes is whether a token that leaked that way can be used **from the internet**.
  - The gateway also returns decrypted note content. Unlike `/mcp`, it has no Cloudflare Access, rate limit or sanitizer in front of it.
- **How `web` recognises such a request.** Its TCP peer is in `TRUSTED_PROXIES`: cloudflared in the tunnel profile, or the operator's own reverse proxy.
- **The options.**
  - **A. Tunnel allowed, Bearer only.** A front-proxied `/api` request that carries a `token` query parameter gets 403 from `web`, with `{"error":"Through this front, send the gateway token as Authorization: Bearer; a token sent in the URL may have been logged, so rotate it"}`. A Bearer request passes.
  - **B. LAN only (recommended).** Every front-proxied `/api` request gets `web`'s 404, as if the gateway were off. The gateway serves only clients that reach `web`'s published port directly. Remote AI and automation use `/mcp`, which has Access, the sanitizer and rate limits. A leaked gateway token is useless from the internet. The cost is that a user whose LAN path itself goes through a TLS reverse proxy (`TRUSTED_PROXIES` set to it) can't use the gateway through it. They would need option A, which can be added later as a setting without breaking anything.
  - **C. No rule.** ADR-0008's sentence stays documentation only.
- **Default until the user decides.** The gateway is off by default, and the user's deployment does not turn it on before O19 is decided. M3-S6c builds the chosen option, and its criterion **M3-AC23** is worded for B and reworded if the user picks A or C. S6a and S6b don't depend on O19.

**12. QA's split is accepted, with a third small story for O19.**
- **M3-S6a**, routing, authentication, cycles and logs (M): M3-AC11 and M3-AC13, with §1–§6 (without the body handling) and §8–§10.
- **M3-S6b**, write hygiene (M, depends on S6a): M3-AC12 and M3-AC17, with §6's caps and §7.
- **M3-S6c**, the gateway behind a front proxy (S, depends on S6a and O19): M3-AC23.
- **Shared contract file.** The contract file stays one file. S6a's VERIFY runs `-t 'ac11|ac13|headless-off'`, S6b's runs `-t 'ac12|ac17'`, and S6c's runs its own `-t 'ac23'`.
- **Test edits.** The tests committed at `6d402a0` change only where §2, §4, §7 and §9 rule differently from what they assume. QA makes those edits on the S6a branch before the SE starts, and the S6b tests come along unchanged until S6b's RED.

**Alternatives considered.**
- **Reuse upstream as-is: forward every route, `?token=` only, CORS `*`, no caps.** This is "the same routes and shapes" taken literally. It would publish the internal token through `auth/check`, the E2EE keys through `master_keys` and an unprotected MCP through `mcp`, to any page in the browser. Rejected. The documented routes do keep exactly upstream's shapes.
- **A deny-list (`mcp`, `auth`, `master_keys`, `services`) instead of an allow-list.** A route that upstream adds in a later version would be published silently on a bump. Rejected. The allow-list fails closed, and the bump review opens it on purpose.
- **Check the route on a normalised path.** The check and upstream's routing could disagree (`notes/../mcp`). Rejected. The check runs on exactly the string that is forwarded.
- **`file:` only in URL positions, or with a word boundary.** This needs a Markdown and HTML parse that matches upstream's, and the boundary version is bypassed by `%20file:`. Rejected for the substring rule, with the `PUT` way out in the error.
- **Parse multipart `props` to guard multipart notes.** It needs a second multipart parser that must agree with `multiparty` on duplicate fields, encodings and limits, for an undocumented use. Rejected for refusal.
- **Pass the CORS headers through.** Rejected (§5). A browser-based client on another origin can't use the gateway, and that is stated in L31.
- **Leave `/ping` unauthenticated, as upstream does.** It tells the network that the service exists, and drop-in clients send their token anyway. Rejected.
- **A cap in `web` too.** It would be a second value to keep in step. The supervisor already refuses before forwarding. Rejected.

**Consequences.**
- The gateway is a strict subset of upstream's Data API: the eight documented routes with upstream's shapes, every method, and nothing unauthenticated.
- No multipart parser is needed in the gateway. One HTML entity decoder is added to `packages/headless`, and it must be AGPL-compatible.
- The supervisor endpoint's `requestTimeout` depends on whether the gateway is on.
- `web`'s log filter gains one rule for `/api` and `/mcp`.
- New limitation **L31**. New open question **O19**. A new criterion **M3-AC23**. M3-S6 becomes S6a, S6b and S6c.

**Upgrade impact.**
- The allow-list ties the gateway to `rest_api.md`. At each bump, the reviewer compares `resourceNameToRoute_` (`Api.ts`) and `rest_api.md` with the list. A new documented route is added on purpose. A new undocumented one stays out.
- If upstream changes its path parsing (WHATWG instead of the legacy `url.parse`) or its multipart rule, §4 and §7 need re-reading. The `rest-shape` contract and the unit rows of §4 are the tripwires.
- U4 (a Bearer header and a bind host in the CLI) and U5 (no `file:` downloads for API callers) still remove the token swap and the guard when they land.

**Verification** (the IDs are QA's to choose):
- §2: `cf*` rows for `True`, `1`, `yes`, an empty value and a value with a trailing space. `web`'s entrypoint gets the same rows.
- §3: `au*` with mixed credentials (a Bearer and a `?token=` that disagree; two `token` parameters; a `Basic` header next to a valid `?token=`, which passes); `%74oken=` as a duplicate; a 31- and a 513-character secret, and one with `+`, refused at start; a 403 answered before the body is read.
- §4: unit rows for `/api`, `/api/`, `mcp`, `MCP`, `%6dcp`, `auth`, `auth/check`, `master_keys`, `services`, `\mcp`, and `notes/../mcp` (forwarded as is). The stub receives nothing except for the last. `ac11-equal`/`rl01` updated for unknown routes.
- §5: `rl01` asserts that `Access-Control-*` headers are dropped. A preflight `OPTIONS` without a token gets 403. A unit row checks that the forwarded request carries no `Authorization`, `Cookie` or `Origin`.
- §6: `cap01` at 10 MiB and 10 MiB + 1 for JSON, and at 100 MiB and 100 MiB + 1 for multipart `/resources`. A body still arriving after 11 s completes.
- §7: `fg*` add `%20file:`, a tab inside `file`, `&colon;`, a non-string `body`, a duplicate `body` key, and prose ("Profile: x" → 400, whose text names `PUT`). The multipart rows are as described in §7.
- §8: a `PUT` through the gateway arms the debounce, and a `GET` does not.
- §9: `lg01` checks the line format. The `web` log check is added to `ac13-scan`.
- §11: M3-AC23 in M3-S6c.

## Amendment (2026-12-21, M3-S6 follow-ups)
This records the user's decision **O19 = B** (2026-12-21) and rules on the SE's two follow-ups in `docs/worklog/M3-S6b.md` and on QA's interpretation I-S6-16 (`docs/test-plans/M3-S6.md`). Upstream is read at `cli-v3.7.1`. §1 is the user's decision. §2–§5 are architect rulings: they change no default and no CLAUDE.md rule, and the only new client-visible behaviour is the opt-in gateway's busy answer in §4, which belongs to the same class as A14's caps.

### A15. The gateway is LAN only, `http(s):` downloads are left to egress confinement, uploads are bounded in memory, and unreadable values are refused

**Upstream facts these rulings rest on** (`cli-v3.7.1`):
- **`http(s):` downloads.** `POST /notes` passes `['http:', 'https:', 'file:', 'data:']` to `extractNoteFromHTML` (`upstream:packages/lib/services/rest/routes/notes.ts:518-524`). `downloadMediaFile` fetches `http(s)` URLs with `shim.fetchBlob` (`notes.ts:282`), which uses `follow-redirects` with up to 21 redirects (`upstream:packages/lib/shim-init-node.ts:567-576`). A download that fails is logged (`Cannot download image at …`) and returns `''`. The link then stays in the note unchanged, and the note is still created (`notes.ts:290-293, 305`).
- **Only image targets are downloaded,** not every URL in the text. Telling them apart needs upstream's Markdown and HTML extraction (A14, Alternatives).
- **Multipart temp files are never removed.** `ClipperServer` parses multipart bodies with `new multiparty.Form()` and no `uploadDir` (`upstream:packages/lib/ClipperServer.ts:248`), so each uploaded file lands in `os.tmpdir()`. `POST /resources` copies it into the profile (`shim.createResourceFromPath`, `fs.copy`, `shim-init-node.ts:388`) and never deletes it. multiparty 4.2.3 deletes its files only on a parse error (`cleanupOpenFiles`).
  - **Measured on the Pi (2026-12-21), CLI 3.7.1, a throwaway profile under `~/joplin-web-app-work/spikes/A15-tmp`.** `TMPDIR=<dir> joplin --profile <p> server start --quiet`, then a `POST /resources` multipart upload of 3 000 000 random bytes, answered 200. Afterwards `<dir>` held `VHREqfvrcCYoOiYZNoO5yT1G.bin`, 3 000 000 bytes, still there 2 s after the answer.
  - In `headless`, `/tmp` is a tmpfs (ADR-0006), and tmpfs pages count against the container's 768 MiB memory limit. **Every attachment uploaded through the Data API stays in memory until the container restarts.** That applies to the gateway and to MCP's `attach_file` (ADR-0008), whatever the gateway does with its own buffer.
- **Where the memory goes for one gateway request.**
  - The supervisor holds the client's body, and for a re-escaped body also the escaped copy. Escaping writes each non-ASCII character as six ASCII bytes, so the copy is at most 3 × the received bytes (a 2-byte `é` becomes `é`).
  - The CLI then reads a non-multipart body into one string (`ClipperServer.ts:259-265`) and parses it.
  - S3 measured the `headless` container at 84–109 MB and the CLI at 134–165 MB RSS on a small profile.

**1. O19 = B (user, 2026-12-21): the gateway is LAN only.** This replaces A14 §11's "default until the user decides".
- **What "arrived through a front proxy" means.** `web` treats a request as front-proxied when its **immediate TCP peer** is in `TRUSTED_PROXIES`. That is the same parsed list the client-IP rule uses (ADR-0002 rule 4), so there is one setting and no second list.
  - The check uses the connection's peer address: Caddy's `remote_ip` matcher, not `client_ip`.
  - It never uses a header. A `CF-Connecting-IP`, `X-Forwarded-For`, `X-Real-IP` or the configured `CLIENT_IP_HEADER` neither marks a request as front-proxied nor clears it.
  - In the `tunnel` compose profile, `TRUSTED_PROXIES` is cloudflared's fixed address, so every request through the tunnel is front-proxied. With the existing-reverse-proxy alternative, the operator already lists that proxy in `TRUSTED_PROXIES` for the client IP, and then the gateway can't be reached through it either.
- **What `web` does with such a request.** For every request that `web` would route to `headless:8090` (the same matcher as the gateway route, `/api` and `/api/*`), with any method, token or query:
  - `web` answers exactly as it does with the gateway off: the static handler's 404, with the same status, `Content-Type` and body. There is no oracle telling the two apart.
  - Nothing is forwarded: the supervisor logs no `gateway` line for it.
  - The check runs in `web`, before forwarding. It is the outermost rule of the gateway route.
- **Everything else is unchanged.** A request from a peer that is not in `TRUSTED_PROXIES` goes through A14 as before. `/mcp`, `/joplin-server/*` and the static app are not affected.
- **With `TRUSTED_PROXIES` empty,** no request is front-proxied and `web` starts. A front proxy that isn't listed can't be told apart from a LAN client. The deploy guide (M5-S4) says so next to the client-IP rule, which has the same requirement.
- **Consequences.**
  - ADR-0008's "through the tunnel, Bearer only" becomes "not through the tunnel at all".
  - `?token=` and `Authorization: Bearer` stay equally valid for LAN clients.
  - A token sent through the tunnel anyway has still reached Cloudflare's request logs before the 404. The docs tell the user to rotate it.
  - A14 §6's note that Cloudflare's 100 MB limit applies first no longer applies to the gateway. The 100 MiB cap stays as an upload size.
  - Option A stays possible later, as a setting that adds no breaking change.
- **Verification:** M3-AC23 as reworded (M3-S6c).

**2. The lost `file:` escape in M3-AC17.** The M3-AC17 bullet once again reads `file:///…`, the JSON escape spelling (the backlog edit of 2026-12-21 had turned it back into a plain `file:`). It matches `fg03`, `ac12-guard` and the M3-S6 test plan. This is a text fix with no change in meaning.

**3. The SE follow-up on `http(s):` in `POST /notes`: accepted as authenticated LAN-user behaviour, with egress confinement as the control. It is not blocked in the gateway.**
- **Why not block `http(s):` as A14 §7 blocks `file:`.**
  - A14 §7's substring rule is affordable for `file:` because `file:` rarely appears in note text. A substring rule for `http:`/`https:` would refuse every new note that contains a link.
  - The precise alternative, refusing only image targets, needs a Markdown and HTML parse that agrees with upstream's, which A14 already rejected.
  - Both would break ordinary `POST /notes` use (a note with a remote image) to close a path that is already closed at the network level.
- **Why not "public addresses only".**
  - The gateway can't see where the CLI will connect: the CLI resolves the name itself, at a different time (DNS rebinding), and it follows up to 21 redirects, so a public URL can redirect to `http://127.0.0.1:8090/`.
  - Under ADR-0006 no public address is reachable from `headless` anyway. A check in the gateway would add code and false confidence and remove nothing.
- **What actually stops the SSRF: egress confinement (ADR-0006).** `headless` sits only on the `internal: true` `backend` network.
  - Its only reachable peers are `web`, whose `:8089` proxies only `/joplin-server/api/*` to the configured Joplin Server and whose `:8080` serves the app, `/mcp` and the gateway, and its own loopback.
  - It has no route to the LAN, the host's other services, a cloud metadata address or the internet. A download from any of those fails, and upstream keeps the note with the link unchanged.
- **The residual risk, accepted.** A gateway-token holder can make the CLI fetch these, and read the answer back as an attachment:
  - the supervisor's internal `http://127.0.0.1:8090/healthz` and `/status`. These are sync state and versions, with no secret (O18 kept them unpublished, but this holder can already read every decrypted note);
  - the Data API on `127.0.0.1:8091`, which answers only `ping` without the internal token, and that token is never exposed (ADR-0008);
  - the gateway itself, through `web:8080` or `127.0.0.1:8090`, with the token the holder already has;
  - anonymous `GET`s on the Joplin Server API through `:8089`, which the holder can already reach through `web`'s `/joplin-server/api/*`.

  None of these gives more than the gateway token already gives. With O19 = B, that holder is on the LAN. This is stated as limitation **L32**.
- **The condition.** The gateway is supported only where `headless`'s egress is confined. ADR-0006's catalog rule already requires "the gateway off" in packages without the internal network, and this ruling makes that condition explicit for the gateway's `http(s)` path.
- **Criterion.** M3-AC10 (M3-S9, egress confinement) gains a gateway bullet. It is the production path for the same check, so the test needs no bypass:
  > With `DATA_API_GATEWAY=true`, an authenticated `POST /api/notes` through `web`, whose `body` holds `![](http://<test HTTP server>/a.png)` and `<img src="https://<test HTTP server>/b.png">`, answers 200. The test HTTP server, reachable from the test runner, logs no request. The created note has no resource, and its `body` still holds both URLs. **Control:** the CLI's log has a `Cannot download image at` line for each URL, so the downloads were attempted and only confinement stopped them.

  M3-S9 therefore also depends on M3-S6a for that bullet.
- **Upstream-first.** U5 is widened to "API callers' `POST /notes` downloads no media by default (`file:`, and `http(s):` unless the request or a setting opts in)". Once U5 lands, L32 and the `file:` guard both go.

**4. The SE follow-up on memory: a budget for request bodies in flight, and the CLI's temp files on the data volume.** A lower cap alone would not help: parallel requests multiply any cap, and the temp-file leak is cumulative. Spooling the gateway's buffer to disk would add a cleanup path for a buffer that a budget bounds more simply. So:
- **(a) The CLI's `TMPDIR` is `/data/cli-tmp`, emptied whenever no CLI process runs.**
  - The supervisor creates `/data/cli-tmp` with mode `0700` and sets `TMPDIR=/data/cli-tmp` in the environment of every CLI child it starts. `TMPDIR` is already in the child allow-list. Its own `/tmp` is unchanged.
  - Before it starts any CLI process while none is running, it removes every entry in that directory: at its own start, and in each cycle after the server has stopped, which with stop-the-world means every cycle.
  - Multipart uploads then land on disk, not in the memory-backed tmpfs, and they are gone by the end of the next cycle at the latest. Between two cycles they use disk up to the size of what was uploaded.
  - Security: the files hold plaintext attachments, as the profile's `resources/` directory on the same `0700` volume already does (ADR-0008, "Decrypted notes").
  - This also covers MCP's `attach_file` and SQLite's temp files, which follow `TMPDIR`.
- **(b) The gateway keeps request bodies in flight under a budget.**
  - `gatewayInFlightBudgetBytes` = 160 MiB (167 772 160) is exported like the caps.
  - **The reservation of a request** is fixed after authentication, the route and the cap check, before its body is read. It is:
    - 0 for a request without a body (no `Content-Length` or `Content-Length: 0`, and not chunked). Such a request is never refused for the budget.
    - 4 × the size for a body that will be re-escaped (a non-multipart `POST` or `PUT`, ADR-0013). That covers the received bytes plus an escaped copy of up to 3 ×.
    - 1 × the size for any other body, which is forwarded byte for byte.
    - The size is the `Content-Length`, or the applicable cap (A14 §6) when the body is chunked.
  - **When the budget is short.** If the reservations in flight plus this one exceed the budget, the gateway answers at once, without reading the body:
    - `503`, `Retry-After: 5`, `Connection: close`, `Content-Type: application/json` and `{"error":"The gateway is busy with other large requests; retry in 5 s"}`;
    - the request is never forwarded and arms nothing (A14 §8);
    - it gets its access line (A14 §9).
  - **Release.** A reservation is released once, when the exchange ends: the answer to the client is finished, or the client has gone and any forward to the CLI has ended. A refusal after the reservation is made (a chunked 413, the guard's 400s, a cycle's 503, a 502) also releases it. 403, 404 and a `Content-Length` 413 come before any reservation.
  - **Sizing.**
    - A lone request at either cap always fits (100 MiB × 1, and 10 MiB × 4 = 40 MiB), so no single valid request is ever refused for the budget.
    - One maximum upload and one maximum JSON note fit together (140 MiB).
    - The worst case is about 160 MiB held by the gateway, plus the CLI's string copy of escaped bodies (at most 120 MiB), plus S3's baseline of about 170 MiB. That is roughly 450 MiB, under the 768 MiB limit, with room for a larger profile and a sync.
- **No new setting.** The budget is a constant, like the caps. If a user needs more parallelism, that becomes a later story with its own measurement.
- **Story.** A new **M3-S6d** (S, depends on M3-S6b) carries **M3-AC24** (the budget) and **M3-AC25** (the CLI's `TMPDIR`). M3-AC25 is not tied to the gateway: it fixes the upload path for MCP too, and M4's `attach_file` stories inherit it.

**5. QA's I-S6-16 is confirmed: a guarded value that can't be checked is refused with 400, never forwarded and never a 500.**
- **In A14's terms.** §7's rule refuses a value unless its normalised text is shown to contain no `file:`. A value that can't be turned into text (a `JSON.stringify` that throws), or whose normalisation throws, can't be shown clean, so it is refused.
- **The only forwarding exception stays.** §7's one exception, "a body that isn't valid JSON is forwarded", rests on upstream's `JSON.parse` failing as well, so that nothing is downloaded. It doesn't apply here: `JSON.parse` succeeded, and upstream would go on to `extractNoteFromHTML`.
- **This applies to any exception while a guarded field is being checked,** not only the deep-array case.
  - The answer is `400` with `Content-Type: application/json` and a fixed `error` text. It may name the field and should point to `PUT /notes/:id`, as the SE's "cannot check … (too deeply nested)" text does.
  - It never echoes the value and is never logged with it.
  - The clean deep twin (no `file:` inside) is also a 400 under this rule. QA may add it as a row, but A15 does not require one.
- **Parsed bodies that are not objects** (`null`, an array, a string, a number) are forwarded, as the SE built it. Upstream either throws on `null` (`Could not parse note body`, `notes.ts:509`) or reads no `body`/`body_html`/`image_data_url`/`base_url` from them, so nothing is downloaded. This is consistent with §7's forwarding exception.

**Alternatives considered.**
- **Reuse upstream as-is: no `http(s)` rule and no memory bound** (the CLI's own behaviour, which desktop Joplin's Data API has too). For `http(s)` this is the ruling, because upstream's behaviour is acceptable once egress is confined. For memory it is not enough: upstream's temp-file leak turns into container memory once `/tmp` is a tmpfs, and that is our hardening's doing. Moving `TMPDIR` is the smallest fix, and it configures upstream instead of patching it.
- **O19 detection by a header** (`CF-Connecting-IP` present). Rejected: a LAN client can send the header, and the tunnel path could drop it. Detection by TCP peer is exact.
- **Block `http(s)` image targets, or allow only public addresses.** Rejected (§3).
- **A concurrency limit by count (one multipart request at a time).** Rejected: it refuses many small parallel uploads, the common migration-script pattern, to protect against a few large ones. The byte budget refuses only what doesn't fit.
- **Queue over-budget requests instead of refusing them.** Rejected for the reason A14 §6 buffers before `withApi`: a held upload keeps a client connection and its sender's bytes in flight for an unbounded time.
- **Spool the gateway's buffer to disk.** Rejected (§4).
- **A lower upload cap.** Rejected as the fix (§4). The 100 MiB cap is unchanged.
- **Overrule I-S6-16 and forward unreadable values.** Rejected: that would forward a value nobody has checked, which inverts A14 §7's fail-safe rule.

**Consequences.**
- M3-S6c is built for B. A new story, M3-S6d, carries M3-AC24 and M3-AC25. M3-AC10 gains a gateway bullet, and M3-S9 depends on M3-S6a for it.
- Limitation L31 is updated (LAN only, the busy 503). A new limitation L32 covers the gateway's `http(s)` downloads.
- O19 moves to ARCHITECTURE §14.3. U5 is widened.
- `headless` writes plaintext upload temp files to `/data/cli-tmp` between cycles, on the volume that already holds plaintext.

**Upgrade impact.**
- If upstream gives `multiparty` an `uploadDir` or deletes its temp files, §4 (a) becomes harmless. M3-AC25's negative control (the file is still there before the cycle) tells us at the bump review.
- If upstream stops downloading `http(s)` for API callers (U5), M3-AC10's gateway control line stops appearing, and L32 is retired at that bump.
- If upstream changes how a non-multipart body is read (`ClipperServer.ts:259-265`), the 4 × weight is re-checked.

**Verification** (the IDs are QA's to choose):
- §1: M3-AC23 (contract `ac23`): a request from cloudflared's address gets a 404 byte-equal to the gateway-off answer, with a valid token as Bearer and as `?token=`, and as `OPTIONS`; no supervisor `gateway` line. **Control:** a peer that isn't trusted gets 200. **NEG:** a forged `CF-Connecting-IP` from an untrusted peer is judged by its TCP peer. With `TRUSTED_PROXIES` empty, `web` starts.
- §3: the M3-AC10 gateway bullet (contract, M3-S9).
- §4: M3-AC24 (unit `bud*`): two concurrent 100 MiB multipart uploads, where the second gets 503 before any of its body is read, and after the first has finished the same upload passes; four concurrent 10 MiB JSON `PUT`s pass and a fifth gets 503; a `GET` passes with the budget full; every refusal path releases (a refused, a 413 and an abandoned request leave the budget at 0). M3-AC25 (integration): after a `POST /resources` multipart upload, the upload file is in `/data/cli-tmp` and not in `/tmp` (**NEG**, upstream's leak made visible), and after the next cycle `/data/cli-tmp` is empty while the resource still reads back with equal bytes.
- §5: `fg07` as committed.

## Amendment (2026-12-22, M3-S6b r1 B1 ruling)
This rules on blocker B1 of `docs/reviews/M3-S6b-r1.md` and on QA's recommendation in `docs/test-plans/M3-S6.md` § "M3-S6b r1". It **replaces the normalisation steps of A14 §7** ("Each value is normalised in this order before the check"). The rest of §7 stands: the scope, the four fields, the check "`file:` anywhere, case-insensitively", the 400 and its text, the multipart rule and the non-JSON exception. A15 §5 stands too. This is an architect ruling. It changes no default and no CLAUDE.md rule. The only client-visible change is more false positives, which belong to the class A14 §7 already accepted (§6 below; L31 is reworded to name them).

### A16. The `file:` guard is a superset rule: remove what upstream may remove, decode what upstream may decode, until nothing changes

**Upstream facts** (the pinned `@joplin/lib` 3.7.1, run through QA's oracle `tests/harness/tools/upstream-file-oracle.ts`; line numbers from the reference clone at v3.7.21, whose route is the same):
- **The path to a copy.** Between the request and `fsDriver().copy`, a URL passes up to four parsers:
  1. `requestNoteToNote` takes `body`, or turns `body_html` into Markdown with `HtmlToMd` (a turndown fork, with `base_url`), or, with `convert_to: "html"`, minifies it with html-minifier (`customAttrCollapse: /.*/`) and applies `htmlUtils.prependBaseUrl` (`upstream:packages/lib/services/rest/routes/notes.ts:115-150`);
  2. `markupLanguageUtils.extractImageUrls`/`extractPdfUrls` (`notes.ts:415-416`), which is markdown-it with `validateLinks` for Markdown (`upstream:packages/lib/markdownUtils.ts:82-84`) and an HTML parser for HTML;
  3. `markdownUtils.unescapeLinkUrl` and WHATWG `URL` through `urlUtils.urlProtocol` (`notes.ts:262-265`);
  4. `fileUriToPath`, which needs a literal `file://` (`notes.ts:278-279`).
- **Class A (QA): backslash escapes.** markdown-it removes a CommonMark backslash escape before ASCII punctuation, so `file\:` reads `file:`. It is reached through `body`, through `body_html` (where `HtmlToMd` keeps the backslash, which can also be written `&#92;`, `&bsol;` or `&#x5c`), and through `base_url`.
- **Class B (QA): whitespace collapse.** With `convert_to: "html"`, html-minifier deletes whitespace runs (JS `\s`, so NBSP, U+2028, the BOM and the rest) in attributes that are not URL-typed, `<embed src>` among them. So `fi  le:` becomes `file:`.
- **Class C (new, 2026-12-22): HTML references decoded twice.** `HtmlToMd` decodes the `src` attribute once and writes the result into the Markdown unescaped. markdown-it then decodes the character references in the link destination a second time. So `<img src="file&amp;colon;///etc/hostname">` is copied, and so are `&amp;#58;`, `&amp;#x3a;` and `<embed src="file&amp;colon;///….pdf">`. QA's recommended steps decode once, so all four pass them (evidence below). This is the case that decides the ruling: a fixed list of steps, written from the classes found so far, was again one step short.
- **What upstream never does at the pin.** It never percent-decodes the scheme (WHATWG doesn't, and `unescapeLinkUrl` decodes only `%20`, `%28` and `%29`). It never folds Unicode in the scheme (WHATWG schemes are ASCII). And it never joins a scheme across fields: `base_url` is joined only to a relative `src`, which has no scheme of its own, so the scheme of a joined URL lies wholly in `base_url`.

**1. The principle (normative).**
- **The rule.** The guard refuses a guarded value if `file:` can be formed from it by transformations that some upstream stage between the request and `downloadMediaFile` may apply: deleting characters, and decoding an encoding.
- **Superset, not emulation.** The guard's normalisation must be a superset of upstream's. A character that any stage may delete is deleted everywhere, not only in the positions where that stage would delete it. An encoding that any stage may decode is decoded as often as it keeps changing the text, not only as often as upstream would decode it. The guard never tries to reproduce where, in which order or how often upstream applies a transformation.
- **The cost.** Over-refusal is the accepted cost. The 400 names `PUT /notes/:id` as the way out, so a false positive costs one more call.
- **The step list (§2) implements the principle at this pin.** When a later pin adds a transformation, the principle already covers it. The bump review (§5) then brings the step list up to date. A change that is neither a deletion nor a decoding (for example, Unicode compatibility folding of the scheme) is not covered. It goes to the architect, who widens the principle.

**2. The normalisation (replaces A14 §7's three steps).** Each text of a guarded field (§3) goes through rounds. One round is:
1. **Remove** every backslash (U+005C) and every character that matches `/[\s\p{Cc}\p{Cf}]/u`.
   - This covers JS whitespace (NBSP, U+3000, U+2028/2029 and the BOM included), C0 and C1 controls (NUL, tab, LF and CR included) and format characters (soft hyphen, zero-width characters).
   - It supersedes A14's tab/LF/CR rule.
2. **Decode HTML character references** with `entities`' `decodeHTML`, as now: HTML5 rules, numeric references with or without `;`, and named references.
3. **Percent-decode.** Replace every run of `%XX` triplets (hex digits of either case) by its bytes decoded as UTF-8, where an invalid sequence becomes U+FFFD. This never throws. It supersedes the `%20`/`%28`/`%29` replacement (§4).
4. **Remove** again, as in step 1.

**Repeat the round until it leaves the text unchanged.**
- The value is refused with A14 §7's 400 as soon as the text after a round contains `file:`, ASCII case-insensitively.
  - Every step only deletes or decodes, so a `file:` that has formed never disappears again. Checking after each round therefore gives the same answer as checking once at the end.
- **The bound.** If the text still changes in the 16th round, the value is refused as one that can't be shown clean. This is A15 §5's 400: never forwarded, never echoed and never logged.
  - Every round that changes the text makes it shorter, so the loop always ends. The bound only caps the work.
  - Sixteen rounds allow 15 changing rounds, for example 14 levels of `&amp;` over `&lt;`. That is far more than real double-escaped HTML needs.
- **Why remove before and after decoding.** Upstream applies deletions and decodings in both orders. html-minifier deletes whitespace before an HTML parser decodes, and markdown-it decodes before WHATWG deletes tab and LF. Removal before decoding turns `&#5  8;` into `&#58;`. Removal after decoding catches a decoded backslash or space. Repeating the round covers longer chains.

**3. The texts checked, and the same rule for every field.**
- **One function for all four fields.** `body`, `body_html`, `image_data_url` and `base_url` all use the same normalisation. There is no per-field variant.
  - At the pin, `image_data_url` reaches only `attachImageFromDataUrl`, which decodes data URLs alone, so the rule over-refuses there.
  - A per-field variant would be exactly the emulation that §1 rejects, and the extra refusals cost nothing that matters.
- **A string value** is checked as itself.
- **A non-string value** is checked as both `JSON.stringify(value)` and `String(value)`, and it is refused if either text is.
  - Upstream interpolates a non-string `body_html` into a template string, so `String` is the text upstream's parsers see.
  - JSON text writes a tab as `\t`, which step 1 turns into the letter `t`, and that would hide a gap that upstream's text contains.
  - At the pin this is not a live bypass (the probe below shows upstream copies nothing for a tab inside an array's `<img src>`), but §1 requires checking upstream's text.
  - A throw from either conversion is A15 §5's 400.
- **Fields are checked one at a time.** As the upstream facts above show, no scheme is formed across fields at the pin. A stage that did join fields that way would be a principle case for the bump review (§5).

**4. Full percent-decoding is added, for margin.**
- At the pin, QA is right that it buys nothing: no stage decodes the scheme.
- It is added anyway, for three reasons:
  - **It is cheap to over-refuse.** The extra false positives (`file%3A`, `fi%20le:`) are rare in note text, and each costs one `PUT`.
  - **The oracle can't see what nobody probed.** `fg10` checks the listed spellings only. An upstream change that adds `decodeURI` to `unescapeLinkUrl` or to the extractors, which is a plausible tidy-up, would open every percent spelling at once, and no row would fail.
  - **It costs no complexity.** It replaces a three-entry table with one regular expression.
- It never throws, so it adds no new A15 §5 refusals of its own.

**5. Pin bumps: what the oracle tells the bump review, and what the review must do.**
- **When `fg10` fails.** `fg10` runs upstream's own functions at the installed lib. It fails when:
  - the lib version differs from `upstream/joplin-version.json`, which happens at every bump by design, so every bump is forced through this review;
  - a listed spelling stops copying;
  - a twin or a control starts copying;
  - the plain `file://` stops copying.
- **What the review must do.** When `fg10` fails, the bump PR does not merge until QA (who owns the oracle and the rows) has completed these steps and attached the evidence to the bump review:
  1. **Re-run the whole probe grid at the new pin,** not only the listed rows. That is the committed grid `tests/support/fileGuardProbeGrid.ts` (run by `fg15`; it holds QA's round-1 cases and this amendment's class C cases), run through the oracle. *(Path corrected 2026-12-22, A17 §5.)* Every case that upstream copies must be refused by the guard as built.
  2. **Diff the stages on the path** between the old pin and the new one. These are `routes/notes.ts`, `HtmlToMd.ts` and the turndown fork's version, `markdownUtils.ts` and the markdown-it version, `htmlUtils.ts`, `markupLanguageUtils.ts`, `urlUtils.ts`, `@joplin/utils/url`, and the html-minifier version and options. Each new or changed deletion or decoding is checked against §2's step list.
  3. **A copy that the guard passes blocks the bump.** Name the stage and the transformation responsible.
     - If it is a deletion or a decoding, the principle already covers it and the step list was incomplete. The architect amends §2, QA adds the row to `fileGuardBypasses.ts` with its twin, and the SE implements the change.
     - If it is another kind of transformation, the architect rules and widens §1.
     - The rule is never relaxed to make a row pass.
  4. **A listed spelling that stopped copying** keeps its `fg08` row, because the guard still refuses it, which is harmless. Its `fg10` expectation changes to "copies nothing since <version>", and the commit cites the upstream diff that closed it. If upstream stops copying `file:` for API callers altogether (U5), retiring the guard is a separate ruling, not a test edit.
  5. **A twin or control that starts copying** is handled as in step 3.
  6. **Only after steps 1–5** does the bump PR update `fg10`'s version expectation.
- **The same list at the real CLI.** `ac12-b1`'s NEG part checks the same list against the real CLI in the headless image, so a difference between the oracle's restated dispatch and the real route also shows at the bump.

**6. False positives: accepted, not a user decision.**
- **The new ones are:**
  - `file :`, `fi le:`, and any whitespace, control or format character inside the letters or before the colon;
  - words joined across a space or a line break (`Wi-Fi le:`);
  - `file\:` in code;
  - `file&amp;colon;` and `file%3A`;
  - values that still change after 15 rounds, such as 15 or more levels of `&amp;` (refused as unreadable).
- **Why this is not the user's decision.**
  - These are the same class as "Profile: x", which A14 §7 accepted and L31 already tells users about.
  - They touch only the opt-in, LAN-only gateway (A15 §1), whose clients are scripts.
  - The 400 names the way out, which is one `PUT`.
  - Neither MCP nor the web app is affected, because neither sends a body to `POST /notes` (ADR-0008).
- **L31 is reworded** to name the new spellings. The error text is unchanged, byte for byte, so `fg*` and `ac12-guard` keep their assertions.

**7. Cost.** These are synchronous passes in the supervisor, measured on the Pi with one 10 MiB field (`/tmp/claude-1000/s/111110026632/scratchpad/a16/perf.mjs`; scratch, not kept):
- prose with accents: 0.85 s;
- HTML: 0.54 s;
- an adversarial 10 MiB of 15-level `&amp;` nesting: 2.1 s.

The 10 MiB cap and A15 §4's budget bound the total, and the gateway is authenticated and LAN only. This is accepted without a performance row. If the SE sees `/healthz` probes time out in contract runs, they report it in the worklog and the architect rules on it.

**Evidence** (arm64, 2026-12-22):
- **Class C on the oracle.** A scratch probe ran the pinned lib from the main checkout's `packages/headless/node_modules`, along the same calls as QA's oracle (`/tmp/claude-1000/s/111110026632/scratchpad/a16/probe.cjs`). Upstream copies:
  - `<img src="file&amp;colon;///etc/hostname">`, `<img src="file&amp;#58;///etc/hostname">` and `<img src="file&amp;#x3a;///etc/hostname">`: `["/etc/hostname"]` each;
  - `<embed src="file&amp;colon;///tmp/x.pdf">`: `["/tmp/x.pdf"]`.

  QA's four steps pass all four. §2 refuses all four. Upstream copies nothing for `file&amp;amp;colon;` (three levels), `&amp;colon;` in a Markdown `body` or `base_url`, `file%3A`, or the minified `<embed src="file&co  lon;…">`. §2 refuses those too, as over-refusals.
- **QA's rows.** §2, with §3's texts, refuses all 25 rows of `tests/support/fileGuardBypasses.ts` and forwards all 25 twins (0 mismatches).
- **Clean controls.** §2 forwards "mobile: 0612", `C:\Users\me\notes.txt`, `&amp;amp;amp; ok`, `http://example.com/a.png` and `![](:/<32 hex>)`.
- **Bound.** 14 levels of `&amp;` over `&lt;` (15 changing rounds) is forwarded. 15 levels (16 changing rounds) hits the bound.

**Alternatives considered.**
- **Reuse upstream as-is: no guard, or `GATEWAY_ALLOW_FILE_URLS=true` by default.** Rejected. This is CLAUDE.md's `database.sqlite` exfiltration.
- **Reuse upstream's own extraction in the gateway.** The supervisor would call `markupLanguageUtils`, `HtmlToMd` and `urlProtocol`, as the oracle does, and refuse exactly the URLs upstream would copy. This is the most literal reuse, and it is kept as the **test oracle**. It is rejected as the guard:
  - It consumes `@joplin/lib` internals, not a published interface.
  - The dispatch between the calls (`convert_to`, `markup_language`, `base_url`) would be our restatement, and every mistake in it under-refuses.
  - Exactness fails open on any drift.
  - It would run turndown and markdown-it on 10 MiB in the supervisor.

  A superset rule fails closed instead.
- **QA's four steps as written.** Rejected, because class C passes them. Their content is kept: steps 1 and 2 of each round are QA's decoding and removal, and the loop adds what was missing.
- **A fixed number of decodings (for example, `decodeHTML` twice).** Rejected. It counts how often upstream decodes, which is emulation, and a third decoding stage would reopen the gap. The loop with a bound doesn't count.
- **Delete only what each stage deletes** (whitespace runs of two or more, tab, LF and CR). Rejected. This is emulation of html-minifier's and WHATWG's exact sets, and it is what let class B through.
- **Unicode compatibility folding (NFKC) or confusable mapping.** Not added. WHATWG schemes are ASCII-only and no stage folds the scheme at the pin. A stage that started folding would be a §1 principle case.
- **Check the concatenation of `base_url` with the HTML as well.** Not added. No scheme is formed across fields (upstream facts). If a stage started forming one, it would be a §3 principle case at the bump.

**Consequences.**
- The SE changes the guard's normalisation function only.
- No new dependency is needed: `entities` is already pinned, and percent-decoding uses Node's `Buffer`.
- QA adds the class C rows and the guard-only rows (Verification).
- L31 is reworded. ADR-0008's guard bullet points to A16. The M3-AC12 notes in `docs/backlog/M3.md` are updated.
- A rare clean note is now refused where it wasn't before (§6).

**Upgrade impact.** §5 is the procedure. U5 (no `file:` downloads for API callers) still removes the guard when it lands, and §5 step 4 says how that is ruled.

**Verification** (the IDs are QA's to choose):
- **Class C rows** in `fileGuardBypasses.ts`, with twins. Through `fg08`, `fg09`, `fg10` and `ac12-b1`, each must give A14 §7's 400, and its twin must be forwarded. The `fg10` oracle must show upstream copying the note and nothing for the twin.
  - `body_html` `<img src="file&amp;colon;…">`, `&amp;#58;` and `&amp;#x3a;`;
  - `<embed src="file&amp;colon;….pdf">`.
- **Guard-only unit rows** (upstream copies nothing at the pin, so `fg10` doesn't assert them). Each gives the `file:` 400:
  - `file%3A///` and `fil%65:` in `body`;
  - a soft hyphen (U+00AD) and a zero-width space inside `file` in `body`;
  - `<embed src="file&co  lon;…">` with `convert_to: "html"`;
  - a `body_html` array whose `String()` text has a tab inside `file` while its JSON text does not form `file:`.
- **Bound rows.** A `body` of 14 levels of `&amp;` over `&lt;` is forwarded. 15 levels gets A15 §5's 400, with the stub seeing nothing.
- **Negative controls, forwarded:** "mobile: 0612", `C:\Users\me\notes.txt`, `&amp;amp;amp; ok`, a 32-hex `:/` resource link, and an `https:` image.
- **Existing rows.** `fg01`–`fg07`, `ac12-guard` and the 25 class A and class B rows keep their assertions.

## Amendment (2026-12-22, M3-S6c rulings)
This rules on QA's questions Q-S6c-1, Q-S6c-2 and Q-S6c-3 and on the observation O-S6c-1 in `docs/test-plans/M3-S6c.md`. Upstream is read at `cli-v3.7.1`. These are architect rulings. They change no default and no CLAUDE.md rule, and they add no client-visible behaviour beyond what the user decided as O19 = B (A15 §1). §1 tightens M3-AC23's wording to what A15 §1 already says ("no oracle"), and §4 leaves the gateway's relay unchanged.

### A17. A front-proxied `/api` request never enters the gateway route; the whole answer matches; the CLI's error bodies are relayed

**Facts these rulings rest on** (Caddy 2.11.6, the version `deploy/web/Containerfile` pins; measured on the Pi, 2026-12-22, in `caddy:2-alpine` 2.11.6, with a scratch Caddyfile in `/tmp/claude-1000/s/111110026632/scratchpad/a17/`, not kept):
- **`remote_ip` with the list substituted.** `caddy adapt` of `not remote_ip {$TP}` gives `"remote_ip":{}` for `TP` empty, `{"ranges":["10.0.0.12/32","10.0.0.10/32"]}` for `TP="10.0.0.12/32 10.0.0.10/32"`, and the six private ranges for `TP=private_ranges`. Caddy splits the substituted value into one argument per entry, exactly as it does for `trusted_proxies static {$TRUSTED_PROXIES}`, and it accepts an empty list.
- **At run time,** with the matcher `path /api /api/*` plus `not remote_ip {$TP}` and a request from 127.0.0.1: `TP` empty gives the gateway handler (200). `TP="10.9.9.9/32 127.0.0.1/32"` gives the fall-through handler (404), so the second entry counts. `TP="10.9.9.9/32"` gives the gateway handler (200).
- **What the gateway route adds.** `handle @data_api` sets `Cache-Control: no-store, no-transform`. The static handler sets `Cache-Control: no-cache, no-transform` (deferred) and runs `encode` and `file_server`. QA's RED run shows `web-off`'s answer for every gateway path is a 404 with an empty body and no `Content-Type`.
- **The CLI's error bodies.** `ClipperServer` answers every error with `{"error": "<'Internal Server Error: ' if ≥ 500><message>\n\n<stack>"}` (`upstream:packages/lib/ClipperServer.ts:229-238` at v3.7.21, the same at the pin). No error message under `packages/lib/services/rest/` interpolates the request's `token` or its whole query. The ones that interpolate request data name `request.action`, `auth_token` (a route the gateway never forwards, A14 §4), `cursor` and the note body (`git grep -n -E "Error[A-Za-z]*\(.*(query|url|request\.)" cli-v3.7.1 -- packages/lib/services/rest packages/lib/ClipperServer.ts`). The stack names paths inside our published image, for example `/app/packages/headless/node_modules/@joplin/lib/…`.

**1. Q-S6c-1: "the same answer" means the whole response, apart from `Date`.**
- **The rule.** For each gateway-routed request from a peer in `TRUSTED_PROXIES`, `web`'s response equals the response that `web` with the gateway off gives to the same request from the same peer, in:
  - the status code;
  - the **set of header names** (case-insensitively) and **each header's value**, every header except `Date`;
  - the body, byte for byte.
- **Why the whole response.** A15 §1 says there is no oracle telling the two apart. A header that differs is an oracle as good as a body that differs: `Cache-Control: no-store` would tell a tunnel client that the gateway is on. Naming three fields would leave the rest to chance.
- **Only `Date` is excluded,** because it changes between any two requests. QA may exclude another header only with evidence that it differs between two identical requests to `web-off` itself. QA records the evidence in the test plan, and the architect confirms it.
- **How the SE meets it (normative).** The peer check is a condition of the `@data_api` matcher (`not remote_ip {$TRUSTED_PROXIES}`), not a rule inside `handle @data_api`. A front-proxied request then never enters the gateway route. It falls through to the same catch-all static `handle` that answers with the gateway off, so the answer is the same handler's by construction, whatever that handler's headers are now or later.
  - **Not allowed:** a `respond 404`, an `error`, or any other rule inside `handle @data_api` or in a route of its own. Each would answer with headers that differ from the static handler's (the `Cache-Control` above, `encode`'s `Vary`), and each would have to be kept in step with the static handler by hand.
  - This is A15 §1's "the outermost rule of the gateway route": it decides whether the route applies at all.
  - The `remote_ip` list is the same `{$TRUSTED_PROXIES}` value that `trusted_proxies static` reads. There is no second variable and no second parse in the entrypoint.
- **QA's change:** `ac23-trusted` compares every response header except `Date` (names and values) in addition to the status and body. The `Content-Type` comparison becomes part of that.

**2. Q-S6c-2: confirmed. A forged header from a trusted peer still gets the gateway-off answer.**
- The decision is on the connection's peer address (`remote_ip`), never on `client_ip` or any header. `client_ip` would take `CF-Connecting-IP` from the trusted peer, which can name a LAN address, and so let a tunnel client choose to be treated as a LAN client.
- `ac23-trusted`'s `forged-lan-headers` case and `ac23-forged` stand as written.

**3. Q-S6c-3: two entries are covered in this story, with the trusted peer second. Other forms are not.**
- **Why two entries.** The new `remote_ip` line is a second consumer of the substituted list. A matcher that reads only the first entry, or a quoting change that turns the list into one argument, fails silently for every operator with two proxies. One more value in an existing fixture is the cheapest tripwire.
- **QA's change.** `web` and `web-off` get `TRUSTED_PROXIES="<.12>/32 <.10>/32"`, with the stand-in **second**, so a first-entry-only bug fails `ac23-trusted`. Nothing needs to run at .12. QA checks that .12 is free on `front`. `web-empty` is unchanged.
- **Not covered here, and why.**
  - A wider CIDR: the contract's two peers are .10 and .11, which share a /31, so no prefix shorter than /32 contains .10 without .11. Caddy's CIDR matching is its own, tested upstream.
  - `private_ranges`: the entrypoint's character check lets it through, and Caddy accepts it in both directives (facts above). It is not a documented value (`deploy/web/README.md` says addresses or CIDR ranges), so it gets no row. If the deploy guide ever documents it, it gets one.
  - IPv6: the contract network is IPv4 only. Caddy's matcher handles both families alike.

**4. O-S6c-1: the CLI's error bodies are relayed unchanged. No story.**
- **The ruling.** The gateway keeps relaying the CLI's 4xx and 5xx bodies as upstream writes them, stack traces included. It does not replace them with fixed text.
- **Why.**
  - **The reader is already fully trusted with the data.** Only a LAN client holding the gateway token reaches the CLI (A14 §3, A15 §1). That token reads and writes every decrypted note. A stack trace tells it the layout of a published, AGPL-licensed image, which is public anyway.
  - **No secret is in these bodies at the pin.** No error message interpolates the token or the whole query (facts above). The internal `api.token`, which must not leave the container (CLAUDE.md, A14 §4), is never part of one.
  - **The message is the diagnostic.** Upstream labels some client mistakes as 500: the observed `Cannot find folder for note` means "send a `parent_id`". A fixed text would hide that, and a script author would have to read the container log instead. Desktop Joplin's Data API answers the same way, so this is drop-in behaviour (L31's "the same answers as desktop Joplin").
  - **Rewriting would add a parser of ours over upstream's error format,** for a cosmetic gain, against the reuse-first rule.
- **What stays ours.** The supervisor's own 500 (`{"error":"Internal error"}`), 502 and 503 keep their fixed bodies, as built. A15 §5's refusals never echo the value.
- **Tripwire at each pin bump** (ADR-0005 bump review): re-run the `git grep` above at the new pin. Any error message under `packages/lib/services/rest/` or in `ClipperServer.ts` that interpolates `request.query`, `request.url` or a `token` goes to the architect before the bump merges. If one could carry the internal token, the gateway must stop relaying that body, and that is a new story.
- **Upstream-first: U37** (candidate, not filed): `ClipperServer` should log `error.stack` and leave it out of the answer.

**5. Text fix (lead nit N2 of `docs/reviews/M3-S6b-r2.md`).** A16 §5 step 1 now names the committed grid, `tests/support/fileGuardProbeGrid.ts` (run by `fg15`), instead of the gitignored `test-results/b1-red-qa/probe/`. No change in meaning.

**Alternatives considered.**
- **Reuse upstream as-is (Caddy's defaults, no peer check).** Not possible: the user decided O19 = B.
- **Q-S6c-1: only status, `Content-Type` and body.** Rejected. It leaves the `Cache-Control` oracle open (facts above) and contradicts A15 §1.
- **Q-S6c-1: a `respond 404` with headers copied from the static handler.** Rejected. It must be kept in step by hand, and a later change to the static handler (a new header, a different `encode`) would reopen the oracle without failing anything but this test.
- **Q-S6c-1: a separate variable for the blocked peers.** Rejected. It is a second list to keep in step with the client-IP rule, which A15 §1 rules out.
- **O-S6c-1: replace every 5xx body with fixed text.** Rejected (§4): no secret is protected, and the one useful message is lost.
- **O-S6c-1: keep the message and strip the stack** (parse the JSON, cut at the first `\n\n`). Rejected for now. It is a parser of ours over an undocumented error format, for a cosmetic gain. U37 removes the stack for everyone. If the user wants the stack gone before upstream acts, it is a small new story in M3, and the user can ask for it.

**Consequences.**
- The SE's change is one matcher line in `deploy/web/Caddyfile`, plus the comment above it.
- QA widens `ac23-trusted`'s comparison to every header except `Date`, and changes `web` and `web-off` to the two-entry `TRUSTED_PROXIES`.
- M3-AC23's text in `docs/backlog/M3.md` names the whole response and the two-entry list. ARCHITECTURE §10 gains U37. ADR-0008's status records A17.
- Gateway clients keep seeing upstream's error bodies, stack traces included.

**Upgrade impact.**
- **Caddy bumps:** if Caddy changes how `remote_ip` takes its arguments or how `{$VAR}` is split, `ac23-trusted` (two entries) and `ac23-empty` fail.
- **Joplin bumps:** §4's tripwire.

**Verification:**
- `ac23-trusted`, with the whole-response comparison and the two-entry `TRUSTED_PROXIES` (§1, §3).
- `ac23-empty` (an empty list parses, and `web` starts).
- `ac23-forged` and `forged-lan-headers` (§2).
- The §4 `git grep` at each bump review.

## Amendment (2026-12-22, M3-S6d rulings)
This rules on QA's questions Q-S6d-1 to Q-S6d-4 in `docs/test-plans/M3-S6d.md` (Q-S6d-1 is the lead's nit N1 of `docs/reviews/M3-S6b-r2.md`) and checks QA's two seams. These are architect rulings. They change no default and no CLAUDE.md rule. The only new behaviour is §2's refusal to start on a `/data/cli-tmp` that is not a real directory, which is in the same class as the existing exit 73 for the profile directory.

### A18. The guard's CPU cost is accepted as limitation L33; `/data/cli-tmp` is a real `0700` directory, never followed; when a reservation is released

**1. Q-S6d-1 (lead N1): the guard's CPU cost is accepted and documented as L33. No bound in S6d, and no story now.**
- **The facts.**
  - A16 §7 measured 2.1 s of synchronous work for an adversarial 10 MiB field on the Pi.
  - A non-string value is checked as two texts (A16 §3), so one request can cost about twice that. That is an estimate, not a measurement.
  - The budget admits four 10 MiB JSON `POST /notes` at once. If their bodies complete together, the event loop can be blocked for roughly 8–17 s. During that time `/healthz`, `/status`, the gateway and `/mcp` answer late. They don't answer wrongly.
- **What it means for liveness, and for O15's "stay healthy".**
  - The production healthcheck (M5-AC16) is `interval: 30s`, `timeout: 10s`, `retries: 3`. One late answer under 10 s passes. One over 10 s is a single failed probe, and the container becomes `unhealthy` only after three in a row, which needs about 90 s of sustained adversarial load.
  - A stall never changes what `/healthz` reports: the state is computed when the answer is written. O15's rule that stale data never makes the container `unhealthy` is untouched.
  - The supervisor's own timers are not at risk. The A2/A7 probe timeouts (15 s) and `headersTimeout` (10 s) exceed one request's worst case. A longer stall can only make a probe fail, which is A3's ordinary retry path.
- **Why accept.**
  - Only an authenticated LAN client holding the gateway token can trigger it (A14 §3, A15 §1). That token can already delete every note, so the worst it gains is a slower service.
  - Ordinary note text costs well under 1 s (A16 §7: 0.85 s for 10 MiB of accented prose, a size real notes don't reach).
  - A bound needs the guard to yield between rounds, or a worker thread. Either changes the synchronous guard that S6b's `fg*` rows call, and buys nothing that a token holder can't already deny.
- **When it becomes a story.** Either of these makes it one:
  - a contract or field report of a `headless` healthcheck failing while `/healthz` would have read `ready`;
  - the gateway gets a second kind of principal, so the token holder is no longer fully trusted with the data.

  The story's AC, ready to use: "*(unit, real clock)* While four 10 MiB `POST /notes` whose `body` is A16 §7's adversarial 15-level `&amp;` nesting are being checked, `GET /healthz` answers within 1 s, every 100 ms. **Control:** the four get the same 400 and forwards as without the load. **NEG:** a build whose guard runs without yielding misses the 1 s bound." The remedy would be to run each request's guard as one task of a single-slot queue chained by `setImmediate`, with a yield between rounds, so that no contiguous block is longer than one round of one field.
- **QA's change:** none. The plan's "not covered" note stands, citing L33.

**2. Q-S6d-2: an existing `/data/cli-tmp` is set to `0700`, and it must be a real directory.**
- **Mode.** As for the profile directory: `mkdirSync(dir, { recursive: true, mode: 0o700 })`, then `chmodSync(dir, 0o700)`, at start, after the profile directory and before any CLI child.
- **Not a real directory.** Before the chmod and before any emptying, the supervisor `lstat`s the path. If it is not a directory (a file, or a **symlink**, even one to a directory), it logs one line, `cannot create the CLI temp directory /data/cli-tmp (not a directory)`, and exits 73 (`cantCreate`), as for the profile. It never follows the link.
  - **Why.** `mkdirSync(recursive)` accepts a symlink to a directory, and `chmodSync` and the emptying would then act on the target. A link to `/data/profile` would make the emptying delete the profile at every start. Refusing is simpler and safer than replacing the link.
  - A failure to create or chmod it is also exit 73, with the error code and never file content (as for the profile).
- **Emptying failures.** If an entry can't be removed during emptying, the supervisor logs one line with the error code and the number of entries left, never their names, and carries on. The leftover is on disk, not in memory, and the next emptying retries it. No row is required.
- **QA's change:** add two integration rows to M3-AC25:
  1. A planted `cliTmpDir` with mode `0755` reads `0700` at ready.
  2. **NEG:** a `cliTmpDir` that is a symlink to a directory holding a marker file makes the supervisor exit 73 with that line before any CLI child starts, and the marker is still there with its mode unchanged.

**3. Q-S6d-3: confirmed.** "Every entry is removed" means the entry itself: a symlink is unlinked and never followed, and a subdirectory is removed with its contents without following symlinks inside it (Node's `rmSync(entry, { recursive: true, force: true })` behaves this way). `ac25-i2` stands as written.

**4. Q-S6d-4: confirmed, with what "released" means stated exactly.**
- **The rule (normative).** A reservation is released once, when both of these are true:
  - the exchange with the client is over: the answer is finished, or the client has gone;
  - the gateway's own handling has settled: the forward has ended, or the call was refused, or the call was skipped because the client had gone.

  Until both are true the gateway still holds the buffer, and the reservation counts it.
- **In practice.** The gateway destroys the forward when the client goes (`forward`'s `close` handler), so for a forwarded request both conditions arrive together. The one visible difference is a request queued during a cycle whose client leaves: it keeps its reservation until its queue entry settles, at most `CYCLE_QUEUE_TIMEOUT`, because its body is still referenced by the queued call. Releasing at the client's close would undercount memory that is still held.
- **No seam and no row.** The gap is not observable without a further seam, and `ac24-08`'s "client gone while the CLI holds its request" and `ac24-08b` already check that the reservation comes back. QA's acceptance stands.

**5. QA's seams fit the architecture.**
- **`packages/headless/src/gatewayBudget.ts`, `createInFlightBudget(limitBytes)`.** Accepted. It is our own module, one budget per `createGateway` call, and the only place where the gateway reserves and releases. A module mock is the established pattern (CLAUDE.md, the hand-written `jest.fn` mock modules). `inFlight()` is a read-only observer, which is fine in production code.
- **`SupervisorOptions.cliTmpDir?: string`, default `/data/cli-tmp`.** Accepted. It matches `profileDir`. The image sets neither, so the default is what ships, and `ac25-c1` checks it. Nothing derives it from an environment variable: there is no new setting (A15 §4).

**Alternatives considered.**
- **Reuse upstream as-is (no budget, no `TMPDIR`).** Rejected in A15 §4: the leak is upstream's, and only `TMPDIR` moves it out of memory without a patch. Upstream-first stays the cure for the leak itself (the multipart temp files should be removed after `createResourceFromPath`), and it is recorded as **U38**.
- **§1: bound the guard's time in S6d.** Rejected for now (§1). The AC text is kept ready.
- **§1: lower the budget so fewer guards run at once.** Rejected. It also limits uploads, which cost no CPU, and one adversarial request still blocks the loop for seconds.
- **§2: replace a symlinked `/data/cli-tmp` with a directory.** Rejected. It hides an operator mistake, and deleting a link the supervisor didn't create surprises the operator. Exit 73 says what is wrong.

**Consequences.**
- L33 is added to ARCHITECTURE §9. U38 is added to §10.
- M3-AC25 gains the mode-and-real-directory clause, and M3-AC24's release bullet states §4's rule.
- QA adds the two §2 rows. Nothing else in the plan changes.

**Upgrade impact.** None beyond A15 §4. `ac25-i0` is the canary for upstream fixing the leak.

**Verification:** `ac25-i1`/`ac25-i2` and the two new §2 rows; `ac24-08`/`ac24-08b` for §4.

## Amendment (2026-12-23, M3-S8 rulings)
This rules on Q-S8-1 and Q-S8-2 in `docs/test-plans/M3-S8.md`. Upstream was read at `cli-v3.7.1` in the reference clone. These are architect rulings. Q-S8-1 aligns M3-AC15 with upstream's behaviour instead of changing the product, so no default, no CLAUDE.md rule and no client-visible behaviour changes. Q-S8-2 corrects text only.

### A19. A conflict copy stays on the side whose edit lost; how the anti-pattern loses settings

**Upstream facts** (`cli-v3.7.1`):
- **Conflict copies are never uploaded.** `BaseItem.itemsThatNeedSync` adds `is_conflict = 0` for notes (`upstream:packages/lib/models/BaseItem.ts:755`). A conflict copy therefore exists only in the profile where the synchronizer created it, which is the side whose local edit lost (`Synchronizer.ts`, `NoteConflict` handling, around `:663`).
- **Where conflict copies are visible.** `Note.previews` excludes them unless asked (`upstream:packages/lib/models/Note.ts:461-466`). Through the Data API they show only with `include_conflicts=1`. Upstream's apps show them in their "Conflicts" folder.
- **Settings saves rewrite everything.** `Setting.saveAll` builds `DELETE FROM settings WHERE key IN (<every known key>)` and re-inserts the process's whole in-memory cache (`upstream:packages/lib/models/Setting.ts:1120-1140, 1169-1178`). It runs when that process has a save scheduled (`scheduleSave`, `:1242`).

**1. Q-S8-1: M3-AC15 is reworded to upstream's behaviour (QA's option a).**
- **The rule.** After both sides sync, one version wins on both sides. The losing edit is kept as a conflict note (`is_conflict = 1`, `conflict_original_id` = the note) **on the side that made it**. It is not on the other side, because upstream never syncs conflict copies. Neither text is lost.
- **Why not option (b), "both sides".** It would need us to re-create the copy as an ordinary note so that it syncs. That changes upstream's conflict semantics, and the copy would then turn up as a stray note on every device, as no Joplin client does it. That is a fork in behaviour, against the golden rule "Reuse, never fork". It is not the user's decision, because nothing the user has decided depends on it, and the user-visible consequence is stated as L34.
- **QA's change:**
  - `ac15-c1` asserts that the device has **0** conflict copies of the note;
  - `ac15-c2` asserts that the headless has **0** (through the Data API with `include_conflicts=1`).

  These move from "recorded" to asserted, as a characterisation: if a pin bump starts syncing conflict copies, the rows fail, and the bump review sends it to the architect.
- **Consequence for M4 (noted, not decided here).** When an MCP or REST edit loses, the copy exists only in the headless profile, so the user's apps never show it. M4's MCP rulings should decide whether a tool or `sync_status` reports the headless's conflict copies. Until then, L34 says how to find them.

**2. Q-S8-2: the anti-pattern's mechanism, corrected.** The Alternatives bullet now names the measured mechanism: the live server's whole-cache `Setting.saveAll` reverts the `sync.9.context` that a parallel `joplin sync` wrote. `syncInfoCache` is exposed in the same way but was not observed being reverted.
- **A check for later strategies.** Any future `SyncStrategy` (for example `UpstreamDaemonStrategy`, U3) must leave exactly one process that holds settings in memory and saves them for a profile, or it must prove the same M3-AC16 data checks. `ac16-c1` and `ac16-c2` are the tests.

**Alternatives considered.**
- **Reuse upstream as-is.** That is the ruling (§1).
- **Option (b), copies on both sides.** Rejected (§1).
- **Drop the conflict part of M3-AC15.** Rejected. Upstream's conflict handling on the headless is exactly what this criterion must protect.

**Consequences.** M3-AC15 is reworded in `docs/backlog/M3.md`. ARCHITECTURE §9 gains L34. QA turns the two recorded absences into assertions. No product change.

**Upgrade impact.** If upstream starts uploading conflict copies, `ac15-c1`/`ac15-c2` fail at the bump, and this amendment is revisited.

**Verification:** `ac15-c1`, `ac15-c2` with the absence assertions; `ac16-c1`, `ac16-c2` unchanged.

## Amendment (2026-12-23, M3-S9 rulings)
This rules on Q-S9-1 to Q-S9-3 in `docs/test-plans/M3-S9.md`. Upstream was read at `cli-v3.7.1`. These are architect rulings. They change no default, no CLAUDE.md rule and no product behaviour: §1 corrects M3-AC10's test body to match upstream, and §2 and §3 fix how and where M3-AC10 is tested.

### A20. Egress confinement: one test note per markup language, the test tools, and the re-run against the deploy file

**Upstream facts** (`cli-v3.7.1`):
- `POST /notes` collects the media URLs with `markupLanguageUtils.extractImageUrls(note.markup_language, note.body)` and `extractPdfUrls` (`upstream:packages/lib/services/rest/routes/notes.ts:415-416, 442`).
- **The note's own markup language decides.** `extractImageUrls` combines the Markdown and HTML extractors only for `MarkupLanguage.Any` (`upstream:packages/lib/markupLanguageUtils.ts:19-30`). A note posted with a `body` is Markdown unless `markup_language` says otherwise (`notes.ts:179-185`).
- So a Markdown note's inline `<img>` is never fetched, and an HTML note's `![]()` is never fetched. QA measured it: 0 `Cannot download image at` lines for `b.png` and at least 1 for `a.png`.

**1. Q-S9-1: M3-AC10's gateway case uses two notes, one per markup language (QA's wording, accepted).**
- The case posts a Markdown note whose `body` holds `![](http://<test HTTP server>/a.png)`, and an HTML note (`markup_language` 2) whose `body` holds `<img src="http://<test HTTP server>/c.png">` and `<img src="https://<test HTTP server>/d.png">`.
- Both answer 200. The test server logs no request, and each note keeps its URLs and has no resource.
- **Control:** the CLI's log has a `Cannot download image at` line for each URL the CLI attempts: a, c and d. Both schemes are covered on the HTML path, and `ac10-c6` shows that path does download when unconfined.
- A Markdown-only body would not be enough. HTML notes are a separate download path upstream, and clients (the web clipper, scripts) use it.
- **QA's change:**
  - drop the `b.png` URL from the Markdown body, or keep it as a recorded non-attempt, but it is not an oracle;
  - keep (b), the HTML note, as an asserted row.

**2. Q-S9-2: confirmed.**
- **Node's `fetch` from the image's own `node`** stands in for `curl`. A tool is not added to a production image just for a test (ADR-0006 hardening). What is tested is the container's network reach, not the client program.
- **The "LAN host" is a container on a non-internal podman network,** reachable from the runner and from unconfined containers. Tests never touch the user's real LAN (CLAUDE.md).
- The NEG's meaning rests on `ac10-c6` (the same fetch succeeds when unconfined), not on example.com being up. The example.com reachability stays recorded, not asserted.
- The AC text now says "an HTTP request (`curl`, or the image's `node` `fetch`)".

**3. Q-S9-3: accepted. M5-AC8 re-runs `ac10-c1` to `ac10-c4` and `ac10-c6` against `deploy/compose.yaml`.**
- **Why.** The confinement users get is the deploy file's `backend` network. The contract topology only reproduces it. A deploy file that forgot `internal: true` would pass every M3 row.
- **The seam belongs to M5-S4's SE.** The test harness starts `deploy/compose.yaml` itself, with test-only additions only in a compose override file under `tests/`: the throwaway Joplin Server, the test HTTP server and the peer containers. The override may add services and attach them to networks, but it must not change the `headless` service or the `backend` network's own definition. QA checks this in the M5-S4 plan with a NEG: an override that redefines `backend` fails a static check.
- M5-AC8 is amended accordingly.

**4. Text note from the M3-S7 lead review (ADR-0005 R-S7 §3).** The SE's rule is recorded there: a recorded version that doesn't match `^[0-9A-Za-z][0-9A-Za-z._+-]*$` is named `unknown` in the snapshot's name. This keeps a hostile or broken record from putting `/`, spaces or shell characters into a file name that the restore block parses.

**Alternatives considered.**
- **Reuse upstream as-is.** That is the ruling for §1: the test follows upstream's per-language extraction, and nothing is changed in the product.
- **Add `curl` to the image.** Rejected (§2).
- **Test the deploy file only in M5, not in M3.** Rejected. M3 proves the mechanism early on the test topology, and M5 proves the shipped file.

**Consequences.** M3-AC10's text and M5-AC8 are updated. QA adjusts the gateway rows (§1). No product change.

**Verification:** `ac10-c1` to `ac10-c6`; M5-AC8's re-run.

## Amendment (2026-12-24, M4-S1b finding: Caddy's `read_body_idle`)
This records a defect the SE found while implementing M4-S1b (`docs/worklog/M4-S1b.md`; fix `683d086`), and widens A6 §4's timeout rule. It is an architect ruling. No default the user sees changes: a queued call now gets the answer A6 §4 already promised instead of being cut off.

### A21. Every proxy timeout that can expire while a request waits must exceed the longest queue wait

**The finding** (Caddy 2.11.6, the version `deploy/web/Containerfile` pins):
- Caddy 2.11 aborts a request whose body hasn't been read for `read_body_idle`, which defaults to 1 minute.
- While `reverse_proxy` waits for the upstream's answer, it doesn't read the request body, so the idle clock keeps running.
- `ac18-slow` (an `/mcp` call through `web` whose upstream answers after 95 s) got a 499 at exactly 60 s. The SE reproduced this with a bare `caddy:2.11.6-alpine` and a plain `reverse_proxy`, and showed `write_idle` is not the cause.
- It affects `/mcp` and the M3 Data API gateway (`/api`) alike. A call queued behind a cycle waits up to `CYCLE_QUEUE_TIMEOUT`, which can be 90 s (A8 §4), so a valid configuration could have its queued calls cut off at 60 s.
- A6 §4's rule named only the response-header timeout, so this was missed. No M3 test held a gateway call through `web` for more than 60 s.

**1. The rule (normative).**
- Every timeout on the request path through `web` to `headless` that can expire while a request waits for its answer must be **at least the largest `CYCLE_QUEUE_TIMEOUT` (90 s) plus a 30 s margin, so at least 120 s**. That covers the server's `read_body_idle`, `read_timeout` and `write_timeout`, and any `reverse_proxy` transport `response_header_timeout` or `read_timeout`.
  - It also exceeds `MCP_SYNC_WAIT_MAX` (90 s, M4-AC14).
  - The margin covers the drain bound and the time to relay the answer.
- **As built:** `read_body_idle 150s` in the Caddyfile's `servers` block. That is above the 120 s floor and above the Cloudflare front's 125 s header wait (ADR-0006). The front therefore gives up first, never `web`.
- **Not affected:**
  - `dial_timeout` (10 s, ADR-0012), which bounds connecting, not waiting;
  - the supervisor's Node timeouts on `:8090`. `headersTimeout` (10 s) is over once the headers have arrived. `requestTimeout` (300 s with the gateway on, A14 §6) bounds receiving the request, not the wait for the answer.
- **Where it applies:** every Caddyfile route that proxies to `headless` (`/api`, `/mcp`), and any setting that is server-wide. A new route to `headless` inherits the rule.

**2. Detection.**
- **`/mcp`:** `ac18-slow` (M4-S1b) holds an answer for 95 s through `web` and expects 200.
- **The gateway:** QA adds the same check (a gateway call through `web` whose answer comes after 95 s gets 200). It closes the gap that let this through in M3. It can share `ac18-slow`'s delaying recorder.
- **A NEG run once and recorded:** with `read_body_idle` removed, the call gets 499 at about 60 s.

**3. Re-check at every bump.** At each bump of the Caddy image digest in `deploy/web/Containerfile`, and at each Joplin pin bump (ADR-0005; the bump review runs the whole suite), the reviewer:
- re-reads Caddy's documented server and `reverse_proxy` timeout defaults (`timeouts`, `read_body_idle`, `read_header`, `idle`, transport `response_header_timeout` and `read_timeout`) against §1;
- runs `ac18-slow` and its gateway twin.

A new or changed default that could expire during a wait gets an explicit value in the Caddyfile, with a comment naming this amendment.

**Alternatives considered.**
- **Reuse Caddy's defaults as they are.** Rejected: that is the defect.
- **Lower `CYCLE_QUEUE_TIMEOUT`'s maximum to under 60 s.** Rejected. It would change M3-AC4's gate-1 range and still depend on a default that may move again.
- **Set the timeout per route only.** `read_body_idle` is a server option in Caddy 2.11. Server-wide is acceptable, because the static and `/joplin-server` routes are bounded by their own clients and upstreams, and an idle body is not a resource risk at 150 s behind the front's limits.

**Consequences.**
- A6 §4's bullet points here.
- ADR-0004 R-S1b records the finding for `/mcp`.
- QA adds the gateway twin of `ac18-slow`.
- The bump review gains §3.

**Verification:** `ac18-slow`, its gateway twin, and the recorded NEG.

