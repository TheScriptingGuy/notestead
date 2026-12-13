# ADR-0013: Every JSON request body we send to a Joplin Data API is pure ASCII (non-ASCII escaped as `\uXXXX`), because upstream's `ClipperServer` corrupts multi-byte UTF-8 split across request chunks

## Status
**Accepted** by the user on **2026-12-12** (O12, ARCHITECTURE §14.3): the recommended option of the brief (M2.md, M2-S11, "F1 decision brief", option 3), ASCII-only JSON request bodies from our clients and the gateway, plus U28 filed by the user (optionally with the one-line fix). **No `patches/` entry.** Proposed by the architect the same day (M2-S11 Finding F1; spike [S7](../spikes/S7-data-api-utf8-bodies.md)).

Applied in: M2-AC21 (reworded) and M2-AC40 (the upstream canary and the escaped path) in M2-S11; M4-AC19 (the encoder in `packages/data-api-client`) in M4-S1; M3-AC17 (the gateway's re-escaping) in M3-S6; L27 and U28 in ARCHITECTURE §9 and §10.

## Context
- **The defect (L27, upstream draft U28).** The CLI's Data API, which is upstream's `ClipperServer`, collects a `POST`/`PUT` body with `body += data` per `data` chunk (`upstream:packages/lib/ClipperServer.ts:266-267` at `v3.7.21`; the same in CLI 3.7.1 and on `dev` at `90c26416d`). A UTF-8 sequence split between two chunks becomes U+FFFD. A 1 MiB non-ASCII note body is stored with roughly 2 to 35 characters replaced. The change then syncs to every device. The web app's own edits are not affected, because they never pass through the CLI's HTTP server.
- **Where it reaches** (S7, measured against the pinned CLI): `POST /notes` and `PUT /notes/:id` (0 of 24 large non-ASCII bodies stored intact per run), and upstream's `/mcp` `tools/call` for `create_note` and `update_note` (0 of 2), so both halves of ADR-0004 (REST gap tools and the upstream passthrough) are affected. `multipart/form-data` is not affected (`multiparty` uses a `StringDecoder`).
- **Who sends bodies to a Data API in our design:**
  - `packages/data-api-client` (ADR-0004 §3), used by the MCP server for its gap tools and its upstream `/mcp` forwarding, over HTTP to the headless CLI, and in stdio mode to **desktop Joplin's** Data API, which is the same `ClipperServer`.
  - The opt-in **Data API gateway** (M3-S6, ADR-0003/0008), which forwards third-party clients' bodies to the CLI. With the gateway off, nothing outside the headless container can reach the CLI's port (`127.0.0.1` in its own network namespace, ADR-0008).
  - Our **test harness** (`tests/**`, QA's REST helper).
- **Every route consumes the body only through `JSON.parse`** (S7 evidence 2: `notes.ts:508`, `:556`/`Api.ts:216`, `:579`, `Api.ts:287`, `mcp.ts:30` at `v3.7.21`). Two bodies that parse to the same value are therefore treated identically, including by the `file:` media download of `POST /notes`, which acts on the parsed object.
- **A pure-ASCII body can't be corrupted by per-chunk decoding**, because every byte is a whole character. JSON lets any character inside a string be written as `\uXXXX`, with astral characters as a surrogate pair. S7 proved the round trip for every Unicode scalar value and stored 52 of 52 large bodies intact through the real CLI, with the raw path as the negative control (0 of 52).

## Decision
1. **One encoder, in `packages/data-api-client`:** `toAsciiJson(value) = JSON.stringify(value)` with every UTF-16 code unit from U+0080 to U+FFFF replaced by `\u` and four lowercase hex digits. Every `POST`/`PUT` with a JSON body that the client sends, to the CLI or to desktop Joplin, uses it, with `Content-Type: application/json`. No other serialiser is allowed for request bodies (a unit test fails if the client's send path stops using it). Multipart requests (`POST /resources`) are unchanged.
2. **The MCP server** sends everything through that client, including the JSON-RPC envelope it forwards to upstream `/mcp`. It never forwards an AI client's raw request bytes.
3. **The gateway (M3-S6), when enabled,** buffers each non-multipart `POST`/`PUT` body completely, decodes it once as UTF-8, and forwards it with every non-ASCII character escaped as `\uXXXX` (the lexical form). It doesn't re-serialise: non-ASCII can only appear inside JSON strings, so the parsed value is unchanged, and a body that isn't JSON stays exactly as invalid as before (S7 evidence 4). It already buffers `POST /notes` for the `file:` guard (M3-AC12), and this rule extends the buffering to all non-multipart writes. So third-party gateway clients get the fix too.
4. **The test harness** creates notes through the same encoding (its own helper in `tests/**`; QA's choice whether to import ours). The raw path stays tested as characterised upstream behaviour (a canary), so the day upstream fixes U28 is visible.
5. **Upstream first:** the user files **U28** (draft in ARCHITECTURE §10.1), optionally with the one-line PR. **No `patches/` entry.**
6. **When U28 ships at a pin bump:** the canary fails loudly, L27 is retired at that bump's review, and the encoder **stays**. It is harmless, and the stdio mode also talks to desktop versions older than the fix.

## Alternatives considered
- **Reuse upstream as-is, and wait for U28.** No code of ours. But until a pin bump brings the fix, every long non-ASCII note written by our MCP server is silently changed and synced to every device, and M2-AC21 can't pass as written. The CLI is published on npm about once per minor (3.4.1, 3.5.1, 3.6.2, 3.7.1 on 2026-09-07; npm registry, 2026-12-12), so a fix probably arrives only with a 3.8 CLI. Our pin moves to 3.8 only when the user's server and clients do (ADR-0005). The desktop targets of stdio mode would keep the defect for as long as users run old versions. **Not enough on its own;** it stays part of the decision (point 5).
- **A `patches/` entry on `@joplin/lib` in the headless image** (`Buffer.concat` or `request.setEncoding('utf8')` in `ClipperServer.js`, applied with yarn's `patch:` protocol from `patches/`). It fixes every caller of the headless CLI, including third parties when the gateway is off. But:
  - "Reuse, never fork" allows a patch only when it is unavoidable, and this one is avoidable (this ADR).
  - It needs a patch mechanism we don't have yet (`patches/` holds only its README), an ADR-0003 amendment (we would no longer run the published CLI unmodified), an ADR-0005 rule that a bump fails while the patch no longer applies to the new compiled JavaScript, and its own proof (I01/I01b green with the patch, red without).
  - It doesn't help stdio mode against desktop Joplin.
  - Rejected as the primary fix. It remains the fallback if a body is ever found that can't be escaped, or if upstream starts reading the raw text.
- **Monkey-patching Node's `http` in the CLI process** (a `--require` preload that calls `setEncoding('utf8')` on every request). It is a patch in disguise, invisible in `patches/`, and depends on Node internals. Rejected.
- **Sending notes as `multipart/form-data` with a `props` field** (S7: stored intact). It works today, but upstream documents multipart for `/resources` only, `/mcp` and other routes would route through it untested, and it changes how upstream parses every write. Rejected; escaped JSON stays on the documented path.
- **Limiting body sizes or splitting notes.** That changes the user's data model and still corrupts bodies near the chunk size. Rejected.

## Consequences
- Our clients' long non-ASCII writes are stored exactly. Third-party callers are protected only through the gateway. With the gateway off they can't reach the CLI at all; a process inside the headless container (only ours) or someone with `podman exec` could still hit the raw path.
- Request bodies grow: about ×2 for non-ASCII BMP text, about ×2.4 for astral-heavy text, nothing for ASCII. This happens on loopback (MCP → CLI) or on the gateway's internal hop only. Public-facing limits (L16, the MCP payload caps) apply to the client's original request and are unchanged.
- One more rule for the gateway (buffer every non-multipart write) and one invariant for `packages/data-api-client`.
- L27 stays in ARCHITECTURE §9 for users of desktop Joplin's Data API with other tools, and for the raw path, until U28 ships.

## Upgrade impact
- At every bump, the canary (the raw path; QA's re-planned M2-S11-I01/I01b) shows whether upstream has fixed U28. Its failing means "fixed": the architect retires L27 and the canary at that bump's review. Nothing breaks for us either way.
- If upstream ever reads a body other than through `JSON.parse` (a new route, a raw-text consumer), the escaped-path tests catch a difference only on the routes they cover. The `rest-shape` and MCP contract suites cover the write routes we use.

## Verification
- **Spike S7** (done): 52 of 52 large non-ASCII bodies intact through the pinned CLI with the encoding, 0 of 52 without; exact for all 1 112 064 scalar values.
- **Criteria (QA plans, SE implements):** M2-AC40, M4-AC19, M3-AC17 and the reworded M2-AC21.
  - unit: the encoder on a table of BMP, astral, lone-surrogate, control, quote, backslash, U+2028/U+2029 and already-escaped inputs (the output is ASCII and `JSON.parse` returns the input), plus a check that the client's send path uses it;
  - integration: the escaped path through the pinned CLI on `POST /notes`, `PUT /notes/:id` and `/mcp` `create_note`, with the raw path as the negative control and canary (M2-AC40 for `POST /notes`; M4-AC19 for the client's routes);
  - contract (M3-S6): a third-party raw UTF-8 body through the gateway stored intact, and the same body sent directly to the CLI corrupted (NEG);
  - E2E: M2-AC21 as reworded (2026-12-12).
