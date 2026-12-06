# Find a file or note in Knowledge

Open **Knowledge** when you remember a filename or note but cannot remember who shared it. **All** combines three views. **Notes** contains held Apple Notes and Obsidian notes. **Attachments** lists individual files from messages. **Files** includes Drive records and files you added to Brief yourself.

## Follow an attachment back to its message

1. Choose **Attachments**. Look for the message subject or the first line of the message. You can search for message text or the original filename. Hover over the source icon, or focus it with the keyboard, to see the source and account.
2. Select a file. The pane shows the original filename, sender and a short excerpt. Brief automatically downloads eligible message attachments under 25 MB. Choose **Download** for larger files or files of unknown size. A verified local PDF opens in the pane.
3. Choose **Open source message** to read the conversation context. Use **Back to file** or Back to return to the eligible preview with its page position and library filters.

<DiagramFigure name="attachment-origin" title="Find the message that shared a file" :height="308" />

## Know which copy you are using

| Item | What you can do |
| --- | --- |
| Source note | Read its available body. Where supported, open the verified original in its source app to edit. |
| Message attachment | Inspect the file’s availability and origin. Two messages can each have an attachment with the same filename. Starring one selects that particular library item. |
| Google Drive file | Browse stored metadata locally. Opening a preview that needs Google access can require reconnection. |
| Added to Brief | Choose **Add files** to create a private copy on this device. Moving the original leaves the copy available. Confirming removal deletes the Brief copy and leaves the original in place. |

**Find in Knowledge** searches locally and combines with the selected view, source, account mode and filters. Files you added on this device appear in every account mode. If a result disappears after you switch to Work or Personal, check the account mode and Sources. **Clear filters** keeps your view and sort order. **Refresh Knowledge** refreshes local status and results.

Knowledge stars stay local. Desktop Search has a separate Google Drive lookup. See the [privacy and provider-actions matrix](./privacy) for both boundaries. The checkout contract is `openspec/specs/knowledge-library/spec.md`.
