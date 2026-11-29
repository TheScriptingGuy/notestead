# ADR-0012: Name-resolution stalls on podman 4.x (aardvark-dns 1.4.0): move the container CI jobs to Ubuntu 26.04 runners, keep the proxy's bounds, state the affected versions as a known limitation

## Status
**Accepted** by the user on 2026-11-29, as recommended on both questions of O7 (ARCHITECTURE §14.3): (1) the e2e `test` job moves to `ubuntu-26.04` and `ubuntu-26.04-arm`, with `@playwright/test` 1.59.1 → 1.61.1, and the proxy gets no retry; (2) known limitation L23 is accepted, and the 15 s bound stays. Proposed by the architect on 2026-11-29 as the DNS2-AC3 decision record (`docs/backlog/M2.md` §DNS-2; `docs/test-plans/DNS-2.md`, "The AC2 finding" and its hand-off). With it, the user accepted:
- ADR-0007 amendment A5 (the CI runners; it updates gate-1 decision Q5);
- L23, now in ARCHITECTURE §9;
- M5-AC15 (the deploy guide states L23).

**DNS1-AC3's 15 s cap does not change.** No ADR-0002 amendment is needed: the `web` proxy keeps `dial_timeout 10s` and gets no retries (ADR-0002 rule set and `deploy/web/Caddyfile` unchanged).

## Context
**What AC2 established** (the finding, pooled over e2e runs E1 `46245643358` and E2 `46267123357`, both runners on podman `4.9.3+ds1-1ubuntu0.2`, netavark `1.4.0-4` and aardvark-dns `1.4.0-5`):
- **H1 (a stall follows a container start) is not established on x64** (n 4, m 3, c 0.251, tail 0.052) **and refuted on arm64** (n 4, m 2, c 0.265, tail 0.287). So no trigger is known that the harness or a user could avoid.
- **The silences are per nameserver and, at least partly, per client container (H2, plus an H3 element).** 26 of 30 (x64) and 50 of 54 (arm64) probe episodes cover one nameserver only. Of the 35 Caddy 10 s failures, 25 are `first-only` and 4 are `none`: in at least 29 of 35, a nameserver that answered the probe did not answer `web` at the same time.
- **The silences are long.** I read the episode durations from the pooled reports (`test-results/ci/pooled-e1-e2/dns-timeline-<runner>.json`, local and not committed). A probe sample has a 5 s timeout, so an episode of D seconds means the queries were lost over about D − 5 s; a 5.0 s episode is a single lost query.

  | runner | episodes | median | p90 | max | ≤ 15 s | all-nameserver episodes |
  |---|---|---|---|---|---|---|
  | x64 | 30 | 25.0 s | 55.0 s | 80.5 s | 11 | 55.0, 80.5, 50.0, 44.0 s |
  | arm64 | 54 | 15.0 s | 37.5 s | 61.5 s | 29 | 5.5, 61.5, 37.5, 5.0 s |

- **The Pi shows none.** On podman 5.4.2 with netavark and aardvark-dns 1.14.0 there were 0 episodes in 10 795 samples across 6 compose stacks (WO-8). At the runners' pooled per-sample rates (x64: 30 episodes in 32 887 samples; arm64: 54 in 31 584), the Pi would have expected about 10 and 18 episodes, so a zero by chance has a probability of about 6·10⁻⁵ and 10⁻⁸. This is an approximation, because the workloads differ. **The environment matters.** What the evidence cannot separate is the podman/netavark/aardvark generation from the runner's kernel and virtualisation.
- **Upstream lineage, as a hypothesis only.** aardvark-dns's release notes list, after 1.4.0: v1.11.0 "On SIGHUP, stop AV threads no longer needed and reload in memory those that are" (before it, every network change reloaded every listener); v1.12.0 TCP support and better error handling; v1.13.0 "limit to 3 resolvers and use better timeout for them" ([RELEASE_NOTES.md](https://github.com/containers/aardvark-dns/blob/main/RELEASE_NOTES.md)). None of them names our symptom, and AC2 did not test any of them.

**Who runs the affected versions** (distribution archives, 2026-11-29):

| Distribution | podman | aardvark-dns | Status |
|---|---|---|---|
| Ubuntu 24.04 (noble), and the `ubuntu-24.04`/`-arm` runner images | 4.9.3 | 1.4.0-5 | measured: affected (E1, E2) |
| Debian 12 (bookworm), and Raspberry Pi OS based on it | 4.3.1 | 1.4.0-3 | same aardvark-dns version line; **not tested by us** |
| Debian 13 (trixie), the dev Pi | 5.4.2 | 1.14.0-3 | measured: no stalls (WO-8) |
| Ubuntu 26.04 (resolute), and the `ubuntu-26.04`/`-arm` runner images (image 20261122) | 5.7.0 | 1.16.0-3, 1.17.1-3 in `resolute-updates` (netavark 1.16.1) | **not measured yet** (R-3 below) |

**The runner images available now.** The `ubuntu-26.04` and `ubuntu-26.04-arm` labels are generally available since 2026-09-17 ([GitHub changelog](https://github.blog/changelog/2026-09-17-ubuntu-26-generally-available-and-latest-migration)), and `ubuntu-latest` moved to 26.04 in Oct–Nov 2026. The 26.04 image lists Podman 5.7.0 ([Ubuntu2604-Readme.md](https://github.com/actions/runner-images/blob/main/images/ubuntu/Ubuntu2604-Readme.md)); the 24.04 image lists Podman 4.9.3.

**Only one CI job runs containers.** `e2e.yml` job `test` (matrix `ubuntu-24.04`, `ubuntu-24.04-arm`) is the only job that starts podman stacks or installs Playwright. `ci.yml` and `web-bundle.yml` start no containers (grep of `.github/`, 2026-11-29).

**Playwright and Ubuntu 26.04.** Playwright supports Ubuntu 26.04 from **1.61** ("Playwright now supports Ubuntu 26.04", `docs/src/release-notes-js.md`, Version 1.61). Earlier versions fail to install their browsers there ([microsoft/playwright#40117](https://github.com/microsoft/playwright/issues/40117)). The repo pins `@playwright/test` 1.59.1. The newest 1.61 patch is 1.61.1 (npm, 2026-06-23).

**What the proxy does during a silence today** (Caddy 2.11.6, `deploy/web/Caddyfile`). Go's resolver asks `web`'s first nameserver and waits 5 s, then asks the second. Caddy cuts the dial at 10 s (`dial_timeout 10s`, DNS-1). No request is sent to the server before the lookup succeeds, so a failed lookup never applies a POST.

## Decision
1. **CI: the `e2e.yml` `test` job runs on `ubuntu-26.04` and `ubuntu-26.04-arm`** (the matrix values only). The runner then uses the distribution's own podman 5.7.0, netavark 1.16.1 and aardvark-dns 1.16 or 1.17. That is the same generation as the Pi, and nothing is installed from outside the Ubuntu archive. `web-bundle.yml`, `ci.yml` and the `bundle` job stay on `ubuntu-24.04`: they start no containers, and the bundle's build environment is not touched (ADR-0001).
   - **Required with it: `@playwright/test` 1.59.1 → 1.61.1** (with `eslint-plugin-playwright` if its peer range requires it), in the same change. 1.61.1 is the oldest Playwright line that installs on 26.04, at its latest patch, so it moves the browser revision the least. CI installs that version's Chromium as ADR-0007 A4 says.
   - **Locally (Pi), the S4 rule is unchanged.** The installed Chromium is used through `executablePath` when the revision differs, so the Pi needs no new browser and no system package. If the new Playwright cannot drive the installed revision, the implementer stops and reports to the orchestrator (a new browser in `~/.cache/ms-playwright` is acceptable; OS packages are a system change and need the user).
2. **Browser path (browser → `web` → `server`): no change.** No `lb_try_duration`, `lb_try_interval` or `lb_retries`, and no `dns_opt`. `dial_timeout` stays 10 s.
3. **Headless path (headless → `web:8089` → `server`): no change.** The supervisor's 30 s retry (`packages/headless/src/stopTheWorldStrategy.ts:76`) stays. A faster first retry (DNS-1 worklog follow-up d) is not part of DNS-2, because it removes no lookup line. It stays available as a separate UX story if the user wants it.
4. **The dead-server bound in force stays DNS1-AC3's: 502 or 504 within 15 s.** The proxy actually ends a lookup that gets no answer at about 10 s.
5. **The affected versions become known limitation L23** (text below), now in ARCHITECTURE §9. The deploy guide states it (M5-AC15).
6. **The probe stays.** `dns-watch`, the events log, the timeline step and the AC1 evidence step stay in every compose stack and every e2e run. They are the detection if a later runner image or podman release brings the stalls back.

### What QA tests (for WO-L1 and WO-L2)
**The bound in force:** DNS1-AC3, a 502 or 504 within **15 s**, with no hang and no 200. With `dial_timeout 10s` the observed failure is at **10 s ± 0.5 s**.

**Expected behaviour of the unchanged proxy.** N1 and N2 are `web`'s nameservers in its own `resolv.conf` order. "Silent" means silent for `web`'s queries. F-STALL, with one nameserver mounted, behaves like N1 = N2, because Go makes its second attempt at about 5 s.

| Condition at the first proxied request of a fresh `web` | Expected result |
|---|---|
| no silence | the server's answer (200) |
| N1 silent for any time, N2 answering | 200 within 9 s (about 5 s), no proxy error line (DNS1-AC1) |
| both silent for S < 5 s from the request, so the query at about 5 s is answered | 200 within 9 s (about 5 s) |
| both silent for 5 s ≤ S ≤ 15 s, **shorter than the bound** (QA's 12 s case) | **502 at 10 s ± 0.5 s.** `web` logs `lookup server … i/o timeout`, and the server receives nothing (a POST is applied 0 times, checked on the server) |
| both silent for S > 15 s, **longer than the bound** | the same 502 at 10 s ± 0.5 s; never a hang, never a 200 after the bound |
| name does not exist, connection refused, address with no host | 502 or 504 within 15 s (DNS1-AC3, unchanged) |

- **The bound is a ceiling on how long a failure takes. It is not a window the request survives.** This decision does not make the proxy ride out silences longer than about 5 s. It removes them from CI by removing the affected aardvark-dns, and it states them for users who run it.
- **The "per client" fixture variant** (the sink silent only for the client under test) has the same expectations.
- **AC5's negative control changes.** The provisional `dns2-c5` NEG ("the same stall against the image without the mitigation gives the 502 at about 10 s") has no counterpart, because the image does not change. The NEG for this decision is the evidence on the old runner image (E1, E2) against the R-3 gate below. QA may add static guards: the Caddyfile keeps `dial_timeout 10s` and has no `lb_try_*`/`lb_retries`, and the `test` matrix is exactly `[ubuntu-26.04, ubuntu-26.04-arm]`. Each guard gets a NEG fixture.

### Does the runner environment change, and which runs count
- **Yes, it changes:** the `test` job moves from Ubuntu 24.04 / podman 4.9.3 to Ubuntu 26.04 / podman 5.7.0.
- **E1, E2 and every earlier run are the "before" evidence.** They never count toward AC4.
- **R-3** is the branch push that contains this change: the matrix, the Playwright bump and QA's AC5 tests. It is a pre-check and does not count toward AC4. Its **GO** needs all of these on **both** runners:
  - the AC1 evidence block shows podman 5.x and aardvark-dns ≥ 1.14;
  - **0** `lookup server` lines;
  - **0 probe episodes of any scope** over at least 10 000 compose-stack samples. At the old rates a run that size would show about 9 (x64) and 17 (arm64) episodes, so P(0 | nothing changed) ≤ 10⁻⁴;
  - contract and E2E green as usual.

  **Any episode or lookup line is a NO-GO for this decision.** It comes back to the architect. It is never tuned around, and the product mitigations rejected below are re-weighed against it.
- **AC4 (the user's rule, unchanged):** the merge run plus the next two e2e runs on `main`, all on the 26.04 runners. **Any `lookup server` line in any of them reopens DNS-2.**
  - A run qualifies only if its AC1 block shows podman 5.x and aardvark-dns ≥ 1.14 on both runners. A run that doesn't qualify goes to the planner; it is not skipped silently.
  - Probe episodes in AC4 runs are recorded, and any episode is routed to the architect. They do not change AC4's verdict, which the user defined on lookup lines.

### Known limitation L23 (accepted 2026-11-29; the text in ARCHITECTURE §9)
> **L23. On podman 4.x hosts (aardvark-dns 1.4.0: Ubuntu 24.04's and Debian 12's distribution podman, and Raspberry Pi OS based on Debian 12), a request through the web proxy sometimes fails with a 502 after 10 s.** On those versions, podman's DNS service sometimes stops answering one container for 5 to 75 s, which we measured on Ubuntu 24.04 (DNS-2). It affects every container name that a container resolves: the web proxy's `JOPLIN_SERVER_URL` when it names a container, the headless service's `web`, and `cloudflared`'s `web`. A failed request reaches nothing, so nothing is applied twice or lost. The web app and the headless service try again on their next sync, and a login that fails can be retried. **Use podman 5.4 or newer (aardvark-dns 1.14 or newer, for example Debian 13 or Ubuntu 26.04), or Docker.** On an older podman, an IP address in `JOPLIN_SERVER_URL` removes the proxy's own lookup, but the other two names remain. We did not see this on podman 5.4.2, and we have not tested Debian 12.

## Alternatives considered
| # | Option | Against the AC2 evidence | Verdict |
|---|---|---|---|
| A | **Reuse upstream as-is: keep the 24.04 runners and change nothing** | 35 lookup lines in two runs; AC4 (0 lines in three runs) cannot pass | Rejected |
| B | **Caddy dial retries** (`lb_try_duration`/`lb_try_interval`) | Each retry is a new lookup against the same silent nameservers, so it helps only once the silence ends. **Within the 15 s cap** there is room for about one more lookup. A new attempt can start only within `try_duration` (`reverseproxy.go:1357`), so the bound is about `try_duration` + `dial_timeout`. With today's 10 s dial no second attempt fits. A split such as a 7 s dial with an 8 s try window fits one, but that covers only silences that end within a few seconds, which at most are the single-lost-query episodes (8 of 30 on x64, 13 of 54 on arm64). **To cover the silences:** x64's p90 episode of 55 s needs a bound of about 65 s, and the 80.5 s maximum needs at least 90 s. That breaks ADR-0006's rule that every request through the front gets its headers within 90 s (Cloudflare 524), and it makes every real dead-server error, for every user, take 60 to 90 s instead of 10 s. Caddy logs intermediate failures only at debug level (`modules/caddyhttp/reverseproxy/reverseproxy.go:582` at v2.11.6), so the stalls would also vanish from the scan the story rule keeps visible. And it would still not reach 0 lines | Rejected; it would need an ADR-0002 amendment of the 15 s cap that I do not propose |
| C | **A faster first retry in the headless supervisor** | Shortens the headless gap after a 502 from 30 s; removes no lookup line; does nothing for the logins (`POST /api/sessions` through the public listener), which were 14 of the 29 x64 E2 lines | Rejected for DNS-2; a possible separate UX story |
| D | **A newer aardvark-dns on the 24.04 runner** (ci-cd P4: source build, PPA or static binary) | The Ubuntu 24.04 archive has none. It is a supply-chain change that needs hash pinning, it mixes an aardvark-dns built for podman 5 with podman 4.9.3 and netavark 1.4.0 (a combination nobody ships), and it changes system packages on the runner | Rejected in favour of 1, where the whole stack comes from one distribution release |
| E | **Reopen `dns_opt timeout:1`** (with `attempts`/`rotate`) | The probe asks with a fresh socket every 0.5 s, and its samples stay lost across an episode (median 15 to 25 s). So asking again sooner meets the same silence. The 25 `first-only` lines show both nameservers silent for `web` at once. It is also per-service configuration that every user's compose would need | Stays rejected; it remains an M5 compose option for users (DNS-1) |
| F | **Keep `server`'s last good address** | Caddy 2.11.6's `dynamic a` upstream caches lookups (`refresh`, default 1 min) but returns the error when a refresh fails (`modules/caddyhttp/reverseproxy/upstreams.go:403-405`). Only `dynamic srv` has a stale-on-error `grace_period` (`upstreams.go:53-58`, `169-177`; caddy#5832), and aardvark-dns serves no SRV records. `dynamic a` also looks up under a global write lock with only the request's context, so a silence would serialise every proxied request behind it. Doing it ourselves means a Caddy plugin and a custom Caddy build, or our own resolver or hosts-file writer in the image: a new component, against reuse-first | Rejected; upstream-first candidate U22 below |
| G | **Static addresses or `extra_hosts` for `server` in the test stack** | Dodges the lookup in CI only, hides a defect users on 4.x have, and conflicts with the plan's out-of-scope rule on dodging stalls in the harness. Fixed subnets would also collide between concurrent stacks and with the Pi's other containers | Rejected for the harness. For the **user's** compose, a fixed address for `web` on `backend` (ADR-0006 already fixes `cloudflared`'s) is an M5 option and is not decided here |
| H | **Docker instead of podman on the runners** | The harness is podman-specific (`podman events`, `podman cp`, rootless compose), and the Pi runs podman | Rejected |
| I | **Keep a non-gating 24.04 "legacy podman" job** | Would keep measuring L23. But its lookup lines would sit next to AC4's "any line reopens" rule, and E1/E2 already document the limitation | Not now; the user may ask for it later as its own story |
| J | **`PLAYWRIGHT_HOST_PLATFORM_OVERRIDE` to keep Playwright 1.59.1 on 26.04** | An unsupported configuration that runs the 24.04 browser build on 26.04, while `--with-deps` installs 24.04 package names | Rejected in favour of the supported bump |

## Consequences
- **CI tests the same podman generation as the Pi and as the current Ubuntu LTS.** CI no longer covers podman 4.9.3. That gap is stated as L23 and not hidden.
- **The Playwright bump is part of DNS-2.** It can move browser behaviour that other stories characterise: L20's OPFS statement failures (the L20 tie) and L22's service-worker switches (`H-SWU-01`). R-3's full E2E on both runners and QA's Pi verify run show any change, and a change there is a finding, not a waiver.
- **`--with-deps` on 26.04 pulls 26.04's apt packages.** The "Keep apt to the Ubuntu archive" step checks the 24.04 source layout (`ubuntu.sources`), so ci-cd verifies it on 26.04. If it breaks, the fix is in CI, not in the product (ADR-0007 A4).
- **podman-compose 1.3.0 from hash-pinned wheels** (`.github/actions/podman`) must install under 26.04's Python. ci-cd records `python3 --version` and the install in R-3.
- **The users' exposure does not change.** The product behaves as before, and DNS-2 does not make 4.x hosts work. They get a clear statement, a version to upgrade to, and a partial workaround.
- **Ownership** (the orchestrator assigns): ci-cd for `.github/workflows/e2e.yml` (the matrix, and any 26.04 adjustment of the podman and apt steps); QA for the Playwright bump in the root manifest and lockfile (test tooling) and for the AC5 tests; the SE has no product change in DNS-2. The M5 deploy-guide text is M5-AC15.

## Upgrade impact
- **The runner label floats.** GitHub updates the `ubuntu-26.04` image weekly, so a later image could bring a different podman. The AC1 evidence block records the versions in every run, and the probe and timeline report episodes in every run. A regression shows up as episodes or lookup lines, and AC4's rule reopens DNS-2 for any lookup line.
- **A Playwright bump** follows ADR-0007 A4: the browser revision moves with the lockfile.
- **When the next Ubuntu LTS runner image arrives,** the same check applies: AC1 values, probe episodes, lookup lines.
- **If Caddy gains a stale-on-error option for `dynamic a`** (U22), the proxy could survive silences on old podman without our own code. That would be a new decision, with its own bound.

## Verification
- **R-3** (the branch run with this change): the GO conditions above, on both runners.
- **AC4:** the merge run plus the next two e2e runs on `main`, on 26.04 runners. 0 `lookup server` lines, plus DNS2-AC4's `dial tcp` and device-log rules.
- **AC5:** `tests/contract/dns-1` unchanged and green (bound 15 s), `dns1-c2`'s exactly-once check, and QA's `dns2-c5-*` per the table above, on the Pi and on both runners.
- **The Pi:** QA's verify run with the Playwright bump (contract and E2E, one heavy job at a time).
- **Detection over time:** `dns-watch` with `dns-timeline` in every e2e run, and the AC1 evidence step.

## Upstream-first
- **U22 (candidate, not filed):** Caddy, a `grace_period` (serve the last good result when a refresh fails) for `dynamic a` upstreams, the same as `dynamic srv` already has (caddy#5832). With it, a proxy on podman 4.x would keep working through a silence.
- **No aardvark-dns issue to file.** 1.4.0 is far behind the current line (1.17.x and 2.x), and we have no reproduction on a supported release.
