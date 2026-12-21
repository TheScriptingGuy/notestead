# Handover (2026-12-21, orchestrator session ran out of usage)

**In progress: M3-S6a** on `feat/M3-S6-data-api-gateway` (pushed at `8946b36`), in /home/wessell/Joplin-Web-App.
- QA RED + A14 rulings + SE (`13214eb`, `b37481b`, `673dd0a`, `fad878f`, `aca95e4`) + QA VERIFY (`b57df67`, `c87c409`, `58a18a9`): S6a passes on arm64.
- **Lead r1 = CHANGES_REQUESTED** (`docs/reviews/M3-S6a-r1.md`, `8946b36`):
  - **C1 (major):** an aborted queued request leaves a hung upstream request (`gateway.ts:96-122`), so the drain waits `CYCLE_QUEUE_TIMEOUT`. Fix: resolve without forwarding when req/res is already destroyed. QA adds the failing test first.
  - Minors:
    - C2: log 499 on abort.
    - C3: map unexpected `withApi` errors and log them.
    - C5: web log regexps are case-sensitive and literal, while Caddy's `path` matcher is not (`/API`, `/%61pi`).
    - C6: OPTIONS forwarded (optional).
    - C7: `deploy/web/README.md` gateway section.
  - C4: S6b must buffer the body before `withApi`.
- **Next steps:**
  1. QA writes failing tests for C1 (and C2, C3, C5 as it sees fit).
  2. The SE fixes.
  3. QA re-verifies.
  4. Lead r2.
  5. Merge `--no-ff`, write the STATUS bullet (include the main CI on `a60e427` going green, ci 50775273519 and e2e 50775273915, which confirms the `ac8-restart` fix), and push main.
- CI on `aca95e4`: a poll was running; read the results with `gh run list -b feat/M3-S6-data-api-gateway` and pass them to QA for the x64/arm64 rows.

**After S6a:**
- S6b (M3-AC12, M3-AC17) on a new branch. QA's RED tests already exist in `tests/unit/m3-s6b` plus contract `ac12`/`ac17`.
- S6c (M3-AC23): the tunnel rule, O19 = B (LAN only).
- Architect: record O19 decided in ARCHITECTURE.md, and restore the `file:` escape in the M3-AC17 bullet.

Agent ids from this session can't be resumed in a new one. Dispatch fresh agents and point them to the test plan, the review and this file.
