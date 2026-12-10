# Package Brief and verify its helpers

Use this guide when a helper pin changes or you need to validate a local candidate package. Start from a prepared checkout for the target OS and architecture. A successful development launch may be using cached helpers. A package also needs the exact staged resources and compatible native modules.

<DiagramFigure name="helper-package" title="From helper pin to installed resources" :height="348" />

## Verify the target package

| Target | Local command | What to inspect |
| --- | --- | --- |
| Apple Silicon macOS | With the documented Keychain signing identity selected in `CSC_NAME`, run `npm run package:mac`. | The DMG contains the signed production app. The packager verifies the signature, entitlements, helper identities and native smoke. It preserves the shared Brief-Dev bundle and its permission identity. The current local signing workflow does not provide Developer ID notarization. |
| Windows ARM64 | Run `npm run package:win:arm64:dir` to stage the unpacked app, then `npm run package:win:arm64` for the per-user installer. | Inspect `release/windows-arm64/win-arm64-unpacked` for native ARM64 resources and the expected helpers. The current package is unsigned. Installer acceptance uses an owned environment. Windows parity and live provider validation remain separate. |

The browser-session path adds no helper. It needs the installed Google Chrome on the user's machine, and the package includes `playwright-core` as a runtime dependency (`tests/macPackage.test.ts`). `imsg` is the only source helper in the package.

For focused checks before a package build, run `npm exec -- vitest run tests/macPackage.test.ts tests/windowsPackaging.test.ts`. These check selection and package rules. An actual package and a target-platform smoke are needed to verify the resulting binary. Local package commands do not publish a release.
