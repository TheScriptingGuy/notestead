# M4-S1a test plan: MCP server skeleton in the supervisor, HTTP transport and auth

- **Story:** M4-S1a (`docs/backlog/M4.md`), branch `feat/M4-S1a-mcp-skeleton`, cut from `main` `0b881cf`.
- **ADRs:** 0004 (Decision 1, R-M4 §1, §2, §4, §5, §6), 0008 (MCP exposure), 0013 (ASCII bodies), 0003 A14 §9, A15 §4, A18 §4.
- **Criteria in S1a** (M4.md, R-M4 §8):
  - M4-AC1: the streamable-HTTP part at `headless:8090/mcp`, and the in-flight budget row (unit);
  - M4-AC2: all of it (contract and unit; the read-only row and the writes limit are unit rows here, see I5);
  - M4-AC19: all of it, except the `create_note` half of its contract row (M4-S2, see I5);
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
| M4-AC2 `MCP_READ_ONLY=true`: write tools absent from `tools/list`; calling one → tool error | `ro01`, `ro02`, `ro03`; `mo04` (config) | unit (contract with real write tools in M4-S2, I5) | injected test registry | `ro03`: without read-only, both tools listed and the call runs | `ro02`: HTTP 200, `isError: true`, no tool run, no `withApi` call |
| **M4-AC19** encoder: only bytes below 0x80, `JSON.parse` equals input | `aj01`–`aj11`, `aj-neg` | unit | table rows | `aj-neg`: plain `JSON.stringify` fails the byte check on every non-ASCII row | `JSON.parse(out)` deep-equals the input |
| M4-AC19 send path: every JSON `POST`/`PUT`, REST and the `/mcp` envelope, `application/json`, ASCII bytes; multipart unchanged | `cs01`–`cs04`, `cs06` | unit | mocked `fetch` | the NEG sensitivity run (below): `JSON.stringify` substituted in the client fails `cs01` | the exact bytes the client would send; the token is the call's, once |
| M4-AC19 single path (static) | `sp01`–`sp04` | unit | source scan of `packages/mcp`, `packages/data-api-client` | `sp01` control: the pattern catches planted senders | dependency direction from the package manifests |
| M4-AC19 no stored token (R-M4 §1) | `cs05` | unit | mocked `fetch` | NEG: a client that caches the first `ApiAccess` fails the row (3 mismatches) | each request's base URL and `token` |
| M4-AC19 contract: 1 MiB non-ASCII body through the client (`POST` metadata, `PUT` body) reads back with an equal sha256 | `ac19-client` | contract (real CLI) | `client-write.mjs` in the headless container, `largeBody` | the NEG sensitivity run (below): with `JSON.stringify` substituted, the read-back sha256 differs | sha256, bytes and lines of the stored body, read directly from the CLI |
| M4-AC19 the `create_note` half of the contract row | (M4-S2) | contract | | | |
| **M4-H1** a token a test reads is registered the moment it is read, rotated-by-cycle tokens included | `c1-ran`, `c1-planted`, `c1-redacted-*`, `c1-neg` (extended); `dt01`, `dt02`; `ac2-scan` | contract (self-test), unit | `NST_SELFTEST_SYNC_INTERVAL=30` (timer cycles in the inner run) | `c1-neg`: secret feed off, the rotated token shows in every channel; `dt01` NEG: an unregistered token survives `scrub` | the leak scan over every channel and file the inner run wrote |

**NEG sensitivity run (M4-AC19, run once by QA at VERIFY and recorded here):** substitute plain `JSON.stringify` for `toAsciiJson` in the client's send path, then run `cs01` and `ac19-client`. Expected: `cs01` fails on the non-ASCII rows, and `ac19-client`'s sha256 differs (the upstream defect of M2-AC40's raw half). Revert, and record both outputs.

## Interpretations (QA decisions the tests encode)
1. **I1. "Stateless, JSON responses"** means: every POST is answered on its own (no session), with `Content-Type: application/json` and no `Mcp-Session-Id` header. A `tools/list` without an earlier `initialize` is answered (`ht02`).
2. **I2. "Allow-listed origin"** is an exact match of the serialised origin (scheme, host and port) against `MCP_ALLOWED_ORIGINS` (comma-separated). `Origin: null`, another scheme and a look-alike prefix are foreign (`au03`).
3. **I3. Bearer only.** The token in the query (`?token=`) is not a credential (401). The MCP specification forbids access tokens in the URI, and the query reaches access logs. `Basic` is not a credential either (`au01`, `ac2-auth`).
4. **I4. What the rate limit counts.** Every `tools/call` request, for a known or an unknown tool, counts toward `MCP_RATE_LIMIT_CALLS` (default 60). A write tool's call counts toward `MCP_RATE_LIMIT_WRITES` (default 10) as well. `initialize`, `tools/list`, `ping` and notifications don't count (`rl02`). One bearer token exists, so "per token" is the server-wide count. The window is a minute; `Retry-After` is whole seconds in [1, 60].
5. **I5. No real tools in S1a.** The passthrough and the REST fallback arrive in M4-S2, so the server's registry is empty in the image. The read-only row and the writes limit are proven at the library level with an injected registry of one read tool and one write tool. The contract versions of those rows, and M4-AC19's `create_note` half, are M4-S2's. Q1 asks the architect to confirm.
6. **I6. The 10 MiB body cap** (ADR-0008) is enforced on MCP requests: a `Content-Length` above it gets 413 before the body is read, and nothing is reserved (`bu06`).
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
   - **Turning MCP on:** the secret file `mcp_token` mounts the handler at `/mcp` on the existing `:8090` server, so `/mcp` is 404 without it (Q2). The token follows the gateway token's rule: 32 to 512 URL-unreserved characters. A malformed one exits 64 before any CLI start, naming `mcp_token` and never echoing it.
   - **Env:**
     - `MCP_ALLOWED_ORIGINS`: comma-separated, default empty;
     - `MCP_READ_ONLY`: `true` or `false`;
     - `MCP_RATE_LIMIT_CALLS` and `MCP_RATE_LIMIT_WRITES`: positive integers, defaults 60 and 10.

     An invalid value exits 64 and names the variable (`mo04`).
   - **One budget:** the supervisor creates one `createInFlightBudget(gatewayInFlightBudgetBytes)` from `gatewayBudget.ts` and passes it to the gateway and to MCP (`mo03` counts the budgets created).
4. **S4.** `packages/headless/package.json` depends on `mcp` and `data-api-client` (`sp03`).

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
- **Contract**
  - Command: `corepack yarn test:contract --verbose tests/contract/m4-s1a`. Result: 5 failed and 1 passed in 345 s.
    - `ac1-http`, `ac2-auth`, `ac2-origin` and `ac2-rate` fail on "Missing feature (ADR-0004 R-M4 §1, M4-AC1): headless:8090 answers /mcp with the supervisor's own 404 although the mcp_token secret is mounted".
    - `ac19-client` fails on "Missing seam (M4-S1a §Seams S1): /app/packages/data-api-client/src/index.ts could not be loaded in the image".
    - `ac2-scan` passes: it is a guard, and it now runs on an image without MCP.
  - Log: `test-results/m4s1a-qa/red-contract.log`; per-container logs are in `test-results/contract/m4-s1a/`.

## Questions
None of these blocks the RED commit: each has a QA default (the Interpretations above), encoded in the named rows only.
- **Q1 (architect).** Which tools does the server serve in S1a? QA reads R-M4 §2 and §8 as "none until M4-S2". The read-only row, the writes limit and M4-AC19's `create_note` half then move to M4-S2 on the contract layer, and S1a proves them at the library level (I5). Please confirm, or name a tool S1a should ship.
- **Q2 (architect).** What turns `/mcp` on in the supervisor? QA's default is the presence of the `mcp_token` secret (S3; `mo02` encodes it). The alternative is always on, refusing to start without the secret.
- **Q3 (architect).** What does the rate limit count, and what are the variables called? QA's default (I4): every `tools/call`, known or unknown tool, in `MCP_RATE_LIMIT_CALLS` and `MCP_RATE_LIMIT_WRITES`. ADR-0008 gives only the defaults.
- **Q4 (architect).** Are I3 (no `?token=` for MCP), I6 (413 above 10 MiB) and I2 (exact `Origin` match, `null` refused) right? Each is in one or two rows.

## Disputes
(none)
