# ADR-0006: Container topology, networking, TLS and artifact versioning

## Status
**Accepted** at gate 1 (2026-10-04, tag `plan-approved-v1`), amended the same day (see Amendments): Cloudflare Tunnel is the default TLS front, the versioning rule D7 is adopted, and the public name is **Notestead**. Proposed in Phase A (2026-10-03). Channel selection (which registries and stores) belongs to `docs/delivery/channels.md` (ci-cd-specialist), approved at the same gate. Amended on 2026-12-19 by ADR-0003 A12: the Data API port is 8091, and every listener stays below 32768. Amended on 2026-12-26 by **R-M5** (M5 readiness: new story M5-S7 for the MCP npm package; carry-overs folded into M5 stories; the SBOM closure rule; `sqlite3` built from source; Cloudflare Access headers stripped on every proxied route; the user-approval list A1–A16; story order). Amended on 2026-12-27 by **R-M5-S7** (the MCP npm package: `mcpName` `io.github.TheScriptingGuy/notestead` in the login's case; the repository URL form; the stdio timeout `NOTESTEAD_DATA_API_TIMEOUT`, default 120 s; workspace code bundled with esbuild, `workspace:*` ranges; `yarn pack`; a bin-only published manifest; §12: `data-api-client` moves into `notestead-mcp` as the subpath `notestead-mcp/data-api-client`, so the image's production install works and nothing internal is published; C-S7-1 before the first release run). Amended on 2026-12-27 by **R-M5-S1** (the pre-publish gate: `packaging/checks/` over OCI archives; upstream hashes read through git at the pin, failing when unreachable; Containerfile `ARG`/`LABEL` pairs fed by one CI recipe; `LICENSE` and notice locations per artifact; an unreadable `notestead-mcp` manifest exits 64, with no version constant; the bundle stays `.tar.zst`; the exact "bare joplin" rule; addendum: the eleven image labels, the stdio non-JSON case left to the supervisor, the manifest read only with MCP on). Amended on 2026-12-27 by **R-M5-S2** (multi-arch images: strict base-label override, a pinned gitleaks plus a path rule, one SBOM source from BuildKit's attestation, a local index archive, signing and attestation upload moved to M5-S3's publish job, the build log shows the `sqlite3` compile, read-only proven by running, a numeric non-root UID). Amended on 2026-12-27 by **R-M5-S4** (deployment files: ADR-0012 alternative G for the user's compose, with fixed `web` addresses on both networks, overridable; `tests/contract/m5-s4/` in shard `e`; CI never starts cloudflared; the README names a Service Auth policy now, with claude.ai pending O4; Compose v2 installed on both runners; the rollback review between two local digest-pinned builds, with the pull step re-run on the rc; addendum: the E2EE master-password secret and MCP each in an overlay, with E2EE the README's default path; the 198.18 subnets accepted; addendum 2: `trackLocation` forced off in the headless settings import, the web UI already off upstream). Amended on 2026-12-28 by **R-M5-S3** (the release workflow: release-please and `release` gated on the repository variable `NOTESTEAD_RELEASES`, set as the last action of A8 (addendum 2); the dry run is static rows before the merge and a dispatched `dry_run` on `main` after it, with a CLI `release-pr --dry-run`; the npm bootstrap through the workflow with `NPM_BOOTSTRAP_TOKEN`; the asset name `…-joplin3.7.21.tar.zst`; rcs via `release-as`; `SOURCE_DATE_EPOCH`; cosign on the index digest instead of `attest-sbom`; one lockstep package). R-M5-S3 addendum 1 (2026-12-28): the second variable `NOTESTEAD_NPM` is set with A13, and the reviewed config commit that ends the rc comes before A13. R-M5-S3 addendum 2 (2026-12-28): `NOTESTEAD_RELEASES` moves from A6 to the end of A8.

## Context
- **The browser needs a secure context** for OPFS, WebCrypto and service workers: HTTPS, or `localhost`/`127.0.0.1`. It also needs cross-origin isolation (COOP/COEP) for sqlite-wasm (findings §1). Phones don't trust a private CA unless it is installed manually.
- **The CLI's Data API binds only to `127.0.0.1`** (`upstream:packages/lib/ClipperServer.ts:280`) and has CORS `*`.
- **The CLI fetches media URLs found in `POST /notes` bodies** (ADR-0008). Limiting the headless service's egress is the strongest backstop, but host firewall changes are not allowed on the dev box and are intrusive for users.
- **The bootstrap plan suggested two containers.** S2 and S3 measured them:
  - `web` (Caddy) idles at a few tens of MB.
  - `headless`: the CLI `server start` process takes 134–165 MB RSS, and the container 84–109 MB (`podman stats`), measured in S3. The supervisor adds an estimated ~60–80 MB.
- **Images must be multi-arch** (amd64 + arm64). The web bundle is static and architecture-neutral (S1). The CLI's native modules (`sqlite3`, `sharp`) have prebuilt binaries for both architectures (S3).

## Decision
### Two containers, two networks, no pod
```
   Cloudflare edge ── cloudflared (default, compose profile `tunnel`)  ── or ──  existing reverse proxy  ── or ──  Caddy ACME
                                   │ https://notes.example.com → http://web:8080 (CF-Connecting-IP trusted only from cloudflared)
                          ┌────────▼─────────┐  net: frontend (bridge, egress allowed; cloudflared at a fixed address)
                          │ web  (Caddy)      │──────────────► user's Joplin Server (JOPLIN_SERVER_URL)
                          │  :8080 public     │
                          │  :8089 internal   │◄──┐ net: backend (internal: true, no egress)
                          └──────────────────┘   │
                          ┌──────────────────┐   │
                          │ headless          │───┘  sync.9.path = http://web:8089/joplin-server
                          │  supervisor :8090 │◄──── /mcp, /healthz, (opt-in) /api gateway, via web
                          │  joplin CLI 127.0.0.1:8091 (never exposed)
                          └──────────────────┘
```
- **`web`** is the only container with a published port (default `127.0.0.1:8080`) and the only one on a network with egress. It serves:
  - the bundle
  - the `/joplin-server/api/*` proxy (ADR-0002)
  - opt-in `/mcp` and `/api` routes to the supervisor
  - an **internal listener `:8089` on the backend network** that only proxies `/joplin-server/api/*` for the headless service
- **`headless`** is attached **only** to the `backend` network (`internal: true`). It has no route to the internet or the LAN, so its only egress is the `web` container's internal proxy to the configured Joplin Server. This enforces "outbound traffic limited to the Joplin Server" with plain podman/docker networking, with no host firewall changes.
- **No shared pod.** In a pod, `127.0.0.1:8091` (the CLI's Data API) would be reachable from `web`.
- **Every port a container listens on lies below 32768.** That is outside Linux's default ephemeral range (32768–60999), so the kernel never hands one to a local client as its source port. The ports are `web` :8080 and :8089, the supervisor :8090 and the Data API :8091.
  - *Amended 2026-12-19 (ADR-0003 A12, M3-F4):* the Data API moved from upstream's default 41184, which a loopback client could hold between cycles.
- **Hardening** (both containers):
  - non-root
  - read-only root filesystem, `tmpfs` for `/tmp`
  - `--cap-drop=ALL`, `no-new-privileges`
  - memory limits (`web` 128 MiB, `headless` 768 MiB)
  - a healthcheck (in the compose file, not an image `HEALTHCHECK`; amendment of 2026-10-05)
  - **a reaping init as PID 1** (`init: true` in compose / tini). Required by S3's zombie finding. *Amended 2026-12-16:* the runtime's init, not one baked into the image (see Amendments).
- **Volumes:**
  - `headless-data` (profile `0700`, pre-upgrade snapshots)
  - `caddy-data` (only with the ACME option)
- **Compose files** (`deploy/compose.yaml`) work with `podman compose` (podman-compose) and `docker compose`. Secrets are mounted as compose secrets.

### TLS (decided at gate 1: Cloudflare Tunnel)
1. **Default: Cloudflare Tunnel.** An optional third compose service `cloudflared` (compose profile `tunnel`) runs the official multi-arch image `docker.io/cloudflare/cloudflared`, pinned by digest (2026.9.3 runs natively on arm64, S6). It is a third-party component, not part of the Joplin pin.
   - **Wiring:** a remotely managed tunnel; its public hostname routes to `http://web:8080`. cloudflared sits on the `frontend` network at a **fixed address** and never joins `backend`. The tunnel token comes from the podman secret `cf_tunnel_token` through `TUNNEL_TOKEN_FILE` (never an env value). In this mode `web` needs no published port; `127.0.0.1:8080` stays available for local use.
   - **Client IP:** `web` trusts `CF-Connecting-IP` only from cloudflared's fixed address, otherwise it uses the TCP peer (ADR-0002 rule 4).
   - **Request bodies:** Cloudflare caps them per plan (Free/Pro 100 MB, Business 200 MB, Enterprise up to 5 GB). Of our traffic, only browser sync uploads can approach the limit (MCP request bodies are capped at 10 MiB, ADR-0008). Too-large attachments become per-item "cannot sync" entries (≈ 74 MB with E2EE on Free/Pro; limitation L16). Desktop and mobile sync with the server directly, and the headless service syncs through `web:8089` to the **direct** `JOPLIN_SERVER_URL`, so neither is affected.
   - **Timeouts:** Cloudflare answers **524** when the origin sends no response headers within 125 s (current docs; older sources say 100 s; only Enterprise can raise it). Rule: **every request through the front gets its response headers within 90 s.** Joplin sync uses short individual requests; the supervisor's queue timeout defaults to 60 s and may not exceed 90 s (M3-AC4); MCP `sync_now` waits at most 90 s and then reports the cycle as running (M4-AC14). Our MCP endpoint is stateless JSON without SSE (ADR-0004), so there are no long-lived streams to keep alive.
   - **Caching and transformations:** upstream's bundle files are not content-hashed (`[name].bundle.js`), and Cloudflare caches `.js` by extension for 120 min when the origin sends no `Cache-Control`. `web` therefore sends `Cache-Control: no-cache, no-transform` on static files (revalidation by ETag) and `no-store, no-transform` on `/joplin-server/*`, `/mcp` and `/api`. `no-transform` also stops Email Address Obfuscation (on by default; it rewrote HTML and injected a script in S6 T5) and Cloudflare's own compression, so Caddy compresses static files (`zstd`, `gzip`). Proxied responses are not compressed (amendment of 2026-10-05).
   - **Zone settings checklist** (deploy guide; checked in M5-S6): Rocket Loader off; Bot Fight Mode off (it can't be skipped per path and may challenge API clients); no "Under Attack" mode or managed challenges on `/joplin-server/*` and `/mcp`; no cache rule that caches HTML. Auto Minify was removed by Cloudflare in August 2024 and needs no action.
   - **Headers pass through:** COOP, COEP and CORP arrive unchanged (S6 T1). Cloudflare strips client-supplied `X-Real-IP`, appends to `X-Forwarded-For` and rejects client-supplied `CF-Connecting-IP` (S6 T2).
   - **Optional Cloudflare Access for `/mcp`:** a self-hosted Access application on `<host>/mcp` with a **Service Auth** policy and a service token, which MCP clients send as `CF-Access-Client-Id`/`CF-Access-Client-Secret` headers. The tunnel ingress for `/mcp` sets `access.required` so cloudflared rejects requests without a valid Access JWT. Our bearer token stays mandatory: Access is an extra layer, never a replacement (ADR-0008). Putting the whole hostname behind interactive Access is possible but not recommended: when the Access session expires, the web app's background sync requests fail until the page is reloaded.
   - **Trust:** Cloudflare terminates TLS and sees the plaintext HTTP traffic (limitation L17, ADR-0008).
2. **Alternative: the user's existing reverse proxy.** `web` listens on plain HTTP on `127.0.0.1:8080`/LAN.
   - The proxy must forward `/joplin-server/api/*` bodies unbuffered up to 200 MB (or the user accepts its upload limit), and allow ≥ 125 s for response headers.
   - It must pass the client IP in a single header it overwrites; `TRUSTED_PROXIES` and `CLIENT_IP_HEADER` name the proxy and that header.
3. **Option: Caddy terminates TLS itself** with ACME (HTTP-01 if ports 80/443 are reachable; DNS-01 needs a Caddy build with a DNS provider module, which is a second image variant to maintain, so it is offered only on demand).
4. **Local-only use:** `http://127.0.0.1:8080` is a secure context on the same machine, so no TLS is needed for a single desktop.
5. **Not supported:** a private CA for phones (OPFS/WebCrypto/service worker would fail unless the CA is installed on every device).

### Artifact names and versioning (channels: `docs/delivery/channels.md`)
- **Artifacts and names** (public name **Notestead**, shown as "Notestead for Joplin (unofficial)"; channels.md §5):

  | Artifact | Name |
  |---|---|
  | `web` image (Caddy + overlaid bundle) | `ghcr.io/thescriptingguy/notestead-web` (Docker Hub, Phase 2: `thescriptingguy/notestead-web`) |
  | `headless` image (supervisor + pinned CLI + MCP) | `ghcr.io/thescriptingguy/notestead-headless` (Docker Hub, Phase 2: `thescriptingguy/notestead-headless`) |
  | MCP stdio package | npm `notestead-mcp`; MCP Registry `io.github.TheScriptingGuy/notestead` (case as the GitHub login, R-M5-S7 §1) |
  | Web-bundle tarball | `notestead-web-bundle-X.Y.Z-joplin<web tag without its v>.tar.zst` (for example `…-joplin3.7.21.tar.zst`, R-M5-S3 §4) (GitHub Releases; zstd, renamed at upload, R-M5-S1 §8) |
  | Repository | `TheScriptingGuy/notestead` (after the approved rename of `Joplin-Web-App`) |
  | OCI label prefix | `io.github.thescriptingguy.notestead.` |

- **One lockstep semver** (`MAJOR.MINOR.PATCH`) for every artifact of a release, git tag `vX.Y.Z`, independent of Joplin's version numbers. Each artifact carries the upstream versions it contains:
  - OCI labels `org.opencontainers.image.version`, `…source`, `…revision` and `…licenses=AGPL-3.0-or-later`
  - `<prefix>joplin.web-ref`, `.web-tag`, `.cli-version`, `.minor`, `.server-tested`, `.sync-version`, taken from `upstream/joplin-version.json`
- **Bump rule (D7, gate 1):**

  | Change | Bump while 0.x | Bump from 1.0 |
  |---|---|---|
  | Upstream patch within the pinned minor (M6 bump PR), or our own fix | PATCH | PATCH |
  | Compatible feature (new MCP tool, new option) | MINOR | MINOR |
  | **Joplin minor upgrade** (e.g. 3.7 → 3.8; the user must move server and clients too, ADR-0005), or a breaking compose/env/config change | MINOR | **MAJOR** |

  A user who floats on `X` (or `X.Y` while 0.x) therefore never changes Joplin minor silently.
- **Image tags:** `X.Y.Z` and `X.Y.Z-joplin<minor>` (never move); `X.Y`, `X` (from 1.0), **`joplin<minor>`** (e.g. `joplin3.7`: the newest release for that Joplin minor) and `latest` (move on stable releases only); `X.Y.Z-rc.N` (never moves, GHCR only, never updates a floating tag). Exact versions are never re-tagged or re-published; rollbacks use digests (ADR-0005). channels.md §6 holds the full tag table.
- **Images are multi-arch manifests built natively per architecture** (x64 and arm64 runners, no QEMU for heavy steps). The web bundle is built **once** on x64 and copied into both architecture images (ADR-0001).

### Self-hosting catalogs (Phase 3): network-model pre-condition
Many catalogs (Umbrel, Unraid, TrueNAS) can't express the `internal: true` `backend` network that confines the `headless` container's egress (channels.md F5). That confinement is the network backstop of the `POST /notes` file:// guard (ADR-0008). **Pre-condition for any Phase 3 catalog story:** an amendment to this ADR decides, per catalog, whether its package may ship without the internal network, and with which compensating control. Current, non-binding position:
- a `web`-only package (no CLI, so no file:// path) needs no internal network;
- a package that includes `headless` needs an enforced egress restriction (the `internal` network, or a Kubernetes NetworkPolicy as in the Helm plan), or else ships with `MCP_READ_ONLY=true` and the gateway off, stated in the listing.

## Alternatives considered
- **Reuse upstream as-is: run the official `joplin/server`-style single image, or the community headless images (jspiers/headless-joplin, gelse/joplin-mcp).**
  - Upstream ships no web or headless image.
  - The community images run `joplin sync` in parallel with `server start`, which risks settings clobbering (findings §3). They have no egress control and no file:// guard.
  - We reuse their *idea* (CLI in a container) but not the images.
- **One container (Caddy + supervisor + CLI under one init).** Fewer moving parts, but the CLI then shares a network namespace with an internet-facing proxy that has egress, so egress can't be confined. One container would also need a process manager. Rejected in favour of two small containers.
- **Three containers (separate MCP container).** MCP needs the Data API token, which must not leave the headless network namespace (ADR-0008). Splitting it out would require exposing the CLI port. Rejected.
- **A podman pod for both containers.** Shared localhost exposes the Data API. Rejected.
- **Host firewall rules for headless egress.** Not portable and requires system changes. Rejected in favour of an `internal` network.
- **TLS front alternatives (gate 1).** The user's existing reverse proxy (the Phase A default) has no body-size or edge-timeout limits beyond its own and keeps TLS on the user's hardware, but needs an open port or an existing proxy. Caddy ACME needs reachable ports 80/443. Cloudflare Tunnel needs no open port and gives a publicly trusted certificate for phones, at the cost of the plan's body limit (L16) and Cloudflare seeing plaintext (L17). The user chose the tunnel; the other two stay documented.

## Consequences
- The headless service depends on `web` being up (its sync path goes through `web:8089`). Compose `depends_on` with health conditions orders startup, and the supervisor retries with backoff.
- Users route one hostname to `web` (a Cloudflare Tunnel public hostname by default, or their existing proxy). They don't need to change their Joplin Server configuration.
- With the tunnel, a third container (`cloudflared`) runs. It has egress on `frontend` but no route to `backend`, so it can't reach the headless service or the CLI.
- The web app's attachment uploads are limited by the Cloudflare plan (L16), and Cloudflare sees the plaintext HTTP traffic (L17).
- The internal proxy hop adds latency (sub-millisecond on the same host).

## Upgrade impact
- The topology doesn't depend on upstream internals, apart from the `127.0.0.1` bind (if upstream adds a bind-host option, nothing changes for us).
- A Joplin minor upgrade is our MAJOR (MINOR while 0.x) and moves the users of `joplin<new minor>`; users of `joplin<old minor>` stay put (D7).
- cloudflared is pinned by digest and updated like Caddy (Dependabot/Renovate PR, full suite). Cloudflare can change limits and zone defaults at any time; the M5-S6 checklist is re-run when the deploy guide changes.
- Image upgrades follow ADR-0005 (digest rollback, profile snapshot).

## Verification
- **S2:** the proxy, including the internal listener pattern.
- **S3:** the headless service synced *through* Caddy `:8089` from a `--internal` network; `https://example.com` was unreachable.
- **S3:** CLI resource use and the arm64 native module install.
- **S6:** Cloudflare Tunnel: header pass-through, the `CF-Connecting-IP` rule and its negative controls, `no-transform`, documented limits and timeouts.
- **M1-AC11/M1-AC12:** the client-IP rule with a fixture "cloudflared" peer, and the cache/transform headers (contract, no Cloudflare account needed).
- **M5-AC11:** the user's smoke test through their real tunnel, including the zone-settings checklist.
- **M1-AC18:** compose test stack up and torn down cleanly on the Pi (x64 CI after the first push, M1-AC22); the healthchecks pass.
- **M3-AC10:** headless egress test. From inside headless, `curl https://example.com` fails and the Joplin Server via `web:8089` succeeds. The positive control proves the network is up.
- **M5-AC4:** images run non-root with a read-only rootfs (inspect test).

## Amendments (2026-10-04, gate 1)
- **TLS front: Cloudflare Tunnel is the default** (user decision), as an optional `cloudflared` compose service with a fixed address on `frontend`, the token from a podman secret, and verified facts on client IP, body limits, timeouts, caching/transformations and optional Access for `/mcp` (S6). The existing reverse proxy stays documented as the alternative; Caddy ACME stays an option.
- **Versioning rule D7** (channels.md §6): a Joplin minor upgrade is our MAJOR (MINOR while 0.x), plus the floating `joplin<minor>` image tag.
- **Names:** Notestead artifact names from channels.md §5.
- **Catalog network model:** recorded as a pre-condition for Phase 3 catalog work, with a non-binding position.

## Amendments (2026-10-04, MCP exposure)
- **User decision (L17, STATUS 2026-10-04):** the user's deployment publishes `/mcp` through the Cloudflare Tunnel with `MCP_PUBLIC=true`, behind a **Cloudflare Access application on `<host>/mcp` plus our bearer token**. For this deployment Access goes from "optional" to **required**. The product default stays opt-in: `MCP_PUBLIC=false`, Access off.
- The compose `tunnel` profile is unchanged. The `/mcp` ingress rule with `access.required` and the Access application are deploy-time settings documented in `deploy/README.md` (M5-AC14). The Access policy type (a service token for header-capable clients; an OAuth-capable application for claude.ai connectors) depends on open item O4 (ARCHITECTURE §14.2).
- Verification: M4-AC18 (exposure gate, fixture tunnel peer), M5-AC14 (deploy docs/defaults), M5-AC11 step 5 (the user's real cloud client through Access).

## Amendments (2026-10-05, M1-S4 review)
- **Compression of proxied responses is out of scope for v1.** Caddy compresses static files only (M1-AC12). Responses under `/joplin-server/*`, `/mcp` and `/api` go out uncompressed and keep `no-store, no-transform` (C10). Reasons:
  - **Little to gain.** E2EE is on, so the bulk of sync bytes (note bodies, resource blobs) is base64 ciphertext, which compresses by at most the ~25 % base64 overhead. The delta listings that compress well are small. The gain is mostly on a first full sync of the web app.
  - **Cloudflare can't take it over cheaply.** Dropping `no-transform` would let Cloudflare compress only edge to browser. The home uplink (cloudflared to the edge) is the bottleneck and stays uncompressed, so only origin compression would help. `no-transform` stays.
  - **Risk to a verified path.** The streaming proxy is proven under the 128 MiB memory limit with a 100 MiB attachment (S2, C5). An `encode` on that route adds per-response encoder memory and Pi CPU to every sync request. Joplin Server doesn't compress its responses either (no compression middleware in `upstream:packages/server` at v3.7.21), so we match upstream's direct-sync behaviour.
  - **`/mcp` stays uncompressed for a security reason** as well: its responses mix decrypted note content with input an LLM controls, which is the setting for compression side channels (BREACH-class). The payloads are small.
  - **Revisit trigger:** the user's smoke test through the real tunnel (M5-AC11) reports a first web sync as unacceptably slow. A story then measures `encode` on `/joplin-server/api/*` only, under `--memory 128m` with C5 and the M1-AC11 rate-limit tests unchanged, and adopts it only if C5 still passes and the transfer time of a representative E2EE sync drops measurably.
- **Healthcheck location.** The hardening item "a healthcheck" is met by a compose `healthcheck` per service, not by an image `HEALTHCHECK`: podman's default OCI image format drops `HEALTHCHECK` (with a warning), so it wouldn't be portable across podman and docker. The `web` image ships busybox `wget` for this (`deploy/web/README.md`). Verification moves to M1-AC18 (M1-S6), which now requires every service to be `healthy` before tests start, with a NEG.


## Amendments (2026-12-16, M3-S1 Q5: which init reaps)
**Question** (`docs/test-plans/M3-S1.md` Q5): does "the image runs with a reaping init" (M3-AC2) mean the runtime's init (`podman run --init`, compose `init: true`) or an init baked into the image (tini as `ENTRYPOINT`)?

**Decision: the runtime's init.** The `headless` image does not carry an init of its own.
- **The reaper.** Every way we ship the container sets the init: compose `init: true` (already in `tests/stack/compose.headless.yaml`, asserted by M1-S6 `ac18-compose-static`/`ac18`; M4/M5 carry it into the production compose and the docs). podman's `--init` injects `catatonit` as PID 1, docker's injects `docker-init` (tini).
- **Forgetting the flag is visible, not silent.** As built in M1-S6, the supervisor logs `pidOneWarning` when it is PID 1 (`packages/headless/src/supervisor.ts`, contract `pid1-neg`/`pid1-pos`) and carries on.
  - It doesn't refuse to start. Its own CLI children are direct children that it waits for. The remaining zombie risk is orphans that a CLI child leaves behind (S3), and the warning names it.
  - Refusing to start would break `docker run` users on platforms whose UI has no init switch, for a risk the warning already names.
- **M3-AC2 is read as:** "the container, as run by our compose (`init: true`), has a reaping init as PID 1". `ac2-init` tests exactly that.

**Why not tini in the image:**
- A baked `tini` plus the runtime flag gives two inits. tini then runs as PID 2 and needs `-s` (subreaper) to reap at all. Orphans are re-parented to it rather than to PID 1, so "PID 1 reaps" would no longer describe the container, and `ac2-init`'s assertion would have to change.
- It adds a package to an image we keep minimal (arm64 + amd64), for a case the warning already covers.

**Revisit trigger:** a supported deployment target (M5 catalogs, for example a NAS UI) that can't set an init. Then add `tini -s --` as the `ENTRYPOINT` (MIT licence, AGPL-compatible) and have QA's `ac2-init` accept "PID 1 or the image's subreaper".

**Upgrade impact:** none; no upstream interface is involved.

## Amendment R-M5 (2026-12-26, M5 readiness, given M4 as built)
This is the M5 readiness review, done the same way as ADR-0004 R-M4. I read `docs/backlog/M5.md` (S1–S6) against `docs/delivery/channels.md`, ADR-0006, ADR-0010, the M4 close-out's carry-overs (`docs/test-plans/M4-closeout.md` §4), the M4 milestone decisions (STATUS, 2026-12-26), and `main` at `976b7b9`. The criterion edits are in `docs/backlog/M5.md`.

**1. Readiness per story.**
| Story | Ready? | What changes |
|---|---|---|
| M5-S1 pre-publish gate | **ready after M5-S7** | It checks an MCP npm tarball that doesn't exist yet: `packages/mcp` is `"name": "mcp"`, `"private": true`, and its bin is `.ts` (C-P2). **New story M5-S7** builds that package first. AC2 gains the canonical repo URL rule (STATUS "before M5 pre-publish": `provenance.ts` turns the SSH alias remote into a fake host), and AC1 (a) extends to the replaced upstream binaries and screenshots (`verify` hash-checks). |
| M5-S2 multi-arch images | **ready** | **Owner CI + SE:** non-root `USER` and a read-only rootfs may need Containerfile changes (`deploy/web/`, `packages/headless/`), which are the SE's. AC5's SBOM must list the full production dependency closure (C-P3, §3). New AC for the OCI label precedence (STATUS: "the OCI label set overrides Caddy's labels"). New AC for the `sqlite3` binary (§4). |
| M5-S3 release workflow | **ready after M5-S1, M5-S2 and M5-S7** | AC7 requires the JS bin (C-P2). New AC for release-please's `bootstrap-sha`/`exclude-paths` (STATUS, P-R1). New AC for a reproducible bundle tarball (STATUS: tar metadata). The `release` environment exists before its first real run (§5, A7). It can be built and dry-run without it. |
| M5-S4 deployment files and docs | **ready, with folded items** | C-P1 (TZ passthrough: the close-out says "M5-S1's compose", but the compose file is M5-S4's), C-M1 (already AC8), C-M2 (backup warning), C-Q1 (harness item before the runbook's snapshot restore), Cloudflare Access header stripping (§6), `Cache-Control` on static 404s, and the O4 spike. It needs CI's C-C1 before its new contract folder is sharded. |
| M5-S5 release smoke | **ready** | C-M3 is already AC10's last bullet (R-S8 §2). It also covers the npm package's JS bin (`npx notestead-mcp --help` on both arches) and a check of the SBOM's dependency closure. |
| M5-S6 user smoke | **ready, dependency corrected** | It depends on M5-S5 as well as M5-S4. It runs against the **release candidate's** published images (channels.md §7 Phase 1a: "the user's real-server smoke" is 1a's exit criterion), not local builds. |

**2. Carry-overs folded into stories** (the seven gating ones in bold, the rest noted where a story touches them).
- **C-Q1 (`ac14-i05` diagnostic) → M5-S4** as harness item **M5-H1**: it must land before QA executes the rollback runbook's profile snapshot restore (M5-AC9's QA run). No M5 story bumps the CLI pin.
- **C-P1 (TZ passthrough) → M5-S4,** new **M5-AC19**.
- **C-P2 (JS build of the stdio bin) → new story M5-S7** (M5-AC17). M5-AC7 depends on it.
- **C-P3 (the SDK's transitive packages in the SBOM; `serverVersion`) → M5-AC5 and M5-AC6** (closure rule, §3), and **M5-S7** (`serverVersion` follows `package.json`).
- **C-M1 (`ac10` against `deploy/compose.yaml`) → M5-AC8,** already there. It also gains the note that every front proxy is listed in `TRUSTED_PROXIES`.
- **C-M2 (password warning in the backup guide) → M5-AC9**'s backup bullet.
- **C-M3 (the full `/mcp` path in the release smoke) → M5-AC10,** already there (R-S8 §2).
- **Not gating, but scheduled:**
  - C-Q2 and C-Q4 (M4-H4, `openSidebar`) as **M5-H2**, first in QA's queue, because three hangs cost red runs;
  - C-P7 m3 (no per-request timeout in `data-api-client`) in **M5-S7**, because a published stdio bin must not hang;
  - C-C1 before M5-S4's new contract folder is sharded;
  - C-C3, re-measuring at the first M5 story that adds contract or E2E files.
  - The rest of §4 stays in the backlog, as the close-out says.

**3. The SBOM closure rule (C-P3).** Each image's SBOM, and the npm tarball's (attached to the GitHub Release), lists every package in that artifact's production dependency closure as resolved by `yarn.lock`, with its version. That includes `@modelcontextprotocol/sdk`'s transitive packages. The check compares the SBOM's package set with `corepack yarn info --recursive --json` for the artifact's workspace (production only). A package missing from the SBOM fails, naming it. **NEG:** a fixture SBOM with one package removed fails.

**4. ADR-0009 A4's `sqlite3` gap: built from source in the image's build stage.**
- The gap: `sqlite3`'s install fetches a prebuilt binary from GitHub Releases, and nothing checks its checksum. `yarn.lock` covers the npm tarball, not the binary it downloads.
- **The ruling:** the `headless` Containerfile's build stage compiles it (`npm_config_build_from_source=true` for that one allow-listed install, with the toolchain present only in the build stage). The runtime stage copies the built module. No binary is downloaded at build time, so the only inputs are lockfile-checked tarballs.
  - Native arm64 and amd64 runners build it (M5-AC4). A few minutes per arch are accepted.
- **Rejected:** a pinned sha256 per arch of the prebuilt. That needs maintenance at every `sqlite3` bump for two arches, and it still trusts a third-party build.
- **Verification:** new **M5-AC20**. M1-AC23's binding row stays.
- ADR-0009 A4 gets a pointer to this section.

**5. Every action that needs the user's explicit approval, one at a time.** Steps refer to `channels.md` §10. "Done" items are listed so nothing is repeated.
| # | Action | Who | Blocks |
|---|---|---|---|
| A1 | **EUIPO TMview (or WIPO) check for "Notestead"**, classes 9 and 42 (O1). A **hard precondition** (ADR-0010) | user | the first `release` run (A9), so M5-S3's first real run, M5-S5, M5-S6. Nothing before. Do it now. |
| A2 | **Trademark review of L21** (upstream's Joplin Cloud logo in the sync wizard, nominative use) | user | A9 |
| A3 | Courtesy email to JOPLIN SAS (step 2, recommended at gate 1) | user | nothing (recommended before A12) |
| — | Repo rename and first push | — | **done** 2026-10-05 |
| A4 | Repo description and topics with the unofficial notice (the rest of step 4) | CI, Mode 2 | M5-AC3's review |
| A5 | O3: confirm the npm and Docker Hub accounts `thescriptingguy` are yours, with 2FA on (step 3) | user | M5-S3 (npm) |
| A6 | Actions settings (step 7): allowed actions, read-only token, "allow Actions to create PRs" (release-please) | CI, Mode 2 | M5-S3's first release-please PR |
| A7 | Rulesets (step 8) and security settings (step 9) | CI, Mode 2 | the first `v*` tag (A9) |
| A8 | The `release` environment (reviewer you, branch `main`) and immutable releases (step 10); **then**, as the last action of A8, the repository variable `NOTESTEAD_RELEASES=on` (R-M5-S3 §0, as corrected by addendum 2). Never earlier: a job that names a missing environment makes GitHub create it with no reviewers, so a release run before A8 would publish without the approval gate | CI, Mode 2 | A9 |
| A9 | **First publish, GitHub Releases + GHCR:** approve the `v0.1.0-rc.1` `release` run (step 12; Phase 1a: a pre-release and GHCR exact tags). The run also writes permanent public transparency-log entries (cosign/Rekor) and attestations naming the repository and the release workflow (R-M5-S2 §7) | user | M5-S5, M5-S6 |
| A10 | Make both GHCR packages **public** (step 13, irreversible), after M5-S5's smoke passes on the rc | CI, Mode 2 | M5-S6 (anonymous pull) |
| A11 | Cloudflare: create the tunnel token, and (O4 spike) an Access application on `<host>/mcp` | user (CI opens pages) | M5-S4's O4 spike, M5-S6 |
| A12 | Confirm that your real Joplin Server database is backed up (M5-AC11) | user | M5-S6 |
| A13 | npm bootstrap token into the `release` secret (step 11), **and** the repository variable `NOTESTEAD_NPM=on` (R-M5-S3 addendum 1). Only after the rc (A9, A10) and after the reviewed `chore(release): 0.1.0` config commit is merged | user (token), CI Mode 2 (variable) | A14 |
| A14 | **First publish, npm + MCP Registry:** approve the `v0.1.0` `release` run (Phase 1b; GitHub Release, GHCR floating tags, npm, MCP Registry in one job) | user | the end of M5 |
| A15 | npm trusted publisher, then "require 2FA and disallow tokens" (step 14) | CI, Mode 2; your 2FA | the next npm publish |
| A16 | Revoke the bootstrap token (you) and delete its secret (CI) (step 15) | user + CI | nothing (right after A14) |
| — | Docker Hub (steps 17/17'), Glama and catalogs | — | **Phase 2/3, not in M5** |

**6. Cloudflare Access headers (ADR-0002 rule 3, from STATUS's "before M5-S4" list).**
- Every `web` route that proxies to another service (`/joplin-server`, `/mcp`, `/api`) removes, upstream:
  - `Cf-Access-Jwt-Assertion`;
  - `Cf-Access-Authenticated-User-Email`;
  - `Cf-Access-Client-Id` (missing from today's lists in `deploy/web/Caddyfile`);
  - `Cf-Access-Client-Secret`;
  - the `CF_Authorization` cookie (covered where `Cookie` is already stripped).
- These are Cloudflare's credentials, and no origin service needs them. If O4 introduces Access JWT validation, `web` validates the JWT before it strips the header.
- New **M5-AC18**, with a NEG for each header.

**7. Non-gating rulings from the close-out (C-P4 (3), C-P13 Q7), made now so nobody waits.**
- **C-P4 (3):** a trashed notebook whose parent no longer exists is restored to the **top level** (`parent_id: ""`). Notebooks show at the top level in every app, unlike notes (R-S5 §5), and that is upstream's own `restoreItems` for a folder without `useRestoreFolder`. The result says so: `Notebook <id> was restored to the top level, because its parent notebook no longer exists.` SE, a follow-up row, in any story.
- **C-P13 Q7:** an epoch `due` of `0` is **refused**: `due 0 is 1 January 1970; to clear the due date, pass null. Nothing was changed.` `null` is the documented clear, and `0` is almost certainly a mistake.

**8. Questions only the user can answer** (also in ARCHITECTURE §14.2).
- **O1** (A1): run the TMview check. *Recommendation:* now; it gates the first publish.
- **O4:** how claude.ai connectors authenticate through Access. *Recommendation (unchanged):* the M5-S4 spike first. If static headers are impossible, keep the bearer mandatory for header-capable clients and add an opt-in Access-JWT credential for the tunnel path only, which needs your explicit OK.
- **O22 (new): the first release's scope.** Phase 1a (`v0.1.0-rc.1`) publishes the GitHub pre-release and GHCR only. Phase 1b (`v0.1.0`) adds npm and the MCP Registry. *Recommendation:* as channels.md §7, with no npm or Registry publish of an rc, and Docker Hub left to Phase 2.
- **O23 (new): MCP Registry listing.** The server name `io.github.TheScriptingGuy/notestead`, and the description "Notestead for Joplin (unofficial): MCP server for notes, to-dos, alarms and sync on your self-hosted Joplin Server". The Registry is in preview (F6), and two other Joplin servers are already listed. *Recommendation:* list it in 1b as worded.

**9. Story order.** One heavy job at a time. Light docs work may overlap.
1. **M5-H2** (QA, harness: M4-H4 and `openSidebar`), early, because it makes every later CI run cheaper.
2. **M5-S7** (SE): the MCP npm package.
3. **M5-S1** (CI + SE): the pre-publish gate.
4. **M5-S2** (CI + SE): multi-arch images, SBOM closure, `sqlite3` from source.
5. **M5-S4** (SE), with M5-H1 (QA) before its runbook run. It may start alongside S1/S2 on the SE's side, since it is mostly static files and docs, but its contract run is a heavy job.
6. **M5-S3** (CI): the release workflow, dry-run.
7. **User approvals A1, A2, A4–A8**, then **A9** (the rc run).
8. **M5-S5** (QA): the release smoke on the rc. Then **A10**.
9. **A11, A12**, then **M5-S6** (user): the real-server smoke on the rc.
10. **A13, A14** (v0.1.0), then **A15, A16**.

**Verification:** each story's acceptance criteria in `docs/backlog/M5.md` as amended. The approvals are recorded in STATUS by the orchestrator, one at a time.

## Amendment R-M5-S7 (2026-12-27, M5-S7 rulings: the MCP npm package)
These are QA's eleven questions in `docs/test-plans/M5-S7.md` (RED `d48178c`, plan `73d16e3`), with finding F1. The criterion edits are in `docs/backlog/M5.md` (M5-AC17, and M5-AC1 (f) and (g)). Q1 changes approved names. Q4 is a security fix. None needs a new user decision. Q1 *confirms* the user's O23 wording against the ADRs.

**1. Q1: `mcpName` is `io.github.TheScriptingGuy/notestead`, mixed case. The registry requires it, and the ADRs' lower-case form would be refused.**
- **What the registry does** (source of `modelcontextprotocol/registry`, `main`, read 2026-12-27):
  - Both GitHub login paths build the publish permission from the login as GitHub returns it, with no case folding: `fmt.Sprintf("io.github.%s/*", user.Login)` for the OAuth/PAT path (`internal/api/handlers/v0/auth/github_at.go`) and `claims.RepositoryOwner` for the Actions OIDC path (`github_oidc.go`).
  - The check is a case-sensitive prefix match (`strings.HasPrefix`, `internal/auth/jwt.go` `isResourceMatch`), and the publish handler passes the name through unchanged (`internal/api/handlers/v0/publish.go`).
  - The name regex allows upper case (`internal/validators/validators.go`).
  - So, publishing from `TheScriptingGuy/notestead`'s workflow, only `io.github.TheScriptingGuy/…` matches. channels.md's "all observed names are lower case" reflected owners whose logins are lower case.
- **Ruling:** `mcpName`, `server.json`'s `name` and every doc use `io.github.TheScriptingGuy/notestead`, which is the user's O23 wording. ADR-0004 (Context and Decision), ADR-0006's artifact table and ARCHITECTURE are corrected here. The OCI label *prefix* `io.github.thescriptingguy.notestead.` stays lower case: it is a label-key namespace, not a registry name, and OCI keys are conventionally lower case.
- **channels.md §3.5 and §5** (CI's file) must be corrected by the ci-cd-specialist. M5-S3's dry run must show that the registry accepts the name (`mcp-publisher publish --dry-run`, or the first publish under A14).
- **Test change:** `expectedMcpName` in `tests/support/m5s7.ts` becomes the mixed-case form.

**2. Q2: `repository` is `{ "type": "git", "url": "git+https://github.com/TheScriptingGuy/notestead.git", "directory": "packages/mcp" }`.**
- This is the form `npm publish` normalises to, so nothing is auto-corrected and no warning is printed. npm's provenance check compares the normalised URL with the workflow's repository, and the owner and repo are written in GitHub's own case. `directory` points the npm page at the package's folder. It is harmless to provenance.
- **Test change:** the exact string QA's row requires, plus `directory`.

**3. Q3: the timeout.**
- **Client seam (P1, confirmed):** `createDataApiClient({ …, timeoutMs? })`. A request whose headers and body haven't both arrived within `timeoutMs` rejects with `DataApiTimeoutError extends DataApiUnreachableError`. Its message names the method, the path without the query, and the timeout.
- **No client-wide default.** When `timeoutMs` is absent, there is no timeout. In-process callers (the HTTP MCP server and the gateway) talk to the CLI on loopback inside `withApi`. Their waits are already bounded by `CYCLE_QUEUE_TIMEOUT` and the gate. Aborting a slow CLI write there (a 7 MiB attachment on the Pi) would leave half-made state for no gain. They get a timeout only by a later ruling.
- **stdio (P2, changed):** `NOTESTEAD_DATA_API_TIMEOUT`, in **whole seconds** like every other duration setting (ADR-0003 A7 §1, R-S6 §7). Digits only, **1–600**, default **120**. Anything else exits 64 naming the variable.
  - **Why 120:** stdio may target Notestead's gateway, which holds a request through a cycle for up to `CYCLE_QUEUE_TIMEOUT` (at most 90 s) and then answers its own 503. The stdio timeout must outlast that by a margin (ADR-0003 A21's rule), so the user sees the gateway's "syncing; retry" text rather than a timeout.
- **Test change:** rows that set `NOTESTEAD_DATA_API_TIMEOUT_MS=1500` use `NOTESTEAD_DATA_API_TIMEOUT=1` or `2`, with the timing bounds scaled. Add a default row (unset → 120 s, asserted through `stdioConfig`, not by waiting) and range rows (`0`, `601`, `1.5`, `1500ms` exit 64).

**4. Q4 / F1: the workspace client is bundled into the build (option (a)). Internal names can never resolve from the registry.**
- **The build bundles our own workspace code** (`packages/mcp`'s sources and `data-api-client`) into the published JavaScript. The third-party runtime packages stay real, exactly pinned `dependencies` of `notestead-mcp`, so `npm install`, `npm audit` and the SBOM see them:
  - `@modelcontextprotocol/sdk`;
  - `entities`, which moves to `notestead-mcp`'s `dependencies` because the bundle now holds the code that imports it.
- `data-api-client` becomes a `devDependency` of `packages/mcp` (QA's `sp03` already counts `devDependencies`).
- **Rejected:**
  - (b) `bundleDependencies` relies on the workspace being physically under `packages/mcp/node_modules`, which yarn's hoisting doesn't promise, and it ships a second manifest named `data-api-client`.
  - (c) publishing the client under a name of ours adds a second package to secure and maintain for no user benefit.
- **Hardening inside the repo:** every dependency on one of our workspaces uses the `workspace:*` range (`packages/headless` → `notestead-mcp`, `packages/mcp` → `data-api-client`, …), never a plain `0.0.0`. Yarn then refuses to fetch such a name from the registry, so F1 can't happen in our own installs either.
- **The packed manifest's `dependencies`, `optionalDependencies` and `peerDependencies`** name no workspace of ours. New **M5-AC1 (g)** checks it, with F1 as its NEG. `pk03` stands.

**5. Q5: esbuild bundles the bin into `packages/mcp/dist/notestead-mcp.js`. The headless image keeps running the TypeScript sources.**
- **Tool:** `esbuild` (MIT, AGPL-compatible), pinned exactly as a root `devDependency`. It is a bundler, which `tsc` is not (§4 needs one). Its platform binary comes from its `optionalDependencies` and works with install scripts off (ADR-0009 A4); the M5-S7 rows prove it on both arches.
- **Output:** one ESM file, `platform: node`, `target: node22`, with `@modelcontextprotocol/sdk` and `entities` marked external. The first line is `#!/usr/bin/env node`. No source map: the source offer is the repo (ADR-0010). `dist/` is gitignored and built from `prepack`.
- Type checking stays `tsc --noEmit` (the existing lint/type step). esbuild only strips types.
- **The headless image** still imports `notestead-mcp`'s TypeScript sources through its workspace `exports`. Node runs them with type stripping, as it does now (`exports: ./src/index.ts` stays in the *workspace* manifest). The published manifest differs (§10).

**6. Q6: the release packs with `corepack yarn pack`, and publishes that tarball with `npm publish <tgz>` (channels.md's npm row).**
- `yarn pack` runs the workspace's own `prepack`, rewrites `workspace:` ranges and applies `publishConfig`. `npm pack` does none of the last two. One packer means the tested tarball is the published one.
- **Test change:** QA's `npmPack` helper switches to `corepack yarn pack` (one line). M5-AC17's text changes from `npm pack`.

**7. Q7: `serverVersion` is read at run time (P7 confirmed).** The code reads `new URL('../package.json', import.meta.url)`, which resolves to `packages/mcp/package.json` from both `src/` and `dist/`, and takes its `version`. The headless image and the npm package then report the same lockstep version that release-please writes. `sv02` stands.

**8. Q8: `check:prepublish` (M5-S1, CI) gains its own rules. QA's `checkInstalledBin` stays the test oracle.**
- **M5-AC1 (f):** the npm tarball installs into an empty directory with the registry *and* no workspace available, and `notestead-mcp --help` and `--version` run with `NODE_OPTIONS=--no-experimental-strip-types`. The tarball holds no `.ts` file the bin imports.
- **M5-AC1 (g):** see §4.
- CI implements these in `packaging/checks/` without importing `tests/**`, so product gate and test oracle stay independent (strategy: never share the judge with the judged). QA's P9 stands.

**9. Q9: `--help` as P5, plus `--version`.**
- `--help` prints usage to stdout and exits 0, without reading configuration or stdin. The usage names the bin, `NOTESTEAD_DATA_API_URL`, `NOTESTEAD_DATA_API_TOKEN` / `_FILE`, `NOTESTEAD_DATA_API_TIMEOUT`, `NOTESTEAD_TIMEZONE`, `NOTESTEAD_ALLOW_REMOTE_LINKS` and `NOTESTEAD_ALLOW_PERMANENT_DELETE`.
- `--version` prints exactly the package version and a newline, and exits 0, under the same conditions. M5-AC10's smoke uses it.
- Any other argument prints usage to stderr and exits 64.
- **Test change:** add the `--version` row, the unknown-argument row, and the extra variable names in `h01`.

**10. Q10: the published package is bin-only.**
- The packed manifest has `bin` (the built `.js`) and no `main`. Its `exports` is exactly `{ "./package.json": "./package.json" }`, so §7's read works and nothing can import a TypeScript entry or a dangling path. The workspace manifest keeps `main`/`exports` → `./src/index.ts` for headless.
- The mechanism is the SE's: yarn `publishConfig` if it can express this, otherwise a `prepack`/`postpack` pair that rewrites and restores the manifest.
- **Test change:** add a row on the packed manifest (no `main`; `exports` as above; no `.ts` path in any field). Its control is the workspace manifest, which still names `./src/index.ts`.

**11. Q11: the stdio timeout text.**
- `the Joplin Data API at <origin> did not answer within <n> s; the call may or may not have been applied. Check that Joplin is running (or raise NOTESTEAD_DATA_API_TIMEOUT), and read before you retry a write.`
- `<origin>` is the URL's scheme, host and port: never its path, query or credentials, and never the token. The text has no `Nothing was changed.`, because a write may have reached the server.
- **Test change:** the rows may assert the exact text.

**Tests that change (QA):**
- §1 `expectedMcpName`;
- §2 `repository`;
- §3 the variable, its unit and its default and range rows;
- §6 the packer;
- §9 `--version` and the unknown argument;
- §10 the packed-manifest row;
- §11, optionally the exact text.

§4, §5, §7 and §8 change no existing row. They add M5-AC1 (f)/(g) for M5-S1.

**R-M5-S7 §12 (added 2026-12-27, QA's F3 in the final VERIFY on `193d58f`, and carry-over C-S7-1).**
- **F3:** §4 made `data-api-client` a `devDependency` of `notestead-mcp`. The `headless` image runs `notestead-mcp`'s TypeScript sources after `yarn workspaces focus --production headless`, which drops devDependencies. `packages/mcp/src` then can't resolve `data-api-client` (ERR_MODULE_NOT_FOUND), and CI's `contract a`/`b` and `e2e` fail on both arches. `headless` declaring the client itself doesn't help: Node resolves from `packages/mcp/src`. Two invariants must both hold:
  - (I1) the published tarball names none of our workspaces (F1);
  - (I2) the image installs production dependencies only, and works.
- **Ruling: `data-api-client` stops being a separate workspace. Its sources move into `notestead-mcp`, exported under the subpath `notestead-mcp/data-api-client`.**
  - **Move:** `packages/data-api-client/src/*` (the client, `asciiJson.ts`, `urlNormaliser.ts`, their tests) goes to `packages/mcp/src/data-api-client/`.
    - The workspace manifest's `exports` gains `"./data-api-client": "./src/data-api-client/index.ts"`.
    - `entities` is already a `notestead-mcp` dependency.
    - `packages/data-api-client` and its manifest are deleted, and `yarn.lock` follows.
  - **Importers:**
    - `packages/mcp` imports the client relatively, inside its own package;
    - `packages/headless` (`gateway.ts`) imports `notestead-mcp/data-api-client`. `headless` already depends on `notestead-mcp` in `dependencies`, so (I2) holds with a plain production focus;
    - the dependency direction is unchanged: headless → mcp, never back.
  - **Published manifest:** `publishConfig.exports` still exposes only `./package.json` (§10), so the subpath is not public API. The bin bundles the client from relative imports. No internal package name exists to leak, so (I1) holds by construction, with `pk03`/`pj` and M5-AC1 (g) as guards.
  - **What stays true:** R-M4's "one client for the Data API" is now one *module* (`notestead-mcp/data-api-client`), and every rule tied to it still applies:
    - the token per call;
    - ASCII-only bodies (ADR-0013);
    - the `POST /notes` guard (M4-AC8);
    - the shared A16 normaliser (R-M4 §6, `nz01`/`nz02`: "outside `packages/headless`" still holds).
- **Rejected:**
  - a non-`--production` focus in the image: dev tools such as esbuild and TypeScript would enter the runtime image, against M5-AC4's minimal non-root image;
  - a cross-package relative import (`../../data-api-client/src`): it bypasses the manifests that `sp03` and the SBOM closure (R-M5 §3) read;
  - running the built bundle in the image: a second build artifact inside the image, and the HTTP server isn't in the bin bundle;
  - a generated staging manifest for packing: it reimplements `yarn pack` (§6) and could drift from the workspace manifest;
  - a scoped name of ours (`@notestead/…`): the packed tarball would still name it, and it would need an npm org (a user action).
- **Guard row (QA, as proposed):** a fast static row, run in the unit layer. Every bare specifier imported by a non-test file under `packages/mcp/src`, `packages/mcp/bin` and `packages/headless/src` must be one of:
  - a Node builtin;
  - the package's own name or subpath;
  - a name in **that** workspace's `dependencies`, never only in its `devDependencies`.
  - **NEG:** a fixture workspace that imports a name it lists only under `devDependencies` fails, naming the file and the specifier.
  - The real proof is still CI's `contract a`/`b` and `e2e`, green on both arches on the fix commit.
- **QA's rows that change:** every test that imports `data-api-client` (14 files under `tests/`, listed by `git grep -l data-api-client tests`) imports `notestead-mcp/data-api-client`. That is a mechanical edit. `sp03`'s package list loses `data-api-client`, and `nz01`'s "one source file outside `packages/headless`" still holds. The m5-s7 `pj`/`pk` rows stand. Add the guard row.
- **C-S7-1, scope confirmed as QA wrote it.** The HTTP MCP server's `serverInfo.version` must equal `notestead-mcp`'s `package.json` version, and not the constant `0.1.0`.
  - The supervisor reads `notestead-mcp/package.json`'s `version` once at start, and passes it to `createMcpServer` as the bin passes it to `createSdkServer`. The SE chooses the mechanism; the Jest CommonJS transform rules out `import.meta` in shared code.
  - **Owner SE.** It must merge before M5-S3's first real `release` run (A9). M5-S3 lists it as a dependency.
  - **Rows:** QA's `ht-sv` (unit: the supervisor's `/mcp` `initialize` answers the manifest's version, with a rewritten-version control) and one assertion in M5-AC10's release smoke through `web`'s `/mcp`.
  - It may land in M5-S7 if the SE is already in the file for F3. Otherwise it is a separate small story before M5-S3.

## Amendment R-M5-S1 (2026-12-27, M5-S1 rulings: the pre-publish gate)
These are QA's ten questions in `docs/test-plans/M5-S1.md` (RED `b1e5ef7`, plan `e66b87e`). Q1–Q6, Q9 and Q10 confirm QA's provisional readings, with precisions. Q7 and Q8 change them. The product gaps QA notes are M5-S1 work, not new questions: there is no `LICENSE` in the bundle or the `web` image, and no AC2 labels on the images. The criterion edits are in `docs/backlog/M5.md`.

**1. Q1: the gate lives in `packaging/checks/`, started by the root `check:prepublish`, and imports nothing from `tests/**`. Confirmed.** It may reuse product code: for example `web-build`'s `upstreamIconHashes`, which reads git, and `ourSource`. It does so only through a workspace's declared export and a declared dependency of the root manifest, never through a relative path into `packages/*/src`. That is the same rule R-M5-S7 §12's static guard applies. If `web-build` doesn't export a function the gate needs, the SE adds the export. The *judgement* (which rule fails, and why) is the gate's own code.

**2. Q2: images are checked as OCI archive files (G1). Confirmed.** The release checks the exact bytes it pushes: buildx `--output type=oci,dest=…`, or `podman save --format oci-archive`. No registry or container engine is needed in the integration layer.

**3. Q3: upstream hashes are read at the pin through git, as `web-build verify` already does. Confirmed.**
- The default source is a blobless clone of `laurent22/joplin`, fetching only the blobs of rule (a)'s paths at `web.commit` from `upstream/joplin-version.json`. `--upstream-repo` and `--upstream-commit` override it.
- Nothing upstream, and no list of hashes, is committed. A committed list would be a second source of truth for the pin.
- The fetch is a network step of the release job, retried like C-Q10's fixture fetch (bounded, never on 404). If upstream can't be reached, the gate **fails**: `upstream unreachable: … after N attempts`. It never passes by skipping rule (a).

**4. Q4: one image recipe owned by CI, with the labels declared in the Containerfiles (both, as split by owner).**
- **SE (`deploy/web/Containerfile`, `packages/headless/Containerfile`):** each declares `ARG` + `LABEL` pairs for every AC2 label:
  - `org.opencontainers.image.source`, `.revision`, `.licenses`, `.version` and `.description` (the unofficial notice, §5);
  - `io.github.thescriptingguy.notestead.upstream-web-ref`, `.cli-version`, `.joplin.minor`.

  An `ARG` has no default that could look valid. An empty value leaves the label empty, and the gate fails it.
- **CI (G6, `packaging/images/`):** one recipe computes the values from one source and passes them as build arguments: `git rev-parse HEAD`, `upstream/joplin-version.json`, the release version and the canonical repo URL. The release workflow and the contract rows `rc01`–`rc03` both call it, so the rows test the release build.
- This also settles R-M5 §1's label precedence. Our `LABEL`s come after `FROM`, so they override Caddy's. The gate checks the values, so a base label can't pass for ours.
- **Rows:** `rc01`–`rc03` call the G6 recipe as QA assumed. No change.

**5. Q5: `LICENSE` and the notice, per artifact.**
| Artifact | `LICENSE` (AGPL-3.0-or-later, byte-equal to the repo's) | The unofficial notice |
|---|---|---|
| npm tarball | `package/LICENSE` | README and `description` |
| bundle tarball | at its root (it is published alone as a release asset) | `source.html` |
| `web` image | `/licenses/LICENSE`, plus the bundle's copy at the web root, served as `/LICENSE` | `org.opencontainers.image.description` and `source.html` |
| `headless` image | `/licenses/LICENSE` | `org.opencontainers.image.description` |

`/licenses/LICENSE` is the path channels.md §11 names. ADR-0010's list gains the bundle. **Rows:** `bu-b`, `wi-b` and `hi-b` check these paths. If QA's rows used another image path, `/licenses/LICENSE` is the one to check.

**6. Q6: the source offer names `https://github.com/TheScriptingGuy/notestead`, unless `NOTESTEAD_SOURCE_REPO` is set. The gate accepts only the canonical URL. Confirmed.**
- `NOTESTEAD_SOURCE_REPO` must be an `https:` URL with no user info, query or fragment. Anything else stops the build, naming the variable.
- A fork that publishes configures its own gate (out of scope).
- **Rows:** `su01`–`su04` stand.

**7. Q7 (C-S7-4): an unreadable or invalid `notestead-mcp` `package.json` makes the supervisor exit 64 before any CLI start, naming the path.**
- "Invalid" means: no file, not JSON, or a `version` that isn't a non-empty string.
- **Why exit, not log:** the manifest is part of the same installed image as the code that reads it, and the entry point always passes its path. An unreadable one means a broken image, which should fail at once and loudly, as `mo04`'s start refusals do, not serve with a wrong version.
- The **`0.1.0` constant is removed.** There is no fallback version anywhere: the stdio bin also exits 64 on the same condition, and `createMcpServer`/`createSdkServer` require `version` (a missing one is a type error, and an empty one throws).
- **Rows:** `ht-sv03`–`ht-sv05` become "exit 64 before any CLI start, the message naming the path; no `/mcp` listener", with the readable manifest as the control. `ht-sv-c` stays the image-level proof.

**8. Q8: the bundle stays zstd. The release asset name is set at upload by M5-S3.**
- `web-build package` keeps writing `web-bundle-<web tag>.tar.zst`. It is what is built, verified and reproduced (R-M5 §1), and recompressing it would make a second artifact.
- ADR-0006's table changes to `notestead-web-bundle-X.Y.Z-joplin<web tag>.tar.zst`.
- M5-S3 renames on upload, before computing the release's `SHA256SUMS` (the bundle's inner `SHA256SUMS` names inner files, and doesn't change).
- **Rows:** M5-S1's (d) rows judge whatever name they're given, as QA assumed. M5-S3's rows assert the table's name.

**9. Q9: "bare joplin". QA's reading is confirmed, stated exactly.**
- The values are lower-cased and split into segments:
  - an npm name on `/`, after dropping a leading `@`, so the scope is a segment;
  - a file name as one segment;
  - an image reference's repository path on `/`. The registry host is excluded, and the tag and digest are not checked.
- (d) fails when any segment **starts with** `joplin`. So `@joplin/x`, `joplin-x` and `ghcr.io/joplin-fan/x` fail, while `notestead-joplin`, `x-joplin3.7` and the tag `joplin3.7` pass.
- **Rows:** QA's rows stand.

**10. Q10: an upstream icon in any layer blob fails, even when an upper layer deletes it. Confirmed.** The blob is what is distributed and what anyone can extract. The failure names the layer digest and the path. The fix is to never add the file, not to whiteout it.

**channels.md §3.5 and §5's lower-case `mcpName`:** no objection. The ci-cd-specialist corrects it to `io.github.TheScriptingGuy/notestead` in this story (R-M5-S7 §1).

**Rows that change:** §7 (`ht-sv03`–`ht-sv05` → exit 64), and §5 if the image `LICENSE` path differs from `/licenses/LICENSE`. The rest stand.

**R-M5-S1 addendum (2026-12-27, QA's Q11–Q13 on `b7bde33`).**
- **Q11: the final label list is the eleven QA's rows use. §4's three custom names were wrong and are replaced.**
  - The five standard labels: `org.opencontainers.image.source`, `.revision`, `.licenses`, `.version` and `.description`.
  - The six custom labels, from this ADR's versioning section and channels.md §6: `io.github.thescriptingguy.notestead.joplin.web-ref`, `.joplin.web-tag`, `.joplin.cli-version`, `.joplin.minor`, `.joplin.server-tested` and `.joplin.sync-version`, all taken from `upstream/joplin-version.json`.
  - M5-AC12's "`joplin.minor` label" is the fourth of these. §4's `upstream-web-ref`, `cli-version` and `joplin.minor` (written without the `joplin.` group) are void.
  - Both images carry all eleven. The gate fails a missing or empty one.
- **Q12: confirmed.** A `package.json` that isn't JSON makes Node itself refuse the package scope, with exit 1, before the stdio bin's code runs. So the stdio rows cover only the cases the bin can see (a missing file, or a missing or empty `version`). The non-JSON case is left to the supervisor rows. No product workaround: the bin can't run earlier than Node's loader.
- **Q13: no. The supervisor reads, and may refuse on, `notestead-mcp`'s manifest only when MCP is enabled** (`MCP_ENABLED=true`). The version feeds only `/mcp`'s `initialize`. With MCP off, the read doesn't happen, so a broken manifest neither stops nor delays the Data API, the gateway or sync. The rows' exit-64 case runs with MCP on. The control is the same broken manifest with MCP off: the supervisor starts and serves `/healthz`.

## Amendment R-M5-S2 (2026-12-27, M5-S2 rulings: multi-arch images)
These are QA's ten questions in `docs/test-plans/M5-S2.md` (RED `aa29c24`, plan `3ebb8ee`). The hard constraint holds throughout: **nothing in M5-S2 pushes, signs into a public log, or publishes.** The first publication of any kind is the user's approval A9 (R-M5 §5). The criterion edits are in `docs/backlog/M5.md`.

**1. Q1: `check:image` subcommands in `packaging/checks/`, separate from `check:prepublish`. Confirmed.** They run per arch in `images.yml` before the merge. `check:prepublish` runs on the release's artifacts.

**2. Q2: strict. Every `org.opencontainers.image.*` label a base image sets must carry our value.**
- "Caddy" with the vendor "Light Code Labs" on our image misdescribes it, which is R-M5 §1's concern. So both Containerfiles also declare, through the same `ARG`/`LABEL` mechanism and the same CI recipe (R-M5-S1 §4), these four labels:
  - `title`: `Notestead web for Joplin (unofficial)` / `Notestead headless for Joplin (unofficial)`;
  - `vendor`: `TheScriptingGuy`;
  - `url`: `https://github.com/TheScriptingGuy/notestead`;
  - `documentation`: `https://github.com/TheScriptingGuy/notestead#readme`.
- The rule is general: any other `org.opencontainers.image.*` key a future base adds must be overridden too (for example `created`, from `SOURCE_DATE_EPOCH`).
- The M5-S1 gate's eleven required labels are unchanged. The strict rule is M5-S2's `check:image` rule.
- **Rows:** `bl03` and `bl04` stand as written.

**3. Q3: a pinned external scanner, gitleaks, plus a small path rule of ours.**
- **Why external:** reuse first. gitleaks (MIT, AGPL-compatible) maintains hundreds of token rules, and an in-house pattern set would be a second, weaker copy.
- **How:**
  - gitleaks is pinned by version and by the sha256 of its release archive per arch, verified before use;
  - it runs `--no-git --redact` over every extracted layer (deleted files included, as R-M5-S1 §10), and over the image config's `Env` and `history`, which are written to files;
  - a finding names the layer digest or config field and the path. The value is never printed (`--redact`).
- **Our own path rule** covers what content rules miss: a file named `.env` or `.env.*`, `id_rsa`/`id_ed25519`/`id_ecdsa`, or `*.pem`/`*.key` holding a `PRIVATE KEY` block.
- **The allow-list** is gitleaks' fingerprint file plus a committed `packaging/checks/secret-allowlist.json` with path, sha256 and reason per entry, reviewed like code. Test keys inside `node_modules` go there by fingerprint, never by directory.
- **Rows:** QA's NEG fixtures (the PEM key, the npm, GitHub and AWS tokens, `.env`, `Env`, `history`) stay as inputs. The rows read the finding's place from the combined output (`gitleaks:<rule>` or `path:<rule>`) instead of an in-house tag. Each fixture value must not appear in the output.

**4. Q4: one SBOM source, BuildKit's SPDX attestation, from a pinned generator.**
- Every per-arch build runs with `--attest type=sbom,generator=<buildkit-syft-scanner>@sha256:…` and `--attest type=provenance,mode=max`. The generator image is pinned by digest.
- `check:image sbom` reads the attestation in the archive. M5-S3's release SBOM assets are **extracted from those attestations**, not from a second syft run, so what is attached is what each image carries.
- QA's `packaging/images/sbom.ts` second-scanner path is dropped.
- **Consequence:** BuildKit attestations need buildx, which GitHub's runners provide and the Pi's podman doesn't. So the SBOM rows are CI rows on both arch runners, and the Pi runs the rest.
- **Rows:** the contract row that called `sbom.ts` reads the attestation instead.

**5. Q5: QA's closure definition is confirmed.**
- It covers production `dependencies` and `optionalDependencies`, following `workspace:` dependencies into their own production dependencies.
- Workspaces themselves are not required. Packages excluded by `yarn.lock` `conditions` for the platform are not required. Extras are allowed.
- It applies to `headless` (and to the npm tarball, in M5-S3). `web` installs nothing from `yarn.lock`, so it needs its SBOM attestation only, which also lists Caddy's Go modules.

**6. Q6: the merge writes the multi-arch index into a local OCI archive. No remote registry is used.** The recipe chooses `podman manifest` to `oci-archive:`, or a job-local registry on `localhost` that is discarded with the job (not publishing). `check:image index` reads that archive. M5-S3 pushes an index built from the same per-arch archives, by digest.

**7. Q7: signing and attestation upload move to M5-S3's `publish` job. Verification is M5-S5's.**
- **What counts as publishing:**
  - keyless `cosign sign` writes a certificate and signature to the public Rekor log, permanently;
  - `actions/attest-build-provenance` writes to GitHub's attestation store;
  - pushing the BuildKit attestations goes to the registry.
- **M5-S2** generates the SBOM and provenance attestations into the local archives, checks them (`ix-s*`), documents the verification commands (`doc01`), and proves that `images.yml` signs, pushes and uploads nothing (`wf08`, with `id-token: write` absent from its permissions).
- **M5-S3** signs (cosign keyless, OIDC) and uploads attestations in the `publish` job, under the `release` environment, after the same per-arch digests are pushed.
- **M5-S5** runs `cosign verify` (the identity regexp in channels.md §11) and `gh attestation verify` on the published images, which is M5-AC10's third bullet.
- **Against R-M5 §5:** the first Rekor entries and attestation uploads happen in the A9 run (`v0.1.0-rc.1`), which already needs A1, A2 and A5–A8. The approval list is unchanged. A9's text gains one sentence for the user: *the run also writes permanent public transparency-log entries naming the repository and the release workflow.*
- **The verification doc** goes in `docs/delivery/verify-images.md` (ci-cd), linked from the README in M5-S4. Confirmed.
- **M5-AC5 is reworded** accordingly: signing leaves M5-S2 for M5-S3, as new M5-AC21.
- **Rows:** none change. M5-S3's and M5-S5's plans add theirs.

**8. Q8: the build stage sets `YARN_ENABLE_INLINE_BUILDS=1`. Confirmed.**
- The build log must show `sqlite3`'s node-gyp compile, and no `prebuild-install` or `node-pre-gyp` download (no `https://github.com/…/releases/download/…` fetch).
- In-image evidence is not required, so a slimmer image may drop `build/config.gypi`.

**9. Q9: the read-only rootfs is proven by running (`ru01`). Confirmed, with one precision.**
- Each Containerfile declares the paths that must stay writable, as `VOLUME`s or a documented tmpfs list:
  - `headless`: `/data`, `/tmp`;
  - `web`: Caddy's `XDG_DATA_HOME` and `XDG_CONFIG_HOME`, `/tmp`.
- `ru01` runs each image with `--read-only` plus exactly those mounts, and the image works.
- M5-S4's compose file sets `read_only: true` with the same list.

**10. Q10: a numeric, non-zero UID. Confirmed.** The GID may be any number (`1000:0` passes), and a user name fails even when it maps to a non-zero UID, as Kubernetes `runAsNonRoot` requires.

**Rows that change:** §3 (the scanner rows read gitleaks' or the path rule's place, and the fixtures stay); §4 (the `sbom.ts` contract row reads the attestation). The rest stand.

## Amendment R-M5-S4 (2026-12-27, M5-S4 rulings: deployment files and operator docs)
These are QA's six questions in `docs/test-plans/M5-S4.md` (`fcb8f4f`). Two constraints hold throughout: no row uses real Cloudflare credentials or the user's Joplin Server, and nothing is published before M5-S3 and the user's approvals (R-M5 §5).

**1. Q1: ADR-0012 alternative G is adopted for the user's compose file. `web` gets fixed addresses on `backend` and `frontend`.**
- **Why:** podman 4.x with aardvark-dns 1.4.0 is still the default on Ubuntu 24.04 and Debian 12 (L23), so it is common among self-hosters. Today the L23 workaround leaves the names `web` (used by `headless`) and `cloudflared`'s route to `web` uncovered. `cloudflared` already has a fixed `frontend` address (Decision, TLS), so fixed addressing is not new to this file.
- **What:**
  - `backend` and `frontend` get `ipam` subnets;
  - `web` gets a fixed `ipv4_address` on each, and `cloudflared` keeps its own;
  - the subnets and addresses come from `.env` variables with documented defaults (`BACKEND_SUBNET`, `WEB_BACKEND_ADDRESS`, `FRONTEND_SUBNET`, `WEB_FRONTEND_ADDRESS`, `CLOUDFLARED_ADDRESS`). The defaults are in a range podman doesn't allocate by default, and are overridable when they collide with a network the user already has.
- **What uses the addresses:** `headless` reaches `web` by its `backend` address (the compose file passes it), and the README tells the user to set the tunnel's public-hostname service to `http://<WEB_FRONTEND_ADDRESS>:8080`. The names still work; the addresses only avoid the lookup.
- **L23's README text changes:** with these defaults, `web` and the tunnel route are covered too. Only `JOPLIN_SERVER_URL` still needs the IP workaround on podman 4.x.
- **The ADR-0012 harness rejection stands.** The *test* stacks keep using names, so CI still sees the defect class. Only the shipped file pins addresses.
- **Rows:** QA adds the D1 sub-rule (fixed `ipv4_address` for `web` on both networks inside `ipam` subnets, overridable like I2) and the R8 variant (the new L23 text). A collision row is a static check: an override `.env` with another subnet renders a valid config.

**2. Q2: `tests/contract/m5-s4/` goes to shard `e`.** By the map's rule (ci-step-budgets.md: the shard with the lowest measured step time), `e` is far the lowest at about 5.5 to 7 min. An m3-s9-sized file keeps it well under the 70-minute re-shard trigger. The ci-cd-specialist adds the entry in this story (G7's pattern). It re-measures `e` on the merging run, and if `e` ever exceeds 70 min the trigger applies as usual. `CS-04`/`CS-06` go green with the entry.

**3. Q3: QA's no-token scope is confirmed.**
- CI covers:
  - `--profile tunnel config` inspection (`cf02`);
  - M1-AC11's behaviour through a fixture peer at `cloudflared`'s fixed address (`tm01`);
  - a fixture token file that nothing reads.
- **No row starts `cloudflared`.** A fake token proves only a failed dial, and it would contact Cloudflare from CI. The contract stack's egress is the same `internal` `backend` network, and no fixture may name a Cloudflare host. The real-tunnel run and the O4 spike are a manual step after A11, recorded in VERIFY and repeated in M5-S6.

**4. Q4: the README names a Cloudflare Access application on `<host>/mcp` with a *Service Auth* policy and a service token for header-capable clients, now.**
- Claude Code and Claude Desktop can send `CF-Access-Client-Id`/`CF-Access-Client-Secret` and our bearer together, so that path needs no O4 decision.
- **claude.ai connectors** get one README line, until O4 is decided: *pending: see O4; not yet supported through the tunnel*. When the user decides O4 (before M5-S6 step 5), the README gains that section, and R10 gains its policy type.
- `web` strips the Access headers before `/mcp` (M5-AC18), so the bearer token remains our only credential, as ADR-0008 requires.
- **Rows:** R10 adds "Service Auth" (or "service token") to its required text.

**5. Q5: the ci-cd-specialist installs Docker Compose v2 where a runner lacks it. There is no x64-only exception.**
- arm64 is first-class. The install is the official `docker/compose` release binary for the runner's arch, pinned by version and sha256, installed as a CLI plugin in the job, and skipped when `docker compose version` already reports v2.
- `ds02` and the docker `cf*` rows run on both runners.

**6. Q6: yes. A rollback between two local builds pinned by image digest is acceptable AC9 review evidence before anything is published, with one follow-up.**
- QA builds the images at two commits (A, then B), deploys B, and rolls back to A by `image@sha256:<digest>` exactly as the runbook says. That includes the profile snapshot restore (after M5-H1 lands) and the browser "clear site data and re-sync".
- The only step this can't exercise is the runbook's **pull** by digest from GHCR. That one step is re-run against the published rc images after A9/A10, in M5-S5 (a short row: pull by digest, start, healthy), and recorded in VERIFY.

**Rows that change:**
- §1 (QA's new D1 sub-rule and R8 variant, plus the L23 text);
- §2 (the shard entry);
- §4 (R10's policy-type text);
- §6 (one M5-S5 row for the pull step).

§3 and §5 change no rows.

**R-M5-S4 addendum (2026-12-27, the SE's disputes D2 and D3 on `199b9b2`, and the MCP overlay).**
- **D2: the E2EE master password secret moves to an overlay, `deploy/compose.e2ee.yaml`, like MCP's (direction (a)). The base `deploy/compose.yaml` never mounts `e2ee_master_password`.**
  - **Why not (b), an empty file meaning "no E2EE":** it would turn ADR-0003 A9 §5's fail-closed rule into a silent one. A user who means to set the password and leaves the file empty would get a stack that syncs but serves encrypted items, with no error. Rejected.
  - **Why not (c), E2EE required in the base file:** compose can't make a mounted `file:` secret optional. A user whose account has no E2EE would have to edit the shipped file, and an edited file goes stale at the next upgrade. Removing the secret through an overlay needs compose's `!reset`, which we can't rely on across `docker compose` and `podman-compose`. Adding through an overlay works in both.
  - **Why (a) is safe:** forgetting the overlay with an E2EE account is loud. The supervisor can't decrypt and reports `degraded` with reason `e2ee-password` (ADR-0003 A9 §4), so `/healthz` answers 503 and `/status` names it. Nothing is silently half-working.
  - **The README** makes E2EE the documented default path, because Notestead is meant for E2EE accounts and the user's own account has E2EE (M5-S6). The first command shown is `… -f deploy/compose.yaml -f deploy/compose.e2ee.yaml up -d`. Accounts without E2EE drop the overlay, and the README recommends turning E2EE on.
  - **Rows:**
    - QA's D2 rule changes: the base mounts no `e2ee_master_password`, and `compose.e2ee.yaml` mounts it into `headless` only;
    - the podman rows run the base with `user1` (no E2EE) and reach `ready`;
    - one row runs base plus overlay against an account the harness seeds with E2EE (as `seedDevice` does), reaching `ready` with a decrypted note readable through the gateway or `/status`;
    - **NEG:** the E2EE account with the base alone reaches `degraded` / `e2ee-password`, never `ready`.
  - M5-S6 uses the overlay.
- **The MCP overlay `deploy/compose.mcp.yaml` is accepted.** Same reason: the `mcp_token` secret file must exist when mounted, and MCP is opt-in (`MCP_ENABLED`, default off). The overlay sets `MCP_ENABLED=true` and mounts `mcp_token`. `MCP_PUBLIC` stays an `.env` setting (M5-AC14). Overlays combine: `-f compose.yaml -f compose.e2ee.yaml -f compose.mcp.yaml`. The deploy-file check covers each overlay alone with the base, and all three together.
- **D3: no objection to `198.18.240.0/24` and `198.18.241.0/24`.** RFC 2544's benchmarking range stays clear of podman's and docker's pools and of typical LANs. One README note: some proxy or VPN tools use `198.18.0.0/15` for "fake-IP" DNS (Clash, sing-box, Surge). A bridge's own `/24` route is more specific and wins on the host, but a user running such a tool should override `BACKEND_SUBNET`/`FRONTEND_SUBNET` (R-M5-S4 §1). No row change.
- **D1** is QA's (the harness's secret file modes). No ruling is needed.

**R-M5-S4 addendum 2 (2026-12-27, QA's privacy finding from the M5-H1 root cause: `trackLocation`).**
- **Facts at the pins.**
  - `trackLocation` defaults to `true` (`upstream:packages/lib/models/settings/builtInMetadata.ts:1296`, `cli-v3.7.1`). With it on, `Note.updateGeolocation` fetches `https://ipwho.is/` (`upstream:packages/lib/geolocation-node.ts:29-30`, `v3.7.21`), which sends the host's IP to a third party.
  - **CLI:** only the `mknote`, `mktodo` and `cp` commands call it (`upstream:packages/app-cli/app/command-mknote.ts:25`, `command-mktodo.ts:26`, `command-cp.ts:31`). The REST routes and upstream's MCP tools don't, and Notestead's Data API and MCP paths never run those commands.
  - **Web UI:** upstream's web build **already turns it off**. On first start on web, `buildStartupTasks` sets `trackLocation` to `false`, "until the web permissions workflow is improved" (`upstream:packages/app-mobile/utils/buildStartupTasks.ts:279-287` at `v3.7.21`), and the note screen's permission request returns early on web (`components/screens/Note/Note.tsx:566-567`). The setting is stored per device (`SettingStorage.File`) and is not synced, so another device's choice can't turn it on in the browser. **QA's "probably sends the IP" doesn't hold for the web UI at the pin:** no change is needed there, and no patch.
- **Ruling: defence in depth in the headless profile, no patch, in M5-S4's scope.**
  - The supervisor's settings import, the one that already owns `mcp.enabled` and the `ai.tool.*` keys (ADR-0004 R-S2 §3, §13), also writes `trackLocation: false` at every start. It is our config, applied through the documented `config --import`, so it is neither a fork nor a patch.
  - It costs one key. It protects against a future product path, or an operator, running `mknote`/`mktodo`/`cp` in the container, and it stops the test harness's `mknote` calls (M5-H1) from reaching `ipwho.is` from CI.
  - M3-AC16's settings-integrity row counts `trackLocation` among the owned keys (R-S2 §13's rule: owned keys keep the import's value through cycles).
  - **README:** one line under privacy. Neither Notestead's web app (upstream's web build, off by default) nor its headless service (forced off) saves geolocation with notes. The user's own desktop and mobile apps follow their own setting.
- **Not chosen:** documenting it as a limitation only. That would be accurate for the web UI, but it leaves the headless default on for no benefit, when the fix is one owned setting.
- **Upstream-first:** none needed. Upstream already defaults it off on web, the surface where the default matters for Notestead.
- **Backlog:** new criterion M5-AC22 under M5-S4 (owner SE; rows QA). QA's harness should not depend on it: harness profiles that run `mknote` set `trackLocation` false themselves (M5-H1).

## Amendment R-M5-S3 (2026-12-28, M5-S3 rulings: the release workflow)
These are QA's eight questions and seams R1–R9 in `docs/test-plans/M5-S3.md` (`f8b693e`). The constraints are the user's decisions O22 and O23:
- `v0.1.0-rc.1` publishes a GitHub pre-release and GHCR exact tags only;
- `v0.1.0` adds npm and the MCP Registry;
- Docker Hub is Phase 2;
- M5-S3 itself never publishes, tags, signs for real or changes settings.

**0. A finding behind Q1: merging release.yml must not open a release PR.** R1's `push: main` trigger would run `release-please-action` on the merge commit. That opens a release PR and a branch, which is a write to the repository the user hasn't approved (CLAUDE.md: PRs need approval; R-M5 §5 A6). Without A6 it would also fail.
- **Ruling:** every job that writes (release-please, and the `release` job) is also gated on the repository variable `vars.NOTESTEAD_RELEASES == 'on'`. It is unset until the `release` environment exists with its required reviewer, and setting it is the last action of A8 (addendum 2 corrects the earlier "A6": GitHub creates a missing environment without protection rules when a job names it, so before A8 a merged release PR would publish with no approval gate).
- Until then, a push to `main` runs nothing but the dry-run-safe jobs.
- **Rows:** QA adds the scenario "push to `main`, variable unset": release-please and `release` are skipped. The control is the same push with the variable `on` (`rw-dr2`'s scenario).
- **R1** is confirmed with this gate. **R2** is confirmed: the publish gate sits on the `release` job, so a dry run never enters the environment.

**1. Q1: what a dry run is. Option (a), as QA proposes.**
- **Before the merge:** the static rows (the evaluated release.yml scenarios), the local helpers, `actionlint` (`check:workflows`), and a push of the story branch so CI runs the unit and integration rows on both arches.
- **After the merge:** the first `workflow_dispatch` with `dry_run: true` on `main` runs the whole pipeline: builds, the gate, the assets, `npm publish --dry-run` and the notes. It publishes, tags, signs and uploads nothing, and never enters the `release` environment (`rw-dr1`).
- (b) is rejected: a push trigger on story branches would put release.yml's write jobs one condition away from running on any branch. (c) is rejected: `act` isn't installed and needs docker.
- **For the orchestrator:** the dispatch creates nothing public. I read it as a CI run under the standing approval, but a manual dispatch is not literally a push, so ask the user once.

**2. Q2: QA's local-git oracle is the test. The dispatched dry run also runs the real CLI once.**
- The dry run gets one step: `release-please release-pr --dry-run`, with the same release-please version as the action, the job's read-only `GITHUB_TOKEN` (`contents: read`, `pull-requests: read`), and the release-please config.
- Its computed release notes go to the job summary. That is M5-AC6's "dry run: the computed first release notes" on the real tool. It also catches drift between QA's oracle and release-please, if the two disagree.
- `--dry-run` writes nothing. `rw-dr1`'s "no release-please *action* in a dry run" stands, because the CLI dry run is a different step.

**3. Q3: provenance only on the real publish. The bootstrap publish goes through the workflow, as channels.md F4 says.**
- The dry run runs `npm publish <tgz> --dry-run` without `--provenance`. The real run uses `--provenance` (`np01`). Confirmed.
- **Bootstrap (A13, the first `v0.1.0` run):** the user's 7-day granular token sits in the `release` environment secret `NPM_BOOTSTRAP_TOKEN` (channels.md §10 step 11). The workflow's npm publish step uses it **only if it is set**, and only in the `release` job, with `--provenance` (a GitHub-hosted runner with `id-token: write` gives provenance with a token too).
- **Why not by hand:** a publish from the Pi has no provenance, and it comes from an unattested machine. That is the worse first impression for the package.
- After A14, A15 adds the trusted publisher and disallows tokens, and A16 deletes the secret. The same step then publishes through OIDC.
- **Rows:** `rw-sec` changes from "no npm token in release.yml" to "`secrets.NPM_BOOTSTRAP_TOKEN` appears exactly once, in the npm publish step of the `release` job, and no other secret but `GITHUB_TOKEN` appears anywhere".

**4. Q4: the asset name uses the web tag without its `v`: `notestead-web-bundle-0.3.1-joplin3.7.21.tar.zst`.** This matches the image tags' `joplin3.7` form. The table's `<web tag>` now reads as the pin's `web.tag` without a leading `v`. **Rows:** `as01` expects `joplin3.7.21`. `release:assets` (R4) strips the `v`.

**5. Q5: an rc comes from `release-as`.**
- For a release candidate, a reviewed commit sets `"release-as": "0.1.0-rc.1"` and `"prerelease": true` in `release-please-config.json`. Release-please then proposes exactly that version, and the GitHub release is a pre-release.
- A second commit removes both before `v0.1.0` (made precise in addendum 1 below).
- One rc per milestone is the plan (channels.md §7), so a prerelease versioning strategy that numbers rcs automatically isn't needed.
- `release:tags` (R3) derives `prerelease` and the npm dist-tag (`next`) from the `-rc.N` suffix, whatever release-please's flag says.
- `tg-n5`, which judges an rc by its `X.Y.Z` for the D7 check, is confirmed.
- **Rows:** QA may add a static row that the config on `main` has no `release-as` once a stable version is tagged. That belongs to the release checklist (R9) rather than CI, so it is optional.

**6. Q6: the mtime comes from `SOURCE_DATE_EPOCH`, set by the release to the commit's committer time** (`git log -1 --format=%ct <C>`). That is the reproducible-builds convention, and it keeps the date meaningful.
- When the variable is unset (a dev build), `packageBundle` uses `0`, never the wall clock.
- **Rows:** QA's rows (one value for all entries) stand. Add one row: with `SOURCE_DATE_EPOCH=<x>`, every entry's mtime is `x`.

**7. Q7: `actions/attest-sbom` is not required.**
- `cosign` signs each pushed **index** digest. With buildx, the SBOM and provenance attestation manifests are entries of that index, so the signature covers them.
- `gh attestation verify` covers provenance (`sg03`).
- A GitHub SBOM attestation would duplicate the BuildKit SBOM (R-M5-S2 §4: one SBOM source).
- **Rows:** `sg01`/`sg02` must sign the index digest (not only per-arch digests). `sg04` stands.

**8. Q8: one release-please package `.`, with `extra-files`.** That is ADR-0006's one lockstep semver. `extra-files` carries the version into:
- `packages/mcp/package.json` (so `serverInfo.version` follows, C-S7-1);
- `server.json` (the MCP Registry, A14);
- any other manifest the release reads.

Linked versions per workspace would invite drift. `rp01` and `rp05` are confirmed.

**Seams R1–R9:**
- **R1:** confirmed with §0's variable gate.
- **R2–R7:** confirmed (R4 with §4's name).
- **R8:** confirmed, and the generator is `npm sbom --sbom-format spdx` on a clean install of the tarball (npm is already in the job; reuse first), not a second syft. `ns02` decides.
- **R9:** `docs/delivery/release-checklist.md` confirmed.
- **`packageBundle`:** confirmed with §6.

**Rows that change:**
- §0: a new scenario and its control;
- §3: `rw-sec`'s rule;
- §4: `as01`;
- §6: one row;
- §7: `sg01`/`sg02` on the index digest.

§1, §2, §5 and §8 change none.

### R-M5-S3 addendum 1 (2026-12-28): the second variable `NOTESTEAD_NPM`, and the end of the rc
QA reviewed ci-cd's deviation and found it sound (`docs/test-plans/M5-S3.md`, row `rw-npm`, `a598603`). It is accepted.

**1. What `NOTESTEAD_NPM` does.**
- While the repository variable is unset, the npm step in `release.yml`'s `publish` job exits 0 before installing npm or publishing. So the rc run (A9) publishes only the GitHub pre-release and the GHCR exact tags, which is O22's scope.
- The check is a guard inside the step's script, not a step-level `if:`, so the job's step list is the same in every run (`rw-dr2`).
- `NOTESTEAD_RELEASES` (§0) gates release-please and the `release` job. `NOTESTEAD_NPM` gates only npm. Both must be `on` for the npm part of the release.
- `release.yml` at `a598603` has no MCP Registry step yet. When one is added, it must sit behind the same `NOTESTEAD_NPM` guard, because the Registry entry needs the package on npm (O22: the rc has no Registry entry either). QA extends `rw-npm` to that step then.

**2. A13 sets it, not A14.**
- A13 is now one approval with two actions: the user puts the bootstrap token in the `release` secret, and ci-cd sets `NOTESTEAD_NPM=on` (Mode 2, through the user's browser).
- **Why A13:** A14 is the approval of the run itself, given in the `release` environment while the run waits. By then the variable must already be set, because the run reads it then. Setting both prerequisites together also means the step never runs with the variable on and no credential.
- **Order:** A9 (rc) → A10 (packages public) → M5-S5/M5-S6 pass → the config commit (§3) merged → A13 (token + variable) → A14 (approve the `v0.1.0` run) → A16 (revoke the token) → A15 (trusted publisher, tokens disallowed). The approvals table's A13 row says this.
- **NEG for the checklist:** if A13 is withdrawn, ci-cd unsets `NOTESTEAD_NPM` and deletes the secret together.

**3. Ending the rc: its own reviewed commit, merged just before A13.**
- §5's rc settings (`"release-as": "0.1.0-rc.1"`, `"prerelease": true`) must leave `release-please-config.json` before release-please proposes `v0.1.0`. Otherwise it would propose the rc version again, or mark `v0.1.0` as a pre-release.
- This is **its own commit**, `chore(release): 0.1.0`, on a story branch, reviewed by the lead and merged by the orchestrator like any story.
- It **removes `prerelease`** and **replaces** `release-as` with `"0.1.0"`, rather than only deleting it. What release-please computes from a prerelease version without `release-as` hasn't been tested here, and `0.1.0` is the decided version (O23).
- After `v0.1.0` is released, `release-as` itself must go, or every later release PR would propose `0.1.0` again. That is one more `chore(release)` commit, right after A14, with the same review. The release checklist (R9) carries both commits as items.
- **It sits next to A13:** it is merged after the rc's smokes pass (M5-S5, M5-S6) and before A13. Merging it is what opens the `v0.1.0` release PR, and merging that PR starts the run that A14 approves.
- **Optional row (QA):** with `prerelease: false` and `release-as: "0.1.0"`, `release:tags` gives the stable tag set (`tg01`'s form) and npm `latest`.

### R-M5-S3 addendum 2 (2026-12-28): `NOTESTEAD_RELEASES` is set at A8, not A6
This answers the lead's finding C1 in review `0aacf3a`. The release checklist was already fixed in `1ae94ed`.

- **Correction:** §0 and the approvals table had the variable set with A6. It moves to A8, as A8's last action, after the `release` environment exists with the user as required reviewer and restricted to `main`.
- **Reason:** when a job names an environment that doesn't exist, GitHub creates it with no protection rules. If the variable were on before A8, merging a release PR would start a `release` run in an unprotected environment that publishes without the user's approval. Setting the variable only after A8 keeps the gate in place for the first possible release run, which is A9.
- **Order:** A6 (Actions settings) → A7 → A8 (environment and reviewer, then `NOTESTEAD_RELEASES=on`) → the first release PR → A9. A6 no longer includes the variable. Before A8 a push to `main` runs neither release-please nor `release`, which §0's row already covers.
- **Withdrawing:** if the environment's reviewer rule is ever removed, the variable is unset first.
- **QA rows:** none change. The static rows don't know which approval sets the variable.
