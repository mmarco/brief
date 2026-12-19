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

Cold repair needs network access to download missing helpers from public releases. It never signs in, installs machine-wide tools, edits agent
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

`npm run package:win:arm64:dir` stages `release/windows-arm64/win-arm64-unpacked`. `npm run package:win:arm64` builds the local per-user NSIS installer in `release/windows-arm64`. Both explicitly target ARM64, verify resource/native layout, disable signing/publication, and force a filter supported by the pinned NSIS decoder. Inspected legacy packaging tools use their separately recorded x86 compatibility processes. See [acceptance and exact hashes](validation/windows-packaging.md).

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
│    - rebuild-native.cjs  │  │                          │
│      (install-app-deps)  │  │ then electron-vite dev   │
│                          │  │ against the embedded     │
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
| imsg helper binary | `resources/imsg/` | no | `scripts/install-helper.cjs imsg` |
| imsg version + sha256 | `imsg.lock.json` | **yes** | hand-edited at upgrade time |
| Dev app bundle | `$HOME/Library/Application Support/Brief-Dev/Brief-Dev.app` (SHARED, never `dist-dev/`) | no | `scripts/build-dev-app.sh` |
| Production app bundle | `release/` | no | `electron-builder` |
| imsg fixture stub | `seeds/imsg-fixture/imsg-stub.sh` | **yes** | hand-written |
| Vite output | `out/` | no | `electron-vite build` |
| Brief-owned Chrome profile (browser-session path) | `<userData>/browser-profile/`, mode 0700 | no | Brief, at the first browser sign-in; deleted when no account of any provider stays connected |

## The imsg helper binary (Inc 9)

iMessage talks to a Swift helper (`imsg` — [github.com/openclaw/imsg](https://github.com/openclaw/imsg)) via JSON-RPC 2.0 over stdio. The helper handles `chat.db` reading, attributedBody parsing, attachment resolution, and the FSEvents watch loop — things Brief would otherwise need to reimplement.

### Install flow

`npm install` triggers `scripts/install-helper.cjs`, which installs every
pinned helper (`imsg`, `reader-media` and `ollama`,
`KNOWN_HELPERS`) from its own `<name>.lock.json`. No source helper other than
`imsg` remains. For imsg:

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
- `NSAppleEventsUsageDescription` exists in `Info.plist`. Without it the Apple events prompt never fires and access is silently denied. Apple Mail, Notes, Contacts and Calendar read iCloud in the Brief-owned Chrome and need no macOS grant.
- The embedded `imsg` binary inherits the parent bundle's FDA grant (D0 hypothesis — verified on real hardware by the since-removed `inc9-d0-spike.sh` and by `e2e/increment-9.spec.ts`).

### Worktree behavior

Worktree A runs `npm run dev` → builds `$HOME/Library/Application Support/Brief-Dev/Brief-Dev.app` if it is missing → launches it with worktree A's code.
Worktree B runs `npm run dev` → finds the bundle up to date and leaves it alone → launches it with worktree B's code.

The bundle is only the Electron runtime; the app code always comes from the checkout that ran `npm run dev`. `build-dev-app.sh` skips an up-to-date bundle (right bundle ID, same Electron version as `node_modules`, every required `Info.plist` key, the `imsg` helper embedded), so its signature and every grant survive a worktree switch. A worktree on a different Electron version, a new required `Info.plist` key, or a missing helper re-signs the bundle and orphans the grants; see "A rebuilt bundle loses its grants" below. [WORKTREES.md](WORKTREES.md) has the steps for running a worktree's code in the bundle.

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
tccutil reset SystemPolicyAllFiles dev.briefapp.local
tccutil reset AppleEvents       dev.briefapp.local
```

…then System Settings → Privacy & Security → Full Disk Access → `-` to remove the entry if it lingers.

## Launching the bundle (responsible-process rule — DO NOT BREAK THIS)

**`npm run dev` MUST launch the bundle via `/usr/bin/open`, not by spawning the executable directly.** macOS TCC walks the launch ancestry to find the *responsible process* for any privacy prompt. If `Brief-Dev.app` is spawned as a child of `node → npm → zsh → Terminal.app`, the grant lands on `com.apple.Terminal`, not `dev.briefapp.local`. The bundle never appears in System Settings → Privacy and `requestAccess` returns denied forever — even though the bundle has a valid usage description and an ad-hoc signature.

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

Only iMessage needs a macOS grant: Full Disk Access, for `chat.db`. Apple Mail, Notes, Contacts and Calendar read iCloud in the Brief-owned Chrome.

### 1. Full Disk Access (manual add, for iMessage)

FDA does not have a programmatic prompt. The user must add the bundle by hand.

1. `npm run dev` — wait for `tail -F ~/Library/Logs/Brief-Dev/main.log` to show `[boot]`
2. Open **System Settings → Privacy & Security → Full Disk Access**
3. Click `+`, hit `Cmd+Shift+G`, paste:

   ```
   /Users/<you>/Library/Application Support/Brief-Dev/Brief-Dev.app
   ```

   Click **Open**, then toggle the entry **on**.
4. Quit Brief-Dev (Cmd+Q), then `npm run dev` to relaunch — FDA is checked at process boot.
5. Verify in the log: `[FDA] probe result=granted` and `[FDA] boot eval: state changed denied → granted`
6. The same grant covers the embedded imsg helper (it inherits Brief-Dev's TCC identity via the inside-out signing).

### 2. After granting in Settings, connect iMessage

1. **Settings → iMessage → Connect** → log shows `[imsg]` JSON-RPC traffic (no more `authorization denied` errors)

### If FDA shows as "on" in Settings but the log still says `probe result=denied`

macOS 26.x has a flaky-FDA bug for ad-hoc signed apps. Run:

```bash
tccutil reset SystemPolicyAllFiles dev.briefapp.local
```

Then remove the existing Brief-Dev entry from System Settings → FDA entirely (`-` button) and **re-add via the `+` button using `Cmd+Shift+G` and pasting the bundle path** (Step 1 above). Toggling an existing entry off→on without removing it does not reliably refresh TCC's cached decision. This is the single biggest "permissions look granted but don't work" trap; we hit it during the Inc 9 follow-up investigation on 2026-05-11.

### A rebuilt bundle loses its grants

`scripts/build-dev-app.sh` signs Brief-Dev.app ad-hoc, and an ad-hoc signature's only identity is its cdhash. macOS stores each TCC grant with a code requirement of `cdhash H"…"`, so any rebuild of the bundle (an Electron upgrade, a new Info.plist key, `rm -rf` and rebuild) orphans the Full Disk Access and Apple events grants made against the old build. Nothing errors: the old row stays in TCC.db with `auth_value=2`, `preferences.json` still says `granted`, and the API reports not determined. On 2026-09-13 this left the earlier local Apple Calendar "connected" with 0 events for months (docs/designs/calendar-data.md, Findings).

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

A service whose `cdhash` differs from the bundle's `designated => cdhash` line is orphaned. Recover by repeating step 1 above: remove and re-add the Full Disk Access entry.

## Browser-session path

11 sources sign in and read through 1 Brief-owned Google Chrome profile: Gmail,
Google Calendar, Google Contacts, Google Drive, Outlook Mail, Slack, WhatsApp,
Apple Mail, Apple Contacts, Apple Calendar and Apple Notes. The path needs no
Google Cloud project, no Microsoft app registration, no `.env` value and no
source helper. Reference:
[browser-session sources](designs/browser-session-sources.md).

**Before you start**

- Install Google Chrome. Brief does not bundle a browser.

**Steps**

1. Start Brief with `npm run dev`.
2. In Settings, select Connect on the source.
3. Sign in in the Chrome window, then close the window.

NOTE: The path needs no macOS grant for these sources. iMessage still needs
Full Disk Access.

NOTE: `playwright-core` is a direct runtime dependency, and the package includes
it. Real-account checks run with
`npx tsx scripts/browser-session-check.ts --profile <dir> --source <kind>` on a
test profile outside the real Brief data folders
(record).

Dev-bundle note: macOS keys the "Brief-Dev Safe Storage" Keychain item on the
bundle's signature. `scripts/build-dev-app.sh` is idempotent, but a rebuild
that changes the signature (Electron upgrade) makes `decryptString` fail; a
saved AI provider key then reads as unreadable and is refused like a missing
one, so save it again in Settings. The browser sessions are in the Chrome profile and do not depend on
this item.

## Cloud Ask keys

Claude, LLM API, OpenRouter and OpenAI use a key from Settings › Search and Assistant › AI provider or from Brief's
environment for Ask. The selected AI vendor also serves priority matching, row summaries and Contact Group
suggestions. Background matching needs the vendor's key saved in Settings, plus "Allow background matching":

- **Claude:** an Anthropic key, from https://console.anthropic.com/settings/keys
  (`ANTHROPIC_API_KEY` in the environment).
- **LLM API (llmapi.ai):** from https://app.llmapi.ai/dashboard/get-started
  (`LLMAPI_API_KEY`). Then pick "LLM API (llmapi.ai gateway)" in Settings ›
  AI provider; the model list there is llmapi.ai's public list (tool-capable text
  models only), and an empty choice means `DEFAULT_LLMAPI_MODEL`, currently
  `gpt-6-sol` (`BRIEF_LLM_MODEL_LLMAPI` overrides it).
- **OpenRouter** uses `DEFAULT_OPENROUTER_MODEL` by default. Select another text model from the dropdown in Settings › AI provider. Create a key on the [OpenRouter key page](https://openrouter.ai/keys). Paste it in Settings › AI provider and click Save. To supply the key through the environment, set `OPENROUTER_API_KEY`.
- **OpenAI:** an OpenAI key, from https://platform.openai.com/api-keys (`OPENAI_API_KEY`). Ask uses `gpt-6-sol` by
  default; matching uses `gpt-6-luna` by default when the account has it.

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

## Local Ask model: your Ollama

The "Ollama · this Mac" vendor (Settings › Search and Assistant › AI provider) uses the Ollama that you run on this
Mac, at `http://127.0.0.1:11434` only. Brief does not install, start, stop or update Ollama, and it does not pull
models. Ask, priority matching, row summaries and group suggestions then use your installed models. The decisions are
in simplify-ai-provider-settings (D4, D5, D12).

**Before you start**
- Ollama 0.8.0 or later (`OLLAMA_MIN_VERSION`, [Ask](ask.md)).
- At least 1 installed model that can use tools, for Ask.
- At least 1 installed model that can return structured answers, for matching.

**Steps**

1. Install Ollama from https://ollama.com/download.
2. Start Ollama.
3. Pull a model, for example `ollama pull qwen3:14b`.
4. In Settings › AI provider, select "Ollama · this Mac".
5. Select an Ask model and a Matching model, or keep the defaults.
   NOTE: With no saved model, Brief uses the most recently modified installed model.

**Result**
Settings shows "Running · N models installed". If Ollama does not answer, Settings shows "Not running on this Mac"
with "Open Ollama" (or "Get Ollama") and "Check again".

- **Development override.** `BRIEF_LLM_MODEL_T0` sets the Ollama Ask model when no model is saved. It goes in `.env`.
- **Test-only address.** `BRIEF_OLLAMA_ORIGIN` points the vendor at a loopback stub in a build with development
  switches only. It accepts only `http://127.0.0.1:<port>` ([validation rules](agent-reference/validation.md)).
- **Brief's own Ollama.** Brief's bundled `ollama` helper serves only the Search embeddings on a private port
  (`docs/search.md`). It never answers Ask or matching.
- **Earlier Bonsai files.** Brief no longer ships `llama-prism` and never deletes a Bonsai model file. An old copy can
  stay at `~/Models/Ternary-Bonsai-2-27B/` or in `<userData>/models/bonsai/`. You can delete these folders.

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

```bash
CSC_NAME="Brief Local Signing" npm run package:mac
```

The script refuses without `CSC_NAME` or with an identity the Keychain does
not list. It loads this checkout's `.env` and runs `electron-vite build`. No
`.env` value is built in. The build never has development switches: the script removes
`BRIEF_BUILD_DEV_SWITCHES` from its environment first (see
[environment rules](agent-reference/environment.md)). Then it runs `electron-builder --mac dmg --arm64 --publish
never` and fails on the first miss:

- `codesign --verify --deep --strict`;
- a certificate-leaf designated requirement, never a cdhash;
- one signing authority across every helper Mach-O in `Contents/Resources`
  (imsg and ollama);
- `Contents/MacOS/Brief --brief-smoke` exits 0, so better-sqlite3 and
  sqlite-vec load from the package (`src/main/smokeBoot.ts`);
- the same run, started with `--brief-env=BRIEF_DEV_PROJECT_DIR=…` and
  `BRIEF_IMSG_BINARY` present, prints `[smoke] development-switches off`, so
  the package ignores the argument and removed the name;
- no API key or token in `app.asar`, `app.asar.unpacked` or the text files of
  `Contents/Resources` (key-shaped strings, and the exact `ANTHROPIC_API_KEY`
  and `LLMAPI_API_KEY` values of `.env` and the shell).

Do not publish the DMG. Developer ID signing, notarization and auto-update
remain in TODOS.md.

### Installing on another Mac

1. Copy the DMG over and drag Brief to Applications. The first open is
   blocked because the app is not notarized: System Settings › Privacy &
   Security › Open Anyway, once.
2. Brief opens on Setup with an empty profile (openspec `first-run-setup`).
   Nothing carries over from the other Mac: connect each account again.
3. Install Google Chrome. The sources of the browser-session path sign in
   through it.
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

## Local file analysis runtime

Windows ARM64 setup uses `npm run install:ollama` through the shared helper installer. It verifies the archive and the ARM64 executable against `ollama.lock.json`. The installer extracts only `resources/ollama/ollama.exe`. The Windows package includes the same executable. No system service or machine-wide installer is required.

Brief prefers a compatible user server. Otherwise it starts the private server on a free loopback port. A Windows job contains the server and its inference workers. The profile owns the model store. This server supports embeddings only. The Ollama option for Ask still requires a user-managed server.

The file analysis worker uses pinned `pdfjs-dist`, `@napi-rs/canvas`, `tesseract.js`, English OCR data, and `onnxruntime-node`. The Electron package must unpack the native ONNX, canvas, and Tesseract binaries. `npm run build` emits `out/main/file-media-worker.js` as a separate worker entry. The worker receives verified file bytes from main and does not use Python.

Main starts a separate Electron utility process for each PDF page. PDF.js uses its local worker module and native canvas surfaces. The process sends extracted text before native rendering starts. A renderer failure leaves the main process available for the next file.

Vision weights are not part of the installer. Automatic file indexing calls `downloadVision` for eligible files. Settings also provides manual retry. The download uses a pinned Nomic ONNX revision. Brief checks the file size and SHA256 before it publishes the weights. `visionInstalled` checks the hash before inference. If the model is missing or invalid, visual embedding stops. Text extraction and OCR can continue.

Set the model directory with `setVisionDirectory` before the first Vision call. Use a Brief-owned model directory in the selected profile. Do not use a source folder or the real profile for tests.

| Symptom | Cause | Fix |
|---|---|---|
| `npm test` stops with `[check-install] node_modules does not match package-lock.json: …; run npm ci` | `node_modules` is older than `package-lock.json` (typically a worktree after merging `main`); `scripts/check-install.cjs` runs in `pretest` | `npm ci`, then re-run. See [WORKTREES.md](WORKTREES.md) |
| iMessage row in Settings says "imsg helper not installed" | `scripts/install-helper.cjs` didn't run or failed | `npm run install:imsg` and check the output |
| `[install-helper:<name>] sha256 mismatch` | the lock file is out of date or the download was tampered | Verify the upstream release sha256 manually; update the lock file if the release is legitimate |
| `[install-helper:<name>] artifact darwin-x64 has no sha256` | Intel digest not yet pinned in `<name>.lock.json` | Pull it from the release's `checksums.txt` and fill it in; the installer refuses to download an unpinned binary |
| `[build-dev-app] resources/<name>/<bin> missing` | install-helper.cjs didn't run before build-dev-app.sh | The `predev` script handles ordering automatically; if running scripts manually, run them in: install:helpers → build:dev-app |
| `codesign -dvvv` shows imsg `TeamIdentifier=Y5PE65HELJ` | Strip step regressed | Re-read `scripts/build-dev-app.sh`; the strip + re-sign must happen BEFORE the parent bundle's `--force --deep` |
| `[build-dev-app] ERROR: node_modules/electron/dist/Electron.app not found` | Electron 42+ does not download its binary during `npm install`, and the postinstall download failed or was skipped | `npm run install:electron`, then re-run |
| `NODE_MODULE_VERSION` mismatch loading a native module | The module was built against a previous Electron's headers | `npm run rebuild:electron` (`predev` and `pretest:e2e` run it). better-sqlite3 13 is prebuilt Node-API and never needs this |
| Dev app still runs the old Electron (and its old Node) after an upgrade | A Brief-Dev.app cloned from the previous `Electron.app` | `npm run build:dev-app`: the script compares the bundle's `CFBundleVersion` with `node_modules/electron` and rebuilds on a mismatch |
| imsg JSON-RPC parse errors in logs | imsg upstream schema changed | Compare current imsg `--version` output against `imsg.lock.json` version; update `ImsgMessage` type + fixture stub to match |
| FDA modal keeps appearing after grant; `[FDA] probe result=denied` despite green toggle | macOS 26.x cached a stale "denied" decision for the ad-hoc CDHash; toggling existing entry doesn't refresh | `tccutil reset SystemPolicyAllFiles dev.briefapp.local`, remove the entry from System Settings → FDA via `-`, re-add via `+` + `Cmd+Shift+G` paste of `$HOME/Library/Application Support/Brief-Dev/Brief-Dev.app`, toggle on, relaunch. See "First-time permission grants" above. |
| Bundle not at the shared path | A script set `BRIEF_DEV_APP_DIR` or someone wrote `dist-dev/` locally | The build script now hard-fails on any worktree path. Unset `BRIEF_DEV_APP_DIR`, `rm -rf "$HOME/Library/Application Support/Brief-Dev"`, then `npm run dev`. Never let the bundle live inside a worktree. |
| Permissions silently denied; log shows the bundle launched | `package.json` `dev` script was edited and no longer sets `ELECTRON_EXEC_PATH=$PWD/scripts/dev-launch.cjs` | Restore the wrapper. Without `open -W -n -a`, TCC attributes prompts to Terminal. See "Launching the bundle" above. |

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
