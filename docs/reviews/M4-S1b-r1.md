# Review M4-S1b r1: web's /mcp route, the exposure gate and the stdio bin

Verdict: APPROVE

Reviewed the local head `ba26c8f` (the A21 merge on top of QA's VERIFY `82cec53`). The SE's commits are `ae55f6b`, `9753e29`, `e9712a3`, `683d086` and `119515c`. CI on `119515c` was pending, so the x64 result is still to come from the coordinator.

The route, the gate, the entrypoint checks and the stdio configuration are correct and fail closed. The `read_body_idle 150s` change is well measured and has a small blast radius. I found no blocker and no major. The one real question, the stdio URL path rule (QA's F1), is for the architect, and I give my view below.

## Code findings

### Checked and sound
- **Caddyfile matchers and the gate.**
  - `@mcp_lan` is `path /mcp /mcp/*`, the mode expression `'lan'`, and `not remote_ip {$TRUSTED_PROXIES}`. That is the TCP peer, never `client_ip` and never a header, so forged `CF-Connecting-IP` or `X-Forwarded-For` can't open the route. It is the same mechanism as the A17 gateway gate.
  - A trusted peer in `lan` mode matches nothing and falls through to the static `handle`, so it gets the site's own 404. QA's contract rows compare status, headers (all but `Date`) and body with the route-off case. In `off` mode neither matcher matches (the expression is false), so the route does not exist.
  - `public` lifts only the peer condition. The supervisor still authenticates the bearer token, the Origin and the rate limits. `Cf-Access-*` headers and `Cookie` are dropped before the proxy, so a Cloudflare Access header can never stand in for the token. `Authorization` is passed through, as it must be.
  - The route sets `Cache-Control: no-store, no-transform` itself and removes the upstream's (`header_down -Cache-Control`), with `flush_interval -1`, no `response_header_timeout` and no active health check (A6 §4).
  - Caddy's path matcher is case-insensitive, so `/MCP` is relayed to the supervisor, which answers its own 404. That is only reachable by a peer already allowed, so nothing leaks.
- **Logs.** The access log filter was extended to treat `/mcp` like `/api`: the whole query is dropped, in any case or percent-escaped spelling. `Authorization`, `Cookie` and the `Cf-Access-*` headers are replaced by `REDACTED`. The stdio bin writes only fixed lines and the Data API address, never the token, to stderr, and stdout carries the protocol only.
- **Entrypoint exit-64 paths.** `MCP_ENABLED` and `MCP_PUBLIC` accept only unset, empty, `true` or `false`, and anything else fails naming the variable. `MCP_PUBLIC=true` without `MCP_ENABLED=true` fails with one fixed line, before Caddy starts. The mode (`off`, `lan`, `public`) is derived once and is printed in the start line. I ran `tests/unit/deploy/web-entrypoint-mcp.test.ts` and the harness fixture-port suite: 8 tests pass.
- **Stdio configuration parsing.**
  - The URL must be an absolute http(s) address without user info, query or fragment. A trailing `/` is removed.
  - Exactly one of the token variable or the token file. From a file, exactly one trailing `\n` or `\r\n` is removed, and the token must then be visible ASCII.
  - Every message names the variable and the rule, never a value. I ran `packages/mcp/src/stdioConfig.test.ts`: 5 tests pass, including the "not echoed" check.
  - A bad configuration exits 64 before stdin is read. The token reaches the Data API only as the query that `data-api-client` builds, per call.
- **Shared SDK server.** The HTTP and stdio transports share `sdkServer.ts`, so the per-call `ApiAccess` behaviour is identical. In stdio mode the access is fixed per process, which is right because there is no supervisor and no rotation.
- **Blast radius of `read_body_idle 150s`.**
  - It sits in the global `servers` block. It matters only while a request body is waiting to be read, so GETs are unaffected.
  - For the M3 gateway it is the intended fix. A queued gateway call could be cut at 60 s with a 499 against a valid `CYCLE_QUEUE_TIMEOUT` of up to 90 s. QA's `sa-neg` reproduces it, and `sa-gateway` shows GET, POST and PUT `/api/*` and POST `/mcp` answered after 95 s.
  - It also widens, from 60 s to 150 s, the time a client may leave a body unread on any POST route on the public listener (for example `/joplin-server/api`). That is a small slow-body exposure, and Caddy's other server limits still apply. A21 states the rule (at least 120 s) and is the correct place for it.
  - The measurement and the A21 amendment are the SE's and the architect's finding. It was reproduced with a bare Caddy and a plain proxy, which rules out our configuration as the cause.
- **In-package tests.** `stdioConfig.test.ts` lives under `packages/**`, so the SE may own it. It has positive and negative rows.

### Minors
- **m1 (minor): the stdio URL path rule (QA's F1).** `parseDataApiUrl` refuses any path, which is stricter than R-S1b §2 (no query, fragment or user info). It prevents `NOTESTEAD_DATA_API_URL=http://web:8080/api`, which is the only way to reach the M3 gateway from stdio.
  - **My view for the architect's ruling:** allow a path and let `data-api-client` prepend it, or rule explicitly that stdio targets only a Joplin desktop or CLI Data API at the root. If the answer is "root only", QA should add a row pinning the refusal, and R-S1b §2 should say so. Either answer is fine. The ambiguity should not reach users.
  - It is not a blocker, because desktop Joplin and the CLI serve at the root and S1b has no tools yet.
- **m2 (minor, for M5): the bin is a `.ts` file with a shebang.** Node strips types only outside `node_modules`, so a published or `npx`-run package will fail with `ERR_UNSUPPORTED_NODE_MODULES_TYPE_STRIPPING`. The package is `private` and runs from the repo or the image today, so it works. When the delivery story publishes `notestead-mcp`, the bin must ship as built JavaScript. Record this in the M5 work order.
- **m3 (nit): `process.exit(0)` on stdin end** leaves no chance for a pending response to flush if a request is in flight. With no tools, harmless. Re-check in M4-S2.

## Process findings
- **P1 (minor): the undeclared deviation.**
  - The worklog's approach section says "no user info, query, fragment or path", so the stricter rule is visible there.
  - But the same worklog's "ADR deviations" says "None". A rule stricter than the ADR is a deviation and had to be listed, with a note for the architect.
  - QA caught it as F1, which is the system working. No code consequence. For future stories, the SE lists any rule stricter or looser than the ADR text under deviations.
- **P2 (pass), test-first.** RED `cf56353` and RED2 `b0e4600` precede the SE's `ae55f6b` to `683d086`. The A21 rows (`sa-gateway`, `sa-neg`, `sa-static`) came from QA after the SE's fix, with a recorded NEG. That is acceptable for a finding made during implementation, and the NEG shows the old behaviour.
- **P3 (pass), ownership.** No SE commit touches `tests/**`. The M4-H2 fixture-port work and the other test changes are QA's.
- **P4 (pass), the A21 amendment** is the architect's, in `docs/adr`, not the SE's.
- **P5 (note), CI.** x64 for `119515c` is pending. QA's evidence is arm64 only (jest 1614, M1-S1-T04, contract 13/13).

## Verification
- Read the diff `main...HEAD` for `deploy/web/Caddyfile`, the entrypoint, `packages/mcp/bin` and `src`, and the A21 text.
- `corepack yarn jest packages/mcp/src/stdioConfig.test.ts`: 5 pass.
- `corepack yarn jest tests/unit/deploy/web-entrypoint-mcp.test.ts tests/unit/harness/fixture-port.test.ts`: 8 pass.
- Checked which commits touch `tests/**`: none by the SE.
- I did not run the contract suite (heavy). I read QA's results.
