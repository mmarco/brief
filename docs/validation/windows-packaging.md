# Windows ARM64 packaging checkpoint

2026-10-22 delivery boundary: [Windows development foundation](windows-foundation-delivery.md). Earlier dated checkpoints below are historical; full parity stays active in add-windows-parity. Gmail acquisition has recovered, and WhatsApp acquisition was observed. Fresh integrated gates/package results are recorded in the delivery receipt when complete.

Current native candidate: 0a950bbab2360d0cd57fab17d093be0654ed7dde. [Development handoff and current evidence](windows-native-candidate.md) records the unsigned 1.86.1 build, installed lifecycle checks, current worktree setup and the remaining acceptance gaps.

Native Windows ARM64, 2026-10-20, based on 4116a8c8 plus the recorded task33/34 worktree edits. This is a local unsigned candidate. No release was uploaded or published.

Commands:
```powershell
npm run package:win:arm64:dir
npm run package:win:arm64
```

The commands prepare the native dependency/build inputs, target ARM64 explicitly, disable publication and signing, and stage under release/windows-arm64. Mac resources now belong to the Mac target; its existing signing and usage settings remain. Windows copies only gog, wacli, slacrawl, reader media, PDF host, notices and the package manifest. The Apple-only resources are absent.

After packaging, verification checks435 resource files, ARM64 PE headers for the app and three local native packages, the file-facts source used by its runtime hash check, and absence of the cached sqlite-vec source ZIP. Its required .cc source uses an explicit file mapping because electron-builder excludes that extension by default. Native addons, vector DLLs and the owned-process host/bootstrap have explicit ASAR unpack rules.

The unpacked app passes its actual native smoke with only System32 on PATH: SQLite and a real sqlite-vec nearest-neighbor query, file-facts inspection, sharp and resvg decoding, native descendant memory sampling, three provider helper versions and two converter versions. The actual packaged UI starts against an owned empty profile, opens both readonly reader lanes, reports Windows and exits0. The test controls use Node/Playwright; the app environment contains no developer tool paths or provider credentials.

## Installer decoder regression

The first NSIS candidate returned0 and registered itself but omitted all ARM64 PE files during extraction. The archive listing contained Brief.exe and DLLs using ARM64 LZMA2, while the installed directory lacked them. This was a failed installed checkpoint, not a successful package. Both incomplete installations were removed through their owned uninstallers; their registrations are absent.

The pinned electron-builder26.15.3 archiver permits a forced filter. Packaging now forces ELECTRON_BUILDER_7Z_FILTER=BCJ, which its bundled NSIS decoder supports. This matches the [upstream failure and workaround](https://github.com/electron-userland/electron-builder/issues/9983). The installed native smoke and resource checks now pass; no security setting was changed. The package script also explicitly disables Windows signing, and Windows Authenticode reports NotSigned for the candidate.

## Owned installer acceptance

scripts/windows/verify-installer.ps1 refuses an existing Brief installation or active Brief process, checks the exact unsigned installer hash, allocates an owned temporary Unicode/ampersand directory and preserves evidence on failure. It does not launch the normal profile. Desktop and Start menu shortcuts and automatic launch are disabled in this local candidate.

The corrected candidate passes install, installed native/reader smoke, same-version reinstall, another installed smoke and uninstall. A second flow passes a registration-version upgrade from a test-only1.85.999 installer to1.86.0, installed smoke before/after, unchanged owned profile sentinel bytes, and removal of the owned app and registration. The previous-version fixture uses the current app payload; this exercises installer identity/version replacement, not an old schema migration. The ordinary Brief profile was neither opened nor mutated.

The final integrity flow checks435 installed resource files and ARM64 native headers at both installation stages. Exact hashes and runtime evidence are in [the runtime record](windows-packaging-runtime.json). Temporary install roots are removed only after process settlement, successful uninstall and owner verification.

The inspected pinned NSIS compiler, installer shell and bundled7za tool images are x86. They run as separate packaging/installer processes under Windows compatibility; their exact hashes are recorded. The native app, Node, Electron and app addons remain ARM64. The toolset's arm64 directory name is not taken as architecture proof.

Mac packaging/native execution, final Windows/Mac gates, complete live-source/model acceptance remain outstanding; both private helper releases are now published with verified authenticated installation. This checkpoint does not establish full parity or authorize OpenSpec archive.


Committed b77c348c candidate rebuild: npm run package:win:arm64 exits0. Installer SHA256 51957221fa92f1d52d7659614b7ba1e48345d5900c64f410b6056e281983c865; unsigned and unpublished. Current installed435-resource verification, same-version reinstall,1.85.999 registration upgrade,4 installed native/reader smoke cases with System32-only PATH, owned profile sentinel preservation and clean uninstall pass. Previous-version fixture uses the earlier current app payload and tests registration upgrade, not historical schema migration. The application sources stayed unchanged during the build; subsequent edits are test fixtures only. Real source/model, final unrestricted Windows/Mac gates remain pending. Subsequent approved private helper publication/download/owned-install acceptance passed; updated Windows hosting locks require a fresh final candidate build.

## PDF host validation boundary

The b77c348c installer and its 435-resource/native smoke results predate discovery of CRLF checkout bytes in the two pinned PDF host assets. Their canonical LF bytes match both the trusted Git blobs and the existing SHA pins; restoring those bytes makes the development read-only PDF controls pass. The existing .gitattributes already requires LF. A fresh package and installed PDF check are still required; the earlier installer results do not establish working PDF host controls.


## Reconciled1.86.1 native candidate

Sourcef997c6a6 (candidate6f029bb0 adds metadata only) builds the unsigned, unpublished installer. SHA256: d1c04881192713c2c8e7ef1c4c1c4cf8272e213f3238ee177213e3a33b9155d6; 197003340 bytes. Both unpacked tests pass with System32-only PATH: real native/helper execution and sandboxed two-page PDF rendering with Save/Print/editor controls hidden. The old artifact failed the same PDF control check.

Both owned install flows pass, with435 verified resource files and8 installed native/PDF smoke cases across install/reinstall and registration upgrade1.85.999→1.86.1. Uninstall/registration cleanup and owned-profile sentinels pass; the normal profile is untouched. The previous-version fixture uses the current candidate payload and proves registration replacement, not historical schema migration. This closes the earlier PDF host packaging boundary; full Windows/live/model/Mac acceptance remains open.

Final foundation refresh on2026-10-23 supersedes the historical candidate checkpoints above: fresh unsigned1.86.1 installer SHA256 0b575f49e00ec35b3505aca1164e007e3ffcf7c1afbdaf76771302f23d4e3334;2 packaged and8 installed native/PDF cases passed,435 resources verified, current reinstall and1.85.999 registration upgrade preserved owned profile bytes, and owned uninstall cleaned registrations. See [the delivery record](windows-foundation-delivery.json). No historical schema migration, Mac execution, signing or public app publication is claimed.
