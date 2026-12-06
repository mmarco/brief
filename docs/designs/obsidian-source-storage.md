# Obsidian vault source: storage and acquisition

Status: shipped with add-obsidian-source (migration 049). Decisions D93–D104
are the user's (2026-09-28); the full reasoning and rejected options are in
`openspec/changes/archive/2026-09-28-add-obsidian-source/design.md`.
Evidence: validation/obsidian-source-storage.md.

## What a vault is to Brief

- **An account is one vault folder** (`obsidian:<canonical path>`), bound to
  its device and inode in `obsidian_vaults`. A different folder at the same
  path is "vault replaced" and waits for Reimport. Several vaults run side by
  side; Connect refuses a folder inside or containing a connected vault.
- **A record is one Markdown note** (`.md`, outside dot-folders). Its native
  key is `note:<uuid>`, minted when Brief first sees it (D99); the current
  path is a field, so a move or rename keeps the record.
- **Main owns the path.** "Add Obsidian vault" shows main's folder picker; no
  IPC request carries a path. A dev build's `BRIEF_OBSIDIAN_FIXTURE` stands in
  for the picker.

## Decisions in one line each

| | Decision |
|---|---|
| D93 | Read the folder's files directly, in the backfill worker; never Obsidian, a plugin, its REST API or its metadata cache. |
| D94 | One grammar owner, `src/shared/web/obsidianMarkdown.ts`: GFM + `@flowershow/remark-wiki-link` (3.4.0, bounded tokenizers), `%%comments%%`, inline `#tags`, Dataview inline fields, Excluded files matching. |
| D95 | Every check walks and stats every file and compares with the stored file list (`obsidian_files`); only new or changed notes are read. No watcher. |
| D96 | The payload body is the whole file; the `markdown` body format removes the properties block and comments for Content, Search and Ask. |
| D97 | Links are stored with the note; their resolution sits beside them, written by a resolution pass that never makes a revision. |
| D98 | A missing note is kept and republished with `removedAt` (the WhatsApp D89 shape); `sourceEligibleSql` hides it from Search and Ask. Superseded in part (retain-deleted-source-records, 2026-10-18): a missing note is now retained Deleted at source (`missing-from-vault`) and returned, labelled, by Search and Ask; an excluded note (D102) is still hidden. See [Obsidian](../sources/obsidian.md) and source record lifecycle. |
| D99 | Identity survives moves: same inode, then a note restored at its own path, then one unique content match. |
| D100 | Context is a per-vault choice (Mixed = `ambiguous` by default); changing it republishes stored notes without reading the vault; a change made while a check runs is applied when that check ends. |
| D101 | Every note has a day: a `date`/`day` property or inline field, else a date in the file name, else the modification day; stored as an all-day date. |
| D102 | Obsidian's Excluded files are honored, matched exactly as Obsidian 1.13.7 does: an excluded note is listed, never read, and republished removed with reason `excluded`. |
| D103 | Resolved wikilinks open the linked note's record inside Brief; one "Open in Obsidian" action is built in main (`obsidian://open?path=`), only while the note's path still holds the file the last check recorded. |
| D104 | Embedded images and videos show in #90's gallery, read from the vault in place (a vault-rooted mode of `sourceFileSafety.ts`); nothing is copied. |

## How a note is stored

```
 vault folder (read-only)                           brief.db
 +-----------------------------+
 | Projects/Plan.md            |   walk + lstat    +-----------------------------------+
 | Archive/Plan.md             | ----------------> | obsidian_files  (the file list)   |
 | _attachments/diagram.png    |   (every file,    |  path, kind, name_key, inode,     |
 | .obsidian/  (skipped)       |    no reads)      |  size, mtime_ns, ctime_ns,        |
 +-----------------------------+                   |  sha256, record_id, state,        |
               |                                   |  excluded                         |
               | read + parse only changed notes   +----------------+------------------+
               v                                                    |
   +------------------------+   one ingestion transaction per page  |
   | payload (contract.ts)  | --------------------------------------+
   | body = whole file      |      (a note's file row commits with it)
   | properties, tags,      |                                       v
   | links, noteDate,       |         +---------------------------------------------------+
   | removedAt/Reason       |         | source_records: native_key = 'note:<uuid>'        |
   +------------------------+         +-------------------------+-------------------------+
                                                                | 1:1 by record_id
              +-------------------------------------------------+-----------------------+
              v                             v                                           v
  +-------------------------+   +---------------------------+   +-----------------------------+
  | obsidian_notes          |   | obsidian_note_tags        |   | obsidian_note_links         |
  | path, folder, title,    |   | tag, tag_key, origin      |   | target, subpath, display,   |
  | note_date, date_source, |   +---------------------------+   | embed, origin, embed_id     |
  | properties_json, body,  |                                   | resolution, target_path     |
  | normalized_*, removed_* |                                   |   (resolution pass)         |
  +-------------------------+                                   +-----------------------------+
```

`obsidian_vaults` holds the binding, the context and the last applied
Excluded files list; `obsidian_account_state` the access state (connected,
permission-needed, unavailable, replaced), the last completed walk and the
invalid Excluded files entries.

## One check

1. Stat and list the vault root: missing → unavailable, refused (the stat
   or the listing) → permission-needed, another device or inode → replaced.
   None of these changes a note. A request made for an older generation (a
   Disconnect or Reimport came between) is refused as `stale-generation`.
2. Read `.obsidian/app.json` (the only `.obsidian` file opened; lstat,
   O_NOFOLLOW, 1 MiB). A broken file keeps the last applied list.
3. Walk (sorted, no dot-entries, no symbolic links) and compare with the
   stored list; read new and changed notes (stat, O_NOFOLLOW read, stat again;
   a file that moved is retried next check; a cloud placeholder is never
   opened). Same bytes → only the file row moves on. A folder that cannot
   be listed makes the walk partial: its files keep their rows.
4. Match moves; publish pages of at most 20 notes / 8 MiB, each note's file
   row committed in its page's transaction.
5. Before the terminal page: republish notes now excluded, and — only after
   a complete, accessible walk that saw a note — notes still missing.
6. Re-resolve links whose target name changed (every new, moved, restored,
   missing or newly excluded note or file, by old and new name), and every
   link of the notes written. Database work only.

The scheduler runs each vault on its own `obsidian` lane every 60 s (Apple
Notes moved to 60 s too). A check that yields at its page budget resumes by
walking again; the stored file list is the checkpoint.

## Measured costs (M1 Pro)

| What | Cost |
|---|---|
| Stat-only walk, 3,400 files | 20 ms (compare with the stored list: 0.6 ms) |
| Stat-only walk, 100,000 files | 0.49 s (compare: 18 ms) |
| Stat-only walk, the author's vault (3,364 files) | 23 ms |
| Stat-only walk, a Dropbox (File Provider) folder of 1,828 files | 18 ms |
| First import of the author's vault (3,210 notes), end to end in Brief-Dev | 35 s |
| An unchanged check of that vault, end to end | 0.17 s |
| A live edit reaching Search (scheduled check + indexing) | 61 s |

## Known costs (gstack-shortcuts)

- `dec-obsidian-dataless-blocks`: a sparse file with no allocated blocks reads as a cloud placeholder.
- `dec-obsidian-markdown-format`: any future Markdown source using the `markdown` format also loses `%%…%%` spans and a leading `---` block.
- `dec-obsidian-link-case`: links match case-folded, like Obsidian on case-insensitive volumes.
- `dec-obsidian-move-match`: a copy-then-delete that also edits looks like delete + new.
- `dec-obsidian-date-filename-anywhere`: a date anywhere in the title counts, as in Dataview.
- `dec-obsidian-exclusion-semantics`: Excluded files match exactly as Obsidian 1.13.7's code does (case-insensitive; a plain entry is a prefix with no folder boundary); a later Obsidian that changes this needs Brief to follow.
- `dec-obsidian-user-regex`: a user-written regex runs on the worker, on paths up to 4,096 characters; a regex that backtracks catastrophically stalls the worker as it stalls Obsidian.
- The walk lists folders by path (Node has no `openat`): a process that can swap a vault folder for a symbolic link mid-walk could have Brief import a file it could already copy into the vault itself. Every note read still checks the opened file against the walk's identity.
- `dec-obsidian-media-in-vault`: embedded media is unavailable whenever the vault is unreadable, including after Keep-Disconnect.
