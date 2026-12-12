# Spike S7: Data API request bodies and multi-byte UTF-8 (M2-S11 Finding F1)

*Architect, 2026-12-12. Input: QA's Finding F1 in [`docs/test-plans/M2-S11.md`](../test-plans/M2-S11.md) (commit `85c0498`). Decision brief: [`docs/backlog/M2.md`](../backlog/M2.md), M2-S11, "F1 decision brief". Decision: [ADR-0013](../adr/0013-ascii-only-json-request-bodies-to-the-data-api.md). Limitation L27, upstream draft U28, question O12, decided 2026-12-12 (ARCHITECTURE §9, §10, §14.3).*

## Question
1. Is F1 an upstream defect at our pin (`v3.7.21`, CLI 3.7.1) and on upstream `dev`?
2. Which request paths does it reach: `POST /notes`, `PUT /notes/:id`, upstream's `/mcp` tools, multipart?
3. If a client sends its JSON body as pure ASCII (every non-ASCII UTF-16 code unit escaped as `\uXXXX`), does the CLI store exactly the original text, astral characters included? Does any route read the body other than through `JSON.parse`?

## Timebox
1 hour. Used: about 45 minutes. No containers, no E2E.

## Setup
- Upstream reading: the reference clone `~/joplin-web-app-work/upstream-joplin`, `release-3.7` at `e41516e66` (`v3.7.21`), and `origin/dev` fetched 2026-12-12 (`90c26416d`, 2026-12-11).
- The pinned CLI from `packages/headless/node_modules/joplin` (3.7.1, `@joplin/lib` 3.7.1), a fresh temp profile, its own port, `mcp.enabled` and the `create_note`/`update_note` tools on. Same shape as QA's M2-S11-I01.
- Scripts (small, reproducible): [`S7/escape-experiment.mjs`](S7/escape-experiment.mjs) (real CLI, about 1 minute on the Pi) and [`S7/exhaustive.mjs`](S7/exhaustive.mjs) (pure Node, 9 s).

```sh
cd ~/Joplin-Web-App
node docs/spikes/S7/escape-experiment.mjs   # starts and stops the CLI itself; removes its temp profile on exit
node docs/spikes/S7/exhaustive.mjs
```

The encoder under test is one line: `asciiJson = v => JSON.stringify(v).replace(/[\u0080-￿]/g, c => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0'))`.

## Evidence

**1. The defect is upstream, at the pin and on `dev`.**
- `upstream:packages/lib/ClipperServer.ts:263-271` at `v3.7.21`: for `POST`/`PUT` without `multipart/form-data`, `let body = ''; request.on('data', (data: Buffer | string) => { body += data; });`, then `execRequest(request, body)`. `+=` converts each `Buffer` chunk to a string on its own, so a UTF-8 sequence split across two chunks decodes as U+FFFD.
- The same code is in the CLI 3.7.1 (`@joplin/lib/ClipperServer.js:266-269`) and on `dev` at `90c26416d` (`ClipperServer.ts:268-269`, two lines lower). `git blame` on `dev` attributes the lines to the reference clone's shallow boundary (2026-10-03), so the handler is at least that old; its real age was not determined.
- The server binds `127.0.0.1` only (`ClipperServer.ts:280` at `v3.7.21`). The same `ClipperServer` serves desktop Joplin's Data API (Web Clipper, plugins' external callers, `/mcp`), so desktop is affected the same way. Read from the code, not tested on desktop.

**2. Every JSON body is consumed by `JSON.parse` and nothing else** (`v3.7.21`):
- `POST /notes`: `JSON.parse(request.body)` (`upstream:packages/lib/services/rest/routes/notes.ts:508`), then `extractNoteFromHTML` and `Note.save` on the parsed object.
- `PUT /notes/:id`: `request.bodyJson(...)` (`notes.ts:556`, which is `JSON.parse(this.body)` in `upstream:packages/lib/services/rest/Api.ts:216`) and `JSON.parse(request.body)` again for `tags` (`notes.ts:579`).
- Every other route's writes go through `bodyJson` (`Api.ts:216`); service actions `JSON.parse(request.body)` (`Api.ts:287`); `/mcp` `JSON.parse(request.body)` (`upstream:packages/lib/services/rest/routes/mcp.ts:30`).
- No route reads the raw text otherwise (`grep` for `request.body` in `services/rest`). So two bodies that `JSON.parse` to the same value are treated identically by the Data API, including the `file:` media download of `POST /notes` (ADR-0008), which acts on the parsed object.
- `multipart/form-data` (any method) goes through `multiparty` instead (`ClipperServer.ts:252-260`), which decodes field values with a `StringDecoder` (`multiparty@4.2.3`, `index.js:730-746`). It is not affected.

**3. The experiment against the pinned CLI** (Pi arm64, Node 24.17.0; two runs, 57 s for the second; the 1 MiB bodies are M2-AC21's `largeBody`, about 1 MiB of `✓`, about 1 MiB of astral and composed characters (`😀`, `𝄞`, a ZWJ family, `é` with a combining accent), and about 1 MiB with tabs, quotes, backslashes, U+2028 and U+2029):

| Path | Raw UTF-8 JSON: stored equal / sent | U+FFFD per stored body | ASCII-escaped JSON: stored equal / sent |
|---|---|---|---|
| `POST /notes`, 4 bodies × 3 repeats | 0 / 12 (each run) | 2 to 35 | **12 / 12** (each run) |
| `PUT /notes/:id`, 4 bodies × 3 repeats | 0 / 12 (each run) | 7 to 30 | **12 / 12** (each run) |
| upstream `/mcp` `tools/call create_note` (M2-AC21 body) | 0 / 1 (each run) | 14, 19 | **1 / 1** (each run) |
| upstream `/mcp` `tools/call update_note` (astral body) | 0 / 1 (each run) | 20, 20 | **1 / 1** (each run) |
| `POST /notes` as `multipart/form-data`, field `props`, raw UTF-8 | 1 / 1 | 0 | n/a |

- Comparison: `stored === original` on the string from `GET /notes/:id?fields=title,body`, plus sha256 and the U+FFFD count. The non-ASCII titles came back equal in every row.
- The raw rows reproduce F1 on `PUT` and on upstream's `/mcp` too, which QA's finding inferred but didn't measure. **Our M4 passthrough to upstream `/mcp` (ADR-0004) is affected as well, not only the REST gap tools.**
- Cost of the escaping: the JSON grows from 1.06 MB to 2.14 MB for M2-AC21's body, about ×2 for BMP text and about ×2.4 for the astral-heavy body. ASCII text doesn't grow. On loopback this costs nothing measurable.
- Side observation: a body containing U+0000 is refused by upstream (`Validation error: body cannot contain a null byte`, HTTP 500) on both paths. That is upstream validation, not part of F1.

**4. The encoding is exact for every input** (`exhaustive.mjs`):
- All 1 112 064 Unicode scalar values, each inside a string: the escaped JSON is pure ASCII, and `JSON.parse` returns the original. Bad: 0.
- Lone surrogates: `JSON.stringify` already escapes them (well-formed `JSON.stringify`), so both paths deliver them the same way. No `toWellFormed()` step is needed.
- The lexical form, escaping the non-ASCII characters of an already fully decoded JSON **text**, parses to the same value. Non-ASCII can only appear inside JSON strings (JSON whitespace and syntax are ASCII), and a non-ASCII character outside a string stays a `SyntaxError` after escaping. So a gateway can apply it to a third party's body without parsing and re-serialising it.

**5. Prior reports.** A quick web search found no upstream report of this mechanism. Re-check upstream issues before filing U28.

## Result
- **Question 1: GO (confirmed).** F1 is an upstream defect in `ClipperServer` at `v3.7.21`, in CLI 3.7.1 and on `dev`.
- **Question 2:** `POST` and `PUT` with a JSON body, on every route, including `/mcp`. Multipart is not affected.
- **Question 3: GO.** ASCII-only JSON is stored byte for byte on every path tested (52 of 52 over two runs), with the raw path as the negative control (0 of 52), and the encoding is exact for every scalar value.

## Follow-ups
- The O12 decision (ARCHITECTURE §14.3): **decided 2026-12-12**, the recommendation. [ADR-0013](../adr/0013-ascii-only-json-request-bodies-to-the-data-api.md) is Accepted.
- U28 (ARCHITECTURE §10.1): the user files it, optionally with the one-line PR.
- QA re-plans M2-S11-I01/I01b as the upstream-defect canary and adds the escaped-path tests (M2.md, M2-S11, F1 decision brief).
