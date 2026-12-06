# Development environment and native operations

Current detailed rules referenced by [AGENTS.md](../../AGENTS.md). Read only the section relevant to the task. AGENTS.md owns workflow and verification scheduling; this reference preserves domain/operational constraints. Root-relative code paths in backticks are repository paths.

## Dev bundle, launch and TCC

`npm run dev` automatically repairs project prerequisites with the already-installed Node/npm and machine compiler/SDK. `scripts/dev-prerequisites.cjs` checks the installed lock and required platform packages, performs at most one locked npm repair, and serializes preparation per checkout. Windows bootstraps the verified process host before npm package links exist. Existing platform installers restore Electron, native outputs, helpers and reader media; `scripts/dev-prerequisite-outputs.cjs` checks required outputs before launch. Healthy installs skip npm repair. Explicit helper skip flags stay visible diagnostic exclusions. Preparation never installs machine-wide tools, edits agent/index configuration, signs in or opens a profile; missing tools/download authorization and failed or cancelled repair stop launch. Keep normal-profile launches separate from owned cold-install verification. See [automatic prerequisites](../BUILD.md#automatic-development-prerequisites).

The bundle, LaunchServices and TCC rules below apply to macOS. On Windows ARM64, keep using `npm run dev`; `scripts/dev.cjs` selects the native platform launcher and the worktree owns its runtime resources. Local Windows packaging uses `npm run package:win:arm64:dir` and `npm run package:win:arm64`, with signing/publication disabled. The delivered development/build foundation is recorded in [Windows delivery](../validation/windows-foundation-delivery.md); full Windows parity acceptance remains open in add-windows-parity. Setup commands share the native owned-process supervisor, including verified pre-install host bootstrap. See [the Windows foundation](../WORKTREES.md#windows-foundation) and [packaging evidence](../validation/windows-packaging.md). Every platform retains the isolated-profile rule.

- **The shared bundle path** `$HOME/Library/Application Support/Brief-Dev/Brief-Dev.app` is the ONLY path with a stable identity that macOS TCC keys grants on (FDA, Contacts, Calendars), so grants persist across worktree switches.
  Never build it inside a worktree (`dist-dev/`, `<worktree>/Brief-Dev.app`) and never set `BRIEF_DEV_APP_DIR` to a worktree path: `scripts/build-dev-app.sh` hard-fails under `.claude/worktrees/`, `~/.codex/worktrees/` or
  `dist-dev/`, and warns on sync folders. Never put it in Dropbox/iCloud/OneDrive: sync clients corrupt code signatures and break FDA.
- **A rebuilt bundle loses its grants.** An ad-hoc signature's only identity is its cdhash, and TCC binds each grant to it; an Electron bump, a new Info.plist key or a missing helper re-signs the bundle and silently orphans every
  grant (docs/BUILD.md, "A rebuilt bundle loses its grants"). `npm run build:dev-app` normally takes a fast path and prints `… already configured …; skipping.` when the bundle ID is `dev.briefapp.local`, its `CFBundleVersion`
  matches `node_modules/electron`, every `REQUIRED_PLIST_KEYS` entry exists and every helper in `resources/` is embedded. **Never assume a dev build is harmless until its output says `skipping`.** Otherwise it copies/patches,
  embeds helpers, strips xattrs, ad-hoc signs and runs `codesign --verify --deep --strict`.
- **Launch only through `/usr/bin/open -W -n -a`.** `npm run dev` sets `ELECTRON_EXEC_PATH=$PWD/scripts/dev-launch.cjs`; electron-vite spawns that wrapper, which opens the shared bundle through LaunchServices so the bundle is its
  own responsible process. Spawning the bundle's binary directly (or via `ELECTRON_OVERRIDE_DIST_PATH`) attributes every TCC prompt to the parent shell (`com.apple.Terminal`): Brief-Dev never appears in Privacy settings and access
  is denied forever. If the `dev` script ever stops using the wrapper, permissions break silently for every connector.
- **Env vars from the calling shell do NOT propagate through `open`.** The wrapper forwards an allowlist (`FORWARD` in `scripts/dev-launch.cjs`) as `--brief-env=KEY=VALUE` argv flags, and `src/main/devBoot.ts` (the FIRST import of
  `src/main/index.ts`) parses them before any other main module evaluates; the shared chunks and packages that load earlier read no env at load, so `src/main/env.ts` reads every value when called. To add a dev env var, append it
  to `FORWARD`. The wrapper resolves relative entry paths against `process.cwd()` first, because `open` resets cwd to `/`.
- **Logs** mirror to `~/Library/Logs/Brief-Dev/main.log` (the bundle has no TTY); the `[boot]` line records pid, cwd and argv. Past 20 MB it is rotated into `main.1.log` … `main.5.log` (the sixth is deleted; size checked every 256
  lines, `src/main/devLog.ts`); each new `main.log` starts with the session's `[boot]` line again, and a failed rename leaves the console only. Packaged builds write no file. Every worker's output reaches it too: `UtilityClient`
  pipes each utilityProcess's stdout and stderr and writes each line as `[backfill:out]`/`[backfill:err]` (likewise `retrieval`, `reader`, `media`), cut to 500 characters (log-failure-origins). That includes text helpers and
  native libraries write themselves (imsg's stderr, sharp/PDF.js warnings), which can name a source file; main.log is the user's own file, but never attach it to a public report unread.
- **Development switches are a property of the build** (`development-switches` spec, `src/main/devSwitches.ts`). `electron.vite.config.ts` defines `__BRIEF_DEV_SWITCHES__` as true only for `electron-vite dev` and for a build made with `BRIEF_BUILD_DEV_SWITCHES=1`, which only `scripts/e2e-prepare.cjs` sets. Every other build, a package included, has none: it parses no `--brief-env`, loads no `.env`, writes no development log, and its first statement removes every `BRIEF_*` name that is not in `PRODUCTION_ENV_NAMES`, the helper stub knobs, the `.env` Slack session and `ELECTRON_RENDERER_URL`. So a new development name is invisible to a package by default; a name a package must read goes into `PRODUCTION_ENV_NAMES` on purpose, with a spec change. A plain `npm run build` started by hand has no fixtures and no overrides. Read a helper binary override only through `helperBinaryOverride` in `src/main/env.ts`. Start a helper that needs no Brief setting with `minimalHelperEnv` (`src/shared/node/helperEnv.ts`).
- **`app.isPackaged` is TRUE for the dev bundle** (its executable is renamed). Never use it to tell dev from prod; call `isDevBuild` in `src/main/env.ts`, which needs the build-time value above and then `BRIEF_DEV_PROJECT_DIR` (set by the wrapper) or an unpackaged runtime.
  `resolveImsgBinaryPath`'s packaged branch still works because the dev bundle embeds imsg at `Contents/Resources/imsg/`.
- **Required plist keys** (dev: `REQUIRED_PLIST_KEYS` in `build-dev-app.sh`; prod: `electron-builder.yml mac.extendInfo`): bundle ID `dev.briefapp.local`, `NSContactsUsageDescription`, `NSAppleEventsUsageDescription`,
  `NSCalendarsUsageDescription` and `NSCalendarsFullAccessUsageDescription`. Without them the prompt never fires and access is silently denied; the plain `Electron.app` (bundle ID `com.github.Electron`) cannot get Contacts access.
  Adding a key re-signs the dev bundle and orphans its grants.
- **Revoking:** Disconnect in Settings (deletes local data only when "Delete" is chosen) plus the "Also revoke macOS access" link (`revokeUrl`). To nuke everything: `rm -rf "$HOME/Library/Application Support/Brief-Dev"`; the next
  `npm run dev` rebuilds with a new signature, so re-grant every permission.
- **FDA on macOS 26.x is flaky for ad-hoc signed apps.** When FDA shows denied despite a green toggle: (1) `tccutil reset SystemPolicyAllFiles dev.briefapp.local`; (2) in System Settings → Full Disk Access, `+`, `Cmd+Shift+G`,
  paste `/Users/<you>/Library/Application Support/Brief-Dev/Brief-Dev.app`, Open, toggle on; (3) `npm run dev` and look for `[FDA] probe result=granted` in `main.log`. Toggling an existing entry off→on does not reliably refresh
  TCC (docs/BUILD.md, "Recovering from a pre-launcher TCC grant").
- **The FDA flow is centralized** in `src/main/fda.ts` + `src/renderer/src/components/FdaRequestModal.tsx`: the modal explains System Settings and a relaunch, `evaluateBootFda` probes at the next boot and returns a one-shot
  banner, and `startFdaWatcher` catches a toggle made without Restart. Every transition logs with an `[FDA]` prefix.
- **Permissions are keyed on TCC category, not connector** (`TccCategory` in `src/shared/web/types/settings.ts`: `contacts`, `calendars`, `full_disk_access`, `automation`). Apple Notes, iMessage and Apple Mail share
  `full_disk_access`.
- **node-mac-permissions is the OS-prompt layer** for Apple connectors, through `src/connectors/_macPermissions.ts` (the one mapping to the four-state `PermissionState`; loaded lazily; tests inject a stub). It does not replace the
  Calendar status read (above) or the FDA modal flow.
- **Keychain prompt on a re-signed bundle:** `safeStorage` keys its Keychain item on the binary's signature, so a rebuilt bundle fails `decryptString` and Brief asks to Connect again. Fixture and e2e runs use an identity cipher.

## Native bindings, Electron and helpers

- **Native modules:** better-sqlite3 13 is Node-API and prebuilt (never compiled; `npm rebuild better-sqlite3` does nothing). The node-gyp modules are the Apple Contacts and Apple Calendar bindings and `node-mac-permissions`, all
  node-addon-api, so one build loads in Vitest and in Electron: there is no ABI swap and `npm test` equals `npx vitest run` plus the helper installer (`pretest`, a no-op once installed). A spec may open the DB directly from the
  Playwright (Node) process.
- **A binding edit is rebuilt only through its source stamp.** `@electron/rebuild` skips a module that already has a build for the ABI, whatever its sources say, and still prints "finished" (two binding functions were once missing
  for two days, surfacing as "Calendar import failed"). `scripts/rebuild-native.cjs` (`npm run rebuild:electron`, run by postinstall, `predev` and `pretest:e2e`) compares each binding's `build/brief-build-stamp.json` (sha256 of
  `binding.gyp`, `package.json`, every source file, the Electron version and arch) and forces `electron-rebuild --only <binding>` on a mismatch, then refuses a binary that lacks any `exports.Set` name.
  `tests/nativeBindings.test.ts` fails `npm test` on a stale or unstamped build. A new binding goes into `BINDINGS` in `scripts/native-bindings.cjs`. **Quit Brief-Dev before rebuilding**: the running app has the old `.node`
  mapped. If `loadNative()` throws "module not found" or NODE_MODULE_VERSION mismatch, run `npm run rebuild:electron`.
- **Electron 44** (`electron` pinned exactly at 44.3.0; Node 24 inside; macOS 13+; electron-vite 5, electron-builder 26, Vite 7):
  1. Electron 42+ does not download its binary on `npm install`: `scripts/postinstall.cjs` runs the package's `install-electron`, and `predev`/`pretest:e2e` run `npm run install:electron`. Without it `node_modules/electron/dist`
     is empty and `build-dev-app.sh` has nothing to clone.
  2. Electron 37+ no longer kills a utilityProcess on an unhandled rejection. `backfill-worker.ts` and `retrieval-worker.ts` install an `unhandledRejection` → exit handler; every new utilityProcess entry needs one.
  3. electron-vite 5's config types need Vite 6+ (TS2769 on Vite 5).
  4. `build-dev-app.sh` rebuilds the bundle when its `CFBundleVersion` differs from `node_modules/electron`.

  The sync `safeStorage` calls in `src/main/sources/google/group.ts` must move to the async API before Electron 46 removes them.
- **`UtilityClient` owns every utilityProcess** (`src/main/workers/utility-client.ts`): the one fork seam, request multiplexer and crash path; `backfill-client.ts` and `retrieval-client.ts` and `reader-client.ts` are thin protocol
  wrappers. A request belongs to the child it was sent to: a child's `exit` rejects only its own requests and clears the pointer only if that child is current, and `dispose()` resolves once the killed child has exited. It has no
  deadline of its own: each protocol applies one. The reader and retrieval clients end a silent worker (`terminateAndSettle`); the backfill client ends a `backfill` run that sends no message for its progress deadline with
  `run-stalled`, cancels it in its worker and RETIRES that worker (`retire`: the next request forks a fresh one, and the old one is killed once its other requests settle, so another account's run on it finishes). The worker
  reports a run as moving at most every 5 s while it accepts pages, reads helper lines (`onLines`) or has a file transfer inside its own no-bytes budget (`watchSourceFileProgress`, so that rule decides when a transfer is stuck;
  `src/shared/node/runActivity.ts`), or waits for its Slack workspace's helper turn (`waitTurn`, D119). The synchronous passes `contact-cluster`, `project-contacts`, `maintain-storage`, `delete-source-data`, `purge-source-records` and `backfill-source-versions` hold a stall check
  off while one runs on the worker (up to 30 min, `EXEMPT_BLOCK_GRACE_MS`); one still in flight past that, with no other run on the worker reporting, means the worker is wedged, and it is killed with every request on it
  (`terminateOwner`). A retired worker still holding requests 30 min after its last healthy run is killed the same way. The Chat jobs (`chat-draft-files`, `chat-mark-read`) yield and hold nothing. Worker output is piped into
  main's console line by line through `src/shared/node/lines.ts`. A failure's log line is `describeSyncError(error)` (`src/main/sourceSyncErrors.ts`): the allowlisted code plus its origin, the class as thrown and the first stack
  frame inside Brief's build, never the message; the worker's `error` reply carries the origin so main logs the worker-side frame. **A synchronous IPC handler cannot await a worker**: check the handler signature before routing one
  through it. The registry logs any handler that holds the main thread over 100 ms (`[ipc] <request> held the main thread <n> ms`, name only, `SLOW_HANDLER_MS`); a read that shows up there belongs in the reader.
- **A crashed main window reloads once a minute** (`watchRenderer`, `src/main/window.ts`): `render-process-gone` (crashed, killed, OOM) reloads the window at its hash route without touching main, the workers or a run; gone again
  within the minute it is left (`[window] renderer gone twice; not reloading`). `unresponsive` only logs. `e2e/renderer-crash.spec.ts` kills the renderer with `webContents.forcefullyCrashRenderer()` from main, so no IPC test hook
  exists.
- **Toolchain:** Node 26 + Python 3.14 need `python3 -m pip install --break-system-packages --upgrade setuptools` (a `distutils` shim) for node-gyp during `npm run rebuild:electron`.
- **Driving one spec with `npx playwright test <spec>`** skips `pretest:e2e`: after an Electron upgrade or on a fresh clone run `npm run install:electron && npm run rebuild:electron && npm run build:test` first (`build:test` is the build with development switches; a plain `npm run build` ignores fixtures and `--brief-env`), or use `npm run
  test:e2e`.
- **Helper binaries** (imsg, gog, wacli, slacrawl) are downloaded by ONE lock-file-driven installer, `scripts/install-helper.cjs` (`npm run install:helpers`, `install:imsg`, `install:gog`, `install:wacli`, `install:slacrawl`),
  from `<name>.lock.json` into `resources/<name>/` (gitignored). Lock shapes: flat `{url, sha256}` (imsg, universal) or per-arch `artifacts` keyed on `process.arch` (gog). An empty `sha256` is refused, never downloaded. The script
  NEVER fails `npm install`: a network blip, hash mismatch or unpinned arch warns and Settings reports the helper unavailable. In a linked worktree it first clones the main checkout's install of the same version and sha256
  (`reuseFromMainCheckout`, `cp -c`), then verifies the copy is the upstream team's signed code (`teamId` in each lock; every Mach-O file must pass `codesign --verify --strict` for that team, no symlinks; a failure deletes the
  copy and downloads), so worktrees never download; `pretest` runs it too, so `npm test` has the helpers even when a worktree's `node_modules` was copied rather than installed. `BRIEF_SKIP_IMSG_INSTALL=1` skips the download.
  Upgrade imsg by changing `version` + `sha256` together (then re-verify its schema). The imsg bundle is a universal binary plus `imsg-bridge-helper.dylib` and two resource bundles; copy the directory as a unit. slacrawl is
  Brief's own fork, released ad-hoc signed from a private repository: its lock has no `teamId` (the sha256 is the only trust anchor), so every worktree downloads its own copy, through the authenticated `gh` CLI (`githubRelease` in
  `slacrawl.lock.json`); `BRIEF_SKIP_SLACRAWL_INSTALL=1` skips it.
- **wacli is NOT embedded in the dev bundle** (D90, add-whatsapp-source): it needs no TCC grant, so a dev build runs `<checkout>/resources/wacli/wacli` with its upstream notarized signature and packaged builds copy it through
  `extraResources`. Embedding it would re-sign Brief-Dev.app and orphan every grant; `src/main/sources/whatsapp/binary.test.ts` fails if it is added. slacrawl follows the same pattern (add-slack-source): a dev build runs
  `<checkout>/resources/slacrawl/slacrawl` with its ad-hoc signature, packaged builds copy it through `extraResources`, and `src/main/sources/slack/binary.test.ts` fails if it is embedded.
- **Helper signing** (`embed_helper` in `build-dev-app.sh`): each helper's upstream Developer ID (imsg `Y5PE65HELJ`, gog `FWJYW4S8P8`) is stripped and the helper re-signed ad-hoc, inside-out, before the outer bundle. Otherwise TCC
  keys the helper on the upstream team and FDA must be granted twice. Check: `codesign -dvvv ".../Brief-Dev.app/Contents/Resources/imsg/imsg"` must show `TeamIdentifier=not set` (`npm run verify:imsg-signing`).

## Gmail OAuth

- `src/connectors/gmail/auth.ts` is pure Node: PKCE loopback on `127.0.0.1:0`, token exchange and refresh via plain `fetch`, the encrypted token file behind a `TokenCipher` port (main injects `safeStorage`; fixture/e2e use an
  identity cipher).
- **The client secret is config, tokens are the secret.** Google Desktop clients require `client_secret` even with PKCE, and Google documents it as non-secret: keep `BRIEF_GMAIL_OAUTH_CLIENT_ID`/`_SECRET` in `.env` (docs/BUILD.md,
  "Google Cloud OAuth client"); never build a store for them. Tokens go through `safeStorage` only: no plaintext fallback, no keytar. (The one scoped exception is WhatsApp's `session.db`, D88; see "WhatsApp".) Main decrypts and
  hands the worker the pair; the worker reports refreshed tokens back for main to encrypt.
- **Refresh tokens die every 7 days while the consent screen is in Testing.** Brief stores `refresh_token_expires_in` and maps expiry or `400 invalid_grant` to "Reconnect needed", deleting the token file and never retrying. Do not
  add a retry loop around the token endpoint.
- `.env` (gitignored; template `.env_local_template`) is read at boot by `process.loadEnvFile()`; shell values win. A linked worktree with no `.env` loads the main checkout's (`src/main/dotenv.ts`), as a fallback, never a merge.

## Mail-backend validation harness

Harness detail holds the isolated experiment; never mount the live Mail store or real Brief profile.
