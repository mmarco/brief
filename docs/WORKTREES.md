# Worktrees and the shared dev build

Instructions for agents working in a git worktree of this repo (Claude Code,
Codex, Conductor or a plain `git worktree add`). Background is in
[BUILD.md](BUILD.md) under "Dev app bundle" and in the "Always preserve" section of `AGENTS.md`.

## Windows foundation

Use a fresh native PowerShell terminal inheriting the installed tool PATH. Run `pwsh -NoProfile -File scripts/setup-worktree.ps1 -Mode Full` in the worktree, then `pwsh -NoProfile -File scripts/windows/worktree-action.ps1 -Action Doctor`. Full setup and Doctor passed in two independent worktrees with separate dependencies/resources and indexes; exact commits are in [the worktree evidence](validation/windows-worktrees.md). Reuse the managed tool/cache root, and install dependencies within each checkout. Profiles, credentials and provider stores stay outside setup.

`npm run dev` selects the native launcher. Local package validation uses `npm run package:win:arm64:dir` and `npm run package:win:arm64`; both target ARM64 and disable publication/signing. The packaged/native smoke passes with System32-only PATH. Both approved private Windows helper prereleases are published and verified. Current explicit Full/warm setup, Doctor and lock-drift checks pass in the fresh managed worktree. Source/model participation, automatic managed setup and final Windows/Mac gates remain open. See [the current development handoff](validation/windows-native-candidate.md). See [packaging](validation/windows-packaging.md) and [parity](validation/windows-arm64.md). The remainder of this guide describes macOS's shared bundle.

## TL;DR

- **Launch without full setup:** with Node/npm and the machine compiler/SDK
  already available, `npm run dev` repairs missing or stale checkout
  dependencies and prepares platform resources automatically. It does not set
  up indexes, skills or machine-wide tools. See [automatic prerequisites](BUILD.md#automatic-development-prerequisites).

- **Setup:** run `npm ci` in the new worktree. Nothing else. Run `npm ci`
  again after merging `main` into the worktree: `npm test` refuses a
  `node_modules` that does not match `package-lock.json`, naming the package
  (`scripts/check-install.cjs`, run by `pretest`).
- **Cleanup:** none. Never delete anything under `~/Library/Application Support/`.
- **Run your worktree's code:** quit any running Brief-Dev, then `npm run dev`
  from your worktree. The shared bundle loads your worktree's code.
- **Never** build, copy or point `BRIEF_DEV_APP_DIR` at a bundle inside the
  worktree. Doing so costs the user every macOS permission grant.
- **Continuous-ingestion checks:** use an owned isolated profile for migration,
  crash, disconnect and repeated-run tests. Do not migrate/reset the normal
  profile or rebuild the shared bundle merely to exercise the scheduler.
  Verify the shared bundle's CDHash before and after an authorized real-mode
  run. A `pretest:e2e`/`predev` fast path must say it skipped signing.

## Setup

```bash
npm ci
```

`postinstall` does the rest:
- fetches the Electron binary into `node_modules/electron/dist` (Electron 42+
  no longer does this itself)
- rebuilds the native modules (the Apple Contacts and Calendar bindings,
  `node-mac-permissions`) against Electron's headers
- installs the pinned `imsg`, `gog`, `wacli` and `slacrawl` helpers into `resources/`. In
  a linked worktree it clones the main checkout's copy when that has the same
  version and sha256 and whose code is signed by the helper's upstream team
  (instant, offline, no extra disk on APFS), and downloads only otherwise.
  `slacrawl` (Brief's Slack fork) has no upstream team, so every worktree
  downloads its own copy through the authenticated `gh` CLI
  (`BRIEF_SKIP_SLACRAWL_INSTALL=1` skips it). `npm test` (`pretest`), `npm run dev` and `npm run test:e2e`
  run the same installer, so a worktree whose `node_modules` was copied in
  rather than installed still gets its helpers the first time it runs one.
- installs locked reader-media resources (FFmpeg/ffprobe, complete PDF.js and
  fonts) under `resources/reader-media/`. Dev media reads this worktree's
  resources directly; `npm run install:reader-media` retries an unavailable
  resource set without embedding it in or re-signing the shared dev bundle.

On macOS, reader media needs Xcode 26.4.1 with Apple clang
`clang-2100.0.123.102` and SDK **26.4**. The Xcode release number differs from
its SDK version. The installer applies the lockfile's macOS 26.0 deployment
target only to reader media commands.

If the system uses another Xcode version, set `BRIEF_MEDIA_DEVELOPER_DIR`
before setup. Use the selected application's `Contents/Developer` path.
The installer resolves that installation's SDK without changing `xcode-select`
or the compiler for other native modules. Review and accept Apple's license
before you run its tools.

Codex's macOS setup selects an existing `~/.codex/github-cli` login and the
isolated Xcode installation under `~/.codex/toolchains/Xcode-26.4.1` when no
explicit override exists. It also resolves the physical temporary directory.
Other shells retain their existing configuration.

The lock retains the original full-file checksums and lists exact accepted
signing alternatives. On macOS 27, the verified ARM64 executables have the
same pinned payloads but different ad-hoc signature bytes. Other hashes remain
unavailable until separately verified and pinned.

Once per clone (the setting is shared by every worktree of it), let `git blame`
look through the one commit that formatted the whole tree with Prettier:

```bash
git config blame.ignoreRevsFile .git-blame-ignore-revs
```

`npm run check` runs the typecheck, `prettier --check .` and ESLint with its bounded 8 GiB development heap;
`npm run format` rewrites the tree to Prettier's style.

Do not:
- **Copy `.env` into the worktree.** A linked worktree with no `.env` loads the
  main checkout's (`src/main/dotenv.ts`); the boot log says
  `[env] no .env in this worktree; loaded …`. Add a worktree `.env` only to
  change settings on purpose. It replaces the main one entirely; the two are
  never merged.
- **Build the dev bundle by hand.** `predev` and `pretest:e2e` run
  `scripts/build-dev-app.sh`, which targets the shared path.

If `npm ci` fails in node-gyp with a `distutils` error (Node 26 + Python 3.14),
tell the user to run this once. It is a global install, not a per-worktree step:

```bash
python3 -m pip install --break-system-packages --upgrade setuptools
```

## Cleanup

There is nothing to clean up. Everything a worktree creates (`node_modules`,
`out/`, `resources/imsg`, `resources/gog`, `resources/wacli`,
`resources/slacrawl`, `resources/reader-media`, the native `build/` directories)
lives inside it and goes away with it. There are no services or containers.

Never delete these; every checkout shares them:

| Path | What it is | Cost of deleting it |
|---|---|---|
| `~/Library/Application Support/Brief-Dev/` | The dev bundle, `Brief-Dev.app` | Every Full Disk Access, Contacts and Calendar grant is lost |
| `~/Library/Application Support/Brief/` | The user's normal profile: source imports, account/checkpoint state, private source files, derived indexes and legacy assets | Imported state and an expensive rebuild; never use for worktree migration or cleanup tests |

## How the shared bundle keeps permission grants

`Brief-Dev.app` is ad-hoc signed, so its only code identity is its cdhash.
macOS TCC ties each grant to the bundle ID (`dev.briefapp.local`), its path and
that cdhash. The grants survive as long as the bundle is not re-signed.

`build-dev-app.sh` starts with a fast path: it exits without touching the
bundle when all of these hold:
- the bundle ID is `dev.briefapp.local`
- the bundle's `CFBundleVersion` matches `node_modules/electron`
- every key in `REQUIRED_PLIST_KEYS` is in `Info.plist`
- `imsg` and `gog` are already embedded

Anything else re-signs the bundle and silently orphans every grant:

1. **A different Electron version** in the worktree's `node_modules` forces a
   full rebuild. Switching back to a branch on the old version rebuilds again.
2. **A new key in `REQUIRED_PLIST_KEYS`** forces a full rebuild.
3. **A missing helper:** if the worktree has `resources/imsg` or
   `resources/gog` but the bundle lacks it, the script embeds it and runs
   `codesign --force`, which also changes the cdhash.
4. **Deleting the bundle directory.**

Before any of these happens, tell the user that they will have to Connect each
Apple connector again and re-add Full Disk Access. Recovery steps are in
[BUILD.md](BUILD.md), "A rebuilt bundle loses its grants".

The bundle is also always launched through `/usr/bin/open`
(`scripts/dev-launch.cjs`), so macOS attributes permission prompts to Brief-Dev
rather than to Terminal or node. Never launch
`Brief-Dev.app/Contents/MacOS/Brief-Dev` directly.

## Rendering a worktree's code in the shared dev build

The bundle is only the Electron runtime. The app code always comes from the
checkout that ran `npm run dev`:

1. `electron-vite dev` builds main and preload into **that worktree's** `out/`
   and starts a Vite dev server for its renderer.
2. `package.json` sets `ELECTRON_EXEC_PATH=scripts/dev-launch.cjs`, so
   electron-vite runs the wrapper instead of Electron.
3. The wrapper resolves the entry path to an absolute path in the worktree and
   runs `open -W -n -a Brief-Dev.app --args …`. It forwards
   `ELECTRON_RENDERER_URL` (the worktree's dev server, with hot reload) and
   `BRIEF_DEV_PROJECT_DIR=<worktree>`.
4. Main `chdir`s into `BRIEF_DEV_PROJECT_DIR` before anything else. Relative
   paths such as `seeds/` and the `.env` lookup therefore resolve in the
   worktree.

### Steps

1. **Quit any running Brief-Dev.** Only one Brief process can hold the default
   profile (`app.requestSingleInstanceLock()`). A second launch logs
   `[boot] another Brief process has this profile open; quitting so it keeps it`
   and exits, and the window you see keeps running the **other** checkout's code.
   Stopping `npm run dev` with Ctrl-C only kills `open`, not the app. Quit it
   with:
   ```bash
   osascript -e 'tell application id "dev.briefapp.local" to quit'
   ```
   Ask the user first if they may have started that instance themselves.
2. **Launch from the worktree:**
   ```bash
   npm run dev
   ```
   To use fixtures, prefix the variable, e.g. `BRIEF_GMAIL_FIXTURE=1 npm run dev`. (Neither calendar source has a fixture.)
   For an owned verification profile, pass Electron arguments after the two
   separators: `npm run dev -- -- --user-data-dir=/absolute/owned/profile`.
   Do not set `ELECTRON_CLI_ARGS` yourself: electron-vite's CLI replaces it.
   Confirm the boot log includes that exact `--user-data-dir` before proceeding.
   Only the variables in the `FORWARD` list in `scripts/dev-launch.cjs` survive
   the `open` hop. To add a new one, append it there.
3. **Confirm the right checkout is running.** The app has no terminal, so
   check the log:
   ```bash
   grep '\[boot\]' ~/Library/Logs/Brief-Dev/main.log | tail -1
   ```
   `cwd=` must be your worktree's path, and the entry in `argv` must point into
   your worktree's `out/`. If it shows another checkout, go back to step 1.
4. **Renderer changes** hot-reload from the worktree's Vite server. **Main,
   preload and worker changes** need Brief-Dev quit (step 1) and `npm run dev`
   run again.

### What does NOT come from the worktree

- **`imsg` and `gog` run from the bundle** (`Contents/Resources/`), because the
  dev bundle counts as packaged (`app.isPackaged` is true). The fast path does
  not re-embed a helper that is already there, so a worktree that bumps
  `imsg.lock.json` or `gog.lock.json` still runs the old binary. Point
  `BRIEF_IMSG_BINARY` / `BRIEF_GOG_BINARY` at `<worktree>/resources/…` to test
  the new one without touching the bundle. A build honours these overrides
  only when it has development switches: `npm run dev` and the Electron
  specs' build do, a package and a plain `npm run build` do not.
- **The profile is shared.** Every checkout reads and writes
  `~/Library/Application Support/Brief/`: the same database and source imports.
  A worktree that adds a migration upgrades the user's real
  database, and older branches then run against the newer schema. Tell the
  user before launching a branch with a new migration, a destructive
  converter, or anything that rewrites the corpus.
- **Permission grants** belong to the bundle, not the checkout (see above).

### E2E tests

`npm run test:e2e` does not use the running dev app or the shared profile:
every spec launches its own Electron with its own `--user-data-dir`, so the
single-instance lock never collides with an open Brief-Dev. Some specs use
the stock Electron; the rest launch the shared bundle through LaunchServices
using `e2e/helpers/launchServices.ts` (`open -n`), with the worktree's code
and an isolated profile. This preserves permission attribution. The default
runs one file at a time on Windows and up to three on macOS. The complete
`test:e2e:parallel` mode uses two audited delivery workers, then serial
foreground and real acceptance. Focused runs use the same lanes without
unrelated dependencies. Distributed fixture shards need separate machines/VMs
with their own checkout/home and a matching committed candidate; worktrees on
one desktop are not isolated foreground runners. See AGENTS.md and
[the validation modes](agent-reference/validation.md#electron-execution-modes).
`pretest:e2e` still runs `build:dev-app`, so the rebuild triggers above apply
to it too.
