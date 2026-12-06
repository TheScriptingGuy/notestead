# Project status

The orchestrator (main Claude session) maintains this file.

| Phase / milestone | State | Notes |
|---|---|---|
| Bootstrap: agent team, CLAUDE.md, AGPL relicense | done | branch `chore/agent-team` |
| **Phase A / M0:** architecture, ADRs, spikes S1–S5, backlog | done | `5a383c4`: S1–S5 all GO or GO-WITH-CONDITIONS; 10 ADRs; 93 acceptance criteria in M1–M6 |
| **Phase A:** delivery channel investigation (`docs/delivery/channels.md`) | done | `2aeb101` |
| **User gate:** approve architecture, delivery channel plan and public name | **approved 2026-10-04** | tag `plan-approved-v1` |
| M1 Walking skeleton + test harness | **done 2026-10-16** | Stories S1–S9 and S6a merged, each approved in review (S2 in r3, the rest in r1). Every acceptance criterion passes on arm64 and x64 (`e2e.yml` 38881804121, `ci.yml` 38881804157). Close-out `docs/reviews/M1-closeout-r2.md` APPROVE r2; tag `m1-done` |
| M2 Web app | in progress | M2-S1, S2 (2026-10-21), S3 (11-19), S4 (11-20), S6 (11-21) S5 (11-28) and **DNS-2 (2026-12-01, `fef17a4`; AC4 PASS, signed off 2026-12-05 `370ff26`)** merged; **S7 (2026-12-05, `ece1134`, review `M2-S7-r1` APPROVE)** merged; **FLAKE-1 (2026-12-06, `127ceb3`, review `FLAKE-1-r1` APPROVE)** merged; **S8 (2026-12-06, review `M2-S8-r1` APPROVE)** merged; next FLAKE-2 (pending user approval), S10, S9, S11, S12 (1a, 1b), S13. Earlier: M2-S1 and M2-S2 merged 2026-10-21. CI fix-forward CI-M2-S2 (rounds 1–4) and DNS-1 (proxy `dial_timeout 10s`) merged together 2026-10-25 (`37e5471`; reviews `CI-M2-S2-x64-arm64-r1..r5`, `DNS-1-r1` APPROVE). Proof run 5 (e2e 40102184409) green on arm64 and x64, so the M2-S1/M2-S2 x64 rows pass. DNS1-AC5 re-scoped by the user: AC5a passes, AC5b moved to DNS-2. Limitation L18. Next: M2-S3 (search, attachments, trash), WEB-SQLITE-1 first |
| M3 Headless Data API | not started | |
| M4 MCP | not started | |
| M5 Release | not started | |
| M6 Upgrade automation | not started | |

## Decisions log
- 2026-10-03: License changed to AGPL-3.0-or-later. Sync target is the user's existing self-hosted Joplin Server (tests use a throwaway server). E2EE is enabled on the user's account. Gate: pause for user approval after Phase A.

- 2026-10-03: Added the `ci-cd-specialist` agent at the user's request. It owns public delivery (Docker Hub, GHCR, npm, GitHub Releases, MCP Registry, …) through GitHub Actions, and configures accounts through Playwright with the user entering credentials themselves.

- 2026-10-04 **Gate 1 approved with the recommended defaults.** The user's answers:
  - **Name: Notestead** ("Notestead for Joplin (unofficial)"). The user still runs an EUIPO TMview check before the first public release.
  - **HTTPS front: Cloudflare Tunnel.** The architect amends the design for Cloudflare's request-body limit and for `CF-Connecting-IP` as the client-IP source behind the `X-Real-IP` overwrite rule.
  - **Versions:** the server and all clients are on 3.7.x, and one master password unlocks all E2EE keys.
  - **Recommended defaults adopted:**
    - D2: phased channels (GitHub Releases, GHCR, npm, MCP Registry first; Docker Hub in Phase 2).
    - D3: keep the repo public and rename it before the first push.
    - D4: Docker Hub on the personal namespace with an expiring token; apply to DSOS later.
    - D5: release-please with Conventional Commits.
    - D6: no GitHub App for now.
    - D7: a Joplin minor upgrade is our major bump (minor while 0.x), plus a floating `joplin3.7` tag.
    - Q6: accept the ~16–19 s sync pause.
    - Q7: MCP on behind TLS with a bearer token; the REST gateway off.
    - Q8: use the full account.
    - Q9: permanent delete and remote links off; time zone Europe/Amsterdam.
    - Q10: accept the welcome notes once.
    - Q11: upstream security reports go privately.
    - Q12: no swap change.
  - **Still requires separate, one-at-a-time approval:** the repo rename (Playwright), the first push, and each first publish per channel.

- 2026-10-04 **MCP exposure (L17):** the user chose to **publish MCP through the Cloudflare Tunnel behind Cloudflare Access plus the bearer token**. They accept that Cloudflare can read the decrypted note content MCP returns, so cloud clients such as claude.ai connectors can reach it. This replaces the earlier default (Q7). The architect records it in ARCHITECTURE §14 and the M4/M5 acceptance criteria. The product default for other users stays opt-in.

## CI verification
- **Closed 2026-10-05:** QA verified the first CI run (head `dc515fa`; recorded in `d550c16`) against V1–V8.
- **Closed 2026-10-16:** QA verified `e2e.yml` run 38881804121 and `ci.yml` run 38881804157 (head `4dc0cf5`) against X1–X9. Every M1 acceptance criterion now passes on arm64 (Pi) and x64 (CI), recorded per story in `docs/test-plans/M1-S*.md`. The lead checked the evidence in `docs/reviews/M1-closeout-r1.md`. Evidence is in `~/joplin-web-app-work/ci-evidence/<run-id>/`.
- **Watch item W1:** the headless restart and sync are slow on x64 (the E2E step took 9.9 min against 6.6 min on arm64; the slowest test used 294 of its 600 s). If an x64 run gets within 20% of a timeout, profile the restart.

## Follow-ups from reviews (route into the named story when it starts)
Done in M1 (detail in the reviews and test plans):
- `check:workflows` hardening, now M1-AC30–33;
- `ci.yml` checks;
- the M1-S9 lockfile source and licence exceptions;
- M1-S6 C1, C2, C4, C5 and P1;
- M1-S6a C1-R1, C1-R2, C4-R3 and FU-S6a-1;
- M1-S7 hand-over, C1-R1a and C1-R1b;
- the M1-S8 first CI run and the `ac12-s7` podman 4.9 fix;
- every x64 evidence item;
- the ADR-0007 (C3 harness rules, Chromium in CI) and ADR-0003 (sync-success) amendments, and the M1-AC21 rewording (`55a4be9`, `21389c2`).

Open, grouped by when they are due, following the classification in `docs/reviews/M1-closeout-r1.md`:
- **M2-S1 QA:** ~~serial rule, M1-S8 C2, C-N1, C-N3, C1-R4, C2-R5~~ (done in M2-S1, 2026-10-21).
- **Pending CI:** the x64 `e2e.yml` run for the M2-S1 merge (39568721933) never reached E2E: the runner's `packages.microsoft.com` apt source returned 403 and the browser install failed. Fixed in CI-e2e-browser-gate (merged 2026-10-21, `docs/reviews/CI-e2e-browser-gate-r1.md` APPROVE r1). QA records CI-EBG-4 and the missing M2-S1 x64 rows from the first run after that merge.
- **CI-e2e-browser-gate r1 follow-ups:** C1 keep apt sources by content, not by file name (fix at once if the post-merge arm64 run shows the guard removing the archive); C2 QA tightens `browserGate.mts` so non-guarding scripts fail (next QA touch of CI tests); C3/C4 nits (directory in `sources.list.d`; skip unless `RUNNER_ENVIRONMENT=github-hosted`); P1 QA notes that VERIFY was recorded before `0aa81a9`.
- **M2-S2 (done 2026-10-21):** ~~M2-S1 r1 C1, C2, C5, P1, P2; `e2eeAccount` to-do/tag/attachment seeds (opt-in); C-N2 (covered by M2-AC2 step 6)~~.
- **Pending CI:** QA records the x64 rows for M2-S1, M2-S2 and CI-EBG-4 from the first `e2e.yml` run after the M2-S2 merge (run id, junit counts, `flaky: 0`, `retry: 0`, durations). M2-S2 adds ~18 min single-worker Pi time; watch the E2E step's 45 min timeout (W1). M2-S2 r1 P3: S3/S4 and the final full run predate WO-19.
- **CI x64 rows (closed 2026-10-25):** proof run 5 (e2e 40102184409, ci 40102184392) is the first fully green run after the M2-S2 merge; it supersedes the "Pending CI" items above. Evidence in `~/joplin-web-app-work/ci-evidence/40102184409/`.
- **DNS-2 (new story, `docs/backlog/M2.md` cross-cutting):** aardvark-dns on the runners' podman 4.9.3 stalls ≥10 s (both nameservers silent), probably when a container joins. Investigation first (ci-cd P1 version logging, QA DNS probe with negative control), then a recorded mitigation choice. The 10 s `lookup server` lines stay visible with no allowance. Includes DNS1-AC5b.
- **WEB-SQLITE-1 (first in M2-S3):** the upstream web build's browser SQLite fails (`rc= -1`/`rc= 10`), losing a UI title edit or failing `openDatabase` at startup. 3 occurrences, all arm64 (CI 40075823250, Pi V1c, CI 40102184409). User-facing (an edit can silently not sync). A narrow arm64-only tie is in force (user, 2026-10-24) until proof run 7 or the M2-S3 merge, whichever is first; run 5 was tie run 1.
- **WEB-SQLITE-1 decision (user, 2026-10-25):** option 1: known limitation L20 (architect to add, brief in `docs/test-plans/M2-S3.md` §D-W3) plus a narrow arm64-only tie for M2-S3 proof runs, expiring at the M2-S3 merge; any x64 occurrence blocks. The user files upstream issues A and B (drafts in `docs/worklog/WEB-SQLITE-1.md` §6); C after a smaller repro. Next: architect L20, then the M2-S3 QA executor from WO-1 (WO-29 = WSQ-01..03).
- **M2-S3 progress (2026-11-12):** L20 in ARCHITECTURE §9 (`573c5f2`). Planner rulings `8c6b647` (WO-11: M2-AC2 teardown = L20 occurrence 4; M2-AC3 404 = seed defect, fixed by WO-30) and `d80da9e` (M2-AC7a 100 MiB: 25 min spec timeout, CI gate 12.5 min per runner or split into its own job; local L20 rule: one occurrence per run is recorded, a second is a HARD STOP). L20 occurrence 5 on M2-AC8, single browser. WO-29 rulings `f8801b0`, `0b550bb` (WSQ-01/02 assert the rollback from the worker's replies). Full E2E run 25/25 on arm64 under C.UTF-8 (M2-AC7a 339 s); L20 occurrence 6 (WSQ-03, `rc 10` on a read, single browser). **QA arm64 sign-off `fc326a2`** (x64 PENDING-CI); follow-ups WO-31..33 done (`de884f8`, `1d99fdc`); S1c″ press count unobtainable (capped at 3 by `press-06`). SE rate measurement `b6b9916` (worklog §11): one browser, stack up, 2/76 starts (2.6%, CI 0.7–9.1%), 3/79 with pilots, 1 fatal (startup `openDatabase`). Architect `f6f9e4f` (L20 §9), `d48157e` (ADR-0007 A2), `9015305` (ADR-0002 rule 5), `3662f2d` (L19/L16), `9f32526` (new story M2-S11 = M2-AC21). Planner `5002e76`: local rule = HARD STOP at the 3rd occurrence per run/arm64 runner; occurrences 4–6 all main DB (5 = startup failure). WO-34 `e803f4d`/`0a84a44`, CC-L20 `e1f2fb6`/`ac0f397`, S1c‴ 3 presses. Lead **APPROVE** r1 (`ba5178f`), findings fixed (`5fe1d8a`..`3424ded`). **Merged 2026-11-19** (`232101a`) after proof run e2e 44545010017 / ci 44545009964 on `ac0f397` (user approved the branch push): 25/25 on x64 and arm64, M2-AC7a 82 s x64 / 100 s arm64 (gate 12.5 min), L20 occurrences 0/0. Evidence `~/joplin-web-app-work/ci-evidence/44545010017/`. Open: user files upstream issues A, B (and C with the §11 single-browser figures); M2-S11 (M2-AC21) scheduled later; L19 E2EE download-limit test is the user's call.
- **L20 rate decision (user, 2026-11-12):** measure first. Occurrences 4 and 5 were single-browser on the Pi with the stack up (~2 in ~12 startups), against the SE's 0 in 170 with no stack. After WO-25 the SE measures ~100 single-browser startups with the stack's containers busy; the user then reconsiders the tie and L20's wording. No proof-run push before that. Architect: L20 "never seen with one browser" to be corrected after the measurement.
- **From CI-M2-S2 / DNS-1 (QA, next touch):** WO-F1 move the dns-1 device logs under `contract/dns-1/proxy-dns/`; the scan tool checks exactly one `device-dev1-neg.log` per runner (r5 C2); F-H1 the contract teardown untags the shared device image (M2-S3); r1 failure-line detail, strategy §5 "presses once"; r2 `trashOpenNote` late-leave race and the `restartReady.ts` comment; r3 cleanup can mask the original error, token not registered on the failure path.
- **Watch items:** B (arm64 M2-AC3 stall) closed, no recurrence in proof runs 3–5. C (M1-AC21 NEG) open until 2026-10-28; its DNS cause belongs to DNS-2.
- **L20 tie decision (user, 2026-11-13):** after the rate measurement: keep the tie, HARD STOP only at a **third** occurrence in one run; on x64, CI **counts** occurrences instead of blocking (to learn the x64 rate); every occurrence records its database (main/log) and whether startup failed. The tie **no longer expires at the M2-S3 merge**: it holds until upstream fixes L20, reviewed at each milestone. Architect writes it into ARCHITECTURE §9 and corrects "never seen with one browser"; QA updates the local rule; ci-cd adds the x64 count if the pipeline needs it.
- **PLUGINS-WEB decisions (user, 2026-11-19), on the study `e58ec93` / ADR-0011 Proposed `f4f2549` / L2 corrected `045c351`:** D1 **yes**: build the plugin repackager, manifest change first, then the menu script; opt-in per plugin, off by default. D2 **not now**: no `patches/` exception. D3/D5 **not now**: no upstream PRs or author requests yet. D4: the repackager is a **page in the `web` container**. D6: risk wording **accepted** (feature off by default). Next for this: the architect sets ADR-0011 to Accepted with these decisions and adds a backlog story (repackager phase 1a manifest, 1b menus) with acceptance criteria; scheduled after M2-S4.
- **PLUGINS-WEB study (user, 2026-11-19), queued after the current M2-S4 executor step:** the user wants L2 fixed and desktop-only plugins working in the web app, "even with a big refactor". Architect (Opus) feasibility study: per missing API (platform gate, `views.menus`/`menuItems`, `noteList`, `joplin.fs`, `joplin.require`, `joplin.imaging`, `dialogs.showOpenDialog`, `joplin.ai`, CM5 content scripts) possible-in-browser or not and size; upstream-first vs `patches/` (golden rule "Reuse, never fork") with the carrying cost per version bump; which plugins would start working. Feedback goes to the user; no code before the user decides. Also: correct L2's "only plugins whose manifest lists mobile can be installed" (they install, marked Incompatible).
- **M2-S6 (branding overlay and source offer), 2026-11-20/21:** plan `7bb20c3`; user Q1 = (a): upstream's Joplin Cloud logo in the sync wizard accepted as nominative use (L21, test M2-S6-LOGO-01, trademark review before first release). Rulings RU-1..RU-7 (the raw upstream bundle crashes on any localhost origin, U20 draft for the user; known-upstream start pageerror list). SE `67e04a3` (18px strip under `#root` for the Source link). Architect: ADR-0010 amendments, F4 = one commit per published artifact set (M5-AC2), new story M2-S13 (source-offer consistency M2-AC33, dev-only re-overlay M2-AC34). QA sign-off `490fbaa`; lead `65dc7b4` APPROVE r1 (minor: strip background in dark themes/notches, modals not in placement tests, allowlist substring match). Proof runs at `65dc7b4` green on x64 and arm64: web-bundle 44916780204, e2e 44916780202 (44/44 each, L20 0), ci 44916780215; CI results `8b0692c`. **Merged** to main, pushed. L20: 1 in the SE's dev run, 0 in QA and CI runs.
- **M2-S4 started (user, 2026-11-19):** branch `feat/M2-S4-plugins`. M2-AC9 behaviour agreed with the user: completing a daily repeating to-do in the web UI reopens the **same** to-do with its due date moved forward by one interval, asserted through REST. Fixture: the latest GitHub release of the user's repeating-todos plugin, pinned by version and sha256. Plan `ea4fa1b`, work orders `cf83146`, fixture `f6c14d6` (plugin 2.1.2 from its npm release, sha256 `df95494a…42eb`, identical to the official repository copy). No blocker: plugins run on the web build at v3.7.21 (sandboxed iframes, OPFS storage, not synced). NEG 2 = desktop-only plugin installs but is marked Incompatible and never runs. Repository install fetches GitHub directly from the browser. No SE work expected. Pending: ci-cd CC-NET (nightly/bump-PR `@network` run for M2-AC10); architect L2 note (Plugins screen contacts GitHub + mirrors, incompatible plugins install, plugins per browser). User FYI: the plugin's LICENSE is GPL-3.0 but package.json says MIT. QA executor running WO-1 onwards. 2026-11-20: planner rulings `5a8e52c` (H5: NEG1 reads the rendered top frame), `1f46923`/`e84bc4b` (S-AC9c delete flow), `4832649` (S-NEG1c: device-seed lock race from M2-S3 WO-30's second sync, fixed by WO-7a `sync --use-lock 0`; HF-1). M2-AC9-01 and -03 pass; L20 occurrences 1 (M2-AC9-02 startup). Candidate upstream issue for the user (not filed): the CLI `sync` releases its lock unawaited (`command-sync.ts:160-165`), so a second sync in one `joplin batch` can fail with "already in progress"; SE could confirm no headless impact from supervisor logs. 2026-11-20 later: S-AC10 ruling `b6a3841`; executor `c1dc1c8` (installFromSearch waits for the loaded card), results `d009669`, docs `5e693d1`. arm64: M2-AC9-01/-02/-03, OPFS-01/-02 and M2-AC10 PASS; all 9 sensitivity sites fail where required; full regression 29/30 (the 1 failure is L20 in M2-S2 M2-AC3). L20 story total 3, max 1 per run. CC-NET `01dbc1f` (nightly cron, `workflow_dispatch` input `network`, pin-bump detection); NT-03 green. QA sign-off `0539990`; lead review `778e56d` (M2-S4-r1 APPROVE, round 1). User approved pushing the branch and the network dispatch (2026-11-20). Proof runs on `778e56d`: e2e 44764451854 (push, network excluded, 30/30 x64 and arm64) and 44764658420 (`workflow_dispatch` network=true, 31/31 x64 and arm64, M2-AC10 PASS ~45 s); ci 44764451780 success; no L20 occurrences (no failed test). CI results `b6d7934`; evidence in `~/joplin-web-app-work/ci-evidence/44764451854` and `…/44764658420` (job logs and API JSON; artifacts and job summaries not collected). **M2-S4 merged** `69328d9`, main pushed; test images removed. Follow-ups: (ci-cd) CC-NET `changed()` should include network tests when the git diff fails, and say so in the summary; ADR-0005 bump procedure: final head of a bump PR needs a manual `network: true` dispatch; (QA) `globalSetup` clears or scopes `test-results/e2e/stack`; worklog M2-S4 pointer to the test plan; (architect, done 2026-11-20) ADR-0011 Accepted with D1-D6 and repackager story M2-S12 (1a manifest M2-AC22-28, 1b menus M2-AC29-32) merged to main; (user) upstream issue for the CLI sync lock release (`command-sync.ts:163`).
- ~~**Architect (pending):** L19 (QA's F1 corrected: on E2EE accounts the 100 MB mobile download limit likely never fires, from code reading), M2-AC21 empty/huge bodies, ADR-0002 rule 5 limits (250 MB hard limit confirmed), ADR-0007 A2 opt-in seeds.~~ done 2026-11-13 (see M2-S3 progress).
- **M2-S3 QA (from `docs/reviews/M2-S2-r1.md`):**
  - C1: `NoteScreen.waitSettled` (F8) has no sensitivity run, measured lag or unit test; consider waiting for the focus to land in the editor iframe.
  - C2: a due time typed in the hour when summer time ends resolves to the first occurrence (1 h off); handle or document.
  - C3: the M2-AC5 NEG asserts the spy only in the main frame; check `framesWithSpy` in the real app.
  - C4: M2-AC2 steps 9 and 174 and the M2-S2 REST diffs print seeded or synthetic values on failure; add a strategy sentence and make them value-free.
  - C5 (nit): `webReport` returned by `syncWebThenHeadless` is never read.
  - P2 (nit): strategy §8 wording vs the `syncWebOnce` rule and `waitSettled`, which have no unit test.
  - Architect + QA: empty and huge note bodies are in no M2 AC; decide where they go.
- **M2-S2 architect (not blocking):** ADR-0007 A2 says `e2eeAccount` seeds a to-do, tag and attachment; M2-S2 makes them opt-in (`e2eeSeed.extras`). Amend A2.
- **M3-S1 (supervisor):** `packages/headless/src/supervisor.test.ts:70` and `:109` (M1-S1-T04) run a full supervisor cycle on Jest's default 5 s timeout and failed once under load (2026-10-21). Move them to the integration layer or give them a measured timeout (QA plan, SE change).
- **M2-S5 plan:** M2-S1 r1 C3: `chromium-serial` depends on `chromium`, so a red parallel run hides the first disruptive spec as "not run".
- **Before M3/M4 mix sync and MCP:**
  - The "one headless sync" helper (a restart, which rotates the token) moves to M3's manual sync trigger.
  - QA, M3-AC1: a contract test where `/api/ping` answers but sync fails, so the stack never reports ready. A wrong sync password is a hard failure.
  - Architect: decide the non-E2EE account case. `e2ee decrypt --force` exits 1, so the supervisor never reports ready.
  - Optional: "no init" in `/status`.
- **M4:** C1-R6, a Data API token that rotates mid-test is not registered until teardown.
- **Before M5-S4 (tunnel) / M5 pre-publish:**
  - `provenance.ts` turns the SSH alias remote into a fake host in `source.html`. Derive the URL from the canonical repo.
  - `Cache-Control` on static 404s.
  - Architect: rule on stripping `Cf-Access-Client-Id`/`-Secret` (ADR-0002 rule 3).
  - The OCI label set overrides Caddy's labels.
  - Architect: ADR-0009 A4, the sqlite3 prebuilt binary checksum gap, and its remedy.
  - `verify` hash-checks upstream screenshots and the other replaced binaries.
  - Web-bundle tarball reproducibility (tar metadata).
  - Release-please `bootstrap-sha`/`exclude-paths` for the `fix(...)` commits that changed no behaviour: P-R1's three and `79546b0` (M5-S3).
- **M6 or any pin-tooling story:**
  - M2-S2 r1 C6: a static check that the upstream UI strings the E2E relies on (side menu toggle, `▼` glyph, alarm and tags dialogs, L1 alert) still exist in the pinned bundle, as an early signal on a 3.7.x bump.
  - M1-S9 C1: the `check:pin` alias hole.
  - C2: ADR-0010 says an exception's text wins.
  - C3: missing packages and banners that name no package fail.
  - C4/P1: a legacy plain-string `licenses` counts as declared.
- **Anytime, low priority:**
  - the optional Jest JUnit reporter;
  - M1-S8 C1 (podman action: warn when lingering gives no user bus, record the network backend);
  - e2e timeout tuning (the slowest run used 18/75, 7/45 and 26/150 min);
  - a test for the harness-error path when `podman top` fails;
  - the M1-S2 cache cleanup (about 13 GB per commit) and the T90 note wording;
  - the M1-S4 nits;
  - M1-S8 nits C3–C5;
  - optional: list ADR-0003's three upstream interfaces in the ARCHITECTURE reuse map.
- **Standing:**
  - accepted risk A1, the lint-ban bypasses;
  - the Node 24 trace workaround stays everywhere.
- **Upstream proposals (the user may file them):**
  - U13/L18: on the first web login to an E2EE account the upload of the welcome notes fails ("Master key is not loaded") and aborts the whole sync, so nothing downloads before the master password;
  - `joplin sync` exits non-zero when it fails;
  - the web app's "Joplin Server URL" field loses focus;
  - the Playwright trace merge hangs on Node 24;
  - `tkwidgets` has no licence field.
- **Process:**
  - ~~M2-S1 r1 P1, P2~~ (strategy §8, M2-S2).
  - M2-S2 r1 P1: the executor removed test images before the planner's review twice (M2-S1, M2-S2 WO-17); orchestrator briefs now say to keep them and the orchestrator removes them after sign-off.
  - Team pattern since 2026-10-21: Opus QA planner and architect; Sonnet QA executor, senior engineer, ci-cd and lead.
  - P1: QA hands over runner configs before implementation.
  - P2: keep unrelated decisions out of story commits.
  - P-R1: test- or docs-only commits use `test`/`chore`/`docs(test-plans)`.

## Open items for the user
- EUIPO TMview check for "Notestead" before the first public release (user).
- ~~Approve the repo rename to `notestead` and the first push~~ (done 2026-10-05).
- Confirm the Docker Hub and npm accounts `thescriptingguy` are yours (before Phase 1 and 2 publishing).
- **M2-S5 (offline reload and bundle upgrade), merged 2026-11-28** (`226be8d`). User 2026-11-22: derived older bundle O accepted. Planner rulings RU-1..RU-28, SE runbook `44c3403` (`deploy/web/README.md` "Rolling back the web app"). Architect: L22 (tab can stay "loading" after a service-worker-changing upgrade; reload once) with upstream issue draft **U21** (reload on `controllerchange`, ARCHITECTURE §10.1, for the user to file), L5/L14 (each recovery adds one or more welcome-notebook copies; cause open, to M2-S10/M2-AC20), ADR-0005 amendment, M6-AC8. Lead APPROVE r1 `4ab86ef`, r2 `c06543e`, r3 `3b1a69e`. Proof runs: 45349458461 and 46052023688 red only on harness characterisation H-SWU-01 (all M2-S5 AC tests green on both runners in the second); **46125470188 / ci 46125470174 green, 53/53 on x64 and arm64, L20 0**; M2-AC16-03 took the L22 race branch on both runners and the user reload committed. CI results `1aee184`; evidence `~/joplin-web-app-work/ci-evidence/{45349458461,46052023688,46125470188}/`. L20 story total 7 (max 2 per run), input for the tie's milestone review.
- **User decisions 2026-11-27:** (1) RU-25: H-SWU-01 leaves the per-commit gate; it is `@characterisation`, run only with `NOTESTEAD_CHARACTERISATION_TESTS=1` (locally in QA verifies; nightly once ci-cd adds CC-CHAR), failing only on user-facing invariants. (2) DNS-2 option (a): merge M2-S5, schedule **DNS-2 next** (SE + architect: reproduce, fix at the source, contract test). DNS lookup timeouts caused 3 CI flakes across the two red proof runs (M1-AC21, M2-AC1, M2-AC7a), user-facing 502 risk.
- **M2-S5 follow-ups:** ci-cd CC-CHAR (nightly characterisation run) and optional `not-run.json` in the job summary; QA: M2-S3 M2-AC6 search flake (arm64, search button disabled, cause unknown), `scan-l20.ts` ignores excused startup lines, `activeVersionBefore` guard, RED-first for `withTimeout`/NT-04 noted by lead; SE: runbook L22 note ("reload once if the tab stays loading") at M5-S4, watch the QA test fail first; architect: L5/L14 "one or two copies observed", the double-start explanation not supported by CI (count does not follow reloads).

- **DNS-2 merged 2026-12-01 (`fef17a4`, review `DNS-2-r1` APPROVE).** Finding (AC2): stalls are per nameserver and per client container on podman 4.9.3 / aardvark-dns 1.4.0, lasting 5–80 s, not tied to container starts (H1 not established on x64, refuted on arm64). Decision ADR-0012 (user-approved 2026-11-29): no product change, 15 s bound kept, the e2e `test` job moves to `ubuntu-26.04`/`-arm` (podman 5.7.0), Playwright 1.61.1, limitation L23 for podman 4.x hosts (M5-AC15). R-3 (run 46481747200) gate GO on both runners: 0 stalls, 0 lookup lines. AC1, AC2, AC5 PASS. **AC4 pending:** `dns2-gate --mode ac4` on the merge run (M1) plus the next two e2e runs on main. Any `lookup server` line reopens DNS-2. **AC4 PASS 2026-12-05:** gate GO on M1 46543383254, M2 46747074555, M3 47020085200 (0 episodes, 0 lookup lines, 0 failed tests); planner sign-off `370ff26`; DNS-2 complete. The Pi now runs Playwright's own Chromium r1228 (RU-D19).
- **New follow-ups from DNS-2:**
  - SEARCH-1: the M2-AC6 search flake on both runners, a bug for M2-S3's QA.
  - The AC4 gate must require that web logs were read (the lead's minor finding; check by hand until fixed).
  - F-AL-1: remove `.github/actionlint.yaml` when the actionlint pin moves.
  - The evidence step pulls `node:22-bookworm-slim` by floating tag.
  - The `podman/action.yml` comment still says 4.9.
  - F-GATE-1.
  - An ADR-0007 note that the Pi follows Playwright's Chromium.
  - U22: a Caddy stale-on-error upstream candidate.
- **Tooling:** `gh` 2.106.0 is in `~/joplin-web-app-work/tools/gh` and is used for CI evidence. The system Chromium 150 hangs on all network requests (2026-11-30).

- **M2-S7 status 2026-12-05:** proof run (ci 47067901415, e2e 47067901271 at `a52189e`) green; QA record `b960308`; planner GO for lead review `370ff26` (RU-17..RU-20). Firefox characterisation passes on x64 CI, fails on arm64 (CI and Pi): RU-17, architect docs fix (L11, U24, ADR-0007 A6 note, O9) before merge. WO-12 (QA, F6/F8 rules) + CC-4 (ci-cd, `NOTESTEAD_RUNNER`, job timeout 180) before merge; no new proof push, first `main` e2e must show both runner labels.
- **FLAKE-1 (new, QA owner, RU-18):** repeat flakes M2-AC16-03 (arm64) and M2-AC15-01 (x64), browser SQLite failure on attempt 1. Dispatch right after the M2-S7 merge, before M2-S8.
- **M2-S7 merged 2026-12-05 (`ece1134`, review `M2-S7-r1` APPROVE).** Follow-ups: (1) first `main` e2e must show both runner labels `ubuntu-26.04`/`-arm` in the Firefox records (CC-4 proof, QA checks); (2) QA: `docs/testing/strategy.md` Firefox section still says promotion needs both runners and "does not run the app" unscoped; align with ADR-0007 A6 per-runner (fold into FLAKE-1); (3) nit: M2-AC18 "pass flagged for planner" repeats on every x64 pass.
- **FLAKE-1 started 2026-12-05** (branch `feat/FLAKE-1-sqlite-attempt1`; planner `bb577b6` strategy Firefox wording, `ec84147` plan + work orders). Findings: F-a M2-AC16-03 Pi = L20 (teardown `rc 10`, main DB, read); F-b M2-AC16-03 CI arm64 = late L22 reload outside the test's classification window (test gap, not SQLite); F-c M2-AC15-01 CI x64 = **L20 on x64** (teardown `rc 10`, log DB, `INSERT logs`), first counted x64 occurrence; F-d M2-AC15-01 CI arm64 run 47020085200 = `/` never cached on first visit, hypothesis H-d (open). **L20 count M2-S7: 2 (one arm64 Pi, one x64 CI).** Architect (non-blocking): L20 "x64 not measured yet" outdated; if H-d holds, new limitation + upstream candidate + M2-AC15-01 wording. No SE work expected.
- **FLAKE-1 2026-12-06:** WO-F1b done (fix `a89b86d`; M2-AC16-01/-03 green twice on the Pi; negative control S1 failed as intended, reverted). WO-F2 done (`f22b8f0`, `10b6494`): F-d trace consistent with H-d, not proven; FL1-C01 on the Pi 0/30 F-d states. Planner rulings R1–R4 (`3402380`): no larger Pi N, no CI characterisation run; M2-AC15-01 gets a worker-timeline diagnostic (WO-F2b/F2c), keeps failing on the race until the architect rules; a second occurrence makes that ruling blocking. R2: CI proof of the F-b fix = first `main` e2e after merge shows M2-AC16-03 on `ubuntu-26.04-arm` passing at attempt 1 (else FLAKE-1 reopens). R4: the 90-min S1 hang with no output is treated as a harness bug; WO-F3 locates it. **F-e (new):** main e2e 47513283579 M2-AC16-03 CI arm64 attempt 1 failed with the F-b signature (pre-fix), retry passed. **Counts:** late self-reload on CI arm64 2 (F-b, F-e); F-d 1; L20 2 (F-a Pi, F-c x64). Architect (non-blocking, R3): Q2a L20 x64 wording; Q2b new limitation + upstream candidate (planner recommends, M2-AC15-01 wording unchanged). Next: QA executor WO-F2b, WO-F2c, WO-F3; then lead review and merge.
- **M2-S7 CC-4 proof done 2026-12-06** (`ecd513f`): main e2e 47513283579 Firefox records show `ubuntu-26.04` and `ubuntu-26.04-arm`. **x64 Firefox pass 1 of 3** consecutive on `main` (ADR-0007 A6); arm64 Firefox still fails (M2-AC18-01 passed, M2-AC18-02 timed out at 180 s on both attempts). Chromium 60/60 on both runners.
- **FLAKE-1 merged 2026-12-06 (`127ceb3`, review `FLAKE-1-r1` APPROVE, `8448d7d`).** RU-16 at `90ccfa3`: acceptance 327/327, lint clean, harness jest 436, check:workflows OK. FL1-C01 30/30 worker-served twice on the Pi; F-c x64 trace = `N W` vs F-d `N N` (fits H-d, not proven). Follow-ups: (1) **R2 CI proof:** the first `main` e2e containing `127ceb3` must show M2-AC16-03 on `ubuntu-26.04-arm` passing at attempt 1, else FLAKE-1 reopens; (2) architect R3 (Q2a L20 x64 wording, Q2b H-d limitation + upstream candidate), non-blocking; (3) lead minors: wrap the M2-AC15-01 first-visit diagnostic so it can never throw, `sw.stop()` in `finally`; (4) S1 globalSetup hang stays open (hypothesis: `spawnSync` timeout sends SIGTERM only; hardening `killSignal: 'SIGKILL'` needs a work order; any recurrence is a HARD STOP, R4). Next story: M2-S8.
- **FLAKE-1 R3 settled 2026-12-06** (architect `ab6e1a8`, `6740084`; QA `7b74c59`): L20 updated for x64 (F-c counted; x64 rate unknown). New **L25** (first visit may not open offline until one more online visit; H-d consistent, not proven) with a counting tie like L20's; F-d = occurrence 1. Upstream candidate **U25** drafted (ARCHITECTURE §10.1; file with U21). ADR-0001 amended. M2-AC15-01 wording unchanged. **Open for the user: O10** (accept L25, its tie and U25).
- **FLAKE-1 R2 CI proof PASS 2026-12-06:** first `main` e2e containing `127ceb3` (run 47693369621, green) shows M2-AC16-03 passing at attempt 1 on `ubuntu-26.04-arm` (1.2 m) and `ubuntu-26.04`. FLAKE-1 stays closed. Same run, for the QA planner (evidence `~/joplin-web-app-work/ci-evidence/47693369621/`): (a) **new flake on arm64:** M2-AC9-02 (`m2-s4/plugin-jpl.spec.ts:221`) attempt 1 timed out after `backToList` (Sidebar not visible within 60 s, `joplinWebApp.ts:226`), retry passed; signature not yet classified; (b) **x64 Firefox M2-AC18-02 failed both attempts** with browser SQLite failures (`rc 10`/`rc -1` on `INSERT logs`, WEB-SQLITE-1/L20 shape): the x64 Firefox promotion count **resets to 0 of 3** (ADR-0007 A6); arm64 Firefox still fails (M2-AC18-02). Chromium contract 111/111 on both runners; E2E 60/60 x64, 59 + 1 flaky arm64.
- **M2-S8 merged 2026-12-06 (review `M2-S8-r1` APPROVE, `56d2c6e`).** M2-AC14 + NEG PASS on arm64 (Pi); x64 from the first `main` e2e after the merge (Q3). Lead minors: C02 access-log check is weak for the `/shares/<id>` static-root variant (match the full request line) and the plan should say so; two literal timeouts in `PublishDialog` (into FLAKE-2). Architect (non-blocking): Q1 one sentence in L9 (a published note is stored unencrypted on the server, E01 proves it); Q2 rule 6: keep or preserve the dropped query string, and say Caddy cleans the path before matching; L11 Firefox x64 wording (2 passes, 1 failure in three runs), new U24 x64 evidence.
- **FLAKE-2 proposed (planner `2330690`, awaiting user approval):** M2-AC9-02 arm64 flake = our `enablePluginSupport` helper returns before upstream's 100 ms delayed save, so Back opens "There are unsaved changes." and the list never returns. QA-only, XS; work order in `docs/test-plans/M2-S4.md`. Until merged, an attempt-1 failure showing that prompt counts as a FLAKE-2 occurrence (1 so far). x64 Firefox count reset to 0 of 3 (`M2-S7.md`).
