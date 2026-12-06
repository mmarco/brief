# BUILD — Brief's build process

> **Increment 10 worktree note:** The build has main, preload, renderer,
> backfill and retrieval worker outputs. QMD worker/model bundle entries were
> removed. On macOS, `npm run test:e2e` checks and uses the one shared Brief-Dev
> bundle; its fast path must print `skipping` to preserve macOS grants. Tests
> use isolated profiles. The normal Brief profile must not be launched with
> this worktree merely to apply migrations or execute legacy cleanup.

> What runs at `npm install` / `npm run dev` / `npm run build` / `npm test` /
> `npm run test:latency` / `npm run test:e2e`, why each step exists, and how to fix it when it
> breaks. Read this before touching `scripts/`, `electron-builder.yml`,
> or `package.json`.

## Automatic development prerequisites

With Node/npm and the platform's compiler/SDK already installed, `npm run dev`
repairs its checkout automatically. Before ordinary platform preparation it
checks the installed lock, on-disk packages, required platform optional packages
and bundled SQLite prebuild. An incomplete installation runs one locked
`npm ci --include=dev --include=optional`, then is checked again. A healthy
installation skips npm repair. On Windows ARM64, the verified process host is
bootstrapped directly from repository files before it supervises npm, so a
missing npm package link cannot block recovery.

The existing Electron, native, helper and media installers then restore missing
outputs; macOS retains its shared bundle builder and LaunchServices launcher.
Final verification prevents a swallowed helper-download failure from looking
like a prepared app. Existing helper `BRIEF_SKIP_*_INSTALL` flags remain explicit
diagnostic exclusions and their installer messages remain visible.

Cold repair may need network access and existing GitHub download authorization
for private helpers. It never signs in, installs machine-wide tools, edits agent
configuration or indexes, or opens a profile during preparation. Missing machine
tools name the explicit setup action. Failed or cancelled repair exits nonzero;
the next `npm run dev` rechecks and can repair an interrupted installation.
If files are held open, close the app using that checkout before retrying.
Preparations for the same canonical checkout use its ignored
`.brief-dev-prepare.lock`, with a cancellable ten-minute maximum wait; different
worktrees keep independent ownership. macOS preparation owns a process group and
waits for its build children on cancellation before releasing the lock.
Genuinely optional watchers such as fsevents do not trigger repair. No running app is
force-closed. See validation.

## Windows ARM64 local validation

Use native Windows Node/npm and the installed machine compiler/SDK. Full worktree setup and Doctor in [WORKTREES.md](WORKTREES.md#windows-foundation) remain the explicit route for developer/index readiness; ordinary `npm run dev` repairs its own app prerequisites without that full setup. Windows preparation uses its own resources and runtime.

`npm run package:win:arm64:dir` stages `release/windows-arm64/win-arm64-unpacked`. `npm run package:win:arm64` builds the local per-user NSIS installer in `release/windows-arm64`. Both explicitly target ARM64, verify resource/native layout, disable signing/publication, and force a filter supported by the pinned NSIS decoder. Inspected legacy packaging tools use their separately recorded x86 compatibility processes. Prepare the [WhatsApp helper source](#whatsapp-helper-source) before you run either command. See [acceptance and exact hashes](validation/windows-packaging.md).

Use owned isolated profiles. The installer verifier refuses an existing Brief installation, verifies candidate hashes, tests owned install/upgrade/uninstall, and preserves failure evidence. Full source/model and final Windows/Mac acceptance remain incomplete. Pre-merge requires `npm run check`, `npm test` and a complete Electron gate (prefer `test:e2e:parallel`; alternatives and shard completeness are in AGENTS.md and the validation reference). Only the lint command has a bounded 8 GiB development heap; application memory limits are unchanged.

## The five pipelines (macOS)

```
┌──────────────────────────┐  ┌──────────────────────────┐
│ npm install              │  │ npm run dev              │
│                          │  │                          │
│ 1. fetch npm deps        │  │ predev:                  │
│ 2. postinstall.cjs       │  │  - install:electron      │
│    - fetch the Electron  │  │  - rebuild:electron      │
│      binary (42+ no      │  │  - install:helpers       │
│      longer does this)   │  │  - build:dev-app         │
│    - @electron/rebuild   │  │                          │
│      for the node-gyp    │  │ then electron-vite dev   │
│      bindings            │  │ against the embedded     │
│ 3. install-helper.cjs    │  │ Brief-Dev.app bundle     │
│    (download + verify    │  │                          │
│     + extract helpers)   │  │                          │
└──────────────────────────┘  └──────────────────────────┘

┌──────────────────────────┐  ┌──────────────────────────┐
│ npm test                 │  │ npm run test:e2e         │
│                          │  │                          │
│ pretest:                 │  │ pretest:e2e:             │
│  - install:helpers       │  │  - install:electron      │
│  - check-install         │  │  - rebuild:electron      │
│ then vitest run          │  │  - install:helpers       │
│   (no build: every       │  │  - build                 │
│    native module is      │  │  - build:dev-app         │
│    Node-API, one build   │  │ then playwright test     │
│    loads in Node and     │  │ against the built app    │
│    Electron)             │  │                          │
└──────────────────────────┘  └──────────────────────────┘

┌──────────────────────────┐
│ npm run test:latency     │
│                          │
│ pretest:latency:         │
│  - check-install         │
│ then BRIEF_LATENCY=1     │
│   vitest run, one file   │
│   at a time: only the    │
│   *.latency.test.ts      │
│   files npm test skips   │
└──────────────────────────┘
```

`npm test` does have a `pretest` now, though it builds nothing: it runs
`scripts/install-helper.cjs` (a no-op once the helpers are installed) and then
`scripts/check-install.cjs`, which refuses to run the suite when
`node_modules` does not match `package-lock.json` (a package missing or at
another version), naming the package and saying to run `npm ci`.

## What lives where

| Artifact | Where | Tracked? | Built by |
|---|---|---|---|
| Electron binary | `node_modules/electron/dist/Electron.app` | no | `install-electron` (postinstall, or `npm run install:electron`). Electron 42+ no longer downloads it on `npm install` |
| `better-sqlite3` `.node` | `node_modules/better-sqlite3/prebuilds/darwin-arm64.node` | no | shipped prebuilt in the npm package (13.x, Node-API); loads in Node and Electron alike |
| `apple-contacts` / `apple-calendar` / `node-mac-permissions` bindings | `src/connectors/*/native/build/`, `node_modules/node-mac-permissions/build/` | no | postinstall and `rebuild:electron` (@electron/rebuild runs node-gyp against Electron's headers; node-addon-api, so the result also loads in Node). `scripts/rebuild-native.cjs` force-rebuilds Brief's two bindings when `build/brief-build-stamp.json` no longer matches their sources |
| imsg helper binary | `resources/imsg/` | no | `scripts/install-helper.cjs imsg` |
| imsg version + sha256 | `imsg.lock.json` | **yes** | hand-edited at upgrade time |
| gog helper binary (Gmail) | `resources/gog/` | no | `scripts/install-helper.cjs gog` |
| gog version + sha256 | `gog.lock.json` | **yes** | hand-edited at upgrade time |
| wacli helper binary (WhatsApp; NOT embedded in the dev bundle, D90) | `resources/wacli/` | no | `scripts/install-helper.cjs wacli` |
| wacli version + sha256 | `wacli.lock.json` | **yes** | hand-edited at upgrade time, then `node scripts/capture-wacli-schema.mjs` |
| slacrawl helper binary (Slack; Brief's fork, ad-hoc signed, downloaded through `gh`; NOT embedded in the dev bundle) | `resources/slacrawl/` | no | `scripts/install-helper.cjs slacrawl` |
| slacrawl version + sha256 | `slacrawl.lock.json` | **yes** | hand-edited at upgrade time, then `node scripts/capture-slacrawl-schema.mjs` |
| Dev app bundle | `$HOME/Library/Application Support/Brief-Dev/Brief-Dev.app` (SHARED, never `dist-dev/`) | no | `scripts/build-dev-app.sh` |
| Production app bundle | `release/` | no | `electron-builder` |
| imsg fixture stub | `seeds/imsg-fixture/imsg-stub.sh` | **yes** | hand-written |
| gog fixture stub | `seeds/gog-fixture/gog-stub.sh` | **yes** | hand-written |
| wacli fixture stub and captured store schema | `seeds/wacli-fixture/` | **yes** | stub hand-written; `schema.sql` from `scripts/capture-wacli-schema.mjs` |
| slacrawl fixture stub and captured store schema | `seeds/slacrawl-fixture/` | **yes** | stub hand-written; `schema.sql` from `scripts/capture-slacrawl-schema.mjs` |
| Vite output | `out/` | no | `electron-vite build` |

## The imsg helper binary (Inc 9)

iMessage talks to a Swift helper (`imsg` — [github.com/openclaw/imsg](https://github.com/openclaw/imsg)) via JSON-RPC 2.0 over stdio. The helper handles `chat.db` reading, attributedBody parsing, attachment resolution, and the FSEvents watch loop — things Brief would otherwise need to reimplement.

### Install flow

`npm install` triggers `scripts/install-helper.cjs`, which installs every
pinned helper (`imsg`, `gog`, `wacli` and `slacrawl`) from its own `<name>.lock.json`. For imsg:

1. Reads `imsg.lock.json` for pinned `version`, `url`, `sha256`.
2. Skips on non-darwin (iMessage is macOS-only) or when `BRIEF_SKIP_IMSG_INSTALL=1`.
3. If `resources/imsg/.installed.json` matches the lock → fast-path no-op.
4. Downloads the zip with manual redirect following (GitHub release URLs bounce through 302s).
5. Verifies SHA-256. **Refuses to extract on mismatch.**
6. Extracts into `resources/imsg/` (universal binary + `imsg-bridge-helper.dylib` + two resource `.bundle` dirs).
7. `chmod +x` the binary, writes `.installed.json` manifest.

The script never fails `npm install` — a network blip leaves you with a non-functional iMessage connector and clear error in Settings, but everything else still works.

### Upgrading imsg

1. Pick a new release from [github.com/openclaw/imsg/releases](https://github.com/openclaw/imsg/releases).
2. Update `version` AND `sha256` in `imsg.lock.json` together. The sha256 is in the GitHub asset metadata's `digest` field, or compute manually: `curl -sL <url> | shasum -a 256`.
3. `npm run install:imsg`.
4. If the JSON-RPC schema changed, update `parseImsgMessage` / `ImsgMessage` types in `src/connectors/imessage/connector.ts` AND the `seeds/imsg-fixture/imsg-stub.sh` output to match. Run `npm test` to catch drift.
5. Commit `imsg.lock.json` (sha256 + version) — that's the trust anchor.

### Why this isn't an npm dep

imsg is a Swift binary, not a Node module. There's no NAPI bridge to it; the IPC is JSON-RPC stdio. Wrapping it in an `npm` package would be needless ceremony.

### Why the binary isn't in git

7MB universal Mach-O × every version bump = git history bloat. The sha256 + URL is the version pin; `git diff imsg.lock.json` is the upgrade audit trail.

## Dev app bundle (Inc 6 + Inc 9 follow-up)

`scripts/build-dev-app.sh` produces `Brief-Dev.app` at a SHARED, persistent location outside any worktree:

```
Default: $HOME/Library/Application Support/Brief-Dev/Brief-Dev.app
Override: BRIEF_DEV_APP_DIR=/some/path npm run dev
```

This matters because:

- macOS TCC keys grants on (bundle ID, path). Both are stable here. **Grant FDA once → persists across worktree switches.** It does not persist across a rebuild of the bundle, which re-signs it; see "A rebuilt bundle loses its grants" below.
- Conductor, AI agents, and parallel branches all share the same `Brief-Dev.app`. No per-worktree FDA prompts.
- Path is OUTSIDE Dropbox/iCloud/OneDrive. Sync clients corrupt code signatures (strip xattrs, alter byte order) and break FDA. The build script warns if `BRIEF_DEV_APP_DIR` resolves to a sync folder.
- macOS TCC keys grants on a stable bundle ID (`dev.briefapp.local`), not `com.github.Electron`. Without this every `npm run dev` would be a different "app" from macOS's perspective and grants wouldn't stick.
- `NSContactsUsageDescription`, `NSAppleEventsUsageDescription`, `NSCalendarsUsageDescription` and `NSCalendarsFullAccessUsageDescription` (macOS 14+) exist in `Info.plist` — without them the matching privacy prompt never fires and access is silently denied (`requestAccessForEntityType:` for Contacts, the full-access prompt for Calendar).
- The embedded `imsg` binary inherits the parent bundle's FDA grant (D0 hypothesis — verified on real hardware by the since-removed `inc9-d0-spike.sh` and by `e2e/increment-9.spec.ts`).

### Worktree behavior

Worktree A runs `npm run dev` → builds `$HOME/Library/Application Support/Brief-Dev/Brief-Dev.app` if it is missing → launches it with worktree A's code.
Worktree B runs `npm run dev` → finds the bundle up to date and leaves it alone → launches it with worktree B's code.

The bundle is only the Electron runtime; the app code always comes from the checkout that ran `npm run dev`. `build-dev-app.sh` skips an up-to-date bundle (right bundle ID, same Electron version as `node_modules`, every required `Info.plist` key, both helpers embedded), so its signature and every grant survive a worktree switch. A worktree on a different Electron version, a new required `Info.plist` key, or a missing helper re-signs the bundle and orphans the grants; see "A rebuilt bundle loses its grants" below. [WORKTREES.md](WORKTREES.md) has the steps for running a worktree's code in the bundle.

That's the intended behavior: one bundle at a time, one FDA grant, no fragmentation. If you genuinely need two co-existing dev bundles, set `BRIEF_DEV_APP_DIR` to a different path per worktree — but you'll then need to grant FDA to each separately.

### Signing order is load-bearing

Apple's documented pattern is **inside-out**: sign nested code first, outer bundle last. The build script:

1. Clones Electron.app → `$HOME/Library/Application Support/Brief-Dev/Brief-Dev.app`
2. Patches `Info.plist` (bundle ID, usage descriptions, executable name)
3. Renames `Contents/MacOS/Electron` → `Contents/MacOS/Brief-Dev`
4. Copies `resources/imsg/` → `Contents/Resources/imsg/`
5. **Strips** the imsg binary + dylib's upstream Developer ID signature (`codesign --remove-signature`). Without this, the upstream signature would be more-trusted than ad-hoc and `codesign --force --deep` would refuse to overwrite it — TCC would key on `com.steipete.imsg` instead of `dev.briefapp.local`, breaking the "one FDA grant" property.
6. Re-signs the imsg binary + dylib with ad-hoc (`codesign --force --sign -`).
7. Re-signs the parent bundle with `--force --deep --sign -`.

After step 7, `codesign -dvvv "$HOME/Library/Application Support/Brief-Dev/Brief-Dev.app/Contents/Resources/imsg/imsg"` should show `Signature=adhoc`, `TeamIdentifier=not set`. If it shows `TeamIdentifier=Y5PE65HELJ`, the strip step regressed.

### Idempotency

The script short-circuits when `Brief-Dev.app/Contents/Info.plist` already has the expected `CFBundleIdentifier` AND imsg is already embedded. The exception is when imsg is in `resources/imsg/` but missing from the bundle — in that case the script re-embeds imsg only (still skips the bundle-clone path).

### To fully nuke and rebuild

```bash
rm -rf "$HOME/Library/Application Support/Brief-Dev"
npm run build:dev-app
```

To also revoke macOS TCC grants:

```bash
tccutil reset AddressBook       dev.briefapp.local
tccutil reset SystemPolicyAllFiles dev.briefapp.local
tccutil reset Calendar          dev.briefapp.local
tccutil reset Reminders         dev.briefapp.local
tccutil reset AppleEvents       dev.briefapp.local
```

…then System Settings → Privacy & Security → Full Disk Access → `-` to remove the entry if it lingers.

## Launching the bundle (responsible-process rule — DO NOT BREAK THIS)

**`npm run dev` MUST launch the bundle via `/usr/bin/open`, not by spawning the executable directly.** macOS TCC walks the launch ancestry to find the *responsible process* for any privacy prompt. If `Brief-Dev.app` is spawned as a child of `node → npm → zsh → Terminal.app`, the grant lands on `com.apple.Terminal`, not `dev.briefapp.local`. The bundle never appears in System Settings → Privacy and `requestAccess` returns denied forever — even though the bundle has a valid `NSContactsUsageDescription` and an ad-hoc signature.

The launch chain:

```
package.json dev script
  → ELECTRON_EXEC_PATH=$PWD/scripts/dev-launch.cjs
  → electron-vite dev spawns the wrapper as if it were the electron binary
  → wrapper resolves any relative argv entry against process.cwd()
  → wrapper exec's: /usr/bin/open -W -n -a "<bundle>" --args --brief-env=… <entry>
  → LaunchServices spawns the bundle as a child of launchd
  → Brief-Dev.app is its OWN responsible process; TCC grants land on dev.briefapp.local
```

If you ever change `package.json` `dev` to call `electron-vite dev` without the wrapper, or set `ELECTRON_OVERRIDE_DIST_PATH` directly, **every connector permission breaks silently**.

Two consequences worth knowing:

- **No TTY for the bundle.** `open` launches it under launchd, so `console.*` goes to `~/Library/Logs/Brief-Dev/main.log` instead of the terminal. Tail it while developing:

  ```bash
  tail -F ~/Library/Logs/Brief-Dev/main.log
  ```

  [src/main/devBoot.ts](../src/main/devBoot.ts), the first import of `src/main/index.ts`, installs the redirect and writes a `[boot] pid=… cwd=… argv=…` line every launch so you can verify the env arrived. The workers' output lands there too, one line at a time under `[backfill:out]` / `[backfill:err]` (likewise `retrieval`, `reader`, `media`), each cut to 500 characters.

- **Env vars from the calling shell do NOT propagate** through `open`. `scripts/dev-launch.cjs` forwards a curated allowlist via `--brief-env=KEY=VALUE` argv flags; [src/main/devBoot.ts](../src/main/devBoot.ts), the first import of `src/main/index.ts`, parses them into `process.env` before any other module of the main bundle evaluates (only external packages and the chunks shared with the workers run earlier, and none of them reads `process.env` at load; `tests/mainComposition.test.ts` pins the import order). To add a new dev env var, append it to the `FORWARD` list in the wrapper.

### Dev/prod discriminator (use `BRIEF_DEV_PROJECT_DIR`, not `app.isPackaged`)

`Brief-Dev.app`'s `Contents/MacOS/Brief-Dev` is renamed off the stock `Electron` executable name, so Electron treats the bundle as packaged. `app.isPackaged` returns **TRUE** in dev. The reliable check is `process.env.BRIEF_DEV_PROJECT_DIR` (set by the launcher, absent in real packaged builds). `isDevBuild` ([src/main/env.ts](../src/main/env.ts)), the log redirect and the boot-time TCC sanity check ([src/main/devBoot.ts](../src/main/devBoot.ts)) all key on this.

The imsg path resolver (`resolveImsgBinaryPath`) is the one exception: it uses `app.isPackaged` and that branch still resolves correctly because `build-dev-app.sh` embeds imsg at `Contents/Resources/imsg/` in the dev bundle, matching the production layout.

## First-time permission grants (the canonical recipe)

This is what each build of Brief-Dev.app needs once. A rebuild of the bundle orphans every grant (see "A rebuilt bundle loses its grants" below), so repeat these after one. Do them in this order from a clean state.

### 1. Apple Contacts (programmatic prompt)

1. `npm run dev` — wait for `tail -F ~/Library/Logs/Brief-Dev/main.log` to show `[boot]`
2. In Brief-Dev → **Settings → Apple**, then **Connect** on Contacts under *This Mac*
3. The OS prompt fires; click **Allow**
4. Verify: `sqlite3 ~/Library/Application\ Support/com.apple.TCC/TCC.db "SELECT client FROM access WHERE service='kTCCServiceAddressBook';"` returns `dev.briefapp.local` and NOT `com.apple.Terminal`
5. Log line: `[contacts-connect] post-status=authorized mapped=granted`

### 2. Full Disk Access (manual add — covers Notes, iMessage, future Apple Mail)

FDA does not have a programmatic prompt. The user must add the bundle by hand.

1. Open **System Settings → Privacy & Security → Full Disk Access**
2. Click `+`, hit `Cmd+Shift+G`, paste:

   ```
   /Users/<you>/Library/Application Support/Brief-Dev/Brief-Dev.app
   ```

   Click **Open**, then toggle the entry **on**.
3. Quit Brief-Dev (Cmd+Q), then `npm run dev` to relaunch — FDA is checked at process boot.
4. Verify in the log: `[FDA] probe result=granted` and `[FDA] boot eval: state changed denied → granted`
5. The same grant covers the embedded imsg helper (it inherits Brief-Dev's TCC identity via the inside-out signing).

### 3. After granting in Settings, connect each FDA-gated connector

1. **Settings → Apple Notes → Connect** → backfill runs, log shows `[brief-worker] generated`
2. **Settings → iMessage → Connect** → log shows `[imsg]` JSON-RPC traffic (no more `authorization denied` errors)

### If FDA shows as "on" in Settings but the log still says `probe result=denied`

macOS 26.x has a flaky-FDA bug for ad-hoc signed apps. Run:

```bash
tccutil reset SystemPolicyAllFiles dev.briefapp.local
```

Then remove the existing Brief-Dev entry from System Settings → FDA entirely (`-` button) and **re-add via the `+` button using `Cmd+Shift+G` and pasting the bundle path** (Step 2 above). Toggling an existing entry off→on without removing it does not reliably refresh TCC's cached decision. This is the single biggest "permissions look granted but don't work" trap; we hit it during the Inc 9 follow-up investigation on 2026-05-11.

### 4. Apple Calendar (programmatic prompt, Full Access)

1. In Brief-Dev → **Settings → Apple Calendar → Connect**
2. The OS prompt fires; choose **Full Access**. "Add Events Only" lets Brief write but not read, so no event ever arrives.
3. Verify in `main.log`: `[backfill] done … apple-calendar: N content, M contacts` with N above zero. The connector's own lines (`[calendar] fetch … raw=N`, or `[calendar] refused … status=…` without full access) come from the backfill worker and appear in `main.log` prefixed `[backfill:out]` or `[backfill:err]`.

The prompt needs `NSCalendarsFullAccessUsageDescription` in Info.plist on macOS 14 and newer; `scripts/build-dev-app.sh` sets it.

### A rebuilt bundle loses its grants

`scripts/build-dev-app.sh` signs Brief-Dev.app ad-hoc, and an ad-hoc signature's only identity is its cdhash. macOS stores each TCC grant with a code requirement of `cdhash H"…"`, so any rebuild of the bundle (an Electron upgrade, a new Info.plist key, `rm -rf` and rebuild) orphans the Contacts, Calendar and Full Disk Access grants made against the old build. Nothing errors: the old row stays in TCC.db with `auth_value=2`, `preferences.json` still says `granted`, and the API reports not determined. On 2026-09-13 this left Calendar "connected" with 0 events for months (docs/designs/calendar-data.md, Findings).

Diagnose it by comparing the requirement a grant was stored with against the bundle's current one:

```bash
S=$(mktemp -d)
sqlite3 "$HOME/Library/Application Support/com.apple.TCC/TCC.db" \
  "SELECT service || ' ' || hex(csreq) FROM access WHERE client='dev.briefapp.local';" |
while read -r svc hex; do
  echo "$hex" | xxd -r -p > "$S/r"; echo "$svc: $(csreq -r "$S/r" -t)"
done
codesign -d -r- "$HOME/Library/Application Support/Brief-Dev/Brief-Dev.app" 2>&1 | tail -1
```

A service whose `cdhash` differs from the bundle's `designated => cdhash` line is orphaned. Recover by repeating steps 1, 2 and 4 above: Connect Apple Contacts and Apple Calendar again, and remove and re-add the Full Disk Access entry.

## Google Cloud OAuth client (Gmail, Google Calendar, Google Contacts and Google Drive)

Gmail is the first network connector. Brief talks to Google directly over HTTPS
(no SDK) and needs an OAuth client of type **Desktop app** from a Google Cloud
project you own. One-time setup, ~10 minutes:

1. https://console.cloud.google.com → create a project (e.g. "Brief Dev").
2. **APIs & Services → Library** → enable Gmail API, Google Calendar API and
   People API. Each service reports its own API-disabled error without
   changing the other sources' retained data.
3. **Google Auth Platform → Get started** (this is the OAuth consent screen):
   app name, your support email, user type, contact email, agree to the
   User Data Policy.
   - **User type: try Internal first.** It is only offered when your account is
     on a Google Workspace domain. Internal apps skip verification and never
     expire refresh tokens.
   - Consumer Gmail accounts can only pick **External**. In *Testing* publishing
     status Google then (a) caps the app at 100 test users and (b) **expires
     refresh tokens every 7 days** — Brief shows "Reconnect needed" and you sign
     in again. Publishing an External app that requests `gmail.readonly` (a
     *restricted* scope) requires Google verification plus a paid CASA Tier 2
     audit; that is a distribution decision, not a dev-setup step.
4. **Data Access → Add or remove scopes** → paste
   `https://www.googleapis.com/auth/gmail.readonly`,
   `https://www.googleapis.com/auth/gmail.compose` and
   `https://www.googleapis.com/auth/calendar.readonly`,
   `https://www.googleapis.com/auth/contacts.readonly`, `openid` and `email` →
   Update → Save. The Gmail, Calendar and Contacts read scopes are read-only;
   `gmail.compose` lets Brief create, save, delete and send the Gmail drafts the
   user writes in Brief (Gmail compose), and like `gmail.readonly` it is a
   *restricted* scope. Leave it out and Google drops it from every consent
   silently, so no account can send. OpenID/email verify
   the account even when only Contacts is granted. The three sources share one
   encrypted credential; the consent screen may grant only some services.
   Existing credentials require an explicit Add Google Contacts and never
   silently enable this source. Brief never uses `include_granted_scopes`.
5. **Audience → Test users → Add users** → your address → Save. Reload the page
   and confirm the address is listed — the console's Save button has been seen
   to not register on the first click, and a missing test user produces
   `Error 403: access_denied … has not completed the Google verification process`
   at consent time.
6. **Clients → Create client → Desktop app** → copy the client ID and secret into
   `.env`:
   ```
   BRIEF_GMAIL_OAUTH_CLIENT_ID=….apps.googleusercontent.com
   BRIEF_GMAIL_OAUTH_CLIENT_SECRET=GOCSPX-…
   ```
   Google requires the secret at token exchange even with PKCE and documents
   desktop-app secrets as non-secret; `.env` is gitignored and is the same
   place `ANTHROPIC_API_KEY` lives. Tokens are the only secret at rest and are
   encrypted with Electron `safeStorage` (`<userData>/connector-state/gmail-tokens.bin`).
   A git worktree with no `.env` of its own loads the main checkout's (the
   boot log says `[env] no .env in this worktree; loaded …`). Putting a `.env`
   in the worktree replaces that file entirely; the two are never merged.

For Google Drive, enable the **Google Drive API** in the same Cloud project and
add `https://www.googleapis.com/auth/drive.readonly` under **Google Auth
platform → Data Access**. Drive access is requested only when the user chooses
Google Drive in Brief Settings. The scope is restricted, so a public release
needs Google's verification; test users can use a Testing consent screen.
Enable the **Google Slides API** and **Google Sheets API** in that project to
allow first-slide and first-tab previews. Those read methods accept the same
`drive.readonly` scope. If an organization's Google Workspace policy blocks the
app, an administrator can allow its OAuth client under **Security → Access and
data control → API controls → Manage App Access**. The Workspace step is only
needed when that organization restricts app access. File bodies are not
imported or written to disk; previews fetch bounded bytes into memory only.
Online Search sends the typed query to Google.

Probe the real API before trusting any assumption about response shapes:

```bash
npm run probe:gmail
```

It prints a consent URL, waits on `127.0.0.1:<port>/callback`, then exercises
token exchange, `getProfile`, `messages.list`, a 50-part batch, `history.list`
with a stale id, a refresh, and a deliberately bad refresh, writing raw
responses (tokens stripped) to `seeds/gmail-fixture/probe/` (gitignored). The
2026-09-10 run is what `src/connectors/gmail/__fixtures__/batch-response.txt`
was derived from — see the README next to it.

Probe Google Calendar the same way before changing the Calendar connector's
walk or catch-up (openspec/changes/archive/2026-09-19-google-calendar-source-storage, design
decision 5):

```bash
npm run probe:google-calendar
```

For the Google Contacts source-card flow, build the app and use an isolated
profile through the shared dev bundle. The opt-in real-account test waits for
Google consent, imports only saved contacts using the read-only People API,
then prints aggregate evidence without card values or tokens:

```bash
npm run build:test     # a plain `npm run build` has no development switches, so the QA names would be removed
npm run build:dev-app  # output must say "skipping" to preserve TCC grants
BRIEF_GOOGLE_CONTACTS_QA=1 npx playwright test e2e/qa-real-google-contacts.spec.ts
```

This test never migrates the normal Brief profile and never edits Google
contacts. A missing People API grant, OAuth scope or nonempty saved-contact
corpus blocks the live acceptance gate.

It asks for both read-only scopes, then reads the calendar list, the primary
calendar, two pages of events, change queries with `updatedMin` at several
ages, and the series masters of cancelled occurrences. Every call is a GET.
Cancel one occurrence of a test series in Google Calendar by hand first: the
probe cannot write and needs a cancellation to observe. Raw responses go to
the gitignored `seeds/google-calendar-fixture/probe/`; `summary.json` there
holds aggregates only (counts, key names, booleans), which are what belong in
`docs/validation/google-calendar-source-storage.md`.

Dev-bundle note: macOS keys the "Brief-Dev Safe Storage" Keychain item on the
bundle's signature. `scripts/build-dev-app.sh` is idempotent, but a rebuild
that changes the signature (Electron upgrade) makes `decryptString` fail; Brief
treats that as "no tokens" and asks you to Connect again.

## Cloud Ask keys

Claude, LLM API, OpenRouter and OpenAI use a key from Settings › Search and Assistant › AI provider or from Brief's
environment. Choose one provider there; Ask, priority matching and group suggestions all use it:

- **Claude:** an Anthropic key, from https://console.anthropic.com/settings/keys
  (`ANTHROPIC_API_KEY` in the environment).
- **LLM API (llmapi.ai):** from https://app.llmapi.ai/dashboard/get-started
  (`LLMAPI_API_KEY`). Then pick "LLM API (llmapi.ai gateway)" in Settings ›
  AI provider; the model list there is llmapi.ai's public list (tool-capable text
  models only), and an empty choice means `DEFAULT_LLMAPI_MODEL`, currently
  `gpt-6-sol` (`BRIEF_LLM_MODEL_LLMAPI` overrides it).
- **OpenRouter** uses `z-ai/glm-5.3` by default. Select another text model from the dropdown in Settings › AI provider. Create a key on the [OpenRouter key page](https://openrouter.ai/keys). Paste it in Settings › AI provider and click Save. To supply the key through the environment, set `OPENROUTER_API_KEY`.
- **OpenAI:** an OpenAI key, from https://platform.openai.com/api-keys (`OPENAI_API_KEY`). Ask uses `gpt-6-sol` by
  default; priority matching uses `gpt-6-luna` through OpenAI's Decisions API when the account has it.

A saved key is encrypted with `safeStorage` in
`<userData>/connector-state/ask-keys.bin` (`src/main/askKeys.ts`), applies to
the next question without a restart, wins over the environment's key, and is
never shown again or sent to the window. Removing it falls back to the
environment's. A packaged build reads no `.env`, so there a saved key is the
only kind. In development `.env` (template `.env_local_template`) still works;
a linked worktree without its own `.env` uses the main checkout's.

A selected cloud backend with no key is refused before anything is sent; it
never answers on another backend. To check the gateway's wire format after a
change, run `npx vite-node scripts/probe-llmapi.ts` (synthetic prompts only).

## Local Ask model: Bonsai on llama-server

Ask's local backend (Settings → Ask → "Bonsai (llama.cpp on this Mac)") talks
to a `llama-server` on this Mac. On macOS there are two ways to have one
(openspec `self-contained-mac-install` D5, which reverses
`replace-ollama-ask-with-bonsai`'s never-start rule on macOS only):

- **Brief manages it.** Brief ships the pinned Prism build below
  (`llama-prism.lock.json`, `resources/llama-prism/` in dev, Contents/Resources
  when packaged). When no server answers at the configured address, Settings ›
  Ask offers to download the pinned GGUF (about 7.2 GB, from Hugging Face hosts
  only, resumable, sha256-verified) into `<userData>/models/bonsai/`, or to use
  a copy already at `~/Models/Ternary-Bonsai-2-27B/Ternary-Bonsai-2-27B-PQ2_0.gguf`
  after verifying it. Brief then starts its own `llama-server` on a free
  loopback port while Bonsai is the selected backend and stops it when another
  backend is chosen or Brief quits (`src/main/localAskModel.ts`). It never
  restarts it in a loop.
- **You run it yourself**, as below. A server that already answers is used as
  is and never stopped by Brief. Setting `BRIEF_LLM_LLAMACPP_URL` says the
  server at that address is yours: Brief then only reads its health, even
  while it is down, and never offers a download or starts its own. On Windows
  this is the only way.

Search embeddings no longer need a separate Ollama either: see `docs/search.md`.

The manual steps:

Ternary Bonsai 2 27B uses ternary GGUF types (`PQ2_0`, `PTQ1_0`) that only
[PrismML's llama.cpp fork](https://github.com/PrismML-Eng/llama.cpp) runs.
Ollama, LM Studio and stock llama.cpp either reject the file or load it and
produce garbage. Tested on 2026-09-25 with release `prism-b10735-842b188` and
`Ternary-Bonsai-2-27B-PQ2_0.gguf` (7.21 GB, sha256 `3907dc16…2ec1`), which is the
packing Prism measures on Apple Silicon.

```bash
mkdir -p ~/Models/Ternary-Bonsai-2-27B/llama-prism && cd ~/Models/Ternary-Bonsai-2-27B
curl -L -o Ternary-Bonsai-2-27B-PQ2_0.gguf https://huggingface.co/prism-ml/Ternary-Bonsai-2-27B-gguf/resolve/main/Ternary-Bonsai-2-27B-PQ2_0.gguf
curl -L -o llama-prism.tar.gz https://github.com/PrismML-Eng/llama.cpp/releases/download/prism-b10735-842b188/llama-prism-b10735-842b188-bin-macos-arm64.tar.gz
tar -xzf llama-prism.tar.gz -C llama-prism --strip-components=1
```

Compare both files with the digests their pages publish (`shasum -a 256`).
Then start the server and leave it running while you use Ask:

```bash
~/Models/Ternary-Bonsai-2-27B/llama-prism/llama-server -m ~/Models/Ternary-Bonsai-2-27B/Ternary-Bonsai-2-27B-PQ2_0.gguf -ngl 99 -fa on -c 65536 --jinja --port 8080
```

- **Address.** Brief expects `http://127.0.0.1:8080`. For another port, set
  `BRIEF_LLM_LLAMACPP_URL` in `.env` (it is also forwarded by
  `dev-launch.cjs`). Only loopback hosts are accepted.
- **Context.** Each search or list result is about 12k tokens, and a tool loop
  reached 39k tokens in the benchmark. `-c 65536` leaves room for that.
- **Settings.** Settings reads `/health` and shows one of three states: ready,
  loading the model, or not running.
- **Speed.** On an M1 Pro (32 GB), prefill ran at about 50–60 tokens/s and
  generation at about 10 tokens/s. A median answer took about 6.5 minutes,
  against 18 s on Claude, and a heavy email question ran past 20 minutes.
  Re-measure with `npx vite-node scripts/bench-ask-local.ts -- --backends
  anthropic,llama`. Add `--profile <COPY of brief.db>` to run on a copy of your
  profile; the script refuses the live one.
- **KNOWN_ISSUES.** Check the model repo's KNOWN_ISSUES.md before changing the
  request in `src/llm/providers/llamacpp.ts`.

## Production packaging

`npm run package:mac` builds `~/Library/Caches/Brief/package/Brief-<version>-arm64.dmg`
(or under `BRIEF_PACKAGE_OUTPUT`), an installable Brief.app (`com.briefapp.app`)
for another Apple Silicon Mac (openspec `self-contained-mac-install`). It never
builds inside a synced folder: the Dropbox, iCloud Drive and OneDrive file
providers tag new folders with attributes that `codesign --verify --strict`
rejects as detritus, so the script refuses such an output. It never builds, re-signs or moves
the dev bundle; it checks that Brief-Dev.app's CDHash is unchanged.

**One-time: a signing certificate on the Mac that builds.** The DMG is signed
with a self-signed certificate rather than a Developer ID, so that macOS
grants and the "Brief Safe Storage" Keychain item survive installing a newer
build (an ad-hoc signature's only identity is its cdhash; see "A rebuilt
bundle loses its grants"). The Mac that installs the DMG needs nothing.

1. Keychain Access › Certificate Assistant › Create a Certificate…: Name
   `Brief Local Signing`, Identity Type *Self Signed Root*, Certificate Type
   *Code Signing*.
2. Open the new certificate, Trust › Code Signing: *Always Trust*. It must be
   listed by `security find-identity -v -p codesigning`.
3. Export it with its private key (.p12) to your password manager. A new
   certificate means a new identity: every Mac that installed the old one
   asks for its grants again and must sign in to every account again.

**Build:**

Prepare the [WhatsApp helper source](#whatsapp-helper-source).

```bash
CSC_NAME="Brief Local Signing" npm run package:mac
```

The script refuses without `CSC_NAME` or with an identity the Keychain does
not list. It loads this checkout's `.env` and runs `electron-vite build` with
`BRIEF_PACKAGE_OAUTH=1`, which compiles the Google OAuth client
(`BRIEF_GMAIL_OAUTH_CLIENT_ID`/`_SECRET`) and the Microsoft client ID into the
main bundle (`src/main/builtInConfig.ts`; an environment value still wins at
run time). No other `.env` value is built in. An ordinary `npm run build`
carries none. The build never has development switches: the script removes
`BRIEF_BUILD_DEV_SWITCHES` from its environment first (see
[environment rules](agent-reference/environment.md)). Then it runs `electron-builder --mac dmg --arm64 --publish
never` and fails on the first miss:

- `codesign --verify --deep --strict`;
- a certificate-leaf designated requirement, never a cdhash;
- one signing authority across every helper Mach-O in `Contents/Resources`
  (imsg, gog, wacli, slacrawl, ollama, llama-prism and the two Apple
  bindings);
- both personal-information entitlements from `build/entitlements.mac.plist`;
- `Contents/MacOS/Brief --brief-smoke` exits 0, so better-sqlite3,
  sqlite-vec and the Contacts and Calendar bindings load from the package
  (`src/main/smokeBoot.ts`; the bindings resolve through
  `src/shared/node/nativeBinding.ts` in main and the backfill worker);
- the same run, started with `--brief-env=BRIEF_DEV_PROJECT_DIR=…` and
  `BRIEF_GOG_BINARY` present, prints `[smoke] development-switches off`, so
  the package ignores the argument and removed the name;
- no Anthropic or LLM API key and no Google token in `app.asar`.

Anyone holding the DMG can read the built-in OAuth clients. Google calls a
desktop client's secret non-secret, the Testing-mode app admits only its
listed test users, and the Microsoft client is public. Do not publish the
DMG. Developer ID signing, notarization and auto-update remain in TODOS.md.

### WhatsApp helper source

Both desktop package commands include the corresponding source for their
bundled `wacli` binary. The commands check the source archive SHA-256 in
[`wacli.lock.json`](../wacli.lock.json) before they build a package. The
installer includes the source and license notices in its `wacli-source`
resources.

**Prepare the source archives**

1. Use Python 3.12 or later, Git, Node.js, and authenticated GitHub CLI access
   to the pinned helper fork. Use the Go toolchain in the helper's `go.mod`.
2. From the Brief checkout, prepare the archive for the platform you package:

   ```sh
   python3 scripts/prepare-wacli-source.py darwin-arm64
   python3 scripts/prepare-wacli-source.py win32-arm64
   ```

   Use a GitHub CLI configuration with read access to `mmarco/brief-wacli`. Each binary release also carries its original source input. The preparation script verifies that input against the release lock before vendoring dependencies. The archives are staged under `release/wacli-sources/`. You can
   copy a staged archive to the same path on the package machine.
3. Run the package command. The output directory contains the installer, a
   versioned source archive, and an installer-specific `.source.md` file.
4. When you distribute an installer, place the source archive beside it at
   no extra charge. Use the installer and source links from `.source.md` on
   the download page. If the host uses a different path for either file, use
   its actual download URL. Check access as a recipient of the installer.

If you change a helper pin, prepare a new archive with `--candidate`. Review
its source and build instructions. Record its SHA-256 in the matching
`sourceArchiveSha256` field. Run the preparation command again without
`--candidate` to verify the pin. For the Mac pin, also record the SHA-256
of the executable from the verified release archive before Brief re-signs it.
Keep the matching source available for each installer you distribute.

### Installing on another Mac

1. Copy the DMG over and drag Brief to Applications. The first open is
   blocked because the app is not notarized: System Settings › Privacy &
   Security › Open Anyway, once.
2. Brief opens on Setup with an empty profile (openspec `first-run-setup`).
   Nothing carries over from the other Mac: connect each account again.
3. **Google is a Testing-mode app.** In the Google Cloud console (Audience ›
   Test users), list every Google address you will add before signing in.
   Google ends each sign-in about every 7 days, and Brief then shows
   Reconnect needed.
4. Save a cloud key in Settings › AI provider, or download the local model there.
   The search model and the local model run on runtimes inside Brief.app.

To install a newer build, replace Brief.app with the new DMG's copy. The
grants and saved credentials stay as long as the same certificate signed it.

## Automated tests

```
npm test                  → full Vitest unit/integration suite (system Node ABI)
npm run test:latency      → the *.latency.test.ts files npm test skips, one at a time (BRIEF_LATENCY=1)
npm run test:e2e          → playwright tests (Electron ABI)
npm run test:e2e:parallel → full suite: two audited delivery workers, then serial foreground and real projects
npm run test:e2e:targeted → changed-branch fixture specs; repeat --spec=e2e/<name>.spec.ts for explicit smoke files
npm run test:e2e:shard    → one duration-balanced serial fixture shard on an isolated runner
npm run test:e2e:merge    → validate complete matching shard directories before merging their fixture reports
npm run check:new-source-kind → scratch thirteenth-kind typecheck proof (runs separately from npm test)
```

Targeted E2E compares the branch and uncommitted files with `origin/main` (or
`--base <ref>`), always includes QA Quick, and selects gate specs by changed
specs/helpers, production names and IPC calls, source fixtures and renderer
routes, including transitive test helpers. Changes to shared hubs select the
full fixture gate. Use `--explain` for selection reasons; `--workers=1` is a
serial diagnostic, while the default of two applies only to audited delivery
files. Foreground stays serial and higher counts are refused. Preparation runs
once; `--no-build` requires unchanged prepared source/resources. Focused runs
never replace complete pre-merge verification. Run broad gates after review and
code freeze, then repeat checks affected by later edits. See [runtime commands
and measured limits](validation/electron-test-runtime.md) and AGENTS.md and the validation reference.

Some legacy e2e tests remain `test.skip`. They assert against a rich
multi-source corpus that seed mode used to supply; the per-connector fixtures
that replaced it do not supply that corpus. Report actual skips from each run.
The `BRIEF_E2E_CORPUS=1` fixture corpus that would unskip them is designed and
deferred — see TODOS.md P1 and decision `dec-fc53dd1d`.

### iMessage in tests

Three layers:

1. **Mocked subprocess** — `src/connectors/imessage/imsg-client.test.ts` injects a fake `ChildProcess`-shaped object. Tests the JSON-RPC framer, capability gate, crash + restart, subscription cleanup. Fast (~10ms).
2. **Real fixture stub** — `src/connectors/imessage/fixture-integration.test.ts` spawns the real `seeds/imsg-fixture/imsg-stub.sh` through the real `ImsgClient`. Catches schema drift between fixture output and the connector's `ImsgMessage` type. Slightly slower (~40ms).
3. **Real binary** — `npm run dev` with `BRIEF_IMESSAGE_FIXTURE` unset uses `resources/imsg/imsg` against the user's actual `chat.db`. Requires Full Disk Access. `e2e/increment-9.spec.ts` verifies TCC inheritance.

### Why the fixture matters

The fixture lets the CI loop and any laptop without a granted-FDA `chat.db` run the iMessage tests end-to-end. It's just a bash script — no extra runtime — and the JSON-RPC schema is contained in one place so a real-binary schema change can be ported into the fixture in minutes.

### Running the fixture path manually

```bash
BRIEF_IMESSAGE_FIXTURE=1 npm run dev
```

Settings → iMessage → Connect should succeed without an FDA prompt, populate the index with the four fixture messages, and surface "Connected" on the status pill.

## Common failures

| Symptom | Cause | Fix |
|---|---|---|
| `npm test` stops with `[check-install] node_modules does not match package-lock.json: …; run npm ci` | `node_modules` is older than `package-lock.json` (typically a worktree after merging `main`); `scripts/check-install.cjs` runs in `pretest` | `npm ci`, then re-run. See [WORKTREES.md](WORKTREES.md) |
| iMessage row in Settings says "imsg helper not installed" | `scripts/install-helper.cjs` didn't run or failed | `npm run install:imsg` and check the output |
| Gmail row says the gog helper is missing | same, for the gog helper | `npm run install:gog` and check the output |
| `[install-helper:<name>] sha256 mismatch` | the lock file is out of date or the download was tampered | Verify the upstream release sha256 manually; update the lock file if the release is legitimate |
| `[install-helper:gog] artifact darwin-x64 has no sha256` | Intel digest not yet pinned in `gog.lock.json` | Pull it from the release's `checksums.txt` and fill it in; the installer refuses to download an unpinned binary |
| `[build-dev-app] resources/<name>/<bin> missing` | install-helper.cjs didn't run before build-dev-app.sh | The `predev` script handles ordering automatically; if running scripts manually, run them in: install:helpers → build:dev-app |
| `codesign -dvvv` shows imsg `TeamIdentifier=Y5PE65HELJ` | Strip step regressed | Re-read `scripts/build-dev-app.sh`; the strip + re-sign must happen BEFORE the parent bundle's `--force --deep` |
| `[build-dev-app] ERROR: node_modules/electron/dist/Electron.app not found` | Electron 42+ does not download its binary during `npm install`, and the postinstall download failed or was skipped | `npm run install:electron`, then re-run |
| `NODE_MODULE_VERSION` mismatch loading `brief-apple-contacts-native`, `brief-apple-calendar-native` or `node-mac-permissions` | The node-gyp bindings were built against a previous Electron's headers | `npm run rebuild:electron` (`predev` and `pretest:e2e` run it). better-sqlite3 13 is prebuilt Node-API and never needs this |
| Apple Calendar shows "Calendar import failed" or Contacts shows `contacts-unavailable` right after Connect, with no error in `main.log`, while access is granted | A binding built before its `.mm` gained a function (`native.x is not a function` inside the backfill worker) | Quit Brief-Dev, `npm run rebuild:electron` (it prints `rebuilding (…)` for the stale binding), relaunch. `npx vitest run tests/nativeBindings.test.ts` names any stale binding |
| Dev app still runs the old Electron (and its old Node) after an upgrade | A Brief-Dev.app cloned from the previous `Electron.app` | `npm run build:dev-app`: the script compares the bundle's `CFBundleVersion` with `node_modules/electron` and rebuilds on a mismatch |
| imsg JSON-RPC parse errors in logs | imsg upstream schema changed | Compare current imsg `--version` output against `imsg.lock.json` version; update `ImsgMessage` type + fixture stub to match |
| FDA modal keeps appearing after grant; `[FDA] probe result=denied` despite green toggle | macOS 26.x cached a stale "denied" decision for the ad-hoc CDHash; toggling existing entry doesn't refresh | `tccutil reset SystemPolicyAllFiles dev.briefapp.local`, remove the entry from System Settings → FDA via `-`, re-add via `+` + `Cmd+Shift+G` paste of `$HOME/Library/Application Support/Brief-Dev/Brief-Dev.app`, toggle on, relaunch. See "First-time permission grants" above. |
| Bundle not at the shared path | A script set `BRIEF_DEV_APP_DIR` or someone wrote `dist-dev/` locally | The build script now hard-fails on any worktree path. Unset `BRIEF_DEV_APP_DIR`, `rm -rf "$HOME/Library/Application Support/Brief-Dev"`, then `npm run dev`. Never let the bundle live inside a worktree. |
| Permissions silently denied; log shows the bundle launched | `package.json` `dev` script was edited and no longer sets `ELECTRON_EXEC_PATH=$PWD/scripts/dev-launch.cjs` | Restore the wrapper. Without `open -W -n -a`, TCC attributes prompts to Terminal. See "Launching the bundle" above. |
| Settings shows Contacts denied; System Settings → Contacts shows **Terminal** but not Brief-Dev | TCC attributed the prompt to Terminal because someone broke the `scripts/dev-launch.cjs` wrapper chain. | Restore `ELECTRON_EXEC_PATH=$PWD/scripts/dev-launch.cjs` in `package.json` dev script. Then `tccutil reset AddressBook com.apple.Terminal` to clean up the leaked grant. See "Launching the bundle" above. |

## Recovering from a pre-launcher TCC grant (one-time, pre-`dev-launch.cjs`)

If you ever ran `npm run dev` before `scripts/dev-launch.cjs` shipped (pre-2026-05-11), your TCC database has a leaked grant for `com.apple.Terminal`. Clear it once:

```bash
# Confirm the leaked Terminal grant exists
sqlite3 ~/Library/Application\ Support/com.apple.TCC/TCC.db \
  "SELECT service, client, auth_value FROM access WHERE service='kTCCServiceAddressBook';"

# Revoke leaked grants
tccutil reset AddressBook  com.apple.Terminal
tccutil reset AddressBook  dev.briefapp.local

# Purge any stale in-worktree LaunchServices registrations
LSREG=/System/Library/Frameworks/CoreServices.framework/Versions/A/Frameworks/LaunchServices.framework/Support/lsregister
"$LSREG" -kill -r -domain local -domain user
"$LSREG" "$HOME/Library/Application Support/Brief-Dev/Brief-Dev.app"

# Confirm exactly one path is registered for dev.briefapp.local
"$LSREG" -dump | awk '/^path:/{p=substr($0, index($0,$2))} /identifier:.*dev.briefapp.local/{print p}' | sort -u
```

After this, follow the canonical "First-time permission grants" recipe above.

## Isolated SQLite/Nomic feasibility probe (removed)

The increment-1 feasibility harness (`src/validation/search/`, the
`probe:search-*` scripts) was removed by refactor-reliability-foundation;
production search is the sqlite-rag-mcp port (`src/db/rag/`). Its measured
evidence stays in `docs/designs/sqlite-nomic-feasibility.md`, and real-profile
search checks use `e2e/qa-real-basic-search.spec.ts`.
