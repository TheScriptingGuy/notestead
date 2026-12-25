# headless: Notestead headless supervisor for Joplin (unofficial)

The supervisor runs the pinned Joplin CLI (`joplin`, exact version from `upstream/joplin-version.json`, installed from
this repository's `yarn.lock`) under a small Node process (ADR-0003). It configures one CLI profile, performs an
initial `sync` and `e2ee decrypt`, then serves the CLI's REST Data API on `127.0.0.1:8091` inside the container.

Scope so far: the initial cycle (M1-S5), the supervised lifecycle with backoff and `degraded` (M3-S1), and the cycles
with their triggers, request queueing, a token per cycle, serve-back, `/healthz` during cycles and a minimal `/status`
(M3-S2), and the full `/status`, the `syncVersion` guard and the `crash-loop` reason (M3-S5). The REST gateway and MCP come later in M3 and M4.

## Image
- `packages/headless/Containerfile`, built with the repository root as the context:
  `podman build -f packages/headless/Containerfile -t <tag> .`
- Base: the official multi-arch `node:22` (bookworm-slim) image, pinned by index digest. Runs as uid/gid 1000.
- Install, in this order: a focused production install of the headless workspace from `yarn.lock`
  (`yarn workspaces focus --production headless`), then a lockfile check (`yarn install --mode=update-lockfile`
  compared with the committed `yarn.lock`) that fails the build when `yarn.lock` doesn't match the manifests.
- Install scripts: off (`.yarnrc.yml` `enableScripts: false`). The **only** allow-list is the root `package.json`
  `dependenciesMeta` (today `sqlite3`, which downloads its prebuilt binding; `sharp` and `keytar` stay unbuilt).
  ADR-0009 A4, M1-AC23.

## Run
Hardening and topology from ADR-0006: a reaping init, a read-only root filesystem, the `internal` backend network only.
Without an init (`--init`, compose `init: true`) the supervisor is PID 1 and can't reap the CLI children it stops; it then
logs one `warning: running as PID 1 without an init; …` line at startup and carries on.
```sh
podman run -d --init --read-only --tmpfs /tmp --cap-drop=ALL --security-opt no-new-privileges --memory 768m \
  --network <backend> --network-alias headless \
  -v headless-data:/data \
  -v ./secrets/joplin_password:/run/secrets/joplin_password:ro \
  -v ./secrets/e2ee_master_password:/run/secrets/e2ee_master_password:ro \
  -e JOPLIN_SERVER_URL=http://web:8089/joplin-server -e JOPLIN_USERNAME=you@example.com \
  <image>
```

| Input | Meaning |
|---|---|
| `JOPLIN_SERVER_URL` | The Joplin Server URL the CLI syncs with (`sync.9.path`): `http(s)`, no credentials, no query. Through `web`'s internal listener: `http://web:8089/joplin-server`. |
| `JOPLIN_USERNAME` | The Joplin Server account (`sync.9.username`). |
| `/run/secrets/joplin_password` | Sync password. |
| `/run/secrets/e2ee_master_password` | E2EE master password. Optional (ADR-0003 A9 §5): leave it out for an account that does not use E2EE (no decrypt runs). An empty file is refused. |
| `SYNC_INTERVAL` | Seconds between timer cycles (default 300; whole seconds, 30 to 86400). |
| `WRITE_DEBOUNCE` | Seconds after the last write before a cycle (default 30; 1 to 3600). Cycles that triggers start are at least 30 s apart. |
| `CYCLE_QUEUE_TIMEOUT` | Seconds a Data API call may wait for a cycle (default 60; 1 to 90) before it is refused with a 503 and `Retry-After`. The same bound limits how long a cycle waits for calls already running. |
| `HEALTH_STALL_AFTER` | Seconds an outage may last before `/healthz` reads `stalled` (default 900; 300 to 3600). |

| `DATA_API_GATEWAY` | `true` turns on the Data API gateway (below). Unset, empty or `false`: off. Any other value is refused (exit 64), also by `web`'s entrypoint. |
| `GATEWAY_ALLOW_FILE_URLS` | Same values, validated even while the gateway is off. `true` turns off the `file:` guard of `POST /notes` (below). |
| `/run/secrets/gateway_token` | Required with `DATA_API_GATEWAY=true`: 32 to 512 characters of `A-Z a-z 0-9 . _ ~ -` after one trailing newline is removed, for example `openssl rand -hex 32`. Anything else exits 64 naming `gateway_token`. |
| `/run/secrets/mcp_token` | Turns the MCP endpoint on (below). Optional: without it `/mcp` is a 404. Same rule as `gateway_token`, and it must differ from it (exit 64 naming both). |
| `MCP_ALLOWED_ORIGINS` | Comma-separated origins a browser MCP client may come from. Each entry must be written as a browser sends it (`https://notes.example.com`: lowercase, no path, no trailing `/`, no default port); anything else exits 64 naming the entry's position. Default: none (a request without `Origin` is always accepted). |
| `MCP_ALLOW_PERMANENT_DELETE` | `true` lets MCP's `delete_tag` and `delete_notebook {permanent: true}` delete for good (tags have no trash). `true` or `false` (default `false`). Without it both are refused and `delete_notebook` only moves to the trash. |
| `MCP_ALLOW_REMOTE_LINKS` | `true` lets note bodies written through MCP hold `https:` images and embeds (`![](https://…)`, `<img>`, `<iframe>`, CSS `url()`); they load when the note is displayed. `https:` links are always allowed, and `http:`, `file:`, `data:` and `javascript:` targets are always refused. `true` or `false` (default `false`). |
| `MCP_TIMEZONE` | The IANA zone a to-do's `due` without an offset is read in (`Europe/Amsterdam`; no abbreviations or spaces). Unset or empty is the container's zone (`TZ`, UTC if unset); set it, or `TZ`, to your own zone. The start log prints the zone in use. An invalid value exits 64. |
| `MCP_READ_ONLY` | `true` hides write tools from `tools/list` and refuses calls to them. `true` or `false` (default `false`). |
| `MCP_PASSTHROUGH` | Unset, empty or `true` (default): the MCP tools are answered by upstream's own `/mcp` in the CLI (ADR-0004 Decision 2), whose `tools/list` the supervisor captures after each `server start`. `false` turns upstream's MCP off (`mcp.enabled` and the ten `ai.tool.<id>.enabled` settings are written `false`) and serves the same ten tools through the Data API (the REST fallback). Any other value is refused (exit 64). The settings are written explicitly at every start, so a profile that has them on is corrected. |
| `MCP_SYNC_WAIT_MAX` | Seconds the MCP tool `sync_now` waits for its cycle (default and maximum 90, minimum 1; whole seconds). Past it the tool answers `{"state":"running","cycle":N}` and the cycle goes on. Anything else exits 64. |
| `MCP_MAX_ATTACHMENT_BYTES` | The largest file, in decoded bytes, the MCP tool `attach_file` accepts (default and maximum `7340032`, which is 7 MiB; minimum 1; digits only). A larger file is refused before anything is sent. Anything else exits 64. |
| `MCP_RATE_LIMIT_CALLS`, `MCP_RATE_LIMIT_WRITES` | Tool calls, and write-tool calls, allowed per sliding minute (defaults 60 and 10; plain digits, 1 to 10000). |

A value outside its range, or not a whole number, makes the supervisor exit 64 and name the setting before any CLI command runs.

Secret files: exactly one trailing `\n` (or `\r\n`) is removed; every other byte is the secret. Secrets reach the CLI
only through `joplin config --import` on a stdin pipe: never argv, never a child's environment, never a log line.
The profile (`/data/profile`, mode `0700`) stores them in plaintext (upstream limitation on Linux, ADR-0008): keep
the volume on an encrypted disk.

## Endpoints
- `GET /healthz` on `0.0.0.0:8090` is service health (ADR-0003 A6): `503 {"state":"starting"}` until the initial sync and
  decryption succeeded; then `200 {"state":"ready","lastSync":"<ISO-8601 UTC>"}` while the Data API serves and
  `200 {"state":"syncing","lastSync","since"}` while it is down inside a cycle, a crash recovery or a serve-back (so a
  healthcheck never fails because of a cycle); `503 {"state":"stalled",…}` when that lasts longer than `HEALTH_STALL_AFTER`
  (logged once, the CLI child is not killed); `503 {"state":"degraded","reason":"crash-loop"}` after five crashes within two
  minutes, and `503 {"state":"degraded","reason":"e2ee-password"}` / `"e2ee-decrypt"` / `"sync-auth"` at the first occurrence of
  a configuration failure (below); `503 {"state":"stopping"}`. Tests and clients that need the Data API wait for `state: "ready"`, never for 200 alone.
- `GET /status` (same port, backend network only, no auth; `web` doesn't publish it, and neither is published unless an opt-in
  says so, and none exists yet) is the full fact (ADR-0003 A7 §5, A13). Keys without `?` are always present and are `null` until
  a value exists (never `0` or `""`): `{"state","reason"?,"apiUp","cliVersion","syncVersion","searchReady","outageSince"?,"cycle","lastSync":{"startedAt","finishedAt","result":"ok"|"failed","error"?,"cycle"}|null,"lastSuccessAt":ISO|null,"nextSyncAt":ISO|null,"queuedRequests","outageMsP50","outageMsP95"}`.
  - `state` is `/healthz`'s word at the same moment; `reason` is present exactly while `state` is `degraded` (one of
    `crash-loop`, `e2ee-password`, `e2ee-decrypt`, `sync-auth`) and equals `/healthz`'s; `outageSince` only while the Data API
    is down after the first success.
  - `cycle` is the number of the last cycle started since the supervisor started, from 0 (the initial attempts are 0). `lastSync.cycle` is
    the attempt's number: cycle N is done when `lastSync.cycle` is at least N (a later poll may already find N+1 recorded). The MCP
    tool `sync_status` returns this same body, and `sync_now` answers with the cycle's `lastSync`.
  - `lastSync` is the last attempt, `lastSuccessAt` the last success (the `/healthz` `lastSync`); `error` is our own label
    (`target:auth:403`, `verdict:no-completed`, `crash:sync:exit-1`, …), never CLI or server text.
  - `cliVersion` is the installed `joplin` package's version and `syncVersion` its sync version, which equals the pin's.
  - `nextSyncAt` is when the next attempt of any kind starts: the scheduler's due time (never earlier than 30 s after the last
    start) while idle, the retry's time while waiting to retry (backoff, `degraded`), and `null` while an attempt runs and when stopping.
  - `queuedRequests` counts the `withApi` calls that have arrived and whose function has not started (queued behind a cycle, or
    held for `searchReady` or an attachment), not running, refused or cancelled calls.
  - `outageMsP50` and `outageMsP95` are integer milliseconds over the last 25 measured outages (successful cycles only; the initial attempt
    is not measured), p95 by nearest rank; `null` until the first one.
  - `searchReady` is false whenever `apiUp` is false and from every `server start` until upstream's search index has caught up:
    11 s after `/ping` and a probe (`GET /events`, then `GET /search?query=id:<newest new note>`), or 120 s at the latest (one warning line).
  - `degraded` is a signal and does not stop the Data API after the first success: the supervisor keeps serving the last good data while it
    retries, and a consumer reads `state` and `reason` to tell the user what to fix.
  - An item that reads `encryption_applied: 1` is not readable content: it is still encrypted, so a consumer must not show or search its text.
  - A configuration reason (`sync-auth`, `e2ee-*`) ends when the step that decided it passes (one log line `degraded (<reason>) cleared: <step> passed`),
    `crash-loop` only with a success or when a configuration failure replaces it.
- The CLI's Data API listens on `127.0.0.1:8091` only, so nothing outside the container's network namespace reaches it.
  In-process callers reach it through `strategy.withApi(fn, { write? })`, which hands `fn` the base URL and the current token. `{ search: true }` holds the call until `searchReady`
  and `{ resource: id }` holds it while that attachment's blob is still being downloaded and decrypted (polled every 1 s);
  both inside the one `CYCLE_QUEUE_TIMEOUT` from the call's arrival, then a 503 with `Retry-After`.

## Data API gateway (opt-in, ADR-0003 A14)
With `DATA_API_GATEWAY=true` the same endpoint serves `/api` and `/api/*`, and `web` publishes them on its own origin (`:8080`).
- **Authentication:** `Authorization: Bearer <gateway token>` or `?token=<gateway token>`. Every credential presented must match; otherwise
  `403 {"error":"Invalid or missing gateway token"}` with `Connection: close`, before the body is read and before the route is looked at.
  `OPTIONS` and `/api/ping` need the token too. `Basic` is not a credential. The Bearer header is the form to use through any front
  (ADR-0008); `web` strips Cookie and `Cf-Access-*` and passes Authorization. The internal Data API token never leaves the container.
- **Routes:** `ping`, `notes`, `folders`, `tags`, `resources`, `search`, `events`, `revisions`; anything else is `404 {"error":"Not Found"}`.
- **Cycles:** requests wait for a cycle like any Data API call (`CYCLE_QUEUE_TIMEOUT`, then `503` with `Retry-After`), searches wait for
  the index and attachment reads for the decrypted blob. A forwarded request that is not GET, HEAD or OPTIONS arms the write debounce.
- **Headers:** the CLI receives only Content-Type and Content-Length; the client receives only Content-Type, Content-Disposition,
  Content-Length (and `Retry-After`). There are no CORS headers (L31): browsers on other origins can't call it.
- **Body size:** the gateway reads the whole body before it queues the request. At most 10 MiB (10 485 760 bytes) for the `notes` route and for
  any body that is not `multipart/form-data`; at most 100 MiB for a multipart upload to the other routes (for example `POST /resources`).
  The cap counts the client's bytes before escaping. A larger body gets `413 {"error":"Request body too large: ..."}` with `Connection: close`.
- **Non-ASCII JSON:** a non-multipart `POST` or `PUT` body is forwarded with every non-ASCII character written as `\uXXXX` (ADR-0013, L27: the
  CLI's parser mangles raw UTF-8). The value is the same; multipart bodies are forwarded byte for byte.
- **`file:` guard:** `POST /notes` with `GATEWAY_ALLOW_FILE_URLS` off (the default) is refused with a `400` naming the field when `body`,
  `body_html`, `image_data_url` or `base_url` can form `file:` (any case) by what upstream's parsers may delete or decode (ADR-0003 A16):
  backslashes, whitespace, control and format characters, HTML character references and percent-encodings, repeated until the text stops
  changing. A non-string value is checked as its JSON text and its `String()` text. A multipart `POST /notes` is refused (400) too, and a
  value that is still changing after 15 rounds (for example 15 levels of `&amp;`) or can't be turned into text is refused as unreadable.
  Way out: create the note without that field (for `body`, without `body`), then set it with `PUT /notes/:id`, which never downloads files.
  The check is deliberately wider than upstream's, so some harmless text is refused too (a known false positive, A14 §7, A16 §6):
  `Profile: x`, `file :`, `fi le:`, `file\:`, `file&amp;colon;`, `file%3A`. `http(s):` image URLs are accepted (L32, ADR-0003 A15): confine
  the container's egress if that matters. The gateway is for the LAN only (O19 = B); S6c enforces it, so until then don't publish `/api`
  through a tunnel or a public front.
- **Memory budget (A15 §4):** the bodies the gateway holds at once share a budget of 160 MiB (167 772 160 bytes). A request reserves its
  size before its body is read (`Content-Length`, or the cap for a chunked body): 4 x for a re-escaped JSON `POST`/`PUT`, 1 x for any other
  body, nothing without a body. If it doesn't fit, the answer is `503` with `Retry-After: 5` and
  `{"error":"The gateway is busy with other large requests; retry in 5 s"}` before any of the body is read; nothing is forwarded or armed.
  A single request at either cap always fits. The reservation is returned when the exchange has ended.
- **Log:** one line per request, `gateway <METHOD> <path> <status> <ms> ms`, no query.

## MCP endpoint (opt-in, ADR-0004 R-M4 and R-S1a)

With the `mcp_token` secret present the same endpoint serves `POST /mcp`: stateless streamable HTTP with JSON responses, no session. The start
log has exactly one line, `MCP endpoint on /mcp (...)` or `MCP endpoint off (no mcp_token secret)`.

- **Authentication:** `Authorization: Bearer <mcp_token>` only. A `?token=` query is not a credential (a valid Bearer next to it is
  accepted, the query ignored). `401` otherwise. A request with an `Origin` that isn't in `MCP_ALLOWED_ORIGINS` exactly (also `null`) gets `403`.
- **Limits:** a body over 10 MiB gets `413` (before it is read when `Content-Length` says so). `tools/call` is limited per sliding minute
  (`429` with `Retry-After`; refused calls are not counted). A request reserves 4 x its body from the same in-flight budget as the gateway; if it
  doesn't fit, `503` with `Retry-After: 5`.
- **Tools:** this story ships none (the registry is empty); each tool call is one `withApi` call, so the cycle queue applies.
- **Log:** one line per request, `MCP <method> <rpc methods> -> <status>`: no query, token or body.

## The CLI's temp directory (A15 §4, A18)
Upstream's `server start` writes every multipart upload to its temp directory and never deletes it, and `/tmp` in the container is memory.
The supervisor therefore creates `/data/cli-tmp` (mode `0700`; an existing one is set to `0700`) and starts every CLI child with
`TMPDIR=/data/cli-tmp`; its own `TMPDIR` is unchanged. Before any CLI process starts while none is running (at start, and in each cycle after
the server has stopped) every entry in it is removed: a symlink is unlinked, never followed. If the path is not a real directory (a file, or a
symlink even to a directory) the supervisor logs `cannot create the CLI temp directory <path> (not a directory)` and exits 73 before any CLI
child starts. An entry that can't be removed is logged with its error code and the number left, never its name. The path is
`cli-tmp` next to the profile directory; the image doesn't set it.

## Profile snapshots and rollback (ADR-0005 R-S7)
When the installed CLI's version differs from the one recorded in `/data/profile-version.json` (`{"cliVersion":"<v>"}`, mode `0600`), the
supervisor writes `/data/snapshots/profile-<old>-<UTC YYYYMMDDTHHMMSSZ>.tar.zst` (mode `0600`, in a `0700` directory) before the first CLI
process starts, because the first start of a newer CLI may migrate the profile one way. `<old>` is `unknown` when there is a database but no
readable record. A first install (no database) takes no snapshot. The record is written after the snapshot, so a crash-looping image
snapshots once. The three newest snapshots are kept (by the timestamp in the name; the one just written is never deleted); other files in
the directory are left alone. The archive holds `profile/` without the top-level `log*.txt` (`log-clipper.txt` holds the Data API token) and
`tmp/`.
**A snapshot holds the sync password and every note and attachment in plaintext** (the profile stores them unencrypted, ADR-0008), so
it is as secret as the data volume: copying it off the volume makes the copy a secret to protect. The Data API token inside it is stale
and harmless, because it is rotated at every start. `/healthz` reads `starting` while it is written. If it can't be written (disk full, `tar` or
`zstd` fails), the start is refused with exit 73 and one line, `cannot write the profile snapshot (<reason>); free space on the data volume,
or move /data/profile away to re-sync from the server`. Each snapshot costs about the profile's compressed size on the data volume.

**Restore** (to roll back to the older image): stop the stack, then run this block in a one-off container of the image you roll back to, with
the volume mounted, for example
`podman run --rm -v <volume>:/data -e DATA=/data -e SNAPSHOT=/data/snapshots/<file> --entrypoint sh <image> -eu -c '<the block>'`.
It extracts into `restore.tmp`, moves the current profile aside to `profile.before-restore-<time>` (it is never deleted: remove it yourself once
the restored profile works, it takes disk space), puts the snapshot's profile in place and rewrites the record with the snapshot's version.

```sh restore-snapshot
name=${SNAPSHOT##*/}
case $name in
	profile-*-????????T??????Z.tar.zst | profile-*-????????T??????Z-[0-9]*.tar.zst) ;;
	*) echo "SNAPSHOT must be a file named profile-<old>-<time>.tar.zst" >&2; exit 1 ;;
esac
[ -f "$SNAPSHOT" ] || { echo "SNAPSHOT is not a regular file" >&2; exit 1; }
if [ -e "$DATA/restore.tmp" ] || [ -L "$DATA/restore.tmp" ]; then
	echo "$DATA/restore.tmp exists: remove it first" >&2
	exit 1
fi
old=${name#profile-}
old=${old%.tar.zst}
old=${old%-????????T??????Z*}
mkdir -m 0700 "$DATA/restore.tmp"
trap 'rm -rf "$DATA/restore.tmp"' EXIT
tar --zstd -xpf "$SNAPSHOT" -C "$DATA/restore.tmp"
[ -d "$DATA/restore.tmp/profile" ] && [ ! -L "$DATA/restore.tmp/profile" ] || { echo "the archive holds no profile/ directory; nothing was changed" >&2; exit 1; }
if [ -e "$DATA/profile" ] || [ -L "$DATA/profile" ]; then
	mv "$DATA/profile" "$DATA/profile.before-restore-$(date -u +%Y%m%dT%H%M%SZ)"
fi
mv "$DATA/restore.tmp/profile" "$DATA/profile"
(umask 077; printf '{"cliVersion":"%s"}\n' "$old" > "$DATA/profile-version.json.tmp")
mv "$DATA/profile-version.json.tmp" "$DATA/profile-version.json"
```

## How a successful sync is recognised
`joplin sync` (CLI 3.7.1) exits 0 even when the sync failed, and prints no error at all when the target refuses
connections. The supervisor therefore requires all of: the target's public `GET /api/ping` answers
`{"status":"ok"}` right before and right after the sync, exit code 0, a `Completed:` line and no `Last error:` line
(the profile's locale is fixed to `en_GB`). A failed attempt keeps `/healthz` at 503 and is retried after 1 s, 2 s, 4 s … capped at 60 s.

## Lifecycle
States: `starting → syncing → serving ⇄ cycling → stopping`, and `degraded`. A cycle runs in this order (ADR-0003
Decision 2): the target check (ping and session probe) while the old server still serves, a drain of the Data API calls in
flight (at most `CYCLE_QUEUE_TIMEOUT`; calls queue from here), stop `server start`, `config --import` with a fresh
`api.token` on stdin, `sync`, `e2ee decrypt --force`, `server start`, wait for `/ping`, and the queued calls run on the new
server. A failed check skips the cycle without an outage. After the first success, a cycle that fails or crashes after the
server was stopped is served back: decrypt (if `sync` ran) and `server start` with a fresh token before the backoff wait,
so the Data API is down only inside an attempt. Failed attempts retry after 1 s, 2 s, 4 s … 60 s, or after a 429's
`Retry-After` if that is longer. A CLI child that ends with a non-zero code or an unsent signal, or a `server start` that
ends on its own, is a crash; five crashes within two minutes make the state `degraded` with reason `crash-loop` (one attempt per 60 s;
only a success ends it, or a configuration failure replaces it). A sync target that is down backs off but never degrades.
Cycles start from a timer (`SYNC_INTERVAL`), a debounce after writes made with `withApi(…, { write: true })`, and
`supervisor.triggers.request('manual')` (`sync_now`); they coalesce and start at least 30 s apart.

## E2EE
A wrong or missing master password is not a crash. `joplin sync` prints `/!\ Your password is needed to decrypt some of your
data.` (locale `en_GB`) when an enabled master key is not unlocked, and `e2ee decrypt --force` then exits 1: the state
becomes `degraded` with `reason` `e2ee-password` (`/status` label `e2ee:password`), attempts continue once a minute and
the supervisor never exits. A decrypt that exits 1 without that line is `e2ee-decrypt` (`e2ee:decrypt`; the log says to
remove the secret if the account does not use E2EE). Other ends (a signal, another code) are crashes as before. Without the
secret no decrypt runs, and the sync line alone gives `e2ee-password`. Secrets are not re-read: fix the secret and restart
the container. A serve-back in this state starts no decrypt.

## Exit codes
`3` the syncVersion guard refused: the installed CLI's `syncVersion` differs from the one in `upstream/joplin-version.json`
(`/app/upstream/joplin-version.json` in the image), or either can't be read; one log line names `syncVersion` and the values or the path
that could not be read, never file content, and it runs after the exit-64 checks and before the profile, the health endpoint and any CLI
command (the fix is an image built for that CLI). `64` invalid configuration (the message names the variable or file, never a value), `70`
the installed CLI doesn't match the pinned version, `73` the profile directory can't be created.
`SIGTERM` stops the CLI children (SIGKILL after 3 s) and exits 0, well inside podman's 10 s stop timeout.

## Development
`corepack yarn test` runs the unit tests (`src/*.test.ts`, with a fake CLI in `src/testing/`); the contract suite
(`corepack yarn test:contract tests/contract/m1-s5`) builds and runs the real image.
