# DNS-2 work orders

These orders implement `docs/test-plans/DNS-2.md`. Read that plan first: the story rule, R0, the design decisions D1 to D7, the AC table and the CI-run table are the design. The orders below give the files, the assertions, the commit split, the commands and the stop points. Part A is for the **QA executor (Sonnet)**. Part B is for the **ci-cd-specialist**. Part C lists the later orders (other agents, and the QA work after AC3), so the sequence is visible; they are dispatched separately.

## Sequence and owners
| # | Order | Owner | Commits | Gate to the next |
|---|---|---|---|---|
| 1 | WO-0 pre-flight | QA executor | none | clean state, versions recorded |
| 2 | WO-1 AC1 and AC2-wiring static tests (RED) | QA executor | `test(acceptance)` | RED logged |
| 3 | WO-2 timeline and events unit tests (RED) | QA executor | `test(harness)` | RED logged |
| 4 | WO-3 probe contract tests (RED) | QA executor | `test(contract)` | RED logged |
| 5 | WO-4 the RED run, all three | QA executor | none | each fails for the right reason |
| 6 | WO-5 timeline module and tool (GREEN) | QA executor | `test(harness)` | unit green |
| 7 | WO-6 probe fixture, events logger, stack service (GREEN) | QA executor | `test(harness)`, `test(stack)` | contract dns-2 green, shared sets green |
| 8 | WO-7 strategy entry | QA executor | `docs(testing)` | |
| 9 | WO-8 record, HARD STOP | QA executor | `docs(test-plans)` | planner check (signed off, RU-D4) |
| 9b | WO-10 after V-E1 (RU-D9, RU-D11); its push is E2 (RU-D10) | QA executor | `test(contract)`, `test(harness)` ×3, `docs(test-plans)` | planner check, then the push |
| 9a | WO-9 the tool keeps contract probes out of D7 (RED → GREEN, RU-D6) | QA executor | `test(harness)` ×2 | must land before E1; independent of CC-1/CC-2 |
| 10 | CC-1 `runner-dns-evidence` step (AC1) | ci-cd | `ci:` | `dns2-a1-01` green |
| 11 | CC-2 `dns-timeline` and `aardvark-journal` steps | ci-cd | `ci:` | `dns2-a2-*` green |
| 12 | push **E1** | orchestrator (user approval) | none | E1 finished |
| 13 | CC-4 download E1; V-E1 tables | ci-cd, then QA executor | `docs(test-plans)` | probe and events worked on both runners, else E2' |
| 14 | CC-3 dispatch **E2** (same head) | ci-cd in the user's browser (user approval) | none | E2 finished |
| 15 | CC-4 download E2; V-E2 tables | ci-cd, then QA executor | `docs(test-plans)` | |
| 16 | the AC2 finding (D7) | QA planner | `docs(test-plans)` | `n ≥ 3` per runner, else E3 |
| 17 | AC3 decision | architect (lead checks) | `docs(adr)`/`docs(backlog)` | approved bound |
| 18 | WO-L1 AC4 scan rule (RED → GREEN), WO-L2 mitigation tests (RED) | QA executor | `test(...)` | RED logged |
| 19 | the mitigation | senior engineer | `fix(...)` + worklog | WO-L2 green |
| 20 | VERIFY on the Pi, push **R-3**, lead review, merge, **M1…M3** | QA, orchestrator, lead | | AC4, AC5 |

The executor stops at the end of WO-8. Nothing after row 9 is in its first dispatch.

---

# Part A: QA executor (Sonnet)

## Rules for every order
- **Branch:** `feat/DNS-2-proxy-dns`. WO-0 checks it.
- **Commit trailer**, at the end of every message:
  ```
  Agent: qa-specialist
  Co-Authored-By: Claude Opus 5.5 (1M context) <noreply@anthropic.com>
  Claude-Session: https://claude.ai/code/session_01HDZtZf644tRb9aJyBFPmyj
  ```
  If the orchestrator's dispatch names your model, use it in `Co-Authored-By`.
- **Commit subjects:** `test(...)`, `chore(...)`, `docs(testing)` or `docs(test-plans)` only. Never `feat`, `fix` or `ci`. Never push. Stage by path (`git add <path>`), never `git add -A`.
- **Paths:** write only `tests/**`, `docs/testing/**` and `docs/test-plans/DNS-2*.md` (the RED, GREEN and `## Findings (executor)` sections only). Never write `.github/**`, `deploy/**`, `packages/**`, `upstream/**`, `eslint.config.js`, ADRs, the architecture, the backlog or STATUS.
- **Test-first history:** an order marked RED is its own commit, before the code that makes it pass.
  - Before the RED commit: `corepack yarn eslint --max-warnings 0 <its files>` is clean; `corepack yarn tsc -p tsconfig.json` (and `-p tests/acceptance/tsconfig.json` for `.mts`) reports **only** the missing modules or exports the RED is about. Never a stub.
  - The GREEN commit touches the support code only, never the RED test's assertions. If it touches a shared harness module (`tests/stack/stack.ts`, `tests/stack/images.ts`, `tests/stack/compose*.yaml`, `tests/contract/support/podman.ts`, the reporter, `tests/support/redact.ts`, `tests/support/uploadGate.ts`), it also runs `corepack yarn jest tests/unit/harness tests/integration/harness`. All must pass.
- **Tests:** no `.only`, `.skip`, `fixme`, `waitForTimeout` or sleeps. Wait only with `waitFor` (`tests/support/poll.ts`) or `expect.poll`. Never weaken an assertion. **Never change a threshold of D6 or D7** (1 s, 2 s, 3 s, 5 s, 80 %, 0.01, 0.2, 40 and 20 samples): they are planner-owned. Failure messages name fields, series and counts, never log content.
- **The story rule:** nothing you write waits, retries or skips because of a `lookup` line or a probe stall. The probe observes only.
- **Run environment (every heavy command):**
  ```sh
  cd ~/Joplin-Web-App
  export NOTESTEAD_WEB_ARTIFACT=$HOME/joplin-web-app-work/ci-evidence/44916780204/extracted/web-bundle-v3.7.21
  export NOTESTEAD_KEEP_IMAGE=1
  run() { log=$1; shift; mkdir -p "$(dirname "$log")"; s=$(date +%s); LANG=C.UTF-8 timeout "${T:-100m}" "$@" > "$log" 2>&1; c=$?; echo "# duration $(( $(date +%s) - s )) s; exit $c" >> "$log"; return $c; }
  e2e_pre() { [ -d test-results/e2e/stack ] && mkdir -p test-results/verify/dns-2/stale-stack && mv test-results/e2e/stack "test-results/verify/dns-2/stale-stack/$(date +%s)"; true; }
  IMG="NOTESTEAD_WEB_IMAGE=localhost/notestead-web:stack-test NOTESTEAD_HEADLESS_IMAGE=localhost/notestead-headless:stack-test NOTESTEAD_DEVICE_IMAGE=localhost/notestead-test-device:3.7.1"
  ```
  - Use `$IMG` only after WO-0 step 4 confirms the kept images; otherwise let the harness build and keep them.
  - Logs: `test-results/verify/dns-2/<phase>/<name>.log`, `<phase>` = `pre`, `red`, `green` or `run`.
- **Resources (the Pi: arm64, 8 GB RAM, 4 cores, podman 5.4.2):**
  - **One heavy job at a time:** image builds (the web, headless, device and probe images), any contract run, any E2E run, a full `yarn lint`. In the background, with `timeout`. One Playwright worker; never pass `--workers`.
  - Before each heavy job, `free -m` and `df -h ~` into its log dir. Under 1.5 GB available memory or under 5 GB free disk: **HARD STOP**.
  - **Never change system configuration:** no `sudo`, no apt, no `sysctl`, no swap, no systemd units, no firewall, no `containers.conf`, no `registries.conf`. If something seems to need one, **HARD STOP** and say what.
- **Podman hygiene:**
  - **Never touch `byparr`** or any podman container, network, volume, pod or image that does not carry the label `io.github.thescriptingguy.notestead.test`. Never run `podman system prune`, `podman rm -a`, `podman network prune`, `podman volume prune`, `podman image prune`, `podman rmi`, `tag` or `untag`. Removal is by the harness's own label sweep only.
  - A test-labelled container or stack you did not start: **HARD STOP**; do not remove it.
  - Reading `podman events` host-wide is allowed (D4); writing an unlabelled name into any file is not.
- **Network:** pulling `docker.io/library/golang` (WO-6) and reading podman's source on GitHub (WO-2) are the only internet uses. Never point anything at a real Joplin Server.

### Stop points
- **HARD STOP.** Allowed: collect evidence (logs, `podman ps -a --filter label=io.github.thescriptingguy.notestead.test`, the probe log, the events file), re-run the **same** command once only if the order says so, revert temporary edits, write the finding under `## Findings (executor)` in `docs/test-plans/DNS-2.md` (uncommitted), and end your turn with a report: order and step, what happened, evidence paths, your view of the cause, `git status --short`. **Not allowed:** changing code, tests, thresholds or config; adding a retry, a wait or a workaround; committing; continuing with other orders; removing containers or images.
- **RECORD.** Write the observation under `## Findings (executor)` with its evidence, and continue. Change nothing because of it.

---

## WO-0: Pre-flight (no commit)
1. `git branch --show-current` is `feat/DNS-2-proxy-dns`; `git status --short` is empty; `git log --oneline -2` shows the planner's plan commit on top of `d478073`. Otherwise **HARD STOP**.
2. Into `test-results/verify/dns-2/pre/versions.log`: `podman version`, `podman info --format '{{json .Host.NetworkBackendInfo}}'`, `podman info --format '{{.Host.EventLogger}}'`, `node --version`, `free -m`, `df -h ~`.
3. Into `pre/podman-before.txt`: `podman ps -a --format '{{.Names}} {{.Labels}}'`, `podman network ls`, `podman images --format '{{.Repository}}:{{.Tag}} {{.Digest}}'`. Only `byparr` items may be unlabelled. A `nst-*` item you did not start: **HARD STOP**.
4. **RECORD** whether the three kept tags of `$IMG` exist, and whether the web tag was built from the artifact above (as M2-S5 WO-0 step 4 checked it).
5. **The Caddy Go version** (needed by D1 and `dns2-c0`): `podman run --rm --entrypoint caddy <the web image> build-info | head -5` (the kept web tag, or the image the contract `globalSetup` builds). Record the `go` line. Then choose the image `docker.io/library/golang:<that minor>-alpine` and resolve its **multi-arch index digest** (`podman manifest inspect docker.io/library/golang:<minor>-alpine`, which must list `linux/amd64` and `linux/arm64`; the digest of the index, not of one platform). Record both. If no such tag exists: **HARD STOP**.
6. **One real podman 5.4.2 events sample:** start a labelled throwaway container (`podman run --rm --label io.github.thescriptingguy.notestead.test=contract --name nst-dns2-evsample-<rand> docker.io/library/node:22-bookworm-slim true`) and capture `podman events --stream=false --since 2m --filter container=nst-dns2-evsample-<rand> --format json`. Do the same for a `podman network connect` of a labelled throwaway container to a labelled throwaway network, then remove both by name. Save to `pre/events-5.4.2.jsonl`. These are the Pi samples for `u02`; strip nothing else, they hold only test names.

## WO-1: AC1 and AC2-wiring static tests (RED commit)
Files:
- `tests/acceptance/support/runnerEvidence.mts`: a pure checker, `checkReadOnlyStep(stepRun: string): Violation[]` and `checkRunnerEvidenceStep(workflowText: string): Violation[]`, `checkDnsWiring(workflowText: string): Violation[]`. `Violation = { rule: string; line: number; text: string }`. Parse YAML with the `yaml` package, as `tests/acceptance/ci-m2-s2/timeouts.test.mts` does.
  - **Read-only rules (`checkReadOnlyStep`), plan D8:** forbidden tokens: `sudo`, `apt`, `apt-get`, `dpkg -i`, `dpkg --install`, `snap`, `pip`, `curl`, `wget`, `install` (as a word), `systemctl`, `sysctl`, `containers.conf`, `registries.conf`, `sed -i`, `cp `, `mv `, `rm ` (but `podman network rm` and `podman rm` of a name created in the same step are allowed), `tee` unless `tee -a "$GITHUB_STEP_SUMMARY"`, and any `>`/`>>` redirection whose target is not `"$GITHUB_STEP_SUMMARY"`, `"$GITHUB_OUTPUT"`, `/dev/null` or `&1`/`&2`. Allowed ephemeral podman objects: `podman network create` and `podman run --rm`, each with the `io.github.thescriptingguy.notestead.test` label and each network removed by name in the same step.
  - **AC1 rules (`checkRunnerEvidenceStep`):** the plan's `dns2-a1-01` cell, word for word. Each required command must be on its own line ending in `|| echo "<command> exit $?"` or an equivalent `||` fallback.
  - **Wiring rules (`checkDnsWiring`):** the plan's `dns2-a2-01…03` cells.
- `tests/fixtures/dns-2/workflows/valid.yml.fixture`: a minimal workflow with a `test` job whose steps are `id: podman`, `id: runner-dns-evidence` (written to the rules), `id: contract`, `id: gate`, `id: dns-timeline`, `id: aardvark-journal`, `upload`. Outside `.github/`, with the `.fixture` suffix (as `tests/fixtures/m1-s3/workflows/`).
- `tests/fixtures/dns-2/workflows/invalid/n01…n07-*.yml.fixture`: each the valid fixture with the **one** edit named in the plan's `dns2-a1-n01…n07` row. Add, in the test, a check that each invalid file differs from the valid one in exactly that edit (as `tests/acceptance/support/workflows.mts` does with `edits`).
- `tests/acceptance/dns-2/ac1-runner-evidence.test.mts`: `dns2-a1-01` (live `e2e.yml`), `dns2-a1-02` (valid fixture: no violation), `dns2-a1-n01…n07` (each: exactly one violation, with the expected `rule`).
- `tests/acceptance/dns-2/ac2-ci-wiring.test.mts`: `dns2-a2-01…03` on the live `e2e.yml`, plus the same rules on the valid fixture (positive control).

Commit: `test(acceptance): DNS-2 AC1 runner evidence and AC2 CI wiring, static checks (RED)`.

## WO-2: Timeline and events unit tests (RED commit)
- `tests/unit/harness/dnsTimeline.test.ts`: `u01`, `u03…u15` as listed in the plan. Import from `../../support/dnsTimeline.ts` (missing: that is the RED). Expected exports (the GREEN must provide exactly these): `parseProbeLog`, `findStalls`, `findEpisodes`, `nearestEventBefore`, `coverage`, `binomialTail`, `verdict`, `joinCaddyLines`, `probeGaps`, `runnerOfPath`, `stackOfPath`, `buildReport`. Write the types you need in the test file's imports; do not create the module.
- `tests/unit/harness/podmanEvents.test.ts`: `u02` and `u16`. Import from `../../stack/podmanEvents.ts` (missing): `normaliseEventLine(line: string, isTestName: (name: string) => boolean)` and `normaliseEventStream(text: string, …)`.
  - The 5.4.2 sample: from `pre/events-5.4.2.jsonl`, pasted as a literal (test names only).
  - The 4.9.3 sample: build it from podman v4.9.3's event JSON (read `libpod/events/config.go` and `libpod/events/events.go` at tag `v4.9.3` on GitHub, raw view) and cite those paths and the tag in a comment. Mark it in a comment as "to be replaced by run E1's real sample (`runner-dns-evidence` step)".
- Synthetic probe lines only. No real log content, no real Caddy line copied from evidence (build Caddy lines with the same fields: `level`, `ts`, `msg`, `request.remote_ip`, `request.method`, `request.uri`, `duration`, `status`).
- The `u11` values: compute three binomial tails by hand (for example `n=5, m=5, c=0.1` → `1e-5`), and write the arithmetic in a comment.

Commit: `test(harness): DNS-2 timeline join and podman events normalisation, unit tests (RED)`.

## WO-3: Probe contract tests (RED commit)
- `tests/contract/dns-2/dns-watch.test.ts`: `dns2-c0…c4` as in the plan, one file, one worker. Results to `test-results/contract/dns-2/dns-watch/`.
  - Reuse DNS-1's F-SINK and helpers from `tests/contract/support/dns.ts` (`startSink`, `sinkQueries`, `baseResolvConf`, `writeResolvVariants`) and `createStack`/`startContainer`/`teardownStack` from `tests/contract/support/podman.ts`. Do not change DNS-1's helpers' behaviour; add a parameter only if it defaults to today's behaviour.
  - New helpers come from `../support/dnsWatch.ts` (missing: the RED): `dnsWatchImage()`, `startDnsWatch(stack, { role, host, networks, resolvConf? })`, `probeLog(name)`, `waitForSamples(name, series, count)`, and the events logger from `../../stack/podmanEvents.ts` (`startEventLog(logsDir)` returning `{ stop(): Promise<string> }`).
  - The target for `server` in c1 to c4 is a small labelled idle container (`node -e "setInterval(()=>{}, 1 << 30)"` on the node image) with `--network-alias server`, not a Joplin server: the probe only needs the name.
  - c1 uses a second, `--internal`, labelled network so the probe has two nameservers, like `web`. Derive its `resolv.base` from podman (a throwaway on both networks), never hand-written.
  - Every waiting step is `waitFor` with a bound: c1 waits for 40 samples per `ns` series (about 20 s; bound 60 s); c2 and c3 wait for at least 4 completed timeouts on the sink series (bound 60 s).
  - The timeline verdicts in c1 to c3 are computed by `buildReport` from `tests/support/dnsTimeline.ts` on the real log and the real events file, not by ad hoc parsing in the test.
- `tests/contract/dns-2/stack-probe.test.ts`: `dns2-s1`, with a real compose stack (`newStack`, `upCore`, `downStack` from `tests/stack/stack.ts`). Its RED: `upCore` brings no `dns-watch`, so the "healthy `dns-watch`" assertion fails (or the import of a new export fails: name it in the RED record).

Commit: `test(contract): DNS-2 dns-watch probe, planted-stall NEG and stack probe (RED)`.

## WO-4: The RED run (no commit)
One at a time, logs under `red/`:
1. `run red/acceptance.log node --test --test-concurrency=1 --test-reporter=spec 'tests/acceptance/dns-2/*.test.mts'`. **Expected:** `dns2-a1-01` and `dns2-a2-01…03` fail, naming the missing step ids; `dns2-a1-02` and `n01…n07` pass. Anything else: **HARD STOP**.
2. `run red/unit.log corepack yarn jest tests/unit/harness/dnsTimeline.test.ts tests/unit/harness/podmanEvents.test.ts`. **Expected:** both suites fail at the import of the missing modules, and nothing else.
3. `T=30m run red/contract.log corepack yarn jest -c jest.contract.config.js tests/contract/dns-2`. **Expected:** `dns-watch.test.ts` fails at the import of `dnsWatch.ts`; `stack-probe.test.ts` fails as recorded in WO-3. A harness failure (a stack that does not start, a leftover) is a **HARD STOP**.
4. Paste the failing lines (test id and message only) into `## RED (DNS-2, <date>, Pi arm64)` in `docs/test-plans/DNS-2.md`, uncommitted until WO-8.

## WO-5: Timeline module and tool (GREEN commit)
- `tests/support/dnsTimeline.ts`: the exports of WO-2, exactly per D6 and D7. Pure functions, no I/O.
- `tests/harness/tools/dns-timeline.ts`: `node tests/harness/tools/dns-timeline.ts <dir>... [--out <file>]`. Walks the dirs, groups per runner and stack (a stack = a dir holding `*_dns-watch_1.log` or `nst-*-dnswatch-*.log`, `podman-events.jsonl` and `*_web_1.log`), prints the JSON report (D6) and writes it to `--out` (default `test-results/dns-timeline.json`). Exit 0 on a report (whatever it says), 1 only when an input cannot be read, 2 on usage. It never prints a log line.
- `run green/unit.log corepack yarn jest tests/unit/harness/dnsTimeline.test.ts tests/unit/harness/podmanEvents.test.ts` (`podmanEvents` still RED until WO-6 is fine; say so in the log name `green/unit-wo5.log`).

Commit: `test(harness): DNS-2 timeline join and the dns-timeline tool (GREEN)`.

## WO-6: Probe fixture, events logger, stack service (GREEN commits)
1. **The probe** (`tests/fixtures/dns-2/dns-watch/`): `main.go`, `go.mod`, `Containerfile`, per D1 to D3. SPDX header `AGPL-3.0-or-later`. The `Containerfile` uses the WO-0 digest, `RUN go vet ./... && CGO_ENABLED=0 go build -trimpath -o /dns-watch .`, and `FROM scratch`; it sets `USER 65534`. `-health` exits 0 only when the heartbeat file is younger than 3 s.
2. **The image:** `tests/stack/images.ts` gets `dnsWatch` (env `NOTESTEAD_DNS_WATCH_IMAGE`, else built from the fixture as `localhost/notestead-dns-watch:stack-test`, recorded in `built` so teardown removes it unless `NOTESTEAD_KEEP_IMAGE=1`). `tests/contract/support/dnsWatch.ts` uses the same builder.
3. **The events logger** `tests/stack/podmanEvents.ts`, per D4: `startEventLog(logsDir)` spawns `podman events --format json --filter type=container --filter type=network --until <now + 3 h>`, writes the raw stream to a file under the stack's work dir (not the logs dir), and `stop()` kills it, normalises it into `<logsDir>/podman-events.jsonl` and deletes the raw file. The test-name predicate is the test label on the container or network (from the event's attributes; for a network event without labels, a name with the `nst-` prefix of this harness).
4. **The stack service:** `tests/stack/compose.yaml` gets `dns-watch` on `front` and `back` (`read_only`, `cap_drop: ALL`, `no-new-privileges`, a tmpfs for the heartbeat, `mem_limit: 32m`, the stack labels, healthcheck `["CMD", "/dns-watch", "-health"]`), `depends_on: server: condition: service_started`. `tests/stack/stack.ts`: `coreServices` includes it, `newStack` starts the events logger before `upCore`, `downStack` writes `dns-watch`'s log like the others and stops the logger **before** the label sweep. The logger must also stop if `upCore` fails.
5. Commit the probe, image and `dnsWatch.ts` as `test(harness): DNS-2 dns-watch probe image (Go resolver) and contract helpers (GREEN)`; then the logger and the stack as `test(stack): DNS-2 dns-watch in every compose stack, with the podman events log (GREEN)`.
6. **Runs, one at a time** (`green/`):
   - `unit.log`: `corepack yarn jest tests/unit/harness tests/integration/harness` (shared modules changed);
   - `acceptance.log`: the DNS-2 acceptance files (AC1/AC2 static still RED: expected, until CC-1/CC-2), plus `tests/acceptance/m1-s8/*.test.mts` (workflow and stack contracts);
   - `contract-dns2.log`: `tests/contract/dns-2` (all green);
   - `contract-dns1.log`: `tests/contract/dns-1` (AC5's baseline, unchanged, green);
   - `contract-stack.log`: `tests/contract/m1-s6 tests/contract/m1-s6a tests/contract/m1-s7`;
   - `e2e-ws.log`: `e2e_pre`, then `corepack yarn playwright test tests/e2e/m1-s7/walking-skeleton.spec.ts`, then `scan-l20.ts` as usual;
   - `timeline-pi.log`: `node tests/harness/tools/dns-timeline.ts test-results/contract test-results/e2e/stack --out test-results/verify/dns-2/green/dns-timeline-pi.json`. This is the Pi control (D7). **RECORD** its `n` and any episode.
   - `lint.log`: `corepack yarn lint` (heavy, alone).
   Any failure other than the expected AC1/AC2 static REDs: **HARD STOP**. In particular, if one `ns` series of the stack probe answers `nxdomain` for `server` every time (for example the `back` gateway), that is a fact about aardvark the planner must rule on: **HARD STOP**, never a changed assertion. A probe episode on the Pi is a **RECORD**, never a stop and never a change.
7. **Upload gate check:** `node tests/harness/upload-gate.ts --root test-results --summary test-results/verify/dns-2/green/gate.json` exits 0, and no raw events file exists under `test-results/` (`find test-results -name '*.raw*'` is empty).

## WO-7: Strategy entry (`docs(testing)` commit)
In `docs/testing/strategy.md`:
- §4 Fixtures: **F-DNSWATCH** (D1 to D5: what it resolves, where it runs, the log, the events log and its name rule) and the planned **F-STALL** as "planned, after AC3".
- §5 Rules: "Proxy DNS evidence" gets the timeline tool and the rule that the probe only observes.
- §6 Flake policy: the DNS-2 story rule, word for word from the plan.
- §7: the podman 4.9.3 versus 5.4.2 events-format note.
Commit: `docs(testing): DNS-2 dns-watch probe, podman events log and the timeline join`.

## WO-8: Record and report (`docs(test-plans)` commit), then HARD STOP
In `docs/test-plans/DNS-2.md`: complete `## RED (DNS-2, …)` and add `## GREEN (DNS-2, …, Pi arm64)` with each command, its duration, its exit code and its log path; the WO-0 versions, the Caddy Go version and the golang digest; the Pi timeline report's `n`, episodes and coverage; any RECORDs under `## Findings (executor)`. Commit `docs(test-plans): DNS-2 RED and GREEN on the Pi`. Then report to the orchestrator: commits, per-test status, the RED lines, the Pi control, open RECORDs, `git status --short`. **Stop here.**

## WO-9: The tool keeps the contract probes out of D7 (RED → GREEN, RU-D6)
- **RED** (`test(harness)`), in `tests/unit/harness/dnsTimeline.test.ts`:
  - `u19`: a runner with one compose stack (a `*_dns-watch_1.log`) and one contract probe (`nst-<suite>-dnswatch-<role>-<run>.log`) carrying a planted all-ns episode: the runner's `n`, `m`, `c` and verdict equal those of the compose stack alone; the probe is listed under the runner's `controls` with its episode count and `kind: 'contract-probe'`; each compose stack has `kind: 'compose'`.
  - `u20`: a runner with only contract probes: `n = 0`, verdict `not established` (`n < 3`), `controls` lists them.
- **GREEN** (`test(harness)`): `buildReport` classifies a stack by its probe-log name (`_dns-watch_1.log` → `compose`, `nst-*-dnswatch-*.log` → `contract-probe`), computes the runner figures over `compose` stacks only, and lists the others under `controls`. The Caddy join is unchanged (contract probes have no stack `web` log).
- Runs: `corepack yarn jest tests/unit/harness tests/integration/harness` (green), and the tool once more over the Pi tree (`timeline-pi-wo9.log`): the runner `local` must show `n = 0` with the contract probes under `controls`.
- Record both in `## GREEN` of the plan (`docs(test-plans)` commit). Then stop and report.

## WO-10: After V-E1: `dns2-c0`, the real 4.9.3 sample and the web-order join (RU-D9, RU-D11)
The rules of Part A apply. Evidence: `~/joplin-web-app-work/ci-evidence/46245643358/`.
1. **`dns2-c0` (RU-D9), one `test(contract)` commit:**
   - F1: `expect([...header.nameservers].sort()).toEqual([...nameservers(base)].sort())`, keeping `toHaveLength(2)`;
   - F2: `podman cp <probe>:/etc/resolv.conf <logsDir>/probe-resolv.conf` (labelled names only), then `expect(header.nameservers).toEqual(nameservers(<that file>))` in order;
   - the commit message cites RU-D9 and RU-D7's rule.

   **Sensitivity (no commit):** reverse the F2 expected list in a scratch edit, run `tests/contract/dns-2` once, and confirm `dns2-c0` fails on F2 with the reversed list. Then `git checkout -- tests/contract/dns-2/dns-watch.test.ts`. Log it as `sens/c0-f2.log`.
2. **Amended by RU-D12 (in the plan), which replaces this step:** `u02` stays unchanged except its comment; add `u02b` with E1's real `start`/`died`/`remove` lines, then the `sens/u02b.log` sensitivity run. *Original text, superseded:* **`u02` (RU-D9), one `test(harness)` commit:** replace the synthesized 4.9.3 sample with the real container-filtered line or lines from E1's AC1 step, from `x64-job-141292153185.log`. Keep test names only; the container name `nst-runner-evidence-ctr` and its label are test names. Every assertion of `u02` must stay unchanged and pass. If one would have to change: **HARD STOP**.
3. **RU-D11 (RED → GREEN):**
   - RED, `test(harness)`: `u21` and `u22` in `tests/unit/harness/dnsTimeline.test.ts`, as the ruling defines them.
   - GREEN, `test(harness)`: in `tests/support/dnsTimeline.ts`, `webOrder` and `nearest` on each Caddy line, from `web-resolv.conf`; `unknown` when that file is missing.
   - D7, the precondition and the runner figures are **unchanged**. A diff that touches them is a stop.
4. **Runs** (one at a time):
   - `corepack yarn jest tests/unit/harness tests/integration/harness`;
   - `corepack yarn jest -c jest.contract.config.js tests/contract/dns-2`;
   - `corepack yarn lint`;
   - the tool over E1's artifacts: `node tests/harness/tools/dns-timeline.ts ~/joplin-web-app-work/ci-evidence/46245643358/test-results-e2e-ubuntu-24.04 ~/joplin-web-app-work/ci-evidence/46245643358/test-results-e2e-ubuntu-24.04-arm --out test-results/ci/46245643358/dns-timeline-wo10.json`. Check that its `n`, `m`, `c`, precondition and verdict equal V-E1's for each runner. Any difference: **HARD STOP**.
5. **Record:** add `## WO-10` to the plan (commands, durations, exits, logs, the sensitivity result, and the `webOrder` classes of E1's six Caddy lines with their nearest events, no verdict), commit it as `docs(test-plans)`, and stop. No push: the orchestrator's push of this head is E2 (RU-D10).

## V-E2 (QA executor; after CC-4 for E2)
- As V-E1, for E2, plus the tool's report pooled over E1 and E2 per runner: pass both runs' artifact dirs in one call.
- **No verdict.** If a runner has `n < 3` pooled, say so; the planner decides on E3.

## Under ADR-0012 (2026-11-30): WO-11 to WO-15 (QA executor) and CC-5 (ci-cd)
These replace WO-L1 and WO-L2. The design is the plan's "Replan under ADR-0012" (P1 to P4 and the test table). The rules of Part A apply unchanged: paths, one heavy job at a time, no system changes, never touch byparr, the HARD STOP and RECORD rules, the RED-first rule, and RU-D7 for corrections.

**Extra paths for this phase:** the executor may write the root `package.json` and `yarn.lock` (P1, WO-14 only) and `tests/e2e/support/chromium.ts` comments. Never `deploy/**`, `.github/**` or `packages/**`.

### Dispatch order up to the R-3 push
| # | Dispatch | Owner | Gate to the next |
|---|---|---|---|
| 1 | WO-11 to WO-13 (guards, the AC4 rule and the gate, F-STALL and `dns2-c5*`), then stop | QA executor | the RED and GREEN record; `dns2-gate-neg` NO-GO on E1 and E2 |
| 2 | WO-14 (the Playwright 1.61.1 pin and the Pi verify) and WO-15 (strategy, record), then stop | QA executor | full contract and E2E green on the Pi; L20 and H-SWU-01 recorded |
| 3 | CC-5 (the runner move and the 26.04 checks) | ci-cd | `dns2-g2` and `ac22` green; `check:workflows` clean |
| 4 | planner check of 1 to 3 | QA planner | R-3 cleared |
| 5 | **the R-3 push** (the user approves) | orchestrator | |
| (6) | CC-4 for R-3, then V-R3 (`dns2-gate --mode r3`), then the planner's GO/NO-GO | ci-cd, QA executor, QA planner | |

Dispatches 2 and 3 are independent. The orchestrator may swap them, but CC-5 needs WO-11's `ac22` and `dns2-g2` changes, so **3 always comes after 1**.

## WO-11: The static guards and the M1-S8 runner constants (RED where it can be)
- `tests/acceptance/dns-2/guards.test.mts`, with the support in `tests/acceptance/support/dns2Guards.mts` and the NEG fixtures under `tests/fixtures/dns-2/guards/`:
  - `dns2-g1` and its NEGs: green at once (the guard holds); the NEGs prove it can fail;
  - `dns2-g2` and its NEGs: **red** on the live `e2e.yml`;
  - `dns2-g3` and its NEGs: **red** on the live `package.json` and `yarn.lock`.

  The NEG fixtures are copies of the real file with **one** edit each, checked as in WO-1.
- `tests/acceptance/m1-s8/ac22-e2e-workflow.test.mts`: split the constants into the **test-job runners** `['ubuntu-26.04', 'ubuntu-26.04-arm']` and the **bundle runner** `ubuntu-24.04`, and use the test-job arm64 label wherever the file means "the arm64 test job". Do not change any assertion's logic; the file header and the plan say why (ADR-0012 §1). Expected RED: the E-tests that name the test runners fail until CC-5.
- One RED commit: `test(acceptance): DNS-2 guards for the bounds, the 26.04 test matrix and the Playwright pin; M1-S8 test runners to 26.04 (RED, ADR-0012)`.
- Log `red/wo11.log`. The expected failures are named in the record; any other failure is a HARD STOP.

## WO-12: The AC4 scan rule and the gate (RED → GREEN), and the NEG over E1 and E2
1. **RED,** one `test(harness)` commit:
   - `dns2-u4-01…10` in `tests/unit/harness/proxyDnsScan.test.ts`;
   - `dns2-gate-u01…u12` in `tests/unit/harness/dns2Gate.test.ts`, against the missing `tests/support/dns2Gate.ts`.

   Synthetic inputs only. The job-log samples imitate GitHub's line prefix (`2026-11-29T09:06:13.1234567Z `) and the AC1 block's commands as `e2e.yml` writes them. Take the shape from `x64-job-141292153185.log`, but no line is copied verbatim except the version strings.
2. **GREEN,** one or two `test(harness)` commits:
   - `proxyDnsScan.ts` gains the `dns2-ac4` rule, with the named list as a constant (M1-AC20 only, plan u4-04) and `expectedControl`;
   - `scan-proxy-dns.ts --rule dns2-ac4`;
   - `dns2Gate.ts` plus `tests/harness/tools/dns2-gate.ts`: `node tests/harness/tools/dns2-gate.ts --mode r3|ac4 --job-log <runner>=<file> ... <artifact dir>...`. It reads the AC1 block from the job logs, the scan and the timeline from the artifacts (compose stacks only, RU-D6), and Jest JSON plus JUnit for failures and flakies. It prints a per-runner and per-run JSON verdict with every reason. Exit 0 on GO, 3 on NO-GO, 1 on unreadable input, 2 on usage.
3. **`dns2-gate-neg` (no commit; recorded):** run the gate in `r3` mode over E1 (`46245643358`) and over E2 (`46267123357`), with their job logs.
   - **Expected:** NO-GO on all four runner-runs, with the reasons named in the plan row.
   - If the gate says GO for any of them, or the reasons differ: **HARD STOP**.
   - Log `green/gate-neg-e1.log` and `green/gate-neg-e2.log`.
4. Runs: `corepack yarn jest tests/unit/harness tests/integration/harness`.

## WO-13: F-STALL and `dns2-c5a…d` (RED → GREEN)
1. **RED** (`test(contract)`): `tests/contract/dns-2/silence.test.ts` with `dns2-c5a…d` as in the plan's table. It reuses `createStack`, `startJoplinServer` (alias `server`), `startWeb` with `resolvConf`, `baseResolvConf`, `sessionFor`, `direct`, `compareUploadedItem` and the DNS-1 `noteItem` shape. Its helpers come from the missing `tests/contract/support/stall.ts`: `startStall(stack)`, `arm(stall, ms, client?)`, `stallLog(stall)`, `stallOnlyResolv(stack, base, ip)`.
   - Each case starts a **fresh `web`** and arms the silence immediately before its request.
   - Every wait is `waitFor`, including "the silence has ended": wait for the fixture's `quiet-end` line, never a sleep.
   - The bounds (9 s, 4 s floor, 10 s ± 0.5 s) are planner-owned.
   - Log `red/wo13.log` (expected: the import of `stall.ts` fails).
2. **GREEN** (`test(harness)`): `tests/fixtures/dns-2/udp-stall.mjs` and `tests/contract/support/stall.ts`, per F-STALL. Log `green/contract-dns2.log` for `tests/contract/dns-2`, all cases.
   - A case that fails with the fixture shown working (the dropped-query self-check passes and the post-silence 200 holds) is a **product finding** for the planner, never a changed bound.
   - **Sensitivity (no commit):** run `dns2-c5b` with S = 3 s in a scratch edit. It must fail on its 502 assertion. Revert. Log `sens/c5b-short.log`.
3. Then `tests/contract/dns-1` (`green/contract-dns1.log`): green, unchanged.

## WO-14: Playwright 1.61.1 (P1, P2) and the Pi verify
1. **Pre-flight:**
   - `free -m` and `df -h ~`;
   - `ls ~/.cache/ms-playwright`;
   - the current `corepack yarn playwright --version`;
   - `git status` clean.
2. **The pin** (one `chore(deps)` commit; it turns `dns2-g3` green):
   - in `package.json`, `"@playwright/test": "1.61.1"`;
   - `corepack yarn install` (heavy, alone, `T=60m`);
   - check `yarn.lock` (P1: only Playwright's packages moved);
   - if `corepack yarn install` reports a peer conflict for `eslint-plugin-playwright`, apply P1's rule and record it;
   - update the `chromium.ts` header comment (the expected revision under 1.61.1), and the 1.59.1 mention in `docs/testing/strategy.md` §5 in WO-15.

   Subject: `chore(deps): @playwright/test 1.61.1 for the Ubuntu 26.04 runners (ADR-0012)`.
3. **The browser (P2):** `corepack yarn playwright test tests/e2e/m1-s7/walking-skeleton.spec.ts` with the installed `chromium-1223`. Record the revision it used and the one 1.61.1 expects.
   - If it fails with a protocol or launch error: `corepack yarn playwright install chromium` (never `--with-deps`), record it, and repeat once.
   - If it still fails, or the failure is an app assertion: **HARD STOP**.
4. **The Pi verify,** each alone, logs under `run/`:
   - `corepack yarn lint`;
   - `corepack yarn test:acceptance`;
   - `corepack yarn jest tests/unit tests/integration`;
   - the full contract layer: `corepack yarn test:contract`, `T=120m`;
   - `e2e_pre`, then the full E2E with `NOTESTEAD_CHARACTERISATION_TESTS=1`, `T=170m`, one worker, then `scan-l20.ts` over this run and `dns-timeline.ts` over `test-results/contract` and `test-results/e2e/stack`, which is the Pi control again;
   - the upload gate on `test-results/verify/dns-2/run` only (F-GATE-1 avoided).
5. **L20 and H-SWU-01:**
   - Record L20 by the tie: count it, never re-run, and the third occurrence in one invocation is a HARD STOP.
   - Record H-SWU-01's `sw-switches` classes, and compare them with the baselines in the plan.
   - A new class, an `unknown`, a broken invariant, or an L20 count above the baseline is a **RECORD**, with the browser revision and the evidence path, for the planner.
   - Any other failure follows the Part A rules.

## WO-15: Strategy and record (`docs(testing)`, `docs(test-plans)`), then HARD STOP
- **Strategy:**
  - §4: F-STALL;
  - §5: the 1.61.1 pin, the AC4 rule, the gate and its NEG;
  - §6: the DNS-2 rule unchanged, plus "R-3 and AC4 are judged by `dns2-gate`";
  - §7: the `test` job on 26.04, the bundle on 24.04, and L23.
- **The plan:** `## WO-11 to WO-14 (Pi)`, with every command, duration, exit and log, the RED lines, the `dns2-gate-neg` output, both sensitivity results, the browser revision, L20 and H-SWU-01.
- Then stop and report.

## CC-5 (ci-cd): the runner move (ADR-0012 §1)
Write only `.github/**` and the ci-cd section of `docs/worklog/DNS-2.md`.
1. **`e2e.yml` job `test`:** the matrix becomes exactly `runner: [ubuntu-26.04, ubuntu-26.04-arm]`. **Nothing else** in the matrix. `bundle` stays `ubuntu-24.04`, and `ci.yml` and `web-bundle.yml` are untouched.
2. **"Keep apt to the Ubuntu archive" on 26.04:** check the step against the 26.04 runner image's apt layout, from the image's published README or its source in `actions/runner-images`; cite the source.
   - If 26.04 keeps `ubuntu.sources` with an `apt-mirrors.txt` or `ubuntu.com` URI (and `ports.ubuntu.com` on arm64), leave the step as it is.
   - If the layout differs, adjust the archive check minimally, and say why in a comment. The step must still fail loudly when no archive source is left.
   - Record what you found either way.
3. **`.github/actions/podman` (podman-compose 1.3.0 from hash-pinned wheels):** confirm that the pinned wheels install under 26.04's Python 3, by the wheels' `Requires-Python` and tags against the image README's Python version. Add `python3 --version` to the action's output (read-only), so that R-3 records it. Change no pin unless the wheels cannot install. If they cannot, **stop and report**: a new pin is a supply-chain change for the planner and the user.
4. **Checks:**
   - `node --test --test-concurrency=1 --test-reporter=spec 'tests/acceptance/dns-2/*.test.mts' 'tests/acceptance/m1-s8/*.test.mts' 'tests/acceptance/ci-m2-s2/*.test.mts'`: all green, including `dns2-g2` and `ac22`;
   - `corepack yarn check:workflows`;
   - `corepack yarn lint`.
5. Commit `ci(e2e): run the container test job on ubuntu-26.04 and ubuntu-26.04-arm (ADR-0012)`, plus the worklog. **No push.**

## WO-16 (RU-D19): the Pi follows Playwright's own Chromium revision
The rules of Part A apply. Paths: `docs/testing/strategy.md`, `tests/e2e/support/chromium.ts` (the header comment only) and `tests/e2e/support/globalSetup.ts` (one console line).
1. **Strategy §7:**
   - after a Playwright bump, the Pi installs Playwright's own revision, as a browser download only (`corepack yarn playwright install chromium`, never `--with-deps`), with the user's approval each time;
   - a local run on a fallback revision records it;
   - such a run is not sign-off evidence for the service-worker or characterisation specs (RU-D19).
2. **The `chromium.ts` header:** the same rule, in one or two lines. No logic change.
3. **`globalSetup`:** if the e2e `globalSetup` does not already print which Chromium it uses, it prints the `ChromiumChoice.note` once. This adds no decision logic, so it is proven by one local `--list` or walking-skeleton run that shows the line.
4. **Commits:**
   - `docs(testing): DNS-2 the Pi follows Playwright's Chromium revision after a bump (RU-D19)`;
   - if step 3 applies, `test(harness): print the Chromium choice once in the e2e globalSetup (RU-D19)`.

   Record both in the plan's `## WO-16`. Stop.

---

# Part B: ci-cd-specialist (dispatched after WO-8 and the planner's check)

Write only `.github/**` and the ci-cd section of `docs/worklog/DNS-2.md`. Never edit `tests/**`. Commits `ci: …` with `Agent: ci-cd-specialist`. No push.

## CC-1: the `runner-dns-evidence` step (DNS2-AC1). Complete order (planner, 2026-11-29)
The static test is the contract: `tests/acceptance/dns-2/ac1-runner-evidence.test.mts`, checker `tests/acceptance/support/runnerEvidence.mts` (`checkRunnerEvidenceStep`, `checkReadOnlyStep`). Read the checker before writing the step; never edit it. What it requires, in plain words:
- **Place:** job `test` of `.github/workflows/e2e.yml`, exactly one step `id: runner-dns-evidence`, after the step `id: podman` and before `id: contract`. Put it right after `id: podman` (before `browser`), so it runs before any test. No `if:` that could skip it on a normal run; `continue-on-error: true` is allowed (evidence must not block the tests).
- **Commands, each on its own logical line, each ending in an `||` fallback that prints `$?`** (the default shell is `bash -e`, so a failing command would otherwise end the step), for example `podman version || echo "podman version exit $?"`:
  1. `podman version`
  2. `podman info --format '{{json .Host.NetworkBackendInfo}}'`
  3. `podman info --format '{{.Host.EventLogger}}'`
  4. `dpkg-query -W podman netavark aardvark-dns`
  5. two throwaway networks: `podman network create --label io.github.thescriptingguy.notestead.test=runner-evidence <name1>` and the same with `--internal` and `<name2>`. **The network name must be the last argument before `||`** (the checker reads it from there), and each is removed later in the step by `podman network rm <the same name token>`. Names such as `nst-runner-evidence-front` and `nst-runner-evidence-back` are fine.
  6. one container on both networks: `podman run --rm --label io.github.thescriptingguy.notestead.test=runner-evidence --name <cname> --network <name1> --network <name2> docker.io/library/node:22-bookworm-slim cat /etc/resolv.conf` (the node image is the one the contract tests pull anyway).
  7. its events: `podman events --stream=false --since 5m --filter container=<cname> --format json`. Add, as a further line, the same with `--filter type=network` (not `--filter network=`, which podman 5.4 rejects; check that 4.9.3 accepts `type=network`, and if not, let the fallback print the exit code). These lines are the real podman 4.9.3 event samples that `u02` needs.
  8. `podman network rm <name1> <name2>`, with its fallback.
- **Read-only (plan D8):** no `sudo`, no `apt`/`apt-get`/`dpkg -i`/`snap`/`pip`, no `curl`/`wget`, no word `install` anywhere in the `run` text (comments outside `run` are fine), no `systemctl`/`sysctl`, no `containers.conf`/`registries.conf`, no `cp`/`mv`/`rm`/`sed -i` of files, `tee` only as `tee -a "$GITHUB_STEP_SUMMARY"`, and redirects only to `"$GITHUB_STEP_SUMMARY"`, `"$GITHUB_OUTPUT"`, `/dev/null` or `&1`/`&2`. To copy the output to the summary, use `{ …; } >> "$GITHUB_STEP_SUMMARY"` or `| tee -a "$GITHUB_STEP_SUMMARY"`.
- **Checks before the commit:** `node --test --test-concurrency=1 --test-reporter=spec 'tests/acceptance/dns-2/ac1-runner-evidence.test.mts'` (all green, including `dns2-a1-01`), `corepack yarn check:workflows`, and `node --test --test-concurrency=1 'tests/acceptance/m1-s8/*.test.mts' 'tests/acceptance/ci-m2-s2/*.test.mts'` (the existing workflow contracts must stay green).
- Commit: `ci(e2e): log the runners' podman, netavark and aardvark-dns evidence before the tests (DNS2-AC1)`.

## CC-2: the `dns-timeline` and `aardvark-journal` steps (DNS2-AC2 wiring). Complete order
Contract: `tests/acceptance/dns-2/ac2-ci-wiring.test.mts` (`checkDnsWiring`).
- **`id: dns-timeline`:** after `id: gate`, before the upload-artifact step, `if: always()`, `continue-on-error: true`, `env: NOTESTEAD_RUNNER: ${{ matrix.runner }}`, and the one line `node tests/harness/tools/dns-timeline.ts test-results --out test-results/dns-timeline.json >> "$GITHUB_STEP_SUMMARY"`. Add the comment the L20 step has: it runs after the gate, and its JSON is value-free by construction (times, durations, series, test-network addresses, test container names, method and path without the query), so the upload takes it uninspected.
- **`id: aardvark-journal`:** `if: always()`, before the upload step, read-only by the same D8 rules, the one line `journalctl -t aardvark-dns -t netavark --no-pager -o short-iso-precise -b || echo "journalctl exit $?"` into the job log. `-b` (this boot) is enough: each job gets a fresh runner VM. No `sudo`: a permission error is evidence too. It prints to the job log only, never into `test-results/`.
- **Checks:** `node --test --test-concurrency=1 --test-reporter=spec 'tests/acceptance/dns-2/*.test.mts'` (all green now, AC1 and AC2), plus the CC-1 checks.
- Commit: `ci(e2e): DNS-2 timeline report and aardvark journal after the tests (DNS2-AC2)`.
- After both: report the commits and the test output to the orchestrator. **No push**: E1 is the orchestrator's push, with the user's approval, after WO-9 and the planner's check.

## CC-3: the E2 dispatch (after E1, on the orchestrator's word)
- `workflow_dispatch` of `e2e` on `feat/DNS-2-proxy-dns`, `network: false`, at the same head as E1, in the user's browser. This is an outward-facing action: the user approves it first, one action. End your turn with a `## HANDOFF` block if the user has to act.

## CC-4: evidence download (after E1 and after E2)
- Both runners' artifacts and job logs to `~/joplin-web-app-work/ci-evidence/<run>/` (`artifacts/x/test-results-e2e-<runner>/…`, `<runner>-job.log`), as for the M2-S5 runs. Report the run URL, the head SHA and the runner images.

---

# Part C: later orders (dispatched separately)

## V-E1 and V-E2 (QA executor; after each CC-4)
- `node tests/harness/tools/dns-timeline.ts ~/joplin-web-app-work/ci-evidence/<run>/artifacts/x --out test-results/ci/<run>/dns-timeline.json` and `node tests/harness/tools/scan-proxy-dns.ts …/artifacts/x`.
- Record under `## Results (CI E1|E2, run <id>, head <sha>)` in the plan: per runner, AC1's values (E1), the contract dns-2 results (c2 and c3 must be green: they prove the probe on podman 4.9.3), `n`, `m`, `c`, the binomial tail, the Caddy join, the probe gaps, and the episode list with nearest events. No verdict; the planner writes it.
- After E1: if any compose stack has no probe log or no events file, or `podman-events.jsonl` has `unparsed` lines, or `dns2-c4` failed on a runner: **HARD STOP** (that is E2', not E2). Replace the synthesized 4.9.3 sample in `u02` with E1's real one (a `test(harness)` commit) only after the planner's word.

## WO-L1 (superseded by WO-12 under ADR-0012)
- `tests/unit/harness/proxyDnsScan.test.ts`: `dns2-u4-01…08` (RED), then `tests/support/proxyDnsScan.ts` and `scan-proxy-dns.ts --rule dns2-ac4` (GREEN), including r5 C2's `expectedControl`. The list of tests that stop `server` on purpose comes from the planner, by test id and file.
- The harness validation `dns2-u4-neg` over `~/joplin-web-app-work/ci-evidence/40102184409/extracted`: the rule must say FAIL with 5 lines (x64 2, arm64 3). Quote the output in the plan.

## WO-L2 (superseded by WO-13 under ADR-0012)
- F-STALL and `dns2-c5-*`, designed by the planner after AC3, with their NEG on the image without the mitigation. Any bound change in `tests/contract/dns-1` only after the approved ADR-0002 amendment, and only as the planner writes it.

## The senior engineer (after WO-L2)
- Implements the AC3 mitigation until `dns2-c5-*` and `tests/contract/dns-1` pass. May not edit `tests/**` or ADRs; disputes go under `## Disputes` in the plan. Keeps `docs/worklog/DNS-2.md` with the approach, exact commands and test evidence.

## VERIFY, R-3, merge, M1 to M3
- QA VERIFY on the Pi (unit, contract dns-1 and dns-2, the stack self-tests, a full E2E regression with the 170-minute bound), `git log --format='%h %s%n%b' -- tests/` checked for non-QA commits. Then R-3 (one push), the lead's review, the merge, and AC4 from the merge run and the next two e2e runs on `main`, each scanned with `--rule dns2-ac4` on both runners.
