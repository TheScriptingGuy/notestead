# Safari manual checklist (M2-AC18-06)

Safari is not automated: Playwright's WebKit is not Safari and has no `credentialless`, and a browser download would add nothing to
M2-AC18. This checklist is run by hand on an iPhone, iPad or Mac, once per `COEP` value, whenever the user wants Safari evidence. Running it
is optional for M2-S7 (plan question Q3). Background: `docs/test-plans/M2-S7.md`, Finding F1 and decisions D1 and D7.

## Prerequisites

- An **HTTPS origin** that serves the `web` image: for example the Cloudflare hostname of the deployment. Safari does not treat a plain
  `http://` origin of another machine as a secure context, and the app needs one (service worker, OPFS).
- The `COEP` value of the `web` container, written in the results table for each run:
  - `credentialless` (the default), and then again
  - `require-corp` (set `COEP=require-corp` on the `web` container and restart it).
- A **test account** on the Joplin Server, with end-to-end encryption on and a few notes. Never your real notes: the steps type into a note.
- A note whose body has two external images, written once from another client or from the web app itself:
  - one served **without** `Cross-Origin-Resource-Policy` (an ordinary public image), and
  - one served **with** `Cross-Origin-Resource-Policy: cross-origin` (for example from a server you control, or a CDN that sends it).
- Safari's version and the operating system's version, for the results table. A private window or a fresh website-data state
  (Settings, Safari, Advanced, Website Data: remove this site) gives a first visit.

## Steps

Do the steps in order. Write a note of what you see at each one in the results table's Notes column.

1. **Load** the app's HTTPS address in a fresh state. The first visit reloads itself once or twice: wait until the sync wizard or the note list shows.
2. **Sync**: configure Joplin Server (the proxied address `<origin>/joplin-server`), and press Synchronise. It must complete without a "Last error".
3. **Unlock** with the test account's master password (the banner "Press to set the decryption password.") and wait until the notes are listed by title.
4. **Open a note** from the list: its body is shown.
5. Open the note whose external image **without CORP** (no `Cross-Origin-Resource-Policy` header) is in the body, and look at the image.
6. Open the note whose external image **with CORP** (`Cross-Origin-Resource-Policy: cross-origin`) is in the body, and look at the image.
7. **Reload** the page once and repeat steps 5 and 6.
8. In Safari's Web Inspector console (Mac: Develop menu; iOS: connect to a Mac), evaluate `crossOriginIsolated` and note its value.

## Expected results

Safari has **no `credentialless`** value of `Cross-Origin-Embedder-Policy`. Upstream's page script knows this: when the page is controlled by
its service worker and is not `crossOriginIsolated`, it reloads itself once and tells the worker to use `require-corp` from then on. So in
Safari the effective policy is `require-corp`, whatever `COEP` is set to, and external images show only with
`Cross-Origin-Resource-Policy: cross-origin`.

| Step | Expected, `COEP=credentialless` | Expected, `COEP=require-corp` |
|---|---|---|
| 1 Load | The app starts after upstream's page reloads itself (it may reload once more than in Chromium, to degrade the policy). | The app starts. |
| 2 Sync | Completes, no "Last error". | Completes, no "Last error". |
| 3 Unlock | Notes are listed by title after the master password. | The same. |
| 4 Open a note | The body is shown. | The same. |
| 5 Image without CORP | **Not shown** (blocked): the policy is `require-corp`. | **Not shown** (blocked). |
| 6 Image with CORP | Shown. | Shown. |
| 7 After a reload | The same as steps 5 and 6: without CORP blocked, with CORP shown. The link in the note is never changed. | The same. |
| 8 `crossOriginIsolated` | `true` (after the degrade to `require-corp`). | `true`. |

If `crossOriginIsolated` is `false` after step 8, or the app shows a blank page or loops reloading, that is a finding: write it in the
Notes column and report it. Isolation, the OPFS-backed database and sync are what the app needs; only external images without CORP are
expected to be missing (limitation L24, `docs/architecture/ARCHITECTURE.md` section 9).

## Stock Firefox (U24)

Playwright's Firefox build (151.0) fails to start the app on Linux arm64 in every run (OPFS SQLite writes fail, `rc -1`: the Pi and the arm64 CI runner), and on Linux
x64 it is intermittent: it passed in CI runs 47067901271 and 47513283579 and failed in run 47693369621 with the same signature (`docs/test-plans/M2-S7.md`,
ADR-0007 A6, ARCHITECTURE.md L11 and U24). Whether a **released** Firefox does the same is not known, and the CI characterisation cannot tell (it also uses Playwright's
build). So do this on a released Firefox, not Playwright's build, on **each** architecture you can reach: on the **Pi** (Linux arm64, the distribution's Firefox) and on
an **x64** machine (any desktop), with the HTTPS origin and a test account as above. Record a result for each architecture separately; neither row is a precondition for
the other. **U24's filing condition (since 2026-12-06):** a stock Firefox that reproduces the failure on **either** architecture is enough for the user to file U24;
write in the issue which architecture(s) reproduced it. An x64 pass does not block filing, and an x64 failure is a finding in its own right. Because x64 is intermittent
in Playwright's build, a single x64 pass is weak evidence: if the x64 row passes, repeat steps 2 and 3 in three fresh private windows and record each outcome.

1. Note the Firefox **version** (Help, About Firefox) and the operating system.
2. Load the app in a private window. Does the **sync wizard** show within a minute? (yes, no, or a blank or stuck page)
3. Open the console (F12). Note the **first** line that starts with `sqlite3_step() rc=` if there is one, and any `Startup failure` line.
4. If the wizard shows, configure the sync, unlock, and open a note as in the Steps above, and say whether each worked.

Give each machine its own row (the architecture of the machine, not of the browser build), with COEP at the default. Result is **REPRODUCES** (the wizard
does not show, or a `sqlite3_step() rc=` / `Startup failure` line appears) or **DOES NOT REPRODUCE** (wizard shown and step 4 worked), per row:

| Date | Machine | Firefox release | OS | Wizard (per attempt) | Console (first `rc=` line, `Startup failure`) | Result |
|---|---|---|---|---|---|---|
| | arm64 (the Pi) | | | | | |
| | x64 | | | | | |

## Results

Add one row per run. Result is PASS when every expected result above held, FAIL otherwise (say which step in Notes).

| Date | Safari | OS | COEP | Result | Notes |
|---|---|---|---|---|---|
| | | | | | |
