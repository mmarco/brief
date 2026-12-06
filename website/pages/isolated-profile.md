# Run Brief with an isolated development profile

Use this guide after [desktop setup](./platform-setup). It launches Brief from your checkout with a fresh data directory and the checked-in Obsidian fixture. You can exercise the path from import to Search without choosing a personal vault or signing in to a provider.

<DiagramFigure name="profile" title="Where the fixture run writes" :height="368" />

## Launch from the checkout root

Use a fresh terminal. The commands create a unique directory under your temporary folder and print its absolute path. Keep the two `--` separators so npm and the desktop launcher forward the profile argument to Electron.

**macOS**

```sh
brief_profile="$(mktemp -d)"
brief_profile="$(cd "$brief_profile" && pwd -P)"
echo "$brief_profile"
BRIEF_OBSIDIAN_FIXTURE=1 npm run dev -- -- "--user-data-dir=$brief_profile"
```

**Windows ARM64 · PowerShell**

```powershell
$briefProfile = Join-Path ([IO.Path]::GetTempPath()) ("brief-fixture-" + [guid]::NewGuid())
New-Item -ItemType Directory -Path $briefProfile | Out-Null
Write-Output $briefProfile
$env:BRIEF_OBSIDIAN_FIXTURE = '1'
try {
    npm.cmd run dev -- -- "--user-data-dir=$briefProfile"
} finally {
    Remove-Item Env:BRIEF_OBSIDIAN_FIXTURE
}
```

## Verify the profile before connecting

1. Check the latest boot entry. On macOS, read `~/Library/Logs/Brief-Dev/main.log`. On Windows, open `logs/main.log` inside the new profile directory. Confirm that the boot arguments contain the exact temporary path and that the checkout path is yours. If either differs, quit the instance you launched and check the command.
2. Skip optional account setup. Open **Settings → Obsidian** and choose **Connect**. In fixture mode, Brief selects the vault under `seeds/obsidian-fixture/vault`. If a folder picker opens, cancel it and check that the fixture flag reached the app.
3. After import, open an Obsidian note in Content. Search for that note's title once indexing finishes. This checks the stored record and the derived index separately.

An isolated profile has its own database, import checkpoints and local preferences. The macOS bundle still has its existing OS grants. Development can also load checkout environment settings. Keep this exercise on the fixture source.

Quit the Brief window using the app's Quit command and let the terminal command finish. On macOS, stopping npm alone can leave Brief-Dev running. Keep the printed directory if you need its logs. To repeat the exercise from empty state, run the commands again to create a new directory.
