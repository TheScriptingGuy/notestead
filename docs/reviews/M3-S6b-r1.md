# Review M3-S6b r1: gateway write hygiene (M3-AC12, M3-AC17)

Verdict: CHANGES_REQUESTED

Reviewed `main..HEAD` at `59f38ef`, S6b commits `601502c`..`59f38ef`. The caps, buffering, escaping, logging and process are sound. The `file:` guard has a bypass. A body of ``![](file\:///etc/passwd)`` passes it, and upstream turns that into `file:///etc/passwd` and copies the file into the note. That is the exfiltration the guard exists to stop, so this is a blocker. The fix is one line plus a test.

## Code findings

### B1 (blocker) `packages/headless/src/gateway.ts` `fileGuardRefusal`, normalisation: a backslash-escaped colon is not seen
**Problem.**
- Upstream extracts media URLs from Markdown with markdown-it (`markdownUtils.extractFileUrls`, with `validateLinks`, which allows `file:`).
- markdown-it processes backslash escapes in link destinations, so `file\:///etc/passwd` becomes `file:///etc/passwd`.
- `downloadMediaFile` then reads `urlProtocol` as `file:`, which is allowed, and `fsDriver().copy`s the path into a resource.
- A14 §7's normalisation is HTML decoding, `%20/%28/%29`, then tab/LF/CR removal. It never removes the backslash, so the text still holds `file\:` and the `includes('file:')` test is false.

**Evidence.**
- I ran upstream's markdown-it (13.0.2, in the S1 spike tree) with `validateLink` permissive, as `markdownUtils.ts:84` does:
  - ``![](file\:///etc/passwd)`` gives `['file:///etc/passwd']`.
  - So do ``![](<file\:///etc/passwd>)`` and the reference form ``[r]: file\:///etc/x``.
  - `file&colon;///`, `file&#58;///` and `%20file:` are also extracted, and those the guard does catch.
- I ran the guard's exact normalisation (the `entities` decodeHTML 4.5.0 in the tree) over the same strings. `file\:///etc/passwd` returns **false**, so it is not refused. `file:///`, `file&colon;`, `file&#x3a`, `fi<LF>le:` and `%20file:` return true.
- I did not run the CLI end to end (heavy job). Upstream's code path (`notes.ts:262-280`) is unambiguous: after `unescapeLinkUrl` a `file:` URL is copied.

**Failure scenario.**
- A gateway-token holder, or a prompt-injected AI client, sends `POST /api/notes {"title":"x","body":"![](file\\:///data/profile/database.sqlite)"}`.
- The guard answers nothing and the CLI copies the profile database into a resource that the same client can read. The plaintext secrets, including the sync password, are exfiltrated.
- This is the case CLAUDE.md names.
- `base_url` has the same route. upstream prepends it to relative URLs in the Markdown string before parsing, so ``base_url: "file\:///etc"`` with body ``![](passwd)`` gives the same URL. It is also a guarded field and the same fix covers it.

**Expected fix.**
- Treat a backslash as removable: add `.replace(/\\/g, '')`, or `/\\([!-/:-@[-`{-~])/g -> $1`, to the normalisation. Removing every backslash is the fail-safe choice, since extra refusals only cost a `PUT`.
- Run it before the `file:` test. Place it after `decodeHTML`, since `&#92;` decodes to a backslash and markdown-it decodes entities in the destination before unescaping.
- Ask QA for `fg*` rows covering `file\:` in `body`, in `base_url`, in `<…>` destinations and in reference definitions, with a negative control.
- Ask the architect to add the backslash to ADR-0003 A14 §7's list. The ADR omits it, and the omission is why neither QA's tests nor the SE's build caught it.

### M1 (minor) `gateway.ts` bottom, `void readBody(req, res, cap).then(...)`: no rejection handler
If anything in the `.then` body threw (an escaping or guard exception, which is unlikely), the result is an unhandled rejection. Node's default then ends the supervisor process, and the client gets no 500. `queue` has its own `.catch`, but this chain does not. Add `.catch` that logs through `options.log` and answers the fixed 500.

### M2 (nit) `gateway.ts`: the `queue` function's inner comment is mis-indented (`// Ours, not the CLI's…`)
Lint passes, but the indentation is wrong after the re-nesting.

### Checked and found correct
- **Normalisation order and decoder.** `decodeHTML` first handles numeric references with or without `;` and named references, including `&colon;`, `&Tab;` and `&NewLine;`. The `%20/%28/%29` replacements are case-insensitive, and tab/LF/CR are stripped last. The check is case-insensitive. Markdown-it and WHATWG both leave `f%69le:` as an invalid scheme, so that one is not a bypass. The decoder is a superset of markdown-it's.
- **JSON handling.** `JSON.parse` of the same UTF-8 text gives later-wins duplicates, as upstream does. Non-string values are checked as their JSON text, and a value that cannot be stringified is refused with 400 (A15 §5). Unparseable and non-object bodies are forwarded, as ruled. `null` and arrays are forwarded: upstream throws or reads none of the four fields.
- **Multipart to `/notes`.** It is refused with 400 while the guard is on. The multipart test is `startsWith('multipart/form-data')`, the same case-sensitive `indexOf(...) === 0` as `ClipperServer.ts`, so the two agree. With `GATEWAY_ALLOW_FILE_URLS=true` it is forwarded byte for byte.
- **Guard scope.** It covers every `POST` under `notes`, any Content-Type. `PUT` never downloads. The `http(s):` residual is accepted in A15 (L32).
- **`escapeJsonBody`.**
  - It is lexical, per UTF-16 code unit, so surrogate pairs become two valid `😀`-style escapes.
  - Even runs of backslashes before a non-ASCII character are escaped. An odd run is left alone, so an invalid `\é` stays invalid (`es03`).
  - It never changes what `JSON.parse` returns for valid JSON.
  - It runs after the guard, and only for non-multipart `POST`/`PUT`.
- **Caps.**
  - The cap counts received bytes before escaping.
  - A `Content-Length` over the cap gets 413 with `Connection: close` before any read.
  - A chunked body is cut by `readBody` once it passes the cap.
  - The cap is 10 MiB for `notes` or any non-multipart body, 100 MiB for other multipart.
  - Nothing reaches `withApi` before the body is whole (N3 from r2 is met). `clientGone` is checked after `end` and again inside `forward`.
  - `forward` sends the buffered length, so chunked and escaped bodies carry a correct `Content-Length`.
  - Memory: the budget is S6d.
- **Logging.** All refusal texts are fixed or name only the field. The 413 text carries only the cap. No body text reaches `options.log` in the diff.
- **Dependency.** `entities` 4.5.0 is BSD-2-Clause (AGPL-compatible), pinned exactly. The lockfile change is one merged descriptor and a workspace entry, and it was already in the tree. There is no copied upstream source.

## Process findings
- **P1 (pass).** Test-first order. QA RED (`601502c`, `00a81bf`) precedes the SE's `1aec58a`, `27d29c5`, `0bef593` and `8b57d6c`.
- **P2 (pass).** No SE commit touches `tests/**` or `docs/adr`. The only `tests/` and ADR commits are QA's `601502c` and the architect's `35ceeba`.
- **P3 (pass).** The worklog's commands and outcomes match my re-run. It reports no deviation and no dispute, and none was needed. It lists the `http(s):` residual and the memory worry honestly, and S6d now covers the memory worry.
- **P4 (minor, QA).** The sensitivity analysis and `fg*` rows cover entities, `%20`, tab and prose, but no backslash escape. QA's "VERIFY PASS" holds for the tests as written, but the test set misses this representation. Add rows (B1). The QA review of "representations upstream would treat as `file:`" should come from running upstream's `extractMediaUrls`, not from reading the ADR list.
- **P5 (pass).** Scope: nothing from S6c or S6d is built.

## Verification
- `corepack yarn jest tests/unit/m3-s6 tests/unit/m3-s6b tests/unit/deploy packages/headless`: 28 suites, 165 of 165 passed.
- Scratch markdown-it check: `/tmp/claude-1000/s/111110026632/scratchpad/md.cjs` (upstream's parser extracts `file:///…` from the backslash form).
- Scratch guard check: `/tmp/claude-1000/s/111110026632/scratchpad/g.mjs` (the guard's normalisation passes the backslash form).
- I read `gateway.ts` in full and the upstream code at `notes.ts:244-330, 505-540`, `ClipperServer.ts:225-275`, `markdownUtils.ts:67-125` and `validateLinks.ts`.
- I ran no contract, E2E or build. CI on `8b57d6c` is reported green, but its `ac12-guard` uses the plain `file:///` spelling.
