# Worklog M3-S6a: Data API gateway, routing, authentication, cycles and access log (ADR-0003 A14)

Branch `feat/M3-S6-data-api-gateway`, started at `4314317` (QA's RED round 2). Engineer: senior-engineer. S6b (body cap, `file:` guard, re-escaping) and S6c (tunnel) are not built; `tests/unit/m3-s6b` fails as expected.

## Approach
- **`deploy/web/Caddyfile`**: a named matcher `@data_api` (`path /api /api/*` plus `expression '{$DATA_API_GATEWAY_MODE}' == 'on'`) with a `handle` before the static handler on `:8080` only. Inside: `Cache-Control: no-store, no-transform` (the upstream's own value removed with `header_down -Cache-Control`), a literal `reverse_proxy headless:8090` with `header_up -Cookie` and `-Cf-Access-*` (three headers), Authorization untouched, `flush_interval -1`, `transport http { dial_timeout 10s }`. No `health_*`, no `response_header_timeout`. Off, the matcher is false and `/api/*` falls through to the static handler's 404 as before; `:8089` is untouched.
- **Log filter**: in both log blocks `request>uri query { replace token REDACTED }` became `request>uri multi_regexp` with two rules: `^(/(?:api|mcp)(?:/[^?]*)?)\?.*` to `$1` (the whole query goes), then `token=[^&]*` to `token=REDACTED` (every other URI as before). Checked by hand against caddy 2.11.6 (`2-alpine`): `/api/search?query=AAA&token=S` logs `/api/search`; `/joplin-server/api/ping?keep=K&token=TT` logs `...?keep=K&token=REDACTED`.
- **Entrypoint**: `DATA_API_GATEWAY` unset, empty or `false` gives `DATA_API_GATEWAY_MODE=off`, `true` gives `on`, anything else `fail` (exit 64, one line naming the variable). The mode is exported for the Caddyfile and shown in the startup line.
- **`config.ts`**: `parseFlag` (exact values) for `DATA_API_GATEWAY` and `GATEWAY_ALLOW_FILE_URLS` (validated also while off); `readGatewayToken` reads the `gateway_token` secret (one trailing newline stripped by `readSecretFile`) and checks `^[A-Za-z0-9._~-]{32,512}$`. The message names the secret and the rule (32 to 512), never the value. Config gained `gatewayEnabled`, `gatewayToken`, `gatewayAllowFileUrls`. The supervisor passes the token to `redactor.addSecret`.
- **`healthServer.ts`**: an optional `gateway` handler gets `/api` and `/api/*`; `requestTimeout` is 300 000 with it, 10 000 without; `headersTimeout` stays 10 000.
- **`gateway.ts`** (new), per request, A14's order:
  1. Credentials are read from `rawHeaders` (every `Authorization: Bearer ...` line; scheme case-insensitive, any run of spaces after it; a bare `Bearer` is a presented empty credential; `Basic` is ignored) and from every query parameter whose name `querystring.unescape`s to `token`. All must match: SHA-256 digests compared with `timingSafeEqual`. Failure: 403, the one JSON body, `Connection: close`, body unread.
  2. Route on the exact string after `/api`: no `\`, leading `/`s trimmed, first segment in the allow-list, else 404 `{"error":"Not Found"}`.
  3. `strategy.withApi` with `write` (not GET/HEAD/OPTIONS), `search` (GET `/search...`), `resource` (GET `/resources/<32 hex>/file`; any other id shape is not held, because the probe interpolates the id into a path).
  4. `http.request({ path })` with `<rest>?<client pieces without token parameters, raw, in order>&token=<internal>`; only Content-Type and Content-Length are sent; `agent: false`.
  5. Relay of status, body and Content-Type, Content-Disposition, Content-Length. `SyncingError` gives 503 + `Retry-After` + its body; a connection error gives 502 with a fixed body (its text is dropped: it may name the URL); the shutdown refusal gives 503. After the headers went out a failure destroys the response.
  6. One log line on `res` `close`, through the supervisor's logger: `gateway <METHOD> <path> <status> <ms> ms`, no query, 200 characters then `…`, bytes outside printable ASCII percent-encoded.
- **Internal token**: only `forward` builds a URL with it, in the request path to the CLI. It is in no response, log line or error text. The gateway token is a redactor secret. Checked by `lg01`/`au05` (QA) and by the contract `ac13-scan`.
- **README** (`packages/headless/README.md`): settings, token format, auth, routes, cycles, headers, no CORS (L31), log line.
- **Own tests**: `config.test.ts` (updated literal, new gateway case).

## Commands and outcomes
Logs in `test-results/verify/m3-s6a/` (gitignored).
| Command | Result |
|---|---|
| `corepack yarn tsc --noEmit -p .` | first run: TS1294 (`erasableSyntaxOnly`: a parameter property in `UpstreamError`); fixed; then clean |
| `corepack yarn jest tests/unit/m3-s6/ tests/unit/deploy` | 10 suites, 45 of 45 (17 s) |
| `corepack yarn lint` | exit 0, no output (`se-lint.log`) |
| `corepack yarn test` | 5 suites failed, 14 tests (`se-test.log`): `packages/headless/src/config.test.ts` (my own literal; fixed, 17 of 17), `tests/unit/m3-s6b/*` (3 suites, 12 tests: S6b, expected), `tests/unit/harness/spawnKill.test.ts` `sk-01` (dispute D1, below) |

Contract, one suite at a time in the background (`timeout 3600 corepack yarn test:contract --verbose tests/contract/<suite>`); logs `se-contract-<suite>.log`, summary `se-contract-summary.log`. They ran on the code of `b37481b` plus the test-only and doc commits after it.
| Suite | Result | Duration |
|---|---|---|
| `tests/contract/m3-s6 -t 'ac11\|ac13\|headless-off'` | 10 passed, 3 skipped by the filter (the S6b tests): `ac13-scan`, `ac11-equal`, `ac11-writes`, `ac11-neg`, `ac11-routes`, `ac11-o18`, `ac11-web-off`, `ac11-headless-off`, `ac11-cycle-503`/`ac11-search-503`, `ac11-cycle-wait`/`ac11-search` | about 16 min |
| `tests/contract/m1-s6` (web) | passed | about 17 min |
| `tests/contract/m3-s5` | passed | about 6 min |
| `tests/contract/m3-s4` | passed | about 17 min |
| `tests/contract/m3-s2` | 5 of 6; `ac19-healthz-cycles` failed once (line 217: the direct `dataApi` read made right after "/healthz ready" got no status, i.e. it hit a cycle's outage window with the gateway off, nothing of S6a involved). Rerun alone `-t ac19`: passed (`se-contract-m3-s2-ac19-rerun.log`, 183 s). Looks like a timing flake of the test's own read; QA may want to wait for `apiUp` before that read. | 26 min |

## ADR deviations
None.

## Disputes
D1 in `docs/test-plans/M3-S6.md`: `tests/unit/deploy/web-entrypoint-gateway.test.ts:27` has a `spawnSync` with `timeout` and no `killSignal: 'SIGKILL'`, so QA's own guard `tests/unit/harness/spawnKill.test.ts` `sk-01` fails in the full `corepack yarn test`. Awaiting QA. Not built around.

## Upstream-first
No shim, no patch. The gateway uses only the REST Data API through the CLI's own HTTP server; `web` uses stock Caddy modules (`reverse_proxy`, `multi_regexp`).

## Follow-ups
- Code-review items named by QA: the constant-time compare (`tokenMatches`) and the percent-encoding of the logged path (`loggedPath`).
- `deploy/web/README.md` does not mention `DATA_API_GATEWAY` yet; the user-facing deployment docs (compose files, the secret) belong to a later story.
- The web log filter now uses `multi_regexp`, so a parameter whose name merely ends in `token` (`xtoken=`) is also redacted: over-redaction only.

## Round 2 (lead's r1 findings, branch at `ce0ef7f`)
Logs in `test-results/verify/m3-s6a-r2/`.
- **C1** (`gateway.ts`): `clientGone(req, res)` (`res.destroyed || res.closed || req.socket.destroyed || req.errored`) is checked before `withApi` and again at the start of `forward`; a departed client resolves the call without touching the CLI (so a queued write is never executed). Once the CLI request exists, `res` `close` before `writableFinished` (and a `req` error) destroys it and resolves. I did not use `req.destroyed`: Node sets it after a completed request, so it would also be true for a normal one.
- **C2**: the access line logs `499` when `!res.writableFinished` at `close`, else the real status.
- **C3**: `ShuttingDownError` exported from `apiQueue.ts` (its three refusal sites); the catch maps it to 503 "Notestead is shutting down" by type. Anything else is 500 `{"error":"Internal error"}` plus one line `Data API gateway: unexpected error on <METHOD> <path>: <name>: <message>` through the supervisor's redacting logger. (The line must not read ` gateway <METHOD> `, because `er01` tells it from the access line that way.)
- **C5** (`deploy/web/Caddyfile`, both filters): the first `multi_regexp` rule is now `(?i)^(/+(?:%2f)*(?:a|%41|%61)(?:p|%50|%70)(?:i|%49|%69)[^?]*|/+(?:%2f)*(?:m|%4d|%6d)(?:c|%43|%63)(?:p|%50|%70)[^?]*)\?.*` to `$1`: any case, escaped letters, repeated leading slashes. RE2 has no look-ahead, so "drop everything outside /joplin-server" was not expressible; over-matching (`/apix?...`) only drops more.
- **C6**: no change (A14).
- **C7** (`deploy/web/README.md`): `DATA_API_GATEWAY` row and a gateway section: `gateway_token` format, auth, routes, L31, and O19 = B (LAN only, not through the tunnel until S6c).

| Command | Result |
|---|---|
| `corepack yarn jest tests/unit/m3-s6/ tests/unit/deploy` | first run 50 of 51: `er01` failed (my log line matched the access-line pattern); reworded; then 51 of 51 |
| `corepack yarn lint` | exit 0 |
| `corepack yarn test` | only `tests/unit/m3-s6b/*` fail (3 suites, 12 tests, expected); 1447 pass |
| `test:contract tests/contract/m3-s6 -t 'ac11\|ac13\|headless-off'` | 11 passed, 3 skipped (S6b), incl. `ac13-variants` and `ac13-scan` (about 17 min) |
| `test:contract tests/contract/m1-s4` | passed |

No ADR deviations, no disputes.

## Round 3 (C5 dot segments, branch at `276ea79`)
Caddy cleans the path before it matches, so `/./api`, `/%2e/api`, `/x/../api` and `/joplin-server/../api` reach the gateway while the log filter sees the raw URI. In both log filters of `deploy/web/Caddyfile` one rule was added before the `token=` rule, QA's suggestion unchanged: `(?i)^([^?]*/(?:\.|%2e){1,2}(?:(?:/|%2f)[^?]*)?)\?.*` to `$1` (any URI with a `.` or `..` segment, escaped or not, loses its query). I checked it against `gw-caddy04`; no disagreement, no dispute.

Logs in `test-results/verify/m3-s6a-r3/`.
| Command | Result |
|---|---|
| `corepack yarn jest tests/unit/deploy` | 8 of 8 (`gw-caddy04` included) |
| `corepack yarn lint` | exit 0 |
| `test:contract tests/contract/m3-s6 -t 'ac13-variants\|ac13-scan'` | `ac13-variants` passed; `ac13-scan` failed on `rawLogs.size >= 4` (0): that test reads the headless logs that the other S6a tests collect, so it cannot run alone with this filter. Not a code failure; QA may want the filter in the plan to be the full S6a one |
| `test:contract tests/contract/m3-s6 -t 'ac11\|ac13\|headless-off'` (the full S6a filter) | exit 0, all S6a rows passed incl. `ac13-variants` and `ac13-scan` |
| `test:contract tests/contract/m1-s4` | exit 0 |
