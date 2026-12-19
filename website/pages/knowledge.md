# Find a file or note in Knowledge

Open **Knowledge** when you remember a filename or note but cannot remember who shared it. **All** combines three views. **Notes** contains held Apple Notes and Obsidian notes. **Attachments** lists individual files from messages. **Files** includes Drive records and files you added to Brief yourself.

## Choose a layout

- **Inbox** shows the file list beside the document. Expand a message with several matching files to choose one. Separate messages keep their own rows, even when the captions match. If Brief verifies the same file in other matching messages, it shows how many.
- **Table** sorts files by name, sender, conversation, source, size, date or availability. Select the column again to reverse the order.
- **Gallery** shows available local thumbnails. A file icon appears when there is no permitted thumbnail. Browsing does not download files.
- **Conversations** groups files by account and chat or email thread. Expand a group to see its files. Look under **Without a message** for standalone items.

In Table or Gallery, select a file to see its message. Choose **Open preview** or press Enter on the file to read it. Brief remembers your layout.

## Follow an attachment back to its message

1. Choose **Attachments**. Look for the message subject or the first line of the message. You can search for message text or the original filename. Hover over the source icon, or focus it with the keyboard, to see the source and account.
2. Open the file. At wide widths, Brief shows the original message beside its preview. Choose **Hide message** for more room. **Show message** restores the pane in any layout. In a narrow window, it opens a dialog. Press Escape to return.
3. Choose **Open source message** for the full reader. Choose **Back to file** to restore the document position and library filters.

## Set automatic downloads

Open **Settings → Automatic downloads**. Choose **Manual only** or a per-file limit for each supported source. Changes apply to all its accounts on this device. **Reset to defaults** restores **Under 25 MB**. At the limit or above it, and for unknown sizes, choose **Download** when available. Changing a limit keeps existing copies. Provider restrictions still apply. Teams lists reported files without downloading them. Google Drive files stay online.

<DiagramFigure name="attachment-origin" title="Find the message that shared a file" :height="308" />

## Know which copy you are using

![File search uses local text and embeddings. The selected provider can add descriptions and OCR.](/diagrams/file-search.svg)

Brief starts with automatic file indexing on. Check **Settings → Search and Assistant → Search** and open **Coverage by source** for the oldest processed date, incomplete files and provider descriptions for each source. The default monthly limit is 1,000 image or page requests across providers. Select **Edit limit**, enter the new limit and select **Save limit**. Under **AI provider**, select a vision model or turn off provider analysis. Select **Save** at the top of the tab. To switch providers, open the vendor tab and select **Activate vendor**. In the source settings, open the **⋯** menu beside the account. Use **Include images and PDFs in Search and Ask**. Brief includes files added directly to Brief automatically. Never rules exclude the affected messages. When the last Never rule clears, Brief schedules eligible files again.

| Item | What you can do |
| --- | --- |
| Source note | Read its available body. Where supported, open the verified original in its source app to edit. |
| Message attachment | Inspect the file’s availability and origin. Two messages can each have an attachment with the same filename. Starring one selects that particular library item. |
| Google Drive file | Browse stored metadata locally. Opening a preview that needs Google access can require reconnection. |
| Added to Brief | Choose **Add files** to create a private copy on this device. Moving the original leaves the copy available. Confirming removal deletes the Brief copy and leaves the original in place. |

**Find in Knowledge** searches locally and combines with the selected view, source, account mode and filters. Files you added on this device appear in every account mode. If a result disappears after you switch to Work or Personal, check the account mode and Sources. **Clear filters** keeps your view and sort order. **Refresh Knowledge** refreshes local status and results.

When Brief has indexed an image or PDF, **Find in Knowledge** can match text inside the file. Open a matching PDF to go to its matching page. Desktop Search also lists indexed files in a separate **Files** group. Select the main result for the best page, or select another page link below it.

Open **Search details** in the file preview to see the indexed fields and page coverage. For a PDF, **Document details** stays with the file, and **Page search details** changes when you change pages. A visual match means the image or page embedding matched. Check the page text before you use an exact figure or quote. If a stage is unavailable, the details show its current status.

Knowledge stars stay local. Desktop Search has a separate Google Drive lookup. See the [privacy and provider-actions matrix](./privacy) for both boundaries. The checkout contract is `openspec/specs/knowledge-library/spec.md`.
