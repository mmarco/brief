# Platform setup and connector access

Start from a copy of the Brief source. Choose a setup based on the change you want to make. Documentation and some unit tests work with public npm packages. A fresh desktop setup also downloads two helpers from private GitHub releases, even if you plan to work on a different connector.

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
| macOS | Install Node/npm and the native toolchain. Reader media requires Xcode 26.4.1 with macOS SDK 26.4. With helper access, run `bash scripts/setup.sh`. See `docs/WORKTREES.md` for selecting the Xcode installation. | The established desktop workflow uses the shared Brief-Dev app bundle and its LaunchServices launcher. Keep the bundle in its existing location to preserve its permission identity. |
| Windows ARM64 | Use native ARM64 Node/npm, PowerShell, Python and the Windows compiler/SDK. With helper access, run the Full setup and Doctor commands below from the checkout root. | Windows ARM64 parity is in validation. Apple app acquisition and native actions require macOS. |

```powershell
pwsh -NoProfile -File scripts/setup-worktree.ps1 -Mode Full
pwsh -NoProfile -File scripts/windows/worktree-action.ps1 -Action Doctor
```

Once prepared, use [an isolated development profile](./isolated-profile) for the first launch. Fixture data removes the need for a provider login during that exercise. Desktop preparation still checks its platform resources before fixtures run.

## What private access buys

| Connector | GitHub dependency for the checkout | Access for a live connection |
| --- | --- | --- |
| WhatsApp | Read access to the [mmarco/brief-wacli](https://github.com/mmarco/brief-wacli/releases) release pinned in `wacli.lock.json`. The installer downloads its matching macOS or Windows ARM64 binary through authenticated GitHub CLI. Packaging also verifies the corresponding source archive. | Pair the helper with a WhatsApp account. |
| Slack | Read access to the [mmarco/brief-slacrawl](https://github.com/mmarco/brief-slacrawl/releases) release pinned in `slacrawl.lock.json`. The installer downloads the matching binary through authenticated GitHub CLI. | Sign in to the Slack workspace and choose conversations to import. |
| Gmail, Google Calendar, Google Contacts, Google Drive | The pinned Google helper, **gog**, has public release assets. | Configure a Google desktop OAuth client for development and grant the requested account scopes. |
| Outlook Mail | This connector uses Microsoft Graph. It has no private helper release. | Configure a Microsoft Entra desktop app registration and sign in. Tenant policy can require administrator approval. |
| Apple Mail, Notes, Calendar, Contacts and iMessage | Live acquisition is macOS-only. The pinned **imsg** helper for iMessage has a public release asset. | Grant the macOS access required by the selected source. |
| Obsidian | The connector reads the local filesystem. It has no helper download of its own. | Select a local vault. The checked-in fixture also works in a prepared development app. |

A contributor needs **read access to the two pinned releases** for a cold desktop install. Sign in to GitHub CLI with contents-read access to both connector repositories. From the Brief checkout, run `npm run install:wacli` and `npm run install:slacrawl` to install just these helpers. The installer verifies the downloaded bytes against the platform pins. The table describes the current checkout. The lock files and `docs/BUILD.md` are the references when a release location changes.
