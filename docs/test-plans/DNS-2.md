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
  - an **event**: a container `start` or a network `connect` from `podman-events.jsonl`. The **nearest event before** an episode is the latest event at or before the episode's start, with its gap in ms, or `none`; *Amended by RU-D1:* "at or before" means at or before the episode's start **plus T = 500 ms** (one probe tick), and the gap is signed (negative when the event is stamped after the start).
  - **coverage `c`**: the fraction of the probe's observed time that lies within **W = 3 s** after an event *Amended by RU-D1:* the window of an event is `[event − T, event + W]`, the same T as the join, so the chance rate and the join stay consistent;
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
| AC4 | `dns2-ci-m1…m3` | CI evidence | three consecutive e2e runs on `main` with the mitigation | the rule PASSes on both runners in each | `dns2-u4-neg` | the scan output per run | PENDING-CI, after the merge *(Superseded 2026-12-14, M2 close-out: x64 PASS, see §"AC4 verdict and DNS-2 sign-off" (R-3 GO earlier; AC4 PASS).)* |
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
**Decided by the user on 2026-11-28 (relayed by the orchestrator):** **U1 = E1 + E2** (one branch push, then one `workflow_dispatch` at the same head; E2' and E3 only as the CI-run table says). **U2 = merge with AC4 PENDING-CI**, after R-3 passes AC5 with 0 lookup lines; DNS-2 **reopens as a FAIL on any `lookup server` line** in the merge run or the next two e2e runs on `main`. The texts below are kept as the questions that were asked.

- **U1. The CI evidence budget for AC2.** The plan needs **one branch push (E1) and one `workflow_dispatch` at the same head (E2)**, and only if needed one fix push (E2') or one more dispatch (E3). Each is approved one at a time as usual; the question is whether the user accepts this budget up front. The alternative is to merge the investigation tooling (the probe, the events log, the tool, the AC1 step) to `main` first, after a separate lead review, and let the nightly e2e collect the AC2 evidence with no further pushes. **Recommendation: the branch budget (E1 + E2).** R0 shows 3 to 64 lookup lines per runner per run, so two runs are very likely enough; the nightly route stays the fallback if D7 gives `n < 3`.
- **U2. AC4 can only be proven after the merge.** DNS2-AC4 asks for three consecutive e2e runs **on `main`** with the mitigation. So DNS-2 merges with AC4 PENDING-CI, after the branch run R-3 has passed AC5 and shows 0 lookup lines as a pre-check, and AC4 is then read from the merge run and the next two e2e runs on `main` (the nightly counts, so no extra push). If one of them has a lookup line, DNS-2 is reopened as a FAIL and comes back to the planner; no allowance applies. **Recommendation: accept this order.** The alternative, three dispatches of the branch before the merge, costs three more approvals and does not satisfy the AC's wording ("on `main`") anyway.

## Out of scope
- Any mitigation before AC3: Caddy `lb_try_*`, the headless retry, `dns_opt`, a different aardvark-dns on the runner, CNI. The probe changes nothing in `web`, `headless` or the runner.
- Changing the runner's configuration in any way (AC1 is read-only; P3/P4 of ci-cd are not done here).
- The user's compose (`deploy/compose.yaml`, M5). The finding will say whether users on podman 4.9.x are exposed; the M5 work is routed then.
- WO-F1 (the dns-1 device log path) and F-H1: not part of this story unless the orchestrator adds them.
- Reducing container churn in the harness to dodge stalls: not allowed as a fix (it would hide a user-facing defect). It may be discussed only as an AC3 trade-off.

## Planner rulings on the WO-6 HARD STOP (2026-11-28)
Read myself: the executor's findings above, the working-tree diff, and the committed GREEN code (`tests/support/dnsTimeline.ts` `nearestEventBefore`, `coverage`).

### RU-D1. `dns2-c2`: the probe's own `start` event is stamped about 18 ms after its first lookup
- **Cause.** Podman stamps `start` after the OCI runtime has started the process, so a process that works at once (the probe's first tick, or a fresh `web`'s first dial) can run before its own `start` event. This is podman's order, not a probe defect, and on the slower CI runners the lag may be larger than on the Pi.
- **Ruling: a tolerance T = 500 ms (one probe tick, D2), applied the same way in the join and in the chance rate.**
  - The nearest event of an episode is the latest `start`/`connect` with `t ≤ episode start + T`. The gap is signed: `gapMs = episode start − event t`, from −500 ms upwards.
  - Coverage uses the window `[event − T, event + W]` (W = 3 s unchanged), so D7's binomial test compares like with like. `m` counts episodes whose nearest event has `−T ≤ gap ≤ W`.
  - T, like W, is planner-owned. An event stamped more than T after the start is never "before".
- **The NEG stays strict.** `dns2-c2` asserts that the nearest event of the sink episode is **the probe container's own** `start` (by name), with `−500 ≤ gapMs ≤ 3000`, and that the earlier container (`resolvprobe`) is **not** chosen. Its other assertions do not change.
- **Unit tests first (RED, then GREEN):**
  - `u09b`: an event 18 ms after the episode start is chosen over an earlier one 2 s before; an event 600 ms after is not chosen; an event exactly 500 ms after is chosen.
  - `u10b`: the coverage of one event at `e` over the span `[e − 1 s, e + 5 s]` is exactly 3.5 s / 6 s.
  - `u12` gets one more input where the only events are 0 to 500 ms after the episodes' starts, which must count in `m`.

### RU-D2. `dns2-s1`: the probe and `web` get their two nameservers in different orders
- **Fact.** Podman does not give two containers on the same networks the same nameserver order. So no compose setting makes the probe's file equal to `web`'s, and copying `web`'s file into the probe would need `web` to start first, which changes the stack's start order (and the trigger the probe is meant to observe).
- **What matters for D7 does not depend on the order.** An `all-ns` episode is found from the per-nameserver series (`ns=<ip>,q=…`), each of which asks one nameserver directly. The 10 s Caddy failure needs both nameservers silent, whatever their order. Only `resolv,q=ip` depends on the order. It is a fidelity check of the 10 s cut, not an input to D7.
- **Ruling:**
  - `dns2-s1` compares the probe's nameservers with `web`'s **as sets** (same members, same count, two). It also asserts the `search` and `options` lines of the two files are equal as lists.
  - The harness saves `web`'s own `/etc/resolv.conf` at `upCore` as `<logsDir>/web-resolv.conf` (every stack, so CI has it too). The tool reports, per stack, `resolvOrderMatchesWeb: true | false`, and for a Caddy line it prints which of `web`'s nameservers came first. Unit test `u17` (RED, then GREEN): equal order → true; reversed → false; missing file → `unknown`.
  - This is not a weakened assertion. The ordered comparison was my design error: it asserted something podman does not promise. The claim the AC needs, "the probe asks the same nameservers as `web`", is still asserted in full.
- **The duplicated `search dns.podman`:** recorded, not a defect. Both containers have it, and both resolve `server` through it first (no dot in the name), so the probe matches Caddy here.

### RU-D3. The deviations
- **(a) The probe's healthcheck in the image: ratified.** podman-compose 1.3.0 wraps every compose healthcheck in `/bin/sh -c`, and `scratch` has no shell. An exec-form `HEALTHCHECK` in the image, built with `--format docker` so the field survives, is the right place. The `ac18-stack` change ratified with it asserts that `dns-watch` has no compose check and that the Containerfile has the exec-form one. E1 must show `dns-watch` healthy on podman 4.9.3; if it is not, that is E2', not a waiver.
- **(b) `dns2-c4` waits for the delivered events: ratified.** The journald logger delivers late; event times are stamped when the event happens, so waiting for delivery changes no timing assertion. The wait is bounded (1 min) and the assertions are unchanged.
  - **Extended to teardown (new):** the same lag can drop the end of a stack's events. `downStack` stops the logger only after the compose `down`, and first waits (`waitFor`, bound 15 s) until the stream holds the `died` or `remove` event of the stack's own `dns-watch`. If it does not arrive, the file gets a final line `{"tail":"incomplete"}` and teardown continues; it never fails on this. The tool reports `eventsTail: complete | incomplete` per stack, and an episode after the last event of an incomplete file counts in `n` as "no event within W" (against H1, never excluded). `dns2-s1` asserts the file has `dns-watch`'s `died` or `remove` and no `tail` marker. Unit test `u18`: the marker is read and reported, and such an episode counts in `n` but not in `m`.
- **(c) Already committed: ratified.**
  - The events logger starts in `upCore` instead of `newStack`. Events before the first container start are not needed; D4's "the stack's lifetime" now means from `upCore`.
  - `StackImages.dnsWatch`, and the three test literals that list the images.
  - `ac18-stack` lists four services.
  - The contract probe's name pattern `nst-<suite>-dnswatch-<role>-<run>`.
  - The report's method and path, with the query string removed. The query must never be printed.
  - `0ab522d`, the u12/u13 inputs: two stalls with no `ok` sample between them merge into one by D6, so the inputs did not express their cases. The assertions did not change.

### What the executor resumes with
1. Commit (a) and (b) as they stand in the working tree, as two commits: `test(stack): DNS-2 dns-watch healthcheck in the image, exec form (RU-D3a)` and `test(contract): DNS-2 c4 waits for the delivered events (RU-D3b)`. The RED record and the findings in this file are committed with these rulings.
2. **RU-D1:** a RED commit with `u09b`, `u10b`, the extra `u12` input and the `dns2-c2` assertion as ruled. The RED run is logged under `red/`. Then the GREEN commit in `tests/support/dnsTimeline.ts`.
3. **RU-D2 and the RU-D3(b) teardown rule:** a RED commit with `u17`, `u18` and the `dns2-s1` assertions as ruled. Then the GREEN commit: `web-resolv.conf` in `stack.ts`, the logger's tail wait and marker, and the tool's `resolvOrderMatchesWeb` and `eventsTail`. `stack.ts` is a shared module, so the `tests/unit/harness tests/integration/harness` set runs.
4. **Resume WO-6 step 6 from `contract-dns2.log`**, then every remaining run of that step in order, one heavy job at a time: `contract-dns1`, `contract-stack`, `e2e-ws`, `timeline-pi`, `lint`. Then step 7 (the upload gate).
5. WO-7, then WO-8. WO-8 records these rulings' runs in `## GREEN`.
6. The HARD STOP rules are unchanged. A new deviation is a stop, not a fix.

## Planner check of WO-8 and rulings RU-D4 to RU-D6 (2026-11-29)
Read myself: `## GREEN` above, `git log 4c6c479..62ad907` (9 commits, all `Agent: qa-specialist`, executor model in `Co-Authored-By`), the diffs of `755d818` (RU-D1 RED), `5fd5f0b` (RU-D2/RU-D3b RED) and `9cc321f`, the callers of `downStack`, `tests/acceptance/support/runnerEvidence.mts`, and the strategy entry `8db44e7`.

### RU-D4. WO-8 signed off; the executor's notes ratified
- **Test-first order holds.** RU-D1: RED `755d818` before GREEN `6b8b8c9`. RU-D2/RU-D3b: RED `5fd5f0b` before GREEN `3cd9f35`. The tests of each RED commit encode the ruling as written:
  - `dns2-c2` asserts the probe's own `start` by name, with `−500 ≤ gapMs ≤ 3000`;
  - `dns2-s1` asserts set-equal nameservers, equal `search` and `options` lists, `web-resolv.conf`, the dns-watch `died`/`remove` event, no `tail` marker, and `eventsTail: complete`.
- **(1) `downStack` async: ratified.** The bounded tail wait has to use `waitFor`. Every caller awaits it (`globalSetup.ts` twice, `cli.ts` twice, `ac19-guard`, `stack-probe`). The contract-only `teardownStack` is a different function and stays synchronous. `corepack yarn lint` (eslint plus the three `tsc` projects) is clean, and `contract-stack` and the e2e walking skeleton passed with it.
- **(2) The changed numbers in u09, u10 and u12: ratified.** I re-did the arithmetic, and each new value is what the amended D6 gives:
  - u10: windows `[e − 500, e + 3000]` over `[0, 10 000]` give `[0, 5000] ∪ [8500, 10 000]` = 0.65;
  - u12: two unclipped 3.5 s windows give `c = 7000 / 99 501`;
  - u09: the probe times moved by 500 ms keep each case's meaning ("an event after the time", "none before the first trigger").

  No threshold and no expected verdict changed.
- **(3) The e2e run reused the `:m1-s5-test` headless and device images: ratified.** They were built in the same session from this tree, and DNS-2 changes nothing under `packages/**` or the device fixture. CI builds its own images in any case.
- **(5) The upload gate took about 30 min locally:** not a DNS-2 defect. The time comes from 3 200 old evidence files in the local tree; a CI tree is one run's. **Follow-up F-GATE-1 (QA, not this story):** local verify runs move stale evidence aside before the gate, as `e2e_pre` does for the stack, or the gate gets a `--root test-results/verify/<story>` recipe. **For E1:** record the gate step's duration on both runners and compare it with 46125470188. An increase of more than 2 minutes is a RECORD for the planner.
- **WO-0 to WO-8: signed off** for the Pi (arm64) part of AC2. The GREEN table is complete, with commands, durations, exits and logs, and the Pi control is `n = 0` over 10 795 samples in six compose stacks, with no probe gaps and every events tail complete. The static `dns2-a1-01` and `dns2-a2-01…03` stay RED until CC-1 and CC-2. E1 additionally waits for WO-9 (RU-D6).

### RU-D5. The nameserver order differs between the probe and `web` in 4 of 6 Pi stacks
- **No change before CI.** RU-D2 already holds: D7 and the Caddy join use the per-nameserver series, which ask one nameserver directly and so do not depend on the order. The shared-stall class (both nameservers silent, the 10.0 s lines) looks the same in either order.
- **How E1 and E2 treat it:**
  - `resolvOrderMatchesWeb` is tabulated per compose stack.
  - The `resolv,q=ip` series is quoted as Caddy's view **only** in stacks where it is `true`. Elsewhere, web's view of a single-nameserver stall is read from the per-nameserver series in web's order (`web-resolv.conf`): a stall on web's first nameserver costs Caddy about 5 s (covered by DNS-1's 10 s dial timeout, so no Caddy line); a stall on web's second costs nothing.
  - A Caddy `lookup` line whose window shows only a single-nameserver episode (`partial`) is listed with web's order next to it. That pattern would contradict the 10.0 s reading and goes into the finding.
- The order is never made a pass/fail item, and no stack is dropped because of it.

### RU-D6. E1 and E2 are tabulated per compose stack; the contract probes are controls, not data
- **Confirmed:** D7's `n`, `m` and `c` are computed over **compose stacks only**: the e2e `globalSetup` stack and every contract suite that uses `tests/stack/stack.ts`, including `contract/dns-2/stack-probe`, which is a real stack with no fault.
- **The contract probes are excluded from D7:** `dns2-c1`, which is the no-fault control, and `dns2-c2`/`c3`, which carry the planted stall. They are judged by their own tests. On CI those tests must pass on both runners, which proves the probe on podman 4.9.3. Their episodes are listed as controls.
- **This is done by the tool, not by eye.** The whole-tree Pi report gave `n = 4, m = 0, refuted` for runner `local` from the planted probes, and the CI job summary would print the same misleading verdict. Order **WO-9** (in the work orders, RED then GREEN) makes `buildReport` classify each stack as `compose` or `contract-probe`, compute the runner figures over `compose` stacks only, and list the probes under `controls`. WO-9 must be committed before E1.

### Can ci-cd start?
**Yes.** CC-1 and CC-2 (in the work orders, now complete with the checker's exact requirements) touch only `.github/**`, and WO-9 only `tests/**`, so they are independent. Whichever the orchestrator dispatches first, **E1 is pushed only after both are committed and I have checked them** (a short check, no new runs beyond the static tests and the WO-9 unit set).

## Pre-E1 check and rulings RU-D7, RU-D8 (planner, 2026-11-29)
Read and run myself, at head `01d4170`:
- the commits `6056835`, `934b81a`, `6059e36`, `8bfcbf3`, `ccbab5b`, `0e9a6a4` and `01d4170`;
- `node --test 'tests/acceptance/dns-2/*.test.mts'`: 18 of 18 pass;
- `jest tests/unit/harness/dnsTimeline.test.ts tests/unit/harness/podmanEvents.test.ts`: 62 of 62 pass.

Every commit since `d478073` that touches `tests/**` carries `Agent: qa-specialist`. The ci-cd commits touch only `.github/workflows/e2e.yml` and `docs/worklog/DNS-2.md`.

### RU-D7. `934b81a` (u19/u20 expected episode count 1 → 3): accepted, not a weakening
- **The input says 3.** The planted probe in the test file has three stall windows (`[11 000, 12 000]`, `[42 000, 43 000]`, `[80 000, 81 000]`) on both series. D6 makes each window its own `all-ns` episode, because `ok` samples lie between them. So the correct count is 3, and the RED's 1 was a typo in the expectation, not a property of the tool.
- **The RED failed for the right reason.** `red/unit-wo9.log` failed on the missing `kind` and `controls`, before any episode count was compared.
- **The fix came before the GREEN** (`934b81a` before `6059e36`), so it could not have been fitted to the implementation's output.
- **The assertion is still an exact equality**, now with the right value. The figures that matter for RU-D6, that the runner's `n`, `m`, `c` and verdict equal those of the compose stack alone, did not change.
- **Rule for the future:** a RED test's expected value may be corrected after the RED commit only when all of these hold:
  - the correction follows from the test's own input under the plan's definitions;
  - it lands before the GREEN;
  - the assertion stays exact;
  - the commit message says why.

  Anything else is a stop for the planner.

### RU-D8. The ci-cd deviations: all accepted
- **The fallback text `network-remove exit $?`: accepted.** The checker flags `rm ` anywhere on a line outside `podman network rm` / `podman rm`. It is stricter than needed, and in a read-only check that is the safe direction, so the checker stays as it is.
- **The evidence step right after `id: podman`, with `continue-on-error: true` and no `if:`: accepted.** That is the CC-1 order. It runs before the browser install and before every test, so it can never be skipped on a normal run, and it cannot block the tests.
- **`dns-timeline` and `aardvark-journal` after `l20` and before "Job summary": accepted.** Both are after `gate` and before the upload, which is what `dns2-a2-01…03` require. The timeline uses `NOTESTEAD_RUNNER` because the CI folder is `test-results`, as the L20 step does.
- **The gate duration read from the job log and the jobs API, with no workflow change: accepted** (RU-D4 asked only for the number).
- **`podman events --filter type=network` is unverified on 4.9.3: accepted, as a RECORD for E1.** If 4.9.3 rejects the filter, the fallback prints the exit code, and the container-filtered line still gives `u02` its real 4.9.3 sample.
- **What E1 must show, each item a RECORD for V-E1 or an E2' trigger as V-E1 says:**
  - the evidence block in both job summaries;
  - the network events line's exit code;
  - `dns-watch` healthy on podman 4.9.3 (RU-D3a);
  - the `dns-timeline` step's summary present on both runners. GitHub drops a step summary over 1 MiB; if that happens, it is a RECORD, and the JSON in the artifact is the evidence;
  - `test-results/dns-timeline.json` in both artifacts;
  - the journal step's output or its permission error.

### Verdict
**E1 is cleared to push** at head `01d4170`, or at a head whose diff from it touches only `docs/**`, which `e2e.yml` ignores.
- After E1: CC-4 downloads the evidence, then V-E1 (QA executor) tabulates it per compose stack (RU-D6).
- E2, the `workflow_dispatch` at the same head, follows only if V-E1 finds no E2' trigger.

## V-E1 (QA executor, 2026-11-29): run 46245643358, head 118ee19, branch feat/DNS-2-proxy-dns
Evidence: `~/joplin-web-app-work/ci-evidence/46245643358/` (job logs `x64-job-141292153185.log`, `arm64-job-141292153155.log`, the two `test-results-e2e-*` artifacts). Read only; nothing copied from the logs but versions, addresses of test networks, test names and counts. I read the artifacts' `dns-timeline.json` (the tool's own output, per runner) and the jest JSON. **No verdict is given here (RU-D6): the planner writes the finding.** One HARD STOP item: `dns2-c0` on x64 (below).

### 1. Outcome per runner
| | x64 `ubuntu-24.04` | arm64 `ubuntu-24.04-arm` |
|---|---|---|
| contract (jest) | 105 of 106 pass; **1 fail: `dns2-c0`** | 106 of 106 |
| dns-2 tests | c1, c2, c3, c4, s1 pass; c0 fails | c0 to c4 and s1 pass |
| e2e | 52 passed, 1 flaky (21.4 m) | 52 passed, 1 flaky (26.3 m) |
| `dns-watch` healthy on 4.9.3 | yes: `dns2-s1` passed (`upCore` waits for `healthy` of all three services) and every one of the 7 compose stacks has a probe log | same |
| podman / netavark / aardvark-dns | 4.9.3+ds1-1ubuntu0.2 / 1.4.0-4 / 1.4.0-5 (amd64) | same versions (arm64); event logger `journald` on both |

### 2. AC1 evidence block (job log; the step also tees it into the summary)
- Present on both runners, all commands ran, **no fallback line printed on either runner, so every exit code was 0**, including `podman events --stream=false --since 5m --filter type=network --format json`: **podman 4.9.3 accepts `type=network`** and it returned **no rows**. A `podman run --network a --network b` produces no `network` events on 4.9.3 (only `create`, `init`, `start`, `attach`, `died`, `remove` of the container).
- **The real 4.9.3 events format** (container events): `{"ID","Image","Name","Status","Time":"<RFC 3339, ns>","Type":"container","Attributes":{<labels>}}`, no `time` or `timeNano`, no `health_status` row in that short life. This is the shape of the synthesized sample of `u02` (RU-D3 asked to replace it only on the planner's word; the replacement would be this verbatim text with test names only).
- The two-network `resolv.conf` of the evidence container (same command, same flag order `--network front --network back`): x64 `search dns.podman dns.podman`, nameservers **`10.89.1.1`, `10.89.0.1`**; arm64 the same search, nameservers **`10.89.0.1`, `10.89.1.1`**. So the same command gave opposite orders on the two runners.

### 3. Steps after the tests
| item | x64 | arm64 |
|---|---|---|
| `dns-timeline` step | ran, exit 0 (no error line) | same |
| `test-results/dns-timeline.json` in the artifact | yes, 18 932 bytes | yes, 31 129 bytes |
| 1 MiB summary limit | no RECORD: the report (the same text goes to the summary) is 19 KB and 31 KB. The summary page itself is not in the job log | same |
| `aardvark-journal` | `-- No entries --`, no permission error, exit 0 | same |
| upload gate | 09:43:37.6 to 09:43:40.1 = **2.5 s** (run 46125470188: 1.9 s) | 09:52:21.5 to 09:52:24.0 = **2.6 s** (run 46125470188: 2.0 s); +0.6 s each, nowhere near +2 min |
| gate result | OK, 0 files redacted or removed | same |

### 4. Timeline per runner (tool output, compose stacks only per RU-D6; 7 stacks on each runner)
Runner figures: x64 **n = 1, m = 0, c = 0.302**, tool says `not-established` (`n-below-3`), Caddy precondition 1 of 1 covered (ok), `h2.reported` true (11 single-series episodes of 12, 0 ip-only). arm64 **n = 3, m = 2, c = 0.2455**, tail 0.151, tool says `not-established` (`tail-between`), precondition 4 of 5 = 0.80 (ok), `h2.reported` true (24 single-series of 28, 1 ip-only). Controls on both: `dns2-c1` 0 episodes; `dns2-c2` probe-first 1 and probe-only 1 (the planted ones, left out of n).

| stack | runner | samples | probe order = web's (`resolvOrderMatchesWeb`) | episodes (all-ns / other) | Caddy lookup lines | events tail, unparsed | probe gaps |
|---|---|---|---|---|---|---|---|
| contract/dns-2/stack-probe | x64 | 100 | false | 0 | 0 | complete, 0 | 0 |
| contract/m1-s6/ac18-up | x64 | 160 | true | 0 | 0 | complete, 0 | 0 |
| contract/m1-s6/ac20 | x64 | 300 | false | 0 | 0 | complete, 0 | 0 |
| contract/m1-s6a/c1 | x64 | 285 | false | 0 | 0 | complete, 0 | 0 |
| contract/m1-s7/c1r1 | x64 | 555 | false | 1 (0 / 1) | 0 | complete, 0 | 0 |
| e2e/stack | x64 | 12 271 | true | 10 (1 / 9) | 1 | complete, 0 | 0 |
| nst-guardpos (m1-s6/ac19-pos) | x64 | 170 | true | 1 (0 / 1) | 0 | complete, 0 | 0 |
| contract/dns-2/stack-probe | arm64 | 100 | false | 0 | 0 | complete, 0 | 0 |
| contract/m1-s6/ac18-up | arm64 | 190 | true | 0 | 0 | complete, 0 | 0 |
| contract/m1-s6/ac20 | arm64 | 350 | true | 1 (0 / 1) | 0 | complete, 0 | 0 |
| contract/m1-s6a/c1 | arm64 | 1 210 | true | 2 (1 / 1) | 2 | complete, 0 | 0 |
| contract/m1-s7/c1r1 | arm64 | 625 | false | 0 | 0 | complete, 0 | 0 |
| e2e/stack | arm64 | 14 880 | false | 24 (2 / 22) | 3 | complete, 0 | 0 |
| nst-guardpos | arm64 | 205 | false | 0 | 0 | complete, 0 | 0 |

- **Every compose stack on both runners has a probe log and an events file, no unparsed lines, every tail complete, no probe gaps, no malformed probe line.** So the E2' trigger of V-E1 ("a stack has no probe log or events file, or `unparsed` lines") does not fire, apart from the c0 assertion below.
- **All-ns episodes** (the D7 data): x64 one, in `e2e/stack`, 55.0 s, nearest event 6 977 ms before, not within W. arm64 three: `m1-s6a/c1` 5.5 s (nearest 5 645 ms, not within), `e2e/stack` 61.5 s (nearest 63 ms, within) and 37.5 s (nearest 2 ms, within).
- **Caddy lines** (`lookup server … i/o timeout`): x64 1 (matched or partial: precondition 1 of 1), arm64 5 (4 matched or partial of 5). The planner lists them per RU-D5 (web's order is in `web-resolv.conf` in each stack dir).
- **Nameserver order per stack:** the probe's order equals web's in 3 of 7 stacks on x64 and 3 of 7 on arm64 (the `dns-watch` header and `web-resolv.conf`). The probe's own header differs between stacks on the same runner too (x64 `["10.89.0.1","10.89.1.1"]` in four stacks, the reverse in three; arm64 the reverse in five, `["10.89.0.1","10.89.1.1"]` in two). Order is a coin toss on 4.9.3, and RU-D2/RU-D5 already treat it that way for D7.
- **Many single-nameserver episodes** (24 on arm64 `e2e/stack`, mostly 5 s and 10 s on the `10.89.0.1` series) are the planner's to read (H2 is reported by the tool); I only record that they exist, and that each is at most one series of the two nameservers.

### 5. `dns2-c0` on x64: analysis
**The assertion** (`tests/contract/dns-2/dns-watch.test.ts:76`, after the Go-minor check, which passed): the probe header's nameservers equal `nameservers(base)` as ordered lists, where `base` is `resolv.base`. The failure: header `["10.89.200.1","10.89.201.1"]`, expected `["10.89.201.1","10.89.200.1"]`.

**Source of each list.** Both are podman's own `/etc/resolv.conf`, parsed from a file; neither comes from `podman inspect` or a network list.
- `base` = `resolvBaseFor(stack, [stack.net, second])`: a throwaway `node` container started in `beforeAll` with `--network A --network B`; its `cat /etc/resolv.conf` is saved as `resolv.base` (x64: `nameserver 10.89.201.1`, then `10.89.200.1`).
- header = the `nameservers` of the dns-watch probe, which reads **its own** `/etc/resolv.conf` (a second container, started seconds later with the same two `--network` flags in the same order); x64: `10.89.200.1`, `10.89.201.1`.
- So the two containers, started with identical flags, got opposite orders. On arm64 the same two files agree (`10.89.200.1`, `10.89.201.1`), and c0 passed there.

**Is it nondeterministic on 4.9.3? Yes, with three independent observations in this one run:** (1) the two c0 containers on x64 (above); (2) the AC1 step, the same command on both runners, gave `[1.1, 0.1]` on x64 and `[0.1, 1.1]` on arm64; (3) the probe's order against web's is true in only 3 of 7 compose stacks on each runner. The cause is most likely netavark/podman building the nameserver list by iterating a Go map of the container's networks (an inference from the behaviour; I did not read 4.9.3's source). On the Pi (podman 5.4.2) c0 passed in all of my runs and the probe-vs-web order differed in 4 of 6 stacks (RU-D5), so 5.4.2 is not reliable either for different containers; for two containers with identical flags it happened to agree, which proves nothing.

**Relation to RU-D2.** The same design error: `dns2-s1` asserted the order and was corrected to set equality (RU-D2: podman does not promise the order). `dns2-c0` repeats it for the contract pair. The claim the AC needs, "the probe asks the nameservers podman gave that network pair", holds in both runs (same two addresses, count 2); only the order claim is false.

### 6. Fix candidates for the planner (I edit no test; this is a HARD STOP for the planner)
| | change | what it keeps | AC2 impact |
|---|---|---|---|
| **F1** (RU-D2's rule) | compare `header.nameservers` with `nameservers(base)` as **sets** (same members, count 2) | the claim that the probe sees the same nameservers podman gave the pair | none for D6/D7 (per-nameserver series do not depend on order); consistent with `dns2-s1`; c0 still proves the Go minor |
| **F2** | keep an **ordered** check, but against the probe's **own** file: `podman cp <probe>:/etc/resolv.conf` (works on a scratch container) and compare the header with it in order | the stronger claim "the header is a faithful parse of the file the probe has" | none; adds a deterministic ordered check; I would combine F1 and F2 |
| F3 | mount `resolv.base` into the probe (as c2/c3 do with their variants) so the order is equal by construction | an ordered equality | weaker: the probe no longer runs on podman's own file for its pair, so c1 (the no-fault control) stops testing podman's generated file |
| F4 | give the pair a deterministic order (one network, or one at a time) | | rejected: c1 exists to give the probe two nameservers like `web` |

**Recommendation: F1 plus F2.** The fix is a `test(contract)` change in `dns-watch.test.ts` only (RU-D7's rule for correcting an expected value applies: it follows from the plan's own RU-D2 and the commit message would say why). **Run bookkeeping for the planner:** the arm64 data and the x64 data are complete and valid, c2, c3, c4 and s1 prove the probe and the events log on 4.9.3 on both runners, and the only red is this assertion. A test commit touches `tests/**`, so a push re-runs e2e (not `docs/**`); whether E1 stays "run 1" with E2 dispatched at the fix head, or the fix push is E2' per the plan table, is the planner's ruling. E2 needs its own CC-3 approval either way.

## Planner rulings RU-D9 to RU-D11 on V-E1 (run 46245643358; 2026-11-29)
Read myself:
- `## V-E1` above (commit `cfe9b17`);
- both runners' `test-results/dns-timeline.json`, including each Caddy line's join class and each `all-ns` episode;
- `tests/contract/dns-2/dns-watch.test.ts:69-77`.

### RU-D9. `dns2-c0` on x64: the same design error as RU-D2; fix F1 plus F2
- **Cause, confirmed.** Two containers started with identical `--network A --network B` flags on podman 4.9.3 got their two nameservers in opposite orders. The AC1 step shows the same on the two runners. Podman promises no order, and `dns2-c0`'s ordered comparison asserted one. This is my design error, and the same one RU-D2 corrected in `dns2-s1`. It is not a probe defect: the probe ran, and its data is used in D7 only through the per-nameserver series.
- **Ruling:**
  - **F1:** `dns2-c0` compares the header's nameservers with `resolv.base` **as sets**, with the count 2 kept.
  - **F2:** it adds an **ordered** check of the header against the probe's **own** `/etc/resolv.conf`, read with `podman cp <probe>:/etc/resolv.conf` (the scratch image has no `cat`). The header must be a faithful parse, in order, of the file the probe actually has. This is deterministic and stronger than the old claim.
  - F3 (mount `resolv.base`) and F4 (one network) are rejected, for the reasons the executor gave: c1 has to run on podman's own two-nameserver file.
- **F1 is not a weakening** under RU-D7's rule: it follows from the plan's own RU-D2 fact, and the claim the AC needs is still asserted in full. F2 cannot be RED (the probe parses correctly today). Its power to fail is shown by a **sensitivity run**: a scratch edit that reverses the expected list must make F2 fail; it is reverted with `git checkout`. That is in WO-10.
- **The `u02` 4.9.3 sample:** my word, as RU-D3 reserved. Replace the synthesized sample with E1's real one, from the AC1 step's container-filtered line, with test names only, in the same order (WO-10). Its expected values must stay what the test asserts today (same clock, same fields). If they do not, stop.

### RU-D10. Run bookkeeping
- **E1 (46245643358) stays run 1 on both runners.** Its compose-stack data is complete and valid on x64 too. The only red is a self-check of the contract probe pair's order. `c1` to `c4` and `s1` passed on podman 4.9.3, which proves the probe, the events log and the tail on both runners. So V-E1's E2' condition (a missing probe log or events file, or `unparsed` lines) did not fire.
- **The WO-10 push is E2.** A `tests/**` commit triggers `e2e` on push, so the planned `workflow_dispatch` is not needed. This saves one approval; the orchestrator pushes with the user's approval as before. CC-3 is dropped unless E3 is needed.
- **The AC2 finding needs exactly E1 and E2, pooled per runner (D7).** **E3**, one `workflow_dispatch` at E2's head, is needed only if a runner still has `n < 3` over E1 and E2. Today arm64 has `n = 3` from E1 alone; x64 has `n = 1`.
- D7's thresholds and verdict rule are **unchanged**. Nothing below changes them after seeing data.

### RU-D11. What E1 shows that needs an order before the finding
- **The Caddy join on arm64 is mostly `partial`.** Of the 5 lines, 1 is `matched`, 3 are `partial` (the probe shows only a single-nameserver episode in the line's window) and 1 is `unmatched` (`m1-s6a/c1`, the same headless client 40 s after a `partial` line, with no probe stall at all). The precondition passes at exactly 80 %, because D6 counts `partial` as covered.
  - RU-D5 already said a `partial` line contradicts the simple reading "both nameservers silent at once" and goes into the finding.
  - A 10.0 s Caddy failure needs web's **first** nameserver silent for 5 s and then its **second** for 5 s. A *rolling* stall, one nameserver after the other, does that without an `all-ns` overlap.
  - D6's `all-ns` overlap cannot tell a rolling stall from a single-nameserver loss, so the finding needs a descriptive join **in web's order**.
- **Ordered in WO-10 (RED → GREEN, descriptive only, not part of D7's verdict):**
  - every Caddy line gets `webOrder`: `both` when web's first nameserver's `ns=…,q=ip` series has a stall overlapping `[start, start + 5 s]` and the second's has one overlapping `[start + 5 s, end]`; otherwise `first-only`, `second-only` or `none`;
  - every Caddy line also gets its nearest event before (D6's rule, with the 500 ms tolerance of RU-D1);
  - unit tests `u21` (the four `webOrder` classes, and the 5 s boundary on each side) and `u22` (the Caddy line's nearest event; an event 600 ms after its start is not chosen).
  - V-E2 re-runs the new tool over E1's artifacts too, so the finding has both runs on one footing.
- **The empty `podman events --filter type=network` on 4.9.3: no change.** The AC1 container joins its networks at creation, which emits no `connect`; `dns2-c4`, an explicit `podman network connect`, passed on 4.9.3 on both runners. So on CI the triggers are container `start`s, which is what the compose stacks produce. D6 already takes both.
- **The empty aardvark journal: no change.** aardvark-dns 1.4.0 logs nothing at its default level, and raising it is a runner configuration change, outside AC1 and D8. The finding records the absence.
- **The many single-nameserver episodes** (arm64 `e2e/stack` 22 of 24; x64 9 of 10): the tool already reports them as H2. They are evidence for the finding, not a defect, and need no order.
- **A first reading, for the record only (no verdict before E2):** the three arm64 `all-ns` episodes last 5.5 s, 61.5 s and 37.5 s. Two of them start 63 ms and 2 ms after a container `start` (a headless and an extra `web`). The x64 one lasts 55 s and starts 7.0 s after a headless start. Stalls of 30 to 60 s match R0's back-to-back 10 s failures.

### The next dispatches, in order
1. **QA executor: WO-10** (the work orders): RU-D9 (F1, F2 and the sensitivity run), the `u02` sample, RU-D11 (`u21`, `u22` RED → GREEN), the runs, the record, then stop.
2. **QA planner:** a short check of WO-10.
3. **Orchestrator:** push the branch (the user approves). That run is **E2**.
4. **ci-cd: CC-4** for E2.
5. **QA executor: V-E2**, with the new tool over E1 and E2.
6. **QA planner:** the AC2 finding by D7, pooled over E1 and E2 per runner, or the call for E3 if a runner has `n < 3`.
7. **Architect: AC3.**

## Planner ruling RU-D12 on the WO-10 step 2 HARD STOP (2026-11-29): the 4.9.3 events sample
- **The conflict is real, and my order caused it.** RU-D9 said "replace the sample and keep every assertion". But `u02`'s assertions are the synthesized sample's own literal values (its time, its names, its `connect` line), and E1 has no real 4.9.3 `connect` line at all (RU-D11: a container that joins its networks at creation emits none). The stop was right.
- **Ruling: the executor's proposal.**
  - **`u02` stays unchanged.** Its comment is reworded to say what it now is: built from podman v4.9.3's source (the paths and tag stay cited). E1 confirms its container shape (`ID`, `Image`, `Name`, `Status`, `Time` as RFC 3339 with nanoseconds, `Type`, `Attributes`). Its `connect` shape stays synthesized. The real 4.9.3 `connect` is covered at the contract layer by `dns2-c4`, which parsed a real `podman network connect` event on podman 4.9.3 on both runners in E1. Its expected values do **not** change.
  - **New `u02b`, the real E1 sample.** The `start`, `died` and `remove` lines of `nst-runner-evidence-ctr`, from the AC1 step's container-filtered output in `x64-job-141292153185.log`, verbatim except that nothing but test names and the test label remain (they hold nothing else today). It asserts:
    - the `start` line normalises to `t = Date.UTC(2026, 10, 29, 9, 6, 13, 954)` (the nanoseconds `.954711588` cut to 954 ms, never rounded up), `type: 'container'`, `status: 'start'`, `name: 'nst-runner-evidence-ctr'`, `test: true`;
    - `died` and `remove` normalise on the same clock, in order, with the same name;
    - the normalised rows carry only D4's fields: no `ID`, `Image` or `Attributes` survive. `u16`'s rule, checked on real input.
- **Test-first:** `u02b` adds data to code that already exists. There is no new decision logic, so it is one `test(harness)` commit that passes at once. Its power to fail comes from its exact values. **Sensitivity (no commit):** change the expected millisecond to 955 in a scratch edit, see `u02b` fail, and revert. Log it as `sens/u02b.log`.
- **This is not an allowance to change `u02`'s values.** RU-D7's rule stands, and no expected value of `u02` changes.
- **WO-10 resumes at step 2,** with this ruling in place of the replacement. Steps 3 to 5 are unchanged.

## WO-10 (2026-11-29, Pi arm64, podman 5.4.2): `dns2-c0`, the real 4.9.3 sample, the web-order join
Logs under `test-results/verify/dns-2/` (`sens/`, `red/`, `green/`); no byparr object touched; no stack container left after the contract run.

| Step | Commit | Command | Duration | Exit | Result | Log |
|---|---|---|---|---|---|---|
| 1 F1 + F2 | `55db207` | | | | `dns2-c0` compares the nameservers with `resolv.base` as sets (count 2 kept) and the header with `podman cp <probe>:/etc/resolv.conf` in order | |
| 1 sensitivity (scratch, reverted) | none | `jest -c jest.contract.config.js tests/contract/dns-2/dns-watch.test.ts` with the F2 expected list reversed | 69 s | 1 | **`dns2-c0` fails on the F2 line** with the reversed list (`10.89.201.1` first expected, `10.89.200.1` received); F1 and the four other tests pass; reverted by `git checkout` | `sens/c0-f2.log` |
| 2 `u02b` | `a6a6da8` | `jest tests/unit/harness/podmanEvents.test.ts` | 5 s | 0 | 11 of 11; `u02` values unchanged, only its comment; `u02b` asserts E1's real `start` (954 ms, cut not rounded), `died`, `remove`, and only D4's fields | `green/unit-u02b.log` |
| 2 sensitivity (scratch, reverted) | none | the same with the expected ms 955 | 5 s | 1 | `u02b` start test fails (1 failed, 10 passed); reverted | `sens/u02b.log` |
| 3 RED | `eb1402e` | `jest tests/unit/harness/dnsTimeline.test.ts` | 6 s | 1 | 9 of the new `u21`/`u22` tests fail (no `webOrder`, no `nearest`) | `red/unit-wo10.log` |
| 3 input fix | `e6768ee` | | | | two `u21` inputs corrected before the GREEN (RU-D7 rule: a stall in the first 5 s of web's second nameserver is not second-only; `undefined` took the default). Assertions exact | |
| 3 GREEN | `2837d15` | `jest tests/unit/harness tests/integration/harness` | 35 s | 0 | 44 suites, 365 tests | `green/unit-wo10.log` |
| 4 contract | | `jest -c jest.contract.config.js tests/contract/dns-2` | 107 s | 0 | 6 of 6 (c0 to c4, s1) | `green/contract-dns2-wo10.log` |
| 4 lint | | `corepack yarn lint` | 85 s | 0 | clean | `green/lint-wo10.log` |
| 4 tool over E1 | | `NOTESTEAD_RUNNER=<r> node tests/harness/tools/dns-timeline.ts ~/joplin-web-app-work/ci-evidence/46245643358/test-results-e2e-<r> --out test-results/ci/46245643358/dns-timeline-wo10-<r>.json`, once per runner (the folder is named `test-results`, so the runner comes from the env var as in CI) | 1 s and 0 s | 0 | **figures equal V-E1 and the artifacts' own `dns-timeline.json`** | `green/timeline-e1-*.log` |

`GREEN` touched only `stackReport` in `tests/support/dnsTimeline.ts` (the new `webSplitMs`, `webOrder`, `nearest`); D7, the precondition, `h2` and the runner figures are unchanged and `u21` checks that (a log with and without `web-resolv.conf` gives the same `n`, `m`, `c`, verdict, precondition and `h2`).

**Equality with V-E1** (both compared by value, from the new JSON and from each artifact's `dns-timeline.json`): x64 `n = 1, m = 0, c = 0.30169`, `not-established` (`n-below-3`), precondition 1 of 1 ok, `h2` 11 single-series and 0 ip-only; arm64 `n = 3, m = 2, c = 0.24549`, tail 0.15121, `not-established` (`tail-between`), precondition 4 of 5 (0.8) ok, `h2` 24 and 1; 7 compose stacks and 3 controls on each runner.

**The six Caddy lines of E1 in web's order** (the new fields; no verdict). `webOrder` is read against web's own `resolv.conf`; "first" is `webFirstNameserver`; the gap is the signed distance from the nearest event before the line's start.

| runner | stack | start (epoch ms) | dur | join class | `webOrder` | web's first ns | nearest event before (gap, event) | request |
|---|---|---|---|---|---|---|---|---|
| x64 | e2e/stack | 1795944248569 | 10.001 s | matched | first-only | 10.89.1.1 | 22 285 ms, a `device` start | POST `/joplin-server/api/sessions` |
| arm64 | m1-s6a/c1 | 1795943971013 | 10.001 s | partial | first-only | 10.89.0.1 | 1 860 ms, `hl-default_headless_1` start | GET `/joplin-server/api/ping` |
| arm64 | m1-s6a/c1 | 1795944011022 | 10.001 s | unmatched | none | 10.89.0.1 | 41 869 ms, `hl-default_headless_1` start | GET `/joplin-server/api/ping` |
| arm64 | e2e/stack | 1795944458075 | 10.001 s | partial | first-only | 10.89.0.1 | 1 839 ms, `hl-45895cf3_headless_1` start | GET `/joplin-server/api/ping` |
| arm64 | e2e/stack | 1795945321117 | 10.002 s | partial | first-only | 10.89.0.1 | 1 618 ms, `hl-ba0948ec_headless_1` start | GET `/joplin-server/api/ping` |
| arm64 | e2e/stack | 1795945618765 | 10.002 s | matched | both | 10.89.0.1 | 2 921 ms, a `device` start | POST `/joplin-server/api/sessions` |

Record only: `both` (a rolling stall in web's order) occurs on one line; four lines are `first-only` (web's first nameserver stalled in the first 5 s window, with no stall of its second in the rest of the line's window); the `unmatched` arm64 line has no stall of either nameserver. The planner reads them.

Commits of WO-10: `55db207`, `a6a6da8`, `eb1402e`, `e6768ee`, `2837d15`, and this record. Not pushed: the orchestrator's push of this head is E2 (RU-D10).

## Planner check of WO-10 and ruling RU-D13 (2026-11-29): E2 cleared
Read and run myself, at head `2f1c7bb`:
- the commits `55db207`, `a6a6da8`, `eb1402e`, `e6768ee`, `2837d15` and `2f1c7bb`, all with `Agent: qa-specialist`;
- `jest tests/unit/harness/dnsTimeline.test.ts tests/unit/harness/podmanEvents.test.ts`: 75 of 75 pass.

### RU-D13. The two input corrections in `e6768ee`: both accepted under RU-D7's rule
- **(1) The reversed-order case.** The RED input put `sA`'s stall at `+1000 ms`, inside `[start, start + 5 s]`. With `web`'s order reversed, `sA` is `web`'s **second** nameserver, and RU-D11 defines `second-only` by a stall of the second nameserver overlapping `[start + 5 s, end]`. So the old expectation contradicted the definition. Moving the stall to `+6000 ms` makes the input express the case.
  - The correction follows from the test's own input under the plan's definition. It landed before the GREEN (`e6768ee` before `2837d15`). The assertion stays exact.
  - It also **added** an assertion: in `web`'s own order, the same stall is `none`. That is stronger, not weaker.
- **(2) `undefined` → `null` for "no `web-resolv.conf`".** In JavaScript, passing `undefined` to a parameter with a default takes the default (`webText`), so the RED's "missing file" case never had a missing file. This is a harness bug in the test helper; the asserted value (`unknown`) is unchanged.
- **The other checks pass:**
  - `dns2-c0`: F1 compares as sets and F2 compares in order against the `podman cp` copy, as RU-D9 ordered. Its sensitivity run failed on F2 as required and was reverted.
  - `u02`'s expected values are unchanged; `u02b` holds E1's real lines, and its sensitivity run failed as required (RU-D12).
  - The GREEN `2837d15` only adds `webOrder` and the Caddy line's `nearest`. It removes one line (the old `lines` map, now extended) and leaves D7, the precondition and the runner figures untouched. The tool over E1 reproduces V-E1's figures on both runners.
- **E1's `webOrder` classes** (`both` 1, `first-only` 4, `none` 1) are data for the finding. They are not read here.

### Verdict
**The branch head `2f1c7bb` is cleared for the E2 push**, or a head whose diff from it touches only `docs/**`. Next:
1. the orchestrator's push, with the user's approval;
2. CC-4 (ci-cd) for E2;
3. V-E2 (QA executor), pooled over E1 and E2;
4. the AC2 finding (QA planner), or the call for E3 if a runner has `n < 3` pooled.

## V-E2 (QA executor, 2026-11-29): run 46267123357, head bec85fc, set beside E1 (46245643358)
Evidence: `~/joplin-web-app-work/ci-evidence/46267123357/` (job logs `x64-job-141359572300.log`, `arm64-job-141359572337.log`, both `test-results-e2e-*` artifacts). The tool is the committed one at this head (`bec85fc`, with `webOrder` and `nearest`). Tool output only; **no interpretation beyond what the tool computes (RU-D6, RU-D10).** Nothing copied from the logs but versions, test-network addresses, test names and counts.

### 1. Outcome and the other items, per runner (as V-E1)
| | x64 `ubuntu-24.04` | arm64 `ubuntu-24.04-arm` |
|---|---|---|
| contract (jest) | 106 of 106, 18 suites (all of `dns2-c0` to `c4` and `s1`) | 106 of 106, 18 suites |
| e2e | 53 passed (29.0 m), no flaky | 53 passed (21.5 m), no flaky |
| `dns-watch` healthy on 4.9.3 | yes (`dns2-s1` passed; probe log in all 7 compose stacks) | same |
| podman / netavark / aardvark-dns | 4.9.3 / 1.4.0-4 / 1.4.0-5, journald | same |
| AC1 block | present; **no fallback line, every exit 0**, the `type=network` events line again empty; the container events: 6 rows | same |
| evidence container's nameserver order (`--network front --network back`) | `10.89.0.1`, `10.89.1.1` (E1: `10.89.1.1`, `10.89.0.1`) | `10.89.0.1`, `10.89.1.1` (same as E1) |
| `dns-timeline` step and `dns-timeline.json` | present, 42 937 bytes (E1: 18 932) | present, 29 138 bytes (E1: 31 129); no 1 MiB RECORD on either |
| `aardvark-journal` | `-- No entries --`, exit 0 | same |
| upload gate | 14:11:15.4 to 14:11:16.8 = 1.5 s (E1 2.5 s) | 14:03:56.4 to 14:03:57.9 = 1.5 s (E1 2.6 s) |

So on x64 the same command gave a different nameserver order in E1 and E2, which is the nondeterminism of RU-D9 again.

### 2. E2 per compose stack (the tool at this head over each artifact; 7 stacks and 3 controls per runner)
Every stack on both runners has a probe log and an events file, 0 unparsed event lines, 0 malformed probe lines, 0 probe gaps and a complete events tail. `dns2-c1` 0 episodes, `dns2-c2` probe-first 1 and probe-only 1 (planted controls, left out of n).

| runner | stack | samples | probe order = web's | episodes (all-ns) | Caddy lines |
|---|---|---|---|---|---|
| x64 | contract/dns-2/stack-probe | 100 | true | 0 (0) | 0 |
| x64 | contract/m1-s6/ac18-up | 985 | false | 1 (0) | 2 |
| x64 | contract/m1-s6/ac20 | 346 | false | 0 (0) | 0 |
| x64 | contract/m1-s6a/c1 | 310 | false | 1 (0) | 0 |
| x64 | contract/m1-s7/c1r1 | 565 | true | 0 (0) | 0 |
| x64 | e2e/stack | 16 560 | false | 16 (3) | 27 |
| x64 | nst-guardpos | 180 | true | 0 (0) | 0 |
| arm64 | contract/dns-2/stack-probe | 100 | false | 0 (0) | 0 |
| arm64 | contract/m1-s6/ac18-up | 190 | false | 1 (0) | 0 |
| arm64 | contract/m1-s6/ac20 | 414 | true | 1 (1) | 0 |
| arm64 | contract/m1-s6a/c1 | 345 | true | 0 (0) | 0 |
| arm64 | contract/m1-s7/c1r1 | 615 | true | 1 (0) | 0 |
| arm64 | e2e/stack | 12 160 | true | 24 (0) | 0 |
| arm64 | nst-guardpos | 200 | true | 0 (0) | 0 |

**All-ns episodes of E2** (the D7 data): x64 three, all in `e2e/stack`: 80.5 s (nearest event 1 898 ms before, a headless start, within), 50.0 s (gap -333 ms, a headless start, within), 44.0 s (gap 1 395 ms, a `web` start, within). arm64 one, in `contract/m1-s6/ac20`: 5.0 s, nearest event 5 347 ms before (a device start), not within.

**E2 runner figures from the tool.** x64: `n = 3, m = 3, c = 0.2148`, tail 0.009907, verdict `confirmed` (`tail-at-most-0.01`), precondition 26 of 29 = 0.897 ok, `h2` 15 single-series and 1 ip-only. arm64: `n = 1, m = 0, c = 0.2893`, tail 1, `not-established` (`n-below-3`), precondition 0 lines ok, `h2` 26 single-series and 0 ip-only.

**Caddy lookup lines in E2** (`lookup server … i/o timeout`; all remain listed): x64 **29** (all 10.000 to 10.002 s: 6, 17 and 6 lines at 10.000, 10.001 and 10.002 s), arm64 **0**. Join class x64: 9 matched, 17 partial, 3 unmatched. `webOrder` x64: `first-only` 21, `both` 4, `second-only` 1, `none` 3; by join class and `webOrder`: partial/first-only 17, matched/first-only 4, matched/both 4, matched/second-only 1, unmatched/none 3. Web's first nameserver is `10.89.0.1` on all 29. The nearest event before each line is within -500..3000 ms for 15 lines and farther for 14.

x64 E2 lines (start offset is only an ordering index; times from the artifact; "gap" is the signed distance to the nearest start before the line):

| # | stack | class | `webOrder` | nearest event (gap) | request |
|---|---|---|---|---|---|
| 1 | m1-s6 (ac18-up) | partial | first-only | 1 465 ms, headless start | GET `/api/ping` |
| 2 | m1-s6 (ac18-up) | unmatched | none | 41 472 ms, the same headless start | GET `/api/ping` |
| 3 | e2e/stack | partial | first-only | 1 726 ms, headless start | GET `/api/ping` |
| 4 | e2e/stack | unmatched | none | 41 732 ms, headless start | GET `/api/ping` |
| 5 | e2e/stack | matched | both | 3 054 ms, device start | POST `/api/sessions` |
| 6 | e2e/stack | matched | both | 2 696 ms, device start | POST `/api/sessions` |
| 7 | e2e/stack | matched | both | 3 893 ms, device start | POST `/api/sessions` |
| 8 | e2e/stack | matched | second-only | 19 372 ms, web-extra start | POST `/api/sessions` |
| 9 | e2e/stack | partial | first-only | -31 ms, web-extra start | GET `/api/share_users` |
| 10 | e2e/stack | partial | first-only | 9 978 ms, web-extra start | GET `/api/shares` |
| 11 | e2e/stack | partial | first-only | 2 733 ms, device start | POST `/api/sessions` |
| 12 | e2e/stack | partial | first-only | 2 764 ms, device start | POST `/api/sessions` |
| 13 | e2e/stack | partial | first-only | 2 832 ms, device start | POST `/api/sessions` |
| 14 | e2e/stack | partial | first-only | 1 552 ms, headless start | GET `/api/ping` |
| 15 | e2e/stack | unmatched | none | 23 280 ms, device start | POST `/api/sessions` |
| 16 | e2e/stack | partial | first-only | 1 697 ms, headless start | GET `/api/ping` |
| 17 | e2e/stack | matched | first-only | 904 ms, headless start | GET `/api/ping` |
| 18 | e2e/stack | matched | first-only | 1 787 ms, headless start | GET `/api/ping` |
| 19 | e2e/stack | matched | first-only | 40 913 ms, headless start | GET `/api/ping` |
| 20 | e2e/stack | matched | first-only | 41 793 ms, headless start | GET `/api/ping` |
| 21 | e2e/stack | partial | first-only | 3 129 ms, device start | POST `/api/sessions` |
| 22 | e2e/stack | partial | first-only | 13 138 ms, device start | POST `/api/sessions` |
| 23 | e2e/stack | partial | first-only | 17 258 ms, device start | POST `/api/sessions` |
| 24 | e2e/stack | partial | first-only | 1 598 ms, headless start | GET `/api/ping` |
| 25 | e2e/stack | partial | first-only | 386 ms, headless start | GET `/api/ping` |
| 26 | e2e/stack | partial | first-only | 2 791 ms, device start | POST `/api/sessions` |
| 27 | e2e/stack | partial | first-only | 12 801 ms, device start | POST `/api/sessions` |
| 28 | e2e/stack | partial | first-only | 1 284 ms, headless start | GET `/api/ping` |
| 29 | e2e/stack | matched | both | 3 568 ms, device start | POST `/api/sessions` |

### 3. The tool at this head equals the artifact JSON
Run per runner: `node tests/harness/tools/dns-timeline.ts ~/joplin-web-app-work/ci-evidence/46267123357/test-results-e2e-<r> --out test-results/ci/46267123357/dns-timeline-<r>.json` (1 s each, exit 0, `green/timeline-e2-*.log`). Compared by value with each artifact's `dns-timeline.json`: n, m, c, the precondition, `h2`, the stack and control counts, every stack's samples, episodes, Caddy lines, tail, and every line's join class and `webOrder`: **identical on both runners**. The only difference is the last digit of one float: x64's tail is `0.009907154098839582` here and `0.00990715409883958` in the CI artifact (a 1 ulp difference between the CI x64 machine and the Pi in the binomial sum). The tail is 1 % below the 0.01 threshold, so the class does not change; both values are recorded.

### 4. E1 and E2 per runner, and pooled (D7 as registered)
Pooled run: `node tests/harness/tools/dns-timeline.ts <E1 dir> <E2 dir> --out test-results/ci/pooled-e1-e2/dns-timeline-<r>.json`, per runner (both dirs in one call; `green/timeline-pooled-*.log`, exit 0). `n` and `m` are the sums over the runs; `c` is the observed-time-weighted mean over all 14 stacks; the tail and verdict are D7's, computed by the tool.

| runner | run | n | m | c | tail | verdict (tool) | Caddy lines (precondition) |
|---|---|---|---|---|---|---|---|
| x64 | E1 | 1 | 0 | 0.3017 | 1 | not-established (`n-below-3`) | 1 (1 of 1) |
| x64 | E2 | 3 | 3 | 0.2148 | 0.009907 | confirmed (`tail-at-most-0.01`) | 29 (26 of 29) |
| **x64** | **E1+E2** | **4** | **3** | **0.2513** | **0.05154** | **not-established (`tail-between`)** | 30 (27 of 30 = 0.90, ok) |
| arm64 | E1 | 3 | 2 | 0.2455 | 0.1512 | not-established (`tail-between`) | 5 (4 of 5, ok) |
| arm64 | E2 | 1 | 0 | 0.2893 | 1 | not-established (`n-below-3`) | 0 (ok) |
| **arm64** | **E1+E2** | **4** | **2** | **0.2649** | **0.2872** | **refuted (`tail-at-least-0.2`)** | 5 (4 of 5 = 0.80, ok) |

Pooled `h2` (the tool's H2 flag): x64 reported, 26 single-series episodes and 1 ip-only; arm64 reported, 50 single-series and 1 ip-only. Pooled controls: 6 per runner (three per run), left out of n.

### 5. The E3 trigger (RU-D10)
**Neither runner has `n < 3` after pooling:** x64 `n = 4`, arm64 `n = 4`. So the registered trigger for E3 does not fire. The rest is the planner's. (Single-run values, for the record: E2 alone gave x64 `n = 3` and arm64 `n = 1`.)

## The AC2 finding (QA planner, 2026-11-29; D7 as pre-registered)
Inputs:
- the E1 and E2 reports (runs 46245643358 and 46267123357, heads `118ee19` and `bec85fc`, runners `ubuntu-24.04` and `ubuntu-24.04-arm`), with the tool at `bec85fc` over both artifacts (V-E2 §3: identical to the CI JSON, apart from 1 ulp);
- the pooled run (V-E2 §4);
- the Pi control (WO-8, WO-9);
- my own read of both artifacts' `dns-timeline.json` for the episode durations.

### The verdict per runner (D7, pooled over E1 and E2; D7 is never applied to one run alone)
| runner | precondition (Caddy lines covered) | n | m | c | tail P(X ≥ m; n, c) | **H1** | H2 |
|---|---|---|---|---|---|---|---|
| x64 (podman 4.9.3, aardvark-dns 1.4.0) | 27 of 30 = 0.90, no gap: **met** | 4 | 3 | 0.2513 | 0.0515 | **NOT ESTABLISHED** | **reported** (26 of 30 episodes single-series, 1 ip-only) |
| arm64 (podman 4.9.3, aardvark-dns 1.4.0) | 4 of 5 = 0.80, no gap: **met** | 4 | 2 | 0.2649 | 0.2872 | **REFUTED** | **reported** (50 of 54 episodes single-series, 1 ip-only) |
| Pi control (podman 5.4.2, aardvark-dns 1.14.0) | no Caddy line | 0 | 0 | 0.09 | | (no stall to judge) | 0 episodes of any kind in 10 795 samples |

- **E2 alone gave "confirmed" on x64** (n 3, m 3, tail 0.0099). That is **not** the verdict: D7 pools every CI run with probe evidence, and the pooled tail is 0.0515.
- **No E3.** Its registered trigger (`n < 3` on a runner) did not fire. Running more until x64 crosses 0.01 would be optional stopping, which D7 was written to prevent.
- **What "not established" and "refuted" mean here.** All-nameserver stalls do often begin near a container start: 5 of 8 within 3 s, three of them within 333 ms (gaps 63 ms, 2 ms, −333 ms). But in this harness a container starts so often that 25 to 26 % of all probe time lies in such a window. So the pre-registered test cannot tell the association from chance on x64, and on arm64 it is no better than chance. **"A stall follows a container join" is not supported as the mechanism.**

### What the probe did show (descriptive; D6 definitions)
- **The failure is specific to the runners' podman stack.** On the Pi there are no stalls at all. On the runners, every CI run had 12 to 27 episodes per runner; the episode lists are in V-E1 §4 and V-E2 §2.
- **Most silence is per nameserver, and long.** 4 of 30 (x64) and 4 of 54 (arm64) episodes covered both nameservers at once. The single-nameserver episodes last 5 to 60 s (medians 10 to 27 s per run and runner). The all-nameserver episodes last 44 to 80.5 s on x64 (E1: 55; E2: 80.5, 50, 44) and 5.0 to 61.5 s on arm64 (E1: 5.5, 61.5, 37.5; E2: 5.0).
- **Caddy's 10.0 s failures mostly do not line up with a shared stall the probe saw.** Of the 35 Caddy lines in E1 and E2 (x64 30, arm64 5), in `web`'s own nameserver order (RU-D11):

  | `webOrder` | lines |
  |---|---|
  | `first-only` | 25 |
  | `both` | 5 |
  | `second-only` | 1 |
  | `none` | 4 |

  - **`first-only` (25 lines).** The probe saw `web`'s first nameserver silent in the first 5 s. Over the same next 5 s, the probe's own queries to `web`'s second nameserver were answered in under 1 s (about 10 of them), yet `web`'s query to it went unanswered.
  - **`none` (4 lines).** The probe saw no stall at all in the window.

  So in at least 29 of 35 failures, a nameserver that answered the probe did not answer `web` at the same time. **The silence is per nameserver and, at least in part, per client container**, not one aardvark-wide pause.
- **This is H2 (queries lost per nameserver), plus an H3 element (per client).** H3's strict form, "the probe is blind", is ruled out by the precondition (0.90 and 0.80, with no probe gaps).
- **One mechanism this points to, as a hypothesis only:** per-flow state on the 4.9.3 networking path between the client container and the aardvark gateway, such as netavark 1.4.0's firewall and conntrack handling while containers come and go. It is consistent with the Pi (netavark and aardvark 1.14.0) showing nothing. It was **not** tested here, and no further QA run is ordered for it.
- **Who sees it, as listed in V-E1 and V-E2:**
  - the headless readiness ping, through `back`, right after a headless start;
  - the browser's `POST /api/sessions` (device and E2E logins) through `front`;
  - an E2E share read.

  The 100 MiB `PUT` of RU-26 is in the same class.

### DNS2-AC1 and DNS2-AC2 status
- **DNS2-AC1: PASS.**
  - The static checks `dns2-a1-01`, `n01…n07` and `a1-02` are green.
  - The CI values are recorded in V-E1 §1 and §2, and V-E2 §1: on both runners podman `4.9.3+ds1-1ubuntu0.2`, netavark `1.4.0-4`, aardvark-dns `1.4.0-5`, event logger `journald`; the two-network `resolv.conf` has `search dns.podman dns.podman` and the two gateways, in an order that varies between runs.
  - The step changed nothing: every fallback stayed silent.
- **DNS2-AC2: PASS**, pending the lead's review.
  - The probe, the events log and the timeline join are built and unit-tested (u01 to u22, u02b).
  - The planted-stall NEG (`dns2-c2`, `c3`) and the no-fault control (`dns2-c1`) are green on the Pi and on both runners (E2; E1 also green, apart from x64 `c0`'s order assertion, which RU-D9 fixed).
  - There is CI evidence from two runs per runner.
  - The written finding is above, per runner, with the excerpts in V-E1 §4 and V-E2 §2 (the 29-line x64 table) and the episode list here.
- **The story rule is untouched:** every `lookup server` line of E1 and E2 is listed with its duration (all 10.000 to 10.002 s), and none is excused.

### Hand-off to the architect for DNS2-AC3
The decision is the architect's. QA only states what the evidence implies for each candidate, and what QA needs from the decision.

**Facts the decision must cover:**
- per-nameserver silences of 5 to 60 s;
- shared silences of up to 80 s;
- failures that are per client;
- no silence at all on podman 5.4.2 / aardvark-dns 1.14.0 in our sample;
- users on Ubuntu 24.04's distro podman are on the affected versions.

**The candidates in the backlog, against the evidence:**
1. **Caddy dial retries (`lb_try_duration` / `lb_try_interval`).**
   - Safe for POST, because a failed lookup sends nothing.
   - Each retry is a new lookup, and so a new chance on the same nameservers. With silences of 5 to 60 s, a try duration that covers most of them would push the dead-server bound well past DNS1-AC3's **15 s**: at least the 10 s of one lookup plus one retry, so 20 s or more, and 60 s or more to cover the long ones. **Any value above 15 s needs an ADR-0002 amendment with the new bound, approved before work starts.**
   - It helps the browser path and the headless path alike.
2. **A faster first retry in the headless supervisor.** It shortens the visible window, now 30 s plus the dial, on the headless path only. It does not remove the 502, and it does not help the browser's login.
3. **A newer aardvark-dns or netavark on the runner (ci-cd P4).** The Pi control suggests the version matters, but this is a supply-chain change of the environment under test, and it does nothing for users on the distro packages. At most it is a CI choice, made **together with** a user-facing answer.
4. **The DNS-1 rejections, re-read.**
   - `dns_opt timeout:1` was rejected because "a shared stall silences both gateways". The new data show that most failures are **not** shared stalls. But the per-nameserver silences last 5 to 60 s, much longer than a resolver retransmit window, so faster retransmits alone are unlikely to help either. QA sees no reason to reopen it unless the architect has a mechanism.
   - A longer `dial_timeout` stays rejected, for the same AC3 reason.
5. **Not in the backlog list; for the architect to weigh or to reject on the record:**
   - (a) keep the last good address of `server` across a resolver failure, so that a failed lookup does not fail a dial. This applies to `web`'s upstream only, and only if Caddy or the image can do it without forking upstream;
   - (b) state the affected podman/aardvark versions as a known limitation for self-hosting users (M5 compose docs), with the version where it is not seen.

**What QA needs in the decision record, to write WO-L1 and WO-L2:**
- the chosen mitigation or mitigations, per path (browser, headless);
- **the dead-server bound in force** (15 s, or the amended value with its ADR-0002 amendment);
- the expected behaviour during a silence shorter than the bound and during one longer than it (a 200, or a 502 within what time);
- whether the runner environment changes (P4) and, if so, which runs count for AC4 before and after.

**QA's fixtures for AC5, planned:**
- F-STALL: one nameserver silent for a set time, then answering;
- an added "per client" variant: the sink silent only for the client under test;
- both used against the image with and without the mitigation (the NEG), plus `tests/contract/dns-1` unchanged except for an amended bound.

QA writes the regression tests (RED) after the decision and before the SE starts.

## Replan under ADR-0012 (QA planner, 2026-11-30)
ADR-0012 was accepted by the user on 2026-11-29 (`308a5d7`, `8c1883f`). It is the DNS2-AC3 decision:
- no product change;
- the 15 s bound kept;
- the e2e `test` job moved to `ubuntu-26.04` and `ubuntu-26.04-arm`;
- `@playwright/test` 1.59.1 → 1.61.1;
- R-3 as a pre-check with its GO conditions;
- AC4 = the merge run plus two runs on `main`, all on 26.04;
- L23 for users.

This section **replaces** the provisional AC4 and AC5 rows of the AC table (`dns2-u4-*`, `dns2-c5-*`) and the old WO-L1 and WO-L2. The work orders are WO-11 to WO-15 and CC-5 in `DNS-2-work-orders.md`.

### Decisions (planner)
- **P1. Who changes `package.json` and `yarn.lock`: QA (the executor).** ADR-0012 assigns the Playwright bump to QA, and CLAUDE.md gives QA the test-runner tooling.
  - The change is exactly `@playwright/test` `1.59.1` → `1.61.1` in the root `package.json` (an exact pin, as today) and the lockfile that `corepack yarn install` produces.
  - `eslint-plugin-playwright` moves only if its peer range rejects 1.61.1. If so, it moves to the oldest version that accepts it, and that is recorded.
  - No other dependency moves. A lockfile diff that touches anything beyond Playwright's own packages (`@playwright/test`, `playwright`, `playwright-core`, and `eslint-plugin-playwright` if needed) is a stop.
- **P2. The browser on the Pi (ADR-0012 §1, the S4 rule).** First try the installed `chromium-1223` through `tests/e2e/support/chromium.ts` (unchanged logic).
  - If the smoke spec fails because the browser cannot be driven (a protocol or launch error, not an app assertion), the executor may run `corepack yarn playwright install chromium`. That downloads a browser into `~/.cache/ms-playwright`, which the ADR accepts.
  - **Never `--with-deps`**, never apt, never sudo: OS packages are a system change for the user.
  - Which browser revision ran is recorded in every Pi log.
- **P3. The R-3 GO conditions become an executable gate**, so that neither R-3 nor AC4 is judged by eye. The gate is `tests/harness/tools/dns2-gate.ts` (WO-12), with pure functions in `tests/support/dns2Gate.ts`.
- **P4. AC5's negative control is E1 and E2 (ADR-0012).** The same gate run over E1 (46245643358) and E2 (46267123357) must say **NO-GO on both runners**, for the stated reasons. That is the harness validation `dns2-gate-neg` (WO-12), and its output is quoted in the plan.
  - Inside the contract tests, each silence case keeps self-checks so that it cannot pass without the fault on the path: the fixture logs the queries it dropped, and a fresh `web` answers once the silence has ended.

### The tests (they replace the AC4/AC5 rows)
| AC | Test ID | Layer | Fixture(s) | What it checks | Negative control | Data-level assertion | RED expectation |
|---|---|---|---|---|---|---|---|
| AC3 (guard) | `dns2-g1` | acceptance (static) | `deploy/web/Caddyfile` | the `(joplin_server_proxy)` snippet's `reverse_proxy` has `dial_timeout 10s` and no `lb_try_duration`, `lb_try_interval` or `lb_retries` anywhere in the file | `dns2-g1-n01` (an added `lb_try_duration 20s`), `n02` (`dial_timeout 15s`), `n03` (`lb_retries 2`), as fixture copies | static | green (the guard holds today); its NEGs prove it |
| AC3 (guard) | `dns2-g2` | acceptance (static) | live `e2e.yml` | job `test` has `runs-on: ${{ matrix.runner }}` and its matrix is **exactly** `[ubuntu-26.04, ubuntu-26.04-arm]`; job `bundle` stays `ubuntu-24.04`; `ci.yml` and `web-bundle.yml` start no container (no `podman` in any `run`) | `n01` (a 24.04 entry left in the matrix), `n02` (a third runner), `n03` (`bundle` moved to 26.04), as fixture copies | static | **red** (the matrix is still 24.04) |
| AC3 (guard) | `dns2-g3` | acceptance (static) | `package.json`, `yarn.lock` | `@playwright/test` is pinned exactly to `1.61.1`, and the lockfile resolves `@playwright/test`, `playwright` and `playwright-core` to `1.61.1` | `n01` (a `^1.61.1` range), `n02` (a lockfile entry at 1.59.1), as fixture text | static | **red** (1.59.1) |
| (M1-S8) | `M1-S8-E01…E10` (`ac22-e2e-workflow`) | acceptance (static) | live `e2e.yml` | the test-job runners become `ubuntu-26.04` and `ubuntu-26.04-arm`; the bundle runner stays `ubuntu-24.04` (E05: "a same-run artifact comes from an ubuntu-24.04 job the test jobs need" is unchanged); arm64 detection uses `ubuntu-26.04-arm` | the existing ones | static | **red** after the constants change, until CC-5 |
| AC4 | `dns2-u4-01…10` | unit | synthetic Caddy, device and job-log lines | the scan's DNS2-AC4 rule (`tests/support/proxyDnsScan.ts`, `--rule dns2-ac4`): u4-01 a `lookup server … i/o timeout` of **any** duration → FAIL (0.5 s, 3 s, 10 s each); u4-02 a `dial tcp` 502/504 in the file set outside the named list → FAIL; u4-03 the same line under a named test → listed with the test, no FAIL; u4-04 the named list is exactly **M1-AC20** (`contract/m1-s6/ac20/`) and nothing else (DNS-1's fault cases write `nst-proxy-dns-web-*.log`, outside the file set); u4-05 no `device-dev1-neg.log` → FAIL (`expectedControl`, r5 C2); u4-06 two → FAIL; u4-07 exactly one, and no other device log with `Last error` → no FAIL; u4-08 a `no such host` line outside a named test → FAIL as `dial tcp`; u4-09 all clean → PASS; u4-10 the per-runner split (one runner FAIL, one PASS → the run FAILs) | u4-01, 02, 05, 06, 08 | the verdict and the listed lines | **red** (no rule) |
| AC4, R-3 | `dns2-gate-u01…u12` | unit | synthetic job-log blocks (timestamp-prefixed, as GitHub writes them), synthetic reports | `dns2Gate.ts`: u01 the AC1 block → podman `4.9.3` / aardvark-dns `1.4.0-5` = **not qualified**; u02 `5.7.0` / `1.16.0-3` = qualified; u03 `1.17.1-3` qualified; u04 `1.13.9` not; u05 a missing block, or one with a fallback line for `podman version` or `dpkg-query` → not qualified, reason named; u06 R-3 mode: 0 lookup lines, 0 episodes, ≥ 10 000 samples, 0 test failures → GO; u07 one episode of any scope → NO-GO; u08 9 999 samples → NO-GO; u09 one lookup line → NO-GO; u10 a failed test in the Jest JSON or the JUnit → NO-GO, and a flaky test is listed for the planner (T4a), not decided; u11 AC4 mode: episodes listed and marked "route to the architect" but they do not change the verdict, which is the AC4 scan rule plus qualification; u12 the run verdict is GO only if **both** runners are GO, and a runner missing from the inputs is NO-GO | u01, 04, 05, 07, 08, 09, 10, 12 | GO/NO-GO with every reason | **red** (no module) |
| AC5 NEG | `dns2-gate-neg` | harness validation (recorded) | E1 and E2 artifacts and job logs under `~/joplin-web-app-work/ci-evidence/` | `dns2-gate --mode r3` over each of E1 and E2: **NO-GO on both runners of both runs**, each with "podman 4.9.3, aardvark-dns 1.4.0-5 not qualified" and the episode count. E1 x64 and E2 x64 also name their lookup lines (1 and 29); E2 arm64 has 0 lookup lines but episodes. **The tool, not a reader, says NO-GO** | (is the NEG) | the gate output, quoted | after WO-12 |
| AC5 | `dns2-c5a` | contract | **F-STALL** (below) as `web`'s only nameserver, silence S = 3 s armed just before the request | first proxied `GET /joplin-server/api/ping` of a fresh `web` → **200 within 9 s and not before 4 s** (Go's second attempt at about 5 s); F-STALL logged ≥ 1 dropped query, then a forwarded one; no `lookup server` line in `web` | the self-checks (dropped query; the elapsed floor) | body `{"status":"ok"}` from the server | **red** (no fixture) |
| AC5 | `dns2-c5b` | contract | F-STALL, S = 12 s | the first proxied request of a fresh `web` is `PUT /joplin-server/api/items/root:/dns2-<rand>.md:/content` with a session made **directly** on the server → **502 at 10 s ± 0.5 s**; `web` logs `lookup server … i/o timeout`; **the item is absent on the server** (read directly; applied 0 times). After the silence ends: a fresh `web` → 200 for the same PUT, and the item is there **exactly once** with the exact bytes | the post-silence 200 (the fixture recovers, so the 502 is the silence) | the server's item list, direct, before and after | **red** |
| AC5 | `dns2-c5c` | contract | F-STALL, S = 30 s | fresh `web`: the first `GET …/api/ping` → 502 at 10 s ± 0.5 s; a second request on the same `web`, started while the silence lasts → 502 at 10 s ± 0.5 s again (no hang and no late 200); after the silence ends, a fresh `web` → 200 | as c5b | ping body | **red** |
| AC5 | `dns2-c5d` | contract | F-STALL in **per-client** mode: silent only for `web`'s address, answering every other client | as c5b, with S = 12 s: the 502 at 10 s ± 0.5 s and the item absent; **and** a witness container (the dns-watch probe on the same network) resolves `server` through F-STALL during the silence (a per-client fault, proven by the witness) | the witness answering | as c5b | **red** |
| AC5 | `dns1-c0…c3d`, `dev1-*` | contract | `tests/contract/dns-1`, unchanged | DNS1-AC1 to AC4, with the bound 15 s unchanged (ADR-0012 §4) | DNS-1's NEGs | as DNS-1 | green |
| AC5 | Pi verify | contract + E2E | the full contract layer and the full E2E suite with Playwright 1.61.1 (WO-14) | green, one worker, the 170-minute bound | n/a | as each spec | after WO-14 |
| R-3 | `dns2-gate --mode r3` | CI evidence | the R-3 artifacts and job logs | GO on both runners | `dns2-gate-neg` | the gate output | PENDING-CI *(Superseded 2026-12-14, M2 close-out: x64 PASS, see §"AC4 verdict and DNS-2 sign-off" (R-3 GO earlier; AC4 PASS).)* |
| AC4 | `dns2-gate --mode ac4` | CI evidence | the merge run and the next two e2e runs on `main` | GO on both runners in each, consecutive | `dns2-gate-neg` | the gate output per run | PENDING-CI, after the merge *(Superseded 2026-12-14, M2 close-out: x64 PASS, see §"AC4 verdict and DNS-2 sign-off" (R-3 GO earlier; AC4 PASS).)* |

**F-STALL** (`tests/fixtures/dns-2/udp-stall.mjs`, on the Node image, like DNS-1's sink, at `<prefix>.54`):
- a UDP forwarder on `0.0.0.0:53` that forwards each query to the suite network's aardvark gateway (taken from `resolv.base`, never hand-written) and relays the answer to the client by query id and source port;
- **arming:** a line on stdin, via `podman exec -i` (no published port): `arm <silenceMs> [client <ip>]`. It logs `armed <ms> <client|all>`;
- during the silence it drops matching queries (`drop <n> from <addr>`); otherwise it forwards (`fwd <n> from <addr>`, `ans <n>`); at the end of the silence it logs `quiet-end`;
- `web` gets a `resolv.conf` whose only nameserver is F-STALL, derived from `resolv.base` as DNS-1's variants are. With one nameserver, Go's second attempt goes to the same server after 5 s, which is the "N1 = N2" case of ADR-0012's table.

### The risk to L20 and H-SWU-01 (ADR-0012 Consequences)
- **Baselines:**
  - L20: CI 46125470188 had 0 per runner; E1 and E2 are recorded in V-E1 and V-E2. The Pi: M2-S5 WO-13 had 1.
  - H-SWU-01: the Pi WO-13 run had `C 5, R 1, N 0, M 0, unknown 0`.
- **The Pi verify (WO-14)** runs the full E2E with `NOTESTEAD_CHARACTERISATION_TESTS=1`, so H-SWU-01 runs, and then `scan-l20.ts` over that run only (`e2e_pre` first).
  - **L20:** the user's tie applies unchanged: it counts qualifying occurrences, never re-runs for green, and the third in one invocation is a HARD STOP.
  - **H-SWU-01:** its invariants decide (RU-25); a new class or an `unknown` is a RECORD with its timeline.
- **In R-3:** L20 per runner by the tie, as in every run. H-SWU-01 is not in the per-commit gate; it runs in the nightly when CC-CHAR is on.
- **Any change against the baselines** goes to the planner as a finding, with the browser revision, and is never waived. It does not decide R-3's DNS GO by itself; R-3's "contract and E2E green" item does.

### Superseded
- The AC table rows `dns2-u4-01…08`, `dns2-u4-neg` and `dns2-c5-*` are replaced by the table above.
- WO-L1 and WO-L2 are replaced by WO-11 to WO-15.
- The F-STALL sketch in "QA's fixtures for AC5" is replaced by F-STALL above.

## WO-11 to WO-14 (Pi) (2026-11-30, arm64, podman 5.4.2, Playwright 1.61.1)
Logs: `test-results/verify/dns-2/{red,green,sens,run}/`. One heavy job at a time, one Playwright worker, no byparr object touched, no stack container left after any run; the upload gate on `run/` exit 0 (1 s, nothing redacted or removed) and `find test-results -name '*.raw*'` is empty.

### WO-11 (static guards), `9b02d19`, `red/wo11.log`
| Test | Result |
|---|---|
| `dns2-g1` (Caddyfile: `dial_timeout 10s`, no `lb_try_duration`, `lb_try_interval`, `lb_retries`) and `g1-n01..n03` | green at once; the NEGs fail exactly one rule each |
| `dns2-g2` (test matrix exactly `[ubuntu-26.04, ubuntu-26.04-arm]`, `bundle` on 24.04, no podman in `ci.yml` and `web-bundle.yml`) and `g2-n01..n03`, `n04` | `g2` on the live file **RED** (the matrix is still 24.04), the NEGs green |
| `dns2-g3` (`@playwright/test` exactly 1.61.1; the lockfile resolves the three packages to it) and `g3-n01`, `n02` | **RED** until WO-14, then green |
| `M1-S8-E02`, `E03`, `E04` on `ubuntu-26.04` and `ubuntu-26.04-arm` (six tests) | **RED**, expected until CC-5 (`ac22-e2e-workflow` constants split into the 26.04 test runners and the 24.04 bundle runner; no assertion's logic changed) |
RED run: 77 pass, 8 fail (g2, g3, six E-tests); nothing else failed.

### WO-12 (AC4 rule and gate), RED `6638d23`, GREEN `12fc1f6`, `f5b2b22`
- RED (`red/wo12.log`, 8 s): `dns2-u4-01..10` 10 failed (14 other tests of the file passed); `dns2Gate.test.ts` fails at the missing module. GREEN: `proxyDnsScan.ts` (`scanAc4`, `ac4NamedTests` = M1-AC20 only, `ac4RunVerdict`, the expected control of r5 C2), `scan-proxy-dns.ts --rule dns2-ac4`, `dns2Gate.ts`, `tests/harness/tools/dns2-gate.ts` (exit 0 GO, 3 NO-GO, 1 unreadable, 2 usage). The timeline tool's input reader moved to `tests/support/dnsTimelineInputs.ts`; its output over E1 is byte-identical before and after.
- **`dns2-gate-neg`** (`green/gate-neg-e1.log`, `green/gate-neg-e2.log`; `--mode r3`, each run's two job logs and artifact dirs; exit 3 on both): **NO-GO on all four runner-runs**, every one with "podman 4.9.3, aardvark-dns 1.4.0-5 not qualified (need podman 5.x and aardvark-dns >= 1.14)" and:

| run | runner | compose samples | probe episodes | lookup server lines | failed tests |
|---|---|---|---|---|---|
| E1 46245643358 | ubuntu-24.04 | 13 841 | 12 | 1 (10.0007 s) | 1 (`dns2-c0`) |
| E1 | ubuntu-24.04-arm | 17 560 | 27 | 5 (10.0006 to 10.0021 s) | 0 |
| E2 46267123357 | ubuntu-24.04 | 19 046 | 18 | 29 (10.0003 to 10.0024 s) | 0 |
| E2 | ubuntu-24.04-arm | 14 024 | 27 | 0 | 0 |
The tool, not a reader, says NO-GO; E2 arm64 is NO-GO on qualification and its 27 episodes with no lookup line. The AC4 rule alone (`scan-proxy-dns.ts --rule dns2-ac4` over E1) says FAIL on both runners for the lookup lines, with the expected control present once per runner.

### WO-13 (F-STALL), RED `97b2ff0`, fix `b070ec6`, GREEN `3399e15`
- RED (`red/wo13.log`, 15 s): the import of `tests/contract/support/stall.ts` fails. GREEN: `tests/fixtures/dns-2/udp-stall.mjs` (forwarder to the suite gateway, armed through a control socket inside the container with `podman exec`, no published port) and `stall.ts`.
- `b070ec6` before the GREEN, RU-D7 rule: `dns2-c5d` read the cumulative fixture log, so it saw the all-client drops of the earlier cases; it now reads the lines after its own `armed` line. Assertions exact.
- `green/contract-silence.log` (122 s): `dns2-c5a` (3 s silence survived: 200 in 4 to 9 s, a dropped query then a forwarded one), `c5b` (12 s: PUT 502 at 10 s +/- 0.5 s, item absent, post-silence fresh web 200 and the item exactly once with its fields), `c5c` (30 s: two 502s at 10 s each, then a fresh 200), `c5d` (per-client: web 502 at 10 s, the witness probe answered through F-STALL throughout, drops only from web's address), `c5-server`: 5 of 5. `tests/contract/dns-2` 11 of 11 and `tests/contract/dns-1` 13 of 13 (DNS-1 unchanged).
- **Sensitivity** (scratch edit reverted, `sens/c5b-short.log`, 40 s, exit 1): with S = 3 s `dns2-c5b` fails on its 502 assertion (received 200).

### WO-14 (the pin and the Pi verify)
- **P1:** `package.json` `@playwright/test` 1.59.1 to 1.61.1; `corepack yarn install` (14 s, `run/yarn-install.log`): `yarn.lock` moved only `@playwright/test`, `playwright`, `playwright-core` (16 lines each way); `eslint-plugin-playwright` 2.12.0 took 1.61.1 with no peer warning (no `YN0060`). Commit `chore(deps): @playwright/test 1.61.1 for the Ubuntu 26.04 runners (ADR-0012)`; `dns2-g3` and its NEGs are green.
- **P2, the browser:** Playwright 1.61.1 expects `chromium-1228` (Chromium 149.0.7827.55). The Pi has `chromium-1223` (Chromium 148.0.7778.0, `chromium_headless_shell-1223`, `ffmpeg-1011`). `chooseChromium` ran it as the newest installed revision (no logic change, header comment updated). The smoke spec `tests/e2e/m1-s7/walking-skeleton.spec.ts` passed (2 of 2, 747 s, `run/smoke.log`) with no protocol or launch error, so **no browser was downloaded and `playwright install` was not run**.

| Run (`run/`) | Command | Duration | Exit | Result |
|---|---|---|---|---|
| lint | `corepack yarn lint` | 87 s | 0 | clean |
| acceptance | `corepack yarn test:acceptance` | 787 s | 1 | 291 pass, 7 fail: exactly `dns2-g2` and `M1-S8-E02`, `E03`, `E04` on both 26.04 runners (CC-5, ci-cd's) |
| unit and integration | `corepack yarn jest tests/unit tests/integration` | 30 s | 0 | 46 suites, 389 tests |
| contract | `corepack yarn test:contract` | 2 442 s | 0 | 19 suites, 111 tests |
| E2E | `NOTESTEAD_CHARACTERISATION_TESTS=1 corepack yarn playwright test`, one worker, 170 m bound | 6 809 s | 1 | 53 passed, **1 failed**: `H-OFF-01` (`tests/e2e/harness/test-bundles.spec.ts:119`), see L20 |
| L20 | `scan-l20.ts test-results/e2e` | 0 s | 0 | **1 qualifying occurrence** |
| timeline (Pi control) | `dns-timeline.ts test-results/contract test-results/e2e/stack` | 1 s | 0 | below |

Before the E2E run `e2e_pre` moved the stale `test-results/e2e/stack` aside, and the older `test-results/e2e` (generated output of earlier local runs) was removed so that `scan-l20` and the timeline read this run only.

**L20 (RECORD, by the tie):** one qualifying `INSERT logs` failure in `H-OFF-01` (attempt 1, `web-sqlite-off`), the failure that failed that test; counted, never re-run. Baseline: CI 46125470188 had 0 per runner, the Pi WO-13 run had 1, so this equals the Pi baseline. The second and third occurrence did not happen (no stop). Browser `chromium-1223` under Playwright 1.61.1. Evidence: `test-results/e2e/output/harness-test-bundles-M2-S5-9cd63-r-reaches-the-web-container-chromium/attachments/web-sqlite-off*`.

**H-SWU-01 (RECORD for the planner, no waiver):** `@characterisation` ran and passed (its three invariants held); the classes of the six switches are **C 1, R 4, N 0, M 0, unknown 1** (full text `run/h-swu-01.txt`), against the WO-13 baseline **C 5, R 1, N 0, M 0, unknown 0**. Switch 1 (B2) is `unknown` (a reload was requested, the old worker went redundant and the new one activated, but no main-frame navigation committed within 60 s: 1 committed); switches 2, 3, 4 and 6 are the L22 race (the user reload replaced the stuck self-reload, committed in 1.2 to 1.5 s); switch 5 committed in 15.5 s. So there is **a new `unknown` and a shift from C to R**, with the browser changed from the WO-13 one: `chromium-1223` (148.0.7778.0) under Playwright 1.61.1 (the WO-13 run used Playwright 1.59.1 with the same r1223 binary). This is the risk ADR-0012 named; it is the planner's to read.

**Pi timeline control** (`run/timeline.log`, `run/dns-timeline-pi.json`): the 6 compose stacks of this run hold 73 055 samples with **0 episodes, 0 Caddy lookup lines, 0 probe gaps and complete events tails**; `n = 0`, `not-established` (`n-below-3`); `resolvOrderMatchesWeb` true in 3 of 6 stacks. 28 controls (the contract probes, planted stalls) are left out of n.

### Executor notes
- `dns2-g2` and the six `M1-S8` E-tests are the only reds left; they turn green with ci-cd's CC-5. `dns2-g3` is green.
- Commits of WO-11 to WO-15: `9b02d19`, `6638d23`, `12fc1f6`, `f5b2b22`, `97b2ff0`, `b070ec6`, `3399e15`, the pin `a6adead`, the strategy entry `2b2ca08`, and this record.

## Pre-R-3 check and rulings RU-D14 to RU-D17 (planner, 2026-11-30)
Read and run myself, at head `5e13c0e`:
- `git log 82aade2..HEAD`: every commit touching `tests/**`, `package.json` or `yarn.lock` is `Agent: qa-specialist`, and the ci-cd commits touch only `.github/**` and its worklog;
- the diffs of `b070ec6`, `a6adead` (3 files: the pin, the `chromium.ts` comment, a 30-line lockfile diff), `2f9766a`, `5e13c0e` and `.github/actionlint.yaml`;
- `tests/acceptance/dns-2`: **34 of 34 pass** (the guards `dns2-g1…g3` green, with their NEGs);
- the WO-14 record above.

### RU-D14. `b070ec6` (the c5d fixture-log window): accepted under RU-D7
The fixture's log is cumulative over the file's earlier cases. So the per-client check read their all-client drops as its own. Reading only the lines after its own `armed` line follows from the test's own input, landed between the RED (`97b2ff0`) and the GREEN (`3399e15`), and leaves the assertions exact. Accepted.

### RU-D15. The H-SWU-01 shift (C 5, R 1 → C 1, R 4, unknown 1): a RECORD; it does not block R-3
- **What changed, and what did not.** The Chromium binary is the **same** in both Pi runs (`chromium-1223`, 148.0.7778.0). Only the driver changed (Playwright 1.59.1 → 1.61.1, which expects r1228).
  - So the browser's own service-worker behaviour cannot have changed between the two runs. What can differ is the driver's view of it: navigation and commit events seen through a newer Playwright on an older revision.
  - Run-to-run variance is also there: the R share was 3 of 6 in M2-S5's WO-12 run and 1 of 6 in WO-13, so R 4 is within the range seen.
  - **The new `unknown` (switch 1: reload requested, no main-frame commit within 60 s) is the one real new observation.**
- **It does not block R-3:**
  - H-SWU-01 is a characterisation run outside the gate (RU-25), and **its three invariants held**;
  - the gated `M2-AC16-03` passed on the Pi under 1.61.1;
  - in R-3 the gated suite runs on both runners with 1.61.1 and its own expected revision.
- **Follow-up F-SWU-1 (QA executor, before the lead's review and the merge, not before R-3):** one H-SWU-01 run on the Pi with Playwright's **expected** Chromium. Install it with `corepack yarn playwright install chromium`, never `--with-deps`, and run with `NOTESTEAD_CHROMIUM` pointing at the new revision.
  - The classes are compared again, and the `unknown` switch's timeline is attached.
  - **If the `unknown` and the shift go away with r1228:** the Pi's S4 rule (an older browser under a newer driver) is no longer sound for the service-worker specs. The Pi then moves to Playwright's own revision, which ADR-0012 §1 allows, and the strategy says so.
  - **If they stay:** it is a browser or app finding for the architect (L22).

  The R-3 nightly with CC-CHAR, if it is on, is the CI counterpart.
- **L20 on the Pi: 1** (H-OFF-01), equal to the baseline, counted by the tie, and not re-run. No action.

### RU-D16. `.github/actionlint.yaml` (the 26.04 labels as `self-hosted-runner.labels`): accepted
The pinned actionlint 1.7.12 does not know the GitHub-hosted 26.04 labels, and this file is its only mechanism for extra labels. The file names exactly the two labels and says when to remove it. `check:workflows` and the workflow acceptance tests pass with it.
- **Follow-up F-AL-1 (ci-cd):** delete the file in the same change that moves the actionlint pin to a release that knows these labels.
- It must never list any other label. A self-hosted runner remains outside the project's rules.

### RU-D17. `2f9766a` (cp314 PyYAML 6.0.3 hashes): accepted
- The user approved it on 2026-11-30.
- The diff **adds two hashes** to the existing PyYAML 6.0.3 pin and changes no version.
- The source of the hashes is cited (the PyPI JSON for 6.0.3), and podman-compose 1.3.0 and python-dotenv 1.2.4 need no new pin for Python 3.14.
- R-3 must show the podman action installing on both runners, with `python3 --version` printed. An install failure is a NO-GO for R-3, not a reason to change the gate.

### Verdict: **R-3 is cleared to push** at head `5e13c0e`
A later head is also cleared if its diff from `5e13c0e` touches only `docs/**`.

**What R-3 must deliver.** The gate decides; nobody reads by eye. Run `node tests/harness/tools/dns2-gate.ts --mode r3 --job-log <runner>=<file> … <artifact dirs>` on both runners. GO needs all of these on **both**:
- AC1 shows podman 5.x and aardvark-dns ≥ 1.14;
- 0 `lookup server` lines, under the AC4 scan rule;
- 0 probe episodes over ≥ 10 000 compose-stack samples;
- contract and E2E green, with flakies listed for T4a;
- `python3 --version` and the podman-compose install present;
- L20 per the tie.

**After R-3:**
- CC-4 (download), then V-R3 (the gate), then my GO or NO-GO.
- On GO: F-SWU-1 on the Pi, the lead's review, the merge, and AC4 with `--mode ac4` on the merge run and the next two `main` runs.
- On NO-GO: the architect (ADR-0012).

## F-SWU-1 (RU-D15; 2026-11-30, Pi arm64): H-SWU-01 with Playwright's own Chromium r1228
Logs: `test-results/verify/dns-2/fswu/` (`install.log`, `h-swu-01.log`, `h-swu-01-r1228.txt`, `pre.log`). No CI evidence touched.
- **The download (the user's approval of 2026-11-30):** `corepack yarn playwright install chromium` (no `--with-deps`, no apt, no sudo), 50 s, exit 0. It added `chromium-1228` (Chromium 149.0.7827.0 by `chrome --version`; Playwright names it 149.0.7827.55) and `chromium_headless_shell-1228` to `~/.cache/ms-playwright`; `chromium-1223`, `chromium_headless_shell-1223` and `ffmpeg-1011` stay in place.
- **The run:** `NOTESTEAD_CHARACTERISATION_TESTS=1 NOTESTEAD_CHROMIUM=~/.cache/ms-playwright/chromium-1228/chrome-linux/chrome corepack yarn playwright test tests/e2e/harness/sw-update.spec.ts`, one worker, Playwright 1.61.1, the kept stack images, `e2e_pre` first (the WO-15 `output` moved to `fswu/e2e-prev/`). **1 passed (5.7 m, 348 s), exit 0**; the three invariants held. This is the only spec run.
- **L20:** none (`scan-l20` over this run: 0 qualifying, 0 non-qualifying; the log has no `WEB-SQLITE-1`).

| run | browser | Playwright | C | R | N | M | unknown |
|---|---|---|---|---|---|---|---|
| M2-S5 WO-12 | (the Pi's r1223) | 1.59.1 | | 3 of 6 | | | |
| M2-S5 WO-13 (baseline) | chromium-1223 (148.0.7778.0) | 1.59.1 | 5 | 1 | 0 | 0 | 0 |
| DNS-2 WO-15 | chromium-1223 | 1.61.1 | 1 | 4 | 0 | 0 | **1** |
| **F-SWU-1** | **chromium-1228 (149.0.7827.0)** | 1.61.1 | **4** | **2** | 0 | 0 | **0** |

F-SWU-1's six switches: 1 (B2) C committed in 16 555 ms after the load; 2 (A) R, the L22 race (a user reload committed in 1 977 ms replaced the stuck self-reload, `ERR_ABORTED`); 3 (B2) C in 7 557 ms; 4 (A) C in 7 694 ms; 5 (B2) C in 7 949 ms; 6 (A) R, the L22 race (user reload in 1 239 ms). Switch 1, the one that was `unknown` under r1223 (no commit within 60 s), committed here, in 16.6 s. The WO-15 `unknown`'s timeline is in `run/h-swu-01.txt`; F-SWU-1's full text is `fswu/h-swu-01-r1228.txt`.

**Reading, for the planner (the ruling is hers):** with Playwright's expected revision the `unknown` is gone (unknown 0) and the split is C 4, R 2, closer to the WO-13 baseline (C 5, R 1) than to WO-15 (C 1, R 4, unknown 1), by one run; a single run per configuration, so run-to-run variance (R was 3 of 6 in M2-S5 WO-12) is not excluded. RU-D15's first branch ("the `unknown` and the shift go away with r1228") is what this run shows for the `unknown`.

## V-R3 (QA executor, 2026-12-01): R-3, e2e run 46481747200, head 26f634a, on `ubuntu-26.04` and `ubuntu-26.04-arm`
Evidence: `~/joplin-web-app-work/ci-evidence/46481747200/` (job logs `x64-job-142070761340.log`, `arm64-job-142070761502.log`, both `test-results-e2e-*` artifacts). **No interpretation beyond the gate's verdict.** R-3 is a pre-check and does not count toward AC4 (ADR-0012).

### The gate (`dns2-gate --mode r3`, as the plan defines)
`node tests/harness/tools/dns2-gate.ts --mode r3 --expect ubuntu-26.04,ubuntu-26.04-arm --job-log ubuntu-26.04=<x64 log> --job-log ubuntu-26.04-arm=<arm64 log> --out test-results/ci/46481747200/dns2-gate-r3.json <both artifact dirs>`: 2 s, **exit 0, run verdict GO** (`green/gate-r3.log`, `test-results/ci/46481747200/dns2-gate-r3.json`), no reasons.

| runner | verdict | qualified | podman | aardvark-dns | compose-stack samples | probe episodes | lookup server lines | failed tests | notes |
|---|---|---|---|---|---|---|---|---|---|
| ubuntu-26.04 | **GO** | yes | 5.7.0 | 1.16.0-3 | 15 775 | 0 | 0 | 0 | one flaky test listed for the planner (T4a): `tests/e2e/m2-s3/search.spec.ts:21`, M2-AC6 (a unique word found by the web UI search after a headless sync and a web sync; its NEG) |
| ubuntu-26.04-arm | **GO** | yes | 5.7.0 | 1.16.0-3 | 15 310 | 0 | 0 | 0 | none |

The flaky test is listed, not decided (T4a): Playwright retried it on x64 and it passed; it is the planner's to read.

### The usual V-E items
| item | x64 `ubuntu-26.04` | arm64 `ubuntu-26.04-arm` |
|---|---|---|
| contract (jest) | 19 suites, 111 of 111 (all of `dns2-c0` to `c5d` and `s1`) | 19 suites, 111 of 111 |
| e2e | 52 passed and 1 flaky (24.9 m), none failed | 53 passed (24.3 m) |
| L20 (`scan-l20.ts` over each artifact) | 0 qualifying, 0 non-qualifying | 0 qualifying, 0 non-qualifying |
| AC1 block | present, no fallback line, every exit 0; podman 5.7.0 (`5.7.0+ds2-3build1`), netavark 1.16.1 (`1.16.1-3.1`), aardvark-dns 1.16.0-3, event logger journald | same (arm64 builds) |
| evidence container's nameserver order | `10.89.0.1`, `10.89.1.1` | `10.89.0.1`, `10.89.1.1` |
| `search` line of that container | `dns.podman dns.podman` and the Azure internal domain | the same shape |
| podman action | `python3 --version`: **Python 3.14.4**; `Successfully installed podman-compose-1.3.0 python-dotenv-1.2.4 pyyaml-6.0.3` (the hash-pinned wheels installed under 26.04's Python); `podman-compose version 1.3.0` | the same |
| `dns-timeline` step and `dns-timeline.json` | present, 9 450 bytes (E2: 42 937) | present, 9 481 bytes (E2: 29 138); no 1 MiB RECORD |
| the tool at this head over each artifact | equals the artifact JSON (n, m, c, precondition, `h2`, stacks, controls) | equals |
| `aardvark-journal` | one `netavark[...]: timeout met: exiting after 30 secs of inactivity` line, no permission error, exit 0 (on 4.9.3 it was `-- No entries --`) | the same line |
| upload gate | 18:57:39.1 to 18:57:41.8 = **2.7 s** (E2 x64: 1.5 s) | 18:57:37.7 to 18:57:39.2 = **1.6 s** (E2 arm64: 1.5 s); nowhere near +2 min |

### Compose stacks per runner (7 per runner, probe and events file in each; the timeline tool)
Both runners: `n = 0`, `m = 0`; x64 `c = 0.2697`, arm64 `c = 0.2701`; 0 Caddy lookup lines; 0 probe gaps, 0 unparsed event lines, a complete events tail in every stack; 4 controls each (`dns2-c1` and the two `dns2-c2` probes, left out of n).

| stack | x64 samples | x64 ep | x64 order = web's | arm64 samples | arm64 ep | arm64 order = web's |
|---|---|---|---|---|---|---|
| contract/dns-2/stack-probe | 100 | 0 | true | 100 | 0 | true |
| contract/m1-s6/ac18-up | 170 | 0 | false | 190 | 0 | false |
| contract/m1-s6/ac20 | 380 | 0 | false | 380 | 0 | true |
| contract/m1-s6a/c1 | 360 | 0 | false | 350 | 0 | true |
| contract/m1-s7/c1r1 | 570 | 0 | true | 630 | 0 | false |
| e2e/stack | 13 975 | 0 | false | 13 455 | 0 | true |
| nst-guardpos | 220 | 0 | true | 205 | 0 | false |

## Planner rulings RU-D18 to RU-D20 on R-3 and F-SWU-1, and the state before the lead's review (2026-12-01)
Read myself:
- `## V-R3` (`b1ed4f7`) and `## F-SWU-1` (`9b98d8b`);
- the gate's verdict as recorded;
- the flaky test's `error-context.md` in `~/joplin-web-app-work/ci-evidence/46481747200/test-results-e2e-ubuntu-26.04/…/m2-s3-search-…/`;
- `tests/e2e/support/chromium.ts:50-69`.

### RU-D18. R-3 (e2e run 46481747200, head `26f634a`): **GO**
- **Every ADR-0012 condition holds on both runners, and the gate, not a reader, says GO:**
  - podman 5.7.0 and aardvark-dns 1.16.0-3;
  - 0 `lookup server` lines;
  - **0 probe episodes over 15 775 (x64) and 15 310 (arm64) compose-stack samples.** At E1/E2's rates that would have been about 14 and 26 episodes;
  - contract 111/111 on both;
  - the podman action installed under Python 3.14.4;
  - L20 0.
- **The x64 flaky test, `tests/e2e/m2-s3/search.spec.ts:21` (M2-AC6), and T4a.**
  - T4a was written for the WEB-SQLITE-1 tie, and under it a flake outside the tie is a FAIL that comes to the planner. Here it is a **FAIL-class finding, and it is not DNS-2's**:
    - the run has 0 `lookup server` lines, 0 probe episodes and no L20 line, so neither the class DNS-2 removes nor L20 explains it;
    - the failed attempt timed out after 180 s waiting for the search to list the note (`error-context.md`). That is the same symptom as RU-26's arm64 occurrence in M2-S5 proof run 46052023688, which ran on Playwright 1.59.1 and the old runner. So it predates both DNS-2 changes.
  - **Under strategy §6 it is now a bug**: flaky twice within a week, on both runners.
  - **Bug SEARCH-1 (routed to M2-S3's QA, then the SE if the cause is in the product):** find the root cause from both traces (`46052023688` arm64, `46481747200` x64; `trace.zip` in each test's output dir). The open question from RU-26 is whether the query was typed before the field was ready, or whether upstream's search index lagged after the sync.
  - It does not block DNS-2: DNS-2 neither touches the search spec nor caused the flake. **It is never retried or tied for green.**
- **R-3 does not count toward AC4** (ADR-0012).

### RU-D19. F-SWU-1: the Pi moves to Playwright's own Chromium revision
- **RU-D15's first branch applies.** With r1228, the revision 1.61.1 expects, the `unknown` is gone, and the split (C 4, R 2) is back near the baseline (C 5, R 1). That is one run per configuration, so variance is not excluded, but the decision RU-D15 tied to this result is made.
  - An older browser under a newer driver (the S4 fallback) is **not sign-off evidence for the service-worker and characterisation specs** (M2-S5's specs, `H-SWU-01`).
- **What changes:**
  - **No harness logic.** `chromium.ts` already prefers Playwright's own revision when it is installed (line 58), and r1228 is installed (the user approved the download on 2026-11-30). So every Pi run from now on uses r1228 automatically.
  - **The rule, QA (WO-16):**
    - after any Playwright bump, the Pi gets Playwright's own revision, as a browser download only (`playwright install chromium`, never `--with-deps`), each time with the user's approval;
    - a local run that falls back to another revision says so in its record;
    - such a run is not sign-off evidence for the service-worker or characterisation specs.

    WO-16 writes this into `docs/testing/strategy.md` §7 and the `chromium.ts` header comment (comment only), and adds the fallback note to the e2e `globalSetup` console output if it is not printed today.
  - **For the architect, not blocking:** ADR-0007's "Where things run" and ADR-0012 §1 describe the S4 fallback as the local rule. A one-line note that the Pi now follows Playwright's revision after a bump is the architect's to add, through the orchestrator.
- **The WO-14 full Pi E2E run (53 passed, r1223) stands** as DNS-2's regression evidence. DNS-2's own AC tests use no browser, and CI arm64 ran the full suite on 1.61.1 with its own revision in R-3. No new full Pi run is ordered.

### RU-D20. DNS-2's state before the lead's review, and the AC4 plan
| AC | Status | Evidence |
|---|---|---|
| DNS2-AC1 | **PASS** | static `dns2-a1-*`; values in V-E1, V-E2 and V-R3 (now 5.7.0 / 1.16.0-3) |
| DNS2-AC2 | **PASS** | the probe, events log and join (u01 to u22, u02b), the contract NEGs `dns2-c1…c3` on the Pi and both runners, CI E1 and E2, and "The AC2 finding" |
| DNS2-AC3 | **decided** (ADR-0012, accepted by the user on 2026-11-29); the lead checks it | ADR-0012, ADR-0007 A5, L23, M5-AC15 |
| DNS2-AC4 | **PENDING-CI, after the merge** (U2) | see below; the R-3 pre-check is GO *(Superseded 2026-12-14, M2 close-out: x64 PASS, see §"AC4 verdict and DNS-2 sign-off" (R-3 GO earlier; AC4 PASS).)* |
| DNS2-AC5 | **PASS** | `tests/contract/dns-1` 13 of 13 (the 15 s bound unchanged) and `dns2-c5a…d` green on the Pi (WO-13, WO-14) and on both 26.04 runners (R-3: contract 111/111); the guards `dns2-g1…g3`; the NEG `dns2-gate-neg` (NO-GO on all four E1/E2 runner-runs) |

- **The story rule held throughout:** every `lookup server` line of every run is listed with its duration. None was excused, tied or retried.
- **`tests/**` authorship:** every commit touching `tests/**` on this branch is `Agent: qa-specialist`. No SE work was needed (ADR-0012: no product change). The ci-cd commits touch only `.github/**` and `docs/worklog/DNS-2.md`.
- **AC4, as the user decided (U2) and ADR-0012 states it:**
  - **Runs:** the merge push run on `main` (M1), then the **next two** e2e runs on `main` (M2, M3), whatever their trigger: push or the nightly `17 3 * * *`. They are consecutive, with no run skipped or chosen.
  - **Per run:** ci-cd downloads the artifacts and both job logs (CC-4). The QA executor runs `node tests/harness/tools/dns2-gate.ts --mode ac4 --expect ubuntu-26.04,ubuntu-26.04-arm --job-log … <artifact dirs>` and records the output under `## Results (AC4, M<n>, run <id>)`.
  - **The verdict per run** is the gate's: qualification (podman 5.x and aardvark-dns ≥ 1.14 on both runners) plus the DNS2-AC4 scan rule (0 lookup lines of any duration, 0 `dial tcp` lines outside M1-AC20, exactly one `device-dev1-neg.log`).
    - **A run that does not qualify** goes to the planner; it is neither skipped nor counted.
    - **Any `lookup server` line reopens DNS-2** (U2).
    - **Probe episodes** are recorded and routed to the architect, and do not change the verdict (ADR-0012).
    - **Test failures** follow the normal flake policy and are routed to their stories.
  - **AC4 PASSES** when M1, M2 and M3 are all GO. The planner then writes the final sign-off.

### The next dispatches
1. **QA executor: WO-16**, small: the RU-D19 rule in the strategy, the `chromium.ts` comment, and the fallback note. Then stop.
2. **Lead engineer: review `DNS-2-r1`** of the whole branch `main..HEAD`: the harness (probe, events, timeline, gate, F-STALL), the CI steps, the Playwright pin, the runner move, this plan's rulings, and ADR-0012 against AC3.
3. **Orchestrator:** on APPROVE, merge with `--no-ff` and push `main` (standing approval). That push run is AC4's **M1**.
4. **For each of M1, M2 and M3:** ci-cd CC-4, then QA executor V-AC4 (`--mode ac4`). After M3, the planner gives the AC4 verdict and the final sign-off, or reopens DNS-2.
5. **Routed separately, not blocking DNS-2:**
   - SEARCH-1 (M2-S3's QA);
   - F-AL-1 (ci-cd, when the actionlint pin moves);
   - F-GATE-1 (QA);
   - the architect's one-line ADR-0007 note (RU-D19);
   - U22 (Caddy upstream candidate);
   - M5-AC15 (deploy guide, L23).

## WO-16 (RU-D19, 2026-12-01, Pi arm64): the Pi follows Playwright's Chromium revision
No RED: the work adds no decision logic (a rule in the strategy, a header comment, one console line that prints `ChromiumChoice.note`).
- `74343c4` `docs(testing)`: `docs/testing/strategy.md` §7 states the rule (after a Playwright bump the Pi installs Playwright's own revision, a browser download only, never `--with-deps`, with the user's approval each time; a run on a fallback revision says so; such a run is not sign-off evidence for the service-worker or characterisation specs, with the r1223 and r1228 H-SWU-01 numbers as the reason); `tests/e2e/support/chromium.ts` header comment only (no logic change).
- `860c93c` `test(harness)`: `tests/e2e/support/globalSetup.ts` prints once `[notestead] Chromium: <note>; Playwright expects r<rev>`. Shown by a local run (`tests/e2e/harness/opfs-files.spec.ts`, 4 passed, 104 s, `test-results/verify/dns-2/wo16/globalsetup.log`): `[notestead] Chromium: Playwright's chromium-1228; Playwright expects r1228`.
- Checks: `corepack yarn jest tests/unit/harness tests/integration/harness` 387 tests pass (31 s); `corepack yarn lint` clean (87 s); logs in `wo16/`.

## Disputes
(none yet)

## RED (DNS-2, 2026-11-28, Pi arm64)
Logs: `test-results/verify/dns-2/red/`. Commits 773303b (WO-1), 82df0b4 (WO-2), 4927b26 (WO-3).
- `acceptance.log` (5 s): fail `dns2-a1-01` ("job test needs exactly one step with id: runner-dns-evidence, found 0"), `dns2-a2-01`, `dns2-a2-02`, `dns2-a2-03` (step-count for `dns-timeline` and `aardvark-journal`); pass `dns2-a1-02`, `dns2-a1-n01..n07`, the committed-fixture check and the wiring positive control and NEGs (14 pass, 4 fail).
- `unit.log` (7 s): both suites fail at the import, nothing else: `Cannot find module '../../support/dnsTimeline.ts'` and `'../../stack/podmanEvents.ts'`.
- `contract.log` (12 s, exit 1, no leftovers): `dns-watch.test.ts` fails at `Cannot find module '../../stack/podmanEvents.ts'`; `stack-probe.test.ts` fails at `Cannot find module '../../support/dnsTimeline.ts'` (the import of a new module, WO-3's named alternative RED; the harness itself ran: the web image built in 29 s, no stack started).

## Findings (executor)
Pre-flight (WO-0), logs in `test-results/verify/dns-2/pre/`: podman 5.4.2, netavark 1.14.0, aardvark-dns 1.14.0, event logger `journald`, node v24.17.0; 5.8 GB RAM available, 162 GB free. None of the three kept stack-test tags existed; only the web image was built (29 s, from artifact `web-bundle-v3.7.21`). Caddy built with **go1.26.8**; probe base `docker.io/library/golang:1.26-alpine`, multi-arch **index digest `sha256:ecb67f987aa1a57794c91d19ade7ae0209f2f0f5496aaef9e6ae85ddf92d02ab`** (amd64 and arm64 listed; resolved by a registry HEAD, the local `.Digest` shows only the arm64 manifest). Real 5.4.2 events: `pre/events-5.4.2.jsonl` (a network `connect` event has `network` and the container ID, no name, `Attributes: null`; `podman events --filter network=` is invalid in 5.4.2, `--filter type=network` works).

**HARD STOP at WO-6 step 6 (`contract-dns2.log`, run 2 of the code in the working tree; run 1 is `contract-dns2-first.log`).** c0, c1, c2 (up to the last assertion), c3 pass; c4 and s1 needed the two fixes below; two results need a planner ruling:
1. **dns2-c2, nearest event.** The probe's first lookups start at the process start; podman's `start` event for the container is stamped ~18 ms later (probe header `started` 1795867327776, first sample 1795867327777, `start` event 1795867327794; `test-results/contract/dns-2/dns2-c2/`). So "the latest event at or before the episode's start" (D6) is the previous, unrelated container's `start` (`resolvprobe`), not the probe's own start. The assertion "nearest event before is the probe container's own start" fails. The same bias applies to every episode that begins at a container's first tick (the stall of a fresh `web`). Needs a D6 rule (a tolerance after the start, or a different anchor); I changed nothing.
2. **dns2-s1, nameserver order.** In the same stack the `dns-watch` header lists `["10.89.1.1","10.89.2.1"]` while `podman exec web cat /etc/resolv.conf` lists the same two in the other order (`front` and `back` in both), so the probe's `resolv,q=ip` series does not use web's nameserver order. Podman does not give two containers on the same networks one order. The assertion compares the lists with order, so it fails; whether to compare as sets, or to mount web's resolv.conf order into the probe, is the planner's call. (The `search` list also shows `dns.podman` twice.)

Two changes in the working tree, uncommitted, that are deviations from the work orders and need the planner's word:
- **Healthcheck.** The compose `healthcheck: test: ["CMD","/dns-watch","-health"]` cannot work: podman-compose 1.3.0 rewrites every healthcheck to `/bin/sh -c …` (first s1 run: `healthcheck: CMD-SHELL /bin/sh -c /dns-watch' '-health`, unhealthy), and the scratch image has no shell. The exec-form `HEALTHCHECK` is now in the probe's Containerfile (built with `--format docker`), the compose service has none, and `ac18-stack.test.ts` expects exactly that for `dns-watch`. With it the service reached `healthy` in the second run.
- **c4 wait.** The journald event logger delivers events late (the stop right after `podman run -d` lost the `init`/`start` of the last container). `EventLog` has a non-destructive `read()` and c4 waits (`waitFor`) for the unlabelled start before `stop()`. Assertions unchanged.
Other deviations already committed: u12/u13 fixtures of 0ab522d (an ok sample between stalls; assertions unchanged); the events logger starts in `upCore`, not `newStack` (unit tests call `newStack` with a fake logs dir); `StackImages` gained `dnsWatch` and three test literals were updated; `ac18-stack` lists four services; a contract probe is named `nst-<suite>-dnswatch-<role>-<run>` for the tool's file pattern; the timeline report includes the Caddy line's method and path without query (as in R0).
Not done (stopped): the contract-dns1 / contract-stack / e2e / timeline-pi / lint / upload-gate runs, the strategy entry (WO-7), the GREEN record (WO-8).

## RED (RU-D1, RU-D2, RU-D3b; 2026-11-28/29, Pi arm64)
- `red/unit-rud1.log` (5 s, commit before "GREEN, RU-D1"): `u09b` (two tests), `u10b`, the changed `u10` and `u12` numbers, and the new `u12` input (events 0 to 500 ms after the starts) fail against the strict join (6 failed, 41 passed). `dns2-c2` gained the signed-gap assertion (`-500 <= gapMs <= 3000`, the probe's own start by name).
- `red/unit-rud2.log` (36 s): `u17` (two tests) and `u18` (the marker) fail: no `resolvOrderMatchesWeb`, no `webFirstNameserver`, no `eventsTail` (3 failed, 48 passed). The `dns2-s1` assertions (set equality, search and options, `web-resolv.conf`, the probe's `died`/`remove` and no tail marker, the tool's two fields) are in `stack-probe.test.ts`.

## GREEN (DNS-2, 2026-11-29, Pi arm64, podman 5.4.2)
Logs in `test-results/verify/dns-2/green/`. Environment: `LANG=C.UTF-8`, `NOTESTEAD_KEEP_IMAGE=1`, `NOTESTEAD_WEB_ARTIFACT=web-bundle-v3.7.21`. One heavy job at a time; no `byparr` object touched. After every run `podman ps -a --filter label=io.github.thescriptingguy.notestead.test` was empty.

| Run | Command | Duration | Exit | Result | Log |
|---|---|---|---|---|---|
| unit and integration | `corepack yarn jest tests/unit/harness tests/integration/harness` | 35 s | 0 | 44 suites, 349 tests | `unit.log` |
| acceptance | `node --test --test-concurrency=1 --test-reporter=spec 'tests/acceptance/dns-2/*.test.mts' 'tests/acceptance/m1-s8/*.test.mts'` | 101 s | 1 | 65 pass; 4 fail, the expected REDs `dns2-a1-01`, `dns2-a2-01..03` (CC-1 and CC-2 are ci-cd's) | `acceptance.log` |
| contract dns-2 | `corepack yarn jest -c jest.contract.config.js tests/contract/dns-2` | 102 s | 0 | c0, c1, c2, c3, c4, s1: 6 of 6 | `contract-dns2.log` (earlier runs: `-run2` 1 failure, c4/c2 and the nameserver order before the rulings; `-run3` 1 failure, a stale log of an earlier run in s1's dir, fixed by emptying it first) |
| contract dns-1 (AC5 baseline, unchanged) | `... tests/contract/dns-1` | 294 s | 0 | 13 of 13 | `contract-dns1.log` |
| contract stack | `... tests/contract/m1-s6 tests/contract/m1-s6a tests/contract/m1-s7` | 1540 s | 0 | 8 suites, 45 tests | `contract-stack.log` |
| e2e walking skeleton | `corepack yarn playwright test tests/e2e/m1-s7/walking-skeleton.spec.ts`, then `scan-l20.ts` | 552 s | 0 | 2 passed (9.1 m); L20 qualifying 17 over the whole local `test-results` (old stale dirs, not this run) | `e2e-ws.log` |
| timeline (Pi control) | `node tests/harness/tools/dns-timeline.ts test-results/contract test-results/e2e/stack --out .../dns-timeline-pi.json` | 0 s | 0 | below | `timeline-pi.log`, `dns-timeline-pi.json` |
| lint | `corepack yarn lint` | 86 s | 0 | clean | `lint.log` |
| upload gate | `node tests/harness/upload-gate.ts --root test-results --summary .../gate.json` | about 30 min | 0 | OK, 1 file redacted, 2 old raw trace dirs removed; `find test-results -name '*.raw*'` is empty | `gate.log`, `gate.json` |

The `e2e` run used the kept images `notestead-web:stack-test`, `notestead-dns-watch:stack-test` and the headless and device images the contract run had built from the same tree (`:m1-s5-test`).

**The Pi timeline (D7 control, podman 5.4.2 and aardvark-dns 1.14.0).** The six real compose stacks (`contract/dns-2/stack-probe`, `contract/m1-s6/ac18-up`, `contract/m1-s6/ac20`, `contract/m1-s6a/c1`, `contract/m1-s7/c1r1`, `e2e`): 10 795 samples, **0 episodes, 0 probe gaps, `eventsTail: complete` in all, 0 Caddy lookup lines, so `n = 0`**. Chance coverage `c` is 0.07 to 0.29 per stack. `resolvOrderMatchesWeb` is `true` for two stacks and `false` for four, so podman's nameserver order differs between `web` and the probe in most stacks (RU-D2's fact). The tool's whole-tree report (`dns-timeline-pi.json`) also lists the contract NEG probes (`dns2-c1`, `dns2-c2` first and only, four runs each), which carry the planted stall on purpose: they give `n = 4, m = 0` for runner `local` and a refuted verdict; that is the planted fault, not a Pi stall, and the E1 and E2 evidence must be read per stack, never over the contract probes.

**Pre-flight values** (`pre/`): podman 5.4.2, netavark 1.14.0, aardvark-dns 1.14.0, event logger journald, node v24.17.0; Caddy built with go1.26.8; probe base `docker.io/library/golang:1.26-alpine@sha256:ecb67f987aa1a57794c91d19ade7ae0209f2f0f5496aaef9e6ae85ddf92d02ab` (index; amd64 and arm64 listed); the three kept stack tags did not exist at the start, the web image was built from the artifact in 29 s.

**Commits (executor), in order.** `773303b` WO-1, `82df0b4` WO-2, `4927b26` WO-3, `0ab522d` u12/u13 inputs, `496abf1` WO-5, `f226156` and `5b88f6a` WO-6, `cd6b4ac` (RU-D3a), `5dbade9` (RU-D3b), the RU-D1 RED and GREEN, the RU-D2 RED and GREEN `3cd9f35`, the s1 results-dir fix, and `8db44e7` WO-7.

**Executor notes beyond the rulings.**
- `downStack` is now async (the tail wait uses `waitFor`; the lint rule forbids a sync sleep). Its callers (`globalSetup`, `cli.ts`, `ac19-guard`, `stack-probe`) await it. The events logger is stopped after the compose `down` and before the label sweep.
- The upload gate takes about 30 minutes over the whole local `test-results` (3 200 files of old stories' evidence, CPU-bound in the redaction); on a CI tree it is small. Not a defect of this story; recorded for the planner.
- WO-L2's F-STALL and the AC1/AC2 CI steps are not started.

## WO-9 (RU-D6, 2026-11-29, Pi arm64): the report keeps contract probes out of D7
- **RED** (`red/unit-wo9.log`, 5 s): `u19` (two tests) and `u20` fail, 3 failed and 51 passed (no `kind`, no `controls`).
- **GREEN** (`green/unit-wo9.log`, 35 s, exit 0): `corepack yarn jest tests/unit/harness tests/integration/harness`, 44 suites, 352 tests. `corepack yarn lint`: 85 s, exit 0 (`green/lint-wo9.log`). One test-data fix between them: the planted log has three stall windows, so the control's count is 3, not 1 (assertions on the classification unchanged).
- `buildReport` classifies a stack by the probe-log name (`StackInput.probeFile`, set by the tool): `_dns-watch_1.log` or no name is `compose`, `nst-*-dnswatch-*.log` is `contract-probe`. The runner's `stacks`, `n`, `m`, `c`, verdict, `precondition` and `h2` come from compose stacks only; the probes are under `controls` as `{stack, kind, episodes}`.
- **The tool over the Pi tree** (`green/timeline-pi-wo9.log`, `dns-timeline-pi-wo9.json`): runner `local` has `n = 0`, `m = 0`, `c = 0.091`, verdict `not-established` (`n-below-3`), 6 compose stacks, and 12 controls (`dns2-c1` 0 episodes, `dns2-c2` 8 planted episodes). The earlier misleading `n = 4, refuted` is gone.
- RU-D5 reporting fields are already in the report (`resolvOrderMatchesWeb` and `webFirstNameserver` per Caddy line, from `3cd9f35`); WO-9 names no further field.

## AC4 verdict and DNS-2 sign-off (QA planner, 2026-12-05)
**AC4: PASS.** `dns2-gate --mode ac4` is **GO on both runners** in the merge run and the next two e2e runs on `main`, all on `ubuntu-26.04`/`-arm` with podman 5.7.0 and aardvark-dns 1.16.0-3 (qualified):

| Gate | Run | x64 samples / episodes / lookup lines / failed tests | arm64 | Evidence |
|---|---|---|---|---|
| M1 (merge) | 46543383254 | 15 660 / 0 / 0 / 0 | 14 120 / 0 / 0 / 0 | `~/joplin-web-app-work/ci-evidence/46543383254/gate-ac4.json` |
| M2 | 46747074555 | 15 585 / 0 / 0 / 0 | 14 215 / 0 / 0 / 0 | `…/46747074555/gate-ac4.json` |
| M3 | 47020085200 | 12 720 / 0 / 0 / 0 | 14 915 / 0 / 0 / 0 (one flaky test listed, M2-AC15-01, not DNS) | `…/47020085200/gate-ac4.json` |

The run list and its consecutiveness on `main` are the orchestrator's; the M2-S7 branch proof run 47067901271 (also GO) does not count.

**The lead's minor finding ("the gate must show web logs were read"), checked by hand** on all six runner artifacts: each holds 17 or 18 web container logs of the E2E stack under `test-results/e2e/` (about 6 500 lines per runner in all web logs), with **0** `lookup server` lines and **0** `dial tcp` lines. The `lookup server` lines that do exist in each artifact are all under `test-results/contract/` and come from the tests that break name resolution on purpose (DNS-1 `proxy-dns` c1neg, c2neg, c3d; DNS-2 `silence` c5b to c5d; the M1-AC20 fails-on-purpose self-test): the NEGs, outside AC4's scope. The tool fix (the gate itself requiring a non-zero count of read web logs) stays a follow-up in STATUS.

**DNS-2 sign-off: SIGNED OFF** (AC1, AC2, AC5 PASS earlier; AC3 the user-approved ADR-0012; AC4 PASS above). Any later `lookup server` line in an E2E web log on `main` reopens it, per U2.
