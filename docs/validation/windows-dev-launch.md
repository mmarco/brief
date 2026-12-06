# Native Windows development launch

Task 12 was implemented at base `2c65ed9e` plus its recorded working-tree edits.
The supported command is now `npm run dev` on both platforms, dispatched by
Node with literal argv and no shell interpolation. Windows predev checks Electron,
native dependencies and helpers without constructing a Darwin bundle.
Darwin retains its existing LaunchServices wrapper and bundle-build script.

The actual pinned electron-vite 5.0.0 CLI overwrites inherited
ELECTRON_CLI_ARGS with its separator array, including an empty array.
An owned launch exposed the dropped profile/debug flags. The corrected dispatcher
supplies both JSON and the explicit CLI separator; a RED-to-GREEN regression
covers the boundary. Windows receives the locked electron.exe, absolute compiled
entry, renderer address and explicit checkout marker before application imports.

## Observed runtime

An actual native `npm run dev -- -- --user-data-dir=<owned-absolute-profile>`
run built main/preload, started the renderer at http://localhost:5173/ and loaded
Brief with its preload bridge. Its boot argv identifies the absolute worktree
entry and explicit owned profile. The profile database was created there.
Browser.close quit the app and the npm/Vite chain settled.

The first probe's replacement home lacked AppData/Roaming. A minimal standalone
Electron probe established that this caused the failed appData/userData lookup.
Creating the owned Windows home directories corrected the probe without a
product workaround. Both home and profile were isolated, including legacy dev
logs; no normal Brief profile was opened. The Windows log/TCC wording and
pending-reader quit diagnostics remain assigned to the later runtime task.

## Verification and limits

- Eight focused dispatcher/Mac-wrapper tests pass: literal spaces/Unicode/quotes,
  separators, malformed JSON, preparation selection, real exit/spawn failures,
  cancellation and a subsequent invocation.
- Both TypeScript projects, changed-file ESLint/Prettier and strict OpenSpec pass.
- Mac wrapper and bundle-build source bytes are unchanged; Mac launch plan and
  forwarding fixtures pass. A real Mac launch/signing gate is still outstanding.
- Full unit run: 8,313 passed, 322 failed, eight skipped/pending; 8,643 total,
  98 failed files, exit 1. All failed names are in
  [the launch checkpoint inventory](windows-dev-launch-failures.md).
  One WhatsApp passkey case newly timed out versus task 11 and passed unchanged
  in an isolated rerun. The full-run gate remains red.
- Task 16 supplies complete Windows helper/worker descendant containment.
  The dispatcher tests here prove its CLI's cancellation and exit behavior;
  they do not substitute for that OS process-tree acceptance.

The user explicitly deferred task 11's genuine Mac native validation on
2026-10-19. It is recorded as deferred, not passed. Final product/Mac gates,
live-source/model/media acceptance and packaged-app acceptance remain required.

MCP surface: unchanged; this task changes preparation and launch plumbing only.
