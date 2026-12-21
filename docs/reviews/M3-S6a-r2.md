# Review M3-S6a r2: Data API gateway (M3-AC11, M3-AC13)

Verdict: APPROVE

Reviewed `main..HEAD` at `ad085ad`; the r1 findings were resolved in `e75fd31`, `166aa56`, `9dfed37`, `86bda0b`, `6a53496`. C1 (the major) is fixed and tested. C2, C3, C5 and C7 are fixed, and C6 stays as A14 rules. I found no new blocker or major. Three nits are listed as follow-ups.

## Code findings

### r1 findings, resolved
- **C1 (was major): resolved.** `gateway.ts` `clientGone` (`res.destroyed || res.closed || req.socket?.destroyed || req.errored !== null`) is checked before `withApi` and again at the start of `forward`.
  - The departed client's call resolves and nothing goes to the CLI, so no write is executed for it.
  - Once forwarded, `res` close destroys the CLI request and resolves, and `req` 'error' does the same. The call always settles, so `inFlight_` drains.
  - The detection does not depend on `req.destroyed` alone. `res.closed`, the socket and `req.errored` each cover the path I reproduced, and `ab01`-`ab03` pass.
  - Residual: a client that half-closes its write side only is not detected. It is harmless, because the response is simply written.
- **C2: resolved.** The access line logs 499 unless `res.writableFinished`.
- **C3: resolved.** `ShuttingDownError` (typed in `apiQueue.ts`) maps to 503. Anything else is a 500 with the fixed body `{"error":"Internal error"}`.
  - The 500 log line leaks nothing. It contains only the method, `loggedPath` (no query) and `error.name: error.message`, written through the supervisor logger.
  - That logger redacts the gateway token, the passwords and the internal `api.token` (`stopTheWorldStrategy.ts:530`).
  - The gateway builds no error message that embeds the path or the token. The only candidates are Node's own messages, which don't quote the path.
- **C5: resolved.** I ran both regexps (and the `token=` rule) against about 20 spellings in JS. They all drop the query:
  - `/API`, `//api`, `/%2Fapi`, `/%61pi`, `/a%50I`, `/%6dcp`
  - `/x/../api`, `/%2e/api`, `/%2E%2e/api`, `/x/..%2fapi`, `/./api`, `/..`

  Non-gateway URIs keep the old behaviour. `/joplin-server/api/ping?keep=K&token=T` becomes `?keep=K&token=REDACTED`, `/a/b?token=T` is redacted, and `/x/...` is untouched. RE2 and JS agree on this syntax.
- **C6: accepted as ruled** (OPTIONS is forwarded once authenticated).
- **C7: resolved.** `deploy/web/README.md` now has the setting, the section, L31 and the O19 warning.

### New findings
- **N1 (nit) `Caddyfile` log regexps over-drop.** `/apiary?x=1`, `/mcpx` and any URI containing a dot segment lose their query. This only removes information, so it fails safe. No static asset of the web app starts with `/api` or `/mcp`.
- **N2 (nit) `Caddyfile`, third rule `token=[^&]*`.** It is literal and case-sensitive, so `%74oken=` on a non-`/api` URI is not redacted, where the old `query replace token` rule saw decoded names. Nothing outside `/api` and `/mcp` accepts a gateway token, so there is no credential at stake. Making the rule `(?i)` and adding `%74oken` would remove the difference.
- **N3 (nit, for S6b) `gateway.ts`.** The body buffering must come before `withApi`, and its wait must also honour `clientGone`.

## Process findings
- **P1 (pass).** Test-first held in round 2. QA's RED round 3 (`6bd88e2`, `ce0ef7f`) came before the SE's `e75fd31` and `166aa56`. QA's `9fa23a3` (dot-segment tests) came before the SE's `6a53496`.
- **P2 (pass).** The SE's round 2 and 3 commits touch no `tests/**` and no ADR. The `tm02` real-time bound and the `M2-AC15-01` classification (L25/L20 occurrences, not S6a) were handled by QA.
- **P3 (pass).** The worklog's round entries match the git history. QA's VERIFY found the dot-segment leak that the SE's first C5 fix missed, and the SE fixed it, which shows the review loop working.
- **P4 (note).** The e2e run on `918bad1` is still pending. It is not a gate for this story's contract and unit layers. The orchestrator should confirm it before the merge. CI `50853849948` shows only the expected S6b failures on both runners.
- **P5 (pass).** Scope: nothing from S6b or S6c is built.

## Verification
- `corepack yarn jest tests/unit/m3-s6 tests/unit/deploy --testPathIgnorePatterns m3-s6b`: 12 suites, 51 of 51 passed.
- Regexp spot-check script (`/tmp/claude-1000/s/111110026632/scratchpad/re.mjs`): results as in C5.
- I read the full diff `58a18a9..ad085ad` for `packages/headless/src` and `deploy/web`.
- I ran no heavy job (no contract, E2E or build). I rely on QA's arm64 VERIFY round 3 and on CI.
