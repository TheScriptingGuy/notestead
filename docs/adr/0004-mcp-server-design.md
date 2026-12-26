# ADR-0004: MCP server: our own endpoint over the REST Data API, with an allow-listed passthrough to upstream `/mcp`

## Status
**Accepted** at gate 1 (2026-10-04, tag `plan-approved-v1`), amended the same day (see Amendments), and on 2026-12-23 by R-M4 (M4 readiness against M3 as built: MCP runs in the supervisor's process and gets the rotating token per `withApi` call; one tool call is one `withApi` call; the refusal text during cycles; a `cycle` counter; `list_conflicts` for L34; the debounce rule; MCP shares the gateway's in-flight budget; a 7 MiB attachment cap; the exposure gate uses `remote_ip` as in ADR-0003 A17; M4-S1 split; O20, decided by the user as B on 2026-12-23: `https:` links allowed by default, images and embeds behind the flag). On 2026-12-23 it was amended by R-S1a (M4-S1a rulings: no tools until M4-S2; `/mcp` on when the `mcp_token` secret is present, validated and distinct from `gateway_token`; what the rate limit counts; Bearer only, the 10 MiB cap and an exact `Origin`). On 2026-12-24 it was amended by R-S1b (M4-S1b rulings: `MCP_ENABLED` turns `web`'s `/mcp` route on; `MCP_PUBLIC=true` without it exits 64; the stdio bin `notestead-mcp` and its `NOTESTEAD_DATA_API_*` variables; no start probe for stdio), and the same day by R-S2 (M4-S2 rulings: `MCP_PASSTHROUGH` documented; annotations; upstream `/mcp` set off explicitly when unused; stdio uses the REST fallback only; an injected refusal mapper; a release gate until M4-S7; the AC22 fixture's conditions; `read_image` at most 5 MiB in the fallback; the fallback's own error texts; contract sharding as M4-CI1). On 2026-12-25 it was amended by R-S6 (M4-S6 rulings: `cycle` is one-to-one with the attempt record; `lastSync.cycle`, and done means `>=`; the sync tools are not write tools; `sync_now`'s `wait` and result; the write-result item and `next_sync_eta` as the scheduler's due time; no item over stdio; `MCP_SYNC_WAIT_MAX` in whole seconds; the 30 s spacing applies to the debounce). On 2026-12-25 it was also amended by R-S7 (M4-S7 rulings: a partial `update_note` is judged on the targets it adds, computed in upstream's order, with MCP writes serialised; a half-made note is kept and the result says what exists; every URL the renderer may fetch, CSS `url()` included, is in the image/embed class; `mailto:`/`joplin://` links stay refused, as the user decided O21 on 2026-12-25; stdio reads `NOTESTEAD_ALLOW_REMOTE_LINKS`; §6: the text for a tag created but not attached, and the scan-cost bound stays in S7). The same day it was amended by R-S3 (M4-S3 rulings: the to-do tools are our own on every transport; `MCP_TIMEZONE` defaults to the process's zone, invalid values exit 64, stdio reads `NOTESTEAD_TIMEZONE`; `create_todo`'s partial-success texts; DST's compatible rule; a date without a time is refused; `set_todo_completed` refuses a plain note; a completed to-do's due date warns), and by R-S4 (M4-S4 rulings: both delete tools always carry `destructiveHint`; ties renumbered as upstream, with a partial-failure text; `delete_tag` unlinks notes first, as `Tag.untagAll`; a trashed notebook is not found in S4; no reorder across notebooks; a root shared notebook can't be moved; §7: the built-in conflicts and trash folder ids are refused by every notebook tool), and by R-S5 (M4-S5 rulings: no MCP path empties or purges the trash, correcting R-S4 §4; `mime` is a shape check; conflict copies are read and trashed by our REST code in both modes; a note restore restores its trashed ancestors only, and an orphan goes to "Restored items"; `read_image` is the only byte reader; the attachment encrypted text; encrypted revisions under L30). On 2026-12-26 it was amended by R-S8 (M4-S8 rulings: the due date is read in the Set alarm dialog; M4-S8 calls MCP on the supervisor's listener, and M5-AC10 adds one call through `web`'s `/mcp`; `Pacific/Kiritimati` is kept), and the same day by R-S9 (M4-S9 rulings: one precheck stage before `withApi` for types, NUL and unpaired surrogates, 4096-character titles, a 50-item list cap and the built-in folder ids as a parent; QA's huge-input bounds; the audit line's exact format, with `partial`, in the supervisor's log and stdio's stderr; its addendum: `create_todo.tags` items get the title-length check, and the exact argument-path and type-word spelling; addendum 2: undeclared arguments are refused or dropped before the checks, and a 4 MiB per-call limit on note text; addendum 3: audit ids from declared arguments only, and `attach_file`'s `path` check runs in step 0). Proposed in Phase A (2026-10-03). Spike S4 part C: **GO-WITH-CONDITIONS**. Upstream `/mcp` works in the headless CLI 3.7.1 once enabled through `config --import`; see `docs/spikes/S4-browser-and-mcp.md` §C.

## Context
- **Upstream's MCP (3.7, beta) is served at `POST /mcp`** on the Data API port.
  - Implementation: `upstream:packages/lib/services/rest/routes/mcp.ts`, `…/services/mcp/McpServer.ts`.
  - Protocol `2025-06-18`. It handles `initialize`, `tools/list`, `tools/call` and `ping`, one JSON-RPC message or batch per POST, with no SSE and no stdio.
  - It is gated by `mcp.enabled` plus `ai.tool.<id>.enabled`, which are **all false by default** (`upstream:packages/lib/models/settings/builtInMetadata.ts:656, 872-1004` at `cli-v3.7.1`).
  - Disabled tools still appear in `tools/list` with a "(Disabled tool)" description and fail on `tools/call` (`…/ai/tools/ToolIndex.ts`).
  - The settings carry `appTypes: [Desktop]`, but `Setting.setValue` doesn't check app type. The CLI's `config` sets them, which S4 verified at runtime.
- **Upstream tools:** `search_notes`, `read_note`, `read_image`, `list_notebooks`, `list_tags` (only tags with notes), `create_note`, `update_note` (title/body/append/prepend/replace_text, move via `notebook_id`, `todo_completed`), `delete_note` (trash), `manage_tags`, `create_notebook`, and `semantic_search_notes` (desktop only, needs ONNX).
  - Write tools call `Note.save` directly, so **they don't download media** (`…/ai/tools/global/createNote.ts`).
- **Missing upstream:**
  - alarms/`todo_due`
  - notebook rename/move/delete
  - tag rename/delete and listing tags without notes
  - ordering
  - attachments
  - revisions
  - trash restore
  - sync
- **The REST Data API covers all of these** (`upstream:readme/api/references/rest_api.md`):
  - `PUT /notes/:id {todo_due, is_todo, todo_completed, order, parent_id, deleted_time}` (only `id` and the `*_time`/encryption fields are read-only: `…/rest/utils/readonlyProperties.ts`)
  - `PUT/DELETE /folders/:id`
  - `PUT/DELETE /tags/:id`
  - `POST /resources` (multipart)
  - `GET /revisions` (raw diff objects only)
- **The npm CLI (3.7.1) predates fix #16473** ("Return 202 for MCP notification requests"). That only matters to a client that forwards notifications. We don't.
- **ADR-0008** requires that untrusted bodies never reach `POST /notes`.
- **Public distribution** (`docs/delivery/channels.md`, approved at gate 1) makes a stand-alone stdio MCP package valuable. It is published as npm `notestead-mcp` and listed in the MCP Registry as `io.github.TheScriptingGuy/notestead` *(case as the GitHub login; ADR-0006 R-M5-S7 §1)*. Such a package works against any Joplin Data API: desktop, or our headless gateway.

## Decision
1. **We own the MCP endpoint** (`packages/mcp`, built on `@modelcontextprotocol/sdk`, MIT).
   - **Transports:**
     - **Streamable HTTP**, stateless, JSON responses, hosted by the headless supervisor at `/mcp` and published through `web` when `MCP_PUBLIC=true`.
     - **stdio** (`bin`), configured with a Data API base URL plus a token, for desktop Joplin or our gateway.
   - **Auth** (ADR-0008): bearer token, `Origin` validation, rate limits, read-only mode.
2. **Upstream passthrough, behind an allow-list.**
   - At startup the supervisor enables `mcp.enabled` and the `ai.tool.<id>.enabled` settings for the allow-listed tools: `search_notes`, `read_note`, `read_image`, `list_notebooks`, `list_tags`, `create_note`, `update_note`, `delete_note`, `manage_tags`, `create_notebook`.
   - It never enables `semantic_search_notes` or the editor tools.
   - Our server calls upstream `tools/list` and re-exports exactly the allow-listed tools with upstream's names, descriptions and input schemas. Our MCP annotations are added (`readOnlyHint`, `destructiveHint`, `idempotentHint`).
   - `tools/call` is forwarded as JSON-RPC to `http://127.0.0.1:<api.port>/mcp?token=…`.
   - **Before forwarding**, string arguments that become note bodies (`create_note.body`; `update_note.body`/`append`/`prepend`/`replace_text`) pass through the **body sanitizer** (ADR-0008).
   - **Snapshot test:** `tools/list` of the allow-listed tools is snapshot-tested on every bump (`mcp-upstream` contract suite), so upstream changes are never silent. The S4 baseline snapshot: `read_note`/`update_note`/`delete_note`/`read_image` take `id`, `manage_tags` takes `note_id`, `create_notebook` takes `parent_id`, and `update_note.append` concatenates without a separator. Our descriptions document these quirks; we don't rename upstream's arguments.
   - **Notifications are never forwarded** to upstream. CLI 3.7.1 answers them with 200 and an empty body, and upstream #16473 later changed that to 202. Our server answers notifications itself.
   - **If the passthrough is unavailable** at runtime (upstream `/mcp` missing, or a tool missing), the server serves the **REST-backed equivalents** for the same names. Those are already needed for the stdio-against-desktop case, where the user may not have enabled upstream MCP.
3. **Gap tools**, implemented with the documented REST Data API only, through `packages/data-api-client`:

   | Tool | REST calls | Notes |
   |---|---|---|
   | `create_todo` {title, body?, notebook_id?, due?, tags?} | `POST /notes` (metadata only) → `PUT /notes/:id {body}` → `POST /tags/:id/notes` | `due` is ISO-8601 with an offset, or epoch ms. Without an offset it is resolved in `MCP_TIMEZONE`. The alarm fires on the user's devices after they sync. |
   | `set_todo_due` {note_id, due \| null} | `PUT /notes/:id {is_todo:1, todo_due}` | `null` clears the alarm |
   | `set_todo_completed` {note_id, completed} | `PUT /notes/:id {todo_completed: now \| 0}` | reopen is supported |
   | `rename_notebook`, `move_notebook` {notebook_id, parent_id \| null} | `PUT /folders/:id` | refuses cycles |
   | `delete_notebook` {notebook_id} | `DELETE /folders/:id` (trash) | permanent only with the flag, `destructiveHint` |
   | `list_all_tags` | `GET /tags` (paginated) | includes tags without notes |
   | `rename_tag` {tag_id, title} | `PUT /tags/:id` | |
   | `delete_tag` {tag_id} | `DELETE /tags/:id` | irreversible, so behind `MCP_ALLOW_PERMANENT_DELETE`, `destructiveHint` |
   | `reorder_note` {note_id, before_id \| after_id} | `GET` neighbours → `PUT /notes/:id {order}` | custom sort order only |
   | `attach_file` {note_id, filename, mime, content_base64, insert} | `POST /resources` multipart → `PUT /notes/:id {body+link}` | content, never a path. Size cap (default 25 MiB). |
   | `list_trash` | `GET /notes?include_deleted=1`, `GET /folders?include_deleted=1` (paginated, filter `deleted_time>0`) | |
   | `restore_from_trash` {id} | `PUT /notes/:id {deleted_time:0}` (+ parent folders if deleted) | mirrors upstream behaviour where possible. Edge cases are documented and tested. |
   | `list_note_revisions` {note_id} | `GET /revisions` (filter `item_id`) | metadata only. Restore is **deferred to upstream** (needs a REST endpoint that reconstructs a revision). |
   | `sync_now` {wait?} | supervisor `SyncStrategy.requestSync()` | coalesces with a running cycle; `wait` returns after the cycle or after at most `MCP_SYNC_WAIT_MAX` (default and maximum 90 s) with `{state:"running"}`, so a response always beats the front's 125 s timeout (ADR-0006) |
   | `sync_status` | supervisor | last result, last success, next run, queued writes |

4. **Write semantics:**
   - After any write tool, the supervisor **debounces a sync** (default 30 s), so changes reach the user's devices without waiting for the timer.
   - Every successful write tool's result over the HTTP transport includes `synced` and `next_sync_eta`, so the LLM can tell the user when the change will appear on their devices *(narrowed by R-S6 §5–§6: no item on `isError` results or over stdio; `synced` is always `false`)*.

## Alternatives considered
- **Reuse upstream as-is: point MCP clients directly at the CLI's `/mcp`.**
  - It needs the `?token=` query string and a `127.0.0.1` bind, so it is unreachable from outside the container, and the token would leak (ADR-0008).
  - No alarms, notebook/tag management, attachments or sync.
  - It is HTTP-only and stateless with no SSE. Clients that require streamable-HTTP session semantics or stdio need a bridge such as `mcp-remote`.
  - Not enough on its own. Reused through the passthrough instead.
- **REST-only (no passthrough).** Simpler: one code path and no beta dependency. But we would re-implement `search_notes`/`read_note`/`update_note` semantics that upstream maintains and improves (e.g. `replace_text`, filter syntax handling), and we'd lose free upstream improvements. Kept as the automatic fallback, not the default.
- **Existing community MCP servers** (alondmnt/joplin-mcp in Python, happyeric77/mcp-joplin in TypeScript with `todo_due` support, jordanburke/joplin-mcp-server).
  - The different language, licence or maintenance cadence doesn't fit the reuse-of-*upstream* rule. None has our guards (file:// exfiltration, permanent-delete flag, Origin checks).
  - happyeric77/mcp-joplin's tool shapes were reviewed as prior art only.
- **Contribute the gap tools upstream and wait.** That is the long-term goal (upstream-first). We can't block on it.

## Consequences
- Two implementations of some tools exist (passthrough and REST fallback). The contract suite runs both against the same expectations.
- Tool names are stable across both modes, so clients never see renames when the fallback is used.
- Upstream's `list_tags` semantics (only tags with notes) differ from `list_all_tags`. Both are documented in the tool descriptions.

## Upgrade impact
- **Upstream tool changes** surface as `mcp-upstream` snapshot diffs in bump PRs (M6-AC3).
- **If upstream adds gap tools** (e.g. `set_todo_due`), we can switch the name to the passthrough after review. The `upstream-first.md` ledger tracks this.
- **If upstream renames settings keys**, the supervisor's enablement fails loudly. Contract test `mcp-upstream-enable` (M4-AC3).

## Verification
- **S4:** upstream `/mcp` with the CLI headless (`initialize`, `tools/list`, `tools/call` for create/search/update), with the settings enabled through `config`.
- **Backlog M4:**
  - M4-AC1–AC4 (transports, auth, passthrough, snapshot)
  - M4-AC5–AC14 (gap tools)
  - M4-AC7 (sanitizer and the file:// negative test)
  - M4-AC15–AC16 (cross-surface E2E)

## Amendments (2026-10-04, gate 1)
- **`sync_now {wait:true}` is capped at 90 s** (`MCP_SYNC_WAIT_MAX`), then reports the cycle as running; clients poll `sync_status`. Reason: the Cloudflare Tunnel front answers 524 after 125 s without response headers (ADR-0006, S6). Test: M4-AC14.
- With the tunnel, the `Origin` allow-list (`MCP_ALLOWED_ORIGINS`) contains the tunnel hostname, and Cloudflare Access with a service token can optionally sit in front of `/mcp` (ADR-0006/0008). The bearer token stays mandatory.
- Package names: npm `notestead-mcp`, MCP Registry `io.github.TheScriptingGuy/notestead` *(mixed case required by the registry; ADR-0006 R-M5-S7 §1)*.

## Amendment R-M4 (2026-12-23, M4 readiness, given M3 as built)
Before QA writes M4-S1's failing tests, this checks ADR-0004, ADR-0008 and `docs/backlog/M4.md` against what M3 actually built. That is the supervisor (`packages/headless`), its `withApi` gate (`apiQueue.ts`), the token rotation (ADR-0003 A7/A8, M3-AC8), cycles (A6–A8), `/status` (A13), the gateway (A14–A18, A20) and L34 (A19). Upstream was read at `cli-v3.7.1`.

These are architect rulings. They change no CLAUDE.md rule. One default changes, and it is listed under §6 with the reason: `attach_file`'s cap drops from 25 MiB to 7 MiB, because 25 MiB never fitted ADR-0008's 10 MiB body cap. One question was for the user: **O20**, whether `https:` *links* are allowed by default (§7). The user decided B on 2026-12-23.

**1. The MCP server runs in the supervisor's process. It never holds a token, and it gets the current one per call.**
- **In process.** `packages/mcp` is a library, `createMcpServer({ dataApi, sync?, config, log })`, plus a stdio `bin`. The supervisor mounts its streamable-HTTP handler at `/mcp` on the existing `:8090` server, beside `/healthz`, `/status` and the opt-in `/api` gateway.
  - It is not a separate process or container. A second process would need the rotating `api.token` handed across a process boundary at every `server start` (a file, a pipe or an environment variable), and every one of those is a new place for the token to leak. CLAUDE.md requires that the token never leaves the container, and ADR-0008 says MCP "re-reads it from the supervisor, not from disk".
  - **Dependency direction:** `packages/headless` depends on `packages/mcp` and `packages/data-api-client`. Neither of those depends on `packages/headless`.
- **The token, per call.** `dataApi` is the strategy's `withApi(fn, options)`. `fn` receives `{ baseUrl, token }` (`ApiAccess`), valid for that call. `packages/data-api-client` takes the `ApiAccess` as a parameter of each request. It never caches a token or a URL beyond the call.
  - The `?token=` query and the passthrough's `…/mcp?token=` URL are built inside `fn` and never logged: the client's own log lines have no query, as A14 §9 requires.
- **One tool call is one `withApi` call.** Every Data API request a tool makes runs inside one `fn`:
  - `create_todo`'s `POST`, `PUT` and tag calls;
  - M4-AC22's `encryption_applied` probe;
  - the passthrough's JSON-RPC forward.
  - **Why.** The drain (ADR-0003 A7 §2) waits for calls in flight before it stops `server start`. So a tool can't be cut in half by a cycle, and the token it holds stays valid to its end.
  - **What a call sets:**
    - a tool that changes data passes `write: true`;
    - `search_notes` and the REST fallback's search pass `search: true` (M4-AC21);
    - a tool that reads an attachment's bytes passes `resource: <id>` (M4-AC12).
- **stdio mode** (`bin`) gets a fixed `ApiAccess` from its configuration: a base URL, and a token from a file or the environment. It has no queue.
  - It sends the token as `?token=`, which desktop Joplin needs until U4, and which our gateway also accepts.
  - `sync_now` and `sync_status` are **absent** from its `tools/list`, because there is no supervisor and desktop Joplin syncs on its own.
  - Against our gateway, upstream `/mcp` is not forwarded (A14 §4), so the passthrough is unavailable and the REST fallback serves those names (Decision 2). The gateway is LAN only (A15 §1), so stdio against Notestead works from the LAN.
- **Verification:** M4-AC1, plus a new unit row in M4-AC19: `data-api-client` keeps no token between calls. The same client object, called with two `ApiAccess` values, sends each call's own token. **NEG:** a client that caches the first token fails the row.

**2. Cycles: M4-AC20 matches A6 §4, A7, A8 and A13, with three clarifications.**
- **The refusal text.** A refused call (`SyncingError`, after `CYCLE_QUEUE_TIMEOUT`, or after a search or attachment hold) becomes an `isError` tool result (HTTP 200, a JSON-RPC result). Its text is the error's own text, the same string as the gateway's 503 `error`, followed by ` Nothing was changed.` For example: `Notestead is syncing with the Joplin Server; retry in 12 s. Nothing was changed.` The search hold and the attachment hold use their own first part (`apiQueue.ts`). M4-AC20, M4-AC21 and M4-AC12 all point here.
  - A `ShuttingDownError` gives `Notestead is shutting down. Nothing was changed.`
  - Any other error from the gate gives a fixed `Internal error`, as the gateway does. Upstream's or the CLI's error text is never relayed to an MCP client unless a tool's ruling says so.
- **`tools/list` before the first capture.** A6 §4 serves upstream's list as captured at the last successful `server start`. Until the first capture, `tools/list` serves the REST fallback's descriptors for the allow-listed names, so it answers at once even while the state is `starting`.
  - The capture is a `withApi` call that the strategy's "serving" hook triggers. It is not a request-time fetch.
  - A capture that fails keeps the previous list.
- **`sync_status` and `sync_now` need a cycle number.** M4-AC14 talks about "cycle N" and "the counter increments by 1", and `/status` (A13) has no such counter. The strategy gains a monotonic `cycle`, the number of the last cycle started since the supervisor started, beginning at 0. It is added to `/status` (an additive key, still internal per O18) and to `sync_status`.
  - `sync_now` returns the number of the cycle it ran or joined.
  - `sync_status` returns `/status`'s fields, `cycle` included, with the same names and values.

**3. L34: MCP reports the headless service's conflict copies with a new read-only tool, `list_conflicts`, in M4-S5 (M4-AC23).** This is decided here, not by the user: it adds one read-only gap tool in ADR-0004's style, and no default or guard changes.
- **What it does.** It pages `GET /notes?include_conflicts=1&fields=id,title,is_conflict,conflict_original_id,updated_time,parent_id` and returns the items with `is_conflict = 1`. It doesn't return their bodies, and it is paginated with a `limit`. `read_note` on a conflict copy's id reads it, and `delete_note` moves it to the trash, as upstream does.
- **Why a tool and not a `sync_status` field.** Counting conflicts means paging every note, which is too slow for a status call made often. A tool makes that cost explicit. It also lets an AI client tell the user, after a lost edit, where the losing text is.
- **What it doesn't do.** It doesn't detect which conflict a particular `sync_now` created. That would mean parsing the CLI's sync output, which is internal (ADR-0003 rejected signals).
- **L34** is reworded to name the tool.

**4. The open M3-S2 minor (`apiQueue.ts`, "a failed write still arms the write debounce"): kept as built, and stated as the rule.**
- **The rule.** A `write` call arms the debounce when its `fn` has **run**, whatever its outcome. A call that never ran never arms it: refused after `CYCLE_QUEUE_TIMEOUT`, refused by a hold, or refused at shutdown. That is how `ApiGate.run` already behaves, because `onWrite` is called in its `finally` only.
- **Why.** A call that ran may have changed data even when it reports failure: `create_todo`'s `POST` succeeded and its `PUT` failed, a 500 after a partial save, or a client gone mid-forward. An extra cycle costs one outage of a few seconds, and the debounce coalesces several. A missed cycle leaves a change unsynced until the timer.
- **For MCP:** checks that refuse before `withApi` arm nothing. Those are schema validation, the sanitizer (M4-AC7), `MCP_READ_ONLY`, the rate limit and the permanent-delete flag. M4-AC22's refusal runs inside a write `fn`, so it does arm the debounce. That is accepted: it is one harmless extra cycle, and keeping one `fn` per tool (§1) matters more.
- **Verification:** a unit row in M4-S1a: a write tool refused by the sanitizer leaves the debounce unarmed. **Control:** the same tool with a safe body arms it.

**5. Where the C1-R6 harness gap lands: M4-S1a, as QA's harness prerequisite.**
- **The gap.** The test harness registers a Data API token with the log scrubber only at teardown. A token rotated mid-test (every cycle, M3-AC8) can therefore reach a saved log unredacted.
- **The fix.** Before the RED commit of M4-S1a, QA's harness registers every Data API token the moment a test reads it. The M1-S7 fix already does this for restarts the harness causes; this extends it to cycles. The existing leak scan proves it.
- It is a harness item, not an acceptance criterion. M4.md names it under M4-S1a as **M4-H1**.

**6. Which path MCP's writes take, and where the guards sit.**
- **MCP never goes through the gateway.** It is in process and calls the CLI on `127.0.0.1:8091` inside `withApi` (§1).
  - The gateway's `file:` guard (A14 §7, A16), its caps and its LAN-only rule (A15 §1, A17) don't apply to MCP.
  - MCP has its own guards, and they sit earlier: M4-AC8 makes `POST /notes` with `body`, `body_html`, `image_data_url` or `base_url` impossible from the client, so upstream's download path can't be reached from MCP at all.
  - Upstream's `create_note` and `update_note` use `Note.save`, which never downloads (S4). The `file:`/`http(s):` download risk the gateway guards against therefore doesn't exist on the MCP path.
- **The sanitizer (M4-S7) guards rendering, not downloading.**
  - Its job is to stop text written by an AI from making the user's apps load something when they render the note: a `file:` or remote image or embed, which can act as a tracking or exfiltration beacon, or a `javascript:` target.
  - Its parser must not be the weak spot that A16 found in the gateway. Before it extracts targets, it normalises the text with the A16 §2 normaliser, imported from one shared module and not copied. It then checks every target it finds, in Markdown (inline, reference-style, autolinks) and in HTML (`img`, `a`, `source`, `embed`, `iframe`, `object`, `video`, `audio`, `link`, and `srcset`).
  - M4-AC7's rows gain A16's three classes (backslash escapes, whitespace and invisible characters inside the scheme, double HTML encoding) as rows that must be refused.
- **ASCII bodies (M4-AC19).** Every JSON body MCP sends goes through `toAsciiJson` in `data-api-client`. The gateway's `escapeJsonBody` (A14 §6) is a different job: it re-escapes raw bytes it received, and doesn't encode objects. It stays in `packages/headless`. M4-AC19's "single path" check covers `packages/mcp` and `packages/data-api-client`.
- **Memory: MCP shares the gateway's in-flight budget.** The supervisor creates **one** `createInFlightBudget(gatewayInFlightBudgetBytes)` and passes it to both the gateway and MCP (A18 §5's seam, now one per supervisor instead of one per `createGateway`).
  - An MCP request reserves 4 × its `Content-Length`, or 4 × 10 MiB when chunked, after authentication and before its body is read.
  - When the budget is short, MCP answers HTTP 503 with `Retry-After: 5`. This is not a tool result: the body hasn't been read, so there is no JSON-RPC id to answer.
  - The release is A18 §4's rule.
- **The attachment cap is 7 MiB (`MCP_MAX_ATTACHMENT_BYTES`, default and maximum 7 340 032 decoded bytes),** instead of the table's 25 MiB. Base64 turns 7 MiB into about 9.3 MiB, which fits ADR-0008's 10 MiB request cap with room for the JSON-RPC envelope. 25 MiB never fitted. Larger files go through the user's apps, or through the LAN gateway (100 MiB). This is stated in L35.
- **Exposure (M4-AC18) uses A15 §1's definition and A17's mechanism.**
  - "Through the tunnel" means front-proxied: the TCP peer is in `TRUSTED_PROXIES`, judged by Caddy's `remote_ip` and never by a header.
  - With `MCP_PUBLIC=false`, a front-proxied `/mcp` request never enters the `/mcp` route (`not remote_ip {$TRUSTED_PROXIES}` in its matcher). It gets the static handler's 404, the same in every header except `Date` as with MCP routed off.
  - A peer that is not front-proxied reaches `/mcp`: that is the host with the default `127.0.0.1:8080` publish, or the LAN when the operator publishes on the LAN, as with the gateway.
  - `MCP_PUBLIC=true` removes that matcher condition.
  - `web`'s `/mcp` route sets `Cache-Control: no-store, no-transform`, strips `Cookie` and the Cloudflare Access headers as the gateway's route does, and has no response-header timeout of 90 s or less (A6 §4).
- **O17 (M4-AC22)** is unchanged. Its probe runs inside the tool's one `fn` (§1).

**7. O20, whether `https:` links are allowed by default. Decided by the user on 2026-12-23: B.** Ordinary `https:` links are allowed by default. Remote images and embeds stay behind `MCP_ALLOW_REMOTE_LINKS=true`, and `http:` stays refused. M4-AC7 has the must-accept link rows, and the still-refused `https:` image and embed rows as its negative control. The rule from gate 1 (ADR-0008, M4-AC7) refuses `https:` in Markdown and HTML *links* as well as in images, unless `MCP_ALLOW_REMOTE_LINKS=true`.
- **The cost.** An AI client can't save a note that cites its source ("from https://…") without the flag. That is a common use.
- **The difference in risk.**
  - A link is fetched only when the user clicks it. Its risk is a misleading link, the same as any text the AI writes.
  - An image or embed is fetched when the note is rendered, with no click. That makes it a beacon that can carry note content to a third party in its URL.
- **Options:**
  - **A:** keep gate 1 (links and images refused by default);
  - **B:** allow `https:` links by default, and keep `https:` images and embeds behind `MCP_ALLOW_REMOTE_LINKS`;
  - **C:** allow both by default.
- **Recommendation: B.**
- Recorded as O20 in ARCHITECTURE §14.3 (decided).

**8. Story order, sizes and dependencies (M4.md updated).**
- **M4-S1 splits.** As written it was L: two new packages, the in-process mount, auth, rate limits, the `web` route, the exposure gate, stdio and ASCII bodies. The split:
  - **M4-S1a (M):** `packages/data-api-client` and `packages/mcp`, the in-process mount at `:8090/mcp`, auth, Origin, rate limit, read-only mode, the shared budget, M4-H1.
    - Criteria: M4-AC1's HTTP part, M4-AC2 and M4-AC19.
    - Contract tests reach `headless:8090/mcp` on the backend network.
  - **M4-S1b (S):** `web`'s `/mcp` route and the exposure gate (M4-AC18), and the stdio `bin` (M4-AC1's stdio part).
- **M4-S6 moves before M4-S7, and depends on M4-S2.** M4-AC20 needs passthrough tools to call, and its NEG uses M4-AC4's fallback setup. Every later write tool reports `synced` and `next_sync_eta`, which M4-S6 defines.
- **The new order:** S1a → S1b → S2 → S6 → S7 → S3 → S4 → S5 → S8 → S9. The walking skeleton (an MCP client reading a note through `web`) runs after S1b plus S2's first tool.
- **M4-S9** depends on S1a to S7, S6 included.
- **No size changes otherwise.** S5 gains M4-AC23 and stays M.

**Alternatives considered.**
- **Reuse upstream as-is (MCP clients call the CLI's `/mcp` directly).** Rejected at gate 1. M3 adds a reason: the token rotates at every cycle.
- **MCP as a separate process or container** fed the token by file, pipe or environment. Rejected (§1).
- **MCP through the gateway.** Rejected. It would put MCP behind the LAN-only rule, give it the gateway's guard instead of its own stricter ones, and forward `/mcp`, which A14 §4 forbids.
- **Report conflicts in `sync_status`.** Rejected (§3).
- **Arm the debounce only on success.** Rejected (§4).
- **Raise MCP's body cap to carry 25 MiB attachments.** Rejected. A 34 MiB JSON-RPC body held in memory four times over would take most of the shared budget for one call.

**Consequences.**
- M4.md: S1 splits into S1a/S1b, M4-H1 is added, M4-AC1, M4-AC2, M4-AC7, M4-AC12, M4-AC14, M4-AC18, M4-AC19, M4-AC20 and M4-AC21 are amended, M4-AC23 is new, and the order changes.
- ADR-0008's MCP section records the in-process rule, the shared budget, the 7 MiB attachment cap and the front-proxied definition.
- ARCHITECTURE: L34 is reworded, L35 is new, and O20 is decided (B, 2026-12-23).
- ADR-0003 gains nothing new: §2's `cycle` counter is additive, and §4 restates `apiQueue.ts`.

**Upgrade impact.** Unchanged from ADR-0004: `mcp-upstream` snapshots, plus M4-AC23's use of `include_conflicts`, which is documented in `rest_api.md`.

**Verification:** the amended and new criteria in `docs/backlog/M4.md`.

## Amendment R-S1a (2026-12-23, M4-S1a rulings)
This rules on Q1–Q4 in `docs/test-plans/M4-S1a.md`. All four confirm QA's defaults, which are already in the tests. §2, §3 and §4 add start-time validation and two precisions, and QA adds rows for them. These are architect rulings. No default changes, and none of the four questions is the user's.

**1. Q1: no tools in S1a. Confirmed.**
- R-M4 §8 puts the passthrough and the REST fallback in M4-S2, so the image's registry is empty in S1a.
- S1a proves the read-only rule and the writes limit at the library level, with an injected registry of one read tool and one write tool.
- **Moved to M4-S2,** the first story with real tools:
  - the contract rows for `MCP_READ_ONLY`;
  - the contract row for the writes limit;
  - M4-AC19's `create_note` half.
- M4-AC19's client half (`POST` metadata plus `PUT` body) stays in S1a.
- M4.md marks these.
- **Why not ship a tool early:** a placeholder tool would be product surface written only to be removed, and the unit rows prove the same rules.

**2. Q2: the presence of the `mcp_token` secret turns `/mcp` on. Confirmed, with three additions.**
- **Why:** MCP is opt-in for the product (ADR-0008), and requiring the token is the one rule that can't be configured away. A separate on/off flag would be a second setting to keep in step with the secret, and "on without a token" must never be possible.
- **Additions (QA adds a row for each):**
  - **One start line in both states.** For example `MCP endpoint on /mcp` or `MCP endpoint off (no mcp_token secret)`. A secret that was mounted wrong shows in the log instead of only as a silent 404.
  - **A present but invalid secret gives exit 64.** It must match A14 §3's rule `^[A-Za-z0-9._~-]{32,512}$`, after one trailing newline is stripped. The line names `mcp_token` and the rule, never the value.
  - **An `mcp_token` equal to the `gateway_token` gives exit 64.** ADR-0008 requires separate credentials. Revoking one must not revoke the other, and a token leaked from LAN scripts must not open `/mcp` from the tunnel.

**3. Q3: what the rate limit counts, and the names. Confirmed, with three precisions.**
- **Names:** `MCP_RATE_LIMIT_CALLS` (default 60) and `MCP_RATE_LIMIT_WRITES` (default 10).
- **Accepted values:** whole numbers from 1 to 10000, written as plain digits. Anything else (empty, `0`, `1e3`, a sign, spaces) is refused at start: exit 64, with one line naming the variable and the range, as for the other settings (A14 §2).
- **What counts:** every authenticated `tools/call` that passes the limit, for a known or an unknown tool. Counting unknown tools stops a client from probing names for free.
  - A refused call (429) is not counted, so a client that retries too fast is back in step one window after it stops.
  - Requests refused before the limit (401, 403, 413, the budget's 503) are not counted.
  - `initialize`, `tools/list`, `ping` and notifications are not counted.
  - In a JSON-RPC batch, each `tools/call` counts.
- **The window:** a sliding minute, with `Retry-After` in whole seconds from 1 to 60, as in QA's I4.

**4. Q4: I2, I3 and I6. Confirmed, with two precisions.**
- **I3, Bearer only.**
  - A token only in `?token=` gets 401. When a valid Bearer is present, a `token` parameter in the query is ignored, not refused.
  - MCP's own log line for a request never includes the query (A14 §9; `web` already drops it for `/mcp`).
- **I6, the 10 MiB cap.**
  - A `Content-Length` above 10 485 760 gets 413 before any of the body is read, with `Connection: close`.
  - A chunked body gets 413 as soon as it passes the cap, as the gateway's does (A14 §6).
  - Nothing is reserved for a request refused by `Content-Length`. A chunked request's reservation, made after authentication, is released (A18 §4).
- **I2, the exact `Origin` match.**
  - The header must equal one of the configured origins exactly (scheme, host and port).
  - Each `MCP_ALLOWED_ORIGINS` entry is validated at start. It must be an origin as WHATWG `URL` serialises it: lowercase, no default port, no path, no trailing `/`. Anything else gives exit 64 naming the entry's position, so an operator's `https://Host/` fails at start instead of refusing every request.
  - `Origin: null` is refused with 403.

**Alternatives considered.**
- **Reuse upstream as-is.** Not applicable: these are rules for our own endpoint (ADR-0004 Decision 1).
- **Q2, an explicit `MCP=true` flag beside the secret.** Rejected (§2).
- **Q3, count only known tools.** Rejected (§3).
- **Q3, count refused (429) calls.** Rejected: it locks out a client that retries too fast for as long as it keeps retrying.
- **Q4, refuse any request that carries `?token=`, even next to a valid Bearer.** Rejected: it adds a refusal reason that gives no extra protection, because the query is never logged or used.

**Consequences.** M4.md marks the moved rows and records §2–§4 under M4-AC2. QA adds these rows:
- the start line in both states;
- exit 64 for an invalid `mcp_token`, and for one equal to the `gateway_token`;
- exit 64 for invalid rate-limit values (`0`, `10001`, `1e3`, empty);
- a 429'd call not counted;
- a valid Bearer with `?token=` accepted;
- a chunked body over 10 MiB getting 413;
- exit 64 for an invalid `MCP_ALLOWED_ORIGINS` entry (`https://Host/`, a path).

No existing row changes.

**Verification:** QA's rows in `docs/test-plans/M4-S1a.md`.

## Amendment R-S1b (2026-12-24, M4-S1b rulings)
This rules on Q1, Q2, Q3 and Q5 in `docs/test-plans/M4-S1b.md`. Q4 was answered by QA's evidence and needs no ruling. These are architect rulings. No product default changes and none of the questions is the user's. Q1 and Q5 confirm QA's defaults. Q2 confirms them with stricter validation. Q3 changes QA's default.

**1. Q1: `MCP_ENABLED` in `web`, off by default, with `DATA_API_GATEWAY`'s values (A14 §2). Confirmed.**
- **Why `web` needs its own switch.** A `/mcp` route that was always on would send `/mcp` to `headless:8090` even in a deployment without `headless` or without the `mcp_token` secret. The answer would then be a 502, or the supervisor's JSON 404 instead of the static one, and either tells a scanner something exists.
- **The pattern is the gateway's.** `MCP_ENABLED` in `web` and the `mcp_token` secret in `headless` (R-S1a §2) are two settings that must agree. A `web` with the route on in front of a `headless` without the secret answers the supervisor's 404: a configuration mismatch, not a leak.
  - The M5-S4 deploy guide sets both from one `.env` value, as for the gateway.
- **"`/mcp` with the route off"** in M4-AC18 is the static handler's answer with `MCP_ENABLED` off. Q4's evidence shows it is a 404 for every case QA tried.

**2. Q2: the stdio bin and its configuration. Confirmed, with stricter validation.**
- **Bin:** `notestead-mcp` (the npm package's name, ADR-0004 Amendments).
- **Variables:**
  - `NOTESTEAD_DATA_API_URL`: an absolute `http:` or `https:` URL with no query, fragment or user info. A trailing `/` is allowed and removed.
  - Exactly one of `NOTESTEAD_DATA_API_TOKEN` or `NOTESTEAD_DATA_API_TOKEN_FILE`.
- **Refusal at start:** exit **64** (the configuration code used everywhere else), before stdin is read, with one stderr line naming the variable and the rule, never the value. That applies to:
  - a missing URL or token;
  - a URL that breaks the rule;
  - both token variables set at once (which one would win is ambiguous);
  - an empty or unreadable token file;
  - a token, after the strip below, that is empty or contains whitespace or control characters.
- **Change from QA's default:** a token file has **one** trailing `\n` or `\r\n` stripped, as for the supervisor's secrets (A14 §3). QA's default trimmed all trailing whitespace. The rest of the file is used exactly, so a file with stray spaces is refused rather than silently fixed.
- **The MCP Registry `server.json`** (channels.md §3.4, owned by the ci-cd-specialist) must use the same names:
  - the URL as a required environment variable;
  - the token as a secret environment variable (`isSecret: true`);
  - the file variant documented in the README.

  QA's static check could compare `server.json` with these names when that file exists (M5). It is not an S1b row.

**3. Q3: `MCP_PUBLIC=true` with the route off is refused at start. This changes QA's default.**
- **The rule.** In `web`, `MCP_PUBLIC=true` while `MCP_ENABLED` is not `true` gives exit **64** before Caddy starts, with one line: `MCP_PUBLIC=true needs MCP_ENABLED=true`.
- **Why.** An operator who sets `MCP_PUBLIC=true` expects MCP to be reachable through the tunnel. Silently ignoring it leaves them debugging a 404.
- **Precedent.** `web` already refuses `CLIENT_IP_HEADER` without `TRUSTED_PROXIES` (`notestead-web-entrypoint.sh`), which is the same class of contradictory pair.
- `MCP_PUBLIC` keeps the same single-variable values as `MCP_ENABLED`.
- **QA's change:**
  - add an entrypoint row: `MCP_PUBLIC=true` with `MCP_ENABLED` unset, and with `false`, each exits 64 with that line, and Caddy never starts;
  - **Control:** `MCP_PUBLIC=true` with `MCP_ENABLED=true` starts.
  - Any fixture that sets `MCP_PUBLIC=true` on a `web` with the route off must change.

**4. Q5: no probe at start for stdio. Confirmed, with the reason and a criterion for M4-S2.**
- **Why not fail fast.** MCP clients (Claude Desktop, Claude Code) start their stdio servers when they themselves start, often before desktop Joplin is running. A bin that exits when the Data API isn't up yet is marked broken by the client and isn't restarted. A server that starts and reports a clear tool error is the better contract.
- **M4-S2 criterion:** a stdio tool call against an unreachable URL, or with a token the Data API refuses (403), returns an `isError` tool result whose text names the cause and the variable to check. For example `cannot reach the Joplin Data API at <URL>; is Joplin running with the Web Clipper service on?`, or `the Joplin Data API refused the token; check NOTESTEAD_DATA_API_TOKEN`. The text never includes the token. M4.md adds this under M4-S2.

**Alternatives considered.**
- **Reuse upstream as-is.** Not applicable: these are switches and configuration for our own route and bin.
- **Q1: a route that is always on.** Rejected (§1).
- **Q3: accept it and ignore it (QA's default).** Rejected (§3).
- **Q5: a start probe that only warns.** Rejected for now. It adds a request at every client start for a message nobody sees, because stdio's stderr is usually hidden. The tool error reaches the user through the AI client.

**Consequences.**
- QA adds:
  - the `MCP_PUBLIC`/`MCP_ENABLED` rows (§3);
  - stdio rows for both token variables set, a URL with a query, a token file with a trailing space, and a CRLF-terminated token file (§2), each with exit 64 and no token in stderr, except the CRLF file, which works.
- S2's note on stdio errors is in M4.md.

**Verification:** QA's rows in `docs/test-plans/M4-S1b.md`.

**R-S1b §5 (added 2026-12-24, an implementation finding).**
- **What happened.** `web`'s `/mcp` route, like the gateway's, was cut off at 60 s by Caddy 2.11's default `read_body_idle`, while it waited for a call queued behind a cycle. `ac18-slow` caught it, and `683d086` sets `read_body_idle 150s`.
- **The rule** is ADR-0003 A21: every proxy timeout that can expire while a request waits must be at least the largest `CYCLE_QUEUE_TIMEOUT` plus 30 s, and it is re-checked at every Caddy or Joplin pin bump. R-M4 §6's "no response-header timeout of 90 s or less" is read as that wider rule.


**R-S1b §6 (added 2026-12-24, QA finding F1): `NOTESTEAD_DATA_API_URL` may carry a path prefix, so stdio can reach the gateway through `web`.**
- **The ruling.** The stricter rule as built ("`scheme://host[:port]` without a path") is withdrawn. It contradicts R-M4 §1, which supports stdio against our gateway from the LAN, and `http://<web>:8080/api` is exactly that address. §2's rule stands as written: no query, no fragment, no user info. In addition:
  - **The path prefix `P`.** One trailing `/` is removed, so `…/api/` and `…/api` are the same. `P` is then either empty or one or more segments `/<seg>`, where each `<seg>` matches `[A-Za-z0-9._~-]+` and is neither `.` nor `..`. There is no percent-encoding, no empty segment (`//`) and no `\`. Anything else gives exit 64, with one line naming the variable and this rule.
  - **Joining.** A request to route path `/notes` goes to `<origin><P>/notes`, built as text. It is never resolved with `new URL(relative, base)`, which would drop or rewrite `P`. The query, the `token` last, is appended as now.
  - **The prefix can't be escaped.** `data-api-client` already refuses a route path that is not one `/` followed by safe characters. It now also refuses any path with a `.` or `..` segment, in any spelling, `%2e` included. After building the URL, it checks that the URL's pathname starts with `<P>/`, and refuses otherwise.
    - **Why.** WHATWG `URL` resolves dot segments, so `/api` + `/../mcp` would become `web`'s `/mcp`, a different service with a different token.
    - This is the same reasoning as A14 §4, which forbids normalising before the check.
  - The in-container client (`baseUrl` `http://127.0.0.1:8091`, no path) is unaffected.
- **Security against the gateway.**
  - **The token** in `NOTESTEAD_DATA_API_TOKEN` is then the `gateway_token`, never the CLI's `api.token`, which never leaves the container (A14 §3). The README says which token goes with which URL: desktop Joplin's Web Clipper token for desktop, and the gateway token for Notestead.
  - **It travels as `?token=`,** which the gateway accepts (A14 §3) and which `web` and the supervisor strip from their logs (A14 §9). On a plain-`http` LAN, the token and the note content travel unencrypted, as for any gateway client. L31 already states that; the README repeats it next to the example.
  - **The gateway's guards stay in front.**
    - Its route allow-list has no `/mcp` (A14 §4), so the upstream passthrough is unavailable and the REST fallback serves those tool names (Decision 2, R-M4 §1).
    - No MCP tool needs `auth`, `master_keys` or `services`.
    - Its `file:` guard (A16) never fires for MCP, because `data-api-client` never sends body fields with `POST /notes` (M4-AC8).
    - Its caps (10 MiB, 100 MiB) are above MCP's (10 MiB requests, 7 MiB attachments).
    - Its in-flight budget (A15 §4) can answer 503 `Retry-After: 5`. The REST fallback maps that to the same `isError` refusal text as a cycle's (R-M4 §2): the gateway's own `error` text, then ` Nothing was changed.`
  - **The LAN-only rule (A15 §1, A17)** means that a stdio client pointed at the tunnel hostname gets 404 for every request. In M4-S2, that surfaces as §4's "cannot reach" tool error.
- **What changes in code and tests.**
  - **`packages/mcp/src/stdioConfig.ts`** (`parseDataApiUrl`): accept and normalise `P` as above, and return `<origin><P>`, not `url.origin`.
  - **`packages/data-api-client/src/index.ts`** (`buildUrl`): join `<origin><P>` + path as text; refuse `.`/`..` segments in any spelling; check the prefix after building.
  - **QA, unit rows:**
    - `http://h:8080/api` and `http://h:8080/api/` give the same base, and a call to `/notes` requests `http://h:8080/api/notes?…&token=…`.
    - A base without a path is unchanged.
    - `…/api/../x`, `…/a%2Fb`, `…//api`, `…/./api` and `…/api\x` are refused with exit 64.
    - **NEG:** a route path `/../mcp` or `/%2e%2e/mcp` on a `/api` base is refused by the client, and no request is sent.
  - **QA, contract row (M4-S2, where tools exist):** stdio with `NOTESTEAD_DATA_API_URL=http://web:8080/api` and the gateway token, from a LAN peer, `web` with `DATA_API_GATEWAY=true`. `tools/list` serves the REST fallback's names, and a read tool returns the same data as a direct call. **Control:** the same from the tunnel stand-in (a peer in `TRUSTED_PROXIES`) gets the "cannot reach" error.
  - **S1b can show the path half** with its existing stdio rows against a CLI `server start` (no prefix), plus the unit rows.
- **Alternatives considered.**
  - **Keep the stricter rule and drop stdio against the gateway.** Rejected. It removes the supported way for a laptop's MCP client to use Notestead over the LAN, which R-M4 §1 promised.
  - **Resolve with `new URL(path, base)` and check the origin only.** Rejected: it lets dot segments leave the prefix.

## Amendment R-S2 (2026-12-24, M4-S2 rulings)
This rules on Q1–Q9 in `docs/test-plans/M4-S2.md` and on the contract layer's CI budget. Upstream was read at `cli-v3.7.1`. These are architect rulings. One operator setting becomes documented (§1), and one cap is new (§8, `read_image` in the fallback). No CLAUDE.md rule changes, and none of the questions is the user's. §6 is recorded so the user can see it.

**1. Q1: `MCP_PASSTHROUGH` is a documented operator setting. QA's default is confirmed.**
- **Values:** unset, empty or `true` means the passthrough; `false` means the REST fallback only; anything else gives exit 64 naming the variable (A14 §2's style).
- **Why document it.** Upstream's `/mcp` is beta (ADR-0004 Context). If a pin's `/mcp` misbehaves, the operator can switch to the fallback, which serves the same names and passes the same functional rows (M4-AC4), without waiting for our release.
- **`MCP_PASSTHROUGH=false` is also what M4-AC4 calls "`mcp.enabled` forced false".** The README documents it beside `MCP_READ_ONLY`.

**2. Q2: the annotation table. QA's default is confirmed, with `openWorldHint` added.**
- **Read tools** (`search_notes`, `read_note`, `read_image`, `list_notebooks`, `list_tags`): `readOnlyHint: true`, `idempotentHint: true`.
- **`update_note`: `destructiveHint: true`.** Its `body` argument replaces the whole body, and the only way back is a revision, which MCP can't restore (ADR-0004 table). It is not idempotent, because `append` and `prepend` add again.
- **`delete_note`: `destructiveHint: false`, `idempotentHint: true`.** It moves the note to the trash, which is recoverable (`restore_from_trash`, M4-S5), and trashing twice leaves the same state. This follows CLAUDE.md: `destructiveHint` marks permanent deletion. If a later story adds a permanent mode behind `MCP_ALLOW_PERMANENT_DELETE`, that tool carries `destructiveHint: true`.
- **`manage_tags`:** idempotent, because adding or removing the same tag twice gives the same state. Not destructive.
- **`create_note`, `create_notebook`:** neither idempotent nor destructive.
- **Every tool:** `openWorldHint: false`. The tools act only on the user's own notes.
- `tests/support/m4s2Tools.ts` stays the single source for the tests. The product's table lives in `packages/mcp`, and a unit row compares the two.

**3. Q3: when nothing uses upstream's `/mcp`, the supervisor sets it off explicitly. QA's default is confirmed.**
- With no `mcp_token`, or with `MCP_PASSTHROUGH=false`, every `config --import` sets `mcp.enabled: false` and every allow-listed `ai.tool.<id>.enabled: false`.
- **Why explicit.** These settings persist in the profile (M3-AC16 showed planted `ai.tool.*` values surviving 20 cycles). A profile that had the passthrough on would otherwise keep upstream's `/mcp` open after the operator turned it off. A closed endpoint is the least privilege, even inside the container.
- The never-served tools are set `false` in every mode, so a profile planted with them `true` is corrected. *(Corrected 2026-12-24 by §11: at the pin this means `semantic_search_notes` only. The editor tools have no CLI setting.)*
- **QA's change:** `se02` also plants `ai.tool.semantic_search_notes.enabled: true` and expects `false` after the start.

**4. Q4: stdio uses the REST fallback only. QA's lean is confirmed.**
- **Why.**
  - Desktop Joplin's `/mcp` exists only if the user enabled it in desktop's settings, and its tool set follows the desktop version, not our pin. Our snapshot (M4-AC4) can't vouch for it.
  - Against our gateway, `/mcp` is never forwarded (A14 §4).
  - stdio has no capture hook.
  - The fallback is deterministic and is tested against the same functional rows.
- The stdio server's `tools/list` is the fallback's descriptors with §2's annotations.
- `sx01` stays neutral. A unit row checks that stdio never sends a request to `/mcp`.

**5. Q5: the supervisor injects a refusal mapper. No duck typing.**
- **The seam.** `createMcpServer` takes `describeRefusal?: (error: unknown) => string | undefined`.
  - It returns the refusal's first part (R-M4 §2), for example `Notestead is syncing with the Joplin Server; retry in 12 s` or `Notestead is shutting down`, or `undefined` for anything else.
  - `mcp` appends ` Nothing was changed.` and returns the `isError` result. `undefined` gives the fixed `Internal error`.
- **The supervisor's mapper** recognises `SyncingError` and `ShuttingDownError` by class (`instanceof`, in `packages/headless`).
- **stdio's mapper** recognises the `data-api-client` error for an HTTP 503 with a JSON `error` string, which is the gateway's budget and syncing answers (R-S1b §6). It uses that string. Any other status gives `undefined`.
- **Why not duck typing.** A shape test (`status === 503 && body.error`) would also match an unrelated error that happens to share the shape, such as a CLI 503 relayed by mistake. The dependency direction (`headless` → `mcp`) already lets the supervisor own the mapping without `mcp` importing anything of `headless`.
- **Rows:**
  - a `headless` unit row: the supervisor's mapper gives R-M4 §2's texts for both classes and `undefined` for a plain `Error`;
  - an `mcp` unit row: an injected mapper's text plus the suffix is the tool result, and with no mapper the result is `Internal error`.

**6. Q6: `create_note` and `update_note` may land on `main` before M4-S7. Accepted, with a release gate.**
- **The CLAUDE.md rule holds on both paths:** no MCP write reaches `POST /notes` with a body.
  - The passthrough uses upstream's `Note.save` (S4: no download).
  - The fallback sends metadata in `POST /notes` and the body in `PUT /notes/:id`, which never downloads.
  - `fb01` enforces it.
  - So the exfiltration path that the rule exists for is closed from S2 on.
- **What is missing until S7:** the rendering guard (R-M4 §6). A body with a remote image or a `file:` link is stored as given, and the user's apps could load it when they render the note.
- **The gate:**
  - no release, image publish or deployment of an MCP-enabled build may happen between S2's merge and S7's;
  - the S2 README lists the write tools as "body text is not yet checked (M4-S7)";
  - M4's order already puts S7 two stories after S2.
- **Not the user's decision:** no rule is relaxed and nothing reaches the user. If the orchestrator ever wants to release from that window, that is the user's decision.

**7. Q7: the AC22 fixture may use upstream's `updateMasterPassword` through the installed CLI package. Accepted as a test fixture, with three conditions.**
- **Why it is acceptable.**
  - It runs upstream's code as published in the pinned npm `joplin` package. Nothing is copied into this repository, so the golden rule holds.
  - "Published interfaces only" binds the product, not a test's way of producing upstream state.
  - The E2E alternative is fully public but much heavier, and needs the web app in a contract row.
- **The conditions:**
  1. **Isolated:** one fixture module under `tests/fixtures/`, the only place that names `app.js` or `@joplin/lib/services/e2ee/utils`.
  2. **Self-checking:** before it acts, the fixture asserts that the modules and the function exist. Afterwards it asserts the effect as data. *(Corrected 2026-12-24 by §11: the key id does not change; see §11 for the check.)* A failure says `upstream internals moved; see ADR-0004 R-S2 §7`, so a pin bump fails loudly, not as a misleading AC22 failure.
  3. **On the bump checklist:** QA re-runs the AC22 contract at every CLI bump. If the internals moved, the fixture is updated, or replaced by the web UI's "Change master password" path in an E2E row.

**8. Q8: `read_image` in the fallback returns the original image, up to 5 MiB, without resizing.**
- **Accepted:** the original bytes when the resource's `mime` is `image/png`, `image/jpeg`, `image/gif` or `image/webp`.
- **New cap:** at most 5 MiB (5 242 880 bytes), which is the image size common MCP clients and model APIs accept.
- **Refusals,** each an `isError` result that reads no bytes:
  - a larger image: `This image is <N> bytes; the REST fallback can't resize images and returns at most 5 MiB. Open it in Joplin, or use the passthrough.`;
  - a resource that isn't one of those image types: `Resource <id> is not an image`.
- **The `resolution` argument** is accepted and ignored, with no error. Its description in the fallback says so.
- **Why no resizing:** it would need an image library with native or WebAssembly parts in `packages/mcp`, for the fallback only. Upstream resizes in the passthrough.
- **The attachment hold** (`resource: id`, A9 §1) applies as in M4-AC12.
- **QA's rows:** add the 5 MiB + 1 refusal and the non-image refusal. **Control:** a small PNG returns `type: image` with its `mimeType`.

**9. Q9: the fallback may produce texts that match upstream's. QA's reading is confirmed.**
- R-M4 §2 forbids **relaying** text that upstream or the CLI sent, because it could carry stack traces or internal detail (A17 §4).
- Texts that the fallback builds itself, as constants in our code and with only our own arguments (an id the caller gave), are ours. Matching upstream's wording is the point of parity (M4-AC4).
- **The rule for the fallback:**
  - its error texts are string constants with only caller-supplied ids interpolated;
  - when the CLI's Data API answers with an error, the fallback maps the status to its own text (404 → `Note not found: <id>`), and never puts the CLI's body text into a tool result.
- `fb04` stands. A unit row checks that a CLI 500 body with a marker never shows in a fallback result.

**10. The contract layer's CI budget: no S2 row is trimmed. Sharding is scheduled now, as story M4-CI1, due before M4-S6 merges.**
- **Why not trim.** CLAUDE.md forbids weakening a test to save time. S2's rows each cover a criterion, the passthrough and the fallback (M4-AC4 requires both).
  - QA may still save time without losing coverage, for example by sharing one stack between rows that don't change its state. That is QA's call.
- **Why now.**
  - S2 alone brings the layer to an estimated 95–100 of 120 min.
  - S6, S3, S4, S5 and S8 add contract files that will certainly cross the delivery plan's 105 min trigger.
  - Waiting for a measured overrun would mean a red run, and a cut-off contract step hides its last files (`ci-step-budgets.md`).
- **Ownership:** the ci-cd-specialist owns the work and its documents. Its plan may still pick the moment, as long as the step stays under the trigger.
- **M4.md gains M4-CI1** (owner: ci-cd-specialist; size S; after S2, before S6 merges), with its criteria.

**Alternatives considered.**
- **Reuse upstream as-is.** That is the passthrough itself (Decision 2). The rulings above concern our fallback and our switches around it.
- **Q1: keep the switch test-only.** Rejected (§1).
- **Q4: stdio tries the passthrough first.** Rejected (§4).
- **Q5: duck typing.** Rejected (§5).
- **Q6: hold `create_note` and `update_note` back until S7.** Rejected: no rule needs it, and the gate covers the gap.
- **Q7: the E2E path only.** Kept as the replacement at a bump that breaks the fixture (§7).
- **Q8: a pure-JS resizer.** Rejected (§8).
- **§10: trim S2.** Rejected.

**Consequences.**
- M4.md: M4-AC3 and M4-AC4 record §1 and §3, M4-S2 records §4, §6 and §8, and M4-CI1 is added.
- QA adds the rows in §3, §4, §5, §8 and §9.
- The SE adds `describeRefusal` and the `read_image` cap.

**Verification:** the rows above, and M4-CI1's criteria.

**R-S2 §11 (added 2026-12-24, QA's objections to §3 and §7, and Q10).**
- **§7 corrected: QA's check stands.**
  - Upstream's `updateMasterPassword` re-encrypts the **same** master key under the new password. Its id doesn't change (`fx02`: `sameKey: true`). A new key would be merged away by `mergeActiveMasterKeys`.
  - **The fixture's effect check is therefore:**
    - the active master key id is unchanged;
    - its encrypted `content` changed (sha256 before and after, compared and never printed);
    - `masterPasswordIsValid(new)` is true and `masterPasswordIsValid(old)` is false.
  - The headless profile not decrypting with the old password stays `ac22-01`'s precondition (`fx02`'s `oldDecrypts: false`).
  - A failure still says `upstream internals moved; see ADR-0004 R-S2 §7`.
- **§3 corrected: the import names only keys the pinned CLI knows.**
  - CLI 3.7.1 has no `ai.tool.editor_*` setting, and naming an unknown key makes the whole `config --import` fail (`Unknown key`).
  - So "false in every mode" applies to `semantic_search_notes` alone. The import never names the editor tools. They are already never served: they aren't on the allow-list, and the CLI can't enable them.
  - QA's rows `se01`, `se02` and `se05` stand.
  - **A later CLI that adds such keys** is caught by a new bump gate (QA names the row; it runs at every CLI bump, next to `se04` and `ac4-snap`):
    - the gate lists the CLI's `ai.tool.*.enabled` keys *(mechanism corrected by §12: `joplin config` lists none of them at 3.7.1)*;
    - it compares them with a committed list per CLI version beside the `mcp-upstream` snapshot;
    - a new key fails the gate until the reviewer classifies it: allow-listed (an ADR change), or never served, in which case it joins the "set `false` in every mode" list.
  - The M4-AC4 snapshot alone wouldn't catch this, because it covers only the allow-listed tools' descriptors.
- **Q10: yes, the passthrough's `read_image` holds the resource too.**
  - When its `id` argument is a 32-hex id, the passthrough's `read_image` calls `withApi(fn, { resource: id })`, as the fallback does (R-M4 §1, O16 = A, A9 §1). An `id` of any other form gets no hold, and upstream answers it.
  - **Why:** upstream's tool reads the blob as well. Without the hold, a `read_image` right after a cycle that synced the image from another E2EE device would fail, or read a blob still being decrypted. The guarantee would then depend on the path.
  - **QA's change:** the tool table's `read_image` row gives `{ resource: <id> }` for both paths, and `pt04` asserts it for the passthrough.

**R-S2 §12 (added 2026-12-24, QA's interpretations I15 and I16). Both confirm what QA built, so nothing changes for the SE.**
- **I15 (how the bump gate lists the keys): QA's method is confirmed, and it replaces §11's `joplin config` listing.**
  - At 3.7.1, every `ai.tool.*` key and `mcp.enabled` has `appTypes: [Desktop]`, so `joplin config` (with or without `-v`) lists none of them (`upstream:packages/lib/models/settings/builtInMetadata.ts:872-882` and following, at `cli-v3.7.1`). No public command enumerates them.
  - **The gate (`kg01`):**
    - reads the key names as text from the pinned `@joplin/lib`'s published `models/settings/builtInMetadata.js`; nothing in it runs;
    - confirms each key through the public `joplin config <key>`;
    - asserts that `config -v` still lists none of them, so the day upstream makes them CLI-visible, the gate says so and can move to the public listing.
  - **Why it is acceptable.** It reads a published file of the pinned package and doesn't execute it, so §7's one-module rule for executed internals is not touched. The public command confirms every key, so a parse error can't invent or hide one.
  - **One condition:** a text read that finds no `ai.tool.` key, or a missing file, fails with `upstream settings metadata moved; see ADR-0004 R-S2 §12`, never with an empty, passing list.
- **I16 (`ai.tool.edit_current.enabled`): confirmed as `not-mcp`. The import never names it.**
  - Upstream maps both editor tools to this key (`upstream:packages/lib/services/ai/tools/utils/settings.ts:6`). Its default is `true`, and its own description says it applies to the desktop chat panel only and "Does not apply to MCP". Upstream's `/mcp` lists no editor tool.
  - The CLI has no chat panel, so setting the key buys nothing.
  - Naming it would add a key to the import that M3-AC16's settings-integrity row would then have to account for. Leaving upstream's default alone is the smaller change.
  - **The protection is where it already is:**
    - our allow-list never serves an editor tool, whatever upstream lists;
    - §11's gate flags any change to the key set at a bump;
    - the `mcp-upstream` snapshot (M4-AC4) shows a new tool in upstream's `/mcp`, which the reviewer must then classify.
  - **If a later CLI makes `edit_current` apply to MCP** (its description changes, or `/mcp` starts listing an editor tool), the bump reviewer moves it to never-served (set `false` in every mode). That is one line in QA's classification and in `neverServedSettings`.

**R-S2 §13 (added 2026-12-24, QA's Q11 and lead r1 m5).**
- **Q11: M3-AC16 is reworded as QA proposed.** The text is in `docs/backlog/M3.md`.
  - Since §3, the start's settings import owns `mcp.enabled` and the allow-listed `ai.tool.<id>.enabled` keys, plus `semantic_search_notes`. It writes them at every start, and corrects a planted value at the first one.
  - "Unchanged since the initial content" can therefore no longer hold for those keys. What M3-AC16 protects is that **cycles** don't clobber settings, and that still holds. So:
    - the comparison starts at the first `serving`;
    - owned keys keep the import's values through the 20 cycles;
    - keys the import never names (`ai.enabled`, `ai.tool.edit_current.enabled`) keep their planted values;
    - the `sync.9.*` and NEG bullets are unchanged.
  - QA's adapted `ac16-c1`, with plants of both kinds, tests exactly this. **No code or test change.**
- **m5: upstream's `isError` tool results may be relayed through the passthrough as they are.**
  - **Upstream's rule** (`upstream:packages/lib/services/mcp/McpServer.ts:93-107, 126-129`, at `cli-v3.7.1`): a tool's `isError` result is built only from a `ToolError` message, which is text upstream writes for the model (for example `Note not found: <id>`), or from `describeToolNotFoundFailure`. Any other exception "bubbles to the JSON-RPC layer as InternalError". It never becomes a tool result.
  - So the text in an `isError` result is upstream's deliberate, model-facing tool output, of the same kind as its successful results, which the passthrough relays by design (Decision 2). It is not an error body, and it carries no stack trace.
  - **The line R-M4 §2 draws stands. The following are never relayed:**
    - a JSON-RPC `error` from upstream's `/mcp` (its `message` is a raw `error.message` and can name internals);
    - any non-200 answer from the CLI (`ClipperServer`'s body carries the stack, A17 §4).

    Both already become our `Internal error`, or a mapped refusal (§5), in `registry.ts`'s `forward`.
  - **At each CLI bump,** the reviewer re-reads `McpServer.handleToolsCall`. If upstream ever builds an `isError` result from an arbitrary exception (a `catch` that doesn't check `ToolError`), the passthrough must stop relaying `isError` text verbatim, and map it to `Internal error` instead. That would be a new story. The check joins §11's bump gate list.
  - **No code or test change.** The lead's m5 is answered.


## Amendment R-S6 (2026-12-25, M4-S6 rulings)
QA's eight questions in `docs/test-plans/M4-S6.md`. Read against M3 as built (`packages/headless/src/triggers.ts`, `stopTheWorldStrategy.ts`, `syncStrategy.ts`). Q1–Q4 and Q6–Q8 confirm QA's defaults, with the precisions below. Q5 changes how `next_sync_eta` is computed. None needs the user's decision.

**1. Q1, what `cycle` counts: QA's default, stated as one-to-one with the attempt record.**
- `cycle` grows by 1 exactly when an attempt starts that will write `/status.lastSync` (the strategy's `AttemptRecord`), after the first success. That covers a scheduled cycle, a retry after a failed cycle, and a cycle skipped by the target check (A2, recorded as failed). Whatever does not write its own record (a serve-back inside an attempt, a join) doesn't count.
- The initial attempt and its retries before the first success are all cycle 0. The first attempt after the first success is cycle 1.
- **Why a retry counts:** it is a new stop-the-world run with its own target check and its own outage, and `sync_now` must never report "cycle N failed" for two different runs.
- Tying the counter to the record, rather than listing kinds of attempt, keeps Q2's `lastSync.cycle` consistent by construction: it is the counter's value when that record's attempt started.

**2. Q2, "cycle N is done": QA's default, `lastSync.cycle`.**
- `/status.lastSync` gains the additive key `cycle` (an integer, the attempt's number by §1). `sync_status` returns it under the same name, as R-M4 §2 requires.
- **Cycle N is done when `lastSync.cycle >= N`.** Use `>=`, not `===`: a client that polls late can find cycle N+1 already recorded, and N is still done. Its own result is then no longer readable, which is acceptable for a status call. `sync_now {wait:true}` gives the exact result.
- The alternatives are rejected. `nextSyncAt !== null` is opaque and is also `null` while stopping. A top-level `cycleRunning` would add a second source of truth next to `state` (`cycling`).
- `/status` is still internal (O18), so the key is additive and needs no version change.

**3. Q3, the sync tools are not write tools: QA's default.**
- Both are served under `MCP_READ_ONLY`. A sync changes no note on the client's behalf. It only moves changes that are already there, and a read-only client wants fresh data.
- Neither counts toward the writes limit, neither arms the write debounce (`sync_now` goes through `Triggers.request('manual')`, not `withApi`'s write path), and neither carries §5's item.
- Annotations as QA proposed: `sync_status` `readOnlyHint: true, idempotentHint: true, openWorldHint: false`. `sync_now` `readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false`. `openWorldHint` is false although the Joplin Server is remote: the client's world is the user's own notes, the same reasoning as R-S2's annotations.
- A `sync_now` loop can't exceed A2's login bound: requests coalesce, and the scheduler keeps 30 s between starts. No separate rate limit.

**4. Q4, `sync_now`'s arguments and result: QA's default, with one precision.**
- One optional argument `wait` (boolean, default `true`). Unknown arguments fail schema validation as for every tool.
- **`wait:false`** answers at once with `{state:"running", cycle:N}`. N is the cycle that will satisfy the request: the running one if the strategy is busy (a join), otherwise the next one. The next one may not have started yet, because the 30 s spacing defers it (§8). `sync_status.cycle` can then still read N−1 for up to 30 s. That is expected, and "done" is still `lastSync.cycle >= N`. No third state (`queued`): the client polls the same way in both cases.
- **`wait:true`** waits for that cycle, at most `MCP_SYNC_WAIT_MAX`. Time spent deferred by the spacing counts toward the cap. At the cap the answer is `wait:false`'s. Otherwise the answer is `{state:"done", cycle, startedAt, finishedAt, result, error?}`, the names and values of that cycle's `/status.lastSync` record (`error` is our label, A7 §5, never CLI or server text).
- **A failed cycle is a plain result with `result:"failed"`, not `isError`.** The tool did what it was asked: it ran a cycle and reports its outcome. `isError` stays reserved for a call that did nothing: R-M4 §2's refusals (shutting down gives `Notestead is shutting down. Nothing was changed.`) and `Internal error`.
- In any strategy state, `sync_now` never holds a call longer than `MCP_SYNC_WAIT_MAX` plus the answer's own time.

**5. Q5, the write-result item: QA's shape and scope; `next_sync_eta` is the scheduler's own due time.**
- **Shape:** one extra text content item, `{"synced":false,"next_sync_eta":"<ISO-8601 UTC>"}`, appended after the tool's own content, which stays first and unchanged (as M4-AC22's item). Passthrough and fallback results get the same item.
- **Scope:** successful results of the tools that are write tools under the writes limit (the set that arms the debounce through `withApi`'s write path). Not on `isError` results, even those whose `fn` ran and armed the debounce (R-M4 §4). A clear rule for the model matters more, and `sync_status` reports the cycle anyway.
- **`next_sync_eta` = `Triggers.nextDueAt()` read right after the write is noted (`noteWrite`).** That is the earliest due trigger, raised to the 30 s spacing, which is exactly when the scheduler starts the cycle that covers the write (any cycle that starts after a trigger was raised satisfies it, `triggers.ts`).
  - QA's formula, `max(write + WRITE_DEBOUNCE, last start + 30 s)`, is an **upper bound**, not the value: the interval timer can be due earlier, and that cycle covers the write too. Tests assert `next_sync_eta <= max(write + WRITE_DEBOUNCE, last start + 30 s)` and that a cycle starts at `next_sync_eta`, not equality with the formula.
  - It is never `null` while serving: `noteWrite` has just made a trigger due. It differs from `/status.nextSyncAt`, which is the strategy's own retry deadline and is `null` during an attempt.
- **`synced` is always `false` over HTTP.** A write never waits for a cycle. The key is kept because Decision 4 names it and it costs nothing; a later `wait`-style option on writes could set it `true`. Decision 4's "`synced: false|true`" is read accordingly.

**6. Q6, stdio: no item. QA's default; Decision 4 is narrowed.**
- Decision 4 reads, from this amendment on: "Every **successful** write tool's result **over the HTTP transport** includes `synced` and `next_sync_eta`".
- Over stdio there is no supervisor and no scheduler. Against desktop Joplin, the desktop app syncs by its own settings. Against Notestead's gateway, the gateway's writes arm the same debounce, but the stdio process can't see the scheduler. An `eta` it guessed would be wrong, and an absent item is honest. `wr03` stands.

**7. Q7, `MCP_SYNC_WAIT_MAX` is whole seconds, digits only: QA's reading.**
- Digits only, 1–90, default 90, as every whole-second setting (ADR-0003 A7 §1). `2s`, `0`, `91`, `-1` and an empty value exit 64 with a message naming the variable (`sv07`).
- M4-AC14's NEG is reworded to `MCP_SYNC_WAIT_MAX=2` in `docs/backlog/M4.md`. The `2s` was a typo for "2 seconds".

**8. Q8, the 30 s spacing applies to the debounce, as built in M3-S2: QA's reading.**
- A2's spacing exists to bound session logins (≤ 4 a minute). It applies to every cycle the scheduler starts, `write` and `manual` included. A debounce that would fall due inside the window is deferred to its end.
- M4-AC14's write bullet is reworded: the cycle that covers the write **starts at `next_sync_eta`** (within QA's scheduling tolerance) **and ends within the cycle time after it**; and `next_sync_eta <= max(write + WRITE_DEBOUNCE, last start + 30 s)` (§5). `sv08` and `ac14-write` test exactly that.

**9. Placement and gates.**
- **Contract shards.** M4-CI1 (ADR-0007 A7) is not yet merged into `main`. When it is, `tests/contract/m4-s6/` must be listed in `.github/contract-shards.json` like every contract directory. Whichever of M4-CI1 and M4-S6 merges second adds the entry. The shard-map completeness check (A7) fails the build if it is missing, which is the detection.
- **R-S2 §6's release gate still holds.** No release, publish or deploy of an MCP-enabled build between the merges of M4-S2 and M4-S7. M4-S6 doesn't lift it.

**Test changes for QA:** §5 changes `next_sync_eta`'s assertion from equality with QA's formula to "at most the formula, and a cycle starts at it" (add a row where the interval timer is due before the debounce, so the two differ; that row is also the negative control for the formula). §2 changes "done" from `===` to `>=` (add a late-poll row). §4 adds a row for `wait:false` inside the spacing window (`cycle` returned is `sync_status.cycle + 1`). The rest of QA's tests stand.

**Verification:** the M4-S6 contract and unit rows in `docs/test-plans/M4-S6.md` (`sv07`, `sv08`, `ac14-write`, `wr03`), with the changes above.

## Amendment R-S7 (2026-12-25, M4-S7 rulings)
QA's four questions in `docs/test-plans/M4-S7.md`, read against upstream at `cli-v3.7.1` and ADR-0008 as amended by the user's O20 = B. Q1 and Q2 confirm QA's defaults, with additions. Q3 splits in two: the render-time loads move into S7, and the link schemes become the user's question O21. Q4 is decided here. R-S2 §6's release gate is unchanged: it ends only when M4-S7 merges, and §3 below is part of what that merge must contain.

**1. Q1: a partial `update_note` is judged on the targets it adds to the body. QA's default, plus serialisation and upstream's order.**
- **Two checks.**
  - **Before `withApi`** (R-M4 §4), every body argument is checked on its own: `create_note.body`, `update_note.body`, `append`, `prepend` and `replace_text.replace`. A refusal here arms nothing.
  - **Inside the call's one `withApi`**, an `update_note` that uses `append`, `prepend` or `replace_text` reads the stored body (`GET /notes/:id?fields=body`) and computes the body the call will produce. It then checks every target in that result that the stored body doesn't already hold, comparing by normalised target and kind (link, or image/embed). If one is refused, the result is `isError` naming it, and no write request or forward is made. That refusal ran inside `fn`, so it arms the debounce (R-M4 §4, the same accepted cost as M4-AC22).
- **Why not the whole result.** A note the user wrote in their own apps may hold `http:` links or remote images. Refusing every edit to such a note punishes the user's content, not the AI's. Targets already stored passed through the user's own apps, so MCP adds no exposure by leaving them in place. A target the call creates, whether typed whole or formed across a join (`![x](` + `file:///…)`) or by `replace_text` deleting characters (`fiXle:` → `file:`), is new and is judged.
- **A full `body` stays argument-only.** It is all the AI's text, so a remote image in it is the AI's choice, even if it was copied from the stored body. With the flag unset, the AI edits such a note with the partial operations instead. The refusal text for a full `body` says so: `… use append, prepend or replace_text to keep targets the note already has`.
- **The computed body follows upstream's order exactly** (`upstream:packages/lib/services/ai/tools/global/updateNote.ts:78-101` at `cli-v3.7.1`): `body` wins if present; otherwise `prepend`, then `append`, then `replace_text` on the result of both, which must match exactly once (counted with overlap, as upstream does). An empty `prepend` or `append` is skipped, as upstream does. The fallback's own `update_note` uses the same function, so what is judged is what is written.
  - **Drift detection:** a contract row in passthrough mode runs one call with `prepend`, `append` and `replace_text` together against a seeded note, then compares the stored body (REST) with our function's output. If they differ, upstream changed its semantics. That fails the bump, and §11's gate list gains this file.
- **Serialisation closes the race between two parallel tool calls.** Without it, an AI could send `update_note {body:"![x]("}` and `update_note {append:"file:///…)"}` concurrently. The second call could read the old body, pass, and then be applied to the new one. **MCP write tools therefore run one at a time inside the process:** one in-process mutex, taken inside the call's `withApi` `fn` before the read and released after the write. That covers both transports and both modes. A drain before a cycle waits for the holder as for any running `fn` (A7's drain bound applies). A queued call holds no Data API state, so the order can't deadlock. Reads are not serialised.
- **Accepted residual (recorded in L35).** A write that doesn't go through this MCP process can still interleave between the read and the write: a LAN client of the Data API gateway, or the user's desktop when stdio targets it. The gateway's own guard refuses `file:` anywhere in a body (A16), so it can't supply the dangerous half. The other half would have to come from a second, independent writer acting at the same moment. Notestead accepts that.
- **The passthrough's cost** is one `GET` per partial `update_note`, inside the same `withApi`. It is accepted.
- **Test changes for QA:** `ms04` and `ms04-c` stand. Add:
  - a parallel row: two concurrent calls that together form a `file:` image leave no refused target in the stored body, and one of them is refused;
  - the combined-operation drift row (contract, passthrough);
  - a row where a full `body` repeating a stored `https:` image is refused with the flag unset, with the hint text. Its control is the same image kept through `append`.

**2. Q2: the half-made note is kept, and the result says what exists. QA's suggestion, generalised to every multi-request tool.**
- **The rule.** A tool whose work takes more than one write request answers `Nothing was changed` only if none of its writes succeeded. Once one write has succeeded, any later failure is an `isError` result that names what exists and how to finish. It never uses the mapper's plain refusal.
- **Keep, don't trash.**
  - The failure is usually the gateway's 503 at the start of a cycle, and a trash request sent at that moment would fail the same way. A trash that fails leaves the AI with a worse message.
  - The note holds only its title and the caller's metadata, nothing the AI didn't ask for. The AI can complete it with one call.
  - A trashed half-note would still sync to the user's devices as an item in the trash, so trashing removes nothing from their view.
- **The texts** (our constants; `<text>` is the gateway's refusal text without ` Nothing was changed.`, or `Internal error`, never CLI or server text, R-M4 §2):
  - `create_note`: `Note <id> was created with its title, but its body was not saved: <text>. Call update_note with id <id> to set the body.`
  - `create_todo` (M4-S3), when the note exists but a later step failed: the same text, naming what didn't happen (`its due date`, `its tags`).
  - `manage_tags`: `Tags <names that succeeded> were changed on note <id>; <names not done> were not: <text>. Call manage_tags again for the rest.`
    - *(R-S7 §6, 2026-12-25, QA's Q6)* **A tag created but not attached** counts as a success: `POST /tags` changed the user's data. The tag's name goes in a separate clause. Two texts:
      - nothing attached: `Tag <name> was created but not added to note <id>; <names not done> were not changed: <text>. Call manage_tags again for the rest.`
      - some attached: `Tags <names that succeeded> were changed on note <id>; tag <name> was created but not added; <names not done> were not: <text>. Call manage_tags again for the rest.`
      - Several created but unattached tags are listed together (`Tags <a>, <b> were created but not added …`). The tag is kept, not deleted, for §2's reason. A repeated call finds it by name and attaches it, so there is no duplicate.
- **Scope.** The rule applies on every path where a tool makes several requests: the stdio fallback (F-S2-1), the in-process fallback, and our own gap tools. In-process, one tool call is one `withApi` (R-M4 §1), so a cycle can't split it, and the case comes from a 500 or a crash. The rule is the same.
- **Test changes for QA:** `fs01` and `fs03` stand as written. It is worth tightening them to the texts above: `fs01` asserts `update_note` and the id appear, and `fs03` the names on both sides.

**3. Q3a: the render-time loads M4-AC7 doesn't name are in S7, not S9.**
- **Why S7.** Upstream's renderer keeps `style` attributes and `<style>` elements (`upstream:packages/renderer/htmlUtils.ts:356-365` at `cli-v3.7.1`). A CSS `url(https://…)` therefore loads when the note is displayed, exactly like an image. With the flag unset, O20 = B refuses that. M4-S7's merge ends R-S2 §6's release gate, so a gap left to S9 would ship.
- **The rule, stated as a principle so it covers what the list misses:** every URL the renderer may fetch is judged in the **image/embed** class. Only `href` on `<a>` and `<area>` (and Markdown links and autolinks) is a **link**. Concretely, the sanitizer also extracts and judges, in the image/embed class:
  - in HTML, on any element other than `<a>`/`<area>`: `href`, `xlink:href`, `src`, `srcset`, `data`, `poster`, `background`, `action`, `formaction`, `ping`, `manifest`, `codebase`, `lowsrc`, `dynsrc`;
  - `ping` on `<a>`/`<area>` too;
  - inside `style` attributes and `<style>` elements: every `url(…)` (quoted or not) and every `@import` target. The CSS is normalised first, and CSS escapes (`\75 rl(`, `u\rl(`) are decoded before matching.
  - This covers SVG `<image href>` and `<use href>`, `<input type=image src>` and `<body background>`.
- **Over-refusal is accepted** (A16 §6). An unclosed or malformed `url(` inside a style is refused when what follows can't be parsed as an allowed target.
- **`[embedded_pdf](…)` is a Markdown link** to the renderer; only `POST /notes` downloads it (`upstream:packages/lib/services/rest/routes/notes.ts:367-376`), and MCP never sends that route a body (M4-AC8). So it is judged as a link. `https:` passes by default, and `file:` is refused.
- **M4-AC7 gains a bullet** in `docs/backlog/M4.md`.
- **Test changes for QA:** new `sz-remote` rows (each an https target, refused with the flag unset and accepted with it) and `sz-never` rows (`file:`) for: a `style` attribute `url()`, a `<style>` `url()`, `@import`, a CSS-escaped `url(`, SVG `<image href>`, `<use xlink:href>`, `<input type=image src>`, `<body background>`, `<video poster>`, `<a ping>`. Add a `sz-link` row for `[embedded_pdf](https://…)`. The negative control is `sz-safe`: a `style` with no `url(` (`color:red`) and a `url(:/<32hex>)` are accepted.

**4. Q3b: `mailto:` and `joplin://` links are the user's question O21. Until it is decided, they stay refused, as ADR-0008 says.**
- ADR-0008's allow-list was approved at gate 1, and its link half was changed by the user's O20. Widening it again is a change to a security default, so it is the user's decision.
- **Facts for the user.** Upstream's renderer itself accepts `mailto:` and any `joplin://` as `href` (`upstream:packages/renderer/htmlUtils.ts:185-193`). Neither loads anything on display. Upstream's callback URLs include `openNote`, `openFolder` and `openTag`, but also `createNote` and `getCurrentNote` (`upstream:packages/lib/callbackUrlUtils.ts:3-9`), which act on the user's app when clicked.
- **Recommendation (O21): allow, as links only, `mailto:` and `joplin://x-callback-url/openNote?`, `openFolder?` and `openTag?`. Keep every other `joplin://` URL refused, and refuse both schemes in the image/embed class.**
- **Decided by the user on 2026-12-25 (O21): refuse both, as links and as images.** ADR-0008's allow-list is unchanged, so nothing in the sanitizer or QA's rows changes. The user's reasons: in-note links use `:/<id>`, which works everywhere; upstream app-mobile's `openItem.ts` (v3.7.21) opens notes, folders and resources but not tags, so `openTag` fails in the web app; for `mailto:`, the stricter default. The recommendation above is superseded.
- *(Superseded by the decision above.)* If the user agrees, the rows are added in a follow-up story, or in M4-S7 if it hasn't merged yet. No current row asserts either way, so nothing in QA's tests changes now.

**5. Q4: stdio reads `NOTESTEAD_ALLOW_REMOTE_LINKS`, not `MCP_ALLOW_REMOTE_LINKS`.**
- stdio's variables all carry the `NOTESTEAD_` prefix (R-S1b), and it ignores `MCP_*`, so one shell can run both without crosstalk. It takes the same values as A14 §2's flags, defaults to `false`, and an invalid value exits 64, naming the variable but never the value.
- **Why stdio gets the flag at all.** The sanitizer's rule is the same on every transport (ADR-0008, "every body written through MCP"). A user who opted into remote images for Notestead would otherwise find stdio silently stricter.
- **Test changes for QA:** add a stdio config row (`True`, `1`, `yes`, a marker value exit 64; `true` accepted), and one `st01`-style row where an https image is accepted with the flag `true` and refused without it. `MCP_ALLOW_REMOTE_LINKS=true` set alone has no effect on stdio. That row is the negative control.

**6. Q6 (2026-12-25, M4-S7 VERIFY follow-ups (a) and (c)).**
- **(a)** The texts for a tag created but not attached are under §2's `manage_tags` bullet. `hm04` and `fs04` stand. Their assertions may be tightened to the text.
- **(c) The 2 MiB scan cost stays in S7.** One call that holds the supervisor's event loop for 36–41 s stalls `/healthz`, `/status` and the cycle loop. S7's merge ends R-S2 §6's release gate, so the defect can't wait for S9. `sz-perf`'s 5 s bound stands. A single-pass scan is the expected fix. If the bound still can't be met, the sanitizer refuses a body above a measured size with a named text rather than taking more than 5 s, and that limit is recorded in L35.

**Verification:** `docs/test-plans/M4-S7.md`'s rows with the additions above. §1's drift row joins §11's bump gate.

## Amendment R-S3 (2026-12-25, M4-S3 rulings)
QA's six questions in `docs/test-plans/M4-S3.md`. I confirm QA's upstream finding: at `cli-v3.7.1` upstream `/mcp` has no to-do tool, so `create_todo`, `set_todo_due` and `set_todo_completed` are our own REST gap tools on every transport and in every mode (I1). §11's bump gate already flags upstream tool names that collide with these (`td17`). Q1, Q3 and Q4 confirm QA's proposals. Q2, Q5 and Q6 set texts and rules. None needs the user's decision.

**1. Q1: `MCP_TIMEZONE` defaults to the process's own zone. Invalid values exit 64. stdio reads `NOTESTEAD_TIMEZONE`.**
- **Default.** Unset or empty means `Intl.DateTimeFormat().resolvedOptions().timeZone`: the container's zone (UTC in our image unless the operator sets `TZ`), or the laptop's for stdio. If that resolves to nothing usable, the default is `UTC`.
  - **Why not a fixed `UTC`.** The operator already states the zone once, through `TZ`, for the whole container, and stdio users expect their laptop's zone. A fixed `UTC` would make "09:00" wrong for nearly every user who never reads this setting.
  - **Why not require it.** It would be one more mandatory variable for a feature that works with `TZ`.
- **Making the zone visible.** `create_todo`'s description names the zone in effect (I2), so the model can't misread it silently. The supervisor's start log prints it (`timezone: Europe/Amsterdam (MCP_TIMEZONE)`, or `(process)`); a zone name is not a secret. The README tells Notestead operators to set `MCP_TIMEZONE` or `TZ` to their own zone. M5's `deploy/compose.yaml` passes `TZ` through. That is a note for M5-S1, not a criterion here.
- **Invalid values** (I8): anything `Intl.DateTimeFormat` rejects as a `timeZone`, abbreviations such as `CEST`, and leading or trailing whitespace stop the start with exit 64, a `ConfigError` naming the variable. The message may show the value. Valid names are stored in their canonical spelling.
- **stdio** reads `NOTESTEAD_TIMEZONE` with the same rules, and ignores `MCP_TIMEZONE` (R-S7 §5's pattern, `tz03`).
- **Test change for QA:** add the default row. With both variables unset and `TZ` set to a zone different from UTC, the tool description and a stored `todo_due` follow `TZ`. Its control is the same with `MCP_TIMEZONE` set, which wins. Add an empty-value row that behaves as unset.

**2. Q2: `create_todo`'s partial-success texts. This extends R-S7 §2 and §6.**
- **Order of work:** `POST /notes` (metadata, including `todo_due`), then `PUT /notes/:id {body}` when a body was given, then the tags in the order given. A failure stops the remaining steps. QA is right that the due date can't fail on its own, because it travels in the `POST`.
- **The body was not saved** (no tags requested): I7's text, unchanged: `Note <id> was created with its title, but its body was not saved: <text>. Call update_note with id <id> to set the body.`
- **The body was not saved, and tags were requested** (no tag step ran): `Note <id> was created with its title, but its body was not saved and its tags <names> were not added: <text>. Call update_note with id <id> to set the body, then manage_tags to add the tags.`
- **The body was saved (or none was given), and the tags failed part-way:** `Note <id> was created, but not all its tags were added: <tag clauses>: <text>. Call manage_tags on note <id> for the rest.` `<tag clauses>` joins with `; `, in this order, only the clauses that are not empty:
  - `tags <names> were added`;
  - `tag <name> was created but not added` (plural `tags <a>, <b> were created but not added`, R-S7 §6);
  - `<names> were not`.
  - For example: `Note 0123… was created, but not all its tags were added: tags Y were added; tag Z was created but not added; W were not: Internal error. Call manage_tags on note 0123… for the rest.`
- `<text>` is R-S7 §2's (the gateway's refusal text without ` Nothing was changed.`, or `Internal error`). The note is kept in every case, as a to-do with its due date.
- **Test change for QA:** `ht02` may now assert the exact text. Add a row for "body failed with tags requested" (no tag request is made).

**3. Q3: DST uses the "compatible" rule. QA's proposal is confirmed.**
- A wall-clock time in a spring gap moves forward by the gap's length (`d14`: 02:30 becomes 03:30 CEST). A time in an autumn overlap takes the earlier instant (`d15`: 02:30 CEST). This is Temporal's `disambiguation: 'compatible'` and what `Date` does in the process's own zone, so the model gets what a person typing the time into an app would get.
- No warning: these times exist on two days a year, at night. An explicit offset is always honoured, and the tool description says so for anyone who needs the other instant.

**4. Q4: a date without a time is refused. QA's proposal is confirmed.**
- Refused before `withApi` like any unreadable `due` (I5). The text names the value and the fix: `due "2027-01-15" has no time; give one, for example 2027-01-15T09:00`.
- **Why:** an alarm needs a time, and guessing 00:00 or 09:00 would hide the problem from the user. `d23` stands, and may assert the hint.

**5. Q5: `set_todo_completed` on a note that is not a to-do is refused.**
- Text: `Note <id> is not a to-do. Use set_todo_due to make it one. Nothing was changed.` It is an `isError` result.
- **Why not follow upstream.** Upstream's `update_note` writes `todo_completed` on any note, which no app shows on a plain note. The model would report "completed" to the user while nothing visible changed. `set_todo_due` turning a plain note into a to-do (I9) is different: a due date makes sense only on a to-do, and the user sees the result.
- It needs the note's `is_todo`, so the check runs after the read inside the call's one `withApi`. It therefore arms the debounce, the cost R-M4 §4 already accepts. No `PUT` is sent.
- **Test change for QA:** a unit row (both modes) and its control. A plain note is refused with that text and no write request. A to-do with the same call succeeds.

**6. Q6: `set_todo_due` with a future date on a completed to-do warns.**
- The result carries one warning item, I3's kind, placed where I3 puts it: `warning: the to-do is completed; no alarm will fire unless it is reopened`. This mirrors `Note.needAlarm`, which requires `!todo_completed` (`upstream:packages/lib/models/Note.ts:1077-1079` at `cli-v3.7.1`).
- **There is at most one warning item.** A past date gives the past-date text (M4-AC5) whether or not the to-do is completed, because reopening it wouldn't make that alarm fire either. A clear (`null`) gives none, as before.
- The tool already reads the note for M4-AC22's probe, so the check costs no extra request.
- `set_todo_completed {completed:false}` (reopen) never warns.
- **Test change for QA:** a unit row (both modes): a completed to-do with a future date gets the completed text. The controls are an open to-do with a future date (no warning), and a completed one with a past date (the past text only).

**Verification:** `docs/test-plans/M4-S3.md`'s rows with the additions above.

## Amendment R-S4 (2026-12-25, M4-S4 rulings)
QA's six questions in `docs/test-plans/M4-S4.md`. I confirm QA's upstream facts at `cli-v3.7.1`: none of the seven tools exists in upstream `/mcp`, so all are our own REST tools in every mode (I1). `PUT /folders` doesn't check for cycles. `DELETE /folders/:id` trashes the notebook's contents and answers 200 for a missing id. `DELETE /tags/:id` is permanent and leaves `note_tags` behind. Every ruling keeps CLAUDE.md's rule: destructive tools default to the trash, and permanent delete sits behind the flag and carries `destructiveHint`. None needs the user's decision.

**1. Q1: QA's I3 and I4 are confirmed.**
- `delete_notebook` and `delete_tag` carry `destructiveHint: true` whatever the flag. A descriptor must not depend on a server setting the client can't see (`ft01`). `delete_notebook` also hides the user's notes from view in its default trash mode, so the hint is true there as well.
- `delete_notebook` has a `permanent` argument rather than a separate tool (one tool per object and verb, as `delete_note`).
- I4's two refusal texts are confirmed as written. They name both variables, as R-S7 §5's texts do, because the model can't tell which transport the operator runs. The refusal runs before `withApi`.
- **Because the route answers 200 for a missing id,** the M4-AC22 probe (`GET /folders/:id`) is what makes `Notebook not found: <id>` possible. It is required, not an optimisation.
- **No test change.**

**2. Q2: ties are renumbered as upstream does. QA's text is adopted, with R-S7 §2's `<text>`.**
- When no `order` fits strictly between the neighbours, the tool renumbers the tied notes as `Note.insertNotesAt` does (`upstream:packages/lib/models/Note.ts:1132`), then places the note. Every renumbering `PUT` carries the note's stored `user_updated_time` (I10), so no note's "updated" time moves.
- **Partial failure:** `The order of notes <ids> was changed, but note <id> was not placed: <text>. Call reorder_note again.` This is an `isError` result. A repeated call finds the renumbered values and needs at most one more write. A half-done reorder changes only sort positions, never content, so nothing is rolled back.
- **Test change for QA:** add a unit row for the partial text (a tie fixture, the stub failing the final `PUT`), with its control: the same tie with no failure gives the AC's outcome.

**3. Q3: `delete_tag` unlinks every note first, then deletes the tag, as upstream's `Tag.untagAll` does.**
- **Why:** `untagAll` is what upstream's own apps do (`upstream:packages/lib/models/Tag.ts:47-54`). A bare `DELETE /tags/:id` leaves `note_tags` rows that sync to the user's devices as links to a tag that no longer exists.
- **Requests:** `GET /tags/:id/notes` (every page), then `DELETE /tags/:id/notes/:note_id` for each, then `DELETE /tags/:id`. All run in the tool's one `withApi`, serialised (R-S7 §1). The flag check runs first, before `withApi` (I4).
- **Partial failure:** `Tag <name> was removed from <n> notes but not deleted: <text>. Call delete_tag again.` I use a count rather than ids, because a tag can hold thousands of notes. If the first unlink fails, the text is R-S7 §2's `<text>. Nothing was changed.` A repeat finds fewer links and finishes.
- **Test change for QA:** `tg07` and `ac10-del-F` stand. Add a unit row: the request order, with the last write `DELETE /tags/:id`. Add the partial-text row (the stub fails the second unlink), with its control. A contract row against the server's items is not required. The unit order row plus the existing REST check (the notes keep existing without the tag) is enough.

**4. Q4: I6 holds in S4. A trashed notebook is "not found" for every S4 tool, with or without `permanent`.**
- Emptying or purging the trash is M4-S5's trash surface (M4-AC13), which has its own tools, flag check and texts. S4 must not create a second path to a permanent delete of trashed items. *(Corrected by R-S5 §1: no MCP tool empties or purges the trash in M4.)*
- **No test change.** M4-S5's plan rules on its own tools.

**5. Q5: a reorder across notebooks is refused (I8).**
- One tool, one effect. A move changes which notebook the user finds the note in, and that is `update_note {notebook_id}`'s job. Folding it into `reorder_note` would hide a move behind a tool whose name says "order", which the model may run without telling the user.
- I8's text is confirmed. **No test change.**

**6. Q6: `move_notebook` refuses what upstream's `Folder.canNestUnder` refuses (`upstream:packages/lib/models/Folder.ts:1013-1032`).**
- **A root shared notebook** cannot be moved: one with `share_id` set and `parent_id` empty (`isRootSharedFolder`, `upstream:packages/lib/services/share/reducer.ts:97-103`). Text: `Notebook <id> is the top of a share and can't be moved; stop sharing it in a Joplin app first. Nothing was changed.` This is upstream's rule, not QA's broader "parent not shared". A shared sub-notebook moves as upstream allows.
- **The conflicts folder** (`Folder.conflictFolderId()`) is neither moved nor a move target. *(Corrected by §7: REST answers `GET /folders/:id` with a built-in record for this id, and for the trash folder's, so the probe does not refuse them. §7 gives the rule and the text.)*
- **The check runs after the probe,** inside the call (it needs `share_id` and `parent_id`), and makes no write.
- **Test change for QA:** a unit row with the stub returning `share_id` set and `parent_id: ""`, which is refused with the text and no `PUT`. Its control is the same notebook with `parent_id` set (a shared sub-notebook), which moves. The rows need no server share, so no contract row is required.

**7. Q7 (2026-12-25, QA's finding against §6): the two built-in folder ids are refused by every S4 notebook tool.**
- **The ids,** at `cli-v3.7.1`: the conflicts folder `c04f1c7c04f1c7c04f1c7c04f1c7c04f` (`upstream:packages/lib/models/utils/getConflictFolderId.ts`) and the trash folder `de1e7ede1e7ede1e7ede1e7ede1e7ede` (`upstream:packages/lib/services/trash/getTrashFolderId.ts`). `GET /folders/:id` returns a built-in record for both, so §6's "the probe already refuses it" was wrong. The SE's default is confirmed and widened to every S4 notebook tool.
- **Refused:** `rename_notebook`, `delete_notebook` (with or without `permanent`), and `move_notebook` with either id as the notebook moved **or** as `parent_id`. The check is on the arguments, before `withApi` (R-M4 §4: nothing armed, no request). Text:
  `<id> is Joplin's built-in <Conflicts|Trash> folder; it can't be renamed, moved, deleted or used as a parent notebook. Nothing was changed.`
- **Why refuse rather than "not found".** The ids are real to the user's apps, which show both folders. "Not found" would send the model looking for a missing notebook. Upstream's own UI never offers these actions on them either (`canNestUnder` refuses the conflicts id; the trash folder has its own commands).
- **`reorder_note` needs no new rule.** A note "in" the conflicts folder is a conflict copy, and one "in" the trash is trashed. Both are already `Note not found: <id>` (I8), as `note_id`, `before_id` or `after_id`. Their real `parent_id` is never either special id.
- **`create_note`/`create_todo` with either id as `notebook_id`** are outside S4. The same check should apply there; that joins M4-S8's hardening list rather than reopening S2/S3.
- **The ids are defined once,** in the module that holds the tool table. They are upstream constants, not a published interface, so a GUARD contract row at the pin asserts that `GET /folders/<id>` still returns the built-in record for each. If a bump changes either id, the row fails.
- **Test change for QA:** unit rows (both modes) for each tool and argument with each id, refused with the text and zero requests. The control is an ordinary notebook id in the same calls. Add the GUARD contract row. The §6 shared-notebook rows are unchanged.

**Verification:** `docs/test-plans/M4-S4.md`'s rows with the additions above.

## Amendment R-S5 (2026-12-25, M4-S5 rulings)
QA's eight questions in `docs/test-plans/M4-S5.md`, read against upstream at `cli-v3.7.1`. All five S5 tools are our own REST gap tools in every mode (I1). Upstream's `/mcp` has none of them, and its `delete_note` only ever trashes (`upstream:packages/lib/services/ai/tools/global/deleteNote.ts:13,29`). Q3 is ruled for QA's default A, which unblocks the SE. The rest confirm QA's defaults, except that Q1 corrects R-S4 §4. None needs the user's decision.

**1. Q1: emptying the trash and permanently purging trashed items are out of scope for M4, through every MCP tool. This corrects R-S4 §4.**
- R-S4 §4 said those operations "belong to M4-S5's trash tools". M4-AC13 lists no such tool, and none is added. MCP offers no path to a permanent delete of a trashed item. The user empties the trash in a Joplin app, and upstream's auto-purge (`permanentlyDeleteOldItems`) runs there as configured.
- **Why:** an AI client has no need to destroy what is already out of sight. Every permanent path we add is one more thing behind `MCP_ALLOW_PERMANENT_DELETE` to get right. The existing permanent paths (`delete_notebook {permanent}`, `delete_tag`) act on live items the model can see.
- If the user later wants it, a new story adds one tool (`empty_trash`, behind the flag, `destructiveHint: true`), modelled on upstream's `emptyTrash`.
- L35 names it. **No test change.**

**2. Q2: `mime` is a shape check only. QA's default is confirmed.**
- `mime` stays required (M4-AC12 names it) and must look like `type/subtype` (RFC 6838 token characters, at most 255). It is sent as the part's Content-Type. The result reports the mime **as stored**, so a mismatch is visible to the model.
- A mismatch is not refused. Upstream derives the type from the file name's extension, so our `mime` decides nothing, and refusing a mismatch would test a value that has no effect. The sanitizer and the cap guard the bytes. The type label does not.
- **No test change.** QA may add one shape row (`png`, with no slash, is refused).

**3. Q3: our REST code serves `read_note` and `delete_note` for a conflict copy, in both modes. QA's default A.**
- Upstream refuses conflict copies in both tools (`readNote.ts:33`, `deleteNote.ts:25`), and M4-AC23 needs both. A separate `read_conflict` or `delete_conflict` (B) would add two tools to every client's list, for a case most users never meet, and the AC would have to be reworded.
- **Routing.** M4-AC22's probe already reads the note before either tool runs, in both modes. It adds `is_conflict` to its `fields`, so the routing costs no extra request. When `is_conflict = 1`, the call is served by our REST implementation, and is never forwarded to `/mcp`. Ordinary notes are unchanged: forwarded in the passthrough.
- **What it returns.**
  - `read_note` gives the fallback's `read_note` shape, plus `is_conflict: true` and `conflict_original_id`, so the model can tell the user what it is reading.
  - `delete_note` is `DELETE /notes/:id` without `permanent` (the trash), as for any note.
- **Upgrade impact.** If a CLI bump makes upstream serve conflict copies, the bump reviewer may drop our routing. Nothing breaks while it stays. Upstream-first: U39.
- **No test change.** `cf04`, `cf05` and `ac23-*` stand. The SE builds A now.

**4. Q4: restoring a note restores its trashed ancestor notebooks, and nothing else (I11). Confirmed.**
- M4-AC13 requires the ancestors. This is a deliberate difference from upstream's `restoreItems`, which leaves the notebook in the trash and moves the note out (`upstream:packages/lib/services/trash/restoreItems.ts:38-48`). Keeping the note where the user filed it is what M4-AC13 approved.
- **Siblings stay in the trash.** The model asked for one note, and restoring the rest would undo deletions the user may have made on purpose. The tool's description says so. A notebook restore restores its subtree, as upstream does (I11).
- **No test change.**

**5. Q5: a note whose notebook no longer exists goes to "Restored items", as upstream's CLI does (I12). Confirmed.**
- This follows `getRestoreFolder` exactly (`upstream:packages/lib/services/trash/index.ts:87-92`): a top-level, non-trashed notebook titled `Restored items` is reused, otherwise created with `POST /folders`. The CLI runs in English, so the title is the English string.
- **Why not the top level** (the apps' `parent_id: ""`): a note with no notebook doesn't appear in the mobile or web sidebar. It would look lost to the user.
- The result names the notebook: `Note <id> was restored to the notebook "Restored items" (<folder id>), because its notebook no longer exists.`
- **No test change.** The text may be asserted.

**6. Q6: M4-AC23's `list_notes` means REST `GET /notes` (no `include_conflicts`) plus `search_notes`. QA's reading.**
- No MCP tool lists notes at the pin. Upstream's list tools are `list_notebooks` and `list_tags`. M4-AC23's NEG is reworded in `docs/backlog/M4.md`. **No test change.**

**7. Q7: `read_image` is the only tool that reads attachment bytes at the pin. Confirmed.**
- `attach_file` writes bytes and reads none. `read_note` returns Markdown links, not bytes. No other tool, ours or upstream's allow-listed ones, opens a resource file.
- **Standing rule:** any future tool that reads a resource's bytes runs in `withApi(fn, { resource: id })` (O16 = A), and its story's plan names it. §11's bump gate already reviews new upstream tools, and that review now includes this question.
- **No test change.**

**8. Q8: F-S2-3 is confirmed. `read_image` on an encrypted resource answers A10 §3's attachment text in both modes.**
- It replaces M4-S2's `Resource is encrypted: <id>`, so every still-encrypted kind speaks with one voice (M4-AC22, O17 = A). There is no file read and no forward.
- **Test change:** M4-S2's row that asserted the old text is updated by QA. The plan already lists it under F-S2-3.

**9. The encrypted-revision limitation goes in L30, not a new L entry.**
- A revision whose `item_id` is still encrypted can't be matched to its note, so it doesn't appear in `list_note_revisions`. The headless service decrypts revisions along with everything else after each sync, so this happens only for items it couldn't decrypt yet. That is L30's case, and L30 gains one sentence.
- **No test change.**

**Verification:** `docs/test-plans/M4-S5.md`'s rows (`cf04`, `cf05`, `ac23-*`, the I11/I12 rows, F-S2-3) with the notes above.

## Amendment R-S8 (2026-12-26, M4-S8 rulings)
QA's three questions in `docs/test-plans/M4-S8.md` (QA's `6b6206d`). All three of QA's defaults are confirmed. Q1 rewords M4-AC15, and Q2 adds one check to M5-AC10. No test changes, and none needs the user's decision.

**1. Q1: reading the due date in the "Set alarm" dialog satisfies M4-AC15.**
- At the pinned web bundle, the to-do list and the note screen don't print a due date. The "Set alarm" dialog is where the web UI shows it to the user. Reading it there and pressing Cancel observes what a user would see, and changes nothing.
- The data assertion (REST `todo_due` equal to the expected epoch ms) stays the primary check. The UI reading proves the value reached the web app's database and is rendered in the browser's zone.
- M4-AC15 now says "(the Set alarm dialog)". **At a web pin bump,** if upstream starts showing the due date in the list or the note header, the row may move there. If the dialog changes its label or layout, the row's locator is the drift detector.

**2. Q2: calling MCP on the supervisor's own listener is accepted for M4-S8.**
- M4-S8 tests the data flow between surfaces: MCP → sync → web, and web → sync → MCP. The relay through `web`'s `/mcp` route adds no data behaviour. M4-S1b's contract rows already prove the route's own rules (bearer, `Origin`, `MCP_PUBLIC`, timeouts, headers). A per-test `web` container or a relay-host seam in `deploy/web` would add cost and a test-only knob to a production file.
- **The gap this leaves** is one call over the full deployed path, with published images and `deploy/compose.yaml`. M5-AC10's release smoke gains that check: with `MCP_ENABLED=true`, `initialize` and `tools/list` through `web`'s `/mcp` with the bearer token answer on amd64 and arm64. Its negative control is the same request without the token, which gets 401. The user's M5-S6 step 5 repeats it against the real deployment.

**3. Q3: `Pacific/Kiritimati` is kept for both `MCP_TIMEZONE` and the browser's `timezoneId`.**
- UTC+14 with no DST is as far from every CI runner's zone (UTC) and from `Europe/Amsterdam` as a zone can be. A row that silently used the wrong zone on either side would be off by 13 to 14 hours, so it can't pass by accident. Amsterdam, DST included, is already covered by M2-AC5 and M4-S3's contract and `due` rows.
- The row must compute "tomorrow" in the chosen zone, not on the runner's clock. At UTC+14, "tomorrow" differs from the runner's for 14 hours of every day. QA's plan should state that explicitly, if it doesn't yet.

**Verification:** the M4-S8 rows (QA's `a7ad128`), which passed on arm64. The new M5-AC10 check is verified in M5-S5.

## Amendment R-S9 (2026-12-26, M4-S9 rulings)
QA's seven questions in `docs/test-plans/M4-S9.md` (RED `3fe78b7`, `2ae52bc`, `253a8e2`). Read against upstream at `cli-v3.7.1` and the product as merged. They cover the four gaps QA found: A1 (no audit line), B1 (built-in folders accepted as a parent), T1 (wrong JSON types written), and long lists. Q-S9-1, Q-S9-2 and Q-S9-4 confirm QA's defaults with precisions. Q-S9-3, Q-S9-5, Q-S9-6 and Q-S9-7 set new prechecks, and every one of them runs before `withApi` (R-M4 §4: nothing armed, no request), in both modes. stdio is covered wherever stdio serves the tool. None needs the user's decision.

**0. One precheck stage, in this order.** Every `tools/call` runs these checks on its arguments before `withApi`. The first failure answers `isError` with its text, which ends in ` Nothing was changed.`:
1. **types** (§5);
2. **string content**: NUL and unpaired surrogates (§6);
3. **lengths**: titles (§7) and lists (§3);
4. **built-in folder ids** (§2, R-S4 §7);
5. what already existed: `MCP_READ_ONLY`, the permanent-delete flag, and the sanitizer (R-S7), in their current order.

The stage is one module that reads the descriptor `tools/list` serves for the tool, so passthrough and fallback can't diverge. Its CPU cost is linear in the argument size.

**1. Q-S9-1: QA's bounds are confirmed. No size refusal is added below the 10 MiB request cap.**
- **Bounds:** any string field up to 1 MiB answers within 30 s, with the event loop stalling at most 5 s. A request at the 10 MiB cap answers within 60 s, stalling at most 10 s. The 7 MiB attachment stays within the cap bound. These replace R-S7 §6's fallback, which is not needed: the S7 fix measures about 0.6 s per MiB, and 6.2 s at the cap.
- **Why a 10 s stall is accepted.** It is linear and bounded by the transport cap. Only a bearer-token holder can cause it. MCP writes are serialised (R-S7 §1), and the writes limit bounds how often it can repeat. A 10 s stall keeps `/healthz` inside its probe window. Recorded in L35.
- **At each pin bump or sanitizer change,** `ac17-huge-*` and `ac17-cap-*` re-measure. If they exceed the bounds, R-S7 §6's fallback (refuse above a measured size, with a named text) becomes the fix. That needs no new ruling.
- **No test change.**

**2. Q-S9-2: the built-in folder ids are refused as a parent. QA's default.**
- These arguments refuse `c04f1c7c04f1c7c04f1c7c04f1c7c04f` (Conflicts) and `de1e7ede1e7ede1e7ede1e7ede1e7ede` (Trash), with R-S4 §7's text unchanged, in both modes and on stdio:
  - `create_note.notebook_id`;
  - `create_todo.notebook_id`;
  - `update_note.notebook_id`;
  - `create_notebook.parent_id`;
  - (already) `move_notebook`'s two arguments, and `rename_notebook`/`delete_notebook`'s `notebook_id`.
- **Reads are not refused.** A listing or search scoped to either id returns what upstream returns.
- The ids come from the one definition R-S4 §7 set, guarded by its contract row.
- **No test change.** The `ac17-builtin-*` rows already assert this.

**3. Q-S9-3: a list cap of 50, refused before `withApi`. Not a faster path.**
- **Why a cap.** Each new tag costs two sequential Data API writes (create, attach), and the CLI serves one request at a time. There is no batch route, so no faster path exists without upstream changes.
  - A 1000-tag call holds the MCP write lock and its `withApi` slot for minutes, and that also delays the next cycle's drain (ADR-0003 A7).
  - People tag notes with a handful of tags. 50 is far above real use and still bounded: about 7 s for 50 new tags, from QA's 134 s for 1000.
- **Where:** `manage_tags`'s tag list (add and remove alike, so the rule is one rule) and `create_todo.tags`, in both modes and on stdio. Duplicates count, as sent.
- **Text:** `<argument> has <n> items; at most 50 are accepted per call. Split the list into several calls. Nothing was changed.`
- **The constant** is ours (`maxListItems = 50`). It isn't an operator setting: nobody needs to raise it.
- **Test change for QA:** `ac17-array-*` assert the refusal for 1000 items, with no write (`/events`). The NEG is 50 new tags, accepted within 30 s with every tag attached. `manage_tags remove` with 1000 is refused too.

**4. Q-S9-4: the audit line. QA's shape, plus a `partial` result. It goes in the supervisor's log, and in stdio's stderr.**
- **Exact format,** one line per `tools/call` of a write tool (`write: true` in the tool table), written once the answer is known:
  `MCP audit tool=<name> result=<ok|refused|partial|error> ids=<-|id,id,…>`
- **`result`:**
  - `ok`: the answer is not `isError`;
  - `refused`: an `isError` from a precheck (§0), a read-only or flag refusal, the sanitizer, M4-AC22, a sync or shutdown refusal (R-M4 §2), or a refusal text of ours or upstream's `ToolError`;
  - `partial`: an M4-AC24 partial-success answer (R-S7 §2). Data changed, so the audit must say so;
  - `error`: `Internal error` and anything else.
- **`ids`:**
  - in argument order, every argument named `id` or ending in `_id` (nested ones included, for example `replace_text` has none) whose value is a 32-hex id;
  - then, for `ok` and `partial`, the id of the item the call created (the note for `create_note`/`create_todo`, the notebook for `create_notebook`, the resource for `attach_file`);
  - `-` when there are none. A value that isn't a 32-hex id is never written. Tag ids created by `manage_tags` are not listed: the note id names the change, and the line stays short.
- **Nothing else** goes on the line: no title, body, tag name, query, filename, argument value or error text. `<name>` is always one of our table's names, because the line is written only for a known write tool. Unknown tools are not audited: they write nothing.
- **Sink.** Server-side, it is the supervisor's log (stdout, through the server's `log`, which adds the time), so `podman logs` and the container's log rotation keep it with everything else. No separate file: a second sink would be a second retention and redaction policy, and the line holds no secret. stdio writes the same line to stderr, which MCP clients keep in their server logs. stdout is the JSON-RPC channel and must never carry it.
- **Not audited:** read tools, `sync_now`, `sync_status`, and requests that never reach a tool (rate-limited 429, auth 401/403, a malformed JSON-RPC request). The access line (`MCP POST … -> <status>`) already covers those.
- ADR-0008's audit bullet now points here.
- **Test change for QA:** `u-audit-parse` accepts `partial`. Add one row: an M4-AC24 partial success logs `result=partial` with the created note's id. Add one stdio row: a write over stdio puts exactly one audit line on stderr and none on stdout. The rest of the A1 rows stand.

**5. Q-S9-5: wrong JSON types are refused, for every tool, against the served schema.**
- The precheck validates each argument against the property's declared `type` in the descriptor `tools/list` serves (`string`, `integer`, `number`, `boolean`, `array` with its `items` type, `object`). `null` is accepted only where the schema allows it (for example `set_todo_due.due`). An `integer` must be a safe integer.
- Text: `Argument <name> must be <a string|an integer|…>. Nothing was changed.` `<name>` is the schema's property name, never the value.
- **Unknown arguments** keep their current rule: refused where the schema says `additionalProperties: false`, otherwise ignored.
- This covers upstream's passthrough tools too. Upstream coerces some values at the pin (an object `title` becomes `[object Object]`) and throws on others, and neither is acceptable. The served descriptor is the contract we publish to the client.
- **Test change:** none. `ac17-type-*` already assert this. QA may add a `boolean`/`integer` row.

**6. Q-S9-6: NUL and unpaired surrogates are refused in every string argument.**
- **NUL (U+0000):** upstream's own validation refuses NUL in any field (`upstream:packages/lib/BaseModel.ts:624-632` at `cli-v3.7.1`), but only on the REST and folder save paths. Its in-process `create_note` bypasses it, and the fallback's `POST` then `PUT` leaves a half-made note. Refusing it up front matches upstream's rule on every path. Text: `Argument <name> contains a NUL character, which Joplin can't store. Nothing was changed.`
- **Unpaired surrogates** (`!s.isWellFormed()`): they can't be encoded as UTF-8, so SQLite or the CLI would store U+FFFD instead. M4-S9's invariant "never stored changed" requires refusing them. Text: `Argument <name> is not valid Unicode (it has an unpaired surrogate). Nothing was changed.`
- Both apply to every string argument, read tools included (a search for a lone surrogate gets the same answer). Nested strings are checked too.
- **Test change for QA:** the `ac17-uni-*` rows with NUL or a lone surrogate assert the refusal and no write (`cliWrites`), instead of the invariants only. Other unicode rows (bidi, zero-width, combining) keep the invariants only: they are valid text and are stored as sent.

**7. Q-S9-7: title length is prechecked, and the half-made note is asserted in this story.**
- **Title length:** a `title` argument (notes, to-dos, notebooks, tags; `manage_tags` names counted per tag) longer than 4096 UTF-16 code units is refused. That is upstream's own limit and measure (`BaseModel.ts:620-623`, `title.length > 4096`), which today surfaces as `Internal error` on the paths that enforce it, and not at all on upstream's in-process `create_note`. Text: `<argument> has <n> characters; Joplin allows at most 4096. Nothing was changed.`
  - **Drift:** the constant is upstream's internal. A GUARD contract row at the pin posts a 4097-character folder title through REST and expects upstream's refusal. It fails if upstream changes the limit.
- **With §6 and §7,** neither known cause of a half-made note on create remains. So M4-S9 asserts that a refused create leaves no item: `ac17-uni-*` and the over-length rows gain `cliWrites` = 0.
- **Upstream's validation text is still not relayed** (R-M4 §2: no CLI or upstream error text except a `ToolError`). An unforeseen validation error stays `Internal error`, now audited as `error` (§4). No follow-up story is needed. If a new upstream validation appears at a bump, the bump reviewer adds a precheck.
- **Test change for QA:** the `cliWrites` assertions above, and the GUARD row. Q-S9-7's "no assertion on the text" becomes "assert §7's text" for the over-length rows.

**8. The shard map.** `tests/contract/m4-s9/` must be added to `.github/contract-shards.json` by the ci-cd-specialist (ADR-0007 A7). At 1.5–2.5 h on the Pi, it gets a shard of its own unless the measured x64 time fits under the 70 min re-shard trigger beside another folder. The completeness check stays the detection.

**Verification:** `docs/test-plans/M4-S9.md`'s rows with the changes above; the GUARD rows of §7 and R-S4 §7.

**R-S9 addendum (2026-12-26, QA's Q-S9-8 and seam P1).**
- **Q-S9-8: each `create_todo.tags` item gets the 4096-character check, as a `manage_tags` tag name does. QA's default.** A tag name is a tag's title, and upstream's limit applies to it on every path. The order stays §0's: the list cap (50) is checked before the per-item lengths. The text names the item in P1's form: `tags[3] has 5000 characters; Joplin allows at most 4096. Nothing was changed.`
- **P1: the argument path and the type words, exactly.**
  - **The path** starts with the top-level property name. Object members are added with `.<member>`, and array items with `[<index>]`, where the index is 0-based and in decimal. Examples: `title`, `tags[3]`, `replace_text.find`, `replace_text.replace`. (`replace_text` is an object in upstream's schema, `updateNote.ts:45`, so `replace_text[0].find` never occurs.) A member name is written as the schema spells it. Only schema-declared members are named; an undeclared member is refused by `additionalProperties: false`, or ignored, as R-S9 §5 says, never echoed.
  - **The type word** comes from the schema's `type`: `a string`, `an integer`, `a number`, `a boolean`, `an array`, `an object`, `null`. A union (`type: [..]`, or `anyOf`/`oneOf` of typed schemas) joins the words in the schema's order: with ` or ` for two, and with `, ` plus a final ` or ` for three or more. For example: `Argument due must be a string, an integer or null. Nothing was changed.`
  - **The first failing value is named,** in argument order and then depth first, so each wrong call gets exactly one text. The same path form is used in §6's texts (`Argument tags[3] contains a NUL character …`) and §7's.
  - **Test change for QA:** the rows may assert the exact text instead of a prefix.

**R-S9 addendum 2 (2026-12-26, QA's VERIFY: D7 and the cap stall on `ac17-cap-F`).**
- **D7: undeclared arguments are settled before §0's checks, so a value under one is never checked or named.** A new step 0 runs before §0's step 1:
  - **With `additionalProperties: false`** in the served schema, any undeclared top-level argument, or undeclared member of a declared object, refuses the call. Text: `<tool> doesn't take one of the arguments it was given; see its schema in tools/list. Nothing was changed.` The name is not echoed (R-S9 addendum P1). `attach_file`'s `path` keeps its own named text (M4-S5 I6), because `path` is a name we chose to explain.
  - **Otherwise** undeclared arguments are **dropped**. They are not forwarded to upstream's `/mcp`, not passed to the fallback, and not checked. Upstream ignores unknown arguments anyway, so dropping changes no result, and a value nothing reads can't do harm.
  - So `Argument an extra argument …` never occurs. The SE removes that path.
  - **Test change for QA:** rows that put a NUL, a lone surrogate or a wrong type under an undeclared argument assert either the step-0 refusal text (strict schema) or acceptance with nothing of the extra reaching the Data API or `/mcp` (dropped). Their control is the same value under a declared argument, which gets §5's or §6's text.
- **The cap stall: a per-call limit on note text of 4 MiB, refused before the sanitizer, in both modes and on stdio. It blocks M4-S9.**
  - **Why refuse rather than make it cheaper.** The sanitizer is already linear (about 0.5 s per MiB on the Pi), and parse, validate and save take as long again. The only way to remove the stall would be to move the sanitizer to a worker thread. That adds a concurrency surface to the security-critical path, and it leaves the save's own cost on the main thread. No real AI write needs a note body of megabytes. Larger content belongs in attachments (7 MiB, R-M4 §6). The current row fails one run in three, which makes CI unreliable, so the fix lands in this story.
  - **The limit.** The sum of the UTF-8 byte lengths of the sanitized text arguments in one call (`create_note.body`, `create_todo.body`, `update_note.body`, `append`, `prepend` and `replace_text.replace`) must be at most **4 194 304 bytes**. The constant is `maxNoteTextBytes`. It isn't an operator setting.
    - **How it was chosen:** the fallback's measured stall is about 1 s per MiB on the Pi (10.1 s worst at 10 MiB). 4 MiB therefore gives about 4 s against the 10 s bound, a margin of more than 2×, so jitter of the size seen (±0.5 s) can't cross it.
    - **At each pin bump or sanitizer change,** `ac17-huge-*` re-measures at 4 MiB. If the stall exceeds half the bound (5 s), the constant is lowered in that story.
  - **Where:** §0 step 3 (lengths), before the sanitizer and after the cheap type, NUL and surrogate checks (3–18 ms at 10 MiB, measured).
  - **Text:** `The note text in this call is <n> bytes; Notestead accepts at most 4194304 bytes of note text per MCP call. Split it into several calls, for example update_note with append. Nothing was changed.`
  - **R-S9 §1's bounds become:**
    - 1 MiB in any string field within 30 s, stall ≤ 5 s (unchanged);
    - note text at the 4 MiB limit, accepted and stored exactly, within 60 s, stall ≤ 10 s;
    - a request at the 10 MiB cap is refused by the limit within 30 s, stall ≤ 5 s, no item created;
    - the 7 MiB attachment is unchanged (not sanitized text; within 60 s, stall ≤ 10 s).
  - **Test change for QA:** `ac17-cap-P` and `ac17-cap-F` assert the refusal text, `cliWrites` = 0 and the new stall bound at the cap. Add the NEG at exactly 4 194 304 bytes (accepted, stored exactly, within the 10 s stall) and at 4 194 305 bytes (refused). L35 states the limit.

**R-S9 addendum 3 (2026-12-26, QA's final VERIFY: F2 and F1).**
- **F2: the audit line's `ids` come only from declared arguments,** the ones that survive addendum 2's step 0. QA's suggestion is adopted, and R-S9 §4's "every argument named `id` or ending in `_id`" is read as "every **declared** argument". An undeclared argument is never read by the tool, so its value names nothing the call touched, and logging it would let a caller plant ids in the audit trail.
  - This holds whatever the result. In a strict-schema refusal at step 0, the line still lists the declared ids only (or `-`).
  - **Test change for QA:** the contract audit judge expects no id from an undeclared argument. Its control is the same 32-hex value under a declared `*_id`, which is listed.
- **F1: QA's order is confirmed.** `attach_file`'s `path` check belongs to step 0 (undeclared arguments), and step 0 runs before every §0 check, NUL and unpaired surrogates included. A `path` argument is therefore refused with M4-S5 I6's text whatever its value holds. The value is never inspected, named or echoed. `pc-path-*` stand as written.

