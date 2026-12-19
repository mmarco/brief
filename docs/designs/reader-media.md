# Local reader media

Live Gmail, Apple Mail, Outlook Mail, iMessage, WhatsApp and Slack details in Content and Inbox show
acquired attachments beside inert Markdown. An Outlook cloud link is never a
copy, so it never has media; it offers Open for an `https` link only. Visible conversation attachments and Knowledge attachment rows can lease small image thumbnails from verified local copies. Leaving the view releases the leases. Opening a message, a file pane or a tooltip does not start a transfer. Eligible message attachments below 25 MB download through their source owner. Larger files and unknown-size files require Download. Notes and Calendar acquisition remain separate follow-ups.

Obsidian details also display native images/videos read from the vault in place.
They do not request format conversion, a private preview cache or PDF viewing;
the expanded display paths below apply to the six acquired-copy sources.

## Original email height

Measure the script-free frame after load and when its document or body changes size. Reset the old height before measuring so the frame can shrink. Allow for horizontal scrollbars. Keep the reader as the vertical scroll owner.

## Libraries and supported display paths

| Input | Display path | Library / engine |
|---|---|---|
| PNG, JPEG, GIF, WebP, ICO, AVIF | Native original | Electron 44.3.0; YARL 3.32.2 |
| HEIC / HEIF | Selected primary image → raster; primary first | heic-convert 2.1.0, libheif-js 1.23.2 |
| TIFF | Selected page → oriented raster | Sharp 0.35.5, libvips 8.18.7 |
| Static SVG | Validated self-contained XML → PNG | resvg-js 2.6.2; packaged Liberation Sans |
| MP3, M4A/AAC, Ogg/Opus, WAV, FLAC | Native original first; one AAC fallback | Plyr 3.8.4; Electron / FFmpeg |
| MP4, MOV, WebM, Ogg video | Native original first; one normalized fallback | YARL Video; Electron / FFmpeg |
| AVI, MKV, WMV, FLV, MPEG, 3GP | Probe → remux or transcode | FFmpeg 9.0.2; libvpx 1.16.0 / libopus 1.6.1 |
| PDF | Explicit View PDF → separate local window | Complete PDF.js generic viewer 6.3.289 |

Container support is not a promise for every stream. Encrypted/DRM recordings,
corrupt inputs and prohibited SVG features retain Reveal and a preview-only
failure. Originals, filenames, MIME, source transfer status and Ask-visible
fields never become preview data. There is no schema migration or extraction.

YARL supplies Inline, Video, Zoom, Fullscreen, Captions and Counter. Plyr supplies
all audio controls; its exact upstream SVG sprite is bundled locally. The
adapters supply slides, captions, status and source lifetime, not custom viewer,
player or navigation controls. Adjacent preload is zero, native preload is
metadata only, autoplay is off and only the selected page is prepared. Stable
attachment/page identities preserve selection as other attachments arrive.
The gallery loads lazily and an error boundary preserves the text reader.

## Image previews in Inbox and Chat

Each reader owns a preview outside its scrolling history. A separate Slack thread has its own preview.
The underlying reader stays mounted and inert. The list and neighboring panes stay usable.
A thumbnail opens one file. A WhatsApp album opens at the selected member and keeps the order of the loaded members.
The original message owns the actions even when an HD copy supplies the image.

The inline YARL gallery supplies zoom and navigation. Only standalone galleries use the Fullscreen plugin.
In a pane, **Full screen** hides the controls without a browser or window transition.
Pointer movement reveals the controls for 2.5 seconds. Keyboard interaction keeps them visible.
Escape closes a menu first, exits Full screen next and then closes the preview.
**Close preview** dismisses either mode and restores focus. Closing or changing the selection releases the preview grant.

## Ownership, IPC and original verification

`shared/web/contentMedia.ts` is the live-only manifest/preparation contract.
The sole IPC declaration provides `contentMedia`, `prepareContentMedia`,
`releaseContentMedia` and `openContentPdf`. Work names a current grant, stored
attachment ID, page 0–99, normalization boolean and bounded random request token.
It never accepts source selectors, resolver paths, converter commands or PIDs.
The reader worker's focused `db/contentMedia.ts` query excludes bodies and mail
body parts. Main rechecks record revision, account deletion, tombstone,
attachment fingerprint and acquired copy before issuing authority.

Retained records (retain-deleted-source-records). A record retained Deleted at
source keeps its held, verified copies, readable only through its retained
Content detail reader: `readContentMedia` and main's owner pass
`{ retained: true }`, and every grant is bound to the record's lifecycle epoch,
current version and revision, so a transition or a new version revokes it at
the next request. Thumbnail-purpose grants (a Contact's conversation), saved
copies, citations, Ask activity and the Ask thread pane never receive retained
media. A WhatsApp tombstone Brief retains no version for lists no file.
Replacing a current attachment does not destroy a copy an older retained
version still owns (`source_version_attachment_copies`); identical bytes
returning re-adopt it. Delete from Brief, from acceptance: `revokeRecordMedia`
records an epoch floor, aborts the record's pending preparations, drops its
grants (aborting streams) and closes its PDF windows; the purge job then holds a
durable `media:<source>` receipt until `cleanupRecordMedia` has removed every
cache output of the record, pinned ones included, after its conversion
processes exit. Originals in provider stores and vaults are never touched.

`main/contentMedia.ts` owns random 256-bit grants bound to the issuing Brief
window/top frame. `sourceFileSafety.ts` verifies containment, symlinks,
inode/device/size/mtime and holds an opened descriptor. Original native legacy
copies also hash their acquired bytes asynchronously, with immediate cancellation.
Every native image/audio/video URL requires compatible bounded binary header
evidence, including files with an explicit supported source MIME. Disguised
SVG/HTML and empty files retain their original status and Reveal action without
receiving a decoder URL.
Convertible copies defer digest verification to the selected utility job;
warm cache reuse still verifies the current original digest in that worker.
Original identity is checked again before publication and derivative reads.
No path or byte buffer crosses renderer IPC. Each refresh can reuse only the
grant its caller already holds; initial concurrent reads get independent grants.
Hints coalesce, and stale responses cannot revoke a successor's grant.

`sourceMediaProtocol.ts` retains its image/media-only `brief-media` boundary:
standard/secure/stream privileges, no CSP bypass, generic fetch or service worker.
Native originals use stored attachment IDs; derivatives use independently random
resource IDs mapped only in main. Both require the trusted current owner and
verified file descriptor. Raw PDF, SVG and generic bytes have no decoder URL.
GET/HEAD streams in 64 KiB chunks with single byte ranges, 206/416 and no-store.
Release aborts streams. Foreign/child frames, missing identity and generic fetch
fail closed; Electron's ambiguous parent-loader attribution means any child
frame revokes the grant. Markdown's image/HTML suppression remains unchanged.

## Knowledge attachment entry

Knowledge passes the stored record and attachment IDs to main. Selecting the file opens the file pane and can request one eligible file. The current source file owner verifies the copy and publishes progress. **Open source message** opens the exact owning message in the Inbox reader with the existing attachment row. Opening surrounding context, restoring a visit or refreshing a reader does not start a transfer.

The Knowledge file pane shows the selected image attachment through its source record’s media grant. An added file has a separate local ID. Brief verifies its managed copy before Reveal, Save a copy, PDF preview or PNG preview. Main issues an image grant for the selected PNG and the trusted window. Removing the managed copy leaves the picked original in place.

The Knowledge PDF preview uses a sandboxed WebContentsView and a dedicated viewer session. PDF.js owns document scroll, page changes and zoom in the pinned footer. Main binds the surface to the selected file and trusted window. The surface leaves the pane on scope loss, file replacement, source drill-down or close. **Open PDF** uses the full isolated viewer in its own window.

## Saved custom emoji (`brief-emoji:`)

`brief-emoji:` is the fourth image scheme, beside `brief-media:`, `brief-drive-preview:` and `brief-email-image:` (add-slack-custom-emoji-images). `src/main/media/emojiProtocol.ts` owns it, and `installMediaProtocol` composes its guard into the session's one `onBeforeRequest` listener.

- The address is `brief-emoji://e/<image id>`. The id is 32 random hex characters from `slack_emoji.image_id`. It names no file, no emoji and no workspace.
- Main answers only an `image` request from the top frame of a trusted Brief window. A child frame (the email frame included), a fetch and any other window are refused.
- The answer carries the row's verified type, `X-Content-Type-Options: nosniff` and `Cache-Control: no-store`. Every other request gets a 404 with no body.
- The scheme is in `img-src` of `src/renderer/index.html` only.
- `?still=1` serves the first frame of an animated image as a PNG, for Reduce motion. Main makes it one time in a media worker (`still` work) and keeps it beside the image as `<hash>.still.png`.

This scheme has no per-record grant, on purpose. An attachment belongs to one record, and a grant binds its file to that record's lifecycle. An emoji belongs to the workspace and repeats across thousands of records, so a grant for each view would add a main round trip to every message with an emoji. The random id, the frame check and the deletion of the account's rows are the bounds. The trade-off is in the change's design, D4.

## Conversion processes and cache

The reader/backfill/retrieval workers keep their roles. A fifth, lazy media
utility process (`media-client.ts`, `media-worker.ts`) opens no database and
performs bounded recognition, original verification/staging and image conversion.
Main's `media-pipeline.ts` schedules one active job and eight queued distinct
representations, deduplicating current leases. Last-lease release terminates the
actual utility/helper, awaits exit and removes staging before starting a successor.
Remaining shared leases may finish. Worker identity and request generations
fence late replies. Shutdown awaits owned child exit before closing the database.

Main spawns absolute, verified FFmpeg/ffprobe paths asynchronously with fixed
argument arrays, closed stdin, bounded diagnostics and restricted environment.
It passes only a descriptor-verified staged single file. Input protocols and
demuxers are allowlisted, network support is compiled out, and MOV external data
references are disabled. HLS/concat and external-reference probes are refused.
H.264/AAC MP4 is preferred; VP9/Opus WebM is the bounded fallback. Compatible
H.264 or VP8/VP9 streams can be remuxed first. Native decode failure requests
normalization once, with no automatic retry loop or new download attempt.

`media-cache.ts` keeps completed bytes/metadata in
`<userData>/media-previews/<source>/<account>/complete/` and private job staging
beside it. Keys include verified original SHA256, source/account/attachment,
policy/decoder/helper versions and page/representation, never source filenames
or grant URLs. Publication uses atomic rename and current checks. Startup
removes interrupted staging and verifies completed artifacts before admission;
each reuse verifies bytes again. LRU uses actual artifact sizes, reserves input
plus output space and skips pinned representations. Cache bytes confer no
access authority and are never indexed. Keep-disconnect retains them; accepted
account Delete cancels/reaps jobs before removing account cache and records, and
Delete from Brief removes one record's outputs (above).
Replacement/tombstone hints revoke access and cancel live leases. Historical
cache entries are checked at startup and on each lookup, with stale entries
removed lazily; the 250 ms reader poll never scans historical cache entries.

## Display budgets

| Budget | Limit |
|---|---|
| Image input / SVG input | 100 MiB / 10 MiB |
| Selected image/page | 64 megapixels; 100 primary images/pages |
| Raster preview | Edge 4096; 32 MiB; alpha retained where supported |
| SVG complexity | 100,000 nodes, depth 64, bounded CSS; ≤32 embedded PNG/JPEG/WebP rasters, 2 MiB each / 8 MiB total |
| Audio/video conversion | 1 GiB input; 60 minutes; 512 MiB output |
| Converted video | Up to 1920×1080 / 30 fps; no upscaling; two processing threads |
| Probe / image / remux / transcode | 10 / 30 / 30 / 180 seconds |
| Managed completed/staging/reserved disk | 2 GiB |
| PDF original | 256 MiB |
| Aggregate owned media/PDF RSS target | 1 GiB, sampled every 250 ms when available |

These are display limits, not acquisition limits; native originals retain their
existing display path. Native allocations are monitored with macOS RSS for
owned utility/helper/PDF renderer PIDs. V8 heap settings are not a native cap.
Sampling can overshoot between polls and unavailable metrics cannot establish a
memory ceiling. Deadlines and input/pixel/output limits remain independent.

SVG validation rejects scripts, events, animation, entities, foreign namespaces,
external URLs/files/fonts/CSS, encoded references and nested active data. resvg
gets only packaged fonts and no resource resolver. Bounded self-contained raster
resources are decoded under the same pixel budget. Raw SVG is never served.

## Separate PDF window

`pdf-viewer.ts` binds one random capability and dedicated in-memory session to
one sandboxed, isolated window and its originating detail grant. There is no
Node, Brief preload or IPC bridge. The `brief-pdf` document endpoint accepts
bounded verified-descriptor GET/HEAD/ranges only from that exact parentless
viewer frame; other windows, guessed tokens, paths and the main renderer fail.
The separate asset endpoint serves hash-pinned upstream assets/host files only.
Its local fetch/CORS/worker privileges do not relax Brief's main session.

The complete upstream viewer supplies pages, navigation, zoom, search and
password dialogs. Scripting, XFA, editors, file-open/drop, printing, downloading
and embedded-file actions are disabled. Preferences/passwords are session-only.
PDF.js's localized document errors use the user-approved native alert adapter.
Only a real trusted click captured in the locked host script can request an
external link through main's existing URL policy; direct navigation/new windows
and automatic remote requests are denied. General permissions and downloads
are refused. Search stays inside PDF.js and never becomes Search/MCP content.

Leaving the detail, deletion/replacement, child-frame creation, crash or shutdown
revokes streams and closes the window. A main-owned 30-second loading watchdog
pauses for the supplied password dialog; completed/error documents clear it.
An unresponsive renderer is closed independently of the reader. PDF renderer
RSS participates in the aggregate media memory monitoring.

## Resources and evidence

The shared pinned helper installer builds both macOS architectures from locked
source hashes/compiler/SDK/flags and verifies immutable output/payload hashes.
LGPL-compatible FFmpeg flags, codec lists, source/build provenance and notices
are packaged. No runtime download or PATH fallback exists. Sharp/resvg native
bindings are unpacked for production. PDF viewer assets and packaged fonts are
pinned by SHA256; the full dependency/license matrix is in
dependency validation.

D90 keeps dev helpers/viewer assets in the selected worktree. The shared
Brief-Dev bundle remains at its mandated path and is never casually rebuilt,
re-signed or relocated for this feature. Tests use only owned temporary profiles.
See expanded validation and the original
native reader validation.
UAT setup (complete-uat-ws07): the fixtures' `media` corpora acquire these files through the normal
paths. `e2e/reader-media-fences.spec.ts` (exact same-name copies, record-bound grants, revocation on account
Delete), `e2e/reader-media-outlook-slack.spec.ts` and `e2e/reader-body-states.spec.ts` cover what the earlier
specs did not.

Notes, Calendar acquisition, CID/exact source layout, explicit remote loading,
Office/archive viewers and OCR/transcription/retrieval extraction remain in
TODOS.md. `gstack-shortcut(dec-reader-media-gallery)` retains its documented
cost: an inline email image appears outside its original source position.

## Search preparation

Main sends verified bytes to a separate file analysis worker. The worker bounds decoded images to 64 million pixels. It applies image orientation, limits the long edge to 1536 pixels, flattens transparency on white, and emits JPEG without source metadata. For PDFs, it extracts native text from the selected one-based page and renders that page to JPEG. It does not reuse the isolated reader frame or its document grants.

Local OCR uses packaged English Tesseract data and makes no network request. Nomic Vision uses a separate, explicitly downloaded ONNX file. The worker normalizes its 768-value output. If OCR or Vision is unavailable, the caller records the missing stage and can retain native text. The caller owns cancellation and revision checks before it publishes a result.
