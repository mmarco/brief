# Readable private attachment filenames

The shared publisher stores Gmail, Apple Mail, iMessage, WhatsApp and Slack private
copies at `source-files/<source>/<account>/<safe-filename>`, with no attachment
subfolder. Source names, MIME/type identifiers, bytes and stable attachment IDs
remain source-owned metadata; sanitizing affects only the filesystem leaf.
ID-only file actions resolve paths in main.

The first available name remains unsuffixed. Duplicates use the source message
local minute: `Statement (2026-09-27 14-35).pdf`. A further collision adds an
initial eight-character attachment ID, extended if needed. A missing timestamp
uses first allocation time. Migration 045 freezes names and timestamp suffixes
across retry, restart and timezone changes. Case/Unicode collision keys are
conservative; exclusive creation arbitrates the filesystem. Unexpected occupants
are never overwritten. Retired collision keys remain reserved until account
deletion; the cost is a small durable row per allocated or rejected name.

`sourceFileName.ts` owns leaf sanitizing, metadata extension maps, fallbacks and
suffix budgeting within 240 UTF-8 bytes. `sourceFileType.ts` recognizes only
bounded PNG/JPEG/ICO headers for generic iMessage payloads or inconclusive
extensionless iMessage names. Ordinary supplied extensions remain intact;
unknown generic payloads retain `.pluginPayloadAttachment`. This is format
evidence, not file conversion, a decoder or shared-link card reconstruction.

New acquisition runs in the backfill worker with opaque exclusive temporary
files. `sourceFileStore.ts` assigns a durable reserved destination after bytes
are available, uses an exclusive hard link, commits the verified ready path and
journals temporary cleanup. Reservations record operation tokens and filesystem
inode/device evidence so cleanup cannot delete an unrelated occupant. Current
paths are always protected. Names are not recycled while stale work can address
them; account deletion reconciles journals and exact owned files before removing
reservations. Roots/account folders remain private and per-file cleanup leaves
them in place. There is no recursive per-attachment directory cleanup.

Main's `sourceFileNaming.ts` coalesces Reveal requests and locally names legacy
copies on demand, including disconnected retained accounts. A durable relocation
journal holds the exact fingerprint/revision, source generation, connection
generation, old/new paths, reservation token and byte verification. Exclusive
hard links preserve the old verified copy through the fenced path commit. Boot
recovers only unfinished journal entries in bounded async batches. The worker
never recovers main's live relocation journals. Local failures preserve the old
copy and can be retried; no provider call, source permission or retrieval index
is needed. Originals are read-only and never linked into Brief's store.

Bulk normalization of never-revealed old files remains deferred in TODOS.md.
Ask/MCP results and network behavior are unchanged.

Migration 046 adds durable device/inode evidence to the four cleanup queues
and indexes their path lookups. Cleanup of relocated opaque paths verifies
that evidence before unlinking, so a replacement occupant survives. Recovery
upgrades older committed relocation journals from their reservation evidence.
Migration 045 remains unchanged for profiles that already applied it.
