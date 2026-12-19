# How ingestion works

Brief imports records in finite passes while the app is open. A connector knows how to read its source. A source repository knows how to store that source’s data. The ingestion code connects the two and records enough progress to resume an interrupted pass.

<DiagramFigure name="ingestion" title="The commit boundary" :height="368" />

## Check access at startup

Main opens the window first. After browser cleanup and upgrade checks, Brief gives connection checks up to 10 seconds before automatic imports. Up to 6 independent identities can use the browser at once. Services on the same identity share a check. Checks that need the same session selection run in sequence. Local checks use no browser slots.

Unresolved checks continue in the background. The scheduler preserves each source’s eligibility time, retry delay and checkpoint. See [connection checks](../source-help#check-connections) for the status controls.

Browser imports have a separate startup window. After the provider allows a request, Brief gives the page up to 75 seconds to open and show its first readiness signal. Navigation can use up to 45 seconds of that time. Shorter limits still apply. Teams must show both its profile button and a matching membership response before Brief reads the cache.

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
| A browser page starts without the expected request | Brief treats the page as temporarily unavailable. A response that fails validation still produces a data-reading error. |
| The Teams profile check times out during cache import | Brief can repeat the identity check once per pass. It must verify the same account before saving the batch. |
| A connector delivers a committed batch again | Ingestion recognizes the batch receipt and returns the saved result. |
| An old batch arrives after Disconnect | Disconnect advances the account generation. Ingestion rejects work from the earlier generation. |
| An Apple Contacts read stops halfway | Brief keeps the pages it committed. Only the iCloud change set's deletes remove a card, so a short read deletes nothing. |

After recovery, Settings clears the current failure. To investigate an earlier interruption, look for `[source-import]` and `[teams-history]` in the local log. These entries retain the stage and failure category until log rotation. They omit account identifiers and message content.

## When a source record disappears

For Obsidian, a completed, accessible vault walk can establish that a previously seen note is missing. Brief retains the last acquired version and labels it **Deleted at source** in retrieval results. Excluding a note in Obsidian has a different effect. Brief withholds it from Search and Ask.

Disconnect stops future checks. **Keep** retains the local records. **Delete** makes the account’s records unavailable and removes its imported data and owned evidence in resumable stages. Both choices leave the source vault intact.

For the envelope types, snapshot rules and fixture workflow, see `docs/CONNECTORS.md` in the checkout. For the vault-specific rules, see `docs/sources/obsidian.md`.
