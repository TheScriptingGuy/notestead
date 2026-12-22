# Test plan M3-S6c: the Data API gateway is LAN only (M3-AC23)

**Story:** `docs/backlog/M3.md` § M3-S6c. **Decisions:** the user's O19 = B (2026-12-21); ADR-0003 A14 §11 and A15 §1; ADR-0002 rule 4 (the client-IP rule, the same `TRUSTED_PROXIES`); ADR-0008.

**Branch:** `feat/M3-S6c-gateway-lan-only`. **VERIFY filter:** `-t 'ac23'`.

**Background:** M3-S6a and M3-S6b are merged (`caabc52`), and their plan is `docs/test-plans/M3-S6.md`.

## Criterion → tests
All rows are in `tests/contract/m3-s6c/lan-only.test.ts`. The AC marks itself *(contract)*, and the behaviour lives in Caddy's routing in the real `web` image, so there is no unit row (a Caddyfile text check would only restate the implementation).

**Fixtures:**
- **Server:** a throwaway `joplin/server` at the pin (`JOPLIN_IS_TESTING=1`).
- **Headless:** one headless container of the image as built, with the gateway on (a fresh account, no cycles).
- **Three `web` containers of the image under test.** Unless said otherwise, each has `CLIENT_IP_HEADER=CF-Connecting-IP` and `TRUSTED_PROXIES=<.10>/32`:
  - `web`: `DATA_API_GATEWAY=true`, on `back`;
  - `web-off`: the gateway off, as the reference answer;
  - `web-empty`: `DATA_API_GATEWAY=true`, `TRUSTED_PROXIES` and `CLIENT_IP_HEADER` unset, on `back`.
- **Peers:** short-lived fixture clients (`tests/fixtures/m1-s4/http-client.mjs`) at fixed addresses on `front`:
  - **.10** is the cloudflared stand-in, in `TRUSTED_PROXIES`;
  - **.11** is a LAN peer, not in it.

  The TCP peer `web` sees is therefore known, as in M1-S4's client-IP tests.

| AC part | Test ID | What | Negative control | Data-level assertion |
|---|---|---|---|---|
| Trusted peer gets the gateway-off 404 (status, Content-Type, body), any method, token or query | `ac23-trusted` | From .10 to `web`, 10 gateway-routed requests: a valid token as `Bearer`; as `?token=`; none; an `OPTIONS` preflight; a JSON `POST`; a `DELETE` of a random id; bare `/api`; `/api/ping`; `/API/notes` (Caddy's `path` matcher is case-insensitive, so it is gateway-routed); and a request with forged `CF-Connecting-IP`/`X-Forwarded-For`/`X-Real-IP` naming a LAN address. Each is compared with the same request from .10 to `web-off`: the reference is 404 for all, and `web`'s status, `Content-Type` and body equal it | `ac23-lan`: the same token from .11 gets 200 | **Never forwarded:** the supervisor logs no `gateway` access line for any of the 10. The check uses a barrier: a later request from .11 with a marker path is waited for in the log, and it is the only new access line. The `POST` created no note (`direct` `GET /notes` from inside the headless container) |
| Control: a peer not in `TRUSTED_PROXIES` reaches the gateway | `ac23-lan` | From .11 with the token: 200, with the same JSON as a direct call to the CLI | (is the control) | its access line `gateway GET /api/notes 200 …` is logged |
| NEG: headers neither mark nor clear "front-proxied" | `ac23-forged` (the LAN-peer side); `ac23-trusted` `forged-lan-headers` (the trusted-peer side) | From .11 with `CF-Connecting-IP`, `X-Forwarded-For` and `X-Real-IP` naming .10: 200 with the token (not blocked), and without it the gateway's own 403 JSON (not waved through: it reached the gateway). From .10 with headers naming .11: still the gateway-off 404 | the trusted side is in `ac23-trusted` | both .11 requests are in the supervisor's log (200 and 403); the .10 one is not |
| `TRUSTED_PROXIES` empty: no request is front-proxied, and `web` starts | `ac23-empty` | `web-empty` starts (its `GET /` gives 200); from .10 with the token, 200, also with a forged `CF-Connecting-IP` | n/a | n/a (the 200 is the gateway's answer, which needs the supervisor) |
| `/mcp`, `/joplin-server/*` and the static app are unchanged for a trusted peer | `ac23-others` | `/`, `/mcp` and `/joplin-server/api/ping` from .10 get the same status as from .11 (one request each); `/` and the ping are 200 | the .11 statuses | n/a |

**Not in scope:**
- **The `tunnel` compose profile's own `TRUSTED_PROXIES` value** (cloudflared's fixed address). That is the deploy configuration of M1-S4/M1-S6, and its tests are unchanged. Here the stand-in at .10 plays cloudflared.
- **The web UI and MCP:** neither uses `/api` through `web`.
- **The rest of the gateway (A14):** M3-S6a/S6b's suites cover it. `ac23-lan` and `ac23-forged` show it still answers LAN peers.
- **IPv6 peers:** the contract network is IPv4 only (see Q-S6c-3).

**Secrets:** the gateway token is generated per run (`makeGatewayToken`), and sent from the fixture clients as `Authorization` or `?token=`.
- The client's request plan is passed on that short-lived container's command line, so the throwaway token appears there. It is never written to an artifact.
- `web`'s logs redact `Authorization` and every `/api` query (A14 §9).
- No real server or note is used.

**Seams for the SE:** none needed. The change belongs in `deploy/web/Caddyfile`, in the gateway route (A15 §1: "the outermost rule of the gateway route", Caddy's `remote_ip`, not `client_ip`). With `TRUSTED_PROXIES` empty, `web` must still start (`ac23-empty`).

## Disputes / questions
### Q-S6c-1 (QA, 2026-12-22, for the architect): does "the same answer" cover headers other than status, `Content-Type` and body?
- **The texts:**
  - M3-AC23 names status, `Content-Type` and body, and the rows assert exactly those.
  - A15 §1 also says "There is no oracle telling the two apart".
- **The likely oracle:** the gateway route sets `Cache-Control: no-store, no-transform` (`header` in `handle @data_api`), while the static 404 carries `no-cache, no-transform`. If the SE puts the peer check inside `handle @data_api` after that `header` line, a trusted peer could tell the two apart by `Cache-Control`. `Content-Length`, `Vary` and `Server` could differ the same way.
- **What I need decided:** must every response header except `Date` be equal (then QA adds that assertion), or only the three the AC names?
- Until the ruling the rows assert the three, without guessing a stricter rule.

### Q-S6c-2 (QA, for the architect): is a forged header from a trusted peer meant to stay 404?
- A15 §1 says no header "clears" front-proxied, so `ac23-trusted` expects 404 for `forged-lan-headers` from .10.
- This reading seems unambiguous. It is recorded so the SE doesn't take `client_ip` (which would read `CF-Connecting-IP` from .10, a LAN address, and let it through) as the matcher.

### Q-S6c-3 (QA): range forms of `TRUSTED_PROXIES`
- The rows use one `/32`.
- **Not covered:**
  - several entries (`a/32 b/24`);
  - a wider CIDR that contains the LAN peer;
  - `private_ranges`, if the entrypoint ever allows it;
  - IPv6.

  The entrypoint accepts "IP addresses or CIDR ranges separated by spaces", and the same parsed list feeds the client-IP rule.
- **Proposal:** add a two-entry list (`<.10>/32 <.12>/32`) to `ac23-trusted` if the architect wants the parsing covered here. Otherwise M1-S4's client-IP tests stand for the parser. No row is added until answered.

## RED evidence (arm64, 2026-12-22, on `69bec82`; log `test-results/m3-s6c-red-qa/contract-m3-s6c.log`)
**Run:** `corepack yarn test:contract --verbose tests/contract/m3-s6c`: 1 failed, 4 passed, 304 s. Lint: exit 0.

- **`ac23-trusted` fails (the right reason: the feature is missing).**
  - **Reference:** every request to `web-off` from .10 is 404 with an empty body and no `Content-Type`.
  - **From .10 to `web`, every request reached the supervisor:**
    - `bearer` and `query-token`: 200 with the notes JSON;
    - `no-token` and `options-preflight`: the gateway's 403 JSON;
    - `post`: 500 (see O-S6c-1);
    - `delete`: 200;
    - `bare-api`: the gateway's 404 JSON `{"error":"Not Found"}`;
    - `ping`: 200 `JoplinClipperServer`;
    - `upper-case`: the supervisor's own 404 JSON `{"error":"not found"}` (Caddy routes `/API/…` to the gateway; the supervisor's prefix check is case-sensitive);
    - `forged-lan-headers`: 200.
  - The data-level assertions (no access line, no note) come after the answer comparison, so they were not reached. They are the second gate once the answers match.
- **`ac23-lan`, `ac23-forged`, `ac23-empty` and `ac23-others` pass:** they are the controls, and must keep passing after the change.

## Observations outside M3-S6c (for the orchestrator)
### O-S6c-1: the gateway relays the CLI's 500 body, with its stack trace and internal paths, to a LAN client
- **What happened:** `ac23-trusted`'s `POST /api/notes`, on an account with no notebook, reached the CLI. The client got status 500 with this body: `{"error":"Internal Server Error: Cannot find folder for note: …\n    at requestNoteToNote (/app/packages/headless/node_modules/@joplin/lib/services/rest/routes/notes.js:147:19)…"}`. That is upstream's ClipperServer error answer, passed through unchanged (A14 relays the CLI's answers).
- **What it shows:** no secret or note content, but internal paths and code structure.
- **Scope:** A14/ADR-0008 hygiene for M3-S6a's relay, not part of M3-AC23.
- **Not decided here:** whether the gateway should replace the CLI's 5xx bodies with a fixed text. That is for the architect.
