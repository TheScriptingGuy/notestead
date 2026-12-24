# `web` image: Caddy, the web bundle and the Joplin Server proxy

The `web` container of Notestead for Joplin (unofficial). It serves the overlaid upstream web bundle and is the only
path from the browser to your Joplin Server (ADR-0002, ADR-0006, ADR-0008).

| Port | Serves |
|---|---|
| `8080` (public) | the bundle at `/`; `/joplin-server/api/*` proxied to your server; `/joplin-server/shares/<id>` redirected to `JOPLIN_SERVER_PUBLIC_URL/shares/<id>`; every other `/joplin-server/*` path is 404 |
| `8089` (internal, backend network only) | `/joplin-server/api/*` for the headless container's sync; everything else is 404 |

## Build
The bundle comes from the named build context `dist`, normally the output of `import`, so the Pi never runs the
upstream build:

```sh
corepack yarn workspace web-build import <artifact-dir> --out <dist>     # CI artifact or `package` output
podman build -f deploy/web/Containerfile --build-context dist=<dist> -t localhost/notestead-web deploy/web
```

A local overlaid `dist/` (after `web-build overlay`) takes the same path. `import` refuses artifacts that are not
built from the pinned upstream (`upstream/joplin-version.json`) or that fail `verify`.

## Run
```sh
podman run -d -p 127.0.0.1:8080:8080 \
  --read-only --tmpfs /tmp --cap-drop=ALL --security-opt no-new-privileges --memory 128m \
  -e JOPLIN_SERVER_URL=http://192.168.1.10:22300 -e JOPLIN_SERVER_PUBLIC_URL=https://joplin.example.com \
  localhost/notestead-web
```

The image runs as uid 65532 and writes only to `/tmp`. Point the web app's Joplin Server sync target at
`https://<web host>/joplin-server`.

Reaching the server: the proxy waits up to 10 s to connect. A slow first nameserver costs up to about 5 s instead of
a 502, and an unreachable server is reported as a 502 within about 10 s (it was 3 s).

| Variable | Default | Meaning |
|---|---|---|
| `JOPLIN_SERVER_URL` | required | The server's **direct** address that Caddy dials (`scheme://host[:port]`; trailing `/`s are removed), never a Cloudflare-proxied hostname. |
| `JOPLIN_SERVER_PUBLIC_URL` | required | The server's `APP_BASE_URL`, the target of published-note redirects. |
| `JOPLIN_SERVER_HOST` | the host of `JOPLIN_SERVER_PUBLIC_URL` | The `Host` sent to the server; it must equal the host of `APP_BASE_URL`, or the server answers `Invalid origin`. |
| `COEP` | `credentialless` | `Cross-Origin-Embedder-Policy`: `credentialless` or `require-corp`. |
| `TRUSTED_PROXIES` | none | Space-separated addresses or CIDR ranges allowed to name the client IP: cloudflared's fixed address (`/32`) with the tunnel, or your reverse proxy. |
| `CLIENT_IP_HEADER` | none | The one header those peers set: `CF-Connecting-IP` with the tunnel. From any other peer the TCP address is used. |
| `MCP_ENABLED`, `MCP_PUBLIC` | `false` | See the MCP route below. Same values as `DATA_API_GATEWAY`. |
| `DATA_API_GATEWAY` | `false` | `true` publishes the Data API gateway at `/api` and `/api/*` on `:8080` (see below). Unset, empty or `false`: `/api/*` is a 404. Any other value (compared exactly) stops the container with exit 64. |
| `PLUGIN_REPACKAGER` | `off` | `on` serves the opt-in plugin repackager at `/tools/plugin-repack/` ([ADR-0011](../../docs/adr/0011-plugins-on-web-compatibility-route.md)). Unset, empty or `off` serves a fixed "turned off" page there. Any other value (compared exactly: `ON` and `on ` too) stops the container with exit 64. |

The server's login limiter keys on the `X-Real-IP` this proxy always overwrites with that client IP. Access logs go to
stdout with `X-API-AUTH`, `Authorization`, `Cookie`, the Cloudflare Access credentials and `?token=` redacted.

**The plugin repackager** (`PLUGIN_REPACKAGER=on`) rewrites one plugin file in the user's browser so that the web app can load a
desktop-only plugin. The page sends nothing anywhere (its CSP has `connect-src 'none'`), is served with its own CSP and never
touches the app's local data. Turning it off takes effect in each browser the next time that browser opens the tool online
(upstream's service worker may serve a cached copy while the browser is offline). The page's script is generated from
`packages/plugin-repack` into `deploy/web/tool/app/js/` (`corepack yarn workspace plugin-repack build:tool`); a unit test
fails when that copy is stale.

*Installing a repacked plugin.* Install the downloaded file with "Install from file", then **reload the app**. This holds for
every install over a plugin with the same id: the app only picks up the new file after a reload. To undo a repack, install the
original file, then reload. The tool always makes its output larger than the input (one extra zero block at the end of the
archive), because upstream reuses its earlier extraction of a plugin when the file's size and modification time are unchanged.
The residual: an original and another version of the same size installed over each other can still show the old one
([L2](../../docs/architecture/ARCHITECTURE.md), an upstream behaviour).

For a healthcheck (compose), `wget -q -O /dev/null http://127.0.0.1:8080/` works inside the image.

## Data API gateway (opt-in, `DATA_API_GATEWAY=true`)
`web` relays `/api` and `/api/*` unchanged to the `headless` container's supervisor (`headless:8090`), which authenticates and forwards the
request to the CLI's REST Data API ([ADR-0003](../../docs/adr/0003-headless-cli-supervisor-and-sync-strategy.md) A14). Both containers need `DATA_API_GATEWAY=true`;
`headless` also needs the `gateway_token` secret (`openssl rand -hex 32`; 32 to 512 characters of `A-Z a-z 0-9 . _ ~ -`).
- **Authentication:** send `Authorization: Bearer <gateway token>` (preferred) or `?token=<gateway token>`. `web` strips Cookie and `Cf-Access-*`
  and passes Authorization. The CLI's own token never leaves the `headless` container. `web`'s access and error logs drop the whole query of
  `/api` and `/mcp` requests (in any case or percent-escaped spelling).
- **Routes:** `ping`, `notes`, `folders`, `tags`, `resources`, `search`, `events`, `revisions`. Everything else under `/api` is a 404.
- **Limitation L31:** the gateway sends no CORS headers, so a browser page on another origin can't call it. Use it from servers, scripts and
  AI clients.
- **LAN only (O19 = B, ADR-0003 A15, A17):** `web` serves the gateway only to a client whose TCP peer is not in `TRUSTED_PROXIES`. A request
  that arrives through a trusted front proxy (a Cloudflare Tunnel's `cloudflared`, a reverse proxy) gets exactly the answer `web` gives with
  the gateway off, a plain 404 with no sign that the gateway exists, whatever headers it carries (the check uses the connection's address,
  not `CF-Connecting-IP` or any header). Keep every front proxy's address in `TRUSTED_PROXIES`. For remote automation use `/mcp`, not `/api`.

## MCP route (opt-in, `MCP_ENABLED=true`; [ADR-0004](../../docs/adr/0004-mcp-server-design.md) R-M4 §6, R-S1b)
With `MCP_ENABLED=true`, `web` relays `/mcp` and `/mcp/*` on `:8080` to the supervisor's MCP endpoint (`headless:8090`), which also needs its `mcp_token`
secret. Unset, empty or `false`: `/mcp` is the static site's 404. Any other value stops the container with exit 64.
- **Who may use it:** by default (`MCP_PUBLIC` unset, empty or `false`) a request whose TCP peer is in `TRUSTED_PROXIES` (the tunnel) gets the same
  404 as with the route off, whatever its headers say. `MCP_PUBLIC=true` lets those peers in, and needs `MCP_ENABLED=true` (exit 64 otherwise).
- **What stays in `headless`:** the bearer token, the `Origin` allow-list and the rate limits apply on every path. A Cloudflare Access header is never a
  credential: `Cookie` and the `Cf-Access-*` headers are dropped, `Authorization` passes.
- **Response:** the route sets `Cache-Control: no-store, no-transform` and drops the upstream's value. No response-header timeout: a call may wait for a sync cycle.
- **Logs:** the whole query of `/mcp` is dropped from the access log.

## First login
The first time the web app runs in a browser, it adds upstream's welcome notebook, **Welcome!**, to your account.
Upstream offers no way to skip it. It happens again in every new or fresh browser, after you clear the site data, and
after a rollback (see below). Sometimes it adds it more than once, so you may find more than one **Welcome!** notebook.
They sync to your server like any other notebook ([L14](../../docs/architecture/ARCHITECTURE.md)).

**Master password.** On an account with end-to-end encryption, enter the master password right after the first login.
Until you do, the web app syncs nothing in either direction, because it cannot encrypt the welcome notes without the
master key ([L18](../../docs/architecture/ARCHITECTURE.md)).

**Removing the welcome notebooks**
1. Open the side menu. Right-click (or long-press) a **Welcome!** notebook and choose **Delete**, then **OK**.
   Repeat for each copy. They move to the trash, and the app deletes trashed items after 90 days by default.
2. To remove them now, right-click **Trash** in the side menu and choose **Empty trash**, then confirm.
3. Sync. After Empty trash, the removal reaches the server and your other devices with the next sync.

Warning: **Empty trash** removes everything in the trash, not only the welcome notebooks. Check the trash first, and
restore anything you want to keep.

The pictures inside the welcome notes stay in your account for now. The app should remove unused attachments later, but this has not been confirmed.

## Cross-origin isolation (COEP) and the service worker
The app needs a cross-origin isolated page (OPFS and the SQLite database depend on it). `COEP` sets the
`Cross-Origin-Embedder-Policy` header, `credentialless` by default. It governs the first load and browsers or contexts
without a service worker. Once upstream's service worker controls the page, **the worker decides the policy**, whatever
`COEP` says: a worker that has just started (the first visit after installing it, and usually a new tab after a while)
serves `require-corp`, and a running worker serves `credentialless`. Isolation, OPFS and sync hold on every load.

What you may notice (limitation L24 in the [architecture](../../docs/architecture/ARCHITECTURE.md)): an external image
in a note without a `Cross-Origin-Resource-Policy: cross-origin` header may not show when you open the app. Reload the
page once; the running worker uses `credentialless` and the image shows. The link in your note is never changed, and
nothing is lost. Images that are attached to notes (resources) are not affected. For the same reason `COEP=require-corp`
is enforced only until the service worker takes over.

Choose `require-corp` for Safari, which has no `credentialless`. Leave the default for every other browser.

## Updating Caddy
The base image is pinned by its multi-arch index digest. To update, take the new `caddy:<version>-alpine` tag, read its
index digest from the registry (`Docker-Content-Digest` of the image index; it must list `linux/amd64` and
`linux/arm64`), change both in the `FROM` line, and run the contract suite
(`corepack yarn jest -c jest.contract.config.js tests/contract/m1-s4`).

## Rolling back the web app
Use this to go back to the previous web image after a bad upgrade. The browser keeps its own copy of the app and its
database, so redeploying the old image is not enough. The steps follow
[ADR-0005, Decision 4](../../docs/adr/0005-version-pin-and-upgrade-policy.md).

1. In the web app, sync and wait for it to finish, so the server has your latest changes.
2. Redeploy the previous image by its digest (`localhost/notestead-web@sha256:...`), not by a tag.
3. Close all tabs and windows of the app.
4. Delete the site data for the app's address in the browser's site settings. This removes the app's local database,
   cache and settings.
5. Open the app, sign in, enter the master password, and sync. Your notes download again.

What is lost: unsynced local edits, the saved master password entry (you enter it again in step 5) and installed
plugins (install them again). Online edits upload within about 2 seconds, so a rollback loses only edits made offline
or in the last few seconds before it.

A recovered browser profile is a fresh one, so the app adds one or more extra copies of the welcome notebook to your
account. Delete the extra welcome notebooks after step 5 (see [First login](#first-login)).
