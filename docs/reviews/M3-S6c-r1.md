# Review M3-S6c r1: the Data API gateway is LAN only (M3-AC23)

Verdict: APPROVE

Reviewed `origin/main..6477b89` (`69bec82`..`6477b89`). The code change is one matcher line plus a comment. It is the shape A17 §1 prescribes. A request whose TCP peer is a trusted front proxy never matches `@data_api` and falls through to the same static handler that answers with the gateway off. The contract test compares the whole response, so the "no oracle" requirement is checked, not assumed. I found no blocker or major. I list nits only.

## Code findings

### `deploy/web/Caddyfile:131-137` (the whole code change): correct
- `not remote_ip {$TRUSTED_PROXIES}` is a condition of the named matcher, so it is ANDed with `path /api /api/*` and the `DATA_API_GATEWAY_MODE` expression.
  - Nothing sits inside `handle @data_api`. There is no `respond`, no `error`, and no second route, and A17 forbids those. Every spelling Caddy maps to `/api` (`/API`, `%61pi`) takes the same fall-through, because the peer test is part of the same matcher.
  - The answer is the static handler's by construction, including its headers now and later.
- **The peer, not a header.** `remote_ip` reads the connection's address (Caddy's default, `forwarded` off), never `client_ip`. A trusted proxy that forwards `CF-Connecting-IP` naming a LAN address therefore cannot make a tunnel client look like a LAN client. `ac23-forged` checks the opposite direction too.
- **One list.** It is the same `{$TRUSTED_PROXIES}` value that `trusted_proxies static` (line 22) reads, and the entrypoint already validates and exports it. A17's measurement shows Caddy splits the substituted value into one argument per entry, so there is no second parse and no second variable.
- **Empty list.** `remote_ip {}` matches nothing and so the `not` is true. This is measured in A17 (empty gives the gateway handler) and asserted by `ac23-empty`. `web` starts.
- **Off mode.** The mode expression and `not remote_ip` are both required, so with the gateway off nothing changes.
- **Scope.** `/mcp`, `/joplin-server/*`, the static app and `:8089` are untouched (`ac23-others`).

### Nits and notes
- **N1 (nit, untested).** IPv6 and IPv4-mapped peers are not covered. A17 §3 records this and relies on Caddy's matcher handling both families alike. `remote_ip` and `trusted_proxies` share Caddy's CIDR handling, so the two cannot disagree. No change requested.
- **N2 (note, documented).** An unlisted front proxy is indistinguishable from a LAN client, because the list is the only source of truth. The README says "keep every front proxy's address in `TRUSTED_PROXIES`", and A15 §1 says the deploy guide (M5-S4) must say it next to the client-IP rule. M5-S4 must carry it.
- **N3 (nit, docs).** The README says "a plain 404", but the Caddyfile's static handler decides the actual answer. That is correct today (`ac23-trusted` proves it) and stays so by construction.

### Unrelated change in QA's VERIFY commit: `tests/unit/m3-s2/rate-limited.test.ts`
- The diff adds only a `60_000` timeout argument and a comment.
- No assertion, fake-timer setup or expected value changes, and the test body is byte-identical. It is a real-time budget for a test that advances a fake clock of about 7.2 million ms over two boots. The 5 s default failed once under load, and the comment says so accurately.
- This does not weaken anything. It is in QA's own area, and the plan's §VERIFY records it. I re-ran it, and it passes in 6 s with the deploy suites.

## Process findings
- **P1 (pass).** Test-first order. QA RED (`bfce9a9`), the architect's A17 (`9df9503`, merged `1ae00f5`), and QA RED round 2 (`1964204`) all precede the SE's `403d0fc`.
- **P2 (pass).** The SE's commits (`403d0fc`, `6956c91`, `ccca61d`) touch no `tests/**` and no ADR. The only `tests/` and `docs/adr` commits are QA's and the architect's.
- **P3 (pass).** The worklog is brief and matches: `caddy validate` with an empty and a two-entry list, lint, `tests/unit/deploy`, the new contract suite 5 of 5, and the `m3-s6` regression. It reports no deviation and no dispute.
- **P4 (pass).** The contract suite follows A17. The two-entry list has the trusted peer second, so a first-entry-only matcher fails. The suite compares every header but `Date` plus the body bytes against `web-off`. Its sanity batch shows `web-off` is stable across two identical batches, which is the evidence A17 §1 asks for before excluding any header. It also checks that the supervisor logs no `gateway` line for the trusted requests, with a barrier, and that no note was created. `ac23-lan`, `ac23-forged` and `ac23-empty` are the controls and the negative.
- **P5 (pass).** Scope: nothing beyond M3-AC23 is built. No S6d work is present.
- **P6 (pending).** GitHub CI on `6477b89` was running when I wrote this. The orchestrator will confirm it before the merge.

## Verification
- `corepack yarn jest tests/unit/deploy tests/unit/m3-s2/rate-limited`: 4 suites, 13 of 13 passed.
- I read the full diff `origin/main..6477b89` for `deploy/`, `packages/` and `tests/`, the whole contract test file, ADR-0003 A17, and the entrypoint's `TRUSTED_PROXIES` handling.
- I ran no contract, E2E or build, per the brief. QA reports arm64 PASS for M3-AC23 in `6477b89`.
