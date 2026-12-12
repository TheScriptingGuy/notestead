# Notestead for Joplin (unofficial): project conventions

The public name is **Notestead**, decided by the user on 2026-10-04. The GitHub repo `TheScriptingGuy/Joplin-Web-App` will be renamed before the first push.

A self-hosted companion stack for Joplin, built from **existing upstream Joplin components**:
1. **Web UI.** Upstream's official react-native-web build of the Joplin mobile app (`packages/app-mobile`, `yarn web`), served as static files. It syncs with the user's existing self-hosted Joplin Server through a same-origin reverse proxy.
2. **Headless Data API.** The pinned `joplin` CLI (npm) runs under a Node supervisor. It provides the same REST Data API as the desktop app, plus periodic sync and E2EE decryption.
3. **MCP server.** Notes, to-dos, alarms (`todo_due`), notebooks, tags, reorganization and sync for AI clients. It builds on the REST Data API and upstream's built-in `/mcp` tools.

Status and plan: `docs/backlog/STATUS.md`. The bootstrap plan and research are in `docs/research/`. Once Phase A is approved, the architecture is in `docs/architecture/ARCHITECTURE.md` and `docs/adr/`.

## Golden rules
- **Reuse, never fork.** Consume upstream Joplin through its published or documented interfaces only:
  - the npm `joplin` CLI and `@joplin/lib` at pinned versions
  - the app-mobile web build at a pinned ref
  - the REST Data API (`readme/api/references/rest_api.md` upstream)
  - MCP JSON-RPC
  - the Joplin Server sync API, used indirectly through upstream's client

  Never copy upstream source into this repo. If a change to upstream is unavoidable, it becomes a file in `patches/` with a written justification and an upstream PR or issue link. Prefer proposing the change upstream.
- **One version pin.** Upstream versions live only in `upstream/joplin-version.json` (web ref, CLI npm version, `joplin/server` test tag). Stay on the same minor version as the user's server and clients (3.7.x).
- **License: AGPL-3.0-or-later**, the same as upstream. New dependencies must have AGPL-compatible licenses.
- **Trademark.** "Joplin" is a registered trademark of JOPLIN SAS, and upstream logos/icons are all-rights-reserved. Don't ship them in images or bundles we publish (overlay our own icons). Use "for Joplin (unofficial)" style naming.
- **Same language and tooling as upstream.** TypeScript, yarn 4 through corepack (`corepack yarn …`), Jest, Playwright, eslint modeled on Joplin's config. Upstream needs Node >= 22.19; the dev box has Node 24.

## Environment (dev machine)
- Raspberry Pi 4: **arm64**, 8 GB RAM, 2 GB swap, 4 cores, Debian-based Raspberry Pi OS.
- **podman 5.4** with `podman-compose` (no docker). Use `podman compose …`. Images must be multi-arch (amd64 + arm64).
- **There is no `yarn` binary;** always use `corepack yarn`. There is no `gh` CLI.
- Playwright Chromium is installed in `~/.cache/ms-playwright`.

**Resource rules:**
- Run only **one heavy job at a time**: builds, `yarn install` of big trees, the E2E suite, container builds. Use 1 Playwright worker locally.
- Put long jobs in the background with a timeout.
- Never change system configuration (swap, apt packages, sudo, systemd, firewall) yourself. Report the need to the orchestrator, who asks the user.

**Working directories outside the repo** (for large or throwaway things):
- `~/joplin-web-app-work/upstream-joplin`: reference clone of laurent22/joplin (clone it if missing; keep it read-only).
- `~/joplin-web-app-work/spikes/<id>`: spike scratch.

## Agent team and workflow
The main Claude session is the **only orchestrator**. It keeps `docs/backlog/STATUS.md` up to date. Agents never dispatch other agents.
- **Concurrency (user, 2026-12-12):** at most one agent runs a heavy job at a time (see the resource rules). Light docs-only work (a test plan, architecture or backlog writing, a review that runs no heavy job) may overlap with it. Each concurrent agent works on its own story branch in its own git worktree under `~/joplin-web-app-work/worktrees/<story-id>`, never in another agent's working tree. Only the orchestrator merges, one story at a time, and it updates STATUS for each story.

| Agent | Owns (writes) |
|---|---|
| `architect` | `docs/architecture/**`, `docs/adr/**`, `docs/spikes/**`, `docs/backlog/M*.md` |
| `qa-specialist` | `docs/testing/**`, `docs/test-plans/**`, `tests/**`, test fixtures and harness config |
| `senior-engineer` | `packages/**`, `deploy/**`, `upstream/**`, `patches/**`, `docs/worklog/**` |
| `ci-cd-specialist` | `.github/**`, `packaging/**`, release tooling config, `docs/delivery/**`, `docs/worklog/**` (its own stories) |
| `lead-engineer` | `docs/reviews/**` (it never edits code) |

**Delivery** (Docker Hub, GHCR, npm, GitHub Releases, MCP Registry, …) belongs to the `ci-cd-specialist`. It investigates channels, builds the GitHub Actions pipelines, and configures registry and GitHub settings through the user's visible Chromium using Playwright.
- **Credentials:** the agent opens the page and ends its turn with a `## HANDOFF` block. The orchestrator relays it to the user and resumes the agent when the user is done. Users enter credentials themselves in the browser, never in chat.
- **Approval:** every outward-facing action (account or repo settings, secrets, first push, first publish per channel) needs the user's explicit approval, one action at a time. Publishing workflows run only in a GitHub `release` environment that requires the user's approval.

**Phase A (architecture and delivery plan):**
1. The architect produces the architecture, ADRs, spike reports and backlog.
2. The ci-cd-specialist produces `docs/delivery/channels.md` (investigation only).
3. The orchestrator commits them.
4. **STOP: the user approves** the architecture, the channel plan and the public name before any QA, engineering or account configuration. After approval, tag `plan-approved-v1`.

**Phase B (per story, on branch `feat/<story-id>-<slug>`):**
1. **QA** owns the test-runner configs (`jest.config.js`, `playwright.config.ts`, test tsconfigs) and writes or updates them in this step, before implementation. QA writes `docs/test-plans/<story>.md`, mapping every acceptance criterion (for example `M2-AC3`) to test IDs per layer, including a negative control where it makes sense. QA commits **failing tests first**.
2. **Senior engineer** (or the **ci-cd-specialist** for pipeline and delivery stories) implements until QA's tests pass. It may **not** edit `tests/**` or ADRs; disagreements go under `## Disputes` in the test plan, and QA decides. It keeps `docs/worklog/<story>.md` with the approach, exact commands run, ADR deviations and test evidence.
3. **QA** runs every layer and appends per-criterion results, with links to logs and traces, to the test plan.
4. **Lead engineer** writes `docs/reviews/<story>-r<N>.md` with the verdict **APPROVE** or **CHANGES_REQUESTED**, keeping code findings and process findings separate. After 3 rounds without approval, the orchestrator escalates to the user.
5. The orchestrator merges with `--no-ff`, never squashing, so the test-first history stays visible.

**Definition of done:**
- Every acceptance-criterion test passes on arm64 (locally) and x64 (CI when available).
- `corepack yarn lint` and type checks are clean.
- Docs are updated.
- QA has signed off and the lead has approved.

## Commits
- Use small, focused commits with a **Conventional Commits** subject, because release-please drives versioning. Examples: `feat(mcp): add set_alarm tool`, `fix(web): …`, `test(e2e): …`, `ci: …`, `docs: …`, `chore: …`. Mark a breaking change with `!` or a `BREAKING CHANGE:` footer.
- Every commit message ends with a trailer naming the agent, then the attribution line:
  ```
  Agent: <architect|qa-specialist|senior-engineer|ci-cd-specialist|lead-engineer|orchestrator>
  Co-Authored-By: Claude Opus 5.5 (1M context) <noreply@anthropic.com>
  Claude-Session: <the session URL given in the orchestrator's dispatch, if any>
  ```
- **Pushing:** the user gave a standing approval on 2026-10-05. The orchestrator fast-forward-pushes `main`, plus story tags, to `origin` (`git@github-notestead:TheScriptingGuy/notestead.git`) after each lead-approved merge, so CI runs on it.
  - **Story branches (standing approval, user, 2026-12-12):** the orchestrator may push `feat/*`, `fix/*` and `docs/*` story branches to `origin` whenever CI evidence helps, so GitHub's x64 and arm64 runners carry heavy test runs instead of the Pi. CI runs on every branch push (`e2e.yml` skips docs-only pushes). Fetch CI results with the `gh` CLI. The Pi still runs at most one heavy job.
  - Never force-push.
  - Releases, publishing (images, npm, registries), repo or account settings, and PRs still need the user's explicit approval, one action at a time.
  - Agents never push.
- Never commit secrets, tokens or real note content.

## Testing conventions
- **Test pyramid:** unit (Jest, mocked Data API client), integration (real CLI profile), contract (a throwaway `joplin/server` container ↔ headless ↔ MCP over real HTTP), E2E (Playwright on a real browser against the web container).
- **Throwaway Joplin Server for tests:** `joplin/server:<pinned tag>` started with the command `node dist/index.js --env dev --env-file /dev/null` and env `JOPLIN_IS_TESTING=1`.
  - `APP_ENV=dev` is ignored by the image.
  - Without `--env-file`, dev mode looks for a credentials file.
  - Recipes are in `docs/spikes/S2/`.
  - Seed with `POST /api/debug {"action":"createTestUsers"}` (`admin@localhost`/`admin`, `user1@example.com`/`111111`).
  - Reset with `clearDatabase`.
  - Readiness: `GET /api/ping` → `{"status":"ok",…}`.
- **Never point automated tests at the user's real Joplin Server.**
- **CLI gotchas** (CLI 3.7.1, verified in spikes S3/S4):
  - Run the headless container with an init process (`podman run --init`). Otherwise stopped CLI children become zombies and hang the sync cycle.
  - A standalone `joplin e2ee enable --password …` exits 0 but saves nothing. Run it inside `joplin batch` together with `sync`.
  - The CLI writes the full Data API token into `log-clipper.txt`. Rotate the token on every start, and never collect that log unredacted.
- **Assert on data** through the Data API or MCP as well as through the UI. Use `expect.poll`/`waitFor`, never fixed sleeps. Isolate per test (fresh browser context and OPFS, fresh profile). Attach server, headless and browser-console logs to failing tests.
- Keep the good patterns from the user's plugin repo (thescriptingguy/joplin-repeating-todos-plugin): negative controls, "type like a user" input helpers, a hand-written `jest.fn` mock module with a reset helper and pinned fake timers.
- **No `.only`, no skipped tests,** and never weaken an assertion to make a test pass.

## Security rules
- The Data API token travels in the query string (`?token=`), so it must never leave the headless container. Redact query strings in all logs.
- MCP writes must **never** reach `POST /notes` with untrusted bodies. That route downloads `file:`/`http(s):` images, so `file:///…/database.sqlite` would exfiltrate the plaintext secrets. Sanitize bodies; prefer upstream `create_note`/`update_note` (which use `Note.save`).
- Destructive MCP tools default to the trash. Permanent delete sits behind a config flag and carries `destructiveHint`.
- Secrets (sync password, E2EE master password, MCP bearer token) come from env/podman secrets, never from the repo.
