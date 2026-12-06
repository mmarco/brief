# Windows controls and Settings checkpoint

Windows ARM64 task15 supplies a typed OS fact through the trusted Electron preload. Renderer consumers use the shared capability owner and one shortcut mapping; main retains task9 authorization before every unsupported acquisition/native operation. Stored Apple records remain readable under their existing contracts.

Windows Settings lists Google, Microsoft, WhatsApp, Obsidian and Slack, retaining all eight supported acquisition sources. Apple acquisition Settings is hidden and its old deep link redirects to General. General and supported disconnect dialogs use device-specific copy; Apple permission banners stay on Mac. Default native Windows window controls are retained.

Search uses Ctrl+K, Back/Forward use Alt+Left/Alt+Right, and displayed labels use the same mapping. Control arrows remain editor commands. Editors, IME composition, consumed/repeated key events and active overlays retain their keyboard ownership. Mac Cmd mappings and presentation defaults are covered by the existing assertions.

265 focused tests passed across16 files. The genuine Windows run observed the missing preload platform fact before implementation. The rebuilt app passes5 navigation/runtime E2E cases: source Settings and redirect; search, navigation and text editing; minimized-window restoration by a second launch retaining its process/profile; encrypted credential restart; last-window close/resume lifecycle. This does not claim an interactive taskbar click or actual machine sleep; task35 owns interactive acceptance. No real account, provider send or normal profile was used.

Both TypeScript projects pass. The DOM test belongs to the renderer type project and continues to run in Vitest. Changed-file ESLint/Prettier pass (JSON config files have no ESLint configuration). The full unit result and every failed assertion are recorded in [the failure inventory](windows-presentation-failures.md); that gate remains open. Real Mac validation is deferred under the current instruction; unit equivalence is not a Mac native pass.

Windows file identity is the next independent implementation slice. Full Windows/Mac/product/model/source gates remain required before archive and branch integration.

The full run reported8,423 passes,254 failures and8 pending tests. Four newly named failures were inspected: NTFS identity validation, a file-lease mismatch and a sharing failure during owned lease JSON replacement. A focused rerun passed3 and failed1 actual upload crash case; these remain assigned to file/lease/helper acceptance, with no full-suite pass claimed.
