# Worklog M4-S1b: web's /mcp route, the exposure gate, and the stdio bin (M4-AC18, M4-AC1 web and stdio parts; ADR-0004 R-M4 §1/§6, R-S1b)

Branch `feat/M4-S1b-mcp-web-stdio` (worktree `~/joplin-web-app-work/worktrees/M4-S1b`), started at `b0e4600` (QA RED2). Engineer: senior-engineer.

## Approach
- **Entrypoint** (`deploy/web/notestead-web-entrypoint.sh`): `MCP_ENABLED` and `MCP_PUBLIC` take `DATA_API_GATEWAY`'s values (unset, empty, `true`, `false`; anything else exits 64 naming the variable). `MCP_PUBLIC=true` without `MCP_ENABLED=true` exits 64 with `MCP_PUBLIC=true needs MCP_ENABLED=true`. All before Caddy starts. It derives and exports `MCP_ROUTE_MODE` (`off`, `lan`, `public`), named on the start line.
- **Caddyfile**: a snippet `(mcp_route)` (`Cache-Control: no-store, no-transform` set by the route, the upstream's removed; `reverse_proxy headless:8090` with `Cookie` and the three `Cf-Access-*` headers dropped, `Authorization` passing; no `response_header_timeout`, no health check). Two matchers on `path /mcp /mcp/*`: `@mcp_lan` (`MCP_ROUTE_MODE == 'lan'` and `not remote_ip {$TRUSTED_PROXIES}`, the A17 gate on the TCP peer) and `@mcp_public` (mode `public`). Off: neither matches and the static handler answers. The existing log rule already drops the query of `/mcp` and `/mcp/...`.
- **stdio**: `packages/mcp/bin/notestead-mcp.ts` (shebang, `bin` in package.json). `src/stdioConfig.ts` parses `NOTESTEAD_DATA_API_URL` (absolute http(s), no user info, query, fragment or path; a trailing `/` goes) and exactly one of `NOTESTEAD_DATA_API_TOKEN` / `_FILE` (one trailing `\n` or `\r\n` stripped from a file; the token must be visible ASCII, no spaces). Any failure: one stderr line naming the variable, exit 64, before stdin is read; no start probe. The bin serves over `StdioServerTransport`; logs go to stderr and never hold the token.
- **Refactor**: the SDK server (handlers for `tools/list` and `tools/call`) moved from `index.ts` into `src/sdkServer.ts` so HTTP (one per request) and stdio (one per process) share it. No behaviour change (S1a's 61 rows still pass).
- **In-package tests**: `packages/mcp/src/stdioConfig.test.ts` (parsing, one-newline rule, no value in messages, URL rules).
- Docs: `deploy/web/README.md` (MCP route section and the variables), `packages/mcp/README.md` (stdio).

## Finding: Caddy 2.11's `read_body_idle` cut a queued call at 60 s (affects the gateway too)
`ac18-slow` (an upstream answering after 95 s) first failed with a 499 at exactly 60 s. Reproduced outside the repo with a bare `caddy:2.11.6-alpine` and `reverse_proxy` to a Node server answering after 75 s: 499 at 60.0 s; the same server called directly answers at 75 s. Bisect: `write_idle 150s` alone still failed; `read_body_idle 150s` alone fixed it (both `-1s` also). Caddy aborts a request whose body hasn't been read for `read_body_idle` (default 1 m), and the proxy doesn't read the body while it waits for the upstream. So any call queued behind a sync cycle for more than 60 s (CYCLE_QUEUE_TIMEOUT allows up to 90 s, ADR-0003 A6 §4) was cut, the gateway's included; no earlier test waited that long. Fix: `servers { timeouts { read_body_idle 150s } }` (the Cloudflare front waits 125 s). Not an ADR deviation, but A6 §4's "no response-header timeout" was not enough on its own: **architect: please note it in A6 §4 / R-S1b.**

## Commands and outcomes
Logs in `test-results/verify/m4s1b-se/` (gitignored).
| Command | Result |
|---|---|
| `corepack yarn jest packages/mcp tests/unit/deploy` | 20 of 20 (includes `mcp-entry01` to `04`) |
| `corepack yarn jest tests/integration/m4-s1b` | 15 of 15 (`st00` to `st05h`), first run |
| `corepack yarn lint` | first run: 3 unused names in `index.ts` after the refactor; fixed; clean |
| `corepack yarn test` | 192 of 192 suites, 1614 of 1614 tests |
| `corepack yarn test:contract --verbose tests/contract/m4-s1b` run 1 | 10 failed: the headless image build refused, `yarn.lock` lacked the `bin:` entry of the new `bin`. Ran `corepack yarn install`, committed the lockfile |
| the same, run 2 | 9 of 10: `ac18-slow` got 499 at 60 s (finding above) |
| the same, run 3 after the fix | **10 of 10** (`ac1-web`, `ac18-gate`, `ac18-lan`, `ac18-public`, `ac18-neg`, `ac18-origin`, `ac18-rate`, `ac18-strip`, `ac18-slow` 97 s, `ac18-scan`) |
| `corepack yarn lint` after the last change | clean |
| `node --test --test-reporter=spec --test-name-pattern 'M1-S1-T04' tests/acceptance/m1-s1/ac1-scaffold.test.mts` | pass (254 s) |

The full jest run was before the Caddyfile timeout change; only a comment-and-setting change in a file the deploy unit tests read (they passed afterwards, `tests/unit/deploy`).

## ADR deviations
- **Stricter than the ADR (the lead's P1), now closed.** My first `parseDataApiUrl` refused every path, which R-S1b §2 did not ask for (it only forbade query, fragment and user info). It was listed in the approach but I wrote "None" here. QA found it as F1; R-S1b §6 settled it by allowing a path prefix, and the follow-up below implements §6.
- No other deviation. No disputes.

## Upstream-first notes
No shim for upstream code; the stdio transport is the official SDK's.

## Follow-ups
- The bin is TypeScript run by type stripping (as the plan says); a published package needs a JS build (M5, ci-cd-specialist).
- The stdio bin has no tools, so it makes no Data API call yet; the per-call `?token=` and the unreachable-URL `isError` text come with M4-S2.
- The earlier gateway contract suites weren't rerun against the new `read_body_idle`; a regression run of `m3-s6`/`m3-s6c` is sensible.

## Follow-up: R-S1b §6, the Data API URL path prefix (after RED3 `1e569bf` and the lead's r1)
- **`stdioConfig.ts` `parseDataApiUrl`**: takes the text after the authority as written (`URL` already folds `\` and dot segments, so the rules run on the raw text), removes exactly one trailing `/`, requires `(/[A-Za-z0-9._~-]+)*` with no `.` or `..` segment, and returns origin plus prefix. `%`, `//`, `\` and anything else fail the pattern; exit 64 as before, naming the variable, never the value.
- **`data-api-client` `buildUrl`**: the base's prefix is taken from the raw base string (it must equal `URL`'s pathname, match the plain-segment shape, hold no escapes, no query or fragment); the URL is built as text `<origin><prefix><path>`, the query appended, `token` last; then `url.origin` and `pathname.startsWith(prefix + '/')` are checked. A path with a dot segment in any spelling (`.`, `..`, `%2e`, `%2E`, `.%2e`) is refused before any request, with or without a prefix. I also refuse `%2f` and `%5c` in a path (a server may decode them into a separator); that is stricter than QA's up05 and costs nothing, since ids are hex.
- **In-package tests**: `stdioConfig.test.ts` (prefix kept, one slash stripped, bad prefixes refused and not echoed; the old "any path refused" row removed because §6 reverses it) and `data-api-client/src/index.test.ts` (prefix join with token last, dot segments and escaped slashes refused with nothing sent, bad base prefixes refused).
| Command | Result |
|---|---|
| `corepack yarn jest tests/unit/m4-s1b tests/unit/m4-s1a packages/mcp packages/data-api-client` | 13 suites, 85 of 85 (`up01` to `up05` pass) |
| `corepack yarn jest tests/integration/m4-s1b` | 15 of 15 |
| `corepack yarn test` | 1625 of 1625 |
| `corepack yarn lint` | first run: 21 `@stylistic/indent` errors in my new data-api-client test rows (inserted one level too shallow); `eslint --fix`, then clean |
| `node --test ... --test-name-pattern 'M1-S1-T04' ...` | pass (263 s) |
The full jest and T04 ran before the whitespace-only lint fix; I reran `packages/mcp` and `packages/data-api-client` afterwards (19 of 19). The contract suite was not rerun: nothing in `web` or the image's runtime path changed except the two packages' sources (the contract rows don't use a prefix).
