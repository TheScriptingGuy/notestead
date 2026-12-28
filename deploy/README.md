# Deploying Notestead for Joplin (unofficial)

This folder holds the compose file for your own deployment. It starts two containers next to your existing Joplin Server:
- **`web`** serves the web app and proxies it to your server on its own address (so the browser sees one origin).
- **`headless`** runs the pinned Joplin CLI under a supervisor. It keeps syncing while no browser tab is open and gives the Data API and MCP a live copy of your notes.

An optional third container, **`cloudflared`** (compose profile `tunnel`), puts both behind a Cloudflare Tunnel.

Notestead is an unofficial companion. It is not affiliated with or endorsed by Joplin or JOPLIN SAS. "Joplin" is their trademark.

## Quick start
1. Copy `.env.example` to `.env` next to `compose.yaml`, and fill in `JOPLIN_SERVER_URL`, `JOPLIN_SERVER_PUBLIC_URL` and `JOPLIN_USERNAME`.
2. Make a `secrets/` folder next to the file with one file per secret. The compose file bind-mounts each file, and the containers run as a non-root user (UID 1000 for `headless`, 65532 for `cloudflared`), so the file must be readable by "others" while the folder keeps everyone else out: `chmod 700 secrets; chmod 444 secrets/*`:
   - `secrets/joplin_password`: your Joplin Server password;
   - `secrets/e2ee_master_password`: your end-to-end encryption master password;
   - `secrets/cf_tunnel_token`: only with the tunnel, the token of your own tunnel.
3. `podman compose -f compose.yaml -f compose.e2ee.yaml up -d` (or `docker compose`; add `--profile tunnel` for the tunnel). `compose.e2ee.yaml` is an overlay that mounts the master password into `headless`: it is the default path, because Notestead is meant for accounts with end-to-end encryption. An account without E2EE drops `compose.e2ee.yaml` (`podman compose up -d`) and needs no `e2ee_master_password` file; we recommend turning E2EE on. If you forget the overlay with an E2EE account, `headless` cannot decrypt and reports `degraded` with reason `e2ee-password`: `/healthz` answers 503 and `/status` says why. (A compose file secret has to exist when it is mounted, which is why each optional secret has its own overlay: this one, and `compose.mcp.yaml` below.)
4. Open `http://127.0.0.1:8080`. `web` publishes on `127.0.0.1` only, so nothing is reachable from your network until you add a TLS front below.

`JOPLIN_SERVER_URL` must be a direct address of your server, as the `web` container reaches it (`http://192.168.1.10:22300`), not a Cloudflare-proxied hostname: the containers would then send your sync traffic through Cloudflare, and the tunnel does not carry it. `JOPLIN_SERVER_PUBLIC_URL` is the server's own `APP_BASE_URL`.

Secrets are files, never `.env` values. The compose file passes them to the container as `/run/secrets/<name>`.

### The networks and their addresses
`headless` is on the `backend` network only, and that network is `internal`: it has no route to the internet or your LAN. The only way out of `headless` is `web`'s internal proxy to your Joplin Server. That confinement matters because the Joplin CLI downloads any image address it finds in a note.

`web` has a fixed address on each network (`WEB_BACKEND_ADDRESS`, `WEB_FRONTEND_ADDRESS`), and `cloudflared` has one on `frontend` (`CLOUDFLARED_ADDRESS`), so nothing has to look a container name up (see L23 below). The defaults are in `198.18.240.0/24` (`backend`) and `198.18.241.0/24` (`frontend`). That range (RFC 2544, `198.18.0.0/15`) is one that neither podman (`10.88.0.0/16` and its pool from `10.89.0.0/16`) nor docker (`172.16.0.0/12` and `192.168.0.0/16`) allocates by default, and almost no LAN uses it. **One exception:** fake-IP DNS tools (Clash, sing-box, Surge) answer from `198.18.0.0/15`. The bridge's own `/24` route is more specific and wins on the host, but override `BACKEND_SUBNET` and `FRONTEND_SUBNET` (with the three addresses) if you run a fake-IP tool. Changing only the subnet leaves the addresses outside it, and compose refuses to start.

### Privacy: geolocation
Neither the web app (upstream's web build, which turns location tracking off) nor the headless service (which forces `trackLocation` off at every start) saves geolocation with notes, so neither sends your host's IP address to a location service. Your own desktop and mobile Joplin apps follow their own setting.

### Time zone
`TZ` sets the containers' time zone and `MCP_TIMEZONE` the zone a to-do's due date without an offset is read in (empty: `TZ`). Both come from `.env` (`Europe/Amsterdam`, no abbreviations). If `TZ` names a zone the runtime does not know, the supervisor logs `TZ "<value>" is not a known time zone; using UTC` once at start and carries on in UTC, so check `podman logs` after changing it.

## TLS: pick one front
The browser needs a secure context (HTTPS, or `localhost`). Phones do not trust a private CA unless you install it on each device, so use one of these.

### Cloudflare Tunnel (default)
`podman compose -f compose.yaml -f compose.e2ee.yaml --profile tunnel up -d` starts `cloudflared` (an account without E2EE drops `compose.e2ee.yaml`, as in the quick start), a remotely managed tunnel, pinned by digest. It sits on `frontend` at `CLOUDFLARED_ADDRESS`, never on `backend`, and reads its token from the secret `cf_tunnel_token` (`TUNNEL_TOKEN_FILE`). `web` trusts that address (and only that address) for the client IP, through `TRUSTED_PROXIES` and `CLIENT_IP_HEADER=CF-Connecting-IP`.

1. In Cloudflare Zero Trust, create a tunnel and copy its token into `secrets/cf_tunnel_token`.
2. Add a public hostname for the tunnel (`notes.example.com`) and set its service to `http://<WEB_FRONTEND_ADDRESS>:8080`: the address, `198.18.241.5` unless you changed it. The address works on every podman version.
3. Zone checklist: turn **Rocket Loader off** (it rewrites our scripts). Turn **Bot Fight Mode off** (it cannot be skipped per path and may challenge API clients). Leave "Under Attack" mode and managed challenges off for `/joplin-server/*` and `/mcp`, and add no cache rule that caches HTML.
4. Every request through the front gets its response headers within 90 s; Cloudflare answers 524 after 125 s.

Limits you accept with the tunnel:
- **L16, attachment size:** Cloudflare's Free and Pro plans accept request bodies up to 100 MB (Business 200 MB). With E2EE an attachment grows about 1.34 times when encrypted, so the web app can upload attachments up to about 74 MB on Free or Pro. Larger ones show as "cannot sync" in the web app, and the rest of the sync continues. Desktop, mobile and the headless service sync with your server directly and are not affected.
- **L17, Cloudflare sees your plaintext web traffic.** Cloudflare terminates TLS for the tunnel, so it can see the web login (your Joplin Server password), session ids, the MCP bearer token and the decrypted notes that MCP returns. Note content in sync stays end-to-end encrypted. If that is not acceptable, keep `MCP_PUBLIC=false` and use MCP only on the host, or use your own reverse proxy instead of the tunnel.

### Your existing reverse proxy
Use `web` on plain HTTP at `127.0.0.1:8080` (or publish it on your LAN address) and put your proxy in front.
- Allow the **request body size** your attachments need, and forward `/joplin-server/api/*` bodies without buffering them (the server accepts up to 200 MB).
- Allow at least **125 s** for the response headers: a request can wait for a sync cycle, and `web` answers within 90 s.
- Pass the real client IP in one header that your proxy sets itself and overwrites, then name that header in `CLIENT_IP_HEADER` and the proxy's address in `TRUSTED_PROXIES` (both on `web`, in your own override file).
- Every front proxy in front of `web`, the tunnel included, must be listed in `TRUSTED_PROXIES`. A proxy that is not listed is a client: its address, not the visitor's, is what `web` logs, and the opt-in `/api` and `/mcp` routes treat it as one.

### Caddy ACME (option)
Caddy can get its own certificate with ACME (HTTP-01, ports 80 and 443 reachable from the internet). The image does not ship that configuration: terminate TLS in a Caddy of your own in front of `web` and list it in `TRUSTED_PROXIES`.

## Backup and restore
Everything the stack keeps is in the named volume `headless-data` (the Joplin profile, the profile snapshots in `/data/snapshots/`). Your notes are also on your Joplin Server, so the volume is a cache you can rebuild: losing it costs a full re-sync, not your notes.

**Warning: the volume and its profile snapshots (`/data/snapshots/`) hold the sync password and the E2EE master password in plaintext, and the notes and attachments in the profile are decrypted.** Treat every copy as a secret: store a backup encrypted, or in a place with owner-only access, and never in a shared folder or a cloud drive you do not control.

To back up, stop the stack (`podman compose stop headless`), then archive the volume:

```sh
podman run --rm -v <project>_headless-data:/data:ro -v "$PWD":/backup docker.io/library/busybox tar czf /backup/headless-data.tar.gz -C /data .
chmod 600 headless-data.tar.gz
```

To restore, stop `headless`, empty the volume, and extract the archive into it with the same command in reverse (`tar xzf … -C /data`, as the container's user, UID 1000). Start `headless` again. `<project>` is the compose project name (the folder name unless you set `-p`; `podman volume ls` lists it).

## Rollback runbook
Use this to go back to the previous release after a bad upgrade. Keep the old image digests: a tag can move, a digest cannot.

1. Note the digests you run now: `podman image inspect --format '{{.Digest}}' <image>` for `web` and `headless`. Pin the previous release in `.env` as `NOTESTEAD_WEB_IMAGE=ghcr.io/thescriptingguy/notestead-web@sha256:<digest>` and `NOTESTEAD_HEADLESS_IMAGE=...@sha256:<digest>` (the release notes list each version's digests).
2. In the web app, sync and wait for it to finish.
3. Stop the stack: `podman compose down` (the volume stays).
4. **Profile snapshot restore.** When a newer Joplin CLI first starts, it may migrate the profile one way, so the headless image writes a snapshot of the profile before that happens, `/data/snapshots/profile-<old>-<time>.tar.zst`. Restore the newest snapshot with the block in [`packages/headless/README.md`](../packages/headless/README.md#profile-snapshots-and-rollback-adr-0005-r-s7) ("Restore"), run in a one-off container of the **old** headless image with the volume mounted. If the CLI version did not change between the two releases there is no snapshot and nothing to restore.
5. Start it again with the same `-f` files as always (`podman compose -f compose.yaml -f compose.e2ee.yaml up -d`, plus `compose.mcp.yaml` and `--profile tunnel` if you use them; an account without E2EE drops `compose.e2ee.yaml`) with the pinned old digests.
6. In the browser: close all tabs of the app, delete the site data for the app's address (browser settings, "clear site data"), open the app, sign in, enter the master password and sync. The notes download again; this is a re-sync. Unsynced offline edits, the saved master password entry and installed plugins are lost.
7. The fresh browser profile adds the welcome notebook again (see [First login](web/README.md#first-login)); delete the extras.

Once the restored profile works, remove `profile.before-restore-<time>` from the volume: it takes disk space.

## First login
See [First login](web/README.md#first-login): the web app adds the "Welcome!" notebook to your account the first time (L14), and on an end-to-end encrypted account it syncs nothing until you enter the master password right after the first login (L18).

## One tab at a time
The web app runs in one tab per browser profile. A second tab shows "Only one copy of Joplin can be open at a time". To move the app to the new tab, click "close all other Joplin web client tabs" there, then "refresh". Text typed just before you switch can be lost: the app saves an edit about 0.6 s after your last keystroke, and a tab closed from another tab gets no chance to finish that save. Wait a moment after typing before you switch (L3). The web app syncs only while a tab is open; `headless` syncs independently.

## Healthcheck: what unhealthy means
`headless` has a production healthcheck on `/healthz`: every 30 s, 10 s to answer, three failures in a row, and a 30 minute start period (the first sync of a large account takes a while). After the start period, `unhealthy` means the supervisor reports one of: `degraded` (with its reason: a wrong password, a wrong master password, a crash loop), `stalled` (the server has been unreachable for too long) or `stopping`. A Joplin Server that is briefly down is not unhealthy by itself: the supervisor keeps serving the last good data and retries. `podman exec <headless> node -e "fetch('http://127.0.0.1:8090/status').then(r=>r.text()).then(console.log)"` prints `/status`, the full state with the reason.

The compose file never makes anything wait for `headless` to be healthy, so `web` starts and serves while a first sync runs. **Do not restart on unhealthy**: no podman `--health-on-failure=restart`, no quadlet `HealthOnFailure=`, no docker autoheal. A restart does not fix a wrong password or an unreachable server, it interrupts a cycle that may be working, and a restart loop on a large first sync never lets it finish. Read `/status` and the logs instead.

## Publish MCP through the tunnel
MCP (the Model Context Protocol endpoint, `/mcp`) is off by default and, when you turn it on, reachable from the host and your LAN only. Publishing it through the tunnel is opt-in.

Read this first (L17). Cloudflare terminates TLS for the tunnel, so it can see the web login (your Joplin Server password), session ids, the MCP bearer token and the decrypted notes that MCP returns. Note content in sync stays end-to-end encrypted. If that is not acceptable for MCP, keep `MCP_PUBLIC=false` and use MCP only on the host, or use your own reverse proxy instead of the tunnel.

Steps:
1. Create `secrets/mcp_token` (`openssl rand -hex 32 > secrets/mcp_token; chmod 444 secrets/mcp_token`) and add the overlay `compose.mcp.yaml`, which turns `MCP_ENABLED` on for `web` and mounts the token into `headless`: `podman compose -f compose.yaml -f compose.e2ee.yaml -f compose.mcp.yaml --profile tunnel up -d`. `/mcp` then works for the host and the LAN.
2. Set `MCP_PUBLIC=true` in `.env`, which lets the tunnel use `/mcp`. Without the overlay `web` refuses to start with it.
3. In Cloudflare Zero Trust, create a **Cloudflare Access** application on `<host>/mcp` (a self-hosted application on that path), with a **Service Auth** policy, and create a **service token** for it. Claude Code and Claude Desktop send the token's `CF-Access-Client-Id` and `CF-Access-Client-Secret` headers together with our bearer token.
4. In the tunnel's ingress rule for `/mcp`, set `access.required` (with your Access team name and the application's audience tag), so `cloudflared` itself rejects requests without a valid Access token.
5. Add the tunnel hostname to `MCP_ALLOWED_ORIGINS` in `.env` (`https://notes.example.com`) where a browser-based client needs it.

Access is an extra layer, never a replacement: `web` drops the `Cf-Access-*` headers and the cookie before `/mcp`, so the bearer token from `secrets/mcp_token` stays the only credential the supervisor accepts.

claude.ai connectors: pending, see O4. They are not yet supported through the tunnel, because their Access policy type is not decided.

## Known limitations
The full list is in the [architecture](../docs/architecture/ARCHITECTURE.md). The ones that matter when you run this file:
- **L3:** one tab per browser profile (see "One tab at a time").
- **L14, L18:** the first web login adds a Welcome notebook and, with E2EE, syncs nothing until the master password is entered ([First login](web/README.md#first-login)).
- **L16, L17:** the Cloudflare limits above.
- **Web database upgrades are one-way (L5):** rolling back the web bundle needs "clear site data" and a re-sync, as in the runbook.

### L23: name lookups on podman 4 (aardvark-dns)
On some podman 4.x hosts a request through the web proxy sometimes fails with a 502 after 10 s, because podman's DNS service sometimes stops answering one container for 5 to 75 s. A failed request reaches nothing, so nothing is applied twice or lost, and the web app and the headless service try again on their next sync.
- Affected: podman 4.x with aardvark-dns 1.4.0 (the distribution podman of Ubuntu 24.04 and Debian 12, and Raspberry Pi OS based on Debian 12).
- Recommended: podman ≥ 5.4 with aardvark-dns ≥ 1.14 (for example Debian 13 or Ubuntu 26.04), or Docker.
- Fixed addresses: this compose file gives `web` fixed addresses on both networks (`WEB_BACKEND_ADDRESS`, `WEB_FRONTEND_ADDRESS`). `headless` reaches `web`, and the tunnel route reaches it, by those addresses, so neither needs a name lookup.
- On podman 4.x only `JOPLIN_SERVER_URL` still needs an IP address: if it names a container or a host through podman's DNS, put the server's IP address in it instead.
