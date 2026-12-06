# Obsidian fixture vault

A synthetic vault for `BRIEF_OBSIDIAN_FIXTURE` (dev builds only) and
`e2e/obsidian.spec.ts` (add-obsidian-source task 9.1). No real notes.

- `BRIEF_OBSIDIAN_FIXTURE=1 npm run dev`: "Add Obsidian vault" connects this
  folder instead of showing the folder picker. Brief never writes to it.
- `BRIEF_OBSIDIAN_FIXTURE=/absolute/path`: connects that folder (a copy of
  this one), which e2e edits.

It covers typed properties and invalid YAML, property and inline tags,
resolved, unresolved and ambiguous links, heading and block links, embeds of a
note, an image, a video and a PDF, comments (including in code), Dataview
syntax, notes dated by property, inline field, file name and modification day,
Excluded files (a folder and a `/regex/` entry), hidden folders and a large
note. `_attachments/photo.png` and `clip.webm` are copies of
`src/connectors/testing/media/`.
