# Architecture: Notestead for Joplin (unofficial), a self-hosted web app, Data API and MCP stack

Status: **Approved** at gate 1 on 2026-10-04 (tag `plan-approved-v1`), with the gate 1 amendments applied the same day (§14: Cloudflare Tunnel front, the name Notestead, versioning rule D7, the user's versions). Proposed in Phase A / M0, 2026-10-03 (architect).

Upstream reference: laurent22/joplin `release-3.7` @ `e41516e66` (tag `v3.7.21`), npm `joplin@3.7.1` (`cli-v3.7.1` = `425a05ac4`), `joplin/server:3.7.2` (`server-v3.7.2`). Citations look like `upstream:<path>:<line>` and point into `~/joplin-web-app-work/upstream-joplin`.

---

## 1. Context, goals and non-goals

**Context.**
- The user runs a self-hosted **Joplin Server** with **E2EE enabled**, plus Joplin desktop and mobile clients (3.7.x).
- They want, on their own hardware (Raspberry Pi 4 arm64 today, x64 elsewhere):
  1. **Web UI:** the real Joplin UI in a browser, syncing with their existing server, with installable plugins.
  2. **Headless Data API:** the same REST Data API that the desktop app exposes, kept in sync and decrypted.
  3. **MCP server:** AI clients can manage notes, to-dos with alarms, notebooks and tags, reorganise them and trigger sync.
- **Public distribution** of the stack (images, an npm MCP package, the bundle) is also a goal, under the public name **Notestead** ("Notestead for Joplin (unofficial)"). The channels are chosen in `docs/delivery/channels.md` (approved at gate 1); artifact names are in ADR-0006.
- **The HTTPS front is Cloudflare Tunnel** (gate 1): `cloudflared` → the `web` container (ADR-0006, S6).

**Goals.**
- G1. Reuse upstream components through published or documented interfaces. **No fork.** Zero source patches today.
- G2. Stay correct as Joplin updates. Every upstream interface we consume has a test that detects drift (§6).
- G3. arm64 and x64 are first-class.
- G4. Never endanger the user's existing data or devices:
  - no `syncVersion` changes
  - no server-side changes
  - tests never touch the real server
- G5. Secure by default (§5): E2EE secrets, the Data API token, LLM-controlled input, the file:// exfiltration path.
- G6. Simple: two small containers, one compose file (plus the optional `cloudflared` container for the tunnel front).

**Non-goals.**
- Modifying or replacing Joplin Server, or hosting it.
- Joplin Cloud as a sync target.
- Re-implementing the Joplin UI or the Data API.
- Alarm notifications in the browser (an upstream limitation, L1).
- Background sync while no browser tab is open (L3). The headless service syncs independently.
- Running desktop-only plugins as they are. The opt-in repackager (ADR-0011) makes the ones that only lack the `mobile` tag or use menus runnable; plugins that need Node, Electron or native modules never run on web (L2).

## 2. Components

```mermaid
flowchart LR
  subgraph B["Browser (any device)"]
    UI["Upstream web app<br/>(app-mobile react-native-web build)<br/>sqlite-wasm on OPFS · service worker · E2EE · plugins"]
  end
  subgraph W["web container · Caddy"]
    ST["Static bundle + our overlay<br/>(branding, environment.js, source.html)"]
    RP["/tools/plugin-repack/ (opt-in, off by default)<br/>plugin repackager, runs in the browser"]
    PX["/joplin-server/api/* → Joplin Server<br/>Host rewrite · strip Origin · X-Real-IP · streaming"]
    SH["/joplin-server/shares/:id → 302 to server"]
    IP[":8089 internal sync proxy (backend net only)"]
    OPT["/mcp and /api (opt-in) → headless"]
  end
  subgraph H["headless container · no egress"]
    SUP["Supervisor (packages/headless)<br/>SyncStrategy · queue · /healthz · /status<br/>opt-in Data API gateway"]
    MCP["MCP server (packages/mcp)<br/>upstream /mcp passthrough + REST gap tools<br/>sanitizer · auth · rate limit"]
    CLI["joplin CLI 3.7.1 (npm, pinned)<br/>server start → REST Data API + /mcp<br/>127.0.0.1:41184 only"]
    P[("CLI profile 0700<br/>(plaintext secrets + decrypted notes)")]
  end
  JS[("User's Joplin Server<br/>(unmodified)")]
  AI["AI client<br/>(Claude, …)"]
  DEV["User's desktop / phone"]
  CF["Cloudflare edge → cloudflared<br/>(default HTTPS front, CF-Connecting-IP)"]
  UI -- HTTPS --> CF --> ST
  CF -. "opt-in" .-> RP
  CF -- "same-origin /joplin-server/api/*" --> PX --> JS
  SH -.-> JS
  SUP -- "joplin sync (via)" --> IP --> JS
  AI -- "HTTPS + Bearer" --> CF --> OPT --> SUP
  SUP --> MCP -- "REST ?token= / JSON-RPC" --> CLI
  SUP -- "child processes:<br/>config --import · sync · e2ee decrypt · server start" --> CLI
  CLI --- P
  DEV <--> JS
```

| Component | What it is | Ours or upstream | ADR |
|---|---|---|---|
| Web UI | `packages/app-mobile` `yarn web` output, unmodified, plus a static overlay | upstream (built by us from the pinned commit) | 0001, 0010 |
| `web` container | Caddy: static files, same-origin proxy, internal sync proxy, opt-in `/mcp` and `/api` routes | ours (config only) | 0002, 0006 |
| `headless` container | Node supervisor running the pinned CLI through public commands | ours (supervisor) + upstream (CLI) | 0003 |
| MCP server | `@modelcontextprotocol/sdk` server. Passes allow-listed upstream `/mcp` tools through, and adds REST gap tools. | ours + upstream tools | 0004 |
| Data API client | typed client for the documented REST API, with guards | ours | 0004, 0008 |
| Plugin repackager (opt-in, `PLUGIN_REPACKAGER=on`) | A static page in `web` that rewrites a user-supplied `.jpl` in the browser (manifest `platforms` += `mobile`; optional menu prelude) for upstream's "Install from file". Never uploads or redistributes plugins. | ours (`packages/plugin-repack`) | 0011 |
| `cloudflared` (optional, compose profile `tunnel`) | Cloudflare's official tunnel connector, pinned by digest; the default HTTPS front | third party (not Joplin) | 0006, 0008 |

## 3. Deployment topology (x64 and arm64)

The same compose file runs on both architectures. The images are multi-arch manifests. Both images are built natively per architecture. The web bundle inside the `web` image is **architecture-neutral** and built once on x64 (ADR-0001; S1).

```mermaid
flowchart TB
  subgraph Host["Docker/podman host (Pi 4 arm64 or x64)"]
    subgraph FE["network: frontend (bridge, egress)"]
      web["web :8080"]
      cfd["cloudflared (fixed address, profile tunnel)"]
    end
    subgraph BE["network: backend (internal: true)"]
      web2["web :8089 (internal listener)"]
      hl["headless :8090"]
    end
    vol[("volume headless-data")]
    sec[("secrets: joplin_password, e2ee_master_password, mcp_token, gateway_token, cf_tunnel_token (cloudflared only)")]
  end
  TLS["Cloudflare edge (default front)"] --> cfd --> web
  ALT["existing reverse proxy (alternative)<br/>or Caddy ACME in web (option)"] -.-> web
  web --> JS[("Joplin Server")]
  hl --> web2
  hl --- vol
  hl --- sec
```

- **Only `web` publishes a port** (default `127.0.0.1:8080`; with the tunnel, only for local use). Only `web` and `cloudflared` have egress, and `cloudflared` has no route to `backend`.
- **`headless` sits on an `internal` network.** Its only route out is `web:8089`, which forwards only `/joplin-server/api/*` to the configured server (ADR-0006).
- **No pod:** a shared localhost would expose the CLI's `127.0.0.1:41184` to `web`.
- **TLS (gate 1): Cloudflare Tunnel by default.** `cloudflared` sits on `frontend` at a fixed address and routes the public hostname to `web:8080`; `web` trusts `CF-Connecting-IP` only from that address. The existing reverse proxy is the documented alternative, and Caddy ACME an option. For use on a single machine, `http://127.0.0.1:8080` is a secure context and needs no TLS. A private CA is unsupported (phones).
- **`JOPLIN_SERVER_URL` is a direct address** of the user's server (LAN or container network), never a Cloudflare-proxied hostname (ADR-0002).
- **Resources measured on the Pi:**
  - `web` (Caddy) ~12 MB RSS
  - `headless` 84–109 MB for the container (the CLI `server start` process is 134–165 MB RSS), with brief single-core peaks during sync and decrypt (S3)
  - throwaway `joplin/server` (tests only) 213 MB
- **Image builds:** native per architecture in CI (ci-cd-specialist). The bundle is built once on x64.
  - Native on the Pi: the install phase alone took 33.6 min, with a 7.0 GiB peak system memory and 2 GiB of swap fully used. The webpack phase added 8.6 min with a 3.9 GiB RSS peak, and the clone plus `node_modules` used ~13 GB of disk (S1).
  - Local Pi builds are therefore a fallback, not the release path.

## 4. Data and sync flows (including E2EE)

**Browser.**
1. The user opens `https://<host>/` (Cloudflare edge → cloudflared → `web`), and the service worker installs (COOP/COEP pass through Cloudflare unchanged, S6).
2. The user picks the "Joplin Server" sync target with URL `https://<host>/joplin-server` and their credentials.
3. Upstream's sync client calls `/joplin-server/api/*`. Caddy forwards to the server with the Host rewritten (S2 C1–C3).
4. Items arrive encrypted. The app asks for the master password and decrypts them in the browser (WebCrypto).
   - *Amended 2026-10-21 (M2-S1 F5):* on a fresh web profile the order is the reverse. The app reads the master keys from `info.json` and asks for the master password, but its first sync aborts while uploading its welcome notes and downloads nothing. Items arrive (encrypted, then decrypted) only after the password is entered (L18).
5. Plaintext lives only in OPFS on that device.
6. Local edits are encrypted before upload.
7. Sync runs only while the tab is open.

**Headless sync cycle (stop-the-world, ADR-0003).**

```mermaid
sequenceDiagram
  autonumber
  participant T as Trigger (timer / write debounce / sync_now)
  participant S as Supervisor
  participant C as joplin CLI (child)
  participant W as web :8089
  participant J as Joplin Server
  T->>S: requestSync()
  S->>S: take mutex, queue new API calls, drain in-flight
  S->>C: SIGTERM "server start"
  S->>C: joplin sync
  C->>W: /joplin-server/api/* (encrypted items)
  W->>J: Host rewritten
  S->>C: joplin e2ee decrypt --force  (uses encryption.masterPassword)
  S->>C: config --import {api.token: fresh}; server start --quiet
  C-->>S: /ping OK (search index refreshed at startup)
  S->>S: release queue
```

The measured outage per cycle on the Pi is **~16–19 s** for small deltas: three CLI starts at ~4.5 s each, plus sync and decrypt. Search becomes fresh ~10 s after the restart. Requests that arrive during a cycle are queued (S3).

**MCP write → user's devices.**
1. The AI client calls `create_todo` (title, due date, notebook, tag).
2. The MCP server sanitizes the body and calls REST: `POST /notes` with metadata only, `PUT` with the body, then the tags.
3. The CLI encrypts the item at the next sync (E2EE is on for the account; S3).
4. The supervisor debounces a cycle (30 s).
5. The item reaches the server, encrypted.
6. The user's desktop or phone syncs, decrypts, and **schedules the alarm locally**. Alarms are per device and not synced. The web app never fires them (L1).

**Device write → MCP read.**
1. The device syncs to the server.
2. The next headless cycle (timer, or `sync_now`) syncs, decrypts and restarts the API (which refreshes the search index).
3. `read_note` and `search_notes` see the change.

**Integrity rules.**
- No automation runs `sync --upgrade`.
- The supervisor refuses a CLI whose `syncVersion` differs from the pin (3).
- Sync-target `info.json` version `3` is asserted unchanged in tests (S4 §B).

## 5. Security model (summary of ADR-0008)

| Threat | Control | Test |
|---|---|---|
| LLM-written `![](file:///…/database.sqlite)` makes `POST /notes` copy the profile DB (plaintext secrets) into a resource that syncs out (`upstream:packages/lib/services/rest/routes/notes.ts:518, 278-280`; reproduced in S4 M10) | Our code never sends bodies to `POST /notes` (metadata POST + `PUT` body). A body sanitizer rejects `file:`/`data:`/`http:`/`javascript:` targets. Attachments take content, never paths. The headless service has no egress except to the Joplin Server. The opt-in gateway rejects `file:` in `POST /notes`. | M4-AC7/8, M3-AC10/12 |
| Data API token leaks (query string; logged in full by `ClipperServer.ts:215` into `log-clipper.txt`, shown in S3) | The CLI port never leaves the container namespace. The token is rotated on every CLI start. `--quiet`, plus redaction of relayed lines, plus truncation of `log-clipper.txt`. External clients use separate MCP/gateway tokens. | M1-AC17, M3-AC8 |
| Secrets at rest (Linux: plaintext in the profile DB) | Secrets come from podman secrets, are piped through `config --import` on stdin (never argv or env), the volume is `0700` and non-root. Encrypted disk is recommended. A least-privilege bot account is offered as an option (Q8). | M1-AC14, M3-AC7 |
| Prompt injection → destructive actions | Trash by default. Permanent delete needs `MCP_ALLOW_PERMANENT_DELETE` and carries `destructiveHint`. Read-only mode. Rate limits. An audit log without content. | M4-AC9/10/17 |
| MCP endpoint exposure / DNS rebinding | Bearer token ≥ 32 bytes, `Origin` allow-list, TLS via the front, off the host by default | M4-AC2 |
| Proxy abuse / limiter bypass | Only `/joplin-server/api/*` is proxied. `X-Real-IP` is overwritten with the real client IP, taken from `CF-Connecting-IP` only when the peer is cloudflared, else from the TCP peer. Server UI is not re-published. | M1-AC10/11 (S2 R1–R4, S6 R5-neg) |
| TLS terminated by Cloudflare (gate 1) | Stated plainly (L17): Cloudflare sees the web login, session ids, the MCP bearer token and decrypted MCP results; sync payloads stay E2EE. `MCP_PUBLIC=false` keeps MCP host-local for users who don't accept it. Tunnel token from a podman secret; optional Access service token on `/mcp`; bearer token stays mandatory. | M5-AC13, M5-AC11 |
| Front caches or rewrites the app | `Cache-Control: no-cache, no-transform` on static files, `no-store, no-transform` on API/MCP; zone checklist (Rocket Loader, Bot Fight Mode, challenges off) | M1-AC10 C10, M1-AC12, M5-AC11 |
| User content on the app origin (XSS → OPFS secrets) | Published notes redirect to the server origin. The upstream CSP stays intact. The only other page on the origin is the opt-in plugin repackager (ADR-0011): off by default, a strict CSP with `connect-src 'none'`, plugin data rendered as text and never evaluated. | M2-AC14, M2-AC24/25/26 |
| A repacked plugin (untested on web) misuses or damages notes | Off by default; an acknowledgment per plugin with the risk statement; refusal of `child_process`/`electron`/native modules; the same sandboxed iframe and API as any plugin, with no new privilege; bug reports routed to us (ADR-0011) | M2-AC22/24/25 |
| Supply chain | Pinned commit, lockfile, image digests, SBOM, provenance, signing (ci-cd), `check:no-upstream-copy`, licence allow-list | M1-AC4, M5-AC4/5 |

## 6. Upstream reuse map

| # | Our component | Upstream artifact (pinned) | Interface consumed | Stability of that interface | What breaks on upgrade | Detection (test) |
|---|---|---|---|---|---|---|
| 1 | Web UI | app-mobile web build, `release-3.7` @ `e41516e66` (`v3.7.21`; app-mobile code identical to `android-v3.7.11`) | Official build recipe (`corepack yarn install`; `cd packages/app-mobile && yarn web`); `web/dist` layout; static files `environment.js`, `manifest.json`, `icons/*`, `index.html`, `just-one-client.html`, `closed.html` | **Medium-low.** The bundle isn't a published artifact and upstream doesn't test it, but the recipe has been stable in github.com/joplin/web-app. | New build steps or Node/yarn requirements; renamed static files (overlay); new header requirements | `web-bundle.yml` build; overlay expected-file check (M1-AC6, M6-AC5); M2 E2E suite |
| 2 | Browser ↔ server sync | Upstream sync client in the bundle (`lib/JoplinServerApi.ts`, `Synchronizer.ts`) | Joplin Server sync API under `api/*`, `X-API-AUTH`, `X-API-MIN-VERSION: 2.6.0` | **High.** Shared by every Joplin client. | A path outside `api/` (proxy 404s it); a change in the auth scheme | M2-AC1; proxy contract C1–C3 |
| 3 | Same-origin proxy | Joplin Server behaviour (any 3.x, unmodified) | Host-based `isValidOrigin`; hard-coded CORS; `X-Real-IP` trust in `userIp()`; `/shares/:id` route | **Medium.** Internal and undocumented, but long-standing. | Server starts honouring `X-Forwarded-Host` (harmless) or stops trusting `X-Real-IP` (limiter keying changes); share URL scheme changes | Proxy contract suite with negative controls C1-neg and R1–R4 (M1-AC10/11), M2-AC14 |
| 4 | Headless runtime | npm `joplin@3.7.1`, lockfile-pinned `@joplin/lib`/`renderer`/`utils` 3.7.1 | CLI commands `config --import`, `sync`, `e2ee decrypt --force`, `server start --quiet`, `version`; files `clipper-pid.txt`, `settings.json`, `log-clipper.txt` | **Medium.** The commands are documented (`joplin help`), but `server` is labelled experimental. | Flags or commands change; startup cost; log format (redaction) | Headless contract suite M3-AC3–16; integration M1-AC14–17 |
| 5 | Headless configuration | `@joplin/lib` settings metadata | `sync.target`, `sync.9.path/username/password`, `encryption.masterPassword`, `api.token`, `api.port`, `mcp.enabled`, `ai.tool.<id>.enabled` | **Medium.** `sync.*` has been stable for years. `mcp.*`/`ai.*` are new in 3.7 (beta). | Renamed or removed keys | M1-AC14, M3-AC16, M4-AC3 |
| 6 | REST Data API (MCP gap tools, gateway) | `ClipperServer` + `Api` inside the CLI | Documented routes (`upstream:readme/api/references/rest_api.md`): `/notes`, `/folders`, `/tags`, `/resources`, `/search`, `/revisions`, `/ping` | **High.** Documented, and used by the web clipper and plugins. | Field or route changes, pagination; a body consumed other than through `JSON.parse` (ADR-0013 relies on it); U28's fix landing (harmless: the canary fails) | `rest-shape` snapshots (M6-AC3); M3-AC11; M4 contract; M2-AC40 (raw-path canary and escaped path, L27), M4-AC19, M3-AC17 |
| 7 | MCP passthrough | Upstream `/mcp` (3.7, beta), `McpServer.ts`, `ToolIndex.ts` | JSON-RPC `initialize`/`tools/list`/`tools/call`; tool names and input schemas | **Low.** Beta, all off by default, the spec and code disagree on defaults. | Tool renames or schema changes; settings keys | `mcp-upstream` snapshot (M4-AC4); automatic REST fallback |
| 8 | Version safety | `syncVersion: 3` (`upstream:packages/lib/models/Setting.ts:306`) | constant | **High, and critical.** | A bump upgrades the user's sync target and locks older devices out | `check:pin`; M3-AC9; M6-AC2 |
| 9 | Test server | `docker.io/joplin/server:3.7.2` | `node dist/index.js --env dev --env-file /dev/null`; `POST /api/debug` (`createTestUsers`, `clearDatabase`); `GET /api/ping`; `JOPLIN_IS_TESTING` | **Medium-low.** Test hooks, undocumented; the image CMD ignores `APP_ENV` (S2). | The harness can't seed | Harness self-tests M1-AC18–20 |
| 10 | Plugins on web | Plugin API inside the bundle; plugin repo `github.com/joplin/plugins` | `.jpl` format and install from file; the platform gate (`platforms` must include `mobile`, else Incompatible and never run); `noteToolbar`/`editorToolbar` rendering; direct browser fetches of the repository (L2) | **Medium** | Web plugin API gaps change; the gate or the repository mirrors change | M2-AC9/10 (NEG 2: a desktop-only plugin installs, is Incompatible and never runs) |
| 11 | HTTPS front (third party, not Joplin) | `docker.io/cloudflare/cloudflared` (2026.9.3 at S6), pinned by digest, plus Cloudflare's edge | `CF-Connecting-IP`; plan body limits (Free/Pro 100 MB); 524 after 125 s; zone defaults (caching by extension, Email Obfuscation) | **Medium.** Documented, but limits and defaults change on Cloudflare's schedule. | Limits/timeouts tighten; a new default transformation | M1-AC11/12 (our side of the contract); M5-AC11 zone checklist on the real tunnel |
| 12 | Plugin repackager (ADR-0011, opt-in) | `.jpl` format; the plugin gate in `@joplin/lib` (pinned); app-mobile's plugin runner in the bundle | `manifest.json` fields `platforms`/`app_min_version`/`id` and the parser's tolerance of an extra field (`upstream:packages/lib/services/plugins/utils/manifestFromObject.ts:55-79`, `…/isCompatible/index.ts:10-13`); install from file replacing by id; **internals (phase 1b):** the plugin script runs after `window.joplin` is set, and the global is replaceable (`…/backgroundPage/startStopPlugin.ts:57-66`, `…/initializePluginBackgroundIframe.ts:12`); the service worker's cache fallback for non-OK responses (`upstream:packages/app-mobile/web/serviceWorker.ts:180-187`) | **Low** (the `.jpl` format and gate are stable but undocumented; the phase 1b assumptions are internals) | A new gate input (for example signatures) makes repacks Incompatible; the prelude's assumptions change (the prelude then switches itself off); the service worker changes how it caches | Repack contract with the pinned `@joplin/lib` (M2-AC23), canary prelude contract (M2-AC31), M2-S12 E2E, `@network` nightly (M2-AC32) |

## 7. Version skew, upgrade and rollback (summary of ADR-0005)

- **One pin file** (`upstream/joplin-version.json`): web commit and tag, CLI version, server test tag, `minor`, `syncVersion`. `yarn.lock` pins the CLI's transitive `@joplin/*`.
- **Skew:**
  - All artifacts stay on the **same minor** as the user's server and clients (3.7).
  - Patches may differ (web 3.7.21 vs CLI 3.7.1 is allowed).
  - `syncVersion` must be equal everywhere (3).
- **Upgrades:**
  - Patch bumps come as automated PRs gated by the full suite on both architectures (M6).
  - A minor bump happens only after the user confirms that their server and clients are on that minor, with an ADR amendment.
  - **Our version (D7, gate 1):** one lockstep semver for all artifacts. An upstream patch is our PATCH; a Joplin minor upgrade is our **MAJOR** (MINOR while 0.x) and moves the floating `joplin<minor>` image tag (ADR-0006).
- **Rollback:**
  - Image digests are immutable. The headless profile is snapshotted before a CLI version change (last 3 kept).
  - The browser database migrates forward only: roll back, then "clear site data" and re-sync. Unsynced local edits, local E2EE password entry and plugins are lost. The user's runbook is `deploy/web/README.md`, "Rolling back the web app" (M2-S5).
  - After an upgrade that changes the service worker, a tab may need one manual reload (L22).
  - The user's server is never touched.

## 8. Test strategy (summary of ADR-0007)
- **Unit:** Jest, mock Data API module, fake timers.
- **Integration:** a real CLI child process on a temp profile.
- **Contract:** a throwaway `joplin/server` container ↔ `web` proxy ↔ `headless` ↔ MCP, with snapshots of REST shapes and the upstream `tools/list`.
- **E2E:** Playwright in Chromium against the `web` container, with a fresh context and OPFS per test and data assertions through REST/MCP.
- **Everywhere:** negative controls, `expect.poll`, no sleeps, logs attached.
- **Where it runs:** Pi with 1 worker; CI on `ubuntu-24.04` and `ubuntu-24.04-arm`, except the contract and E2E job, which runs on `ubuntu-26.04` and `ubuntu-26.04-arm` (podman 5.7.0; ADR-0007 A5, ADR-0012, 2026-11-29).

## 9. Known limitations (stated plainly)

- **L1.** The web app never fires **alarm notifications**. `AlarmServiceDriver.web.ts` is a no-op. Due dates are stored and synced, and alarms fire on your desktop or phone after they sync.
- **L2.** **Plugins on web** *(corrected 2026-11-19 from M2-S4's findings P2, P4, P5 and P7, and the PLUGINS-WEB study)*:
  - **Desktop-only plugins install but never run.** "Install from file" accepts any `.jpl`. A plugin whose manifest doesn't list `mobile` (or has no `platforms` field and isn't on upstream's short allow-list) shows **Incompatible** and is never started (`upstream:packages/lib/services/plugins/PluginService.ts:626-631`, `:678-713`). In the repository search, such plugins are listed but their Install button is disabled. That is 287 of the 411 plugins in the official repository (2026-11-19). There is no upstream switch to run them anyway; see [PLUGINS-WEB](../spikes/PLUGINS-WEB.md) for the options.
  - **Opt-in workaround (ADR-0011, story M2-S12, not built yet):** the plugin repackager page in `web`, off by default, changes your copy of a desktop-only plugin so it runs on web, and (phase 1b) shows its menu commands in the note action menu. You acknowledge the risk per plugin: a repacked plugin was never tested by its author on this platform, it has the same access to your decrypted notes as any plugin, and bug reports go to Notestead, not to the plugin author or Joplin. A repacked plugin gets no in-app updates; repack the new version. Plugins that need Node, Electron or native modules (backup tools, folder watchers, desktop themes) are refused and can never run on web.
    - **Turning the tool off takes effect in each browser the next time that browser opens the tool online.** A browser that loaded the tool while it was on, and is offline when it next opens it, still gets the cached copy from upstream's service worker (`upstream:packages/app-mobile/web/serviceWorker.ts:190-193`). The cached tool still can't send anything anywhere. *(Added 2026-12-12, ADR-0011 Amendment R5; pending the user's decision S12-UD2.)*
    - **What the menu script does not do (phase 1b, ADR-0011 R10, R11, R16).** It puts a plugin's menu commands in the note action menu, with these exceptions, each of which simply leaves the entry out (the plugin still runs): commands that appear only in folder or tag context menus (they would run without their folder or tag); commands the plugin did not register itself, such as built-in desktop commands or another plugin's commands; menu entries that pass arguments to their command; and **every** menu command of a plugin that never calls `joplin.plugins.register`, or whose `onStart` never finishes (for example one that waits on a dialog at startup). The last case is silent: the app shows nothing that explains the missing entries. *(Added 2026-12-14, ADR-0011 Amendment R16, from M2-S12b Q-A7.)*
    - **Files up to 128 MiB.** Large plugins may fail on phones with little memory; a desktop browser works best (R6).
    - **After installing a plugin over one with the same id, reload the app.** The web app keeps running the plugin it had loaded until a reload. This applies to installing a repack over the original and to undoing a repack by installing the original. **Rarely, a new version installed from file over an old one of exactly the same file size keeps running the old version, even after a reload,** because the web app reuses its earlier unpacked copy (upstream behaviour for any plugin installed from file on web; candidate U30). A repack and its own original always differ in size, so undoing a repack is not affected. *(Added 2026-12-13, ADR-0011 Amendment R9, from D-SE-1.)*
  - **Plugins that need Joplin 3.7.1 or later don't run on web, repacked or not.** The web app reports app-mobile's `package.json` version (`3.7.0` throughout 3.7.x) to the plugin system, not the release number (`upstream:packages/app-mobile/utils/shim-init-react/index.web.ts:106-108`). Such a plugin shows "Please upgrade Joplin to version … or later", and the repackager refuses it, because we never lower a plugin's minimum version. It is upstream behaviour (candidate U29). *(Added 2026-12-12, ADR-0011 Amendment R1, from QA's M2-S12a finding F1.)*
  - **Menus are never shown.** Commands that a plugin puts in `views.menus`/`views.menuItems` (Tools menu, context menus) appear nowhere on web. `noteToolbar` buttons appear in the note's action menu, and `editorToolbar` buttons in the editor toolbar. Your repeating-todos plugin runs, and its "Open Recurrence Dialog" is in the note action menu, but its "Repeating Todos" menu is missing.
  - **Some plugin commands are greyed out on web.** A command whose enabling condition uses something only the desktop app knows (for example "the note list has notes", `noteListHasNotes`) is listed but disabled in the note action menu, repacked or not, because the web app cannot evaluate that condition (`upstream:packages/app-desktop/services/commands/stateToWhenClauseContext.ts:29`, `upstream:packages/app-mobile/components/screens/Note/Note.tsx:1411`). The Tagging plugin's two commands are an example. Nothing breaks; the command just can't be used there. Upstream candidate U31. *(Added 2026-12-14, ADR-0011 Amendment R15, from M2-S12b WO-N0.)*
  - **Missing APIs on web:** `views.noteList`, `joplin.fs`, Node modules through `joplin.require` or `require` (only `path` exists), `joplin.imaging`, `dialogs.showOpenDialog`, `joplin.ai`, chrome CSS and HTML/image clipboard. Panels and dialogs work, but panels open in a viewer instead of docked beside the editor.
  - **Opening Configuration → Plugins contacts GitHub straight from your browser** (raw.githubusercontent.com, api.github.com). If GitHub doesn't answer, it tries up to four third-party mirrors (cdn.staticaly.com, ghproxy.com, cdn.jsdelivr.net, raw.fastgit.org). These requests don't pass through our proxy (`upstream:packages/lib/services/plugins/RepositoryApi.ts`). It is like L15. Avoid that screen if this matters to you; installing from file needs no network.
  - **Plugins are per browser profile.** Installed plugins and their settings live in that browser's storage. They don't sync to your other browsers or devices, and "clear site data" removes them.
- **L3.** **One tab per browser profile.** If you open the app in a second tab of the same browser profile, that tab shows "Only one copy of Joplin can be open at a time" instead of the app. To use the app in the new tab, click **"close all other Joplin web client tabs"** there, then **"refresh"**: the old tab shows "Closed externally", and the new tab opens the app with the same data. Another browser profile is not affected. **Text typed just before you switch can be lost.** In our tests, every edit typed 39 to 181 ms before the take-over click was lost; how long before the click typing must stop for the edit to survive was not measured. Reading upstream's code, the app saves an edit about 0.6 s after your last keystroke, and a tab that is closed from another tab gets no chance to finish that save. An edit the app had already saved is kept, whether or not it had reached the server yet: the new tab has it and syncs it. So after typing, wait a moment before you switch tabs. The web app syncs **only while a tab is open**. *(Amended 2026-12-07, M2-S9: E01 and E02 kept every edit saved before the switch, uploaded and not uploaded; N01 and N02 are the negative controls; H01 lost 5 of 5 edits typed 74 to 181 ms before the close. Upstream candidate U26. Amended 2026-12-08, M2-S9-r1 and FU-S9-2: CI's H01 runs lost edits typed 67 ms (x64) and 39 ms (arm64) before the click, 7 of 7 in all; the boundary is not located, and the save delay is a code reading.)*
  - **Why (upstream at v3.7.21):** the editor saves the body through a 100 ms debounce and then a 500 ms save queue (`upstream:packages/app-mobile/components/screens/Note/Note.tsx:828-831`, `:859-870`). The queue is flushed only in `componentWillUnmount` (`:754-760`), which a document unload doesn't run. The "close all other tabs" button makes the service worker navigate the other tab to `closed.html` straight away (`upstream:packages/app-mobile/web/serviceWorker.ts:70-75`), and nothing in the page listens for `pagehide`, `beforeunload` or `visibilitychange`. Closing the tab yourself, or reloading it, within that delay is the same unload and very likely loses the text the same way; only the hand-over is tested.
  - **Not mitigated by us.** The save timers live inside upstream's note screen and worker; a fix needs upstream code (U26). Reuse, never fork.
- **L4.** **Browser storage holds plaintext.** The browser's OPFS holds your decrypted notes, your sync password and the E2EE password state. Protect devices accordingly. "Clear site data" logs you out and deletes them.
- **L5.** **Web database upgrades are one-way.** Rolling back to an older web bundle requires clearing site data and re-syncing (runbook: `deploy/web/README.md`, "Rolling back the web app"). The re-synced browser is a fresh profile, so each recovery adds one or more further copies of upstream's welcome notebook to your account (L14); delete the extras afterwards. *(Amended 2026-11-23, M2-S5 F5/RU-8.)*
- **L6.** **Headless search lag.** Search sees notes created through REST/MCP only after the next headless sync cycle. The CLI doesn't index in command mode; a cycle follows writes within ~30 s.
- **L7.** **The headless API pauses during each sync cycle** (default every 5 min, plus ~30 s after AI writes). Requests wait rather than fail. Measured outage: ~16–19 s per cycle on the Pi (S3), i.e. ~5–6 % of the time at the default interval.
- **L8.** **No plugins in headless.** The headless CLI runs no plugins, OCR, semantic search, or revision creation. Revisions made on your devices are listed but can't be restored through MCP.
- **L9.** **Published-note links** created in the web app redirect to your server's public URL. They only work where that URL is reachable. **On an E2EE account, publishing a note stores that note unencrypted on your server**, readable by anyone with the link, exactly as when you publish from desktop or mobile; upstream's publish dialog warns about it, and unpublishing does not remove copies others made. *(E2EE sentence added 2026-12-06, M2-S8 Q1; proven by M2-AC14-E01: the server copy goes from `encryption_applied: 1` to `0`, with `is_shared: 1`.)*
- **L10.** **Only self-hosted Joplin Server** is supported as the sync target of this deployment. Other upstream targets would need their own CORS proxies and are out of scope. Joplin Cloud is not supported.
- **L11.** **Browser support:**
  - Chromium-family browsers are the reference.
  - Safari (no COEP `credentialless`) runs in `require-corp` mode, where external images without CORP headers don't load.
  - **Firefox: not reliable in our tests; use a Chromium-family browser or Safari.** On **Linux arm64** (the Pi and our arm64 CI runner), Playwright's Firefox 151 has failed our smoke test (load, sync, open a note) in every run: the app's database writes in browser storage fail, and the app doesn't reliably finish starting. On **Linux x64**, the same Firefox passed the smoke test twice (CI runs 47067901271 and 47513283579) and failed it once (CI run 47693369621: both attempts, with the same database-write errors at startup as on arm64). So on x64 it sometimes starts and sometimes doesn't. Upstream says Firefox works but starts slowly. We haven't checked a regular (stock) Firefox on either architecture yet; both checks are in the manual checklist. Our CI runs the Firefox smoke test on both runners in every run and records each result separately (ADR-0007 A6; upstream issue U24). *(Added 2026-12-01, M2-S7; accepted by the user the same day, O9. It replaces "Firefox is smoke-tested only". Scoped to Linux arm64 on 2026-12-05 after the x64 pass, M2-S7 RU-17; widened on 2026-12-06 after the x64 failure in run 47693369621, M2-S7 planner record.)*
  - A secure context (HTTPS, or `127.0.0.1` locally) is required.
- **L12.** **MCP restrictions:** remote images and links in AI-written bodies are refused by default, tag deletion and permanent deletes are off by default, and revision restore is unsupported.
- **L13.** **Upstream MCP is beta.** Its tools can change between patch releases. Snapshot tests make this visible, and the REST fallback keeps tool names stable.
- **L14.** **The first web login adds upstream's welcome notebook** ("0. About the web app" … "5. Joplin Privacy Policy") to your account (S4). Delete it if you don't want it. Upstream gives no option to skip it. **It happens again on every fresh browser profile**: a new browser, "clear site data", or a rollback recovery (L5). Each time, one or more copies are added; the count varies (one and two were observed after the same recovery in M2-S5, RU-8). The cause of the extra copies is not known. One unproven reading is a page reload (`upstream:packages/app-mobile/web/serviceWorker.ts:281-286`) landing between the save of the welcome items and the save of the setting that records them (`upstream:packages/lib/WelcomeUtils.ts`, called from `upstream:packages/app-mobile/utils/buildStartupTasks.ts:485-486`); it fits M2-S5's observations, but 10 first logins on the Pi each had one app start and one copy, with the reload about 12 s before the start (M2-S10 H01, `0c9f936`). To remove them, delete each "Welcome!" notebook and empty the trash (this permanently deletes everything else in the trash too; otherwise the trash deletes them after 90 days). The removal reaches the server and your other devices with the next sync, because upstream's Empty trash returns before the delete is done; the pictures inside the welcome notes stay in the account for now (upstream's code suggests its background clean-up of unused attachments removes them later, which is untested) (M2-S10 Findings 1 and 2). On an E2EE account these notes also block the first sync until the master password is entered (L18).
- **L15.** **The web app checks connectivity against `https://joplinapp.org/connection_check/`.** It's an upstream behaviour (S4). Under cross-origin isolation the request fails harmlessly, but the attempt is visible to your network and possibly to joplinapp.org.
- **L16.** **Attachment size through Cloudflare.** Cloudflare's Free and Pro plans accept request bodies up to 100 MB (Business 200 MB). With E2EE, an attachment grows ≈ 1.34× when encrypted, so the **web app** can upload attachments up to ≈ 74 MB on Free/Pro. Larger ones show as "cannot sync" in the web app's sync status, and the rest of the sync continues. Desktop and mobile sync directly with your server and are unaffected; so is the headless service. **Note bodies grow more than attachments:** E2EE encrypts a note as UTF-16LE text and then base64 (`StringV1`, `upstream:packages/lib/services/e2ee/EncryptionService.ts:508-516`), which is ≈ 2.7× for ASCII text. So on Free/Pro, a note body of about 37 MB or more cannot sync from the web app (from the code, not measured). *(Note bodies added 2026-11-13, M2-S3 plan.)*
- **L17.** **Cloudflare sees your plaintext web traffic.** Cloudflare terminates TLS for the tunnel, so it can see the web login (your Joplin Server password), session ids, the MCP bearer token and the **decrypted notes that MCP returns**. Note content in sync stays end-to-end encrypted. If that's not acceptable for MCP, keep `MCP_PUBLIC=false` and use MCP only on the host, or use your own reverse proxy instead of the tunnel. *(2026-10-04: the user accepts this for their own deployment and publishes MCP through the tunnel behind Cloudflare Access plus the bearer token; the default stays `MCP_PUBLIC=false`. See §14, Q7.)*
- **L18.** **On the first web login to an E2EE account, the web app syncs nothing in either direction until you enter the master password.** Its first sync uploads the welcome notes it has just created (L14) before it downloads anything. It can't encrypt them without the master key (`Master key is not loaded`), and that error aborts the whole sync, so the download step never runs. The app still shows the decryption banner, because it reads the master keys from `info.json` first. Enter the master password right after logging in; the deploy guide says so (`deploy/web/README.md`, "First login"). This is upstream behaviour at v3.7.21 (`upstream:packages/lib/Synchronizer.ts:415` runs `update_remote` before `delta`; `upstream:packages/lib/services/e2ee/EncryptionService.ts:228` throws `masterKeyNotLoaded`, which `isCannotSyncError` (`Synchronizer.ts:66`) doesn't skip, so it reaches the outer `catch` at `:1205`). It's a candidate upstream issue the user may file (U13). Found in M2-S1 (F5, D1): [`docs/test-plans/M2-S1.md`](../test-plans/M2-S1.md), asserted by M2-AC2. *(Added 2026-10-21.)*
- **L19.** **Very large attachments in the web app.**
  - **Attaching:** the web app refuses a file of 200 MiB or more (`upstream:packages/app-mobile/components/screens/Note/Note.tsx:1018`). The server's per-upload cap and Cloudflare can be lower (ADR-0002 rule 5, L16).
  - **Downloading, without E2EE:** like the phone apps, the web app doesn't download an attachment of 100 MB (decimal) or more, and shows it as "cannot sync". The web build runs as `AppType.Mobile` (`upstream:packages/app-mobile/utils/buildStartupTasks.ts:178`), and `Synchronizer.maxResourceSize()` is 100 000 000 B for that type (`upstream:packages/lib/Synchronizer.ts:172-175`).
  - **Downloading, with E2EE (your case): the limit almost certainly never applies.** The check reads `size` from the server copy (`Synchronizer.ts:1077`). An encrypted server copy keeps only ids, timestamps and the cipher text (`upstream:packages/lib/models/BaseItem.ts:558-571`, `keepKeys`), so `size` is missing and the comparison is false. The web app then downloads the attachment whatever its size, although upstream's message for this limit warns that the mobile app "would crash" beyond it. Items that upstream leaves unencrypted on an E2EE account keep their `size`, so the limit still applies to them. These are published items, and items in a share that has no key of its own (`upstream:packages/lib/models/utils/itemCanBeEncrypted.ts`).
  - **Evidence:** this is from reading the code at v3.7.21, and no test covers it yet. M2-AC7a proves only that the web app uploads a 100 MiB attachment and that headless reads it back. It doesn't download it into a second web profile. QA's F1 in [`docs/test-plans/M2-S3.md`](../test-plans/M2-S3.md) stated the limit without the E2EE exception. *(Added 2026-11-13.)*
- **L20.** **Rarely, a web UI edit is silently lost: the app shows it, but it is never stored and never syncs.** The web app's own browser database (SQLite in OPFS) sometimes fails a single statement. What that means for you depends on where it fails:
  - **In the app's log database:** a log line is lost. Nothing else happens.
  - **While the app starts:** the app doesn't open (`Startup failure during task: buildStartupTasks/openDatabase`). A reload fixes it.
  - **Inside a multi-statement write, such as a settings save (`Could not save settings` in the browser console), while one of your edits is being saved:** the failed write is rolled back, and your edit is rolled back with it. The screen keeps showing the edited text, because it renders from memory. This needs both events at once. It has happened once in our runs (occurrence 2, a note-title edit, `docs/test-plans/DNS-1.md` "The finding"), and fault injection reproduces it every time. A failed read changes no stored data.

  If an edit is missing on your other devices, re-open the note in the web app and check it there. The headless Data API, MCP and the Joplin Server are unaffected: they don't use the browser database. Investigation: [`docs/worklog/WEB-SQLITE-1.md`](../worklog/WEB-SQLITE-1.md). *(Added 2026-11-11; user decision 2026-10-25. Amended 2026-11-13: the single-browser rate, the user-facing effects and the test-run policy. Amended 2026-12-06: it occurs on x64 too, FLAKE-1 F-c. Amended 2026-12-07: FLAKE-2's F2-a and F2-b, and the first Chromium occurrence after an `OPFS syncer` error line, FU-F2-2. Amended 2026-12-08: M2-S9's two occurrences, FU-S9-3; and SEARCH-1's occurrence, M2-AC38. Amended 2026-12-16, M2 close-out: the CI rates on both runners are measured, and the user's milestone decision O13 extends the HARD STOP to x64 and counts every run.)*
  - **Proven mechanism, upstream at v3.7.21: two defects.**
    - `upstream:packages/lib/database.ts:210-235` (`transactionExecBatch`) takes the batch mutex only for batches of two or more queries. Single-query saves, such as a note title `UPDATE` from `BaseModel.save` (`BaseModel.ts:690`), plus `exec`, `selectOne` and `selectAll`, run without it. The web driver has one connection (`upstream:packages/app-mobile/utils/database-driver-react-native.web.ts:19-31`), so those statements run inside another caller's open `BEGIN … COMMIT`. The batch's `ROLLBACK` then undoes them too.
    - `tryCall` (`database.ts:159-160`) retries only on `error.code` `SQLITE_IOERR` or `SQLITE_BUSY`. The web driver's errors carry no `code` (`database-driver-react-native.web.ts:42`), so a transient failure is never retried on web.
    - The loss is reproduced deterministically by injecting a failing statement into a settings batch (worklog §4).
  - **Unproven trigger:** sqlite-wasm's `opfs` VFS returns `sqlite3_step() rc= -1` (the VFS's "no result yet" value, not a SQLite code) or `rc= 10` (`SQLITE_IOERR`). In Chromium it usually comes with no `OPFS syncer … async error` line; one occurrence so far came 21 ms after such a line (FLAKE-2 F2-a, below). That is an observation about the trigger, not a qualifying condition, and it bears on the open root-cause question below. Everything below was measured on the Pi (arm64), except the two CI bullets:
    - **Several browsers starting the app at once:** about 1.3 % of startups (3 in about 230; the SE's reproduction, worklog §3).
    - **One browser, bare startup, no stack running:** 0 in 170 (worklog §3).
    - **One browser, an E2E-like flow (sync and E2EE decrypt into OPFS, then edits), with the stack's containers up:** 2 of 76 starts (2.6 %, 95 % Wilson interval 0.7 % to 9.1 %), or 3 of 79 counting the pilot runs. The one fatal occurrence was a pilot run: `rc 10` on a startup `ALTER TABLE` migration, then the `openDatabase` startup failure. The other two were `INSERT INTO logs` in the log database, and the app carried on. A busy stack (the headless service restarted back to back) and an idle one hit it at the same rate, 1 of 46 against 1 of 30 (worklog §11, `b6b9916`).
    - **M2-S3's local E2E runs, one browser, the stack up (occurrences 4 to 6):** `rc -1` on a read (`SELECT` of the shared folders), `rc -1` on a startup `COMMIT` followed by the `openDatabase` startup failure, and `rc 10` on a read (`SELECT count(*) FROM resources`). See [`docs/test-plans/M2-S3.md`](../test-plans/M2-S3.md), "L20 occurrences, local runs".
    - **FLAKE-1 (the Pi):** occurrence F-a, `rc 10` on a read (the shared-notes `SELECT`, main database) during M2-AC16-03, a WS-1-only teardown failure; the test body passed. See [`docs/test-plans/FLAKE-1.md`](../test-plans/FLAKE-1.md), F-a.
    - **FLAKE-2 (the Pi, `docs/test-plans/M2-S4.md`, FLAKE-2 planner check):** two occurrences in 24 app starts with Playwright's clock installed before the first navigation (8.3 %, 95 % Wilson interval 2.3 % to 25.8 %, which overlaps the E2E-like baseline above). F2-a: `rc -1` on a main-database read (`SELECT` from `note_resources`, `deleteOrphanResources`) after the first sync, **21 ms after `OPFS syncer: xRead() async error`**, the first Chromium occurrence with such a line (until then it was seen only in Firefox, U24). F2-b: `rc -1` on `INSERT logs` in the log database during the startup `openDatabase`, before login, no startup failure. Both were WS-1-only teardown failures.
    - **M2-S9 (the Pi, [`docs/test-plans/M2-S9.md`](../test-plans/M2-S9.md), QA verify):** two occurrences in about 66 app starts (about 3 %, inside the E2E-like interval above), each in the first tab before the second tab started: H01 run 4, `rc 10` on `INSERT logs` in the log database; the S5 sensitivity run, `rc 10` on `SELECT folders` in the main database, which failed that run's teardown. Neither was in the hand-over.
    - **SEARCH-1 (the Pi, [`docs/test-plans/SEARCH-1.md`](../test-plans/SEARCH-1.md), Results part 3 and the post-campaign check, item 3):** one occurrence in about 100 campaign attempts (4 long-lived browser contexts, one per run, the stack up, E2EE decrypts into OPFS): BULK attempt 10 (N = 30), `rc 10` (`SQLITE_IOERR`) on `SELECT notes` (the notebook's note list) in the main database, startup not failed. It made that attempt invalid (the note was missing from the web note list) and failed the run's teardown (WS-1); the run was not re-run. Attempts are not app starts, so this is not directly comparable with the per-start rates above.
    - **x64 (CI's `ubuntu-26.04` runner): it occurs there too.** Occurrence F-c, e2e run 47067901271, M2-AC15-01: `rc 10` on `INSERT logs` in the log database, `startupFailed: false`, a WS-1-only teardown failure; the test body passed, and the CI retry passed. CI's x64 L20 scan counted it as a qualifying occurrence (FLAKE-1 F-c, M2-S7 Results part 4). **So the defect is not specific to arm64.**
    - **CI rates, both runners (M2 close-out, 61 e2e runs from 2026-11-19 to 2026-12-14; [`docs/test-plans/M2-closeout.md`](../test-plans/M2-closeout.md) §3.1):** 14 occurrences, every one on attempt 1 with the retry passing.
      - **x64: 9, all on `ubuntu-26.04`:** 9 in its 38 runs, 8 of those runs with at least one (21.1 % of runs, Wilson 11.1 % to 36.4 %). Before 26.04, x64 had 0 in 23 runs on `ubuntu-24.04`. Of the 9, 7 were in the log database and 2 were main-database reads (`SELECT notes`, `SELECT resources`), plus 1 main-database write that impaired startup: `INSERT notes` in M2-AC26-02, e2e 49251693767, where the app never reached the sync wizard.
      - **arm64: 5:** 2 in the same 38 runs on `ubuntu-26.04-arm`, and 3 in 23 runs on `ubuntu-24.04-arm` (`M2-S3.md`'s L20 table, #1, #2, #3, #5 and #10).
      - **At most 2 in one runner's share of a run** (x64, 49009638682); the arm64 most is 1. No run reached a third.
      - On the 26.04 images x64 is the more affected runner: 9 against 2 in the same 38 runs. About 0.33 % of gated Chromium tests on x64 and 0.07 % on arm64.
    - **So far:** it hits both databases, reads and writes, and startup, on arm64 and on x64. It does not need several browsers. No undone edit (shape A) occurred in the rate measurement or in occurrences 4 to 6, F-a, F-c, F2-a or F2-b, nor in the 14 CI occurrences of the M2 close-out; occurrence 2 is the one real case.
    - **The root cause inside the VFS is a hypothesis.** Two candidates remain open: CPU contention inside the browser (its own decrypt and sync work against the OPFS async proxy), or heavier OPFS traffic. Nothing we own selects another VFS (`vfs=opfs` is hard-coded in the bundle), so no deploy-level mitigation exists.
  - **Detection:**
    - **WS-1:** every E2E test fails at teardown on a qualifying SQLite failure in its own browser console, and names it value-free.
    - **WS-3:** after each UI edit, a check that the web app's own OPFS database file holds the new value (`expectStoredLocally`), so a lost save and a lost sync are different failures.
    - **`WSQ-01`** (`tests/e2e/harness/web-sqlite-scope.spec.ts`) asserts today's behaviour with the fault injected, and turns red when upstream fixes the transaction scope.
    - Plan: [`docs/test-plans/M2-S3.md`](../test-plans/M2-S3.md) R1, D-W1 to D-W3. The qualifying conditions of the tie are in [`docs/test-plans/DNS-1.md`](../test-plans/DNS-1.md) §T, as re-scoped by the M2-S3 plan's local rule.
  - **Test-run policy: the L20 tie (user decision 2026-11-13; replaces the arm64-only, M2-S3-only tie of 2026-10-25):**
    - **What qualifies is unchanged:** only `rc= -1` or `rc= 10` lines (not 0 or 1, not the spellfix line), shape A, B or a WS-1-only failure, WS-2's `web-sqlite.json` attached, and nothing else failing in that test.
    - **A qualifying failure is recorded as an L20 occurrence.** The run is **not** re-run to get green, and the failure stays visible (red or flaky) in the report.
    - **HARD STOP only at a third occurrence in one run** (a local run, or one runner's share of a CI run, **arm64 or x64**). At the Pi's measured rate, about 25 app starts per full run give at least two occurrences by chance in about 14 % of runs, and at least three in about 2.6 % (worklog §11.5).
    - **x64 is under the HARD STOP since 2026-12-16 (O13).** Until then CI only counted the x64 occurrences, so that the x64 rate became known; the first counted one was F-c (2026-12-05). At the M2 close-out the x64 rate was measured (above), at most 2 per run, so a third in one share is a real outlier.
    - **Every run counts (O13):** push, branch, dispatched and scheduled (nightly) runs alike, on both runners.
    - **Every occurrence records** which database failed (main or log) and whether startup failed, next to the test, the `rc`, the statement kind and the evidence path.
    - **Duration:** the tie holds until upstream fixes L20 (U14), and is reviewed at each milestone close. It no longer expires at the M2-S3 merge. The M2 close-out review continued it (the user, 2026-12-16, O13).
    - **The tie governs test runs only.** For users, L20 stays a known limitation.
  - **Mitigation and status:**
    - **Upstream issues, filed by the user (U14):** A, the transaction scope, and B, mapping the web driver's errors to `code` so the retry applies. Drafts are in the worklog §6; the links get added here when they are filed. A sqlite-wasm report for the `rc= -1` itself (C) waits for a smaller reproduction without Joplin. Draft C's "two or three browsers loading the app at once" is out of date: use the single-browser figures above (worklog §11).
    - **No local fix:** following "Reuse, never fork", there is no `patches/` file.
- **L21.** **The sync wizard shows upstream's Joplin Cloud logo.** The "Joplin Cloud" option in the web app's sync wizard carries upstream's logo (an inline SVG compiled into the app, `upstream:packages/app-mobile/components/SyncWizard/JoplinCloudIcon.tsx`), which our branding overlay can't replace without patching upstream. It labels the third-party sync option and is not Notestead's branding; Joplin Cloud itself is not supported here (L10). The trademark review before the first public release includes it. Documented by `M2-S6-LOGO-01`. *(Added 2026-11-21; the user's decision Q1 = (a) of 2026-11-20, ADR-0010 Consequences.)*
- **L22.** **After an upgrade, the tab can hang after its automatic reload: it stays "loading", or it stops syncing. Reload the page once.** When an upgrade changes the web app's service worker (`serviceWorker.bundle.js`), upstream's page script reloads the page by itself (console: `Reloading page to make use of updated COOP/COEP Service Worker.`). Sometimes that automatic reload goes wrong, in one of two ways. The advice is the same for both. Shape (a) has been seen on arm64 only so far (CI F-f, the Pi's FLAKE-1 R2 repeat1, the M2-S5 runs); shape (b) on arm64 and x64 (CI):
  - **(a) The reload never happens (the uncommitted race).** No request for the page reaches the server. The page that started the reload, already the new version, keeps running, but it may sync no more (on CI, Synchronise then started nothing). It can also keep its loading indicator. **One manual reload completes it** (proven: RU-13, RU-15; on the Pi in FLAKE-1 it committed in 1336 ms).
  - **(b) The reload happens, and the new page stops before the app starts (C-stall).** The new page reaches the server, registers its worker and fetches its first files, then shows `Loading…` and goes no further. The old page is gone. **One manual reload is expected to complete it.** That is not proven yet: the proof is the first CI run in which `M2-AC16-03` records a `C-stall` and passes (FLAKE-1 R11).

  Shape (a) does not touch the server or what the browser has already stored: after the user reload, `M2-AC16-03`'s data step shows the data intact (RU-13, RU-15, FLAKE-1 R2 repeat1). For shape (b) the same is expected but not yet shown: every (b) attempt so far failed before the data step, and its retry ran in a fresh browser context. The first CI run in which `M2-AC16-03` records a `C-stall` and passes shows it, through the same data step. *(Added 2026-11-23, M2-S5. Amended 2026-12-08, FLAKE-1 R11: shape (b), seen on CI arm64 and x64; shape (a) does not always keep syncing.)*
  - **Cause of (a) (upstream plus Chromium, nothing of ours):** the page script reloads on the registration's `updatefound` event, that is while the new worker is still installing (`upstream:packages/app-mobile/web/serviceWorker.ts:275-279`), and the new worker calls `skipWaiting()` on install and `clients.claim()` on activate (`serviceWorker.ts:43-44`). The reload therefore races the activation. When the old worker is replaced while the reload navigation is in flight, Chromium drops that navigation. Our headers were the same in hanging and committing reloads.
  - **Cause of (b): not known** (FU-F1-6 characterises it from the first CI `sw-stall.json`). Working hypothesis: the new page's fetches wait on the new worker version's activation, which waits on the old version. It is upstream's self-reload and worker; nothing of ours is in the path as far as the evidence goes.
  - **Signature of (a)** (the classifier in `M2-AC16-03` and `H-SWU-01` requires all four parts; anything else fails the test): (i) a main-frame `frameRequestedNavigation` with reason `reload` after upstream's reload line; (ii) after it, the old worker version `redundant` and the new one `activating` or `activated`; (iii) no main-frame `frameNavigated` for 60 s after (i); (iv) no `GET /` in the web container's log after the line. In every committed reload, the old version instead answers the navigation and `GET /` arrives about 30 ms later.
  - **Signature of (b).** *What the test checks* (FL1-U09, `newDocumentStart`, console order only): an updated-worker line, a later `COOP/COEP Service Worker registered` line, and no `Starting application` after it; the watch times the 60 s on its own clock, from the first probe that saw it pending. *What the access logs showed* (F-b, F-e, F-g): the reload's navigation `GET /` after upstream's reload line and the new page's first files. The watch records these in `sw-stall.json`, but no test checks them.
  - **Measured rate of (a) on the Pi (arm64, Chromium), which varies between runs:** `H-SWU-01` (six worker-changing switches per run) hung 2 of 6 with Playwright's worker instrumentation on and 4 of 6 with it off (WO-10); 1 of 5 in WO-11's first run, where `M2-AC16-03` also hung; 0 of 7 self-reloads in the signed-off run (WO-11R). The WO-8 full regression's `M2-AC16-03` hang has the same signature. Because it happens with the instrumentation off, it is not a test artefact. Other browsers are not measured.
  - **Counts in FLAKE-1** (`M2-AC16-03` attempt-1 failures, up to `main` e2e 47911660958): CI, **(b) 3** (arm64 2: F-b, F-e; x64 1: F-g) and **(a) 1** (arm64: F-f); the Pi, (a) 1 (R2 repeat1, handled by the user reload) and (b) 0. F-b and F-e were first read as (a); their access logs show the committed reload (FLAKE-1, F-g classification).
  - **Detection:** `H-SWU-01` records the count of committed (C) and raced (R) switches per run (`sw-switches`); `M2-AC16-03` accepts (R) only with the full signature followed by one committed user reload (RU-13, RU-15). For (b), `M2-AC16-03`'s watch (FL1-U09) attaches `sw-stall.json`, records `C-stall`, and applies the user reload once; that reload must commit and the app must start, and a second stall fails. A change in the rate, or either shape disappearing after an upstream fix, shows up in those counts at the L22 review.
  - **Remedy upstream:** U21 (draft in §10.1) removes the race in (a). Whether it also prevents (b) depends on (b)'s cause (FU-F1-6). Evidence: [`docs/test-plans/M2-S5.md`](../test-plans/M2-S5.md), WO-10 diagnosis, RU-12 to RU-16; [`docs/test-plans/FLAKE-1.md`](../test-plans/FLAKE-1.md), F-f, F-g and R11.
- **L23. On podman 4.x hosts (aardvark-dns 1.4.0: Ubuntu 24.04's and Debian 12's distribution podman, and Raspberry Pi OS based on Debian 12), a request through the web proxy sometimes fails with a 502 after 10 s.** On those versions, podman's DNS service sometimes stops answering one container for 5 to 75 s, which we measured on Ubuntu 24.04 (DNS-2). It affects every container name that a container resolves: the web proxy's `JOPLIN_SERVER_URL` when it names a container, the headless service's `web`, and `cloudflared`'s `web`. A failed request reaches nothing, so nothing is applied twice or lost. The web app and the headless service try again on their next sync, and a login that fails can be retried. **Use podman 5.4 or newer (aardvark-dns 1.14 or newer, for example Debian 13 or Ubuntu 26.04), or Docker.** On an older podman, an IP address in `JOPLIN_SERVER_URL` removes the proxy's own lookup, but the other two names remain. We did not see this on podman 5.4.2, and we have not tested Debian 12. *(Added 2026-11-29, DNS-2; ADR-0012, accepted by the user. The deploy guide states it, M5-AC15.)*
- **L24. An external image without a CORP header may not show when you open the app. Reload the page once.** The web app's service worker (upstream's) chooses the page's cross-origin policy itself. When the worker has just started, which happens on the first visit after installing it and usually when you open the app in a new tab after a while, it uses the strict policy (`require-corp`). Under that policy, images from other sites show only if they send `Cross-Origin-Resource-Policy: cross-origin`. A reload while the worker is running uses the relaxed policy (`credentialless`), and the images show. The link in your note is never changed, and nothing is lost. For the same reason, `COEP=require-corp` is enforced only until the service worker takes over. Images attached to notes (resources) are not affected. *(Added 2026-12-01, M2-S7; accepted by the user the same day, O8. ADR-0001 amendment 2026-12-01; upstream proposal U23, a draft the user files.)*
- **L25. Right after you open the app for the first time in a browser, it may not open offline until you have opened it once more online.** Rarely, on a first visit, the page itself isn't saved for offline use, although everything else is. If you then go offline and reload, the browser shows its own "no connection" page instead of the app. Nothing is lost: your notes are in the browser's database, and they sync as usual. **Open or reload the app once while online,** and offline use works from then on. A "first visit" here is any fresh browser profile: a new browser, "clear site data", or the rollback recovery (§7, L5). *(Added 2026-12-06, FLAKE-1 R3, by the architect; **accepted by the user on 2026-12-07** (O10). ADR-0001 amendment 2026-12-06; upstream candidate U25, a draft the user files. Amended 2026-12-07: H-d proven, and seen on x64.)*
  - **What happens (observed in two CI runs, one per runner):** upstream's service worker saves the page (`/`) for offline use only when it serves the page's navigation itself (`upstream:packages/app-mobile/web/serviceWorker.ts:145-164`, `:166-178`). On a first visit the page script registers the worker and reloads the page (`:272-286`), so that the worker serves the reload. In the failing visit, the reloaded document came from the network, and the page's own files were served by the worker 15 to 35 ms later. The worker had taken over the page between the two, through `clients.claim()` in its `activate` handler (`:44`). So the page was controlled, but no navigation went through the worker, and `/` was never cached. Offline, the worker answers a navigation to `/` from the cache only (`:190-193`), and there is nothing there.
  - **Why (H-d, proven 2026-12-07):** when the reloaded page's script ran, the new worker was installed but not yet `active`. The "registered but not controlling" reload (`:281-286`) checks `registration.active`, so it didn't fire. The worker then activated and claimed the page. Nothing reloads the page after that. The proof is the first occurrence that M2-AC15-01's `first-visit` diagnostic classified: x64 (`ubuntu-26.04`), e2e run 47813167089, attempt 1, outcome **`first-visit-claim`**. Both main-frame documents came from the network, the page was controlled, `/` was not in `v1`, and the worker version activated 21 ms **after** the last navigation started, which is the order the F-d trace couldn't show. `/environment.js` was missing from `v1` too, which fits: the worker took the page after the first sub-resource requests as well. **It is not arm64-specific**; a slower worker install (arm64) may still make it likelier. Record: [`docs/test-plans/FLAKE-1.md`](../test-plans/FLAKE-1.md), "main e2e 47813167089".
  - **Evidence:** CI `ubuntu-26.04-arm`, e2e run 47020085200, M2-AC15-01 attempt 1 (FLAKE-1 F-d): main-frame documents `N N` (both from the network), page controlled, `/` absent from Cache Storage `v1` for 60 s. In every passing visit we have looked at, the last document was served by the worker (`N W`, or `N N W` when the page reloaded twice): F-c on CI x64, and 60 of 60 fresh first visits on the Pi in two characterisation runs of 30 (FL1-C01; `/` cached in all 60, an upper bound of about 5 % for the Pi's rate). Occurrence 2 is the classified x64 one above (e2e 47813167089; the retry passed). The CI rates are unknown: one known occurrence on each runner. Details: [`docs/test-plans/FLAKE-1.md`](../test-plans/FLAKE-1.md), F-d, WO-F2 and WO-F3.
  - **Scope:** Chromium (the only browser measured). An existing profile isn't affected: `/` is already cached from an earlier online load, and every later online load through the worker refreshes it. After an upgrade, the profile keeps its cached `/` (L22 is the upgrade-time limitation).
  - **Not mitigated by us.** The cache and the reload logic are inside upstream's worker and page script, and the cost is one online reload on a fresh profile. That doesn't meet "unavoidable", which a `patches/` entry requires (ADR-0001 amendment 2026-12-06).
  - **Test-run policy: the L25 tie (in force since 2026-12-06; accepted by the user with O10 on 2026-12-07).** It is modelled on the L20 tie:
    - **What qualifies:** an M2-AC15-01 failure at its cache-fill poll whose message and `first-visit` annotation carry the outcome **`first-visit-claim`** (FL1-U02's full signature: the last main-frame document network-served, the worker activated after that navigation started, the page controlled, `/` not in `v1`), with nothing else failing in that test, except a qualifying L20 failure, which is counted separately under L20. The outcomes `worker-served` and `other`, or a failure anywhere else in the test, are **ordinary failures**, not L25.
    - **A qualifying failure is recorded as an L25 occurrence** (run, runner, attempt, the annotation's parts), and stays visible as red or flaky. It is **never re-run to get green**, and no extra online reload, longer poll or dropped path is added to the test to avoid it.
    - **The first classified occurrence proves H-d** (done: occurrence 2, x64, e2e run 47813167089; "Why" above). The CI arm64 occurrence F-d (47020085200) is counted as occurrence 1, unclassified, because the diagnostic didn't exist yet.
    - **A Pi occurrence** (0 of 60 so far) is counted like any other and reported to the architect at once: it is the first local reproduction, and its trace is kept.
    - **HARD STOP:** M2-AC15-01 failing `first-visit-claim` on **both attempts on one runner** in one CI run, or a **second Pi occurrence** before the next milestone review. Either means the rate is much higher than we think. The orchestrator escalates, and the architect re-decides whether a product mitigation is warranted.
    - **Review:** at each milestone close, with the count per runner. If occurrences exceed about 1 in 10 of M2-AC15-01's first attempts on any runner over the window, the architect reopens the mitigation question.
    - **Duration:** until a pin bump brings upstream's fix (U25). The architect then retires the tie at that bump's review, after FL1-C01 on the new pin shows `/` cached on every visit.
    - **The tie governs test runs only.** For users, L25 stays a known limitation.

- **L26. A note that arrives by sync can be missing from the web app's search until something changes. Edit, create or delete any note or notebook, wait about 10 s, then type the search again.** The note itself is fine: it is in the note list, it opens, it is decrypted, and REST and MCP find it. Only the web app's search index misses it. *(Added 2026-12-08, SEARCH-1 M2-AC38, by the architect, from QA's finding in [`docs/test-plans/SEARCH-1.md`](../test-plans/SEARCH-1.md), "Finding (M2-AC37)". Upstream candidate U27, a draft the user files. **Decided by the user on 2026-12-12 (O11):** a documented limitation, no patch, and the L26 test-run tie below.)*
  - **What you see:** you search for a word of a note that has just synced in. The search lists nothing, or lists the other notes but not that one, and it stays that way: the search screen doesn't refresh by itself when the index catches up, so the same query keeps showing the old result (`upstream:packages/app-mobile/components/screens/SearchScreen/SearchResults.tsx:29-65`, re-run only when the query text changes).
  - **When it happens:** the app updates its search index in runs, 10 s after a note or notebook changes. If a synced note is downloaded and decrypted *while a run is in progress* and its decryption finishes before that run ends, the run doesn't index it, and the app's request for another run is dropped because a run is still in progress (`upstream:packages/lib/services/search/SearchEngine.ts:180-190`). Nothing requests a run again until the next note or notebook change, or the next app start. Nothing is lost: the change waits in the change log, and the next run indexes it.
  - **Workaround:** make any change to a note or notebook (to that note or to any other: a new notebook will do), wait about 10 s, then clear the search field and type the query again. Reopening the app should also work (it starts a run at startup, `upstream:packages/app-mobile/utils/buildStartupTasks.ts:436-440`), but that is read from the code, not tested.
  - **Measured (Pi, arm64, Chromium, E2EE account, upstream web bundle `v3.7.21`; SEARCH-1 Results part 3):**
    - **With the timing forced** (the note's download held so that it lands near the start of a run): **8 of 25** notes were missed (32 %, 95 % Wilson interval 17.2 % to 51.6 %). The deciding condition is where the decryption ends: it ended inside the run in all 8 misses (8 of 8, interval 67.6 % to 100 %), and after the run in all 17 notes that were indexed. All 8 were healed by one new notebook plus one retyped query.
    - **Negative controls:** the same download released after the run ended (NEG), and a small sync of 3 notes decrypted long before a run (BULKCTL): **0 of 50** missed (interval 0 % to 7.1 %).
    - **A sync of 20 to 30 notes at once** (BULK): 0 of 24 missed (interval 0 % to 13.8 %). Every one overlapped a run, but the burst's decryption finished 3.7 to 5.4 s before that run ended, so the same run indexed them. This doesn't show that large syncs are safe; it shows that the window is at the very end of a run.
    - **In Node, against upstream's own code** (the CLI's `@joplin/lib` 3.7.1, whose search code matches `v3.7.21`): the dropped request is traced deterministically, with E2EE and **also without E2EE** (a plain note saved by the sync), and on both CI runners, arm64 and x64 (M2-AC36, S1-36-I01 and I04; CI run 48027924330).
    - **In CI:** M2-AC6 failed this way three times before the AC35 timeline existed (e2e 46052023688 arm64, 46481747200 x64, 47704875993 arm64); their consoles fit L26, and they are SEARCH-1's evidence, not occurrences under the tie. **L26 occurrence 1** is the first CI failure with a timeline, and it came without any forcing: e2e 48082814196 (scheduled, `main` at `8a6075a`, 2026-12-08), `ubuntu-26.04-arm`, attempt 1. M2-AC6 timed out after 180 s at the search poll; the verdict was `overlap` (the decryption started 121 ms into the index run and ended 126 ms before the run ended, and no later run started); nothing else failed and the L20 scan was 0; the retry passed with `no-overlap`. QA classified it under the tie by the FLAKE-1/L25 precedent ([`docs/test-plans/M2-S3.md`](../test-plans/M2-S3.md), "L26 occurrences"; [`docs/test-plans/SEARCH-1.md`](../test-plans/SEARCH-1.md), "Results part 4"). *(Added 2026-12-12 by the architect.)*
    - **Rate so far (first attempts of M2-AC6, 6 e2e runs on `main`, 48027924330 to 48861242551):** `ubuntu-26.04-arm` **1 in 6** (Wilson 95 % 3.0 to 56.4 %); `ubuntu-26.04` (x64) **0 in 6** (0 to 39.0 %). No `no-overlap` or `undetermined` failure, so A2 has not been triggered. The arm64 point estimate (17 %) is above the review line of about 1 in 10, but 6 attempts are too few for the line to mean anything (the interval spans it on both sides). Decision (a) is therefore **not reopened now**; the first milestone-close review reads this count as the tie prescribes.
  - **What is inferred, not traced:** in the browser, two steps are read from upstream's code together with the console: that the decrypted note's change was written after the run's last read of the change log (the console shows only `Inserted: 0`), and that its request for a new run was dropped (the console shows a sync request right after the decryption, from the same handler, and no index run after it). The dropped request itself is traced only in Node.
  - **What is not known:**
    - **How often you will meet it.** 32 % is a rate under forced timing, not a real-world rate. Unforced, it needs a synced note's decryption to finish in the last moments of a search-index run, a run that some change started about 10 s earlier. M2-AC6's timeline tally in CI (AC35) is the only ongoing measure. Its first unforced reading is 1 in 6 first attempts on arm64 and 0 in 6 on x64 (the rate line above).
    - **x64 in a browser** (the browser campaign ran on arm64 only; one x64 CI failure fits by its console), **without E2EE in a browser** (Node only), and **whether large syncs can hit it** (not forced).
  - **Which apps, by reading `v3.7.21` only (none of these was tested):** the same request is made the same way by the **mobile apps** (the same `root.tsx` middleware, `upstream:packages/app-mobile/root.tsx:163-166`), and by **desktop** and the **CLI's interactive mode** (`upstream:packages/lib/BaseApplication.ts:490-494`, GUI only). So it is an upstream defect, not one of ours. **Our headless service** is not affected by this mechanism: in server mode that middleware call doesn't run (`hasGui()` is false), and it indexes only when it starts after a sync (`BaseApplication.ts:935`), which L6 already describes.
  - **Not mitigated by us (decided 2026-12-12, O11).** The request and the index are inside upstream's search engine; a fix is a few lines there (U27), and it belongs upstream, where it covers every app. We carry no `patches/` entry (M2-AC39 does not apply). The user files U27 (optionally with a small PR). Revisit if the review below trips or if U27 stalls past the next minor bump.
  - **Test-run policy: the L26 tie (accepted by the user with O11 on 2026-12-12).** Modelled on the L20 and L25 ties; the full text is in M2.md, SEARCH-1, "M2-AC38 decision brief", (b). QA writes it into the test plan's M2-AC6 rule (that wording is QA's); M2-AC6's wording, timeout and flow do not change.
    - **What qualifies:** an M2-AC6 failure at its search poll whose `search-index-timeline.json` verdict is **`overlap`**, with nothing else failing in that test (a qualifying L20 failure is counted separately under L20). It is recorded as an L26 occurrence (run, runner, attempt, the timeline's decryption and run times), stays visible as red or flaky, and is **never re-run to get green**.
    - **What refutes (A2):** a failure with `no-overlap`, `undetermined` or no timeline is an **ordinary failure**. A `no-overlap` failure also refutes L26's explanation for that occurrence: the planner reports it and the architect reopens L26. A pass with `overlap` is counted, never used either way.
    - **Review:** at each milestone close, with the count per runner. If occurrences exceed about 1 in 10 of M2-AC6's first attempts on any runner, the architect reopens decision (a) (documentation only versus a patch).
    - **Duration:** until the pin bump that brings U27's fix. S1-36-I01 then fails loudly (sensitivity S-36a), and the architect retires L26 and the tie at that bump's review.
    - **The tie governs test runs only.** For users, L26 stays a known limitation.

- **L27. A long note with non-ASCII text written through a Joplin Data API can be stored with a few characters replaced by `�`.** This applies to the headless service's Data API (the `joplin` CLI) and to desktop Joplin's, which is the same upstream code. Typing in the web app or any Joplin app is not affected. *(Added 2026-12-12 by the architect, from QA's Finding F1 in [`docs/test-plans/M2-S11.md`](../test-plans/M2-S11.md); spike [S7](../spikes/S7-data-api-utf8-bodies.md). Upstream candidate U28, a draft the user files. **Decided by the user on 2026-12-12 (O12, §14.3):** Notestead's clients and its gateway send ASCII-only JSON request bodies ([ADR-0013](../adr/0013-ascii-only-json-request-bodies-to-the-data-api.md), Accepted); the user files U28, optionally with the one-line fix; no `patches/` entry.)*
  - **What you see:** a note created or updated through the Data API with a large body (tens of KiB and more) containing accented, Greek, Cyrillic, CJK, emoji or other non-ASCII text comes back with some characters replaced by `�` (U+FFFD), for example `Δέλτα` → `��έλτα`. A 1 MiB body lost 2 to 35 characters per write in our measurements; which characters varies. Nothing reports an error. The changed text is then synced to every device like any other edit.
  - **Why:** upstream's Data API server joins the request body chunk by chunk, converting each chunk to text on its own (`upstream:packages/lib/ClipperServer.ts:266-267` at `v3.7.21`; unchanged on `dev` on 2026-12-12). A character whose UTF-8 bytes are split between two chunks is decoded as replacement characters. Small bodies arrive in one chunk and are safe. It affects `POST` and `PUT` on every route, and upstream's own `/mcp` tools (`create_note`, `update_note`). It doesn't affect `multipart/form-data` uploads (`POST /resources`).
  - **Who is affected, by path:**
    - **Notestead's own MCP server and tools (M4, not built yet):** protected (ADR-0013, decided with O12). They send every body as pure-ASCII JSON (non-ASCII written as `\uXXXX`), which can't be split mid-character and is stored exactly (ADR-0013; S7: 52 of 52 intact against 0 of 52 raw). This also covers the MCP server's stdio mode against desktop Joplin.
    - **Third-party tools through Notestead's opt-in Data API gateway (M3-S6, not built yet):** protected the same way (ADR-0013, M3-AC17); the gateway re-encodes their bodies the same way before they reach the CLI.
    - **With the gateway off,** nothing outside the headless container can reach its Data API at all (ADR-0008).
    - **Other tools that write to desktop Joplin's Data API directly** (scripts, plugins' external clients, possibly the Web Clipper with large non-ASCII pages, which we did not test) are affected upstream, independently of Notestead.
  - **Workaround for your own scripts:** send the JSON body with every non-ASCII character escaped as `\uXXXX` (for example Python's `json.dumps(…, ensure_ascii=True)`, the default), or send the note as `multipart/form-data` with the JSON in a `props` field.
  - **Ends when** a pin bump brings U28's fix. The raw half of M2-AC40 (the upstream canary) then fails loudly, and the architect retires L27 and drops that half at that bump's review. Our encoder stays (ADR-0013, point 6).

## 10. Upstream-first ledger
Each shim we carry has an upstream change that would remove it. Filing uses the user's GitHub account (Q11, approved at gate 1; U2 and U5 go privately through Joplin's security policy):

| # | Proposal | Removes |
|---|---|---|
| U1 | Joplin Server: `CORS_ALLOWED_ORIGINS` env | the proxy requirement for users who prefer direct access |
| U2 | Joplin Server: trust `X-Real-IP`/`X-Forwarded-For` only from configured proxies | the limiter-bypass risk for every proxied server (S2 R3) |
| U3 | CLI: honour `sync.interval` + decryption worker + search indexing while `server start` runs (or a `--sync-interval` flag) | stop-the-world outage (L6, L7) |
| U4 | CLI/lib: `api.bindHost`; accept the token in an `Authorization` header; redact `token=` in the `ClipperServer` request log | token-in-URL risks, log redaction shim |
| U5 | lib: restrict `POST /notes` media download protocols (no `file:` for API callers by default) | the file:// guard (ADR-0008) |
| U6 | MCP: tools for `todo_due`/alarms, notebook/tag rename/move/delete, attachments, trash restore, sync | most REST gap tools (ADR-0004) |
| U7 | app-mobile web: runtime config hook (prefilled server URL, branding) and a non-`localhost` dev-mode switch | the `environment.js` overlay |
| U8 | Web: alarm notifications through the Notifications API/service worker | L1 |
| U9 | Build: a supported standalone `yarn web` path, or the web bundle published as a release asset | our x64 bundle build (ADR-0001) |
| U10 | REST: an endpoint that reconstructs a note at a given revision | L8 revision restore |
| U11 | CLI bug: `joplin e2ee enable --password` doesn't persist the master key in command mode (3.7.1; S3) | the `batch` workaround in the test fixture |
| U12 | Web: a configurable or disable-able connectivity-check URL; skip welcome notes when the sync target already has data | L14, L15 |
| U13 | lib (candidate issue, not yet filed; the user decides): "first sync on an E2EE target aborts in `update_remote` on welcome notes, so nothing is downloaded until the master key is loaded". Fix ideas: skip, rather than abort on, items that can't be encrypted yet (`masterKeyNotLoaded`) so that `delta` still runs, or create the welcome notes only after the first sync | L18 |
| U14 | lib/app-mobile web (issues A and B, filed by the user; links to be added; drafts in `docs/worklog/WEB-SQLITE-1.md` §6): A, statements outside `transactionExecBatch`'s mutex run inside its open transaction on the single web connection, so a `ROLLBACK` discards unrelated writes; B, the web driver's errors have no `code`, so `tryCall` never retries. C (sqlite-wasm `opfs` VFS `rc= -1` or `rc= 10`, also with one browser: worklog §11) follows once there is a smaller reproduction | L20, and with it the L20 test-run tie (§9), which holds until upstream fixes L20 |
| U15 | *(candidate, not filed; PLUGINS-WEB; the user deferred filing on 2026-11-19, D3)* app-mobile: `joplin.imaging` on mobile/web (canvas + `pdfjs-dist` in the plugin-runner webview) | part of L2 |
| U16 | *(candidate, not filed)* lib/app-mobile: a permission-scoped async plugin file API and `dialogs.showOpenDialog` on mobile/web (upstream issue #10291), plus `zipExtract` on web | part of L2 |
| U17 | *(candidate, not filed; forum UX thread first, #14456 precedent)* app-mobile: render plugin `menus`/`menuItems` (note action menu, note/notebook/tag long-press menus) | the menus part of L2, and ADR-0011's menu prelude |
| U18 | *(candidate, not filed)* lib/app-mobile: an opt-in, per-plugin "run anyway (unsupported)" for incompatible plugins on Android/web | ADR-0011's re-tag step |
| U19 | *(candidate, not filed; the user deferred author requests on 2026-11-19, D5)* plugin authors: declare `"platforms": ["desktop", "mobile"]` once a plugin is verified on web (route E) | ADR-0011's repackaging, for that plugin |
| U20 | *(candidate, not filed; draft in §10.1)* app-mobile web: the published production bundle crashes at start on any `localhost` origin, because `environment.js` turns on `__DEV__` there and a production build stubs the React Refresh runtime with a throw | nothing we carry (the overlay's `environment.js` stays for branding and U7); it fixes the raw bundle for everyone else |
| U21 | *(candidate, not filed; draft in §10.1)* app-mobile web: reload on `navigator.serviceWorker` `controllerchange` instead of the registration's `updatefound`, so the automatic reload after a worker update no longer races `skipWaiting()`/`clients.claim()` | L22 (nothing we carry; `H-SWU-01` shows when it lands) |
| U22 | *(candidate, not filed; ADR-0012)* Caddy: a `grace_period` (serve the last good result when a refresh fails) for `dynamic a` upstreams, as `dynamic srv` has (caddy#5832) | L23's proxy part, for hosts on podman 4.x |
| U23 | *(candidate, not filed; draft in §10.1; the user files it)* app-mobile web: the service worker should know the page's COEP from its first response instead of starting at `require-corp` (`serviceWorker.ts:41`) | L24, and M2-AC17's load C row |
| U24 | *(candidate, not filed; draft in §10.1, accepted 2026-12-01 (O9), scoped to Linux arm64 on 2026-12-05 (RU-17), widened to Linux (arm64 always, x64 intermittently) on 2026-12-06 after x64 run 47693369621; the user files it only if a stock Firefox reproduces it)* app-mobile web: the app fails to start in Firefox on Linux, always on arm64 and intermittently on x64 (OPFS SQLite writes `rc=-1`/`rc=10`/`rc=14`, `xClose() async error`); and the service worker resolves `respondWith()` with `undefined` when a fetch fails and nothing is cached | the Firefox part of L11 (Proposed), M2-AC18's non-gating characterisation |
| U25 | *(candidate, not filed; draft in §10.1; the user files it; O10 accepted 2026-12-07)* app-mobile web: on a first visit the worker can take the page by `clients.claim()` without having served its navigation, so `/` is never cached and an offline reload fails; precache the main page in the worker, or reload once on `controllerchange` when the page wasn't controlled at load | L25, and with it the L25 test-run tie (§9) |
| U26 | *(candidate, not filed; draft in §10.1; the user files it. Added 2026-12-07, M2-S9. M2-S10 considered a U26 and decided against it, so the number was free.)* app-mobile web: an edit typed just before the tab is closed from another tab is lost; flush pending note saves before the hand-over (a "closing" handshake from the worker) and when the page is hidden | the loss of text typed just before the switch, in L3 (nothing we carry) |
| U27 | *(candidate, not filed; draft in §10.1; the user files it, optionally with a small PR; O11 decided 2026-12-12. Added 2026-12-08, SEARCH-1 M2-AC38.)* lib: `SearchEngine.scheduleSyncTables()` drops a call that arrives while a run is in progress, so a note saved at the end of a run (typically a synced note's decryption) is not indexed until the next change; re-run once after the current run when a call was dropped | L26, and with it the L26 test-run tie for M2-AC6 (§9; O11 decided 2026-12-12: documentation only, nothing we carry) |
| U28 | *(candidate, not filed; draft in §10.1; the user files it, optionally with the one-line PR. Added 2026-12-12, M2-S11 F1; O12 decided 2026-12-12: ADR-0013 plus U28, no patch)* lib: `ClipperServer` decodes a request body per chunk (`body += data`), so a multi-byte UTF-8 character split across chunks becomes U+FFFD; collect the `Buffer` chunks and decode once (`Buffer.concat(chunks).toString('utf8')`), or `request.setEncoding('utf8')` before the `data` handler | L27, and with it the M2-S11 raw-path canary (nothing we carry under ADR-0013: our encoder stays, it is harmless) |
| U29 | *(candidate, not filed; added 2026-12-12, ADR-0011 Amendment R1 from M2-S12a F1; the user decides whether to file it)* app-mobile web: `shim.appVersion()` returns app-mobile's `package.json` version (`3.7.0`) instead of the release version, so plugins needing a later 3.7.x patch show "Please upgrade Joplin" on web (`upstream:packages/app-mobile/utils/shim-init-react/index.web.ts:106-108`); report the release version, as the native app does with `versionName` | the 3.7.1+ plugin part of L2 (nothing we carry; `web.appVersion` in the pin file follows whatever the web app reports) |
| U30 | *(candidate, not filed; added 2026-12-13, ADR-0011 Amendment R9 from M2-S12a D-SE-1; the user decides whether to file it)* lib/app-mobile web: `PluginService.installPlugin` keeps using `<cacheDir>/<id>` when the new `.jpl` has the old one's size and mtime (`upstream:packages/lib/services/plugins/PluginService.ts:328-337`), and on web the in-place `copy` does not move the OPFS `lastModified`; drop `<id>`'s extraction state in `installPlugin` (and in `uninstallPlugin`, which leaves the cache behind, `:727-739`) | the same-size part of L2 (we carry the repacker's size invariant, ADR-0011 R9, which covers only repack versus its own original) |
| U31 | *(candidate, not filed; added 2026-12-14, ADR-0011 Amendment R15 from M2-S12b WO-N0; the user decides whether to file it)* app-mobile: the when-clause context (`upstream:packages/app-mobile/services/commands/stateToWhenClauseContext.ts:9-21`) lacks desktop keys that also make sense on mobile, starting with `noteListHasNotes` (`upstream:packages/app-desktop/services/commands/stateToWhenClauseContext.ts:29`), so plugin commands that use them are always disabled on mobile and web, and in dev mode `WhenClause.validate` throws `No such key` (`upstream:packages/lib/services/WhenClause.ts:96-100`); provide them from the mobile state | the greyed-out part of L2 |

### 10.1 Draft issue texts (unfiled; the user files them)
**U20.** Title: *Web app: the production web build crashes at start when served from a `localhost` origin.*

> **Version:** v3.7.21 (`e41516e6`), `packages/app-mobile`, the output of `yarn web`.
>
> **Steps:** build the web app with `yarn web` and serve `web/dist/` statically on `http://localhost:8080`. Open it in Chromium.
>
> **Expected:** the app starts, as it does when the same files are served on `http://127.0.0.1:8080` or any non-localhost host.
>
> **Actual:** the title becomes "Joplin DEV" and the page throws an uncaught `Error: React Refresh runtime should not be included in the production bundle.` No database is opened and the sync wizard never appears.
>
> **Cause:** `packages/app-mobile/web/public/environment.js:2` sets `window.__DEV__ = window.location.origin.includes('localhost')`, which is copied into `dist/` unchanged. Under `__DEV__` the app reaches the React Refresh runtime, which `web/webpack.config.ts` adds only for hot reload (`ReactRefreshWebpackPlugin`, `react-refresh/babel`), so a production build contains the package's production stub, which throws.
>
> **Suggestion:** decide dev mode at build time instead of from the origin, for example by having webpack define `__DEV__` from its `mode` (or write `environment.js` from the build), so a production build is never in dev mode, wherever it is served. Self-hosters commonly open a local deployment on `localhost`.

**U21.** Title: *Web app: the automatic reload after a service-worker update can hang (reload on `updatefound` races `skipWaiting`/`clients.claim`).*

> **Version:** v3.7.21 (`e41516e6`), `packages/app-mobile/web/serviceWorker.ts`, as built by `yarn web`. Chromium (Playwright's build) on Linux: the first shape below seen on arm64 only, the second on arm64 and x64; other browsers not tested.
>
> **Steps:** serve the web app, open it and let it load once, so its service worker controls the page. Deploy a build in which `serviceWorker.bundle.js` differs, then reload the tab once while online.
>
> **Expected:** the page logs `Reloading page to make use of updated COOP/COEP Service Worker.`, reloads, and the reloaded page loads.
>
> **Actual:** in some updates the reload never commits. The tab stays loading, no request for the page reaches the server (only the browser's own `serviceWorker.bundle.js` update checks), and the page that started the reload keeps running. A manual reload completes it. In our measurements: 2 and 4 hangs in 6 updates in two runs, and 0 in 7 in a later one; the rate varies between runs. It also happens with the test tool's worker network instrumentation turned off. The old page can stop syncing.
>
> **A second shape, cause not established:** the reload does commit, the new page registers its worker and fetches its first files, and then it stops before the app starts (`Loading…`; the old page is gone). Seen 3 times in our CI runs, on arm64 and x64. Whether one manual reload completes it is not yet confirmed.
>
> **What the browser's timeline shows (first shape):** in a hang, the reload navigation (`reason: reload`) starts, and while it is in flight the old worker version becomes `redundant` and the new one `activating`. The navigation then never commits. In every reload that commits, the old version is still active, answers the navigation, and the page request reaches the server about 30 ms later.
>
> **Cause:** the page script reloads on the registration's `updatefound` event (`serviceWorker.ts:275-279`), which fires as soon as the new worker starts installing. The worker calls `skipWaiting()` on `install` and `clients.claim()` on `activate` (`serviceWorker.ts:43-44`), so it takes over at once. The reload navigation is therefore dispatched while the controller is being replaced, and Chromium can drop it.
>
> **Suggested fix:** reload on `navigator.serviceWorker`'s `controllerchange` event instead of on `updatefound`. That is the standard pattern for "reload once the new worker is in control": it fires after the new worker controls the page, so the reload is handled by the new worker and cannot race the activation. Keep the existing `coiReloadedBySelf` guard so the page reloads at most once. This removes the race in the first shape. We don't know whether it also prevents the second: it would, if the new page's start waits on the new worker's activation (our working hypothesis), because the reload would then come after the activation. Note that `controllerchange` also fires when the first worker claims a page it didn't control, which overlaps the existing "registration active but not controlling" reload (`serviceWorker.ts:281-286`); the two paths should not both reload. The script is adapted from gzuidhof/coi-serviceworker; whether that project has the same pattern is worth checking, and it may want the same change.

A **Chromium bug report is optional.** Chromium arguably should not lose a navigation when its controlling worker is replaced mid-fetch, but a report there needs a minimal reproduction without Joplin: a static page whose worker calls `skipWaiting()` and `clients.claim()`, a page script that calls `location.reload()` on `updatefound`, and a loop that changes the worker script and counts reloads that never commit. We have not built one; the upstream fix above removes the race either way.

Evidence for both: L22, [`docs/test-plans/M2-S5.md`](../test-plans/M2-S5.md) (WO-10 diagnosis, RU-12, WO-11), timelines under the QA run's `test-results/verify/m2-s5/diag/` (local, not in the repo). The second shape: [`docs/test-plans/FLAKE-1.md`](../test-plans/FLAKE-1.md) (F-g and its classification, R11). **Before filing U21,** read the first CI `sw-stall.json` (FU-F1-6): if it supports the hypothesis, keep the second shape in the report; if not, drop it from U21 and report it separately once characterised. *(U21 amended 2026-12-08, FLAKE-1 R11.)*

**U23.** Title: *Web app: a freshly started service worker serves `COEP: require-corp` although the page asked for `credentialless`, so external images without CORP disappear until a reload.*
> **Actual:** `packages/app-mobile/web/serviceWorker.ts` starts with `let coepCredentialless = false` (line 41) and stamps every response from that flag (lines 124-131). The page sends `coepCredentialless: true` only after it has loaded (lines 233-243). So the first page a freshly started worker serves is `require-corp` (with `CORP: cross-origin`). That happens after installation, and whenever the browser has stopped the idle worker, which in Chromium is after about 30 s. On that load, external images in notes that don't send CORP are blocked. After a reload they show.
>
> **Expected:** the policy of a page doesn't depend on whether the worker happened to be running.
>
> **Suggested fix:** pass the policy at registration, for example as `serviceWorker.bundle.js?coep=credentialless` (the name the built web app registers; `serviceWorker.js` would be the equivalent for a build that keeps the source name), and read it from `self.location.search` when the worker starts. That needs no storage and is synchronous. It keeps the degrade path: on a failed isolation the page re-registers without the parameter. Alternatively, persist the last received value (Cache Storage or IndexedDB) and read it before the first response.
>
> **Evidence:** a probe with two COEP modes and three images (no CORP, `CORP: cross-origin`, `CORP: same-origin`) in the note viewer's sandboxed frame, on Chromium 149, at `v3.7.21`.

**U24.** Title: *Web app: often fails to start in Firefox on Linux: OPFS SQLite writes fail (`rc=-1`, `rc=10`, `rc=14`) during startup.* (Draft accepted 2026-12-01, O9; scoped to Linux arm64 on 2026-12-05, M2-S7 RU-17; widened on 2026-12-06: the same failure appeared on x64 in `main` run 47693369621.)
- **Scope (2026-12-06):** "Linux arm64" no longer holds. On arm64 it fails in every run; on x64 it passed 2 runs and failed 1 with the same signature (`INSERT logs` on the log database, right after `OPFS syncer: xDelete() async error`, before login). One failure mechanism, more frequent on arm64, is the simplest reading; an architecture-specific bug is no longer supported by the evidence.
- **Filing condition:** the user files it **only** if a stock Firefox (for example Raspberry Pi OS's own Firefox, or a distribution Firefox on x64) reproduces the failure on either architecture (the two rows of the stock-Firefox check in `docs/testing/manual/safari.md`). Record which architecture(s) reproduce it in the issue.
- If only Playwright's Firefox build fails, it is **not a Joplin issue**. A Playwright or Mozilla report would fit instead; that is the user's choice.
- Until then, the evidence is Playwright's patched Firefox build only.

> **Actual:** on a fresh profile in Firefox 151 (Linux arm64, Playwright's build), the app never reaches the sync wizard. The console shows `OPFS syncer: xClose() async error`, `sqlite3_step() rc=-1` on `INSERT folders` and `INSERT logs` (and on `COMMIT`), and `Startup failure … set up welcome utils`. The same bundle starts normally in Chromium. On Linux x64, the same Firefox 151 build usually starts the app, but in one of three CI runs it failed the same way (`INSERT logs` with `rc -1`, `rc 10 SQLITE_IOERR` and `rc 14 SQLITE_CANTOPEN`, during `openDatabase`, right after `OPFS syncer: xDelete() async error: log.sqlite.sqlite3-journal`). `readme/apps/web.md` says Firefox is supported but slow to start.
>
> **Second, smaller issue in the same area:** `packages/app-mobile/web/serviceWorker.ts` (lines 184-193) returns `cache.match(request)` from `respondWith()` when the fetch throws. For a request that isn't cached, that is `undefined`, which Firefox reports as `respondWith() … non-Response value 'undefined'` and then as a CORS failure. Returning `Response.error()` when there is no cached copy would make the failure explicit.
>
> **Evidence:** the M2-S7 Firefox smoke test (browser console and trace). It fails in every run on the Pi and on the `ubuntu-26.04-arm` CI runner. On the `ubuntu-26.04` x64 runner it passed in e2e runs 47067901271 (at `a52189e`) and 47513283579, and failed both attempts in e2e run 47693369621 (`firefox-characterisation.json` and `web-sqlite.json` in each runner's artifact).

**U25.** Title: *Web app: on a first visit, offline mode can fail because the main page is never cached (the worker claims the page without serving its navigation).*

> **Version:** v3.7.21 (`e41516e6`), `packages/app-mobile/web/serviceWorker.ts`, as built by `yarn web`; unchanged on `dev` as of 2026-12-06. Chromium (Playwright's build) on Linux arm64 and x64; other browsers not tested.
>
> **Steps:** in a fresh browser profile, open the web app online and let it finish loading and syncing. Then go offline and reload the page.
>
> **Expected:** the app opens from the service worker's cache, as offline mode promises.
>
> **Actual:** rarely, the browser shows its offline error page. In that visit the page is controlled by the service worker, and Cache Storage `v1` holds all the app's assets but not `/`. It stays that way until the app is loaded once more while online.
>
> **What the browser's timeline shows:** two main-frame document requests for `/` (the first load, then the script's reload), **both answered by the network**, and the reloaded page's own scripts and styles answered by the worker 15 to 35 ms after the second document request. The console shows `Reloading page to make use of updated COOP/COEP Service Worker.` once, and no `Reloading page to make use of COOP/COEP Service Worker.` In every passing visit we recorded (60 on one machine, one on another), the last document request was served by the worker.
>
> **Cause:** the worker caches a response only from requests it handles (`cacheResponse`, lines 145-164, called at 178), and offline it answers from that cache only (190-193). The page script reloads on `updatefound` (275-279), and a second time only if `registration.active && !navigator.serviceWorker.controller` (281-286). If the reloaded page's script runs while the new worker is still installing, neither reload happens again. The worker then activates and calls `clients.claim()` (line 44), which makes the page controlled without the worker ever having served `/`.
>
> **Suggested fix (either one closes it; the first is the usual offline-first pattern):**
> 1. **Precache the main page in the worker:** in `install` (or `activate`, before `clients.claim()`), fetch `mainPageBasePath` and put it in `v1` with the same header processing as a served response, inside `event.waitUntil`. Then `/` is cached whatever the order of the reloads.
> 2. **Reload once when the worker takes over a page it didn't serve:** listen for `navigator.serviceWorker`'s `controllerchange` when the page wasn't controlled at load, and reload under the existing `coiReloadedBySelf` guard. This overlaps our separate proposal to reload on `controllerchange` after a worker update (linked here if filed), and the two should share one guard so the page reloads at most once.
>
> **Evidence:** a CI trace of the failing visit (documents, worker-served sub-resources, Cache Storage polls for 60 s), and 60 characterisation visits where `/` was always cached. A second failing visit, on another machine (x64), was recorded with the worker's state: the worker version activated 21 ms after the reload navigation started, with both documents from the network: the reload went to the network before the worker could serve it, and the worker then claimed the page. We can share the traces' request timelines.

**U26.** Title: *Web app: an edit typed just before the tab is closed from another tab is lost; flush pending note saves first.* (Draft added 2026-12-07, M2-S9.)

> **Version:** v3.7.21 (`e41516e6`), `packages/app-mobile`, as built by `yarn web`. Chromium (Playwright's build) on Linux arm64 and x64; other browsers not tested.
>
> **Steps:** open the web app in a tab and open a note in the editor. Open the app in a second tab of the same browser, which shows "Only one copy of Joplin can be open at a time". Switch back to the first tab, type a few characters in the note body, switch to the second tab and, straight away (in our runs 39 to 181 ms after the last keystroke), click "close all other Joplin web client tabs", then "refresh".
>
> **Expected:** the second tab opens the note with the characters just typed, as it does when the edit was saved before the switch.
>
> **Actual:** the typed characters are gone, from the second tab's editor and from the database. The first tab shows "Closed externally". No error or warning is shown or logged. It happened in 7 of 7 attempts, on three machines (Linux arm64 and x64), with the click 39 to 181 ms after typing. We did not measure how long before the click typing must stop for the edit to be kept; the delays below come from reading the code. An edit saved before the switch is always kept.
>
> **Cause:** the body is saved through a 100 ms debounce (`components/screens/Note/Note.tsx:828-831`, using `utils/debounce.tsx`, which has no flush) and then a 500 ms `AsyncActionQueue` per note (`Note.tsx:859-870`). The queue is flushed only in `componentWillUnmount` (`:754-760`), which doesn't run when the document unloads. The worker's `closeAllJoplinWebTabs` handler calls `client.navigate('…closed.html')` on each app tab with no message to the page first (`web/serviceWorker.ts:70-75`), and nothing in the app listens for `pagehide`, `beforeunload` or `visibilitychange`. So any save still waiting in the debounce or the queue is dropped with the page.
>
> **Suggested fix (the first closes the hand-over reliably; the second is cheap and also helps when the user closes or reloads the tab):**
> 1. **A "closing" handshake before the hand-over:** in the `closeAllJoplinWebTabs` handler, post a `closing` message to each app tab and wait for its acknowledgement, with a short bound (for example 2 s), before calling `navigate()`. The page answers after running the pending debounced change and `processAllNow()` on the open note's save queues, so the save completes while the page is still alive.
> 2. **Flush when the page is hidden:** on `visibilitychange` to `hidden` (and on `pagehide` as a fallback), run the pending debounced change and start `processAllNow()`. In the hand-over above, the first tab becomes hidden when the user switches to the second tab, before the click, so the save usually has time to finish. On `pagehide` alone it may not: the database work runs in a worker that ends with the page.
>
> Both need the debounce helper to expose a `flush()` (or the note screen to keep the last pending change), because `processAllNow()` only empties the queue, not the 100 ms debounce in front of it.
>
> **Evidence:** a scripted two-tab test with a data check of the stored note body (the database and the REST API of a second client after sync): 7 of 7 edits typed 39 to 181 ms before the click lost, every edit saved before the switch kept, both when it had been uploaded and when its upload had failed. We can share the test and its records.

**U27.** Title: *Search: a note synced during a search-index run stays out of search until the next change (`scheduleSyncTables` drops calls while a run is in progress).* (Draft added 2026-12-08, SEARCH-1 M2-AC38.)

> **Version:** v3.7.21 (`e41516e6`); `scheduleSyncTables` and the start of `syncTables_` are unchanged on `dev` on 2026-12-08. Seen in the web build of `packages/app-mobile` (Chromium on Linux arm64, an E2EE account, Joplin Server 3.7.2) and reproduced in Node with `@joplin/lib` 3.7.1, with and without E2EE, on Linux arm64 and x64. The mobile apps, desktop and the CLI's interactive mode make the same call the same way; we read that in the code and did not test them.
>
> **Steps (web):** on an E2EE account, change any note so that a search-index run is scheduled (10 s later). Sync in a note from another client so that it is downloaded and decrypted while that run is in progress, finishing before the run ends. Wait (we waited 30 s to 180 s), then search for a word that only that note contains.
>
> **Expected:** the note is listed once it is decrypted (within about 10 s plus the run's length).
>
> **Actual:** nothing is listed, with no error. The note is in the database, decrypted, and shown in the note list. Creating or editing any note or notebook, waiting 10 s and retyping the query lists it. Under forced timing (the note's download held so that it lands near the start of a run) it happened in 8 of 25 attempts; it happened in all 8 attempts whose decryption ended inside the run, and in none of the 17 whose decryption ended after it. Released after the run had ended: 0 of 25.
>
> **Cause:** `scheduleSyncTables()` returns at once while `scheduleSyncTablesIID_` is set, and the handle is cleared only after `await this.syncTables()` returns (`packages/lib/services/search/SearchEngine.ts:180-190`). A run reads `item_changes` in batches until a read is empty and selects only notes with `encryption_applied = 0` (`:226-247`), so the encrypted copy's change is consumed with nothing indexed. The decrypted save (`DecryptionWorker.ts:251`) writes a new change row (`Note.ts:969`) and dispatches `NOTE_UPDATE_ONE` (`:973-996`), and the middleware calls `scheduleSyncTables()` (`app-mobile/root.tsx:163-166`; `lib/BaseApplication.ts:490-494`). When the row lands after the run's last read and the call arrives before the handle is cleared, the call is dropped and nothing schedules another run until the next note or folder action or app start. The change row is kept, so the next run indexes the note: only the trigger is lost. It is not specific to E2EE: a plain note saved by the sync at the same moment is missed the same way. E2EE makes it more likely, because the decryption adds a second, later save. The search screen doesn't re-run a query when the index changes (`SearchResults.tsx:29-65`), so the stale result stays on screen.
>
> **Suggested fix:** remember a call that arrives while a run is in progress, and schedule one more run when the current run ends. For example, a `syncTablesPending_` flag: set it in `scheduleSyncTables()` when the handle is set; clear it when the timer fires (calls during the 10 s wait are covered by that run); after `syncTables()` returns and the handle is cleared, call `scheduleSyncTables()` again if the flag is set. Clearing the handle before the run starts instead would be simpler, but a second timer could then fire during a run longer than 10 s, and `syncTables_` returns early while `isIndexing_` is set (`:201`), which would drop the trigger again.
>
> **Evidence:** a deterministic Node test with fake timers against `@joplin/lib` (the save placed after the run's last read of `item_changes`: no new timer is armed and the note is not found 60 s later; one more `scheduleSyncTables()` finds it; controls for a save before the last read and after the run), and a browser characterisation with the rates above. With a pending flag of this shape patched in temporarily, the Node test sees a new timer armed after the run (it then stops at that check; the search result with the fix was not run). We can share both tests and their records.

Before filing U27: a forum thread links upstream issue #11631 ("Search result from API is stale after sync", the CLI's command-mode indexing; our L6). By its title it is a different mechanism, but read it, and search for "scheduleSyncTables" and "search" plus "sync" in upstream's issues first. Not checked yet.

**U28.** Title: *Data API: request bodies are decoded per chunk, so multi-byte UTF-8 characters split between chunks become U+FFFD (large non-ASCII notes are silently changed).*

> **Version:** v3.7.21 (`e41516e6`) and `dev` (`90c26416d`, 2026-12-11), `packages/lib/ClipperServer.ts`; reproduced with the `joplin` CLI 3.7.1 from npm (`server start`) on Linux arm64, Node 24. Desktop runs the same server code; we did not test desktop.
>
> **Steps:** start the Data API, then `POST /notes` with a JSON body whose `body` is about 1 MiB of a 3-byte character, for example `"✓".repeat(349525)`, sent as UTF-8 with `Content-Type: application/json`. Read it back with `GET /notes/:id?fields=body`.
>
> **Expected:** the stored body equals the one sent.
>
> **Actual:** it contains U+FFFD replacement characters: 24 to 35 per write in our runs, at varying places. The same happens with `PUT /notes/:id` and with the built-in `/mcp` `create_note` and `update_note` tools. A small body (one chunk) and an ASCII body of the same size round-trip unchanged. A `multipart/form-data` request with the same JSON in `props` is also stored unchanged.
>
> **Cause:** `ClipperServer.ts:266-267` collects the body with `request.on('data', (data: Buffer | string) => { body += data; })`. `+=` converts each `Buffer` chunk to a string on its own, so a UTF-8 sequence split between two chunks is decoded as replacement characters.
>
> **Suggested fix (one line):** call `request.setEncoding('utf8')` before attaching the `data` handler (Node's `StringDecoder` keeps a partial character for the next chunk), or collect the chunks and decode once: `const chunks: Buffer[] = []; request.on('data', c => chunks.push(c)); request.on('end', () => execRequest(request, Buffer.concat(chunks).toString('utf8')));`. A test: `POST /notes` with a body of about 1 MiB of `✓` stores it unchanged.
>
> **Evidence:** a Jest integration test and a script against the npm CLI (raw UTF-8: 0 of 26 large bodies intact per run; the same bodies with non-ASCII escaped as `\uXXXX`: 26 of 26). We can share both.

Before filing: check upstream's issues for an existing report, and re-check the behaviour at the pin in force then. This applies to U20, U21, U23, U24, U25, U26, U27 and U28. For U28, a quick web search on 2026-12-12 found no existing report; search upstream's issues for "ClipperServer", "U+FFFD" and "encoding" plus "API" first, and the forum thread "DATA API and encoding problem" (discourse.joplinapp.org/t/15899). For U25, file it after U21 if both are filed, and link the two.

## 11. Spike results (M0)

| Spike | Result | One line |
|---|---|---|
| S1 web bundle build on arm64 | GO-WITH-CONDITIONS (native, as a fallback); GO for the x64 CI artifact path | The official recipe builds on the Pi unmodified: 43 min, a 7.0 GiB peak with swap full, 13 GB of disk. The output (29 MB) is static and matches the official deployment. Releases use one x64 CI build. |
| S2 same-origin proxy | GO-WITH-CONDITIONS | Unmodified server 3.7.2 works through Caddy. The Host rewrite and the `X-Real-IP` overwrite are mandatory (negative controls prove it). 100 MiB streams with Caddy at 11 MB RSS. Share links redirect. |
| S3 headless sync on arm64 | GO-WITH-CONDITIONS (stop-the-world); NO-GO (TUI under a PTY as the default) | The CLI 3.7.1 installs with prebuilt arm64 binaries. Non-interactive E2EE decrypt works. Settings stay intact. Egress is confined by an `--internal` network. The outage is ~16–19 s per cycle, and search is fresh 10 s after restart. Requires `--init` (zombie hang found) and token rotation (the token is in `log-clipper.txt`). |
| S4 browser + MCP | A GO; B GO-WITH-CONDITIONS; C GO-WITH-CONDITIONS | Chromium on the Pi is cross-origin isolated with OPFS in both COEP modes. The browser syncs through the proxy and completes the E2EE round trip both ways; `info.json` stays at v3. Upstream `/mcp` works headless once enabled through `config`. REST `POST /notes` copying a local `file:` into a resource is reproduced. |
| S5 compatibility | GO-WITH-CONDITIONS, **GO after gate 1** | `syncVersion` is 3 in every pinned ref. Web 3.7.21 / CLI 3.7.1 / server 3.7.2 are mutually compatible. The user confirmed server and clients on 3.7.x and one master password for all keys. |
| S6 Cloudflare Tunnel front (gate 1) | GO-WITH-CONDITIONS | COOP/COEP/CORP pass through; `CF-Connecting-IP` is reliable and unspoofable when trusted only from cloudflared's address; Email Obfuscation rewrites HTML unless `no-transform`; body limit 100 MB on Free/Pro (≈ 74 MB E2EE attachments from the web app; 413 → per-item "cannot sync"); 524 after 125 s. |
| S7 Data API request bodies and UTF-8 (M2-S11 F1, 2026-12-12) | GO (defect confirmed upstream; mitigation proven) | The CLI's Data API corrupts large non-ASCII `POST`/`PUT` bodies, including upstream `/mcp` tool calls (0 of 52 intact over two runs); the same bodies sent as pure-ASCII JSON are stored exactly (52 of 52), and the encoding is exact for every Unicode scalar value. Multipart is not affected. |

## 12. Decisions (ADRs)

| ADR | Title |
|---|---|
| [0001](../adr/0001-web-ui-upstream-app-mobile-web-build.md) | The web UI is upstream's app-mobile web build, built from a pinned ref on x64 CI, consumed as an architecture-neutral artifact |
| [0002](../adr/0002-same-origin-proxy-to-joplin-server.md) | Same-origin reverse proxy from the web origin to the user's Joplin Server |
| [0003](../adr/0003-headless-cli-supervisor-and-sync-strategy.md) | Headless Data API = pinned `joplin` CLI under a Node supervisor, with a pluggable `SyncStrategy` (default: stop-the-world) |
| [0004](../adr/0004-mcp-server-design.md) | MCP server: our own endpoint over the REST Data API, with an allow-listed passthrough to upstream `/mcp` |
| [0005](../adr/0005-version-pin-and-upgrade-policy.md) | One version pin, same-minor skew policy, upgrade and rollback rules |
| [0006](../adr/0006-container-topology-tls-and-artifact-versioning.md) | Container topology, networking, TLS and artifact versioning (channels: `docs/delivery/channels.md`) |
| [0007](../adr/0007-test-strategy-and-harness.md) | Test strategy and harness |
| [0008](../adr/0008-security-model.md) | Security model: secrets, Data API token, file:// download guard, MCP exposure |
| [0009](../adr/0009-repository-layout-and-tooling.md) | Repository layout and tooling |
| [0010](../adr/0010-branding-overlay-and-source-offer.md) | Branding overlay (trademark) and AGPL source offer |
| [0011](../adr/0011-plugins-on-web-compatibility-route.md) | Desktop-only plugins on web: an opt-in plugin compatibility repackager, no patches, upstream contributions deferred (accepted 2026-11-19) |
| [0012](../adr/0012-proxy-name-resolution-stalls-on-podman-4.md) | Name-resolution stalls on podman 4.x: container CI moves to Ubuntu 26.04 runners, the proxy's bounds stay, the affected versions become known limitation L23 (accepted 2026-11-29, DNS2-AC3, O7) |
| [0013](../adr/0013-ascii-only-json-request-bodies-to-the-data-api.md) | Every JSON request body we send to a Joplin Data API is pure ASCII (`\uXXXX`), because upstream's `ClipperServer` corrupts multi-byte UTF-8 split across chunks (**Accepted** 2026-12-12, O12) |

## 13. Delivery plan and ownership

| Milestone | Theme | Main owners |
|---|---|---|
| [M1](../backlog/M1.md) | Walking skeleton and harness (REST note → web UI, on the Pi; CI workflows ready) | SE, QA, CI |
| [M2](../backlog/M2.md) | Web app coverage, branding overlay, source offer, opt-in plugin repackager (M2-S12) | QA, SE |
| [M3](../backlog/M3.md) | Headless service: sync loop, E2EE, secrets, gateway, egress | SE, QA |
| [M4](../backlog/M4.md) | MCP: passthrough, gap tools, guards, cross-surface E2E | SE, QA |
| [M5](../backlog/M5.md) | Release: pre-publish gate, multi-arch images, release workflow, deploy docs, user smoke test | CI, SE, QA, user |
| [M6](../backlog/M6.md) | Upgrade automation: bump PRs and gates, minor procedure, upstream-first ledger | CI, SE, architect |

SE = senior-engineer (`packages/**`, `deploy/**`, `upstream/**`, `patches/**`); CI = ci-cd-specialist (`.github/**`, `packaging/**`, release config, `docs/delivery/**`); QA = qa-specialist (`tests/**`, `docs/test-plans/**`).

## 14. Gate 1: decision log and open questions
The user approved the plan on 2026-10-04 (tag `plan-approved-v1`) with the recommended defaults. Answers are recorded in `docs/backlog/STATUS.md`.

### 14.1 Decision log: resolved at gate 1

| # | Question (Phase A) | Resolved at gate 1 | Applied in |
|---|---|---|---|
| Q1 | Public name, icon, trademark | **Notestead**, shown as "Notestead for Joplin (unofficial)"; our own icons; the "unofficial, not affiliated" notice everywhere. The trademark check is still open (O1). The Phase A advice to keep the repo private is superseded by D3. | ADR-0006 (artifact names), ADR-0010, M5 |
| Q2 | TLS front | **Cloudflare Tunnel** (`cloudflared` → `web`). The existing reverse proxy stays documented as the alternative. | ADR-0002, ADR-0006, ADR-0008, S6, L16, L17, M1-AC10–12, M5-AC9/11/13 |
| Q3 | The user's Joplin Server | **3.7.x.** Its `APP_BASE_URL`, a direct `JOPLIN_SERVER_URL`, `USER_CONTENT_BASE_URL` and the Cloudflare plan are deploy-time configuration, collected in M5-S4. | S5 (resolution), M5-S6 prerequisites |
| Q4 | Clients and E2EE keys | **All clients on 3.7.x; one master password unlocks all keys.** | S5 (resolution), ADR-0005 |
| Q5 | GitHub push, visibility, runners | Repo stays **public** and is renamed to `TheScriptingGuy/notestead` before the first push (D3); GitHub-hosted `ubuntu-24.04` + `ubuntu-24.04-arm`. The rename and push themselves still need approval (O2). **Updated 2026-11-29 (O7):** the contract and E2E job runs on `ubuntu-26.04` + `ubuntu-26.04-arm`. | channels.md, M1-S3/S8 |
| Q6 | Headless sync outage | **Accepted** (~16–19 s per cycle; requests wait). | ADR-0003, L7 |
| Q7 | Exposure | **MCP on behind TLS** with a ≥ 32-byte bearer token and an Origin allow-list; **REST gateway off.** **Updated 2026-10-04 (L17 decision):** the user's deployment publishes `/mcp` through the Cloudflare Tunnel (`MCP_PUBLIC=true`) behind **Cloudflare Access plus the bearer token**, so cloud MCP clients such as claude.ai connectors can reach it. The user accepts L17: Cloudflare can read the decrypted note content that MCP returns. The **product default for other users stays opt-in** (`MCP_PUBLIC=false`, Access off; `/mcp` only on the host). Whether a given cloud client can present both credentials is checked by O4. | ADR-0004, ADR-0006, ADR-0008, M4-AC18, M5-AC11, M5-AC14 |
| Q8 | Account model | **The full account.** | ADR-0008 |
| Q9 | MCP safety defaults | **Permanent delete and remote links off; time zone `Europe/Amsterdam`.** | ADR-0004, ADR-0008 |
| Q10 | Welcome notes on first web login | **Accepted once** (L14). | — |
| Q11 | Upstream contributions | **Yes**; U2 and U5 go **privately** through Joplin's security policy. | §10 |
| Q12 | Pi swap/zram | **No change.** | — |
| D2 | Channels | Phase 1: GitHub Releases, GHCR, npm, MCP Registry; Docker Hub in Phase 2; catalogs in Phase 3. | channels.md, M5 |
| D3 | Repo visibility | Public; rename before the first push. | channels.md |
| D4 | Docker Hub namespace | Personal namespace with an expiring token; apply to DSOS later. | channels.md |
| D5 | Release tooling | release-please with Conventional Commits. | channels.md, M5-AC6 |
| D6 | GitHub App | None for now. | channels.md |
| D7 | Versioning on Joplin minor upgrades | **Our MAJOR (MINOR while 0.x) plus a floating `joplin<minor>` image tag.** | ADR-0005, ADR-0006, M5-AC12, M6-AC6 |

Routed to the architect by channels.md §11 and recorded: the D7 rule (above), and the **self-hosting-catalog network model**, now a pre-condition for any Phase 3 catalog story (ADR-0006, "Self-hosting catalogs"; M5 scope note).

### 14.2 Still open (only the user can do these)

| # | Item | Needed by | Recommendation |
|---|---|---|---|
| **O1** | **EUIPO TMview** (or WIPO Global Brand Database) check for "Notestead" in classes 9 and 42 | before the first public release on any channel (M5, Phase 1a) | Do it before the first release candidate. Also send the courtesy email to JOPLIN SAS recommended in Phase A. |
| **O2** | **Approve the repo rename** to `TheScriptingGuy/notestead` **and the first push** | when CI is needed: M1-AC9 and M1-AC22 (M1-S3/S8) | Approve both together once M1-S1…S7 are green on the Pi, so the first push already contains a working skeleton. |
| **O3** | **Confirm the Docker Hub and npm accounts `thescriptingguy` are yours**, with 2FA on | npm before Phase 1b; Docker Hub before Phase 2 | Confirm before M5-S3 starts. |
| **O4** | **How claude.ai connectors authenticate through Access.** Not verified yet: as far as we know, claude.ai custom connectors use OAuth and can't send static headers (`Authorization: Bearer …`, `CF-Access-Client-Id/-Secret`). Cloudflare Access can act as the OAuth server for a self-hosted MCP application (Cloudflare changelog 2025-08-26). The origin then receives a `Cf-Access-Jwt-Assertion` and not our bearer token. | M5-S4, before M5-AC14 is finalised | A short spike in M5-S4 with the user's Cloudflare account. If claude.ai can't send our bearer token, **keep the bearer mandatory for header-capable clients** (Claude Code, Claude Desktop) and add an opt-in second credential for the tunnel path only: an Access JWT that `web` validates (team JWKS, application AUD) and that maps to a separately revocable MCP identity. This relaxes ADR-0008's "bearer always mandatory" rule, so it needs your explicit OK. |

O10 was decided by the user on 2026-12-07, and O11 and O12 on 2026-12-12; all three moved to §14.3.

### 14.3 Decided after gate 1

| # | Question | The user's decision | Applied in |
|---|---|---|---|
| O5 | Desktop-only plugins on web (study [PLUGINS-WEB](../spikes/PLUGINS-WEB.md), decisions D1 to D6) | **2026-11-19.** D1 **yes**: build the plugin repackager, phase 1a (manifest change) first, then 1b (menu script), opt-in per plugin and off by default. D2 **not now**: no `patches/` exception. D3 and D5 **not now**: no upstream PRs or plugin-author requests (U15 to U19 stay unfiled). D4: a page in the `web` container. D6: the risk wording is accepted. | ADR-0011 (Accepted), L2, §2, §5, §6 row 12, M2-S12 |
| O6 | Upstream's Joplin Cloud logo in the web app's sync wizard (M2-S6 Q1) | **2026-11-20: (a)**, accept it as nominative use; include it in the trademark review before the first public release; document it with an E2E test. | ADR-0010 (Consequences, Amendments 2026-11-21), L21, `M2-S6-LOGO-01` |
| O7 | DNS-2 mitigation (ADR-0012): (a) the e2e `test` job on `ubuntu-26.04`/`-arm` with `@playwright/test` 1.61.1 instead of a proxy retry; (b) podman 4.x / aardvark-dns 1.4.0 hosts as known limitation L23, with the 15 s dead-server bound kept | **2026-11-29: both approved as recommended.** The proxy gets no retry, and the bound stays DNS1-AC3's 15 s. | ADR-0012 (Accepted), ADR-0007 A5, L23, §8, Q5, M2 §DNS-2, M5-AC15 |
| O8 | M2-S7 Q1: the effective COEP under upstream's service worker (ADR-0001 amendment 2026-12-01) | **2026-12-01: confirmed as recommended.** M2-AC17 is reworded to assert the policy per load; limitation L24 is added; nothing in upstream is patched. U23 stays a draft that the user files. The same day the user also decided M2-S7 Q2 (the local Firefox download for the QA executor is approved) and Q3 (Safari is a manual checklist only, for now). | ADR-0001 (amendment 2026-12-01), M2-AC17, M2-AC18, L24, U23 |
| O9 | M2-S7 / M2-AC18: Firefox (ADR-0007 A6). The web app doesn't start in Playwright's Firefox 151 on the Pi, because its OPFS database writes fail | **2026-12-01: accepted as recommended.** The Firefox smoke test runs in every e2e run as the non-gating `firefox-characterisation` step, and its result is recorded per runner. M2-AC18 is reworded; L11 lists Firefox as not working. U24 stays a draft that the user files once a stock Firefox reproduces the failure. **2026-12-05 note (M2-S7 RU-17):** Firefox passed on the x64 CI runner in e2e run 47067901271 and still fails on arm64. Only the wording of L11 and U24 changes (scoped to Linux arm64; U24's filing condition is now arm64 reproduces and x64 doesn't). The decision itself is unchanged. **2026-12-06 note (M2-S7 planner, run 47693369621):** x64 Firefox then failed with the arm64 signature (x64 tally 2 passes, 1 failure; promotion count back to 0 of 3). L11 now says Firefox is unreliable on both architectures, and U24 is widened to Linux with a filing condition of "a stock Firefox reproduces it on either architecture". Again wording only; the decision is unchanged. | ADR-0007 A6, M2-AC18, L11, U24 |
| O10 | First-visit offline gap (FLAKE-1 F-d): accept L25, its test-run tie, and the U25 draft | **2026-12-07: accepted as recommended (option 1 of the QA planner's R3).** L25 stands as a documented limitation; the L25 test-run tie applies as written and is no longer "proposed"; M2-AC15-01's wording is unchanged and the test keeps failing visibly on the race. No worker, overlay or `patches/` entry of our own. U25 stays a draft that the user files, together with U21. **Same day:** the first classified occurrence (x64, e2e run 47813167089, `first-visit-claim`) proved H-d, and L25's "Why" is rewritten as proven. | ADR-0001 (amendment 2026-12-06), M2-AC15, L25, U25 |
| O11 | SEARCH-1 / L26 (M2-AC38 decision brief, M2.md SEARCH-1): (a) documentation only or a `patches/` entry with the U27 fix; (b) M2-AC6 occurrences classified `overlap` handled by an L26 test-run tie, or kept as ordinary failures | **2026-12-12: both accepted as recommended.** (a) **Documentation only:** L26 stands as a documented limitation with U27; no `patches/` entry, so M2-AC39 does not apply. U27 stays a draft that the user files (optionally with a small PR). (b) **The L26 test-run tie** applies exactly as written in the brief: an `overlap` failure is counted and stays visible, never re-run to green; a `no-overlap`, `undetermined` or untimelined failure stays ordinary, and a `no-overlap` failure refutes L26 for that occurrence (A2); reviewed at each milestone close (above about 1 in 10 of M2-AC6's first attempts on any runner reopens (a)); it ends at the pin bump that brings U27's fix. M2-AC6's wording does not change; QA writes the tie into the M2-AC6 rule of the test plan. | L26, U27, M2.md SEARCH-1 (M2-AC38 done, M2-AC39 not applicable), M2-AC6 |
| O12 | M2-S11 Finding F1 / L27: how Notestead handles the Data API's UTF-8 body corruption (brief: M2.md, M2-S11, "F1 decision brief"; spike S7). Options: (1) upstream only (U28) and wait; (2) a `patches/` entry on the CLI's `@joplin/lib`; (3) our clients and the gateway send ASCII-only JSON (ADR-0013), plus U28 | **2026-12-12: the recommendation (option 3, relayed to the architect as "(a)").** Our clients (`packages/data-api-client`, which the MCP server uses for everything including its `/mcp` forwarding) and the opt-in gateway send ASCII-only JSON request bodies; the user files U28, optionally with the one-line fix; **no `patches/` entry.** M2-AC21 creates its notes with ASCII-only JSON request bodies, and the raw path stays visible as an upstream canary (M2-AC40) until a pin bump brings U28's fix. | ADR-0013 (Accepted), L27, U28, M2-AC21, M2-AC40, M3-AC17, M4-AC19 |
