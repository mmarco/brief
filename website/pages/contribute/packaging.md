# Package Brief and verify its helpers

Use this guide when a helper pin changes or you need to validate a local candidate package. Start from a prepared checkout for the target OS and architecture. A successful development launch may be using cached helpers. A package also needs the exact staged resources, compatible native modules and, for wacli, the matching source archive.

<DiagramFigure name="helper-package" title="From helper pin to installed resources" :height="348" />

## Follow one WhatsApp helper pin

1. Inspect `wacli.lock.json` for the target platform. The macOS and Windows ARM64 pins can refer to different releases. Match the archive, checksum and corresponding source to the binary you will ship.
2. Run `npm run install:wacli` on the target machine. The installer selects and verifies the pinned artifact. A cold download of wacli or slacrawl requires read access to the corresponding private release. If the asset cannot be fetched, check the platform entry, release access and exact asset name. [Connector access requirements](../platform-setup)
3. Prepare the corresponding source on a machine with Python 3.12 or later, Git, Node, the Go toolchain declared by the helper and authenticated GitHub CLI access. Run `python3 scripts/prepare-wacli-source.py darwin-arm64` for the Mac package, or `python scripts/prepare-wacli-source.py win32-arm64` for Windows. The package command checks the archive against the lock. A checksum mismatch calls for investigating the pin, inputs and archive recipe.
4. Run the target package check below. Inspect the staged resource layout and the package-specific source and license evidence. For a new pin, the reviewed candidate-archive and digest update procedure is in `docs/BUILD.md` under **WhatsApp helper source**.

## Verify the target package

| Target | Local command | What to inspect |
| --- | --- | --- |
| Apple Silicon macOS | With the documented Keychain signing identity selected in `CSC_NAME`, run `npm run package:mac`. | The DMG contains the signed production app. The packager verifies the signature, entitlements, helper identities and native smoke. It preserves the shared Brief-Dev bundle and its permission identity. The current local signing workflow does not provide Developer ID notarization. |
| Windows ARM64 | Run `npm run package:win:arm64:dir` to stage the unpacked app, then `npm run package:win:arm64` for the per-user installer. | Inspect `release/windows-arm64/win-arm64-unpacked` for native ARM64 resources and the expected helpers. The current package is unsigned. Installer acceptance uses an owned environment. Windows parity and live provider validation remain separate. |

For focused checks before a package build, run `npm exec -- vitest run tests/helperArtifactSelection.test.ts tests/macPackage.test.ts tests/windowsPackaging.test.ts`. These check selection and package rules. An actual package and a target-platform smoke are needed to verify the resulting binary. Local package commands do not publish a release.
