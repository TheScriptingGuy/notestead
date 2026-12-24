# Review M4-S1b r2: the stdio URL path prefix and the client's dot-segment guard

Verdict: APPROVE

Scope: the change since my r1 (`2eb37f5`), at head `27a4ded`. That is the merge of ADR-0004 R-S1b §6 (`437c944`), QA's RED3 (`1e569bf`), the SE's fix `f7e6258` and QA's VERIFY2 (`27a4ded`). CI on `f7e6258` was still running, and the x64 result is still to come from the coordinator.

The fix does what R-S1b §6 asks. The parser judges the raw text, the client re-checks the prefix after building the URL, and the in-container no-prefix path is unchanged. I found no blocker and no major. One minor edge in the parser (a backslash in the authority) is below.

## Code findings

### Checked and sound
- **Parsing works on raw text (`stdioConfig.ts`).** `new URL` folds `\` into `/` and resolves dot segments, so the code takes the text after the authority from `raw` itself and applies the rules to that. The prefix must match `(/[A-Za-z0-9._~-]+)*` and no segment may be `.` or `..`. Percent-encoding, `//` and a backslash in the path are all refused. A leading space in the value makes the regex miss, so the whole URL falls into the prefix check and is refused: it fails closed. The returned value is `origin + prefix`, and one trailing `/` is removed.
- **The client (`data-api-client/src/index.ts`).**
  - The URL is joined as text (`<origin><prefix><path>`), never by `new URL(relative, base)`, which resolves dot segments and `//host`.
  - `hasEscape` refuses a dot segment in any spelling (`.`, `..`, `%2e`, `%2E`, `.%2e`) and any `%2f` or `%5c`. That closes up05's live bug, where `/../mcp` would have left the prefix.
  - The base prefix is read from the raw `baseUrl` text, and must equal `URL`'s own pathname, so a `\` or dot segment in the base is caught by the mismatch.
  - After building, `url.origin` must equal the base origin and `url.pathname` must start with `<prefix>/`. This is belt and braces, and it catches anything the text checks missed.
  - A `token` in the caller's query is still refused, and the token is still appended last.
- **Nothing echoes a value or a token.** Every error is a fixed sentence. The tests assert that the message names `NOTESTEAD_DATA_API_URL` and does not repeat the prefix or the `%2F`. The client's own log lines are unchanged: method, path, status, no query.
- **The in-container no-prefix path is unaffected.** With `http://127.0.0.1:41184`, the raw prefix is empty and equals the base pathname with its trailing slash removed, so `buildUrl` gives `http://127.0.0.1:41184/notes?token=tk`. I ran it, and a trailing-slash base and `http://h:1/api` work as the tests say. No code in the supervisor or the HTTP server changed.
- **Tests.**
  - The in-package tests (`index.test.ts`, `stdioConfig.test.ts`) have positive and negative rows. `up01` to `up06` (QA's) cover the prefix, the dot segments, the escaped slash and a query-string control.
  - I ran `packages/data-api-client`, `packages/mcp`, `tests/unit/m4-s1a` and `tests/unit/m4-s1b`: 13 suites, 86 tests, all pass.

### Minor
- **m1 (minor): a backslash in the authority silently drops the path.** `http://h:8080\api` is accepted, and `parseDataApiUrl` returns `http://h:8080`. The authority regex `[^/]*` swallows `\api` as part of the host, but `URL` folds the `\` into a `/`, so the user's `/api` vanishes without an error. I ran it: `http://h:8080\api` gives `http://h:8080`. This is not a security problem, because the origin is still the one the user wrote and the client then sends to the root, so the first call fails with a clear 404. It breaks the "refuse, don't guess" rule, though. Expected fix: refuse any backslash anywhere in the raw value, or end the authority at `[/\\]`. Add a row to `stdioConfig.test.ts`. The client already refuses this case (`http://h\api` throws), so only the parser needs it.

## Process findings
- **P1 (pass), the deviation is now listed.** The worklog's "ADR deviations" section is updated to record the stdio path rule and its ruling, which resolves my r1 P1.
- **P2 (pass), test-first.** QA's RED3 `1e569bf` precedes the SE's `f7e6258`, and up05's finding of a live bug (dot-segment paths sent through to `/mcp`) is an example of the RED step paying off. The ruling came from the architect (R-S1b §6) before the SE touched code.
- **P3 (pass), ownership.** The SE changed only `packages/**` (tests there are allowed) and the worklog. QA's VERIFY2 added `up06` for the `%2f` and `%5c` refusal.
- **P4 (note).** QA's evidence is arm64 (Pi): jest 1625, lint, T04, contract 19/19. CI x64 is pending.

## Verification
- Read the diff `2eb37f5..HEAD` for `packages/data-api-client`, `packages/mcp`, and the R-S1b §6 text.
- `corepack yarn jest packages/data-api-client packages/mcp tests/unit/m4-s1a tests/unit/m4-s1b`: 13 suites, 86 tests, pass.
- Ran the parser and the client by hand on edge inputs (backslash in the authority, uppercase scheme, trailing slash, no prefix). Results are in m1 above.
- I did not run the contract suite or lint (heavy). I read QA's results.
