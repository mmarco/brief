# Trace a desktop request end to end

Suppose a Slack message in Content lists an image, but opening the message shows no preview. There are two separate facts to establish: Brief knows the message has an attachment, and this window is allowed to read a verified local copy. Trace a live native image through these owners before changing the viewer.

<DiagramFigure name="attachment-request" title="How a reader obtains a local image" :height="360" />

| Step | Code owner in the checkout | What to inspect |
| --- | --- | --- |
| Request | `src/shared/web/contentMedia.ts`, `src/shared/web/ipc/contract.ts`, `src/preload/index.ts` | The renderer uses the typed Brief facade. The declaration identifies the channel and validates its argument tuple. Attachment actions refer to stored IDs. |
| Dispatch | `src/main/ipc/registry.ts`, `src/main/ipc/media.ts` | Main validates the sender and arguments before running a handler. A foreground read serves an explicit open. Quiet refresh work uses the background reader lane. Both lanes use the same read catalog. |
| Look up evidence | `src/db/contentMedia.ts` | The focused reader query supplies attachment facts for the record. Check whether this is a real attachment and whether Brief has a private copy. A mail body part or cloud link cannot supply local image bytes. |
| Grant and serve | `src/main/media/contentMedia.ts`, `src/main/media/sourceMediaProtocol.ts` | Main checks the current record, account lifecycle, attachment fingerprint and file identity. A qualifying window gets a scoped grant. The media protocol checks the grant before serving the resource. |
| Release | `releaseContentMedia` in the same contract | Closing or replacing the detail releases its grant. Revocation on deletion stops active access. A saved Ask excerpt carries no live media authority. |

## Diagnose the first missing fact

If there is no attachment row, start at the source repository. If the row exists but the file is unavailable, inspect acquisition status. If a verified file exists, inspect the grant’s record revision, window and lifecycle before investigating the decoder. Never accept a renderer-supplied path as a shortcut around that chain.

A retained record marked **Deleted at source** has a narrower path for verified held copies in its retained Content detail. A list thumbnail or historical Ask citation does not acquire that authority. For the renderer-side actions see [Knowledge](../knowledge). The detailed ownership rules are in `docs/designs/reader-media.md`.

From a prepared checkout, run `npm exec -- vitest run src/main/ipc/media.test.ts` for the handler boundary. A rendering regression needs the corresponding isolated reader or file-preview Electron spec as well. [Choose a test](./choose-tests)
