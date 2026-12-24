# Worklog M4-S1a: MCP server skeleton (M4-AC1, M4-AC2, M4-AC19 client half; ADR-0004 R-M4, R-S1a)

Branch `feat/M4-S1a-mcp-skeleton` (worktree `~/joplin-web-app-work/worktrees/M4-S1a`), started at `1e11673` (QA RED). Engineer: senior-engineer.

## Approach
- **`packages/data-api-client`** (new workspace `data-api-client`). `asciiJson.ts` holds `toAsciiJson` (the only `JSON.stringify`): `JSON.stringify`, then every UTF-16 unit above 0x7f becomes `\uXXXX`. `index.ts` holds `createDataApiClient({ fetch?, log? })` and the only `fetch(` call.
  - Each method takes `ApiAccess` first and keeps nothing. The URL is `<origin><path>?<query>&token=<token>`. A path must start with one `/` and hold no `?`, `#`, space or `\`; a query may not set `token`.
  - A transport error is replaced by `DataApiError("Data API <METHOD> <path> did not answer")` (the original text may name the URL). Log lines are `Data API <METHOD> <path> -> <status>`: no query.
  - Multipart: `FormData` with `props` (through `toAsciiJson`) and `data` (a `Blob`); `fetch` sets the boundary. `mcp()` posts the envelope to `<baseUrl>/mcp`.
- **`packages/mcp`** (new workspace `mcp`, depends on `data-api-client` and `@modelcontextprotocol/sdk` 1.32.2, the version already in the lockfile). `createMcpServer` returns `{ handle(req, res) }`. Order per request: Bearer auth (401, constant time, one Authorization header, `Bearer` scheme case-insensitive, query ignored), Origin exact match over every `Origin` header (403), POST only (405), `Content-Length` cap (413, `Connection: close`), reservation 4 x length or 4 x 10 MiB chunked (503 + `Retry-After: 5`), body read with a running cap, JSON parse (400), rate limits (429), then a per-request SDK `Server` + `StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true })` given the already parsed body. Reservation is released once when the response has closed and the handling has settled (as the gateway does).
  - `rateLimit.ts`: sliding minute, only admitted calls are recorded, a batch is admitted or refused as a whole, `Retry-After` is the time until enough old calls leave the window, clamped to 1..60.
  - A tool call is one `dataApi(api => tool.run(args, api), { write })`. Read-only: write tools are hidden and a call returns `isError` without `dataApi`. An unknown tool is a JSON-RPC `InvalidParams` error. A tool or gate failure becomes the fixed text `Internal error` (logged by error name only).
  - One access log line per request: `MCP <method> <known rpc methods> -> <status>`.
- **`packages/headless`**: `config.ts` reads the optional `mcp_token` secret (same rule as `gateway_token`, must differ from it) and `MCP_ALLOWED_ORIGINS`, `MCP_READ_ONLY`, `MCP_RATE_LIMIT_CALLS`, `MCP_RATE_LIMIT_WRITES`, all validated whether or not `mcp_token` is present (exit 64, messages name the variable and the rule, never a value). `supervisor.ts` creates one `createInFlightBudget(gatewayInFlightBudgetBytes)` and passes it to the gateway (`GatewayOptions.budget` is now required; the gateway no longer makes its own) and to MCP; logs exactly one `MCP endpoint on /mcp ...` or `MCP endpoint off (no mcp_token secret)` line; adds `mcp_token` to the redactor. `healthServer.ts` routes exactly `/mcp` (with or without a query) to the handler and gives the server the 300 s request timeout when the gateway or MCP is on.
- **Image**: the Containerfile copies `packages/data-api-client/` and `packages/mcp/` before the focused install, so `/app/packages/data-api-client/src/index.ts` exists and loads under plain `node`.
- **README**: new `mcp_token` and `MCP_*` rows and an MCP section.

## Commands and outcomes
Logs in `test-results/verify/m4s1a-se/` (gitignored).
| Command | Result |
|---|---|
| `corepack yarn install` (after adding the two workspaces) | 19 s; yarn.lock gains only the workspace entries (+17 lines), no new package |
| `corepack yarn jest tests/unit/m4-s1a tests/unit/harness/data-api-tokens.test.ts` | 61 of 61 on the first run |
| `corepack yarn lint` | first run failed: `no-control-regex` on `/[^\x00-\x7f]/` in `asciiJson.ts` (rewritten as `/[\u0080-￿]/g`, per code unit; a `u` flag would have matched code points and lost the second unit of a pair); then TS2740 in `stopTheWorldStrategy.test.ts` (config literal lacks the new keys), TS2345/2322 on the SDK's `CallToolResult` type; all fixed; clean |
| `corepack yarn test` | 185 of 186 suites: `config.test.ts` "reads the env and both secret files" listed the old key set; updated, plus a new MCP config row (my own co-located unit test) |
| `corepack yarn jest packages/headless tests/unit/m4-s1a tests/unit/m3-s6 tests/unit/m3-s6d` after the fix | 37 of 37 suites, 237 of 237 tests |
| `corepack yarn lint` after the last edit (a jest title rule) | exit 0 |
| `corepack yarn test:contract --verbose tests/contract/m4-s1a` (background, 2400 s timeout) | 6 of 6: `ac1-http`, `ac2-auth`, `ac2-origin`, `ac19-client`, `ac2-rate`, `ac2-scan`; 364 s |

I did not rerun the earlier stories' contract suites although the image changed (two workspaces copied in); the full jest run is green after the config test fix. The orchestrator or QA may want `m3-s6` as a regression.

## CI fix: M1-AC1 needs an in-package unit test (after CI run 51442099967, M1-S1-T04)
`tests/acceptance/m1-s1/ac1-scaffold.test.mts` wants a `*.test.ts` with `expect(` inside every workspace, reported PASS by `corepack yarn test`. The two new packages had none (QA's rows sit under `tests/unit/`). The Pi's gates (jest, contract, lint) don't run that node:test suite, so it was missed.
- Added `packages/data-api-client/src/index.test.ts` (round trip and ASCII-only output, plain ASCII unchanged, a value without a JSON form refused, no stored token across interleaved accesses, refused paths and `token` query, no query or token in logs or errors) and `packages/mcp/src/index.test.ts` (sliding-minute limiter and its Retry-After bounds; 401 for no, wrong and query-only tokens, 403 for a foreign Origin, 200 for the right token). No `tests/**` file touched.
- Mistakes on the way: my first Retry-After expectation (31) was wrong (the oldest call leaves at +60 s, so 30 s from +30 s); and `jest/require-top-level-describe` wanted one top-level `describe` per file (wrapped).
| Command | Result |
|---|---|
| `corepack yarn jest packages/data-api-client packages/mcp` | 9 of 9 |
| `corepack yarn lint` | exit 0 |
| `corepack yarn test` | 188 of 188 suites, 1586 of 1586 tests; `PASS packages/mcp/src/index.test.ts`, `PASS packages/data-api-client/src/index.test.ts` |
| `node --test tests/acceptance/m1-s1/ac1-scaffold.test.mts` | 15 of 15 (T02 install, T03 lint, T04 test, T05, T06a-e, T07), 691 s |

## ADR deviations
None. No disputes.

## Upstream-first notes
No shim for upstream code. The MCP handler is built on the official SDK's server transport; the client uses Node's `fetch`. No `patches/`.

## Follow-ups
- `headless` depends on `data-api-client` as the ADR's dependency direction says (sp03) but imports nothing from it yet; M4-S2's tools use it through `mcp`.
- Gate errors (`SyncingError`, `ShuttingDownError`) are mapped to the fixed `Internal error` text for now. R-M4 §2's refusal texts (`... Nothing was changed.`) need the error classes' text, and belong to M4-S2 with the first real tool. `mcp` cannot import `headless`, so the supervisor will have to pass an error mapper, or the classes should move to a shared module.
- Unknown tool is a JSON-RPC error, not an `isError` result (the spec's choice); counted by the calls limit.
- `tools/call` argument validation against `inputSchema` is not done (no tools yet; M4-S2).
- The SDK's `Server` is created per request; if profiling shows cost, a shared instance with a per-request transport is possible.
