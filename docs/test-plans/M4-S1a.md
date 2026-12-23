# M4-S1a test plan: MCP server skeleton in the supervisor, HTTP transport and auth

- **Story:** M4-S1a (`docs/backlog/M4.md`), branch `feat/M4-S1a-mcp-skeleton`, cut from `main` `0b881cf`.
- **ADRs:** 0004 (Decision 1, R-M4 §1, §2, §4, §5, §6, R-S1a), 0008 (MCP exposure), 0013 (ASCII bodies), 0003 A14 §9, A15 §4, A18 §4.
- **Criteria in S1a** (M4.md, R-M4 §8):
  - M4-AC1: the streamable-HTTP part at `headless:8090/mcp`, and the in-flight budget row (unit);
  - M4-AC2: all of it, with R-S1a §2–§4's start-time checks. The read-only row and the writes limit are unit rows here (I5).
  - M4-AC19: all of it, except the `create_note` half of its contract row (I5).
- **Moved to M4-S2** (R-S1a §1, Q1), the first story with real tools:
  - the contract rows for `MCP_READ_ONLY`;
  - the contract row for the writes limit;
  - M4-AC19's `create_note` half.
  The unit rows `ro01`–`ro03` and `rl03` stay here.
  - harness item **M4-H1** (C1-R6), due before this RED commit.
- **Not in S1a:** M4-AC1's stdio and through-`web` parts and M4-AC18 (M4-S1b); M4-AC1's token-rotation `read_note` row (M4-S2); M4-AC1's debounce row for the sanitizer and schema refusals (M4-S7). S1a's own refusals before `withApi` (read-only, rate limit) get their debounce rows here (rl04, ro02).

## How to run
- **Unit** (Jest, mocked transport, the supervisor harness with fake timers): `corepack yarn jest tests/unit/m4-s1a tests/unit/harness/data-api-tokens.test.ts`
- **Contract** (the headless image as built, a throwaway `joplin/server`, podman): `corepack yarn test:contract --verbose tests/contract/m4-s1a`
- **M4-H1's leak scan** (the M1-S6a C1 self-test, two inner Playwright runs): `corepack yarn test:contract --verbose tests/contract/m1-s6a/c1-pertest-secrets.test.ts`
- Locally on the Pi: one heavy job at a time, 1 worker. Logs go to `test-results/contract/m4-s1a/` and `test-results/m4s1a-qa/`.

## Acceptance criteria → tests

| Criterion (part) | Test IDs | Layer | Fixtures | Negative control | Data-level assertion |
|---|---|---|---|---|---|
| **M4-AC1** `initialize`, `tools/list`, `ping` over streamable HTTP at `/mcp`, stateless, JSON responses | `ht01`, `ht02`, `ht03` (library); `mo01` (supervisor); `ac1-http` (contract) | unit, contract | SDK client 1.32.2; `mcp-client.mjs` on `back`; `mcp_token` secret file | `mo02`: without `mcp_token`, `/mcp` is the supervisor's 404; `ac2-auth` gives the 401 side | JSON-RPC results: `protocolVersion`, `serverInfo`, `tools` array; `Content-Type: application/json`; no `Mcp-Session-Id` |
| M4-AC1 (R-M4 §1) one tool call is one `withApi` call; each call's own `ApiAccess` | `ht04`, `ht05` | unit | injected test registry (`nst_read`, `nst_write`) | `ht05`: a notification never reaches `withApi` | the `ApiAccess` token each tool run saw equals its own `withApi` call's token |
| M4-AC1 (R-M4 §6) reserve 4 × `Content-Length` (4 × 10 MiB chunked) before the body; 503 `Retry-After: 5` when short | `bu01`, `bu02`, `bu05`; `bu03`; `mo03` | unit | budget spy; the supervisor's real `gatewayBudget.ts`, wrapped by `jest.mock` | `bu03` NEG short → 503 (control: free → 200); `bu04` no token → 401 and no reservation; `mo03` exhausted → MCP 503 and the gateway's busy 503 | reservation and release byte counts; `inFlight()` back to 0; exactly one budget per supervisor |
| **M4-AC2** no or wrong bearer → 401 | `au01`, `au05`; `mo01`; `ac2-auth` | unit, contract | `mcp_token` | the control: correct token without `Origin` → 200 (`au02`, `ac2-auth`) | no `withApi` call and no tool run for any 401 |
| M4-AC2 `Origin: https://evil.example` → 403; none or allow-listed → accepted | `au03`, `au04`, `au05`; `mo05`; `ac2-origin` | unit, contract | `MCP_ALLOWED_ORIGINS` | allow-listed `Origin` and no `Origin` → 200 | no `withApi` call for any 403 |
| M4-AC2 more than the configured calls per minute → 429 with `Retry-After` | `rl01`, `rl02`, `rl03`, `rl04`; `mo05`; `ac2-rate` | unit, contract | injected clock (`now`); `MCP_RATE_LIMIT_CALLS=3` container | a call under the limit → 200 (`rl01`, `ac2-rate`); after the minute → 200 again | `rl04`: a refused call made no `withApi` call (debounce unarmed); the accepted write made one with `{ write: true }` |
| M4-AC2 (R-S1a §2) one start line in both states | `mo06` | unit | supervisor harness | without `mcp_token`, the line says `off` | the line's text; no token in any line |
| M4-AC2 (R-S1a §2) `mcp_token` must match `^[A-Za-z0-9._~-]{32,512}$` after one trailing newline is stripped; it must differ from `gateway_token` | `mo04`, `mo07`, `mo08` | unit | supervisor harness | 32 and 512 characters, and two different tokens, serve | exit 64 with no CLI start; the line names `mcp_token`, the rule and both secrets, and never a value |
| M4-AC2 (R-S1a §3) `MCP_RATE_LIMIT_*` are whole numbers in 1..10000 | `mo04`, `mo09` | unit | supervisor harness | `1` and `10000` serve | exit 64 with no CLI start; the line names the variable and the range |
| M4-AC2 (R-S1a §3) a call refused with 429 is not counted; a sliding minute | `rl05` | unit | injected clock | +60.5 s answered (it would be refused if 429s counted); +60.6 s refused (it would be answered with a fixed window) | the status sequence; 5 tool runs |
| M4-AC2 (R-S1a §3) in a JSON-RPC batch, each `tools/call` counts (added at VERIFY) | `rl06` | unit | injected clock | a batch of `tools/list` and `ping` uses nothing; after the refused batch a single call fits | the statuses; tool runs (2, not 4); no `withApi` call for a refused write batch |
| M4-AC2 (R-S1a §4) a valid Bearer with `?token=` is accepted; the query is never logged | `au06` | unit | log lines | the same query without the Bearer → 401 | the call ran; no log line holds the probe parameter, the token or `token=` |
| M4-AC2 (R-S1a §4) a 413 `Content-Length` has `Connection: close`; a chunked body over 10 MiB → 413 with its reservation released | `bu06`, `bu07` | unit | budget spy | a chunked body under the cap → 200 (`bu02`) | one reservation of 4 × 10 MiB and one release; `inFlight()` 0; no `withApi` call |
| M4-AC2 (R-S1a §4) each `MCP_ALLOWED_ORIGINS` entry is an origin as WHATWG `URL` serialises it | `mo10` | unit | supervisor harness | valid entries serve and are accepted | exit 64 with no CLI start; the line names the variable and the entry's position |
| M4-AC2 `MCP_READ_ONLY=true`: write tools absent from `tools/list`; calling one → tool error | `ro01`, `ro02`, `ro03`; `mo04` (config) | unit (the contract row moved to M4-S2, R-S1a §1) | injected test registry | `ro03`: without read-only, both tools listed and the call runs | `ro02`: HTTP 200, `isError: true`, no tool run, no `withApi` call |
| **M4-AC19** encoder: only bytes below 0x80, `JSON.parse` equals input | `aj01`–`aj11`, `aj-neg` | unit | table rows | `aj-neg`: plain `JSON.stringify` fails the byte check on every non-ASCII row | `JSON.parse(out)` deep-equals the input |
| M4-AC19 send path: every JSON `POST`/`PUT`, REST and the `/mcp` envelope, `application/json`, ASCII bytes; multipart unchanged | `cs01`–`cs04`, `cs06` | unit | mocked `fetch` | the NEG sensitivity run (below): `JSON.stringify` substituted in the client fails `cs01` | the exact bytes the client would send; the token is the call's, once |
| M4-AC19 single path (static) | `sp01`–`sp04` | unit | source scan of `packages/mcp`, `packages/data-api-client` | `sp01` control: the pattern catches planted senders | dependency direction from the package manifests |
| M4-AC19 no stored token (R-M4 §1) | `cs05` | unit | mocked `fetch` | NEG: a client that caches the first `ApiAccess` fails the row (3 mismatches) | each request's base URL and `token` |
| M4-AC19 contract: 1 MiB non-ASCII body through the client (`POST` metadata, `PUT` body) reads back with an equal sha256 | `ac19-client` | contract (real CLI) | `client-write.mjs` in the headless container, `largeBody` | the NEG sensitivity run (below): with `JSON.stringify` substituted, the read-back sha256 differs | sha256, bytes and lines of the stored body, read directly from the CLI |
| M4-AC19 the `create_note` half of the contract row | moved to M4-S2 (R-S1a §1) | contract | | | |
| **M4-H1** a token a test reads is registered the moment it is read, rotated-by-cycle tokens included | `c1-ran`, `c1-planted`, `c1-redacted-*`, `c1-neg` (extended); `dt01`, `dt02`; `ac2-scan` | contract (self-test), unit | `NST_SELFTEST_SYNC_INTERVAL=30` (timer cycles in the inner run) | `c1-neg`: secret feed off, the rotated token shows in every channel; `dt01` NEG: an unregistered token survives `scrub` | the leak scan over every channel and file the inner run wrote |

**NEG sensitivity run (M4-AC19, run once by QA at VERIFY and recorded here):** substitute plain `JSON.stringify` for `toAsciiJson` in the client's send path, then run `cs01` and `ac19-client`. Expected: `cs01` fails on the non-ASCII rows, and `ac19-client`'s sha256 differs (the upstream defect of M2-AC40's raw half). Revert, and record both outputs.

## Interpretations (QA decisions the tests encode)
1. **I1. "Stateless, JSON responses"** means: every POST is answered on its own (no session), with `Content-Type: application/json` and no `Mcp-Session-Id` header. A `tools/list` without an earlier `initialize` is answered (`ht02`).
2. **I2. "Allow-listed origin"** is an exact match of the serialised origin (scheme, host and port) against `MCP_ALLOWED_ORIGINS` (comma-separated). `Origin: null`, another scheme and a look-alike prefix are foreign (`au03`). Confirmed by R-S1a §4, which adds that each configured entry is validated at start (`mo10`).
3. **I3. Bearer only.** The token in the query (`?token=`) is not a credential (401). The MCP specification forbids access tokens in the URI, and the query reaches access logs. `Basic` is not a credential either (`au01`, `ac2-auth`). Confirmed by R-S1a §4: when a valid Bearer is present, a `token` query parameter is ignored, not refused, and MCP's log line never holds the query (`au06`).
4. **I4. What the rate limit counts.** Every `tools/call` request, for a known or an unknown tool, counts toward `MCP_RATE_LIMIT_CALLS` (default 60). A write tool's call counts toward `MCP_RATE_LIMIT_WRITES` (default 10) as well. `initialize`, `tools/list`, `ping` and notifications don't count (`rl02`). One bearer token exists, so "per token" is the server-wide count. The window is a minute; `Retry-After` is whole seconds in [1, 60]. Confirmed by R-S1a §3, which adds:
   - the minute slides;
   - a call refused with 429 is not counted (`rl05`), nor is a request refused before the limit (401, 403, 413, the budget's 503);
   - in a JSON-RPC batch, each `tools/call` counts. The MCP specification's 2025-06-18 revision, which the tests speak, removed JSON-RPC batching, but the SDK 1.32.2 transport still accepts batches (QA probe at VERIFY). So `rl06` was added: each call in a batch counts, and a batch that no longer fits is refused whole and counts nothing.
5. **I5. No real tools in S1a.** The passthrough and the REST fallback arrive in M4-S2, so the server's registry is empty in the image. The read-only row and the writes limit are proven at the library level with an injected registry of one read tool and one write tool. The contract versions of those rows, and M4-AC19's `create_note` half, are M4-S2's. Confirmed by R-S1a §1.
6. **I6. The 10 MiB body cap** (ADR-0008) is enforced on MCP requests: a `Content-Length` above it gets 413 with `Connection: close` before the body is read, and nothing is reserved (`bu06`). Confirmed by R-S1a §4, which adds that a chunked body gets 413 as soon as it passes the cap, and its reservation is released (`bu07`).
7. **I7. Order of checks.** Authentication and the `Origin` check come first and answer before the body is read (`au05`). The reservation comes after authentication (`bu04`, R-M4 §6). The rate limit applies to the parsed `tools/call`.

## Seams (brief for the senior engineer)
The unit tests load the packages at run time from these paths and fail with "Missing seam (… §Seams Sn)" when one is absent. `tests/unit/m4-s1a/support.ts` holds QA's reading of each interface.

1. **S1. `packages/data-api-client/src/index.ts`** (workspace `data-api-client`):
   - `toAsciiJson(value: unknown): string` is the one encoder, and `JSON.stringify` appears only in the module that defines it (`sp02`).
   - `createDataApiClient({ fetch?, log? })` returns `{ get, post, put, delete, postMultipart, mcp }`:
     - each takes an `ApiAccess` `{ baseUrl, token }` as its first argument and never keeps it (`cs05`);
     - each resolves `{ status, json, text }`;
     - `fetch` defaults to the global `fetch`, and it is called in exactly one module (`sp02`).
   - Requests go to `<baseUrl><path>?<query>&token=<token>`, with exactly one `token` parameter. `mcp(access, message)` posts to `<baseUrl>/mcp`.
   - Log lines carry no query (`cs06`).
   - **In the image:** the package is at `/app/packages/data-api-client`, and `src/index.ts` is importable by plain `node` (`client-write.mjs`). Add its `package.json` to the Containerfile's install stage.
2. **S2. `packages/mcp/src/index.ts`** (workspace `mcp`). It depends on `data-api-client` and `@modelcontextprotocol/sdk` `1.32.2`, the version QA added as a root devDependency for the test client; use the same version, one lockfile entry. It never depends on `headless` (`sp03`).
   - `createMcpServer({ dataApi, config, log, budget, tools?, now? })` returns `{ handle(req, res) }`, the handler the supervisor mounts.
     - `dataApi` is the strategy's `withApi`.
     - `config` is `{ token, allowedOrigins, readOnly, callsPerMinute, writesPerMinute }`.
     - `budget` has the `InFlightBudget` shape (`tryReserve`, `release`, `inFlight`), declared structurally so `mcp` needn't import `headless`.
     - `tools` is the registry, default empty. Each tool is `{ name, description, inputSchema, annotations?, write, run(args, api) }`, run as `dataApi(api => tool.run(args, api), { write: tool.write })`.
     - `now` is the rate limiter's clock, defaulting to `Date.now`.
   - Errors are tool results or JSON-RPC errors as the tests state.
3. **S3. The supervisor.**
   - **Turning MCP on:** the secret file `mcp_token` mounts the handler at `/mcp` on the existing `:8090` server, so `/mcp` is 404 without it (Q2, R-S1a §2).
     - **The token:** it must match `^[A-Za-z0-9._~-]{32,512}$` after one trailing newline is stripped. A malformed one exits 64 before any CLI start. The line names `mcp_token` and the rule (its bounds 32 and 512), never the value (`mo04`, `mo07`).
     - **Separate from `gateway_token`:** an `mcp_token` equal to it exits 64, naming both secrets and echoing neither (`mo08`).
     - **One start line in both states:** exactly one log line contains `MCP endpoint` (`mo06`). With the secret it says `on` and `/mcp`, for example `MCP endpoint on /mcp`. Without it, it says `off` and names `mcp_token`, for example `MCP endpoint off (no mcp_token secret)`.
   - **Env:**
     - `MCP_ALLOWED_ORIGINS`: comma-separated, default empty. Each entry must equal its WHATWG `URL` origin serialisation (lowercase, no default port, no path, no trailing `/`). Otherwise exit 64, with the line naming the variable and the entry's 1-based position (`mo10`).
     - `MCP_READ_ONLY`: `true` or `false`;
     - `MCP_RATE_LIMIT_CALLS` and `MCP_RATE_LIMIT_WRITES`: whole numbers from 1 to 10000 in plain digits, defaults 60 and 10. Anything else (empty, `0`, `10001`, `1e3`, a sign, spaces) exits 64, with the line naming the variable and the range `1`..`10000` (`mo09`).

     An invalid value exits 64 before any CLI start and names the variable (`mo04`).
   - **One budget:** the supervisor creates one `createInFlightBudget(gatewayInFlightBudgetBytes)` from `gatewayBudget.ts` and passes it to the gateway and to MCP (`mo03` counts the budgets created).
4. **S4.** `packages/headless/package.json` depends on `mcp` and `data-api-client` (`sp03`). Each new workspace also has at least one in-package `src/*.test.ts` with an `expect(` that runs in `corepack yarn test` (M1-AC1, `M1-S1-T04`; added 2026-12-24 after CI on `df13159`, §"CI on `df13159`").

## Fixtures
- **`tests/fixtures/m4-s1a/mcp-client.mjs`:** the official SDK client and raw HTTP, in a `node` container on `back`.
  - The repository's `node_modules` is mounted read-only at `/work/node_modules`, so it uses the pinned SDK.
  - Input on stdin; tokens are never in argv.
- **`tests/fixtures/m4-s1a/in-container/client-write.mjs`:** runs inside the headless container and writes one note through the product client (`POST /notes` metadata, then `PUT /notes/:id` body). It reads the token from the profile at call time and never prints it.
- **Reused from M3-S6:** `startGatewayStack`, `startGatewayHeadless`, `direct` (reads back inside the container), and `makeGatewayToken` (here for `mcp_token`).
- **Reused from M2-S11:** `largeBody`, the M2-AC21 1 MiB multi-line non-ASCII body.
- **Reused from M3-S2/S6:** the supervisor unit harness (`makeGatewayHarness`, fake timers, FakeCli, the Data API stub).

## M4-H1: the rotated-token scrubber registration (C1-R6, R-M4 §5)
- **The gap:** the harness registered a Data API token with the redaction only at fixed points: a service's start, its teardown, and a harness-caused restart (M1-S7). Since M3 the token rotates at every cycle, so a token read mid-test after a cycle was unknown to the live redaction until teardown, or for ever if another cycle followed.
- **The fix (QA harness):**
  - `tests/support/dataApiTokens.ts` `registerDataApiToken(token, where)` registers at once, and every reader calls it:
    - `tests/stack/stack.ts` `dataApiToken` (E2E: every read, not only `registerToken`'s);
    - `tests/contract/m3-s4/support.ts` `readApiToken`;
    - M3-S4's `ac8-cycle` `settings()`;
    - the M1-S5 watcher's reported `tokens`.
  - The contract layer's `scrub` now also applies the registry.
- **The check:** the existing leak scan of M1-S6a C1. Its inner test (`tests/harness/selftest/pertest-secrets.spec.ts`) now runs its headless service with `SYNC_INTERVAL` 30 s (`NST_SELFTEST_SYNC_INTERVAL`, honoured only in self-test runs). It waits for a timer cycle to rotate the token, reads the new token as any test would (`dataApiToken`), and plants it in stdout, the page console, an attachment file and a soft failure. `c1-redacted-*` must find it nowhere, and `c1-neg` (secret feed off) must find it in every channel.
- **Unit parts:**
  - `dt01`: the next redaction hides a token just registered. NEG: an unregistered token survives `scrub`.
  - `dt02` (static): every file that reads `api.token` out of a profile calls `registerDataApiToken`, and the watcher registers its tokens.
- **Contract use:** `ac2-scan` reads each container's token through `readApiToken` (registered) and checks that no raw log holds it.

## Out of scope
- `web`'s `/mcp` route, the exposure gate (M4-AC18) and stdio (M4-S1b).
- Real tools: the passthrough, the REST fallback, `tools/list` capture (M4-S2). The REST gap tools come in M4-S3 to S5.
- The sanitizer and the `POST /notes` body refusal (M4-AC7, M4-AC8; M4-S7).
- The audit log of write calls (ADR-0008): no write tool exists in S1a.
- Constant-time comparison is code-reviewed, not timed.

## RED evidence (arm64, the Pi, 2026-12-23)
- **M4-H1**
  - RED (`e3b4351`): `corepack yarn test:contract --verbose tests/contract/m1-s6a/c1-pertest-secrets.test.ts` gave 2 failed and 9 passed in 959 s. `c1-redacted-console` and `c1-redacted-all` found `pertest_data_api_token_rotated` in `playwright-console.log`. `c1-ran`, `c1-planted` and `c1-neg` pass, so the planting and the scan work.
  - GREEN (`b20bbff`): the same command gave 11 passed in 838 s. `dt01` and `dt02` pass.
  - Logs: `test-results/m4s1a-qa/h1-red-c1.keep.log`, `h1-green-c1.log`.
- **Unit**
  - Command: `corepack yarn jest tests/unit/m4-s1a`. Result: 49 failed and 2 passed.
    - 24 fail on "Missing seam … S2: packages/mcp/src/index.ts does not exist".
    - 17 fail on "Missing seam … S1: packages/data-api-client/src/index.ts does not exist".
    - `sp01` to `sp03` fail on the missing package sources and manifests.
    - `mo01`, `mo03` and `mo05` fail on "the supervisor answers /mcp with its own 404 although the mcp_token secret is there".
    - `mo04` fails on `exits: []` and `cliStarts: 4`: a malformed `mcp_token` is not refused yet.
    - `mo02` passes: it is a guard, and the supervisor already answers 404 without the secret.
    - `aj-neg` passes: it is the oracle's control, so plain `JSON.stringify` fails the byte check.
  - Full `corepack yarn test`: only the 9 M4-S1a suites fail (49 tests; 1518 pass). `corepack yarn lint` is clean.
  - Logs: `test-results/m4s1a-qa/red-unit.log`, `red-yarn-test.log`, `red-lint.log`.
- **R-S1a rows** (added after the rulings). Command: `corepack yarn jest --verbose tests/unit/m4-s1a`. Result: 57 failed and 2 passed (`mo02`, `aj-neg`, as before).
  - `mo06` fails on `count: 0`: there is no `MCP endpoint` start line.
  - `mo07`, `mo08`, `mo09` and `mo10` fail on `exits: []` with the CLI started: none of the start-time checks exists.
  - `rl05`, `au06`, `bu06` and `bu07` fail on "Missing seam … S2: packages/mcp/src/index.ts does not exist".
  - Log: `test-results/m4s1a-qa/red2-unit.log`.
- **Contract**
  - Command: `corepack yarn test:contract --verbose tests/contract/m4-s1a`. Result: 5 failed and 1 passed in 345 s.
    - `ac1-http`, `ac2-auth`, `ac2-origin` and `ac2-rate` fail on "Missing feature (ADR-0004 R-M4 §1, M4-AC1): headless:8090 answers /mcp with the supervisor's own 404 although the mcp_token secret is mounted".
    - `ac19-client` fails on "Missing seam (M4-S1a §Seams S1): /app/packages/data-api-client/src/index.ts could not be loaded in the image".
    - `ac2-scan` passes: it is a guard, and it now runs on an image without MCP.
  - Log: `test-results/m4s1a-qa/red-contract.log`; per-container logs are in `test-results/contract/m4-s1a/`.

## Results (VERIFY, arm64, the Pi, 2026-12-23)
- **Head:** `df13159` (the senior engineer's implementation), plus QA's `rl06`.
- **Logs:** `test-results/m4s1a-qa/verify/` (gitignored); per-container logs are in `test-results/contract/m4-s1a/`.
- **x64 and the CI arm64 runner:** the orchestrator is running the full regression on both runners for the pushed `df13159`. Those results are to be appended here when the orchestrator passes them on.
- **Tests not touched by the engineer:** `git log --format='%h %s%n%b' 1e11673..df13159 -- tests/` is empty. The engineer edited two co-located package tests (`packages/headless/src/config.test.ts`: new MCP config rows and the old key set; `packages/headless/src/stopTheWorldStrategy.test.ts`: the config literal gains the new keys). Both are outside `tests/**` and are the engineer's own unit tests, which is allowed.

| Layer | Command | Result | Duration | Log |
|---|---|---|---|---|
| Unit, full | `corepack yarn test` | PASS: 186 of 186 suites, 1577 of 1577 tests | 235 s | `verify/yarn-test.log` |
| Unit, M4-S1a and M4-H1 (`rl06` included) | `corepack yarn jest --verbose tests/unit/m4-s1a tests/unit/harness/data-api-tokens.test.ts` | PASS: 62 of 62 | 9 s | `verify/unit-m4s1a.log` |
| Lint and types | `corepack yarn lint` | PASS: exit 0 (run after `rl06` was added) | 167 s | `verify/lint.log` |
| Contract | `corepack yarn test:contract --verbose tests/contract/m4-s1a` | PASS: 6 of 6 | 373 s | `verify/contract.log` |
| M4-H1 leak scan | the C1 self-test at `b20bbff` (RED evidence above) | PASS: 11 of 11 | 838 s | `h1-green-c1.log` |

**Per criterion**

| Criterion (part) | Rows | Status |
|---|---|---|
| M4-AC1 streamable HTTP at `/mcp`, stateless JSON | `ht01`–`ht03`, `mo01`, `mo02`, `ac1-http` | PASS |
| M4-AC1 one tool call is one `withApi` call; notifications reach none | `ht04`, `ht05` | PASS |
| M4-AC1 the in-flight budget (4 × length, 4 × 10 MiB chunked, 503 `Retry-After: 5`, one budget per supervisor) | `bu01`–`bu05`, `mo03` | PASS |
| M4-AC2 401 for no or a wrong bearer, a `Basic` credential or a query-only token; control 200 | `au01`, `au02`, `au05`, `mo01`, `ac2-auth` | PASS |
| M4-AC2 403 for a foreign `Origin`; none or allow-listed accepted | `au03`–`au05`, `mo05`, `ac2-origin` | PASS |
| M4-AC2 429 over the calls limit; only `tools/call` counts; writes limit; refused calls run nothing | `rl01`–`rl04`, `mo05`, `ac2-rate` | PASS |
| M4-AC2 `MCP_READ_ONLY` (library; contract moved to M4-S2) | `ro01`–`ro03` | PASS |
| M4-AC2 R-S1a §2: start line; token rule; distinct from `gateway_token` | `mo04`, `mo06`–`mo08` | PASS |
| M4-AC2 R-S1a §3: rate-limit values 1..10000; 429 not counted, sliding minute; batches | `mo09`, `rl05`, `rl06` | PASS |
| M4-AC2 R-S1a §4: Bearer with `?token=` accepted, query unlogged; 413 with `Connection: close`; chunked 413 releases | `au06`, `bu06`, `bu07` | PASS |
| M4-AC2 R-S1a §4: `MCP_ALLOWED_ORIGINS` entries validated | `mo10` | PASS |
| M4-AC19 the encoder | `aj01`–`aj11`, `aj-neg` | PASS |
| M4-AC19 the send path, single path and no stored token | `cs01`–`cs06`, `sp01`–`sp04` | PASS |
| M4-AC19 the contract write through the client (1 MiB, sha256 equal) | `ac19-client` | PASS |
| M4-AC19 the `create_note` half | moved to M4-S2 | not in S1a |
| M4-H1 rotated tokens registered at read | C1 self-test, `dt01`, `dt02`, `ac2-scan` | PASS |

**M4-AC19 NEG sensitivity run** (run once, then reverted): `packages/data-api-client/src/asciiJson.ts` was made to `return text;`, which is plain `JSON.stringify`.
- **Unit:** `corepack yarn jest --verbose tests/unit/m4-s1a/client-send.test.ts tests/unit/m4-s1a/ascii-json.test.ts` gave 7 failed and 11 passed (5 s).
  - `cs01` fails, as do `aj01`, `aj02`, `aj06`, `aj07`, `aj09` and `aj10`: every row with non-ASCII input.
  - The ASCII-only rows (`aj03`–`aj05`, `aj08`, `aj11`) pass, as they must: `JSON.stringify` already escapes lone surrogates and control characters.
  - Log: `verify/neg-unit.log`.
- **Contract:** `corepack yarn test:contract --verbose tests/contract/m4-s1a -t 'ac19-client'`, with the image rebuilt from the substituted source, failed (342 s). The write itself returned 200 and 200, but the body read back from the CLI came back changed: 1 048 607 bytes instead of 1 048 576, the same 12 409 lines, and sha256 `0c046806…` instead of `193592ef…`. This is the CLI's mojibake on raw non-ASCII JSON (M2-AC40's raw half). Log: `verify/neg-contract.log`.
- **Reverted:** `git checkout -- packages/data-api-client/src/asciiJson.ts`. The tree is clean against `df13159`, and the two unit files then pass 18 of 18.

**Batch probe and `rl06`.**
- **Probe:** a scratch script outside the repo drove `createMcpServer` with a read tool and limit 3, under protocol 2025-06-18.
  - A batch of two `tools/call` returned 200 with two results and ran both tools.
  - After one unknown-tool call and that batch, the next calls got 429, so each call in a batch counts.
- **The row:** `rl06` now pins this, with a control (a batch of `tools/list` and `ping` uses nothing).
- **Mutation:** counting a batch as one call (`callCount = 1` in `packages/mcp/src/index.ts`, reverted at once) fails `rl06` alone: the second batch ran (`runsAfterSecond: 4`, `second: 200`). Log: `verify/rl06-mutation.log`.

**The engineer's follow-ups (`docs/worklog/M4-S1a.md`), QA's decision:**
1. **Gate errors map to the fixed `Internal error` until M4-S2: no conflict with S1a.**
   - No S1a criterion covers a tool's refusal text. The texts (`… Nothing was changed.`, R-M4 §2) belong to M4-AC20, M4-AC21 and M4-AC12, and S1a ships no tools (R-S1a §1).
   - It is a **carry-forward:** the first story whose rows assert those texts must pass the error mapping in, because `mcp` cannot import `headless`. M4-AC20's `isError` text row fails until it does.
   - The current mapping is safe: it relays no internal text, and it logs the error name only.
2. **An unknown tool gets JSON-RPC `InvalidParams` (-32602, message `Unknown tool`), HTTP 200: no conflict.**
   - The MCP specification lists an unknown tool as a protocol error, not an `isError` result.
   - It counts toward the calls limit, as R-S1a §3 requires (`mo05`, `ac2-rate`, and the probe).
   - It makes no `withApi` call, so it arms no debounce.
   - M4-AC3's NEG ("calling them returns 'unknown tool'") is met by this error. QA's M4-S2 rows will accept the JSON-RPC error form and match the text `Unknown tool`.

**Other review notes (none blocks):**
- `tools/call` arguments are not validated against `inputSchema` yet. There are no tools; M4-S2 adds this, with the debounce row of M4-S7.
- `headless` depends on `data-api-client` and imports nothing from it yet (`sp03` checks only the direction).

**QA sign-off (arm64):** M4-S1a passes every S1a acceptance-criterion row on the Pi. The sign-off is final once the orchestrator's x64 and CI arm64 regression runs on `df13159` are green; QA appends them here.

## CI on `df13159` (QA triage, 2026-12-24)
- **Runs:** ci `51442099967` and e2e `51442099978`, both red.
- **Job logs and the x64 artifacts** are kept outside the repo:
  - `~/joplin-web-app-work/ci-evidence/m4-s1a/df13159/` holds the four job logs and the x64 `test-results-ci-ubuntu-24.04` artifact;
  - `~/joplin-web-app-work/ci-evidence/51442099978/x64-SSGD/` holds the x64 `test-results-e2e-ubuntu-26.04` artifact (1040 files, 92 MB, with `MANIFEST-x64.sha256`). It expires on 2027-01-22.

| Job | Failure | Classification | Blocks S1a? |
|---|---|---|---|
| ci arm64 (`ubuntu-24.04-arm`) | `M1-S1-T04`: "packages/data-api-client has no *.test.ts file (M1-AC1: every package has at least one real unit test)". `corepack yarn test` itself exited 0 | **A real S1a gap** (below). The senior engineer is fixing it | **yes**, until the fix is green |
| ci arm64 | `T90` (opt-in build) | **The expected interlock refusal**, not a failure: the step printed `OK: the T90 interlock refused (exit 1)` with the refusal text `Refusing to start the ~43-minute native arm64 web build …`, as on every arm64 run (for example 51356045612) | no |
| ci x64 (`ubuntu-24.04`) | `M1-S1-T04`: `corepack yarn test` exited 1, failing only on `tests/integration/m3-s2/serve-back.test.ts` › `sb06`. The package check never ran, so x64 has the same gap too | A **pre-existing harness port race** on the runner's loopback (below), not caused by S1a | no; it is recorded and gets a QA harness fix |
| e2e x64 (`ubuntu-26.04`) | M2-AC15-02 NEG failed on both attempts at the cache-fill poll (`/` missing), with `first-visit-claim` | **The first classified M2-AC15-02 occurrence:** the L25 mechanism. Recorded in `FLAKE-1.md` | no (the user's decision of 2026-12-23: diagnose; no HARD STOP). The web bundle is unchanged by S1a |
| e2e x64 | M2-AC15-01 failed at attempt 1 and passed on retry, with `first-visit-claim` | **L25 occurrence 11** (qualifying). No HARD STOP: the retry on the same runner passed | no |
| e2e x64 and arm64 | the Firefox smoke (non-gating): M2-AC18-01 on x64 (both attempts), M2-AC18-02 on arm64 (both attempts; M2-AC18-01 flaky) | WEB-SQLITE-1 (`browser SQLite failures in this test`), as on the earlier runs | no |
| e2e arm64 (`ubuntu-26.04-arm`) | none: the gated Chromium step had 92 passed; the contract layer had 42 of 42 suites | green | |

**1. The `M1-S1-T04` gap (an S1a miss; QA's share).**
- M1-AC1 requires every workspace to have at least one in-package `*.test.ts` that has an `expect(` and runs in `corepack yarn test`.
- S1a created two workspaces, `packages/data-api-client` and `packages/mcp`. Their tests live in `tests/unit/m4-s1a/`, which the rule doesn't count.
- **The plan missed it twice:** the RED seams (S1, S2) did not ask for in-package tests, and VERIFY ran `corepack yarn test` but not `corepack yarn test:acceptance` (T04's own check).
- **Changes:**
  - seam S4 now includes the rule;
  - QA's VERIFY for any story that adds a workspace runs `node --test --test-reporter=spec --test-name-pattern 'M1-S1-T04' tests/acceptance/m1-s1/ac1-scaffold.test.mts` (the flag must come before the file: appended to `corepack yarn test:acceptance` it is silently ignored) (now a rule in `docs/testing/strategy.md`).
- **Status:** M1-AC1 is FAIL at `df13159` on both runners and will be rechecked on the fix's head.

**2. `sb06`: EADDRINUSE on the fixture's Data API port (x64).**
- **What happened:**
  - The test takes a port with `freePort()` (bind port 0, read the number, close) in `beforeEach`. In this run the number was 41123.
  - The fixture `joplin server start` of the first boot then got `listen EADDRINUSE 127.0.0.1:41123`.
  - It crashed 5 times within 120 s, and the supervisor went `degraded`. The 30 s wait for `serving` timed out.
- **Mechanism:** this is a check-then-use race, the host-side twin of M3-F4.
  - 41123 lies inside Linux's default ephemeral range (32768–60999).
  - Between `freePort()` closing its probe and the fixture's `listen()`, the port can be taken by two kinds of socket:
    - another Jest worker's `listen(0)`, since `corepack yarn test` runs the default `cores - 1` workers in parallel on the runner's one loopback;
    - any loopback client's source port. A closed client socket then holds it for 60 s in TIME_WAIT. M3-F4 §"Finding", points 3 and 6, showed this blocks `listen()`.
  - Five crashes inside the 30 s wait fit either holder. The host has no port-evidence capture, so the two can't be told apart.
- **Not caused by S1a's production code:** `serve-back` runs without `mcp_token`, so MCP is off. The supervisor's only changes on that path are one in-memory budget and one log line; it opens no new socket.
- **S1a's tests can at most raise the odds.** Its new unit files open many short loopback connections, each a fresh source port and a TIME_WAIT. So do the m3-s6 gateway files and every other HTTP unit file, so S1a adds one share among many and is not a cause.
- **Has `sb06` failed before?** Not in any CI log QA has kept: 9 earlier job logs list the suite, and all passed. This is the first occurrence.
- **Fix (QA harness, follow-up M4-H2):** the integration fixtures that start a fixture `server start` (`tests/integration/m3-s2/serve-back.test.ts` and the other `freePort()` users under `tests/integration/`) take their Data API port **below the ephemeral range**. That is the A12 remedy applied to the host. A per-worker block (`20000 + 100 × JEST_WORKER_ID + n`, checked free) keeps parallel workers apart, and a port outside 32768–60999 is never handed out by `listen(0)` or as a source port.
  - The fix is RED first, with a unit row that refuses an ephemeral-range port.
  - It is test-only and does not block S1a.

**3. M2-AC15-02 on both attempts, now with the diagnostic.** The analysis is in `FLAKE-1.md` §"M2-AC15-02: first classified occurrence". In short:
- every failed attempt in this run (M2-AC15-02 twice, M2-AC15-01 once) shows the L25 race. Upstream's COOP/COEP self-reload navigation starts 4 to 7 ms **before** the worker's version 0 activates.
- So the reloaded `/` is fetched from the network, the worker never sees it, and `/` never enters `v1`. The worker then claims the page (controller set), but no later navigation caches `/`.
- No poll can recover it; only another worker-served navigation could, and R1 bans that.

**Sign-off status:** arm64 on the Pi is unchanged. The x64 and CI sign-off waits for the `M1-S1-T04` fix and a green ci run on its head. `sb06` and the M2-AC15 occurrences do not hold it up: they are recorded above and are pre-existing.

## Questions
All four were answered by the architect in ADR-0004 R-S1a (2026-12-23), confirming QA's defaults. The answers are copied here; R-S1a is the source.
- **Q1. Which tools does the server serve in S1a?**
  - **Answer (R-S1a §1):** none. The image's registry is empty until M4-S2. S1a proves the read-only rule and the writes limit at the library level, with an injected registry of one read tool and one write tool.
  - **Moved to M4-S2:** the contract rows for `MCP_READ_ONLY`, the contract row for the writes limit, and M4-AC19's `create_note` half. The client half of M4-AC19 stays in S1a.
  - A placeholder tool would be product surface written only to be removed.
- **Q2. What turns `/mcp` on?**
  - **Answer (R-S1a §2):** the presence of the `mcp_token` secret; there is no separate flag.
  - **Additions:**
    - one start line in both states (`mo06`);
    - a present but invalid secret (A14 §3's rule, after one trailing newline is stripped) exits 64, naming `mcp_token` and the rule, never the value (`mo07`);
    - an `mcp_token` equal to the `gateway_token` exits 64, because ADR-0008 requires separate credentials (`mo08`).
- **Q3. What does the rate limit count, and what are the variables called?**
  - **Answer (R-S1a §3):** `MCP_RATE_LIMIT_CALLS` (default 60) and `MCP_RATE_LIMIT_WRITES` (default 10).
  - **Values:** whole numbers from 1 to 10000 in plain digits. Anything else exits 64, naming the variable and the range (`mo09`).
  - **What counts:** every authenticated `tools/call` that passes the limit, known or unknown tool.
    - A 429'd call is not counted (`rl05`).
    - Requests refused before the limit (401, 403, 413, 503) are not counted.
    - `initialize`, `tools/list`, `ping` and notifications are not counted (`rl02`).
    - In a batch, each `tools/call` counts.
  - **Window:** a sliding minute, with `Retry-After` in whole seconds from 1 to 60.
- **Q4. Are I2, I3 and I6 right?**
  - **Answer (R-S1a §4):** yes, with two precisions.
  - **I3:** a token only in `?token=` gets 401. A `token` query parameter next to a valid Bearer is ignored, not refused, and MCP's log line never holds the query (`au06`).
  - **I6:** 413 above 10 485 760 bytes of `Content-Length`, before the body, with `Connection: close` (`bu06`). A chunked body gets 413 as soon as it passes the cap, and its reservation is released (`bu07`).
  - **I2:** an exact match, with `Origin: null` refused (`au03`). Each `MCP_ALLOWED_ORIGINS` entry is validated at start, and a bad one exits 64 naming its position (`mo10`).

## Disputes
(none)
