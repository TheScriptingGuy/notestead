# DNS-2: aardvark-dns stalls on the CI runners' podman 4.9.3. Test plan

Owner: `qa-specialist` (planner). Story: `docs/backlog/M2.md` §DNS-2 (DNS2-AC1 to AC5). Branch `feat/DNS-2-proxy-dns`, cut from `main` `d478073`. Work orders for the QA executor and the hand-offs to the other agents: `docs/test-plans/DNS-2-work-orders.md`.

Background: `docs/test-plans/DNS-1.md` (F-SINK, the scan, proof run 5), `docs/worklog/DNS-1.md`, `docs/reviews/DNS-1-r1.md` C1, `docs/reviews/CI-M2-S2-x64-arm64-r5.md` C2, `docs/test-plans/M2-S5.md` RU-20, RU-26 and RU-27(c). The user scheduled DNS-2 next on 2026-11-28 (M2-S5 user decisions).

## The story rule (it applies to every result in this plan)
- The `lookup server … i/o timeout` lines stay **visible** in every scan, on every run and on both runners, each one listed with its duration.
- **No allowance.** No tie rule, no exclusion and no retry-until-green covers a `lookup server` line.
- A test failure with a `lookup server` line in its window is a FAIL, and it goes to the planner.
- The probe built here only **observes**. Nothing in the harness waits, retries or skips because of what the probe sees.

## The order of work (the story's order, kept)
1. **AC1**, the runner evidence (ci-cd, read-only), and **AC2**, the probe, the events log, the timeline join, the planted-stall NEG, and CI evidence from at least two e2e runs per runner. No mitigation is written, proposed in code or merged in this phase.
2. **The AC2 finding**, written by the planner in this file: the hypothesis confirmed, refuted or not established, per runner.
3. **AC3**, the architect's decision record (an ADR-0002 amendment if the 15 s cap of DNS1-AC3 changes). The lead checks it.
4. **AC4 and AC5:** QA writes the regression tests for the chosen mitigation (RED), the SE implements, QA verifies, and AC4 is proven on `main`.

## R0: what the existing evidence already shows (planner, 2026-11-28, before any new run)
I ran `node tests/harness/tools/scan-proxy-dns.ts` over the three M2-S5 proof runs, and a scratch script that lists every `lookup server … i/o timeout` line of the stack `*_web_1.log` files with its start time (`ts - duration`), client address, method and path. No new CI run was used.

| e2e run | x64 lines | arm64 lines | old 3 s signature | durations |
|---|---|---|---|---|
| 40102184409 (DNS-1 proof run 5) | 2 | 3 | 0 | all 10.0 s |
| 45349458461 (M2-S5 proof 1) | 13 | 14 | 0 | all 10.0 s |
| 46052023688 (M2-S5 proof 2) | 64 | 3 | 0 | all 10.0 s |
| 46125470188 (M2-S5 proof 3, "green") | 6 | 11 | 0 | all 10.0 s |

What this adds to the hypothesis written in the backlog:
- **It is not only the first request of a freshly joined headless.** In the M2-S5 runs, about half of the lines are `POST /joplin-server/api/sessions` from front-side clients (the browser through the published port, `10.89.0.x`), not readiness pings from `back` (`10.89.1.x`).
- **Seen from `web`, a stall can last 30 s or more.** One client gets several 10.0 s failures back to back (x64 run 46052023688: 19:08:06, 19:08:16, 19:08:30; 19:11:07, 19:11:17, 19:11:27; 19:33:17, 19:33:27, 19:33:37). A short glitch would have let the retry through.
- **Incidence varies a lot between runs** (3 to 64 lines per runner per run). So two runs per runner will most likely show several stalls, and the absence of stalls in one run proves little.
- **A green run still has lines** (46125470188). The test outcome is not the measure; the scan is.

So the probe has to tell apart at least these mechanisms. I fix them **before** the evidence exists:
- **H1 (the backlog's hypothesis):** the shared aardvark-dns service stalls for every nameserver at once, shortly after a container starts or connects to a network.
- **H2:** queries are lost one by one, on one nameserver or one query type (A+AAAA in parallel versus A only), not as a shared stall.
- **H3:** the stall is specific to the `web` container's network namespace or to its resolver use: the probe, on the same networks, sees nothing while Caddy logs failures.

## Design decisions (planner; binding on the executor)
- **D1. The probe is a small Go program.** The AC asks for "the Go resolver (the one Caddy uses)". Node's resolver (c-ares or getaddrinfo) has different timeout, retry and A/AAAA behaviour, so it would measure something else. `tests/fixtures/dns-2/dns-watch/` holds `main.go` (standard library only, no module downloads), `go.mod` and a two-stage `Containerfile`: `golang:<minor>-alpine` pinned by its multi-arch index digest, with `go vet` and a static build (`CGO_ENABLED=0`), copied into `scratch`. The Go minor is the one the shipped Caddy binary was built with (`caddy build-info` in the web image under test); `dns2-c0` checks it. This is a test fixture, not product code, and it is not published. Go is BSD-3-Clause, which is AGPL-compatible. It is the only non-TypeScript source in `tests/`, and the reason is the AC's own wording; the lead may comment on it.
- **D2. The probe's series.** Every 0.5 s (a ticker; each tick starts its lookups in their own goroutines, at most 24 in flight per series, and an over-cap tick is logged as `skip`), it resolves `server` in five series:
  - `ns=<ip>,q=ip` for **each** nameserver of its own `/etc/resolv.conf`: a `net.Resolver{PreferGo: true}` whose `Dial` always targets `<ip>:53`, `LookupNetIP(ctx, "ip", "server")` (A and AAAA in parallel, as Caddy's dial does), with a 5 s context, so one attempt;
  - `ns=<ip>,q=ip4` for each nameserver: the same, A only;
  - `resolv,q=ip`: the default pure-Go resolver reading `resolv.conf` (search, nameserver order, Go's own timeout and attempts), with a 10 s context: what Caddy does, including the 10 s cut.
- **D3. The probe's log** (stdout, JSON lines, values that are not secrets: addresses of test networks only):
  - a header first: `{"probe":"dns-watch","go":"go1.x.y","interval_ms":500,"nameservers":[…],"search":[…],"options":[…],"started":<epoch ms>}`;
  - one line per lookup: `{"t":<start epoch ms>,"s":"<series>","ms":<duration, 0.1 ms>,"ok":true|false,"n":<address count>,"err":"timeout"|"nxdomain"|"refused"|"other:<short class>"|null}`;
  - a heartbeat file on a tmpfs, so a `-health` mode can fail when the ticker has stopped (the compose healthcheck uses it; `scratch` has no shell).
- **D4. The events log.** The stack harness runs `podman events --format json` for the stack's lifetime, bounded by `--until` (3 h) as a backstop and stopped at teardown. It keeps container `start`, `died` and `remove` and network `connect` and `disconnect` events, **host-wide**: aardvark is one process for all networks, so a trigger may be any container. At teardown it writes `podman-events.jsonl` with only `{t (epoch ms, from timeNano or the RFC 3339 time), type, status, name, network?, test}`. `name` is kept only for test-labelled containers and networks (`io.github.thescriptingguy.notestead.test`); every other name becomes `other`, so the user's own containers on the Pi (byparr) are never named. The raw stream file is deleted after normalisation and never uploaded. A line that does not parse is written as `{"unparsed":true,"keys":[…top-level keys…]}`, value-free, so a format change is visible.
- **D5. Where the probe runs.** In **every compose stack** (`tests/stack/stack.ts`): the E2E `globalSetup` stack and the contract suites that use the stack (`m1-s6`, `m1-s7` and others). Proof run 5's x64 lines were in the `contract/m1-s7` stack. The service `dns-watch` sits on `front` and `back` like `web`, so its `resolv.conf` has the same two nameservers. It starts with `server` and `web` and is part of the healthy gate. It is always on; there is no switch to turn it off. Its log and `podman-events.jsonl` land in the stack's logs dir at teardown, next to `*_web_1.log`. The contract fault cases (`tests/contract/dns-2`) start their own probe containers on a contract network.
- **D6. Definitions used by the timeline tool** (pure functions in `tests/support/dnsTimeline.ts`, CLI `tests/harness/tools/dns-timeline.ts`):
  - a **stalled sample**: duration of 1000 ms or more, or `err` `timeout`. Exactly 1000 ms is stalled; 999.9 ms is not. A fast `nxdomain` is not a stall (it is listed);
  - a **stall**: a maximal run of consecutive stalled samples in one series, from the first one's `t` to the last one's `t + ms`; `skip` lines inside it extend it;
  - an **episode**: the union of overlapping stalls of one probe. Its **scope** is `all-ns` when every `ns=<ip>,q=ip` series has a stall overlapping it, otherwise the list of stalled series. It is `ip-only` when no `q=ip4` series stalls in it;
  - an **event**: a container `start` or a network `connect` from `podman-events.jsonl`. The **nearest event before** an episode is the latest event at or before the episode's start, with its gap in ms, or `none`;
  - **coverage `c`**: the fraction of the probe's observed time that lies within **W = 3 s** after an event;
  - a **probe gap**: no sample start in a series for more than 2 s outside a stall (so a frozen probe is never read as "no stall");
  - the **Caddy join**: each `lookup server … i/o timeout` line of the same stack's `*_web_1.log` covers `[ts − duration, ts]`. It is `matched` when an `all-ns` episode overlaps it, `partial` when another episode does, `unmatched` otherwise;
  - the **runner** comes from the `test-results-e2e-<runner>` folder name, else `NOTESTEAD_RUNNER`, else `local`.

  The output is one JSON report: per runner, per stack, the episodes (start, end, duration, scope, `ip-only`, nearest event with gap), the coverage, the probe gaps, the Caddy join and the counts. It prints times, durations, series names, test-network addresses and test container names; never log content beyond those.
- **D7. The decision rule for the AC2 finding. Fixed now, before the evidence.** Per runner, over every CI run with probe evidence (at least two):
  - **Precondition, the probe sees what Caddy sees:** at least 80 % of the Caddy lines are `matched` or `partial`, and no probe gap overlaps an unmatched one. If not, the finding is **H3** for that runner (the probe cannot judge H1), and the unmatched lines are listed.
  - Let `n` be the number of `all-ns` episodes of 1 s or more, and `m` the number of them whose nearest event before is within W = 3 s.
  - **H1 confirmed:** `n ≥ 3` and the binomial tail `P(X ≥ m; n, c) ≤ 0.01`.
  - **H1 refuted:** `n ≥ 3` and `P(X ≥ m; n, c) ≥ 0.2`.
  - **Not established:** `n ≥ 3` and the tail is between those, or `n < 3` (then more evidence is needed, see "CI runs").
  - **H2 is reported** whenever single-series episodes (not `all-ns`) make up half or more of the episodes, or when the episodes are `ip-only` (an A/AAAA difference).
  - **The Pi is the control:** the same tool over the Pi's runs (podman 5.4.2, aardvark-dns 1.14.0) is expected to show `n = 0`. If it does not, that is part of the finding.
  - The finding quotes the timeline excerpts (the episodes with their nearest events and the Caddy lines next to them) for each runner.
  Thresholds (1 s, 3 s, 80 %, 0.01, 0.2) are planner-owned. An executor never changes them.

- **D8. What "read-only" means for the AC1 step.** It installs nothing and writes no configuration: no `sudo`, no package tool (`apt`, `apt-get`, `dpkg -i`, `snap`, `pip`), no download (`curl`, `wget`), no `systemctl`/`sysctl`, no `containers.conf`/`registries.conf`, no `sed -i`/`cp`/`mv`/`rm` of files, and no `>`/`>>`/`tee` to any file other than `$GITHUB_STEP_SUMMARY`, `$GITHUB_OUTPUT` or `/dev/null`. It **may** create ephemeral podman objects that it removes itself in the same step (two labelled throwaway networks and one `podman run --rm` container), because podman's `resolv.conf` for a DNS-enabled network is the evidence the AC asks for; the default `podman` network has DNS off and would show the host's file instead. The checker in `tests/acceptance/support/runnerEvidence.mts` implements exactly this list.

## Acceptance → tests

| AC | Test ID | Layer | Fixture(s) | What it checks | Negative control | Data-level assertion | RED expectation |
|---|---|---|---|---|---|---|---|
| AC1 | `dns2-a1-01` | acceptance (static) | live `.github/workflows/e2e.yml` | job `test` has exactly one step `id: runner-dns-evidence`, after `id: podman` and before `id: contract`; its `run` contains `podman version`, `podman info --format '{{json .Host.NetworkBackendInfo}}'`, `dpkg-query -W podman netavark aardvark-dns`, a `podman run --rm` that prints `/etc/resolv.conf` of a container on two throwaway networks (one `--internal`), `podman info --format '{{.Host.EventLogger}}'` and one `podman events --stream=false … --format json` sample of that container; each of those command lines ends in an `||` fallback that prints its exit status (the default shell is `bash -e`); every `podman network create` has a `podman network rm` of the same name; the checker reports no violation | `dns2-a1-n01…n07` | the step's own text (static) | **red** (no such step) |
| AC1 | `dns2-a1-02` | acceptance (static) | `tests/fixtures/dns-2/workflows/valid.yml.fixture` | the checker accepts a step written to the rule (positive control for the NEGs and for the RED reason) | n/a | n/a | green |
| AC1 NEG | `dns2-a1-n01…n07` | acceptance (static) | `invalid/*.yml.fixture`, each the valid fixture with one edit | rejected, with the rule named: n01 `sudo apt-get install aardvark-dns`; n02 a write to `containers.conf` (`tee`, `>` or `cp`); n03 `dpkg-query` line removed; n04 the step after `contract`; n05 a command without its `\|\|` fallback; n06 a redirect to a file other than `$GITHUB_STEP_SUMMARY`/`$GITHUB_OUTPUT`/`/dev/null`; n07 a `podman network create` without its `rm` | (are the NEGs) | the violation names the rule and the line | green |
| AC1 | `dns2-a1-ci` | CI evidence | run E1 job logs, both runners | the values: podman, netavark and aardvark-dns versions and paths, the event logger, the two-network `resolv.conf`, one events JSON sample; recorded under "Results" | n/a | the values themselves | PENDING-CI |
| AC2 | `dns2-u01…u16` | unit (Jest) | fixed samples in the test file (synthetic probe lines; a Pi-captured podman 5.4.2 event sample; a podman 4.9.3 sample built from its source, then replaced by run E1's real sample) | see "Unit tests of the timeline join" below | the no-stall inputs (u03, u05) | the report's numbers | **red** (module `tests/support/dnsTimeline.ts` missing) |
| AC2 | `dns2-c0` | contract | the web image under test, the probe image | the probe's header `go` minor equals the Go minor in `caddy build-info` of the web image; the header's nameservers equal those of `resolv.base` (podman's own file for that network pair) | n/a (a self-check) | header fields | **red** (module `tests/contract/support/dnsWatch.ts` missing) |
| AC2 | `dns2-c1` | contract | a suite network plus a second `--internal` network, a target container with alias `server` on the first, a fresh probe on both, podman's own `resolv.conf` | over at least 40 samples per `ns` series: the tool reports **0 episodes** and no probe gap; every sample `ok` with `n ≥ 1` (positive control: the probe can resolve) | is the "no fault, no stall" control of the AC's NEG | the tool's report on the real probe log | **red** (as c0) |
| AC2 NEG | `dns2-c2` | contract | F-SINK (DNS-1) at `<prefix>.53`, a fresh probe with `resolv.sink-first` mounted | the tool reports an episode on the sink's series (`ns=<sink>,…`, every sample `timeout`, at least 4.5 s each), **no** stall on the gateway's series, and its nearest event before is the probe container's own `start` (from the real events log); the sink's query count rose | (is the NEG) | sink query count; tool report | **red** (as c0) |
| AC2 NEG | `dns2-c3` | contract | F-SINK, a fresh probe with `resolv.sink-only` | every `ns` series is the sink, so the episode's scope is `all-ns`, and the `resolv,q=ip` samples fail at the 10 s cut (9.5 to 10.5 s), the signature Caddy logs | (is the NEG for the shared-stall shape) | tool report | **red** (as c0) |
| AC2 | `dns2-c4` | contract | the events logger of the harness on this host | a labelled throwaway container started and then `podman network connect`-ed to the suite network appear as `start` and `connect` in `podman-events.jsonl` within 5 s; the start event precedes the container's first own output by less than 5 s (one clock); an unlabelled name never appears (it is `other`); no raw event file is left after the stop | n/a | the normalised file | **red** (as c0) |
| AC2 | `dns2-s1` | contract (stack) | a real compose stack (`newStack`, `upCore`): server, web, dns-watch | `dns-watch` is healthy; its header lists two nameservers, equal to the nameservers in `podman exec <web> cat /etc/resolv.conf`; at least 20 `ok` samples per `ns` series; after `downStack`, the logs dir holds `*_dns-watch_1.log` and `podman-events.jsonl`, with the start events of the stack's `server` and `web`, and the tool runs over it with exit 0 | n/a | the files in the logs dir | **red** (stack has no dns-watch) |
| AC2 | `dns2-a2-01…03` | acceptance (static) | live `e2e.yml` | 01: a step `id: dns-timeline`, after `id: gate`, `if: always()`, `continue-on-error: true`, runs `node tests/harness/tools/dns-timeline.ts test-results` into `$GITHUB_STEP_SUMMARY` and writes `test-results/dns-timeline.json` (as the L20 step); 02: a step `id: aardvark-journal`, `if: always()`, read-only by the AC1 checker's rules, prints `journalctl -t aardvark-dns -t netavark --no-pager -o short-iso-precise` lines of the job's time window with an `\|\|` fallback; 03: both run before `upload` so their output is in the artifact or the summary | 02 reuses `n01…n06` through the same checker | static | **red** |
| AC2 | `dns2-ci-e1`, `dns2-ci-e2` | CI evidence | e2e runs E1 and E2 (see "CI runs"), both runners | every compose stack's logs dir has a probe log and an events file; the tool's report per runner; the finding by D7 | the contract NEGs ran in the same run (c2, c3 green on both runners) | the report and the excerpts | PENDING-CI |
| AC2 | finding | written (planner) | the reports of E1, E2 and the Pi runs | D7 per runner, with excerpts | n/a | n/a | after E2 |
| AC3 | review | architect, lead | the finding | the decision cites the finding, names the bound in force for "a dead server fails", and, if the 15 s cap changes, an ADR-0002 amendment approved before work starts. QA checks that the decision gives QA a testable bound | n/a | n/a | after the finding |
| AC4 | `dns2-u4-01…08` | unit (Jest) | synthetic Caddy and device log lines | the scan's DNS2-AC4 rule (`--rule dns2-ac4`): FAIL on any `lookup server … i/o timeout` line **of any duration**; FAIL on a `dial tcp` 502/504 line outside the planner's named list of tests that stop `server` on purpose (each listed by test and file); FAIL unless exactly one `device-dev1-neg.log` per runner (r5 C2 `expectedControl`: missing or extra fails loudly); PASS only with all three clean | u4-05…08 are the NEG shapes | the rule's verdict | written after AC3 (WO-L1), **red** first |
| AC4 NEG | `dns2-u4-neg` | harness validation (recorded, no committed evidence) | `~/joplin-web-app-work/ci-evidence/40102184409/extracted` | the rule reports **FAIL** with the five 10 s lines of proof run 5 (x64 2, arm64 3), each with its file and duration | (is the NEG) | the tool output, quoted | after WO-L1 |
| AC4 | `dns2-ci-m1…m3` | CI evidence | three consecutive e2e runs on `main` with the mitigation | the rule PASSes on both runners in each | `dns2-u4-neg` | the scan output per run | PENDING-CI, after the merge |
| AC5 | `dns1-c0…c3d`, `dev1-*` | contract | `tests/contract/dns-1` unchanged, except a bound changed by an approved ADR-0002 amendment (planner edit only) | DNS1-AC1 to AC4 green; the dead-server bound in force; `dns1-c2`'s exactly-once check | the existing NEGs (`dns1-c1-neg`, `dns1-c2-neg`) | as in DNS-1 | green now; re-run after the mitigation |
| AC5 | `dns2-c5-*` | contract | depends on AC3; provisional fixture **F-STALL**: a UDP forwarder at `<prefix>.54` that is silent for a set time after it is armed, then forwards to the network's gateway, mounted as the only nameserver | for the chosen mitigation: a stall of 12 s (longer than the 10 s that fails today) at the first proxied request of a fresh `web` gives the server's 200 within the bound in force, a POST is applied exactly once (checked on the server directly), and a dead server still fails within the bound | the same stall against the image without the mitigation gives the 502 at about 10 s | server-side item list and session | written after AC3 (WO-L2), **red** first |

### Unit tests of the timeline join (`tests/unit/harness/dnsTimeline.test.ts`, `tests/unit/harness/podmanEvents.test.ts`)
- `u01` parses a probe log: header, lookups, `skip`; a malformed line is counted, never thrown.
- `u02` parses podman 5.4.2 events (`timeNano`) and 4.9.3 events (the shape of podman v4.9.3's `libpod/events` JSON, cited by path in the test), to one epoch-ms clock.
- `u03` no stalled sample → 0 episodes (NEG input).
- `u04` threshold: 1000.0 ms is stalled; 999.9 ms is not; `err: timeout` at 0 ms is stalled; a fast `nxdomain` is listed, not stalled.
- `u05` 200 healthy samples with jitter below 1 s → 0 episodes, no probe gap.
- `u06` consecutive stalled samples merge into one stall; an `ok` sample ends it; a `skip` inside extends it.
- `u07` overlapping stalls on both `ns=…,q=ip` series → one episode, scope `all-ns`; a stall on one series only → scope lists that series.
- `u08` `ip-only`: stalls in `q=ip` and none in `q=ip4`.
- `u09` nearest event before: picks the latest `start`/`connect` at or before the start; an event after the start is never chosen; `died`/`remove` are not triggers; none → `none`.
- `u10` coverage `c` for a fixed event list and probe span (exact fraction, overlapping windows not double counted).
- `u11` binomial tail, checked against three hand-computed values.
- `u12` the D7 verdict: confirmed, refuted, not established, and `n < 3`, each from a fixed input.
- `u13` the Caddy join: a 10 s line overlapped by an `all-ns` episode → `matched`; by a single-series one → `partial`; by none → `unmatched`; the H3 precondition at 79 % and 80 %.
- `u14` probe gap: no sample for 2.5 s outside a stall is reported; the same gap inside a stall is not.
- `u15` runner and stack grouping from paths (`test-results-e2e-ubuntu-24.04-arm/…/stack/<project>/…`), `NOTESTEAD_RUNNER`, `local`.
- `u16` events normalisation: an unlabelled container name becomes `other`; an unparsable line becomes `{"unparsed":true,"keys":[…]}`; no attribute other than the listed fields survives.

## CI runs (each push needs the user's approval; kept to the minimum)
`e2e.yml` ignores `docs/**`, so the plan, the findings and the results commits trigger nothing.

| Run | When | How | What it is for |
|---|---|---|---|
| **E1** | after the QA GREEN (WO-5, WO-6) and the ci-cd steps (CC-1, CC-2) are committed on the branch, and the planner's check | **one push** of `feat/DNS-2-proxy-dns` (the orchestrator, with the user's approval) | AC1's values; AC2 run 1 per runner; the contract NEGs on podman 4.9.3 |
| **E2** | after E1, if the probe and the events log worked on both runners in E1 | **no new commit:** `workflow_dispatch` of `e2e` on the branch, at the same head (`network: false`), started by the ci-cd-specialist in the user's browser or by the user | AC2 run 2 per runner |
| (E2') | only if E1 shows a harness defect on 4.9.3 (for example the events format) | the fix commit, one push; it replaces E1 as run 1 | |
| (E3) | only if the D7 rule gives `n < 3` on a runner after E2 | one more `workflow_dispatch` at the same head | more stalls |
| **R-3** | after the mitigation (SE) and QA's VERIFY on the Pi | one push of the branch | AC5 on both runners; the AC4 rule on this run as a pre-check (it does not count toward AC4's three) |
| **M1…M3** | after the lead's APPROVE and the merge | the merge push to `main` (standing approval), then the next two e2e runs on `main` (the nightly `17 3 * * *` qualifies; no extra push) | AC4 |

So the minimum is **two branch pushes** (E1, R-3) and **one dispatch** (E2), plus the standing-approval push of `main`. The alternative of merging the investigation tooling to `main` early, so the nightly collects AC2 evidence without any push, is noted under "Decisions for the user"; I do not recommend it as the first choice, because it needs a separate lead review and merge for a story that is not done.

## Pi (arm64) runs
- RED and GREEN runs of the acceptance, unit and contract files of this story (`tests/contract/dns-2`), one heavy job at a time.
- After GREEN: the stack self-tests that start a compose stack (`tests/contract/m1-s6`, `tests/contract/m1-s6a`), `tests/contract/m1-s7`, and one E2E spec (`tests/e2e/m1-s7/walking-skeleton.spec.ts`), to prove the stack with `dns-watch` still works end to end. The full E2E suite runs in CI (E1).
- The probe logs of those Pi runs are the D7 control (podman 5.4.2).

## Who does what
| Who | What | When |
|---|---|---|
| **QA executor (Sonnet)** | WO-0 to WO-8 in `DNS-2-work-orders.md`: the RED tests (AC1 and AC2-wiring static tests, the timeline unit tests, the probe contract tests), the GREEN harness (timeline module and tool, the Go probe fixture, the events logger, the stack service), the strategy entry, the RED/GREEN record. Later, V-E (evidence tables from E1 and E2), WO-L1 and WO-L2 (AC4 and AC5 tests, RED), and VERIFY | now; later items when dispatched |
| **ci-cd-specialist** | CC-1: the `runner-dns-evidence` step in `e2e.yml` (AC1, read-only; turns `dns2-a1-01` green). CC-2: the `dns-timeline` and `aardvark-journal` steps (turns `dns2-a2-*` green). CC-3: the E2 `workflow_dispatch` in the user's browser, after the user's approval. CC-4: download the E1/E2 evidence to `~/joplin-web-app-work/ci-evidence/<run>/`. Its notes go to `docs/worklog/DNS-2.md` (ci-cd section) | after the QA executor's WO-8 |
| **Orchestrator** | the E1 push (user approval), the dispatch hand-off for E2, routing the finding to the architect, R-3 and the merge | as listed |
| **QA planner (Opus)** | the check after WO-8, the AC2 finding by D7 in this file, the regression-test design after AC3, rulings on disputes | after E2 |
| **Architect** | AC3: the mitigation decision with its trade-off; an ADR-0002 amendment with the new bound if DNS1-AC3's 15 s cap changes | after the finding |
| **Senior engineer** | no work before AC3. Then the mitigation (`deploy/web/**`, `packages/headless/**` or `deploy/**`, by the decision) until WO-L2's tests pass, and `docs/worklog/DNS-2.md` | after WO-L2 |
| **Lead engineer** | reviews: the harness and the AC2 finding can be reviewed with AC3; the full review after the mitigation | as the orchestrator schedules |

## Production seams needed
None in this phase. The probe and the events log are harness-only. A seam for the mitigation (for example an injectable retry interval in the headless supervisor) is decided after AC3 and described here then.

## Decisions for the user (through the orchestrator)
- **U1. The CI evidence budget for AC2.** The plan needs **one branch push (E1) and one `workflow_dispatch` at the same head (E2)**, and only if needed one fix push (E2') or one more dispatch (E3). Each is approved one at a time as usual; the question is whether the user accepts this budget up front. The alternative is to merge the investigation tooling (the probe, the events log, the tool, the AC1 step) to `main` first, after a separate lead review, and let the nightly e2e collect the AC2 evidence with no further pushes. **Recommendation: the branch budget (E1 + E2).** R0 shows 3 to 64 lookup lines per runner per run, so two runs are very likely enough; the nightly route stays the fallback if D7 gives `n < 3`.
- **U2. AC4 can only be proven after the merge.** DNS2-AC4 asks for three consecutive e2e runs **on `main`** with the mitigation. So DNS-2 merges with AC4 PENDING-CI, after the branch run R-3 has passed AC5 and shows 0 lookup lines as a pre-check, and AC4 is then read from the merge run and the next two e2e runs on `main` (the nightly counts, so no extra push). If one of them has a lookup line, DNS-2 is reopened as a FAIL and comes back to the planner; no allowance applies. **Recommendation: accept this order.** The alternative, three dispatches of the branch before the merge, costs three more approvals and does not satisfy the AC's wording ("on `main`") anyway.

## Out of scope
- Any mitigation before AC3: Caddy `lb_try_*`, the headless retry, `dns_opt`, a different aardvark-dns on the runner, CNI. The probe changes nothing in `web`, `headless` or the runner.
- Changing the runner's configuration in any way (AC1 is read-only; P3/P4 of ci-cd are not done here).
- The user's compose (`deploy/compose.yaml`, M5). The finding will say whether users on podman 4.9.x are exposed; the M5 work is routed then.
- WO-F1 (the dns-1 device log path) and F-H1: not part of this story unless the orchestrator adds them.
- Reducing container churn in the harness to dodge stalls: not allowed as a fix (it would hide a user-facing defect). It may be discussed only as an AC3 trade-off.

## Disputes
(none yet)
