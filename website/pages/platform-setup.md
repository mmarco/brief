# Platform setup and connector access

Start from a copy of the Brief source. Choose a setup based on the change you want to make. Documentation and some unit tests work with public npm packages. A fresh desktop setup also downloads pinned helpers from public releases, even if you plan to work on a different connector.

<DiagramFigure name="setup" title="Choose a checkout setup" :height="336" />

## Documentation

From the checkout root, install the site's locked dependencies and start VitePress:

```sh
npm --prefix website ci
npm --prefix website run dev
```

Open the local URL printed by VitePress. Use `npm --prefix website run build` to check the production site. This path needs Node and npm. It requires neither Electron nor a provider account.

## A first unit test without desktop setup

Use a separate, fresh checkout for this path. Install Node 22.12 or newer and npm. From the checkout root, run:

```sh
npm ci --ignore-scripts --include=dev --include=optional
npm exec -- vitest run src/shared/web/embeddingModels.test.ts
```

The first command installs the locked packages and skips lifecycle scripts, including Brief's helper downloads and native builds. The second runs one TypeScript test file directly. It checks embedding-model settings without starting Electron, loading a model or contacting a provider. Tests that load native modules or launch Electron need a prepared checkout. The regular `npm test` entry point also runs helper installation first.

## Desktop development

| Platform | Prepare a fresh checkout | Scope |
| --- | --- | --- |
| macOS | Install Node/npm and the native toolchain. Reader media requires Xcode 26.4.1 with macOS SDK 26.4. Run `bash scripts/setup.sh`. See `docs/WORKTREES.md` for selecting the Xcode installation. | The established desktop workflow uses the shared Brief-Dev app bundle and its LaunchServices launcher. Keep the bundle in its existing location to preserve its permission identity. |
| Windows ARM64 | Use native ARM64 Node/npm, PowerShell, Python and the Windows compiler/SDK. Run the Full setup and Doctor commands below from the checkout root. | Windows ARM64 parity is in validation. Apple app acquisition and native actions require macOS. |

```powershell
pwsh -NoProfile -File scripts/setup-worktree.ps1 -Mode Full
pwsh -NoProfile -File scripts/windows/worktree-action.ps1 -Action Doctor
```

Once prepared, use [an isolated development profile](./isolated-profile) for the first launch. Fixture data removes the need for a provider login during that exercise. Desktop preparation still checks its platform resources before fixtures run.

## What each connector needs

| Connector | Software required | Access for a live connection |
| --- | --- | --- |
| WhatsApp | Google Chrome. Brief reads and writes through WhatsApp Web in its own Chrome profile. | Scan WhatsApp Web's code with the phone in the Brief window. |
| Slack | Google Chrome. Slack runs in Brief’s own Chrome profile. | Sign in to the Slack workspace in Brief's Chrome window and choose conversations to import. |
| Gmail, Google Calendar, Google Contacts, Google Drive | Google Chrome. Brief reads and writes through the Google web apps in its own Chrome profile. | Sign in to the Google account in Brief's Chrome window. 1 sign-in connects the 4 Google apps. |
| Outlook Mail | Google Chrome. Brief reads and writes through the Outlook web app in its own Chrome profile. | Sign in to the Microsoft account in Brief's Chrome window. |
| iCloud Mail, Notes, Calendar and Contacts | Google Chrome on macOS for the supported live setup. | Sign in to an Apple Account on iCloud.com in Brief’s Chrome window. |
| Messages on this Mac | macOS and the pinned **imsg** helper. The installer downloads its public release. | Grant Full Disk Access for Messages. |
| Obsidian | The connector reads the local filesystem. It has no helper download of its own. | Select a local vault. The checked-in fixture also works in a prepared development app. |

**Browser-session path.** Gmail, Google Calendar, Google Contacts, Google Drive, Outlook Mail, Microsoft Teams, Slack, WhatsApp and the four Apple sources use one Brief-owned Google Chrome profile. This path needs Google Chrome and a sign-in in its window. It needs no helper release, no OAuth client or app registration, and no macOS access. Reference: `docs/designs/browser-session-sources.md`.

Brief keeps sync, file downloads and actions on separate tabs for each service. Teams history has its own tab, so an Outlook download can continue while Teams imports messages. Each identity check uses a temporary tab. Brief closes the tab when the check ends.

To limit memory use, Brief replaces a download tab after ten file jobs or when a cancelled job releases it. Gmail and Outlook can reuse a verified page between downloads. Each new job checks the account before it reuses the page.

A fresh desktop install downloads pinned artifacts from public releases and verifies their checksums. You can install them without signing in to GitHub. See the [packaging guide](./contribute/packaging) for the checks on the packaged app.

For an older checkout that still pins a messaging helper, use its lock file and the corresponding release instructions for [Slack](https://github.com/mmarco/brief-slacrawl) or [WhatsApp](https://github.com/mmarco/brief-wacli). Current checkouts connect both services through Chrome.
