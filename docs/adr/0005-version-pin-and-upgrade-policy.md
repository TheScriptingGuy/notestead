# ADR-0005: One version pin, same-minor skew policy, upgrade and rollback rules

## Status
**Accepted** at gate 1 (2026-10-04, tag `plan-approved-v1`), amended the same day (see Amendments), and on 2026-12-22 by R-S7 (the M3-S7 rulings on the pre-upgrade profile snapshot: `tar --zstd` with `zstd` in the image, the record written before the first CLI child, a temp name and rename, a refused start when it fails, `log*.txt` and `tmp/` excluded, the restore command in `packages/headless/README.md`). Proposed in Phase A (2026-10-03).

## Context
We consume three upstream artifacts, each released on its own schedule:

| Artifact | Latest on 2026-10-03 | Where it comes from |
|---|---|---|
| Web bundle (`packages/app-mobile`, `yarn web`) | `release-3.7` head = tag `v3.7.21` = `e41516e669efb693b009bedb21f3eb1fcbea4fc9` (2026-09-25) | built from source; not published as a package |
| CLI | npm `joplin@3.7.1` (tag `cli-v3.7.1` = `425a05ac4`, 2026-09-07) | npm registry |
| Test server | `docker.io/joplin/server:3.7.2` (tag `server-v3.7.2`, amd64 + arm64) | Docker Hub |

Facts that constrain the policy (all verified in the reference clone):
- **Sync-target version is 3 in all three refs:** `upstream:packages/lib/models/Setting.ts:306` (`syncVersion: 3`) at `v3.7.21`, `cli-v3.7.1`, `server-v3.7.2` and `android-v3.7.11`. A client whose `syncVersion` is higher than the target's `info.json` version upgrades the target, and older clients then refuse to sync (`upstream:packages/lib/services/synchronizer/MigrationHandler.ts:72-90`). That is the one change that can lock the user's other devices out.
- **Local database versions differ but don't matter across devices.** `v3.7.21` has migrations up to 54 and `cli-v3.7.1` up to 53 (`upstream:packages/lib/services/database/migrations/index.ts`). Each client's database is local, and migrations are one-way. An older build refuses a newer profile.
- **`android-v3.7.11` and `v3.7.21` are the same app-mobile code.** Between `70eac1b2e` and `e41516e66`, `packages/app-mobile`, `lib`, `renderer` and `editor` changed only in release bookkeeping (lock files, "Releasing sub-packages", the iOS version). Pinning `v3.7.21` therefore means building what Android/iOS 3.7.11 shipped, and it matches what the official deploy builds (the `release-3.7` head).
- **The npm CLI declares floating ranges** (`"@joplin/lib": "~3.7"`, `@joplin/renderer`, `@joplin/utils`). Only 3.7.1 of each is published today, but a future `@joplin/lib@3.7.x` would be picked up silently without our own lockfile.
- **The CLI tag predates some lib fixes on `release-3.7`.** For example #16473 ("Return 202 for MCP notification requests") is not in `cli-v3.7.1`. Web and CLI can therefore differ in behaviour within a minor.

## Decision
1. **A single pin file, `upstream/joplin-version.json`** (owned by the engineer), is the only place upstream versions live:
   ```json
   {
     "minor": "3.7",
     "web":    { "repo": "https://github.com/laurent22/joplin.git", "branch": "release-3.7",
                 "tag": "v3.7.21", "commit": "e41516e669efb693b009bedb21f3eb1fcbea4fc9" },
     "cli":    { "npm": "joplin", "version": "3.7.1" },
     "server": { "image": "docker.io/joplin/server", "tag": "3.7.2" },
     "syncVersion": 3
   }
   ```
   - Build scripts, Containerfiles, CI and test fixtures read this file and hard-code nothing.
   - `packages/headless/package.json` depends on `"joplin": "3.7.1"` exactly. Our `yarn.lock` pins the transitive `@joplin/*` versions, and `check:pin` fails if any lockstep `@joplin/*` package (`@joplin/lib`, `@joplin/renderer`, `@joplin/utils`, …) resolves outside `minor`. `@joplin/fork-*` and `@joplin/turndown*` are exempt because upstream versions them separately; `yarn.lock` still pins them exactly (M1-AC3).
2. **Skew policy.**
   - All three artifacts stay on the **same minor** as the user's Joplin Server and clients (3.7 today).
   - Within that minor, patches may differ (web 3.7.21 vs CLI 3.7.1 is allowed).
   - **Hard rule:** the `syncVersion` read from the pinned web ref and from the CLI's installed `@joplin/lib` must both equal `syncVersion` in the pin file and the version in the user's sync-target `info.json`.
3. **Upgrade policy.**
   - **Patch bumps** within the minor are proposed automatically by a scheduled workflow (M6). They merge only when the full suite is green on x64 and arm64.
   - **Minor bumps** (3.7 → 3.8) are proposed only after the user confirms that their server and their desktop/mobile clients are on the new minor. They need a written ADR amendment and the user's approval.
   - **How bumps show in our version (D7, gate 1; ADR-0006):** an upstream patch bump is our PATCH; a Joplin minor bump is our **MAJOR** (our MINOR while we are on 0.x) and moves the floating `joplin<minor>` image tag to the new minor. Users pinned to `joplin3.7` or to our previous MAJOR are never moved across a Joplin minor.
   - **Automation never runs `joplin sync --upgrade`**, and never points a newer-`syncVersion` client at the user's server. The supervisor refuses to start if the CLI's `syncVersion` differs from the pin (M3).
4. **Rollback policy.**
   - **Images:** every release is an immutable image digest, so rolling back means redeploying the previous digest.
   - **Headless profile:** before a container starts a CLI whose version differs from the one recorded in the profile, the supervisor makes a **pre-upgrade snapshot** of the profile directory (a tarball in the data volume, last 3 kept). Rollback restores the snapshot. Alternatively, delete the profile: it is a cache of server data plus env-provided settings, so a re-sync rebuilds it.
   - **Browser profile (OPFS):** migrations are one-way.
     - Rolling the bundle back across a migration makes the app refuse its own database.
     - The runbook says: sync first, roll back, then "clear site data" and re-sync. What is lost: unsynced local edits, the local E2EE password cache and installed plugins, which the user reinstalls.
     - The service worker fetches network-first, so a redeployed bundle is picked up on the next online load.
     - **The user-facing runbook is [`deploy/web/README.md`, "Rolling back the web app"](../../deploy/web/README.md#rolling-back-the-web-app)** (M2-S5, checked by `U-AC16-RB-01`).
   - **The user's Joplin Server is never upgraded or rolled back by this project.**

## Alternatives considered
- **Reuse upstream as-is: always build the latest `release-X.Y` head, as github.com/joplin/web-app does.** It's simple and stays fresh, but builds aren't reproducible: the same image tag can contain different code, there is no test gate before the user gets it, and it can jump minors unannounced when upstream creates `release-3.8`. Rejected, though we keep the same *source* (the release branch) and only add a pinned commit.
- **Pin the web bundle to an `android-v*` tag.** It is equivalent today (same app-mobile code, see Context), but the tag is created after the release-branch commit and sometimes lags. We record the equivalent Android tag in the bump PR description instead.
- **Use the `latest`/floating npm range for the CLI.** It is not reproducible, so rejected.
- **Pin the web bundle and CLI to the same commit by building the CLI from source too.** That gives exact parity, but it means building `app-cli` from the monorepo (which needs the same heavy install as S1) instead of consuming the published npm package. It violates "published interfaces first", so rejected.

## Consequences
- Bumps are explicit, reviewable PRs, and the user always knows exactly which upstream code they run.
- Web and CLI may differ by a few patches. Behavioural differences inside a minor are caught by the contract and E2E suites, not prevented.
- One extra check (`syncVersion`) guards the only failure mode that affects the user's other devices.

## Upgrade impact
This ADR *is* the upgrade policy. Each bump PR updates `upstream/joplin-version.json`, `yarn.lock` and the compatibility matrix (`docs/spikes/S5-compatibility-matrix.md`, later `docs/architecture/compatibility.md`).

## Verification
- **S5** (compatibility matrix) produced the `syncVersion` and migration evidence above.
- **M1-AC2 / M1-AC3:** pin-file schema and lockfile checks (unit).
- **M3-AC9:** the supervisor refuses a CLI whose `syncVersion` ≠ pin (integration, with a negative control).
- **M6-AC2:** the bump PR fails when the `syncVersion` constant changes (contract test against a patched fixture).
- **M5-AC9:** the rollback runbook is exercised once on the Pi (manual, recorded).
- **M5-AC12:** release tags follow the D7 rule (CI, with a negative control).

## Amendments (2026-10-04, gate 1)
- **Versioning rule D7** (user decision, channels.md §6): Joplin minor upgrade = our MAJOR (MINOR while 0.x), plus a floating `joplin<minor>` image tag. Added to the upgrade policy; the tag scheme itself lives in ADR-0006.
- **User's versions confirmed:** server and all clients on 3.7.x, so the same-minor skew policy holds with the current pins (S5 conditions resolved).

## Amendments (2026-10-04, M1-S1)
- **Same-minor lockfile rule, made precise.** `@joplin/lib@3.7.1` depends on `@joplin/fork-*` (4.1.64, 1.2.68, 2.0.7) and `@joplin/turndown*` (4.0.86, 1.0.68), which upstream versions on their own lines. The rule therefore applies to the lockstep `@joplin/*` packages only, and fails closed for unknown ones. The exempt packages are covered by the exact `joplin` pin plus `yarn.lock`, and their upgrades show up in the bump PR's lockfile diff. M1-AC3 is amended to match.

## Amendments (2026-11-23, M2-S5)
- **Browser rollback runbook.** Decision 4's browser steps are written for users in [`deploy/web/README.md`, "Rolling back the web app"](../../deploy/web/README.md#rolling-back-the-web-app): sync, redeploy the previous image by digest, close all tabs, clear site data, sign in, enter the master password and sync. `U-AC16-RB-01` checks the runbook's content; `M2-AC16-02` proves in the browser that a downgraded bundle refuses the newer profile and that the recovery restores the data. M5-AC9 (the runbook exercised once on the Pi) still applies.
- **Each recovery adds one or more welcome notebooks** (L5, L14): the recovered profile is fresh, so upstream's welcome notebook is created again; the runbook tells the user to delete the extras.
- **Upgrades that change the service worker may leave the tab loading** after upstream's automatic reload (L22, upstream draft U21). One manual reload completes it when the reload never happened; when the reload happened and the new page stalls before the app starts, the manual reload is expected to complete it but is not yet proven (L22 shape (b), added 2026-12-08, FLAKE-1 R11). Patch-bump release notes mention it when `serviceWorker.bundle.js` changes.
- **Upgrade test against real artifacts (M6-AC8).** M2-AC16 uses bundle A and a fixture bundle B built from it. On a pin bump, the bump PR also runs M2-AC16's upgrade path with A = the previous pin's released web artifact and B = the new pin's, so an upstream migration, service-worker or cache change between real versions is exercised before users get it.

## Amendments (2026-12-13, M2-S12a)
- **Bump checklist gains one line** (ruling R1 of `docs/test-plans/M2-S12a.md`, Q-RED-1): each bump PR also **sets `web.appVersion` in `upstream/joplin-version.json` from `version` in `packages/app-mobile/package.json` at the new `web.commit`**. It is the version the web app reports to the plugin gate, which can differ from the release tag (3.7.0 at v3.7.21, ARCHITECTURE L2, upstream candidate U29). The plugin repackager (ADR-0011) reads it at build time. `M2-AC23-A01` checks it against the upstream tree at every bump and `M2-AC23-A02` checks its major.minor against `minor` at every commit, so a forgotten update fails the bump PR.

## Amendment R-S7 (2026-12-22, M3-S7 rulings: the pre-upgrade profile snapshot)
This rules on QA's Q-S7-1 to Q-S7-10 in `docs/test-plans/M3-S7.md`. It makes Decision 4's "pre-upgrade snapshot" concrete, so it belongs here rather than in ADR-0003. Where it touches the supervisor's start sequence (ADR-0003 A6, A13 §1, A18 §2), it says so. These are architect rulings: no default and no CLAUDE.md rule changes. The one new operator-visible behaviour is §6, a start refused with exit 73 when the snapshot can't be written, which is in the same class as the existing exit 73 for the profile and `cli-tmp`.

**Facts** (QA, verified on the Pi, 2026-12-22):
- The headless image (`node:22-bookworm-slim`, Node v22.23.3) has GNU `tar` but no `zstd` binary.
- Node's `zlib` has zstd, but `zlib.createZstdCompress` is marked *Experimental* in Node 22.
- The Pi host has `zstd` and GNU tar 1.35, and so do GitHub's Ubuntu runners.
- The container's memory limit is 768 MiB, and the image's `/tmp` is a tmpfs (ADR-0006).
- Only one 3.7.x CLI is published. `log-clipper.txt` holds the Data API token (ADR-0008).

**1. Q-S7-1: the restore command, where it is documented, where it runs, and with what.**
- **Tools: `tar --zstd`, with `zstd` added to the headless image.** The SE adds Debian's `zstd` package (BSD-licensed; it runs as a separate program and is never linked) to the runtime stage of `packages/headless/Containerfile`.
  - Snapshot and restore then use the same mature, streaming tool pair, in the image and on the host.
  - The restore needs no Node and no code of ours.
  - The image is the place where the tools are guaranteed, so the documented command runs there.
- **Where it is documented: QA's seam is accepted.** It is exactly one fenced block with the info string `sh restore-snapshot` in `packages/headless/README.md`. It is POSIX `sh`, runs under `sh -eu`, and uses only `SNAPSHOT` (the absolute path of the snapshot), `DATA` (the data directory) and `PATH`. The M5 runbook (M5-AC9) links to it and doesn't copy it.
- **Where it runs.** The README shows it running in a one-off container of the headless image, with the stack stopped and the volume mounted:

  `podman run --rm -v <volume>:/data -e DATA=/data -e SNAPSHOT=/data/snapshots/<file> --entrypoint sh <image> -eu -c '<the block>'`

  That form is prose, not the seam. The block itself works on any host with GNU tar and zstd too, which is how the integration test runs it.
  - It is not a supervisor subcommand: that would need code of ours in the rollback path of a build that may be broken.
- **What the block must do, in this order:**
  1. Refuse, with a message and a non-zero exit, when `SNAPSHOT` is not a regular file whose name matches `profile-<old>-<ts>.tar.zst` (§3), or when `$DATA/restore.tmp` already exists.
  2. `mkdir -m 0700 "$DATA/restore.tmp"`, then extract the snapshot into it with `tar --zstd -xpf`, keeping modes.
  3. If `$DATA/profile` exists, **move it aside** to `$DATA/profile.before-restore-<UTC ts>`. It is never deleted. The README tells the user to delete it once the restored profile works, because it takes disk space.
  4. Move `$DATA/restore.tmp/profile` to `$DATA/profile` and remove `$DATA/restore.tmp`.
  5. **Write the record** (§4) with `<old>` taken from the snapshot's name, so the next start of the old image sees the same version and takes no snapshot of the restored profile.
- **QA's changes (`ac14-i05`):** after the restore, also assert that the record names `3.7.1`, and that exactly one `profile.before-restore-*` directory exists and holds the upgraded `database.sqlite` (sha256 equal to the live profile's before the restore).

**2. Q-S7-2: derived paths, accepted.** The record is `<dirname(profileDir)>/profile-version.json` and the snapshots are in `<dirname(profileDir)>/snapshots`, which is `/data/…` in the image. This follows `cliTmpDir` (ADR-0003 A18 §5). There are no new options and no environment variables.

**3. Q-S7-3: the name, collisions and "the last 3".**
- **Name:** `profile-<old>-<ts>.tar.zst`.
  - `<ts>` is UTC `YYYYMMDDTHHMMSSZ`, fixed width, at one-second resolution. With fixed width, sorting the names as text sorts them by time.
  - `<old>` is the recorded CLI version as written in the record, or `unknown` (§4).
    - *(added 2026-12-23, ADR-0003 A20 §4, the M3-S7 build)* A recorded version that doesn't match `^[0-9A-Za-z][0-9A-Za-z._+-]*$` is also named `unknown`, so the name never carries `/`, spaces or shell characters.
- **Collision:** if the name already exists, `-2`, `-3`, … is appended to `<ts>`. An existing snapshot is never overwritten. It can only happen when two version changes fall within one second.
- **"The last 3" is ordered by `<ts>` in the name** (then by the suffix), not by mtime, which a copy or a restore changes.
  - Retention runs only after the new snapshot is complete (§6). It keeps the new snapshot plus the two newest others, and **never deletes the snapshot it has just written**.
  - That protects against a clock that has gone backwards (a Pi has no RTC): a fresh snapshot that sorts as old is kept, and the oldest of the others goes.
  - Retention counts and deletes only files matching `^profile-.+-\d{8}T\d{6}Z(-\d+)?\.tar\.zst$`. Anything else in the directory (an operator's copy, a `.partial-` file, §6) is not a snapshot for retention.

**4. Q-S7-4: the record, and starts without one.**
- **Format:** `{"cliVersion":"<version>"}` plus a newline, mode `0600`. Only `cliVersion` is read.
- **(a) No record and no `database.sqlite` in the profile** (a first install): no snapshot. The record is written.
- **(b) No record but `database.sqlite` exists** (a profile from an image before M3-S7, or one the operator copied in): a snapshot named `profile-unknown-<ts>.tar.zst`, then the record. This is safe without knowing the old version. `joplin version` can't tell us, because it would migrate first (A13 §1).
- **(c) A record that exists but can't be parsed, or has no string `cliVersion`:** treated as (b), with one log line `profile-version.json unreadable; snapshot as unknown`. A record that can't be *read* because of an I/O error or permissions is exit 73 (§6), because the same volume will fail the write too.
- **QA's change:** `ac14-i01` additionally asserts that no snapshot is written on a first boot of an empty profile. Add a row **`ac14-i06`**: a profile with a `database.sqlite` and no record (made by the real CLI, as `ac14-i05`'s step 1) gets one `profile-unknown-<ts>.tar.zst` at the first boot, and the record names the CLI version. Also add a garbage-record variant of it: the text `{` gives `profile-unknown-…` too.

**5. Q-S7-5: the start sequence, and the crash loop.**
- **The order** (ADR-0003's sequence, with the snapshot inserted):
  1. configuration checks (exit 64);
  2. the `syncVersion` guard (exit 3; an image refused here never touches the profile, so it needs no snapshot);
  3. the profile directory, then `cli-tmp` and `snapshots` (exit 73);
  4. the health endpoint starts listening;
  5. **read the record, and snapshot if needed;**
  6. write the record;
  7. `strategy.start()`, the first CLI child.
- **`/healthz` during the snapshot** reads `503 {"state":"starting"}`, as before any first sync. The production healthcheck's `start_period: 30m` (M5-AC16) covers a long snapshot.
- **The record is written after the snapshot is complete and before the first CLI child.** So each version change makes exactly one snapshot:
  - A crash-looping new image finds its own version recorded at the next restart and takes no further snapshot. It can't push the good snapshots out of retention.
  - If the start fails before step 6, nothing was recorded, and the next start snapshots again. That is correct, because no CLI of the new version has touched the profile yet.
- **QA's change:** add a row **`ac14-i07`**. Three boots with 3.7.2 after a 3.7.1 boot, where the first 3.7.2 boot's fixture CLI crashes its `server start` (the existing `serverCrashStarts` control), so the boot never gets ready and the test stops it with `shutdown`. Exactly one `profile-3.7.1-*` is written across the three boots. **NEG:** the record names 3.7.2 after the crashed boot.

**6. Q-S7-6: failures while snapshotting.**
- **Write to a temporary name, then rename.**
  - The snapshot is written to `snapshots/.partial-<final name>`, opened with `O_EXCL` and mode `0600`.
  - It is `fsync`ed, renamed to the final name, and the directory is `fsync`ed.
  - A `.partial-` file never matches §3's pattern, so it never counts as a snapshot.
- **Leftovers:** every `.partial-*` in the snapshot directory is removed at start, before step 5.
- **Retention only after the rename.** A failure never deletes an old snapshot.
- **A failure refuses the start.** If tar or zstd exits non-zero, a write, `fsync` or rename fails, or the space runs out, the supervisor:
  - removes the partial file;
  - logs one line, `cannot write the profile snapshot (<code or tar's exit status>); free space on the data volume, or move /data/profile away to re-sync from the server`, with no file names from the profile and no file content;
  - does not write the record;
  - exits 73.
  - **Why not start without one:** the start that follows is exactly the one-way migration the snapshot exists for. A rollback path that silently isn't there is worse than a refusal that says how to fix it. The message names the alternative from Decision 4, a re-sync from the server.
- **QA's change:** add a row **`ac14-i08` (NEG)**. A `snapshots` path that is a regular file, so the directory can't be created, and separately a `.partial-` file planted before the start, are handled as follows:
  - the regular file gives exit 73 with A18 §2's style of line (`cannot create the snapshot directory … (not a directory)`), no record change and no CLI child;
  - the planted `.partial-` file is gone after a normal start.

  Injecting ENOSPC needs no seam: a `PATH` with a `tar` shim that exits 2 gives the snapshot failure. Check that the line is logged, exit 73, no `.partial-`, the old record unchanged and no CLI child.

**7. Q-S7-7: what goes into the tar.**
- **The root is the data directory, and the one member tree is `profile/…`** (`tar -C <data> … profile`). The archive says what it contains, and the restore extracts it beside the live profile. `cli-tmp`, `snapshots`, the record and anything else in `/data` are never included.
- **Excluded inside the profile:**
  - every `log*.txt` at the profile's top level: `log-clipper.txt` holds the Data API token, and logs aren't state;
  - `tmp/`.

  Everything else is included: `database.sqlite` with any `-wal`/`-shm`, `resources/`, `settings.json`, `cache/`, and the rest. `cache/` is kept because nothing proves it is disposable for the old CLI, and its size is small against `resources/`.
- **Special entries:** GNU tar's defaults without `-h`. A symlink is archived as a link and never followed. A socket is skipped with a warning (tar still exits 0). The CLI is not running at step 5, so no file changes during the read.
- **What a snapshot holds is as sensitive as the profile:** plaintext attachments and the imported settings, the sync password and the master password among them (ADR-0008 "Decrypted notes"). §8 gives it the profile's protection.
- **QA's change:** add a row **`ac14-i09`**:
  - plant `log-clipper.txt` holding a marker, `log.txt` and `tmp/x` in the profile before a version change;
  - decompress the new snapshot in the test (Node's `zlib.zstdDecompressSync` is fine in a test) and list it;
  - every member starts with `profile/`; none is `profile/log-clipper.txt`, `profile/log.txt` or under `profile/tmp/`; the marker's bytes don't appear anywhere in the decompressed tar;
  - **Control:** `profile/database.sqlite` and a planted `profile/resources/<file>` are present.

**8. Q-S7-8: permissions.**
- **`snapshots`:** created `0700`, and an existing one is set to `0700`. A18 §2's real-directory rule applies: a path that is not a real directory (a file, or a symlink, even to a directory) gives exit 73 and is never followed. The same holds for `.partial-` handling and retention, which `lstat` and unlink and never follow.
- **Snapshot files are `0600`** (§6). The record is `0600`.
- **Inside the tar, modes are kept** (tar's default on create, `-p` on extract). The supervisor's `chmod 0700` of the profile directory at the next start still applies.
- **QA's change:** `ac14-i03` additionally asserts mode `0700` for `snapshots` and `0600` for the new snapshot. `ac14-i08` covers the not-a-directory case.

**9. Q-S7-9: yes, with real versions in M6.** A bump PR that changes the CLI version runs `ac14-i05`'s flow with real CLIs: the previous pin's CLI is the old image, and the new pin's CLI is the newer image, which runs a real `server start` on the profile and so migrates it. This is the same idea as M6-AC8 for the web bundle. It is added as **M6-AC9** in `docs/backlog/M6.md`.

**10. Q-S7-10: cost.**
- **Streaming is required.** The supervisor spawns `tar --zstd -cf - …` and pipes its stdout into the `.partial-` file descriptor. Nothing of the archive is held in the supervisor's memory, and zstd's working memory at the default level is a few MiB.
- **Level:** zstd's default (3), single-threaded. There is no time or size target. A profile is mostly attachments that are already compressed, so a higher level would buy little at a high cost on the Pi.
- **The log line:** one line when it is done, with the snapshot's name, its size in bytes and the seconds it took.
- **Disk:** each snapshot costs roughly the profile's compressed size, so the volume holds the profile plus up to three of them, plus a moved-aside profile after a restore. The M5 deploy guide (M5-S4) says so.

**Alternatives considered.**
- **Reuse upstream as-is: no snapshot, re-sync after a rollback** (Decision 4's alternative). That stays the documented fallback, but on its own it loses the profile's local state on every rollback, and gate 1 accepted the snapshot.
- **Node's `zlib.createZstdCompress` with GNU tar's uncompressed output.** No image change, but the API is Experimental in Node 22, and the restore would then need `node` or a host `zstd` to decompress. Rejected for one well-known binary.
- **gzip (`tar -z`), already in the image.** It works everywhere with no change, but the file name `.tar.zst` is in gate 1's AC, and zstd is faster on the Pi at a similar ratio. Rejected. If adding `zstd` ever proves impossible on a base image, gzip with the name changed would be the fallback, and it needs an amendment.
- **A supervisor `restore` subcommand.** Rejected (§1).
- **Delete the current profile on restore.** Rejected: moving it aside costs only disk and keeps the user's last state.
- **Start without a snapshot when it fails.** Rejected (§6).
- **Write the record after the first successful start.** Rejected: a crash loop would snapshot at every restart (§5).

**Consequences.**
- The SE adds `zstd` to the headless image, writes the snapshot step and the README block, and updates the start-sequence comment.
- QA updates `ac14-i01`, `ac14-i03` and `ac14-i05`, and adds `ac14-i06` to `ac14-i09`.
- The contract layer gets one row (**`ac14-c1`**, below) because `zstd` in the image is new.
- M3-AC14's text is updated, and M6 gains M6-AC9. ADR-0008's status records the snapshot's contents rule.

**Upgrade impact.**
- At each CLI bump, M6-AC9 runs the real migration and restore.
- A Debian base-image change that drops `zstd` fails `ac14-c1`.

**Verification:**
- `ac14-i01` to `ac14-i09` (integration).
- **`ac14-c1` (contract, QA's to design):**
  - the image as built, a fresh volume, and a record naming `3.7.0` planted through the gated entrypoint (as in `ac25-c1`);
  - at ready, one `profile-3.7.0-*.tar.zst` exists, mode `0600`;
  - with the container stopped, the documented block runs in a one-off container of the same image, as §1 shows, and exits 0;
  - the record then names `3.7.0`, and the restored `database.sqlite`'s sha256 equals the one in the snapshot.
- M6-AC9 at each CLI bump.
