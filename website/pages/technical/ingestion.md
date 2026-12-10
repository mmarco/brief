# How ingestion works

Brief imports records in finite passes while the app is open. A connector knows how to read its source. A source repository knows how to store that source’s data. The ingestion code connects the two and records enough progress to resume an interrupted pass.

<DiagramFigure name="ingestion" title="The commit boundary" :height="368" />

## Follow one note from disk to Search

1. **Connect the vault.** Main handles the folder picker and schedules the account’s import. Acquisition runs in the backfill worker. For Obsidian, the connector walks the vault, compares files with its stored inventory and reads new or changed notes.
2. **Describe the change.** The connector emits a versioned envelope. It identifies the source, account, import generation and batch, and carries a checkpoint and source-specific mutations. An Obsidian payload can preserve note details that have no equivalent in a mail message.
3. **Commit the batch.** Ingestion validates the envelope and checks that the account is enabled and the generation still matches. In one SQLite transaction it writes the record and source-specific rows, saves the checkpoint and batch receipt, and queues the work that derives Contacts and the search index.
4. **Make the record searchable.** Content can read the stored note. Separately, the retrieval worker [prepares searchable text](./indexing) and updates the index used by Search and Ask. Other projection work derives Contact information where the source supplies it. Settings reports import, indexing and file-copy progress separately.

The contract is in `src/source/contract.ts`. Follow a batch through `src/index/sourceIngestion.ts` and the source’s implementation of `src/db/source/sourceRepository.ts`. The queued work starts in `src/db/source/sourceProjector.ts`.

## What happens after an interruption?

| Event | How Brief handles it |
| --- | --- |
| A batch fails before commit | The transaction rolls back. A later pass can resume from the last committed checkpoint. |
| A connector delivers a committed batch again | Ingestion recognizes the batch receipt and returns the saved result. |
| An old batch arrives after Disconnect | Disconnect advances the account generation. Ingestion rejects work from the earlier generation. |
| An Apple Contacts read stops halfway | Brief keeps the pages it committed. Only the iCloud change set's deletes remove a card, so a short read deletes nothing. |

## When a source record disappears

For Obsidian, a completed, accessible vault walk can establish that a previously seen note is missing. Brief retains the last acquired version and labels it **Deleted at source** in retrieval results. Excluding a note in Obsidian has a different effect. Brief withholds it from Search and Ask.

Disconnect stops future checks. **Keep** retains the local records. **Delete** makes the account’s records unavailable and removes its imported data and owned evidence in resumable stages. Both choices leave the source vault intact.

For the envelope types, snapshot rules and fixture workflow, see `docs/CONNECTORS.md` in the checkout. For the vault-specific rules, see `docs/sources/obsidian.md`.
