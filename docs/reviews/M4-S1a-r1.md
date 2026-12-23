# Review M4-S1a r1: the MCP server skeleton

Verdict: APPROVE

Reviewed head `4328110` (SE `18db608`, `0775cbf`, `ad86bc6`, `3cb8860`, `df13159`; QA RED and VERIFY). CI on `df13159` was not available to me, so the x64 result is pending from the coordinator.

The skeleton does what R-M4 and R-S1a ask:
- bearer authentication, then Origin, then method, then the length cap, then the budget, then the body, then the rate limit;
- the token is held per call only, never stored or logged;
- there is one Data API send path;
- the dependency direction is right.

I found no blocker and no major. The findings below are minors and nits, to be handled in M4-S2 or later.

## Code findings

### Checked and sound
- **Token handling.**
  - The MCP bearer token is compared as a SHA-256 digest with `timingSafeEqual`, and `Authorization` must be present exactly once and must be a Bearer credential. A `?token=` query is ignored (it never counts as a credential), per R-S1a §4.
  - The Data API token reaches a tool only as the `api` argument of that one `withApi` call. `packages/mcp` stores it nowhere. `data-api-client` builds the URL per call from the `ApiAccess` it is given, and rejects a `token` in the caller's query.
  - Logs hold the method, the path, the status and error class names only, never a query, a body or a message text. The supervisor adds `mcpToken` to the redactor.
  - Tool failures are not relayed (`Internal error`), so the gate's or the CLI's text can't leak.
- **R-S1a start checks (exit 64).**
  - The `mcp_token` is optional. Absent means off, with one start line saying so. Present but empty throws "is empty". Present but invalid, or equal to the `gateway_token`, throws a message naming the secret and the rule, never the value.
  - Origins must serialise as WHATWG URL writes them, or the start fails and names the entry's position.
  - The rate limits take plain digits from 1 to 10000, or the start fails.
  - An unreadable file (not ENOENT) is reported, not skipped.
  - I ran `packages/headless/src/config.test.ts` and the ten `tests/unit/m4-s1a` suites: 78 tests, all pass.
- **413, chunked and budget release.**
  - 413 comes from the announced length before the body is read, and again from `readBody` when a chunked or understated body passes the cap.
  - The reservation (4 times the length, or 4 times the cap when chunked) is taken before the read and released exactly once, only when the client exchange has closed and the handler has settled (`maybeRelease`). A client that aborts while queued frees it, and a 503 reserves nothing.
  - A body-less request reserves nothing but is still capped at 10 MiB by `readBody`, so memory is bounded.
  - The budget is the supervisor's one shared object, so the gateway and MCP draw on the same 160 MiB, as R-M4 §6 says.
- **Sliding window and batches.**
  - Only calls let through are recorded. A batch is judged as a whole (all or nothing), and a refused batch records nothing.
  - Every `tools/call` counts. A known write tool counts a second time. `initialize`, `tools/list`, `ping` and refusals count nothing.
  - `Retry-After` is the time the oldest stamp needs to leave the window, clamped to 1 to 60 s. The memory of the limiter is bounded by the limit (at most 10000).
- **Dependency direction and single send path.** `mcp` depends on `data-api-client`, and `headless` depends on `mcp`. Nothing imports the other way (test `sp03`). `packages/mcp` has no `fetch`, `http.request` or socket import, and the static scan (`single-path.test.ts`) has a planted control that it catches. The JSON encoder (`toAsciiJson`) is on every JSON send, and multipart is sent unchanged.
- **Upstream stable interfaces.** It uses the official SDK's server and streamable HTTP transport, stateless with JSON responses. No upstream source is copied and there is no patch.
- **Licences.** `@modelcontextprotocol/sdk` 1.32.2 is MIT. I read the licence field of every package in the new `yarn.lock` entries that is present in `node_modules`: MIT, ISC, BSD, Apache-2.0, `(MIT OR CC0-1.0)`, plus Python-2.0 and CC-BY-4.0, which sit in earlier dependencies. All are AGPL-compatible. The SE pinned the exact version, and QA left a note that 1.32.3 is inside the one-week age gate.

### Minors and nits
- **m1 (minor): a batch larger than the limit can never pass, but is told to retry in 60 s.** `packages/mcp/src/rateLimit.ts` `retryAfter`: with `count > limit` the function returns `now + windowMs`, so a batch of 100 against a limit of 60 gets `429 Retry-After: 60` forever. It fails closed, which is right, but the message promises a retry that will not work. Expected fix (M4-S2, optional): answer such a batch with a distinct error ("batch larger than the limit"), or document that batching more than the limit is refused.
- **m2 (minor): the SDK's runtime footprint.** The SDK pulls about 60 packages into the headless production image (express 5, hono, cors, `express-rate-limit`, `jose` and others), although we use only `Server` and `StreamableHTTPServerTransport`. Install scripts stay off and the licences are fine, so it is not a blocker. For the supply chain and the image size, record the footprint in the M5 SBOM check, and re-evaluate at an SDK bump whether the low-level transport can be used without the framework packages.
- **m3 (minor): read-only mode counts a refused write call against the writes limit.** `rateLimited` runs before the read-only check, so a client hammering a write tool in read-only mode burns its own writes allowance (and `callsPerMinute`). Harmless, since the tool is refused anyway, and only the client's own allowance is affected. Note for M4-S2, when the first write tool exists.
- **m4 (nit): `serverVersion = '0.1.0'` is hardcoded** in `packages/mcp/src/index.ts`. It should follow the package version when the release tooling does.
- **m5 (nit): `headless/package.json` depends on `data-api-client` but imports nothing from it** (the SE says so in the worklog). It is the declared direction, and S2 will use it, so leave it.
- **m6 (nit): `ApiAccess` is declared twice** (headless `syncStrategy` and `data-api-client`), tied together only structurally. A shared definition would be safer when the gate-error mapper is added in S2.

### Carry-forwards from the SE (accepted)
- Gate errors map to `Internal error` until S2, and the unknown tool gets InvalidParams (a JSON-RPC error), counted by the calls limit. Neither conflicts with S1a's criteria, and R-M4 §2's refusal texts belong to the first real tool. The S2 work order should name them so they aren't lost.
- No argument validation against `inputSchema` until there are tools.

## Process findings
- **P1 (pass), test-first.** The QA RED commits (`e3b4351`, `b20bbff`, `d4e453a`, `1e11673`) precede the SE's `18db608` to `ad86bc6`. The R-S1a rulings were merged before RED2.
- **P2 (pass), ownership.** No `Agent: senior-engineer` commit touches `tests/**`. The SE's own tests (`config.test.ts` rows, a one-line jest title in `stopTheWorldStrategy.test.ts`) are under `packages/**`, which is allowed. The M4-H1 harness change is QA's.
- **P3 (pass), worklog.** It states no ADR deviation and no dispute, and lists follow-ups honestly. The commands match what I re-ran.
- **P4 (pass), scope.** The change to `gateway.ts` is the minimum to share the budget. The Containerfile copies the two workspaces, which the build needs.
- **P5 (note), CI.** x64 is pending for `df13159`. QA's evidence is arm64 only (full jest 1577/1577, contract 6/6, lint clean, the AC19 sensitivity run, and the `rl06` batch row).

## Verification
- Read the diff `main...HEAD` for `packages/mcp`, `packages/data-api-client`, and the headless changes (`config.ts`, `supervisor.ts`, `healthServer.ts`, `gateway.ts`, `Containerfile`, `package.json`).
- `corepack yarn jest tests/unit/m4-s1a packages/headless/src/config.test.ts`: 10 suites, 78 tests, pass.
- Read the new `yarn.lock` entries and checked the licence fields in `node_modules`.
- I did not run the contract suite or lint (heavy). I read QA's results.
