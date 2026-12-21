# Review M3-S6a r1: Data API gateway (routing, auth, cycles, access log; M3-AC11, M3-AC13)

Verdict: CHANGES_REQUESTED

Reviewed `main..HEAD` at `58a18a9`. The gateway is well built. Authentication, the allow-list, header filtering, secret handling and the web side all meet ADR-0003 A14. I found one major defect: a client that disconnects while its request is queued leaves a hung upstream request inside `withApi`. That stalls the next cycle's drain and leaks a socket. Everything else is minor.

## Code findings

### C1 (major) `packages/headless/src/gateway.ts:96-122`: a queued request whose client has already gone hangs inside `withApi`
**Problem.** `forward` registers `res.once('close')`, `req.on('error')` and `req.pipe(out)` only when `withApi` finally runs it. If the client aborted while the request was queued (a cycle's drain or restart, the case A6/A7 queueing is built for), `res` 'close' and `req` 'error' have already fired. `req` is destroyed, so `req.pipe(out)` never ends `out`. The upstream request is never sent and its promise never settles.

**Failure scenario.** An MCP or HTTP client with a 30 s timeout calls during a cycle and gives up. The cycle ends and `withApi` runs `forward`. `forward` never resolves, and the call stays in `inFlight_` (`apiQueue.ts:265-274`). At the next cycle `drain()` waits the full `CYCLE_QUEUE_TIMEOUT` ("stopping the Data API anyway", `apiQueue.ts:150`), so every sync is delayed by that long. The socket to the CLI is never closed. Any authenticated client can repeat this.

I reproduced the mechanism in isolation with a scratch script, `/tmp/claude-1000/s/111110026632/scratchpad/abort.mjs`. It copies `forward`'s wiring and aborts the client before the forward. The target never receives the request, and after 1 s `out` is neither finished nor destroyed (`req.destroyed=true`).

**Fix.** At the start of `forward`, and in the gateway before `withApi`'s callback does any work, check `req.destroyed || res.destroyed || res.closed`. If so, resolve at once and send nothing. Do not execute a write for a client that is gone. Ask QA for a unit test (client abort while queued; assert the call settles, the CLI gets no request and `inFlight_` drains).

### C2 (minor) `gateway.ts:129`: the access line logs 200 on a client abort (QA finding 1)
`res.statusCode` is still the default 200 when `res` closes before any response. Expected fix: log `499` or `-` when `!res.writableFinished`. This fits with C1.

### C3 (minor) `gateway.ts:161-163`: any unexpected `withApi` error becomes the "Notestead is shutting down" 503 (QA finding 2)
A programming error, such as the synchronous `httpRequest` throw for an invalid path, is reported as a shutdown. Expected fix: map only the real shutdown error to that 503. Everything else gets a 500 or 502 with a fixed body, and the real error goes to the log through the redactor.

### C4 (minor, accepted) `gateway.ts:121`: the body is streamed, not buffered (QA finding 3)
This is correct for S6a. S6b's cap, `file:` guard and re-escape need the whole body between route and queue. Note for S6b: the buffering must happen before `withApi`, and C1's abort check must cover the buffering too.

### C5 (minor) `deploy/web/Caddyfile` log filter: case and escape variants of `/api` are not stripped
Caddy's `path` matcher is case-insensitive and unescapes. A request to `/API/x` or `/%61pi/x` is proxied. The gateway answers it with the 404 of `healthServer`, because `isGatewayPath` is case-sensitive. But the log regexp `^(/(?:api|mcp)…` is case-sensitive and literal, so only `token=…` is redacted for that URI, and a query like `%74oken=…` is logged. No credential is accepted on that path, so exposure is limited to a client's own mistaken request. Fix: make the regexp `(?i)` and add `%61` forms, or match `@data_api` case-sensitively (`path_regexp`).

### C6 (minor) `gateway.ts:153`: `OPTIONS` is forwarded to the CLI
It is classed as read, and CORS is deliberately absent (L31). It is harmless, but the allow-list could be GET/HEAD/POST/PUT/DELETE and answer 405 otherwise. Optional.

### C7 (nit) `deploy/web/README.md` has no gateway section
It names neither `DATA_API_GATEWAY` nor the `/api` route, nor `DATA_API_GATEWAY_MODE`. The worklog defers this to a later story. Add a short section now, or record it in the backlog. The Caddyfile header comment is present.

### Checked and found correct
- **Credentials.** Every `Authorization` line in `rawHeaders` and every query parameter whose decoded name is `token` must match. The compare is SHA-256 digests under `timingSafeEqual`, so length does not leak. An empty `Bearer` fails and `Basic` is ignored. The 403 carries `Connection: close` and goes out before the body is read. Client `token` parameters are removed before the internal token is appended, so a `%74oken` variant cannot override it.
- **Route allow-list.** It is an exact first-segment match on the forwarded string. `\` is refused. `mcp`, `auth`, `master_keys` and `services` get 404. `//`, `%2e%2e` and `notes/../auth` are forwarded unchanged and never normalised, so they are no traversal.
- **Internal token.** It appears only in the request path to the CLI. Error text from the connection is dropped, and the log line carries no query. The gateway token is added to the redactor (`supervisor.ts`).
- **Headers.** The allow-lists hold both ways, and CORS headers are dropped.
- **Queue and timeouts.** The `withApi` flags are right, and the 503 has `Retry-After`. `requestTimeout` is 300 s only with the gateway on, and `headersTimeout` stays at 10 s.
- **Config.** The env values are exact, the token regex is as ADR-0008, and the message never echoes the value.
- **Web.** `:8089` never serves `/api`. The entrypoint exits 64 on bad values. `dial_timeout` is set and the stripped headers are right. `Cache-Control` is `no-store`.
- **Dependencies.** No new ones.

## Process findings

- **P1 (pass).** Test-first order holds: `3aa50a9`, `6d402a0`, `fcb1677` and `4314317` (QA RED) come before the SE commits `13214eb`, `b37481b` and `673dd0a`.
- **P2 (pass).** The SE's `fad878f` touches only `packages/headless/src/config.test.ts` (SE-owned) and the plan's §Disputes. `git log 4314317..HEAD -- tests/` lists only QA commits. No SE commit touches an ADR, and the ADR-0003 and ADR-0008 changes are from the architect and the merge.
- **P3 (pass).** D1 went through §Disputes, and QA decided it and fixed it in `b57df67`. The `ac19` race was also left to QA (`c87c409`) and not worked around.
- **P4 (pass).** The worklog matches my re-run, and it reports honestly the first `tsc` failure, the `sk-01` failure and the `ac19` flake.
- **P5 (pass).** Scope: nothing from S6b or S6c is built. `gatewayAllowFileUrls` is only parsed.
- **P6 (minor).** The worklog's own-test claim "update literal" is thin: no SE test covers the gateway code. That is fine as QA owns those. C1 shows the unit suite lacks an abort-while-queued case. This is for QA to add, not for the SE to blame.

## Verification
- `corepack yarn jest tests/unit/m3-s6 tests/unit/deploy`: 10 suites, 45 of 45 passed (matches the worklog). The `m3-s6b` failures are expected and out of scope.
- `corepack yarn tsc --noEmit -p .`: clean.
- The scratch abort reproduction for C1 (above): confirmed, the upstream request is never sent and never closed.
- No lint, contract, E2E or build run, per the brief. I did not re-run the contract suites. The worklog and QA's VERIFY report them passing on arm64, and CI covers the rest.
