# Worklog M3-S6b: gateway write hygiene, body cap, `file:` guard, re-escaping (ADR-0003 A14 §6-§7; M3-AC12, M3-AC17)

On branch `feat/M3-S6-data-api-gateway`, started at `00a81bf` (QA's RED round `601502c`). Engineer: senior-engineer. S6a and S6b merge together.

## Approach (`packages/headless/src/gateway.ts`)
- **Exports**: `gatewayMaxBodyBytes` (10 MiB), `gatewayMaxUploadBytes` (100 MiB), `escapeJsonBody`.
- **`escapeJsonBody`**: the body is decoded once as UTF-8 and every code unit from U+0080 becomes `\uXXXX` with one `replace`, no parsing. One exception, to keep the parse outcome of invalid JSON (`es03`): a non-ASCII character right after an odd run of backslashes is left alone, because escaping it would turn the invalid `"\é"` into the valid `"\\u00e9"`.
- **Order per request** (after authentication and the route): cap (10 MiB for the `notes` route or any non-multipart body, else 100 MiB; multipart means a `Content-Type` starting with `multipart/form-data`, case-sensitive) -> `Content-Length` over the cap is a 413 at once -> `readBody` buffers the body and answers 413 as soon as the count passes the cap -> a client that leaves (`error`, `aborted`, `res` close) before `end` ends the request without ever calling `withApi` (N3), and `clientGone` is checked again after `end` -> guard -> escape -> `withApi`. `forward` now sends the buffered bytes with their own `Content-Length` (when the client sent a body) instead of piping `req`.
- **Guard** (`POST` on the `notes` route, any path below it, any Content-Type, unless `GATEWAY_ALLOW_FILE_URLS=true`): multipart gets A14's 400 "takes a JSON body". Otherwise `JSON.parse`; a body that does not parse, or is not an object, is forwarded. For `body`, `body_html`, `image_data_url`, `base_url` in that order: a string as is, anything else through `JSON.stringify` in a `try`; a throw (the 200 000-deep array of `fg07`) is a 400 with a fixed text ("cannot check ..."), fail closed. The text is normalised with `entities`' `decodeHTML`, then `%20`, `%28`, `%29` and the removal of tab, LF and CR; a case-insensitive `file:` gives A14's 400 for that field. JSON escapes are undone by `JSON.parse`, so `file:` is caught. A duplicate key keeps the last value (as upstream's parser).
- **No body text is logged**: every refusal has a fixed text; nothing built from the body reaches `options.log`.
- **`supervisor.ts`** passes `allowFileUrls: config.gatewayAllowFileUrls`.
- **Dependency**: `entities` 4.5.0 (BSD-2-Clause), pinned, direct in `packages/headless/package.json`; it was already in the tree (the CLI's dependency). `corepack yarn install --mode=update-lockfile` only merged the lockfile descriptors (`entities@npm:4.5.0, entities@npm:^4.2.0`, one line in the workspace entry); no package was added or fetched.
- **README** (`packages/headless/README.md`): caps, escaping, the guard with its 400s and the `PUT /notes/:id` way out, `GATEWAY_ALLOW_FILE_URLS`.

## Commands and outcomes
Logs in `test-results/verify/m3-s6b/` (gitignored).
| Command | Result |
|---|---|
| `corepack yarn jest tests/unit/m3-s6b tests/unit/m3-s6/ tests/unit/deploy` (before the long runs) | 72 of 72 first run |
| `corepack yarn lint` | exit 0 |
| `corepack yarn test` | 170 of 170 suites, 1464 of 1464 tests |
| `test:contract --verbose tests/contract/m3-s6` (no filter) | 14 of 14: S6a rows plus `ac12-guard`, `ac12-neg`, `ac17-large` |
| `test:contract --verbose tests/contract/m1-s4` | exit 0 |
| `test:contract --verbose tests/contract/m3-s5` | exit 0 |

## ADR deviations
None. No disputes.

## Upstream-first
No shim and no patch. The guard exists because upstream's `POST /notes` downloads `file:` and `http(s):` URLs (L27 and the exfiltration path); `entities` is the same decoder family upstream's own HTML handling uses.

## Follow-ups
- `http(s):` URLs in `POST /notes` bodies are not blocked (A14 §7 names `file:` only).
- The gateway buffers up to 100 MiB of a multipart upload in memory; the container's 768 MiB limit allows it, but several parallel uploads could exceed it. A per-gateway concurrency limit or spooling to disk would be an architect call.
