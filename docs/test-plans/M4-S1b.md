# M4-S1b test plan: web's `/mcp` route, the exposure gate, and stdio

- **Story:** M4-S1b (`docs/backlog/M4.md` §M4-S1b), branch `feat/M4-S1b-mcp-web-stdio`, cut from `main` `023a159`.
- **ADRs:** 0004 (Decision 1, R-M4 §1 stdio, §6 web route and exposure, the M4-S1 split, R-S1b rulings), 0008 (MCP exposure), 0003 (A6 §4 no response-header timeout, A14 §2 switch values, A15 §1 LAN only, A17 the trusted-peer gate and its reference answer), 0006 (topology).
- **Criteria in S1b:**
  - M4-AC18 (contract): all of it;
  - M4-AC1: the through-`web` part (contract) and the stdio part (integration, against a CLI `server start` standing in for desktop Joplin).
- **Not in S1b:**
  - tools: S1b has none, so stdio's `tools/list` is empty, and the "no `sync_now` / `sync_status`" row is vacuous until M4-S2. The M4-S2 plan repeats that row with tools present.
  - the stdio bin's `?token=` on the wire: S1b's bin makes no Data API call (no tools). See Out of scope.

## How to run
- **Unit** (the entrypoint under `/bin/sh`, a stand-in `caddy`): `corepack yarn jest tests/unit/deploy/web-entrypoint-mcp.test.ts`
- **Integration** (the pinned CLI, a fresh profile, a fixture port from `tests/support/fixturePort.ts`; no containers): `corepack yarn jest tests/integration/m4-s1b`
- **Contract** (the web and headless images as built, a throwaway `joplin/server`, podman): `corepack yarn test:contract --verbose tests/contract/m4-s1b` (background, 3600 s timeout)
- **M1-S1-T04 at VERIFY** (the in-package tests rule, coordinator 2026-12-24): `node --test --test-reporter=spec --test-name-pattern 'M1-S1-T04' tests/acceptance/m1-s1/ac1-scaffold.test.mts`. The flag goes before the file.
- Locally on the Pi: one heavy job at a time, 1 worker. Logs go to `test-results/contract/m4-s1b/` and `test-results/m4s1b-qa/`.

## Acceptance criteria → tests

| Criterion (part) | Test IDs | Layer | Fixtures | Negative control | Data-level assertion |
|---|---|---|---|---|---|
| M4-AC1 through `web`: `initialize`, `tools/list` and `ping` succeed with the SDK client through web's `/mcp` | `ac1-web` | contract | `web` (route on, `MCP_PUBLIC` unset) on `front` and `back`; headless with `mcp_token`; the SDK client and raw HTTP at the LAN peer `.11` (`tests/fixtures/m4-s1a/mcp-client.mjs`) | `ac18-gate` (the same route refuses the trusted peer) | the supervisor's access lines show `MCP POST initialize -> 200` and `MCP POST tools/list -> 200` |
| M4-AC1 through `web`: the answer is JSON, without a session id, with `Cache-Control: no-store, no-transform` | `ac1-web` | contract | as above | `ac18-strip` (the upstream's `max-age` never shows) | as above |
| M4-AC18 gate: `MCP_PUBLIC=false`, a TRUSTED_PROXIES peer, even with a valid bearer and a forged `CF-Connecting-IP` / `X-Forwarded-For` (plus `X-Real-IP`), gets web's static 404: the same status, every header except `Date`, and the same body as `/mcp` with the route off | `ac18-gate` (7 cases: `bearer`, `forged-lan`, `no-token`, `query-token`, `get`, `options`, `trailing-slash`) | contract | `.10` cloudflared stand-in, the **second** entry of a two-entry `TRUSTED_PROXIES` (`.12` first, nothing runs there); `web-off` (route off) gives the reference; `CLIENT_IP_HEADER=CF-Connecting-IP` | the reference is taken twice and must match itself; `ac18-lan` (the same request from `.11` gets 200) | **the supervisor sees no request:** after the batch, two barrier pings from `.11` are the only new access lines |
| M4-AC18: a peer not in TRUSTED_PROXIES with the token gets 200 | `ac18-lan` | contract | `.11`, `web` | `ac18-gate` | `MCP POST initialize -> 200` logged |
| M4-AC18: `MCP_PUBLIC=true`, the tunnel peer with the token gets 200 and `Cache-Control: no-store, no-transform` | `ac18-public` | contract | `web-pub` (route on, `MCP_PUBLIC=true`) on `front` and `back`; `.10` | `ac18-gate` (the same peer, `MCP_PUBLIC=false`) | `MCP POST initialize -> 200` logged; the SDK client works from `.10` |
| M4-AC18 NEG: `MCP_PUBLIC=true` without a token → 401; a forged `Cf-Access-Jwt-Assertion` (and `-Authenticated-User-Email`) without a bearer → 401 | `ac18-neg` | contract | `web-pub`, `.10` | it **is** the negative control of `ac18-public` | both reached the supervisor (`MCP POST - -> 401` twice): the bearer decides, never Cloudflare Access |
| M4-AC18: Origin applies on both paths | `ac18-origin` | contract | `web` from `.11`, `web-pub` from `.10`; `MCP_ALLOWED_ORIGINS=https://notes.example.test` | `https://evil.example` → 403 on both; control: the allow-listed origin → 200 on both | status per path |
| M4-AC18: rate limits apply on both paths | `ac18-rate` | contract | `MCP_RATE_LIMIT_CALLS=6`; three `tools/call` through `web` from `.11`, then four through `web-pub` from `.10`, then one more through `web` | the first six → 200 (the control: the limit isn't hit early) | the seventh and eighth → 429 with `Retry-After` in whole seconds: one count per server, whichever path |
| R-M4 §6: the route strips `Cookie` and the Cloudflare Access headers, and passes `Authorization` | `ac18-strip` | contract | `web-rec` (route on, `MCP_PUBLIC=true`) on a network of its own, where `headless:8090` is the recorder (`tests/fixtures/m4-s1b/upstream-recorder.mjs`) | `Authorization` arrives (so "nothing arrived" can't pass) | the recorder's echo of every request header it received |
| R-M4 §6: `Cache-Control` is the route's alone | `ac18-strip` | contract | the recorder answers `Cache-Control: max-age=600, public` | | the directives are exactly `no-store`, `no-transform` |
| R-M4 §6 / A6 §4: no response-header timeout of 90 s or less | `ac18-slow` | contract | the recorder delays its answer 95 s (`X-Nst-Delay-S`) | | 200 after at least 95 s |
| R-M4 §6 / CLAUDE.md: web's logs drop the query of `/mcp`; no token in any log | `ac18-scan` (GUARD) | contract | every log of the suite | the control: web's log holds `/mcp` access lines | no MCP token, no Data API token the suite read, no unredacted `token=` value in `web`, `web-pub`, `web-rec` or `headless`. `ac18-gate`'s `query-token` case sends the token in the query on purpose |
| R-M4 §6, R-S1b §1: the web switches take `true`/`false`/unset/empty; anything else exits 64 naming the variable, before Caddy starts | `mcp-entry01` (GUARD), `mcp-entry02` (`MCP_ENABLED`), `mcp-entry03` (`MCP_PUBLIC`, with `MCP_ENABLED=true`) | unit | the real entrypoint, a stand-in `caddy` | `mcp-entry01` (the accepted values start Caddy) | exit code and the "Caddy started" marker |
| R-S1b §3: `MCP_PUBLIC=true` without `MCP_ENABLED=true` exits 64 with `MCP_PUBLIC=true needs MCP_ENABLED=true`, before Caddy starts | `mcp-entry04` (`MCP_ENABLED` unset, empty, `false`) | unit | as above | control in `mcp-entry01`: both `true` starts Caddy | exit code, the exact line once, the "Caddy started" marker |
| M4-AC1 stdio: the stand-in is real | `st00` (harness control) | integration | the pinned CLI `server start`, a fresh profile, a throwaway token, a fixture port | a wrong token → 403 | `GET /folders` with the token → 200 |
| M4-AC1 stdio: the `bin` exists | `st01` | integration | `packages/mcp/package.json` | | `bin["notestead-mcp"]` names a file that exists |
| M4-AC1 stdio: `initialize`, `tools/list`, `ping` succeed over stdio, configured with a Data API URL and a token (env) | `st02` | integration | the SDK `StdioClientTransport` client (`tests/fixtures/m4-s1b/stdio-client.mjs`) spawns the bin; the token is in the env, never in argv | `st05a`–`st05h` | server name `notestead-mcp`, the `tools` capability, `ping` → `{}`; `tools/list` holds no `sync_now`/`sync_status` (vacuous in S1b, see above); the token is not on stderr |
| M4-AC1 stdio: the token from a file; one trailing newline stripped (R-S1b §2) | `st03` (`\n`, and the URL with a trailing `/`), `st03b` (`\r\n`) | integration | as above, `NOTESTEAD_DATA_API_TOKEN_FILE` (mode 0600) | `st05e` (a trailing space), `st05h` (two trailing newlines: only one is stripped) | as above |
| MCP stdio transport: stdout is the protocol only | `st04` | integration | the bin, raw newline-delimited JSON-RPC | | every stdout line is a JSON-RPC 2.0 message; the answers carry ids 1 and 2 |
| M4-AC1 stdio NEG, R-S1b §2: missing or bad configuration exits 64 before stdin is read | `st05a` (no URL), `st05b` (no token variable), `st05b2` (an empty `NOTESTEAD_DATA_API_TOKEN`), `st05c` (both token variables), `st05d` (a URL with a query, a fragment, user info, a non-http(s) scheme, or relative), `st05e` (a token file with a trailing space), `st05f` (an empty file; a file holding only a newline), `st05g` (a missing file; a directory), `st05h` (a token holding a space or a tab; a file with two trailing newlines) | integration | the bin, with stdin **left open** and nothing written: a bin that read stdin first would not exit | they **are** the negative controls of `st02`/`st03`/`st03b` | exit **64**; exactly one stderr line naming the variable; empty stdout; neither the token nor the offending value (a random marker in it) on stderr |

## Interpretations (QA decisions the tests encode)
- **I1, the reference answer** (A17 §1, as `m3-s6c/lan-only`): "web's static 404 for `/mcp` with the route off" is `web-off`'s answer to the same request from the same peer. Compared: the status, every header except `Date` (names lower case, sorted), and the body. Every reference status must be 404: if the static site answers `POST /mcp` or `OPTIONS /mcp` with something else (a 405 from `file_server`, for example), that is a **finding against M4-AC18's wording**, not a reason to change the comparison. See Q4.
- **I2, "the supervisor sees no request":** proved by the supervisor's own access lines (`MCP <method> <rpc methods> -> <status>`, packages/mcp, one per request). A barrier of two pings from `.11` is sent after the batch. Once both are logged, any earlier request that reached the supervisor has been logged too, so a missing line is real.
- **I3, one rate count per server:** both paths reach the same supervisor, and its limiter counts `tools/call` requests whichever way they came. S1b has no tools, so a call names a tool that doesn't exist. It is still counted (R-S1a: step 7, the limit, comes before the SDK answers) and answered 200 with a JSON-RPC error. If the SE finds that an unknown tool isn't counted, raise it under Disputes.
- **I4, both peers forged:** `forged-lan` names the LAN peer's real address in all three client-IP headers. The gate keys on the TCP peer (A17 §1), so this must not let the trusted peer in.
- **I5, the recorder stand-in:** the strip and timeout rows need to see what `web` forwards, and to delay an answer. The supervisor doesn't echo headers and can't be made slow on purpose, so `web-rec` is a real `web` container whose `headless:8090` is a recorder on a network of its own. The route under test is unchanged; only its upstream is a fixture.
- **I6, the stdio stand-in:** the CLI's `server start` is the desktop Data API (same ClipperServer code). `st00` proves it accepts the token and refuses a wrong one.

## Seams (brief for the senior engineer)
- **W1, the route switch** (Q1; the tests read the name from `tests/contract/m4-s1b/support.ts` `mcpRouteEnv`): `MCP_ENABLED`, default off. Values as `DATA_API_GATEWAY` (A14 §2): unset, empty and `false` mean off; `true` means on; anything else → exit 64 with one stderr line naming the variable, before Caddy starts. Off: `/mcp` and `/mcp/*` are the static site's 404, exactly as today.
- **W2, `MCP_PUBLIC`:** the same values. `MCP_PUBLIC=true` while `MCP_ENABLED` is not `true` → exit 64 before Caddy starts, with one stderr line `MCP_PUBLIC=true needs MCP_ENABLED=true` (R-S1b §3; as `CLIENT_IP_HEADER` without `TRUSTED_PROXIES`). `false` (the default): a request whose TCP peer is in `TRUSTED_PROXIES` never enters the route (the peer address, never `client_ip` or a header, as the `@data_api` matcher). `true` lifts only that condition.
- **W3, the route** (R-M4 §6, modeled on `@data_api`):
  - `path /mcp /mcp/*` → `reverse_proxy headless:8090`, path unchanged;
  - `Cache-Control "no-store, no-transform"` set by the route; the upstream's `Cache-Control` removed;
  - `header_up -Cookie`, `-Cf-Access-Jwt-Assertion`, `-Cf-Access-Authenticated-User-Email`, `-Cf-Access-Client-Secret`; `Authorization` passes;
  - no `response_header_timeout` of 90 s or less, no active health check;
  - the access log drops the whole query of `/mcp` and `/mcp/*` (the existing rule 7 covers `/mcp`; check `/mcp/` too).
- **S1, the stdio bin** (Q2): `packages/mcp/package.json` gets `"bin": { "notestead-mcp": "<file>" }`. The tests run it as `node <file>` from the repo with Node 24. A `.ts` file works here (type stripping outside `node_modules`). Note for the ci-cd-specialist (M5): a published package needs JS, because Node doesn't strip types under `node_modules`.
- **S2, stdio configuration** (R-S1b §2):
  - `NOTESTEAD_DATA_API_URL`: an absolute `http:` or `https:` URL (e.g. `http://127.0.0.1:41184`) with no query, fragment or user info; a trailing `/` is allowed and removed. It may carry a **path prefix** (R-S1b §6, e.g. `http://<web>:8080/api` for the gateway): the rules and the client's escape guard are in "R-S1b §6: the URL path prefix" below.
  - exactly one of `NOTESTEAD_DATA_API_TOKEN` or `NOTESTEAD_DATA_API_TOKEN_FILE`. From a file, **one trailing newline** (`\n` or `\r\n`) is stripped, and the rest is used exactly (A14 §3).
  - after the strip, the token must be non-empty and hold no whitespace or control character.
  - any missing or bad configuration (a missing URL or token, a URL breaking the rule, both token variables, an empty or unreadable file, a bad token) gives **exit 64** before stdin is read, with one stderr line naming the variable and the rule, never the value, and nothing on stdout.
  - no start probe of the Data API (R-S1b §4): a correct configuration starts even when Joplin isn't running.
- **S3, stdout is the protocol:** logs go to stderr only, and never hold the token. In S1b the server name is `notestead-mcp` (the same as the HTTP server), with the `tools` capability.
- **S4, in-package tests** (coordinator rule, 2026-12-24; M1-S1-T04): the bin and its configuration parsing live in `packages/mcp`, which already has `src/index.test.ts`. Add in-package unit tests for the configuration parsing (`packages/mcp/src/*.test.ts`). If you add a new workspace instead (say, `packages/mcp-stdio`), it **must** ship its own `src/*.test.ts`, or M1-S1-T04 fails at VERIFY.
- **S5, the web image** needs no new file outside `deploy/web/`. The entrypoint exports the derived modes next to `DATA_API_GATEWAY_MODE`, and its start line may name them (it must not print a token).

## Fixtures
- `tests/fixtures/m4-s1a/mcp-client.mjs` (extended, backward-compatible): `allHeaders: true` returns every response header except `date`, sorted; `timeoutMs` bounds a request; results carry `elapsedMs`.
- `tests/fixtures/m4-s1b/upstream-recorder.mjs`: the `headless:8090` stand-in for `web-rec`. It echoes the method, the URL and every request header, answers with `Cache-Control: max-age=600, public`, and delays the answer by `X-Nst-Delay-S` seconds (1–200).
- `tests/fixtures/m4-s1b/stdio-client.mjs`: the SDK stdio client. It spawns the bin, runs `initialize`, `tools/list` and `ping`, and returns the bin's stderr for the scan. Self-checked against a throwaway SDK stdio server before RED: `{"ok":true,"serverName":"notestead-mcp","capabilities":["tools"],"tools":[],"ping":{}}`.
- `tests/contract/m4-s1b/support.ts`: the front addresses, the client runner (tokens on stdin), the access-line reader, the barrier, the recorder network, and the switch names (`mcpRouteEnv`, `mcpPublicEnv`: one line each, if Q1 renames them).
- `tests/contract/support/services.ts` `WebEnv` gains `MCP_ENABLED` and `MCP_PUBLIC`.

## Out of scope
- **The stdio bin's `?token=` on the wire** (R-M4 §1). S1b's bin has no tools, so it makes no Data API call. The per-call token is M4-AC19's unit row (S1a, `data-api-client`). M4-S2's plan adds a stdio row with a real tool call against a recorder, checking the `?token=` query and the absence of any token in the bin's logs.
- **stdio against the headless gateway** (R-M4 §1: possible from the LAN). Not an S1b criterion; M4-S2 may add it with tools.
- **For the M4-S2 plan (R-S1b §4, new M4-S2 criterion):** a stdio tool call against an unreachable URL, or with a token the Data API refuses (403), returns an `isError` tool result whose text names the cause and the variable to check (`NOTESTEAD_DATA_API_URL` / `NOTESTEAD_DATA_API_TOKEN`), never the token. Planned rows: an unreachable fixture port, and the CLI stand-in with a wrong token, each with a control (the right URL and token → a normal result), and a stderr scan for the token.
- **`server.json` names** (R-S1b §2): a static check comparing `packaging/mcp/server.json` with these variable names, once that file exists (M5). Not an S1b row.
- **A real Cloudflare tunnel or Access.** `.10` stands in for cloudflared, as in M1-AC11 and A17.
- **The read-only and writes-limit contract rows:** M4-S2 (R-S1a §1).

## RED evidence (arm64, the Pi, 2026-12-24)
Base `023a159` plus M4-H2 (`41c3474`). Nothing of S1b is built: `deploy/web` has no `/mcp` route, the entrypoint ignores `MCP_ENABLED`/`MCP_PUBLIC`, and `packages/mcp` has no `bin`.

| Layer | Command | Result | Duration | Log |
|---|---|---|---|---|
| unit + integration | `corepack yarn jest tests/unit/deploy/web-entrypoint-mcp.test.ts tests/integration/m4-s1b` | 8 failed, 2 passed | 15 s | `test-results/m4s1b-qa/red-unit-int.log` |
| contract | `corepack yarn test:contract --verbose tests/contract/m4-s1b` | 9 failed, 1 passed | 403 s | `test-results/m4s1b-qa/red-contract.log` (run 2); `red-contract-run1.log` (run 1, before the gate reorder); containers in `test-results/contract/m4-s1b/` |
| lint | `corepack yarn lint` | clean | | `test-results/m4s1b-qa/lint.log` |

Failure reasons, by row:
- `mcp-entry02`, `mcp-entry03`: each rejected value gives `{code: 0, caddyStarted: true}`, expected `{code: 64, caddyStarted: false}`. The entrypoint doesn't validate the new variables yet. `mcp-entry01` (GUARD) passes.
- `st01`: `{"missing": "Missing feature (M4-AC1 stdio, ADR-0004 R-M4 §1): packages/mcp/package.json has no bin \"notestead-mcp\""}`.
- `st02`, `st03`, `st04`, `st05a`, `st05b`: the same `Missing feature …` error, thrown before the bin would run.
- `st00` (harness control) passes against the real CLI: the token gives 200, a wrong token 403.
- All 9 failing contract rows fail with `Missing feature (M4-AC18, ADR-0004 R-M4 §6): web answers /mcp from a peer outside TRUSTED_PROXIES with 404 although MCP_ENABLED=true (no /mcp route to headless:8090)`. In `ac18-gate`, the failure comes after its reference and comparison assertions passed: all 7 cases give 404 from `web-off`, the reference matches itself, and today's `web` matches it. So the row is not vacuous: it fails only at the barrier, which needs the route.
- `ac18-scan` (GUARD) passes: no token in any log, and web logged `/mcp`.
- The stdio client fixture was self-checked against a throwaway SDK stdio server (Fixtures).

## RED2 evidence (arm64, the Pi, 2026-12-24, after R-S1b)
Base `9060c46` (R-S1b merged). Only the unit and integration rows changed; the contract suite is unchanged (RED evidence above).

| Layer | Command | Result | Log |
|---|---|---|---|
| unit + integration | `corepack yarn jest tests/unit/deploy/web-entrypoint-mcp.test.ts tests/integration/m4-s1b` | 17 failed, 2 passed (19) | `test-results/m4s1b-qa/red2-unit-int.log` |
| lint | `corepack yarn lint` | clean | `test-results/m4s1b-qa/lint2.log` |

- `mcp-entry04`: each case gives `{code: 0, caddyStarted: true, line: 0}`, expected `{code: 64, caddyStarted: false, line: 1}`. The entrypoint doesn't know the rule yet. `mcp-entry02` and `mcp-entry03` fail as in RED (exit 0, Caddy started).
- `mcp-entry01` (GUARD, with the control that both `true` starts Caddy) passes.
- `st01`: `{"missing": "Missing feature (M4-AC1 stdio, ADR-0004 R-M4 §1): packages/mcp/package.json has no bin \"notestead-mcp\""}`.
- `st02`, `st03`, `st03b`, `st04`, `st05a`, `st05b`, `st05b2`, `st05c`, `st05d`, `st05e`, `st05f`, `st05g`, `st05h`: the same `Missing feature …` error (13 rows), thrown before the bin would run.
- `st00` (the CLI stand-in) passes.

## read_body_idle: a gap in M3's gateway rows (ADR-0003 A21, VERIFY 2026-12-24)
- **The finding (SE, `683d086`).** Caddy 2.11's default `read_body_idle` (1 min) aborts a request whose body hasn't been read, and `reverse_proxy` doesn't read it while it waits for the upstream. So `ac18-slow` got 499 at 60 s. The SE fixed it with `servers { timeouts { read_body_idle 150s } }`.
- **QA's decision: yes, a gap in M3's tests.** A gateway call queued behind a sync cycle can wait up to `CYCLE_QUEUE_TIMEOUT` (at most 90 s, A6 §4), but no M3 row held a call through `web` past 60 s: `m3-s6` `ac11-cycle-wait` asserts at least 5 s, and the CYCLE_QUEUE_TIMEOUT rows use 1 s. The architect ruled A21: every timeout on the `web`→`headless` path that can expire while a request waits for its answer is at least 120 s. QA adds the gateway twin of `ac18-slow` that A21 asks for, with a standing negative control.
- **Why a recorder rather than a real cycle.** The cut is in `web`, not in the supervisor's queue, whose wait is covered by M3's unit and contract rows. A recorder answering after 95 s (more than the 90 s ceiling) puts the same wait in front of `web` deterministically, in 97 s, without an E2EE stack and a slowed sync.
- **Rows** (`tests/contract/m4-s1b/slow-answer.test.ts`; `web` and `web-neg` both run `DATA_API_GATEWAY=true` and `MCP_ENABLED=true`, on the recorder's network, with clients at the LAN peer):

| Test ID | What | Negative control | Data level |
|---|---|---|---|
| `sa-static` | the image's Caddyfile has `timeouts { read_body_idle N }` with N at least 120 s (A21); removing the block changes the file | | the file itself |
| `sa-gateway` | through `web`, at the same time: GET, POST and PUT `/api/*`, and POST `/mcp`, each answered after 95 s → 200 after at least 95 s | `sa-neg` | the recorder's echo: each request arrived once, with its method and path |
| `sa-neg` | NEG, the same four through `web-neg` (the same image, its Caddyfile minus the `timeouts` block, so Caddy's defaults): POST and PUT `/api/*` and POST `/mcp` → **499 between 55 and 80 s**; the bodyless GET → 200 after 95 s | it **is** the control | statuses and timing windows, exact |

- **RED-then-green.** `sa-neg` is the RED, rerun on every run: Caddy's defaults are the configuration before `683d086`, whose diff to `deploy/web/Caddyfile` is exactly that block plus its comment. Observed (arm64): `[{"GET /api/notes",200,95 s},{"POST /api/notes",499,60 s},{"PUT /api/notes/:id",499,60 s},{"POST /mcp",499,60 s}]`. Green is `sa-gateway` against the image's own file. The GET result confirms the cause: the abort needs an unread body, so GET gateway calls (most reads) were never cut; any write or MCP call was.
- **Standing rule** (`docs/testing/strategy.md` §5): at every upstream pin bump and every Caddy bump, run the m4-s1b contract suite (`ac18-slow`, `sa-gateway`, `sa-neg`).

## Results (VERIFY, arm64, the Pi, 2026-12-24)
Head `119515c` (SE: `ae55f6b`, `9753e29`, `e9712a3`, `683d086`, `119515c`) plus QA's VERIFY additions (the slow-answer suite, the client's `all` step) in this commit. Logs are in `test-results/m4s1b-qa/verify/`; contract container logs are in `test-results/contract/m4-s1b/`.

| Command | Result | Duration | Log |
|---|---|---|---|
| `corepack yarn test` | 192 of 192 suites, 1614 of 1614 tests (includes `packages/mcp/src/stdioConfig.test.ts`, `tests/unit/deploy/web-entrypoint-mcp.test.ts`, `tests/integration/m4-s1b/stdio.test.ts`), after the Caddyfile change | 263 s | `yarn-test.log` |
| `corepack yarn lint` | clean (again after the VERIFY additions: `lint-final.log`) | | `lint.log` |
| `node --test --test-reporter=spec --test-name-pattern 'M1-S1-T04' tests/acceptance/m1-s1/ac1-scaffold.test.mts` | pass (every package runs a real unit test file) | 257 s | `t04.log` |
| `corepack yarn test:contract --verbose tests/contract/m4-s1b` | 13 of 13, first run | 700 s | `contract.log` |
| `corepack yarn test:contract --verbose tests/contract/m4-s1b/slow-answer.test.ts` (after pinning `sa-neg`'s exact shape and A21's 120 s floor) | 3 of 3 | 200 s | `contract-slow2.log` |

Per criterion:

| Criterion (part) | Tests | Status | Duration |
|---|---|---|---|
| M4-AC1 through `web` | `ac1-web` | **PASS** | 16.3 s |
| M4-AC18 gate (`MCP_PUBLIC=false`, the trusted peer gets the route-off 404, the supervisor sees nothing) | `ac18-gate` | **PASS** | 8.3 s |
| M4-AC18 LAN peer → 200 | `ac18-lan` | **PASS** | 1.8 s |
| M4-AC18 `MCP_PUBLIC=true` → 200, `no-store, no-transform` | `ac18-public` | **PASS** | 2.3 s |
| M4-AC18 NEG: no token / forged Access JWT → 401 | `ac18-neg` | **PASS** | 2.3 s |
| M4-AC18 Origin on both paths | `ac18-origin` | **PASS** | 3.9 s |
| M4-AC18 rate limits on both paths | `ac18-rate` | **PASS** | 5.5 s |
| R-M4 §6 header strip, `Cache-Control` | `ac18-strip` | **PASS** | 1.7 s |
| R-M4 §6 / A6 §4 / A21 no cut on a slow answer (`/mcp`) | `ac18-slow` | **PASS** | 96.5 s |
| A21 gateway twin, and its NEG | `sa-static`, `sa-gateway`, `sa-neg` | **PASS** | 0.01 s, 97.0 s, 96.6 s |
| R-M4 §6 / CLAUDE.md no token in logs | `ac18-scan` | **PASS** | 0.9 s |
| R-M4 §6, R-S1b §1, §3 web switches | `mcp-entry01`–`04` | **PASS** | in `yarn-test.log` |
| M4-AC1 stdio (R-S1b §2) | `st00`–`st05h` (15 rows) | **PASS** | 49.7 s (suite) |
| In-package tests (coordinator rule) | M1-S1-T04 | **PASS** | 257 s |

- **x64:** CI on `119515c` is running (the coordinator will pass the results). This commit adds `slow-answer.test.ts`, which the next CI run carries.
- **`tests/**` untouched by the SE:** `git log b0e4600..119515c -- tests/` is empty.
- **Disputes:** none raised.

### Review of the worklog's follow-ups
- **"A published package needs a JS build" (M5):** agreed; it is already in the plan (S1). It belongs to the ci-cd-specialist's M5 packaging story; the M5 release smoke test (`npx` on both arches) catches it if it's missed.
- **"`?token=` and the unreachable-URL `isError` text come with M4-S2":** agreed. Both are in Out of scope as M4-S2 plan items (R-S1b §4).
- **"Rerun m3-s6/m3-s6c against the new `read_body_idle`":** agreed, and it's in progress on CI (the full regression on both runners, per the coordinator). QA reads those results before sign-off counts for x64.
- **New, QA finding F1 (for the lead and the architect; not a test failure; ruled in R-S1b §6, see below):** `parseDataApiUrl` also refuses a URL **with a path** (`must be scheme://host[:port] without a path`). R-S1b §2 forbids only a query, a fragment and user info, yet the worklog says "ADR deviations: None". It matters for stdio against our own gateway, which is reached through `web` at `/api` (R-M4 §1, A14): a user can't set `NOTESTEAD_DATA_API_URL=http://<web>:8080/api`. Either the architect confirms the tighter rule and says how stdio reaches the gateway (then QA adds a row pinning the refusal), or the SE allows a path prefix (then QA adds a row with a path and checks the calls keep it, in M4-S2 when calls exist). No S1b row covers either reading today.

### QA sign-off (arm64)
**Superseded on 2026-12-24 by R-S1b §6:** S1b was opened again for the path-prefix rows (RED3 below). See "QA sign-off (arm64), VERIFY 2". The text below was the sign-off for `119515c`.

**Signed off on arm64** for M4-AC18 and M4-AC1's stdio and through-`web` parts: every row passes, with its negative controls, on the image as built. x64 is pending on CI. F1 is a follow-up for the architect's ruling; it doesn't block S1b.

## R-S1b §6: the URL path prefix (QA finding F1, RED3, 2026-12-24)
- **The ruling** (ADR-0004 R-S1b §6, merged at `437c944`). The rule "`scheme://host[:port]` without a path" is withdrawn.
  - `NOTESTEAD_DATA_API_URL` may carry a prefix `P`, with one trailing `/` removed. `P` is empty, or segments `/<seg>` where each `<seg>` matches `[A-Za-z0-9._~-]+` and is neither `.` nor `..`. No `%`, no `//`, no `\`. Anything else exits 64.
  - `data-api-client` joins `<origin><P>` + path **as text** (never `new URL(relative, base)`). It refuses `.`/`..` segments in any spelling (`%2e` included), and checks that the built pathname starts with `<P>/`.
  - Against the gateway, the token is the `gateway_token`.
- **Seams (for the SE):** `packages/mcp/src/stdioConfig.ts` `parseDataApiUrl` returns `<origin><P>`; `packages/data-api-client/src/index.ts` `buildUrl` joins, refuses and checks as above. In-package tests are welcome next to both (M1-S1-T04 already passes for both packages).
- **Rows** (`tests/unit/m4-s1b/url-prefix.test.ts`; the client's transport is a `jest.fn` `fetch` recording the URLs it would request):

| Test ID | What | Negative control | Data level |
|---|---|---|---|
| `up01` | `http://h:8080/api` and `http://h:8080/api/` → base `http://h:8080/api`; `https://notes.example.test/a/b-c_d~e.f/` keeps its prefix | `up04` | `parseDataApiUrl`'s result |
| `up02` | on that base, `GET /notes {fields: id, limit: 1}` requests exactly `http://h:8080/api/notes?fields=id&limit=1&token=<T>`, with `token` the last parameter, directly and with the base from `loadStdioConfig` | `up05` | the recorded request URLs |
| `up03` (GUARD) | a base without a path is unchanged (with and without a trailing `/`), and `/notes` goes to `<origin>/notes?…&token=<T>` | | as above |
| `up04` (GUARD) | `…/api/../x`, `…/a%2Fb`, `…//api`, `…/./api`, `…/api\x`: `parseDataApiUrl` refuses each, naming the variable without echoing the value; the bin exits **64** for each with stdin open and nothing written, with one stderr line naming `NOTESTEAD_DATA_API_URL`, empty stdout and no token | it **is** `up01`'s control | exit code, stderr, stdout |
| `up06` (NEG, QA decision at VERIFY 2) | an escaped slash or backslash in a route path (`/notes%2f..%2fmcp`, `%2F`, `%5c`, `%5C`) is refused and nothing is sent | control: the same characters (`/`, `%2f`, `\`, `..`) in the **query** of `GET /search` are sent intact, under `/api/search`, token last | the recorded requests |
| `up05` (NEG) | on an `/api` base, the client refuses `/../mcp`, `/%2e%2e/mcp`, `/%2E%2E/mcp`, `/.%2e/mcp`, `/notes/../../mcp`, `/./notes` with a `DataApiError`, and **no request is sent** | control: `up02` on the same base is sent | the recorded requests: none |

- **Why `up03` and `up04` pass before §6.** The old rule refused every path, so the bad prefixes were already refused. `up04` becomes a real check once `up01` passes: together they prove the new rule is a prefix rule, not "any path". `up04`'s `…/api\x` matters because WHATWG `URL` turns `\` into `/` for `http:`, so the check must read the raw string.
- **For the M4-S2 plan** (R-S1b §6, where tools exist), a contract row:
  - stdio with `NOTESTEAD_DATA_API_URL=http://web:8080/api` and the **gateway token**, from a LAN peer, against `web` with `DATA_API_GATEWAY=true`;
  - `tools/list` serves the REST fallback's names (upstream `/mcp` is not forwarded);
  - a read tool returns the same data as a direct call;
  - **control:** the same from the tunnel stand-in (a peer in `TRUSTED_PROXIES`) gets §4's "cannot reach" `isError` result;
  - plus a scan: no token in the bin's stderr, and `web`'s log has the `/api` path with no query.

### RED3 evidence (arm64, the Pi, 2026-12-24)
Base `437c944` (the lead's r1 APPROVE `2eb37f5` plus the R-S1b §6 merge). `corepack yarn jest tests/unit/m4-s1b`: **3 failed, 3 passed**. Log: `test-results/m4s1b-qa/red3-unit.log`.
- `up01`: each case was `refused: NOTESTEAD_DATA_API_URL must be scheme://host[:port] without a path`; the base was expected.
- `up02`: the client sent `http://h:8080/notes?fields=id&limit=1&token=<T>`, so it **drops the prefix**. `viaConfig` was refused, as in `up01`.
- `up05`: no path was refused, and each was **sent**. `/../mcp`, `/%2e%2e/mcp`, `/%2E%2E/mcp`, `/.%2e/mcp` and `/notes/../../mcp` were each requested as `/mcp`. Today's client lets a dot segment reach a different route, so the escape guard is needed even without a prefix.
- `up03` and `up04` (both GUARD) pass.
- `corepack yarn lint`: clean (`test-results/m4s1b-qa/lint3.log`).

## Results, VERIFY 2 (arm64, the Pi, 2026-12-24, after R-S1b §6)
Head `f7e6258` (SE: R-S1b §6) on `437c944`, plus `up06` in this commit. Logs are in `test-results/m4s1b-qa/verify2/`.
- **`tests/**` untouched by the SE:** `git log 1e569bf..f7e6258 -- tests/` is empty.

| Command | Result | Duration | Log |
|---|---|---|---|
| `corepack yarn test` | 193 of 193 suites, 1625 of 1625 tests | 254 s | `yarn-test.log` |
| `corepack yarn lint` | clean, on the final tree with `up06` | | `lint-final.log` |
| M1-S1-T04 (`node --test --test-reporter=spec --test-name-pattern 'M1-S1-T04' tests/acceptance/m1-s1/ac1-scaffold.test.mts`) | pass; it ran after `up06` was written | 273 s | `t04.log` |
| `corepack yarn jest tests/unit/m4-s1b` | 7 of 7 (`up01`–`up06`) | | (console) |
| `corepack yarn test:contract --verbose tests/contract/m4-s1b tests/contract/m4-s1a` | **19 of 19**: m4-s1a 6 of 6 (`ac1-http`, `ac2-auth`, `ac2-origin`, **`ac19-client`**, `ac2-rate`, `ac2-scan`); m4-s1b `web-route` 10 of 10 (**`ac1-web`** …); `slow-answer` 3 of 3 (`sa-neg` shape unchanged) | 776 s | `contract.log` |

Both contract suites ran because the client change sits on the in-container path (`baseUrl` `http://127.0.0.1:8091`, no prefix). `ac19-client` (the 1 MiB write through `data-api-client`, read back directly) and `ac1-web` pass, so the text join didn't change that path.

### The SE's extra refusal of `%2f`/`%5c` in route paths: accepted
- **No route path the client sends legitimately contains an encoded slash or backslash.** Every route the client offers, now and in M4-S2's tools, is fixed route names plus item ids: `/notes/:id`, `/folders/:id`, `/tags/:id/notes`, `/notes/:id/tags/:tagId`, `/resources/:id/file`, `/search`, `/mcp`. Joplin ids are 32 hex characters. Free text (a search query, a title, a body) travels in the query (built with `searchParams`, separately from the path) or in the JSON body, never in the path.
- **The risk it closes is real.** A server that decodes before routing turns `%2f` into `/` and `%5c` into `\`, which is the A14 §4 class (no normalising before the check) and the same reasoning as `%2e` in §6.
  - Before `f7e6258`, the client sent `/notes%2f..%2fmcp` and `/notes%5c..%5cmcp` unchanged. QA probed the `1e569bf` client from a scratch copy: "sent as /notes%2f..%2fmcp".
- **QA pins it** with `up06`: a NEG, plus the control that the same characters in the query are sent intact. A future M4-S2 tool that needs free text in a path segment would fail `up06` and must come back as a dispute; none is planned.
- **The removed in-package row was the only case that became valid.** It was `http://h:1/x` in `stdioConfig.test.ts`'s bad-URL list, now a legal prefix. The SE added prefix rows next to it in both packages.
- **One wording note for the lead (not a defect).** The client's refusal message for a bad base, `the base URL must be scheme://host[:port] with an optional plain path prefix`, is the client's own. It isn't the stdio message, which `up04` checks, so nothing user-facing changed.

### QA sign-off (arm64), VERIFY 2
**Signed off on arm64** at `f7e6258` (plus QA's `up06`) for M4-AC18, M4-AC1's stdio and through-`web` parts, and R-S1b §1–§3 and §6.
- Every row passes, with its negative controls; the full suite, lint and M1-S1-T04 are green.
- x64: CI on `f7e6258` is running (ci on `119515c` was green), and the coordinator will pass the results.
- The §6 gateway contract row and §4's `isError` row are M4-S2 items (noted above).

## Questions
Ruled by the architect in ADR-0004 R-S1b (2026-12-24), merged at `9060c46`. Each ruling is copied below with the QA change it caused.
- **Q1, which env turns web's `/mcp` route on?** QA default: `MCP_ENABLED`, off by default, with `DATA_API_GATEWAY`'s values (W1).
  - **Answer (R-S1b §1): confirmed.** `MCP_ENABLED` in `web`, off by default, with `DATA_API_GATEWAY`'s values (A14 §2). A route that's always on is rejected: in a deployment without `headless` or without `mcp_token`, it would answer a 502 or the supervisor's JSON 404, and either tells a scanner something exists. `MCP_ENABLED` and `mcp_token` must agree; the M5-S4 guide sets both from one `.env` value. "`/mcp` with the route off" is the static handler's answer with `MCP_ENABLED` off.
  - **QA change:** none; the tests already use the default.
- **Q2, the stdio bin's name and configuration.** QA default: the bin `notestead-mcp`; `NOTESTEAD_DATA_API_URL`, `NOTESTEAD_DATA_API_TOKEN`, `NOTESTEAD_DATA_API_TOKEN_FILE`; a missing value is a start-time failure.
  - **Answer (R-S1b §2): confirmed, with stricter validation.**
    - The URL is an absolute `http:`/`https:` URL with no query, fragment or user info; a trailing `/` is allowed and removed.
    - Exactly one token variable.
    - Exit **64** before stdin is read, one stderr line naming the variable and the rule, never the value. That applies to a missing URL or token, a bad URL, both token variables, an empty or unreadable token file, and a token that is empty or holds whitespace or control characters after the strip.
    - A token file has **one** trailing `\n` or `\r\n` stripped (A14 §3), not all trailing whitespace; a file with stray spaces is refused.
    - `server.json` (ci-cd-specialist) uses the same names: the URL as a required variable, the token as a secret one (`isSecret: true`), the file variant in the README. A QA static check can compare it in M5; not an S1b row.
  - **QA change:** `st05a`/`st05b` now expect exit 64 exactly, with stdin left open; added `st05b2`, `st05c`, `st05d`, `st05e`, `st05f`, `st05g`, `st05h`, the control `st03b` (CRLF), and a trailing `/` in `st03`'s URL; S2 rewritten.
- **Q3, `MCP_PUBLIC=true` with the route off.** QA default: accepted and without effect.
  - **Answer (R-S1b §3): changed.** `MCP_PUBLIC=true` while `MCP_ENABLED` is not `true` exits **64** before Caddy starts, with one line `MCP_PUBLIC=true needs MCP_ENABLED=true`. An operator who sets it expects MCP through the tunnel, and silently ignoring it leaves them debugging a 404. Precedent: `CLIENT_IP_HEADER` without `TRUSTED_PROXIES`. `MCP_PUBLIC` keeps the single-variable values.
  - **QA change:** added `mcp-entry04` (`MCP_ENABLED` unset, empty and `false`). `mcp-entry01` no longer expects `MCP_PUBLIC=true` alone to start Caddy; it keeps the control that both `true` starts it. `mcp-entry03` sets `MCP_ENABLED=true`, so it tests the value rule alone. Fixtures checked: the contract suite sets `MCP_PUBLIC=true` only on `web-pub` and `web-rec`, both with `MCP_ENABLED=true`, so no fixture needed changing.
- **Q4, "web's static 404": answered by evidence, no ruling needed.** In RED run 2, the static site answered all seven `ac18-gate` cases (`POST`, `GET`, `OPTIONS`, `/mcp/`, with and without a token) with 404, so M4-AC18's wording holds. The reference check stays in the test (I1). R-S1b §1 notes the evidence.
- **Q5, a start-time probe for stdio.** QA default: not required in S1b.
  - **Answer (R-S1b §4): confirmed.** MCP clients start their stdio servers at their own start, often before desktop Joplin runs; a bin that exits then is marked broken and not restarted. A server that starts and reports a clear tool error is the better contract. A warn-only probe is rejected (stdio's stderr is usually hidden).
  - **New M4-S2 criterion:** an unreachable URL or a 403 token gives an `isError` tool result naming the cause and the variable to check, never the token. Noted for the S2 plan under Out of scope.
  - **QA change:** none in S1b (no row probes for a start request).

## Disputes

## CI record (M4 close-out, 2026-12-26)
- Final head `f937e4e`: ci 51594088859 and e2e 51594088727, green on x64 and arm64 (Jest 1626, contract 216 of 216, gated Chromium 92 of 92 on each runner).
- Every M4-S1b file passes on both runners again on `9d13049` (ci 51935741108, e2e 51935741091). The matrix is in `M4-closeout.md` §2.
