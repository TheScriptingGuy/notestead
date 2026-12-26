# notestead-mcp

The Notestead MCP server (ADR-0004). `createMcpServer` is the streamable-HTTP handler the headless supervisor mounts at `/mcp`.

## Tools
The tools: `search_notes`, `read_note`, `read_image`, `list_notebooks`, `list_tags`, `create_note`, `update_note`, `delete_note`, `manage_tags`, `create_notebook`, and the to-do tools below.
Each is answered by upstream's `/mcp` (after the supervisor captured its `tools/list`; `MCP_PASSTHROUGH`, see the headless README) or by the REST fallback, which
uses the Data API only. Upstream's semantic search and editor tools are never served. Every tool carries our annotations, with `openWorldHint: false`.

- **To-do tools** `create_todo {title, body?, notebook_id?, due?, tags?}`, `set_todo_due {note_id, due}` and `set_todo_completed {note_id, completed}` are our own REST tools on every
  transport and in every mode (upstream's `/mcp` has no to-do tool at the pinned CLI, so nothing is forwarded). `due` is ISO-8601 with an offset (always honoured), ISO-8601
  without one (read in `MCP_TIMEZONE`, default the process's zone, i.e. `TZ`; `NOTESTEAD_TIMEZONE` on stdio), or epoch milliseconds. A time in a DST gap moves forward, one in an
  overlap takes the earlier instant, and a date without a time is refused. A past due date is accepted with `warning: due date is in the past; no alarm will fire`; a future one on a
  completed to-do carries `warning: the to-do is completed; no alarm will fire unless it is reopened` (one warning at most). `set_todo_due` with `null` clears the date and turns a
  plain note into a to-do otherwise; `set_todo_completed` refuses a note that is not a to-do. `create_todo` makes the note (title, notebook, to-do flag and due date by
  `POST /notes`), then writes the body, then attaches the tags; a failure after the note exists says what exists and how to finish, and keeps the note.
- **Notebook, tag and ordering tools** `rename_notebook {notebook_id, title}`, `move_notebook {notebook_id, parent_id}` (`""` or `null`: the top level), `delete_notebook {notebook_id, permanent?}`,
  `list_all_tags`, `rename_tag {tag_id, title}`, `delete_tag {tag_id}` and `reorder_note {note_id, before_id | after_id}` are our own REST tools on every transport (upstream's `/mcp` has none of them).
  `list_all_tags` lists every tag, those without notes included; `list_tags` lists only tags that have a note. `delete_notebook` moves the notebook, its notes and its sub-notebooks to the trash;
  `permanent: true` and `delete_tag` (tags have no trash; the tag is first removed from its notes, which are kept) work only with `MCP_ALLOW_PERMANENT_DELETE=true` on the server
  (`NOTESTEAD_ALLOW_PERMANENT_DELETE=true` for stdio), and both delete tools carry `destructiveHint: true` either way. `move_notebook` refuses a move into the notebook itself or its
  sub-notebooks, and the top of a share. A trashed notebook is "not found". Joplin's built-in Conflicts and Trash folder ids are refused by the notebook tools. `reorder_note` places a note
  within its notebook's custom order (`order`, newest first), renumbers notes that tie, keeps every note's updated time, and refuses notes of different notebooks.
- **Attachment, trash, revision and conflict tools** `attach_file {note_id, filename, mime, content_base64, insert?}`, `list_trash {limit?, cursor?}`, `restore_from_trash {id}`,
  `list_note_revisions {note_id, limit?, cursor?}` and `list_conflicts {limit?, cursor?}` are our own REST tools on every transport (upstream's `/mcp` has none of them).
  `attach_file` takes the file's content as standard base64, never a path (an argument named `path` is refused), creates the attachment with `POST /resources` and adds `![filename](:/id)` to the
  end (`insert: "append"`, the default) or the start of the note with `PUT /notes/:id`. The file is limited to `MCP_MAX_ATTACHMENT_BYTES` decoded bytes (default and maximum 7 MiB, 7340032;
  `NOTESTEAD_MAX_ATTACHMENT_BYTES` for stdio). `mime` is only checked for its `type/subtype` shape: Joplin stores the type its file name's extension gives, and the result reports it. If the attachment is
  created but the note can't be changed, the result says so and how to add the link. `list_trash` lists trashed notes and notebooks (newest deletion first); `restore_from_trash` restores a note
  with its trashed notebooks (the notes trashed with them stay in the trash) or a notebook with everything trashed inside it, and a note whose notebook no longer exists goes to a notebook called
  "Restored items". Emptying the trash is not available through MCP: do it in a Joplin app. `list_note_revisions` lists a note's revisions, metadata only; revisions come from Joplin apps (the
  headless service makes none), and restoring a revision is not supported. `list_conflicts` lists conflict copies without their text; `read_note` reads a copy (the result says `is_conflict`
  and names `conflict_original_id`) and `delete_note` sends it to the trash. The three lists return `{items, next_cursor}` (`limit` 1 to 100, default 50; `next_cursor` is `null` on the last page).
- **Sync tools (the supervisor's `/mcp` only; stdio lists neither):** `sync_status` returns the supervisor's `/status` body (`cycle` and `lastSync.cycle`
  included). `sync_now {wait?}` runs, or joins, one sync cycle (the scheduler's 30 s spacing applies) and, with `wait` true (the default), answers when that
  cycle ends with `{"state":"done","cycle","startedAt","finishedAt","result","error"?}`, a failed cycle included. After `MCP_SYNC_WAIT_MAX` (default 90 s) it answers
  `{"state":"running","cycle":N}` and the cycle goes on; with `wait` false it answers that at once. Cycle N is done when `lastSync.cycle >= N`. Neither is a write
  tool: both stay listed under `MCP_READ_ONLY`, neither counts toward the writes limit, and they answer during a cycle without waiting for the Data API.
- **Write results (HTTP only):** every successful write tool result ends with one more text item `{"synced":false,"next_sync_eta":"<ISO-8601>"}`: the time the
  scheduler will start the cycle that carries the write. Errors, read tools and stdio have no such item.
- `delete_note` moves the note to the trash; there is no permanent delete.
- A note or notebook that reads `encryption_applied: 1` (decryption has not succeeded yet) is refused by the tools that would act on it, and the lists say
  how many listed items are still encrypted (M4-AC22).
- A refusal of the gate during a sync cycle is a tool result with its own text and `Nothing was changed.`; any other failure is `Internal error`.
- `read_image` on an attachment that is still encrypted says so (M4-AC22) in both modes; on the headless server it waits for an attachment whose file is still being downloaded.
- The REST fallback's `read_image` returns the original PNG, JPEG, GIF or WebP up to 5 MiB, unresized; `resolution` is ignored.
- The fallback sends `POST /notes` metadata only and the body by `PUT /notes/:id`. The Data API client refuses any `POST /notes` that carries `body`, `body_html`,
  `image_data_url` or `base_url` (that route downloads the files it names).
- **Note bodies are checked** (ADR-0008, M4-AC7) in `create_note`'s `body` and in `update_note`'s `body`, `append`, `prepend` and `replace_text.replace`, on every transport.
  Only targets are judged: `:/<resource id>` items and `#anchors` are always allowed; `https:` links are allowed; `https:` images and embeds (everything the renderer
  fetches: `![]()`, `<img>`, `<iframe>`, `<video>`, CSS `url()`, ...) load only with `MCP_ALLOW_REMOTE_LINKS=true` on the server (`NOTESTEAD_ALLOW_REMOTE_LINKS=true` for stdio).
  `file:`, `data:`, `http:`, `javascript:`, `//`, relative paths and every other scheme (`mailto:` and `joplin://` included, for now) are refused, in any case, spelling or
  encoding (ADR-0003 A16's normaliser), and the result names the target. A partial `update_note` is judged on the body it makes, and only on targets it adds; a full `body` is
  judged whole, so keep a target the note already has with `append`, `prepend` or `replace_text`. Reference definitions (`[label]: target`, also inside a blockquote or list, with the target on the next line) are read as images unless only links use them. Text inside code that looks like a link or image is judged too and can be refused. Write tools run one at a time inside the process.
- A write tool that fails after one of its requests succeeded says what exists and how to finish (`create_note`: the note was created, call `update_note`; `manage_tags`: which
  tags were changed). It never says `Nothing was changed.` then, and the half-made note is kept (a tag created but not attached counts as a change).

## Limits and the audit line (M4-S9, ADR-0004 R-S9)
Every `tools/call` goes through one argument check before anything is written, on every transport. A refused call says why, and always ends in `Nothing was changed.`
- **Types:** an argument must have the type the tool's schema (in `tools/list`) declares; the text names the argument (`Argument tags[3] must be a string.`). A string with a NUL character or an unpaired surrogate is refused.
- **Undeclared arguments:** where the schema has `additionalProperties: false`, an argument the tool doesn't declare refuses the call (the text doesn't repeat it); otherwise it is ignored. `attach_file` never takes a `path`.
- **Titles:** at most 4096 characters (Joplin's own limit): note, to-do, notebook and tag titles, and each tag name.
- **Lists:** at most 50 items per call in `manage_tags` `add` and `remove`, and in `create_todo` `tags`. Split longer lists into several calls.
- **Note text:** at most 4 MiB (4194304 UTF-8 bytes) per call in total over `body`, `append`, `prepend` and `replace_text.replace`. For more, make several calls (for example `update_note` with `append`); files go in attachments (up to 7 MiB).
- **Built-in folders:** Joplin's Conflicts and Trash folder ids are refused as a notebook or parent of a new or moved note or notebook.
- **Audit line:** every call of a write tool writes one line `MCP audit tool=<name> result=<ok|refused|partial|error> ids=<-|id,id,...>`. `ids` holds only the 32-hex `id` and `*_id` arguments the tool declares, then the id of the item the call created; it never holds a title, text, tag name, query, file name or any other value. `partial` means the call changed something and then failed. Reads, the sync tools and requests refused before a tool runs (401, 403, 429, malformed) write none. On the headless server the line goes to the supervisor's log (stdout, with its time stamp, so `podman logs` shows it); `notestead-mcp` writes it to stderr and never to stdout.

## stdio: `notestead-mcp`
Notestead for Joplin (unofficial; not affiliated with Joplin or JOPLIN SAS). Runs the server over stdio against a Data API you already have (desktop Joplin's, or the headless gateway from the LAN).

Install and run it from npm (Node 22 or later); an MCP client's configuration runs the same command:

```
NOTESTEAD_DATA_API_URL=http://127.0.0.1:41184 NOTESTEAD_DATA_API_TOKEN=<token> npx notestead-mcp
npx notestead-mcp --help      # the variables
npx notestead-mcp --version
```

Any other argument exits 64. The package is one bundled JavaScript file (`dist/notestead-mcp.js`, built from this folder's TypeScript by esbuild when the package is packed) with two runtime dependencies, `@modelcontextprotocol/sdk` and `entities`; `serverInfo.version` is the package's version. In this repository the headless service still runs the TypeScript sources.

| Variable | Meaning |
|---|---|
| `NOTESTEAD_DATA_API_URL` | Required. `http(s)://host[:port]` with an optional plain path prefix; no query, fragment, user info or backslash (a trailing `/` is removed). |
| `NOTESTEAD_DATA_API_TOKEN` | The Data API token. Exactly one of this and the file variable. |
| `NOTESTEAD_DATA_API_TOKEN_FILE` | A file holding the token; exactly one trailing newline is removed. |
| `NOTESTEAD_DATA_API_TIMEOUT` | Whole seconds a request to the Data API may take (digits only, 1 to 600, default 120; any other value exits 64). A request that gets no complete answer in time is aborted, and the call answers an error that names the server's address, says the call may or may not have been applied, and tells you to read before you retry a write. |
| `NOTESTEAD_TIMEZONE` | The IANA zone a `due` without an offset is read in (`Europe/Amsterdam`; no abbreviations or spaces). Unset or empty is the process's zone (`TZ`); `MCP_TIMEZONE` is not read on stdio. Any other value exits 64. |
| `NOTESTEAD_ALLOW_PERMANENT_DELETE` | `true` lets `delete_tag` and `delete_notebook {permanent: true}` run (`false` by default; `MCP_ALLOW_PERMANENT_DELETE` is not read on stdio). Any other value exits 64. |
| `NOTESTEAD_MAX_ATTACHMENT_BYTES` | The largest file `attach_file` accepts, in decoded bytes (digits only, 1 to 7340032, default 7340032, which is 7 MiB; `MCP_MAX_ATTACHMENT_BYTES` is not read on stdio). Any other value exits 64. |
| `NOTESTEAD_ALLOW_REMOTE_LINKS` | `true` lets bodies hold `https:` images and embeds (`false` by default; `MCP_ALLOW_REMOTE_LINKS` is not read on stdio). Any other value exits 64. |

stdio serves the REST fallback only and never calls `/mcp`. The URL may have a plain path prefix; a backslash anywhere in it is refused. A Data API that cannot
be reached, or that refuses the token, is a tool result that names `NOTESTEAD_DATA_API_URL` or `NOTESTEAD_DATA_API_TOKEN` (never the token). When stdin ends,
the answers in flight are written, then the process exits 0.

A missing or bad value exits 64 before stdin is read, with one stderr line naming the variable (never the value). There is no start probe, so it starts
before Joplin does. stdout carries the protocol only. The bin is TypeScript run by Node's type stripping; a published package needs a JS build.
