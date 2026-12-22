# Review M3-S6b r2: gateway write hygiene (M3-AC12, M3-AC17)

Verdict: APPROVE

Reviewed `main..HEAD` at `73fa489`. B1 is closed. I re-derived the guard from upstream's code and found no representation that A16's normalisation misses at the pin. M1 is closed. The pin-bump procedure is workable, because the oracle test fails at every pin change by design. There are no blockers or majors. Three nits and one note are follow-ups.

## Code findings

### r1 findings
- **B1 (was blocker): closed.** `gateway.ts` `guardRound` removes backslash, `\s`, Cc and Cf, then runs `decodeHTML`, then a full percent-decode, then removes again. `checkText` repeats until stable, refuses on `file:` in any round, and answers the "can't check" 400 if the text still changes in round 16.
  - I ran the exact functions over the spellings I know upstream resolves. All of these are refused: `file\:`, `&#x0066ile:`, `&#X66;ile:`, leading-zero numeric references, `f&#105;le&#x3A;`, `file&amp;amp;colon;`, soft-hyphen or zero-width characters inside the letters, `fi&NewLine;le:`, `file%253A`, `%66%69%6C%65%3a` and `&#37;66ile:`.
  - These forward: `mobile 0612`, `file：` (fullwidth colon), `ﬁle:` (ligature), `http://x/file.png` and `&colon` without a semicolon. None of these is a `file:` URL for upstream. `&colon` needs its semicolon in markdown-it, and the entities legacy set does not include it.
- **M1 (was minor): closed.** The `readBody(...).then(...)` chain now ends in `.catch(internalError)`.
  - `internalError` logs only `error.name: error.message`, through the redacting logger, with the method and the query-free path. The body is never part of it.
  - It answers a fixed 500, or destroys the response if the headers have already gone.
  - Guard and parse exceptions are caught earlier, so the message cannot hold body text.

### Search for gaps in A16 (my own reading of upstream)
- **Stages on the path.**
  - I read `requestNoteToNote` (`body`, `body_html` through HtmlToMd, `convert_to: "html"` through html-minifier and `prependBaseUrl`).
  - I read `markdownUtils.extractFileUrls` (markdown-it with `validateLinks`) and the regex-based `htmlUtils` extraction (raw URLs, no entity decoding).
  - I read `downloadMediaFile` (`unescapeLinkUrl`, `urlProtocol` through WHATWG `URL`, `fileUriToPath`).
  - The only transformations on these stages are character deletion (backslash escapes, html-minifier whitespace collapse, WHATWG tab/LF/CR stripping and leading C0/space trimming) and decoding (HTML references, possibly twice, and `%20/%28/%29`).
  - Both kinds are covered by §2, and each is applied to every position and repeated, so order and count do not matter.
- **Nothing is folded.** I found no NFKC folding, case folding that yields `file`, or IDNA applied to the scheme. WHATWG schemes are ASCII, and a lowercased `İ` or Kelvin sign does not become `file:`.
- **`base_url` joining.** `prependBaseUrl` keeps a URL that already has a scheme, and otherwise joins `base + '/' + url` or `protocol + url`. A scheme formed across `base_url` and the body would need `file:` to lie wholly in `base_url`, which is guarded. A joined `/` stops any `fi` + `le:` splice, and the guard checks each field separately.
- **Other fields.**
  - `title`, `source_url`, `tags`, `stylesheets` and `image_sizes` are not file-copy inputs.
  - `stylesheets[].value` goes to `shim.fetchBlob`, which is http(s) only (`follow-redirects`). That is L32, not a `file:` copy.
  - `image_data_url` is over-guarded, as A16 §3 says, and goes through `image-data-uri` decoding only.
- **JSON text equals upstream's.** The guard parses the same UTF-8 text with the same `JSON.parse`, and `escapeJsonBody` runs after it without changing the parsed value. Chunk-split multibyte characters can differ only in non-ASCII text, never in `file:`.

### New findings
- **N1 (nit, cost).** A16 §7 measures 2.1 s of synchronous work for an adversarial 10 MiB field. Several such requests in flight (the S6d budget allows a few) block the event loop, and `/healthz` could stall. The architect accepted this, and the gateway is authenticated and LAN only. I note it for S6d: if contract runs show probe timeouts, yield between rounds or use a worker. No change requested now.
- **N2 (nit, docs).** A16 §5 step 1 names `test-results/b1-red-qa/probe/` for the grid. That path is gitignored. The committed grid is `tests/support/fileGuardProbeGrid.ts`. The bump reviewer should use the committed one, and the ADR text should say so at the next amendment.
- **N3 (nit).** The `checkText` loop calls `toLowerCase()` (Unicode) where A16 says ASCII case-insensitive. It is a superset, so there is no risk.

### Pin-bump procedure
It is workable. `fg10` and its oracle assert `libVersion === upstream/joplin-version.json`, so every bump fails the unit test and forces the review. The oracle runs upstream's own functions, and the plan's steps (re-run the whole grid, diff the stages, never relax the rule, update the version expectation last) are concrete. The twin and control rows check over-refusal. `ac12-b1` repeats the list against the real CLI.

## Process findings
- **P1 (pass).** Test-first order held. QA's `1e6919b`, `8da386b` and `c594ea4` precede the SE's `df50744`, `0492b93` and `13e1a59`. The architect's ruling `9536f0f` came between the rounds.
- **P2 (pass).** No SE commit touches `tests/**` or `docs/adr`. D2 (an `sk-01` offender in QA's new oracle call) went through §Disputes and QA fixed it in `73fa489`. QA's process change (the full `yarn test` before any commit that adds a `spawnSync`) is good.
- **P3 (pass).** The worklog matches the git history and my re-run. QA's class B finding and the architect's class C finding show the loop catching what each earlier round missed, and A16 replaces a list with a principle.
- **P4 (pass).** Scope: nothing from S6c or S6d is built.

## Verification
- `corepack yarn jest tests/unit/m3-s6 tests/unit/m3-s6b packages/headless`: 26 suites, 166 of 166 passed.
- Scratch re-implementation of `guardRound` and `checkText` (`/tmp/claude-1000/s/111110026632/scratchpad/g2.mjs`) against 21 spellings and controls, as above.
- I read the upstream stages named above and ADR-0003 A16 in full.
- I ran no contract, E2E or build. QA reports `m3-s6` contract 15/15 on arm64. The orchestrator will confirm CI on this head before the merge.
