# ADR-0001: The web UI is upstream's app-mobile web build, built from a pinned ref on x64 CI, consumed as an architecture-neutral artifact

## Status
**Accepted** at gate 1 (2026-10-04, tag `plan-approved-v1`). Proposed in Phase A (2026-10-03). Spike S1:
- Native arm64 build: **GO-WITH-CONDITIONS** as a local fallback (43 min, 7.0 GiB peak with swap full, ~13 GB of disk).
- x64 CI artifact path: **GO**.

The output is byte-size-identical to the official deployment for every static file except `app.bundle.js`, which has 18 more days of release-branch fixes.

## Context
- **`packages/app-mobile` has a react-native-web build.**
  - `"web": "webpack --mode production --config ./web/webpack.config.ts --progress && cp -r ./web/public/* ./web/dist/"` (`upstream:packages/app-mobile/package.json:12` at `v3.7.21`).
  - It is the code behind app.joplincloud.com. The official deploy (github.com/joplin/web-app `deploy-github-pages.yml`) checks out the newest `release-X.Y` branch, then runs `corepack enable`, `yarn install` and `cd packages/app-mobile && yarn web`, on `ubuntu-latest` (x64).
- **The output is static:** `index.html`, `app.bundle.js`, `serviceWorker.bundle.js`, wasm, fonts and assets. It contains no native code, so it is architecture-neutral.
- **The build needs the full monorepo install.**
  - The root `postinstall` runs `husky && gulp build`, which runs `buildParallel`/`buildSequential` across every workspace (desktop, server, CLI, clipper, …).
  - `nodeLinker: node-modules` with `nmHoistingLimits: workspaces` makes per-workspace `node_modules` trees. S1 measured more than 11 GB on disk during the link step.
  - The `onenote-converter` (Rust/wasm) only builds when `IS_CONTINUOUS_INTEGRATION` is set (`upstream:packages/onenote-converter/tools/build.js`). The official deploy doesn't set it, so the deployed web app doesn't have it either. We also set `SKIP_ONENOTE_CONVERTER_BUILD=1`.
- **Upstream CI doesn't build app-mobile on ARM64** and exits early ("nothing works properly with the ARM64 architecture"; `upstream:.github/scripts/run_ci.sh:56-77`).
- **There are no upstream tests for the web build** (findings §1).
- **No source patches are needed for our use.**
  - The app runs on any origin.
  - On origins other than `https://app.joplincloud.com` it offers the Joplin Server sync target (`isJoplinCloudWebApp`, `upstream:packages/app-mobile/utils/buildStartupTasks.ts:189`).
  - The service worker derives every path from its own location, so sub-path hosting works (`upstream:packages/app-mobile/web/serviceWorker.ts:48-52`).
  - Branding and `__DEV__` live in static files that we overlay after the build (ADR-0010).

## Decision
1. **Reuse the upstream web build unmodified.** It is built from `upstream/joplin-version.json` → `web.commit` on `web.branch` (today `release-3.7` @ `e41516e66` = `v3.7.21`), with the exact official recipe plus `SKIP_ONENOTE_CONVERTER_BUILD=1`. There are **zero source patches**. Our only changes are the post-build overlay of static files (ADR-0010).
2. **The primary build runs once on x64 CI** (`web-bundle.yml`, owned by the ci-cd-specialist; scripts in `packages/web-build`, owned by the senior engineer). It produces `web-bundle-<tag>.tar.zst` with `SHA256SUMS` and `bundle-manifest.json`, and is cached by pin hash. The `web` image for **both** architectures copies this artifact into a multi-arch Caddy base. No QEMU and no native arm64 webpack build are needed for releases.
3. **Locally on the Pi**, developers and tests:
   - (a) download the CI artifact, or
   - (b) build natively with `docs/spikes/S1/build-web-arm64.sh`, under the conditions recorded in S1. This is a fallback for when CI is unavailable, not the release path.
4. **Serving requirements** are implemented by the `web` container (ADR-0002/0006):
   - HTTPS, or `127.0.0.1` for local use
   - COOP `same-origin` + COEP (`credentialless` by default; `require-corp` selectable)
   - `application/wasm`
   - static file serving from any path prefix
5. **Spike exception.** Until M1-S2 exists, local spikes may serve a *static copy of the official deployment* (app.joplincloud.com) for testing only, never for distribution. Spike reports say so explicitly.

## Alternatives considered
- **Reuse upstream as-is: point users at app.joplincloud.com.**
  - On that origin `isJoplinCloudWebApp` is true, so the sync wizard only offers Joplin Cloud. A self-hosted server can't be used ("A self-hosted instance cannot sync with Joplin Cloud", `components/SyncWizard/SyncWizard.tsx`).
  - That origin also isn't in our control (no proxy, so no CORS path to the user's server).
  - Not viable.
- **Build natively on every arm64 machine (`yarn web` in the image build).** The image build would need the full monorepo install (>11 GB, an hour or more, several GB of RAM; S1) for a static output. Rejected as the release path; kept only as a local fallback.
- **Build the image's bundle under QEMU for arm64.** It produces byte-equivalent static output at many times the cost. Pointless.
- **A focused install** (`yarn workspaces focus @joplin/app-mobile`). It would skip the root `postinstall` `gulp build`, so we would have to re-implement upstream's build orchestration (`compilePackageInfo`, `buildInjectedJs`, `copyWebAssets`, renderer/editor assets). That is a private build contract that drifts with every bump. Rejected in favour of the official recipe. It could be reconsidered upstream as a supported `yarn web:standalone` script (upstream-first item).
- **Fork app-mobile, or patch it for a runtime config hook** (e.g. a prefilled server URL). Not needed. The user types the sync URL once. A runtime config hook is proposed upstream.
- **Use the desktop app instead (Electron) via a remote desktop.** That isn't a web app, and there's no Linux arm64 desktop build (findings). Rejected.

## Consequences
- The UI is exactly the upstream mobile/web app, with its known limitations (ARCHITECTURE.md §9):
  - no alarm notifications (`services/AlarmServiceDriver.web.ts` is a no-op)
  - only mobile-compatible plugins
  - single tab
  - sync only while the tab is open
- The release path depends on a GitHub-hosted x64 runner. The Pi can always rebuild locally (S1 conditions).
- Upstream gives no test signal for the web build, so our E2E suite (ADR-0007) is the gate.

## Upgrade impact
- **A bump changes `web.commit`.** CI rebuilds, the overlay's expected-file check (M1-AC6) runs, and the full E2E suite runs on both architectures (M6-AC3).
- **If upstream breaks the recipe** (new build steps, a new Node or yarn version), `web-bundle.yml` fails before anything ships.
- **If upstream ever publishes the web bundle as a release asset,** we switch to consuming it (verify the checksum) and drop our build step.

## Verification
- **S1:** native arm64 build measurements and the CI path design.
- **S4:** the bundle runs in Chromium on the Pi with OPFS and both COEP modes.
- **Backlog:**
  - M1-AC5–7 (build, overlay, verify)
  - M1-AC21 (walking skeleton)
  - M2 (full web E2E coverage)

## Amendment (2026-12-01, M2-S7 Q1): which COEP actually applies once upstream's service worker controls the page
**Status: Accepted** by the user on 2026-12-01 (O8, ARCHITECTURE §14.3), as the architect recommended. It does not change the architecture: no patch, and no new component. The rewording of M2-AC17 and the new limitation L24 that follow from it were accepted with it.

**Finding** (M2-S7 F1, `docs/test-plans/M2-S7.md`; probe logs in `~/joplin-web-app-work/spikes/M2-S7/run1.log` and `run2.log`; Chromium r1228, bundle `v3.7.21`). The code that causes it, at the pin:
- Upstream's worker starts with `let coepCredentialless = false` (`upstream:packages/app-mobile/web/serviceWorker.ts:41`).
- It stamps every response it serves from that flag: `false` gives `require-corp` plus `CORP: cross-origin`, `true` gives `credentialless` (`:124-131`).
- Only a controlled page sets the flag, by `postMessage` after its own load. It sends `true` unless it is degrading (`:233-243`).
- The `coi` options object is a local constant (`:205-212`), so no overlay can change it.

So the effective policy depends on the kind of load, not on our `COEP` setting:

| Load | Effective COEP |
|---|---|
| **U**: first visit, before the worker controls the page | our `COEP` |
| **B**: no service worker | our `COEP` |
| **C**: served by a worker that has just started (the first controlled load, or after Chromium stopped the idle worker) | `require-corp` + `CORP: cross-origin`, in both modes |
| **W**: served by a running worker that already got the page's message | `credentialless`, in both modes |

Cross-origin isolation, OPFS and sync hold on every load. Only what happens to external images without CORP differs.

**Ruling:**
1. **Reuse upstream's worker as it is. No `patches/` entry.**
   - The worker is the one upstream file every controlled load depends on.
   - Upstream's behaviour is safe in both directions: the page is cross-origin isolated on every load, and `require-corp` on load C is the stricter policy.
   - The only cost is cosmetic and recoverable. An external image without CORP may not show until a reload, and its link stays in the note.
   - That does not meet "unavoidable", which the golden rules require before a patch.
2. **What our `COEP` setting governs (ADR-0001 decision 4, clarified):** loads U and B, and the worker script's own response. Once the worker controls the page, upstream decides. The default stays `credentialless`. `require-corp` stays selectable, but it is enforced only until the worker takes over. `deploy/web/README.md` says so (M2-AC17-05).
3. **M2-AC17 asserts the measured behaviour per load** (the rewording in `docs/backlog/M2.md`). Tests that fail by design, and tests that leave out loads C or W, are both ruled out.
4. **The user-facing statement is a new limitation, L24,** not a change to L11. L11 is about browsers, and this applies to Chromium too. L11's Safari bullet stays true: Safari has no `credentialless`, so upstream degrades to `require-corp` there.
5. **Upstream-first: U23** (ARCHITECTURE §10, with a draft in §10.1). The worker should know the page's policy from its first response. If upstream fixes it, M2-AC17's load C row changes, and the bump gate (M6-AC3) shows that as a failing M2-AC17 test to re-read. It is not a regression.

**Alternatives:**
- (b) Patch the worker. Rejected for the reasons in 1.
- (c) Keep the AC wording with two assertions that cannot hold. Not allowed.
- An overlay script that sets `coi`. Impossible, because `coi` is local.
- Re-sending the page's message, or keeping the worker alive. That would mean changing upstream's page script (a patch), and Chromium stops idle workers anyway.

**Upgrade impact:** a bump that changes `serviceWorker.ts` lines 41, 124-131 or 205-243 is re-checked by M2-AC17's per-load tests, which run on every bump.

**Verification:** M2-AC17-01…05 (the M2-S7 test plan), and the probe evidence above.

## Amendment (2026-12-06, FLAKE-1 R3): offline use after a first visit depends on upstream's worker caching `/`
**Status:** accepted by the user on 2026-12-07 (O10, ARCHITECTURE §14.3). The test-run tie has applied since 2026-12-06. The same day, the first classified occurrence (x64, e2e run 47813167089, `first-visit-claim`) proved hypothesis H-d (ARCHITECTURE §9, L25).

**Context:** M2-AC15-01 ("after an online load, an offline reload opens the app") failed once on CI arm64 (e2e 47020085200, FLAKE-1 F-d). The page was controlled by upstream's service worker, but `/` was never put in Cache Storage `v1`. The trace shows both main-frame documents network-served and the sub-resources worker-served 15 to 35 ms later. The worker caches only what it serves (`upstream:packages/app-mobile/web/serviceWorker.ts:145-178`) and took the page by `clients.claim()` (`:44`) without serving its navigation. The page script's second reload (`:281-286`) needs `registration.active`, which the worker may not have reached yet (hypothesis H-d, consistent with the trace, F-c's `N W` on x64 and 60 of 60 Pi visits, but not proven). The worker and the page script are unchanged on upstream `dev` as of 2026-12-06.

**Decision:**
1. **Reuse upstream's worker as it is. No `patches/` entry and no worker or overlay of our own.** The cost to a user is one online reload on a fresh browser profile, and no data is at risk. That doesn't meet "unavoidable".
2. **State it as known limitation L25** (ARCHITECTURE §9), with a test-run tie modelled on L20's. A failure that M2-AC15-01's `first-visit` diagnostic classifies `first-visit-claim` is counted and visible, never re-run to green, and blocks only at the HARD STOP conditions in L25.
3. **M2-AC15's wording is unchanged.** The criterion describes what a user expects, and the test keeps failing visibly when upstream doesn't deliver it.
4. **Upstream-first: U25** (ARCHITECTURE §10, draft in §10.1): precache the main page in the worker, or reload once on `controllerchange` when the worker takes over a page it didn't serve.

**Alternatives:**
- **Reword M2-AC15** to "after a load the worker served", with one extra online reload when the diagnostic says `first-visit-claim`. Rejected: it takes a user-visible gap out of the test's sight, and it reads as a pass for a state a user can actually reach.
- **A product mitigation:** our own script that fetches `/` once the worker controls the page, or a patched worker that precaches it. Rejected for now. The script would be a component of ours with no upstream interface behind it (it writes into upstream's private cache name `v1`), and the patch fails the "unavoidable" test. The decision is reopened if L25's review threshold or HARD STOP is reached.
- **Wait for a CI rate before deciding.** Not needed. The decision depends on whether a user can reach the state, which the trace shows, not on the rate. Measuring the CI rate would need a feature-branch push and a dispatch, each needing the user's approval.

**Upgrade impact:** a bump that changes `serviceWorker.ts` lines 44, 145-193 or 272-286 is re-read against L25. If upstream fixes U25, `first-visit-claim` stops occurring, and the tie is retired at that bump's review after FL1-C01 on the new pin.

**Verification:** FL1-U02 (the classifier), FL1-E02 (M2-AC15-01's `first-visit` diagnostic, which classifies any future failure), FL1-C01 (the gated first-visit characterisation), all in [`docs/test-plans/FLAKE-1.md`](../test-plans/FLAKE-1.md).
