# Test plan M3-S6c: the Data API gateway is LAN only (M3-AC23)

**Story:** `docs/backlog/M3.md` § M3-S6c. **Decisions:** the user's O19 = B (2026-12-21); ADR-0003 A14 §11, A15 §1 and A17 (the rulings on this plan's questions); ADR-0002 rule 4 (the client-IP rule, the same `TRUSTED_PROXIES`); ADR-0008.

**Branch:** `feat/M3-S6c-gateway-lan-only`. **VERIFY filter:** `-t 'ac23'`.

**Background:** M3-S6a and M3-S6b are merged (`caabc52`), and their plan is `docs/test-plans/M3-S6.md`.

## Criterion → tests
All rows are in `tests/contract/m3-s6c/lan-only.test.ts`. The AC marks itself *(contract)*, and the behaviour lives in Caddy's routing in the real `web` image, so there is no unit row (a Caddyfile text check would only restate the implementation).

**Fixtures:**
- **Server:** a throwaway `joplin/server` at the pin (`JOPLIN_IS_TESTING=1`).
- **Headless:** one headless container of the image as built, with the gateway on (a fresh account, no cycles).
- **Three `web` containers of the image under test.** Unless said otherwise, each has `CLIENT_IP_HEADER=CF-Connecting-IP` and `TRUSTED_PROXIES="<.12>/32 <.10>/32"`. That is two entries with the stand-in second (A17 §3), so a matcher that reads only the first entry fails. Nothing runs at .12, and the test checks that no container on `front` holds it (non-vacuously: the listing must hold `web`'s own address):
  - `web`: `DATA_API_GATEWAY=true`, on `back`;
  - `web-off`: the gateway off, as the reference answer;
  - `web-empty`: `DATA_API_GATEWAY=true`, `TRUSTED_PROXIES` and `CLIENT_IP_HEADER` unset, on `back`.
- **Peers:** short-lived fixture clients (`tests/fixtures/m1-s4/http-client.mjs`) at fixed addresses on `front`:
  - **.10** is the cloudflared stand-in, in `TRUSTED_PROXIES`;
  - **.11** is a LAN peer, not in it.

  The TCP peer `web` sees is therefore known, as in M1-S4's client-IP tests.

| AC part | Test ID | What | Negative control | Data-level assertion |
|---|---|---|---|---|
| Trusted peer gets the gateway-off 404 (the whole response except `Date`), any method, token or query | `ac23-trusted` | From .10 to `web`, 10 gateway-routed requests: a valid token as `Bearer`; as `?token=`; none; an `OPTIONS` preflight; a JSON `POST`; a `DELETE` of a random id; bare `/api`; `/api/ping`; `/API/notes` (Caddy's `path` matcher is case-insensitive, so it is gateway-routed); and a request with forged `CF-Connecting-IP`/`X-Forwarded-For`/`X-Real-IP` naming a LAN address. Each is compared with the same request from .10 to `web-off`. The reference is 404 for all, and `web`'s **whole response** equals it (A17 §1): the status, every header except `Date` (names case-insensitively, and values), and the body bytes. Sanity: two identical batches to `web-off` agree on all of that. This is A17 §1's evidence rule: no other header is excluded, and none needs to be | `ac23-lan`: the same token from .11 gets 200 | **Never forwarded:** the supervisor logs no `gateway` access line for any of the 10. The check uses a barrier: a later request from .11 with a marker path is waited for in the log, and it is the only new access line. The `POST` created no note (`direct` `GET /notes` from inside the headless container) |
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

## Disputes / questions (resolved by ADR-0003 A17, 2026-12-22)
### Q-S6c-1: does "the same answer" cover headers other than status, `Content-Type` and body?
**Ruled (A17 §1):** the whole response must match, except `Date`.
- **What must match:** the status, the set of header names (case-insensitively) and each value, and the body bytes.
- **Other exclusions:** another header may be excluded only with evidence that it differs between two identical requests to `web-off`. The test checks that evidence on every run (`referenceAgain`), and none is excluded.
- **The SE's construction (normative):** `not remote_ip {$TRUSTED_PROXIES}` becomes a condition of the `@data_api` matcher, so the request falls through to the static handler. No `respond`/`error` in the gateway route.
- **Done:** `ac23-trusted` compares the whole response.

### Q-S6c-2: is a forged header from a trusted peer meant to stay 404?
**Confirmed (A17 §2):** `remote_ip` only, never `client_ip` or a header. `ac23-forged` and `forged-lan-headers` stand as written.

### Q-S6c-3: range forms of `TRUSTED_PROXIES`
**Ruled (A17 §3):** two entries in this story, with the trusted peer second.
- `web` and `web-off` have `TRUSTED_PROXIES="<.12>/32 <.10>/32"`, and `.12` is free on `front` (checked in the test). `web-empty` is unchanged.
- **No rows for:** a wider CIDR (.10 and .11 share a /31), `private_ranges` (not a documented value), or IPv6 (the network is IPv4 only).

### O-S6c-1: CLI error bodies relayed
**Ruled (A17 §4):** no change and no story. The CLI's 4xx/5xx bodies are relayed as upstream writes them. U37 is an upstream candidate.

**The tripwire at each pin bump** is the `git grep` in A17 §4: an error message that interpolates `request.query`, `request.url` or a token goes to the architect. QA runs it as part of the A16 §5 bump review.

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

## RED evidence, round 2 after A17 (arm64, 2026-12-22, on `1ae00f5`; log `test-results/m3-s6c-red2-qa/contract-m3-s6c.log`)
**Run:** `corepack yarn test:contract --verbose tests/contract/m3-s6c`: 1 failed, 4 passed, 357 s. Lint: exit 0.

- **`ac23-trusted` fails at the whole-response comparison (the right reason).** Its earlier checks pass:
  - no container on `front` holds .12, and the listing holds `web`'s address;
  - two identical batches to `web-off` agree in status, every header except `Date`, and body. So no header needs excluding (A17 §1's evidence).
- **The reference:** for every case it is 404, with an empty body and only `content-length: 0` and `server: Caddy` besides `Date`.
- **From .10 through the two-entry list, `web` still forwards every case.**
  - Example: `bearer` gets 200, with the notes JSON and the headers `cache-control: no-store, no-transform` (A17's oracle), `content-type`, `cross-origin-embedder-policy`, `cross-origin-opener-policy`, `referrer-policy`, `transfer-encoding`, `via` and `x-content-type-options`.
- **Controls:** `ac23-lan`, `ac23-forged`, `ac23-empty` and `ac23-others` pass.

## Observations outside M3-S6c (for the orchestrator)
### O-S6c-1: the gateway relays the CLI's 500 body, with its stack trace and internal paths, to a LAN client
- **What happened:** `ac23-trusted`'s `POST /api/notes`, on an account with no notebook, reached the CLI. The client got status 500 with this body: `{"error":"Internal Server Error: Cannot find folder for note: …\n    at requestNoteToNote (/app/packages/headless/node_modules/@joplin/lib/services/rest/routes/notes.js:147:19)…"}`. That is upstream's ClipperServer error answer, passed through unchanged (A14 relays the CLI's answers).
- **What it shows:** no secret or note content, but internal paths and code structure.
- **Scope:** A14/ADR-0008 hygiene for M3-S6a's relay, not part of M3-AC23.
- **Not decided here:** whether the gateway should replace the CLI's 5xx bodies with a fixed text. That is for the architect.

## Results (VERIFY M3-S6c, 2026-12-22)
**Code under test:**
- the SE's `403d0fc`: `deploy/web/Caddyfile` adds `not remote_ip {$TRUSTED_PROXIES}` as a condition of `@data_api`, exactly A17 §1's construction;
- `6956c91` (README), `ccca61d` (worklog);
- on QA's `bfce9a9` and `1964204`.

**Tests untouched:** `git log 1964204..ccca61d -- tests/` is empty: the SE changed no test.

**Run:** on the Pi (arm64), one heavy job at a time (one sequential script), 1 worker. Logs: `test-results/verify/m3-s6c-qa/`.

### Per criterion (arm64)
| Criterion / part | Tests | Result | Command | Duration | Log |
|---|---|---|---|---|---|
| M3-AC23, trusted peer gets the gateway-off answer (the whole response except `Date`, two-entry list), never forwarded, no note | `ac23-trusted` | **PASS** | `corepack yarn test:contract --verbose tests/contract/m3-s6c` (5 of 5) | 305 s | `contract-m3-s6c.log` |
| M3-AC23, control: a LAN peer reaches the gateway | `ac23-lan` | **PASS** | as above | | as above |
| M3-AC23, NEG: headers neither mark nor clear | `ac23-forged`, `ac23-trusted` `forged-lan-headers` | **PASS** | as above | | as above |
| M3-AC23, `TRUSTED_PROXIES` empty: `web` starts, nothing front-proxied | `ac23-empty` | **PASS** | as above | | as above |
| M3-AC23, `/`, `/mcp`, `/joplin-server/*` unchanged | `ac23-others` | **PASS** | as above | | as above |

### Regressions (the Caddyfile and the gateway)
| Layer | Result | Command | Duration | Log |
|---|---|---|---|---|
| M3-S6 contract (the gateway for LAN clients, A14, A16, `ac13-scan`) | **20 of 20** | `corepack yarn test:contract --verbose tests/contract/m3-s6` | 1086 s | `contract-m3-s6.log` |
| M1-S4 contract (client IP and `trusted_proxies`, headers, rate limit, proxy, static) | **29 of 29** | `corepack yarn test:contract --verbose tests/contract/m1-s4` | 105 s | `contract-m1-s4.log` |
| M1-S6 contract (the compose stack, the tunnel and entrypoint checks `ac34`, guards, attachments, PID 1) | **34 of 34** | `corepack yarn test:contract --verbose tests/contract/m1-s6` | 1324 s | `contract-m1-s6.log` |
| Unit: deploy (Caddyfile static rows), M3-S6/S6b, `sk-01` | **83 of 83** | `corepack yarn jest tests/unit/deploy tests/unit/m3-s6/ tests/unit/m3-s6b/ tests/unit/harness/spawnKill.test.ts --verbose` | 36 s | `unit.log` |
| Full Jest | first run 1472 of 1473 (`ra05`, below); after the fix **1473 of 1473** | `corepack yarn test` | 181 s; 169 s | `jest-full.log`, `jest-full-2.log` |
| Lint | **exit 0** (before and after the fix) | `corepack yarn lint` | 157 s | `lint.log`, `lint-2.log` |

### `ra05` (M3-S2) timed out once in the full run: a test budget, fixed test-side
- **What:** in the first full run, `tests/unit/m3-s2/rate-limited.test.ts` `ra05` hit Jest's default 5 s per-test timeout. It is not related to S6c: the Caddyfile change touches no supervisor code.
- **Cause:** `ra05` advances the fake clock by about 7.2 million ms over two supervisor boots with `jest.advanceTimersByTimeAsync`, which fires and awaits every timer in that span. Run alone it takes 1057–1063 ms of real time (3 runs). Under the full suite's parallel load on the Pi it went over 5 s. Its real-time budget was Jest's default, not chosen for that work. The S6b oracle row `fg15` added to the full-suite load since the last green full run, which is a plausible contributor.
- **Fix (QA, `tests/**`):** `ra05` gets an explicit 60 s real-time budget, with a comment. No assertion changed: the fake-time gaps (3600 s cap, 3599 s control) are asserted exactly as before.
- **After the fix:** the file passes 3 of 3 runs (`rate-limited-*.log`), and full Jest is 1473 of 1473.
- **Not re-run to green:** it is classified here, with its cause.

### Leak review
The logs of this run's m3-s6c containers (`web`, `web-off`, `web-empty`, the headless container, server, watcher; `test-results/contract/m3-s6c/m3s6c/`) show no leak:
- **The token:** no 64-hex value (the run's gateway token is 64 hex characters), and no unredacted `token=` value.
- **`Authorization`:** every one of the 56 logged values is `"REDACTED"`, and none is anything else.
- **Queries:** no `/api` URI in any `web` log keeps a query. Neither the per-request `nst<t>=` markers nor `?token=` appears (A14 §9's filter still applies to the requests that are now answered by the static handler).
- **Control:** the `web` logs hold 70 `/api` access lines.
- **The feature, from the log:** every request from the trusted peer (`remote_ip` …`.10`) to `/api` or `/API` on `web` is logged with status 404 and size 0 (20 lines, the cases of `ac23-trusted`). The headless container's log holds only the gateway lines of the LAN requests (16).

### Changes to `tests/**` by anyone but QA
None.

### CI (head `6477b89`, relayed by the orchestrator 2026-12-22; conclusions read with `gh run view`)
| Workflow | Run | Job | Arch | Result |
|---|---|---|---|---|
| `ci` | 51111317121 | test (ubuntu-24.04) | x64 | success |
| `ci` | 51111317121 | test (ubuntu-24.04-arm) | arm64 | success |
| `e2e` | 51111317128 | bundle (x64 build, ubuntu-24.04) | x64 | success |
| `e2e` | 51111317128 | test (ubuntu-26.04) | x64 | success |
| `e2e` | 51111317128 | test (ubuntu-26.04-arm) | arm64 | success |

The `e2e` test jobs run the contract layer, `tests/contract/m3-s6c/lan-only.test.ts` (M3-AC23) included. The superseded run 51097339486 (head `ccca61d`) failed on arm64 in `tests/contract/m1-s6/ac34-entrypoint.test.ts`, not in M3-AC23. That failure was a test-side race: the poll accepted podman's transient `stopped` state. It is classified and fixed in `db68e8e` on the M3-S6d branch.

### QA sign-off (arm64)
- **M3-S6c: YES on arm64.** M3-AC23 passes every part. The M3-S6, M1-S4 and M1-S6 contract suites, the unit layer, full Jest and lint show no regression.
- **x64: YES.** `ci` and `e2e` on `6477b89` succeeded on x64 and arm64 (table above).
