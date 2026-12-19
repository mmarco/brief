# Obsidian — detail AGENTS.md points to

See also: [Obsidian design](../designs/obsidian-source-storage.md).

### Obsidian

- `ObsidianSourceConnector` (`src/connectors/obsidian/`), `obsidianRepository`
  (`src/db/obsidian/obsidian.ts`), `src/main/obsidianSourceDriver.ts` and
  `src/main/sources/obsidian/`, migration 049. Design and D93–D104:
  [docs/designs/obsidian-source-storage.md](../designs/obsidian-source-storage.md).
- **An account is one vault folder** (`obsidian:<canonical path>`), bound to
  its device and inode; a different folder there is "vault replaced" until
  Reimport. Connect shows main's folder picker (the path never comes from the
  renderer), requires `.obsidian/`, and refuses overlap with a connected vault.
  Each vault has a context the user picks (Mixed = `ambiguous` by default,
  D100); `brief:setObsidianVaultContext` relabels stored notes without reading
  the vault.
- **The vault is read in place, never written, and Obsidian is never asked**
  (D93). Only `ObsidianFs` (`src/connectors/obsidian/fs.ts`: list, lstat,
  open read-only with O_NOFOLLOW, read, close) touches it; a spy over all of
  `node:fs` pins that. Dot-entries and symbolic links are skipped;
  `.obsidian/app.json` is the only settings file opened (Excluded files, D102).
- **Every check walks and stats every file** against the stored file list
  (`obsidian_files`, the checkpoint) and reads only new or changed notes
  (D95); a file that moves while read is retried next check; a cloud
  placeholder (`size > 0`, no blocks) is never opened. A note's file row
  commits with the note (the per-check repository's `sighted` hook).
- **A note is `note:<uuid>`, minted by Brief** (D99): a move or rename keeps
  the record (inode, restore at its path, one unique content match).
- **Removal is a revision** (D98): a note missing after a complete,
  accessible walk that saw a note, or excluded in Obsidian (D102), is
  republished with `removedAt` and a reason; Content keeps it, marked.
  - **Missing from the vault** is the source's deletion proof
    (retain-deleted-source-records; it replaces the part of D98/D102 that hid
    a missing note from retrieval): Brief keeps the note's last acquired
    version, marks it Deleted at source (`missing-from-vault`, observed at
    `removedAt`), and Search and Ask's record tools return it once, labelled.
    A valid reappearance restores it to current.
  - **Excluded in Obsidian** (D102) stays a withheld note, never a deletion
    claim: `sourceEligibleSql` hides it from Search and every Ask tool.
  - **Delete from Brief** removes the note's versions and its `obsidian_files`
    row, and suppresses content-free digests of its verified identity (account
    key and minted note key) and of its vault path (the `vault-path:` alias). Obsidian's
    identity is the path, so a note later created at the same path is never
    imported, even an unrelated one, and there is no restore; a renamed note
    imports as a new record. The vault itself is never written. See source record lifecycle.
- **Every note is all-day** (D101): its timestamp is the all-day key of its
  note date (`date`/`day` property or inline field, else a date in the file
  name, else the modification day).
- **Links resolve outside the revision** (D97): resolution and `target_path`
  are written by `resolveObsidianLinks`, from stored text only.
- **Embedded media is read from the vault, never copied** (D104): `obsidian`
  is a `CONTENT_MEDIA_SOURCES` member; `openVaultFile` shares every
  `sourceFileSafety.ts` check and matches the file to the last check's
  identity; Reveal names an embed by `obsidian_note_links.embed_id`.
- **Grammar** (D94): `src/shared/web/obsidianMarkdown.ts` is the one owner;
  `@flowershow/remark-wiki-link` is pinned at 3.4.0, its last MIT release
  (4.0.0 ships no code and an AGPL-3.0 licence), with its tokenizers bounded.
- **Callouts and highlights show only in a note** (preserve-source-formatting,
  design D4
  and D8). A reader names the `obsidian` dialect (`bodyDialect`,
  `src/shared/web/sourceBody/`), and the viewer then adds the grammar owner's
  highlight and callout plugins (`remarkPluginsFor`). Each line break of the
  note shows as a line break. Other sources and Ask answers keep `[!type]` and
  `==` as typed. Compact previews show a callout's title and text and a
  highlight's text (`readableMarkdown` with `{ obsidian: true }`).
- Notes carry no participants and never become Contacts (a follow-up change).

- **Set-aside notes and folders** (make-source-imports-resilient 15.5, `source-connector.ts`). Obsidian sets aside 1
  `file` or 1 `folder`. The container kind is `folder`.
  - A note that the disk does not let Brief read (`obsidian-file-unreadable`), or that is larger than Brief reads
    (`obsidian-file-too-large`), is set aside. A held note stays as it is.
  - A folder that the disk does not list is set aside (`obsidian-folder-unreadable`). Its notes are kept, and the check
    marks nothing removed.
  - A note that went away between the walk and the read is not set aside.
  - Retry unit: the path. A set-aside path is read again only when it is due, at most 20 for each check. A due path that
    a complete walk no longer finds leaves the list, and the vault's deletion rule decides about its note.
  - A vault root that is gone, refused or replaced stays a failure of the source.

## Import recovery

A missing, replaced or inaccessible vault affects only that vault. Brief checks its identity and permissions before using a walk to update held notes. File access and size failures use the per-file rules above.
