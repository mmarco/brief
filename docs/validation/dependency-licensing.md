# Dependency license review

Reviewed on December 4, 2026, against `23649b07` on `main`. The scope includes
the [npm lockfile](../../package-lock.json), the [desktop package configuration](../../electron-builder.yml),
pinned helpers and media, and identifiable reused source. The review found no
license conflict that prevents applying standard AGPL 3.0 to Brief's original
source. A binary release requires the checks below for the actual distribution.

## Findings

| Component | License and release considerations |
| --- | --- |
| npm dependencies and Electron | Reviewed the 575 third-party production package entries in the root install tree across all supported platform variants, including transitives. The declared licenses are permissive, public-domain dedications, SIL OFL, MPL 2.0, or LGPL 3.0 terms. The installed `format@0.2.2` README identifies MIT despite missing lockfile metadata. Development-only `png-js@2.0.0` supplies an MIT license. Electron is MIT and supplies Chromium's separate notices. Retain applicable notices for bundled modules, including modules in the renderer build. [Electron license](https://github.com/electron/electron/blob/v44.3.0/LICENSE) · [GNU license compatibility notes](https://www.gnu.org/licenses/license-list.html) |
| Search port and SQLite | The TypeScript port and copied fixtures from sqlite-rag-mcp carry an upstream MIT notice in [the port record](../../src/db/rag/UPSTREAM.md). Keep that notice with redistributed copies of the port, including bundled builds. SQLite is public domain and sqlite-vec offers MIT or Apache 2.0. [SQLite copyright](https://www.sqlite.org/copyright.html) · [Windows sqlite-vec pin](../../resources/sqlite-vec.lock.json) |
| Raster and SVG decoding | `libheif-js` includes LGPL 3.0 WebAssembly. Sharp is Apache 2.0 and its platform builds include LGPL libvips and other native components. Sharp's notices identify Cairo as MPL 1.1. Upstream [Cairo 1.18.6](https://cairographics.org/releases/cairo-1.18.6.tar.xz) also offers LGPL 2.1 terms for its library implementation. Preserve the applicable notices and source for the native libraries. For LGPL combined works, verify the library replacement or recombination path on each target, including the WASM wrapper. The reviewed resvg-js 2.6.2 source uses MPL 2.0 with no secondary-license opt-out in its entry-file notice. Preserve MPL notices and make the MPL-covered source available. Media dependency record · [Sharp component notices](../../resources/media-notices/sharp-libvips-third-party.txt) · [resvg-js source notice](https://github.com/thx/resvg-js/blob/v2.6.2/src/lib.rs) · [MPL 2.0 §§3.2–3.3](https://www.mozilla.org/en-US/MPL/2.0/) · [LGPL 3.0 §4](https://www.gnu.org/licenses/lgpl-3.0.html) |
| FFmpeg, PDF.js, and fonts | Brief ships FFmpeg 9.0.2 as a separate executable with the LGPL build recorded in the media dependency record. Provide the exact FFmpeg source and build instructions. PDF.js 6.3.289 is Apache 2.0 and carries separate component notices. Its Liberation fonts are separate assets under GPLv2 with font exceptions. Preserve their notice and make the matching font source available under those terms. Preserve the SIL OFL terms on the app's bundled fonts. [FFmpeg licensing](https://ffmpeg.org/legal.html) · [PDF.js Liberation font license](https://github.com/mozilla/pdf.js/blob/v6.3.289/external/standard_fonts/LICENSE_LIBERATION) |
| WhatsApp helper | The reviewed Mac binary's Go build metadata and the pinned Windows source both identify `go.mau.fi/libsignal@v0.2.2`, which is GPLv3. They also identify MPL 2.0 whatsmeow and go-util. Brief invokes `wacli` as a subprocess. The helper's MIT notice covers its own source. A distributed build of the linked helper has GPLv3 corresponding-source obligations, including the exact private fork revision and build inputs. Brief's AGPL license is not a source offer for those files. [Helper pins](../../wacli.lock.json) · [libsignal license](https://github.com/tulir/libsignal-protocol-go/blob/v0.2.2/LICENSE) · [whatsmeow license](https://github.com/tulir/whatsmeow/blob/35ae40906e74/LICENSE) |
| Other bundled helpers and local models | The pinned `imsg`, `gog`, `slacrawl`, Ollama, and Prism llama.cpp projects have MIT top-level licenses. Validate embedded dependency notices against each release binary. The local Nomic and Bonsai model weights are downloaded separately and have Apache 2.0 terms. [imsg](https://github.com/openclaw/imsg/blob/v0.8.1/LICENSE) · [gog](https://github.com/openclaw/gogcli/blob/v0.40.0/LICENSE) · [Ollama](https://github.com/ollama/ollama/blob/v0.23.2/LICENSE) · [Prism llama.cpp](https://github.com/PrismML-Eng/llama.cpp/blob/prism-b10735-842b188/LICENSE) · [Nomic](https://ollama.com/library/nomic-embed-text:v1.5) · [Bonsai](https://huggingface.co/prism-ml/Ternary-Bonsai-2-27B-gguf) |

## Before distributing a binary

1. Inspect the final macOS and Windows archives. Include the Brief license and all applicable third-party notices.
2. Provide the corresponding source for each Brief build. Include the revision, packaging scripts, and other necessary build inputs.
3. Use the [WhatsApp helper source procedure](../BUILD.md#whatsapp-helper-source) for the bundled `wacli` build. Check that a recipient can obtain the exact source without private GitHub access.
4. Verify the source and replacement obligations for the LGPL media builds. Include the applicable MPL-covered sources and other separately licensed assets.
5. Check the install instructions from a clean checkout without access to Brief's private helper repositories. Document how people can obtain the required build inputs.

The review did not build or certify release binaries. The inventory does not
establish the license of every component embedded in downloaded binaries, the
redistribution rights for every repository asset, or compliance with app store
terms. Review those separately for the release candidate.

### WhatsApp helper verification

On December 4, 2026, both source archives regenerated at the SHA-256 values in
[`wacli.lock.json`](../../wacli.lock.json). The archives retained the pinned
`go.mod` and `go.sum`. The Apple Silicon helper built and reported version
`0.19.0-brief.6` with module downloads disabled. The Windows ARM64 helper
cross-compiled on the Mac with module downloads disabled. Both rebuilds used
the same module paths and versions as the pinned binaries. The package check
verified the source archive and notices inside an unsigned Mac app bundle.
The signed DMG and native Windows installer checks remain open.
