# Worklog M3-S6c: the gateway is LAN only (M3-AC23, ADR-0003 A15 §1, A17)

Branch `feat/M3-S6c-gateway-lan-only`, started at `1964204` (QA RED). Engineer: senior-engineer.

## Approach
One line in `deploy/web/Caddyfile`: the `@data_api` matcher (`path /api /api/*` plus the `DATA_API_GATEWAY_MODE == 'on'` expression) gained `not remote_ip {$TRUSTED_PROXIES}`. A request whose TCP peer is a trusted front proxy therefore never matches `handle @data_api` and falls through to the catch-all static `handle`, the handler that also answers with the gateway off, so the whole response is the gateway-off one by construction (A17 §1). Nothing sits inside `handle @data_api` (no `respond`, no `error`). The decision uses the peer address, never `client_ip` or a header (A17 §2). It reads the same `{$TRUSTED_PROXIES}` value as `trusted_proxies static`; no new variable and no entrypoint change. An empty list is accepted by Caddy (`remote_ip` with no ranges), so `web` still starts.
`deploy/web/README.md`: the gateway section now says LAN only, front-proxied requests get the gateway-off 404, keep every front proxy in `TRUSTED_PROXIES`, and use `/mcp` for remote automation.

## Commands and outcomes
Logs in `test-results/verify/m3-s6c-se/` (gitignored).
| Command | Result |
|---|---|
| `caddy validate` (caddy:2-alpine 2.11.6) with `TRUSTED_PROXIES` empty, and with `10.0.0.12/32 10.0.0.10/32` | Valid configuration, both |
| `corepack yarn jest tests/unit/deploy` | exit 0 |
| `corepack yarn lint` | exit 0 |
| `corepack yarn test:contract --verbose tests/contract/m3-s6c` | 5 of 5: `ac23-trusted`, `ac23-lan`, `ac23-forged`, `ac23-empty`, `ac23-others` |
| `corepack yarn test:contract --verbose tests/contract/m3-s6` (no filter) | exit 0, all S6a/S6b rows (regression) |

## ADR deviations
None. No disputes.

## Follow-ups
None.
