# Changelog

All notable changes to Brief are documented here. Format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), versioning is `MAJOR.MINOR.PATCH.MICRO`.

## Unreleased

- Open a photo in Inbox or Chat to see it in the reader pane. **Full screen** hides the controls and keeps the conversation list visible. Close the preview to return to your draft and reading position. WhatsApp albums show one photo count.

- Brief now updates unread badges in Teams chats even when no new message arrives. It uses Mark as unread when Teams identifies the exact message. Unverified channel messages stay unbadged.
- WhatsApp albums now show as one grid in Chat and the Inbox reader, as in WhatsApp. The grid shows up to four photos with "+N" for the other loaded photos and the caption once. Each photo keeps its own star, reactions and reply. Albums imported before this update group after a one-time reread of the chat history.
- Brief checks read status across all Inbox sources for today and the previous 29 days. Older messages keep their history without unread badges or read actions.
- Recent email updates take priority during sync. WhatsApp counts alone no longer mark entire chats unread. Your read and unread choices in Brief still take priority.
- Teams can finish verifying your account on a busy page within the existing startup time limit.

- WhatsApp photos and files no longer show an empty-message notice. Photo previews are three times as wide and tall.
- Hover over a name in a direct message header to see the profile. Select the name to open the Contact.
- Email starts sending immediately, including replies and forwards. Check the recipients and attachments before selecting **Send**. You can no longer undo a send.

- If a new email contains unsupported Markdown, Send stays disabled until you correct the message.

- Brief now checks unfinished messages before opening another screen. If you choose **Keep editing**, your draft and navigation history stay in place.

- New message can now send an email when iCloud adds HTML tags around the unchanged message. Previously, the email could stay in Drafts.

- Brief gives slow browser imports more time to start. Teams can finish its account check when the profile button and membership response arrive at different times.

- Settings refreshes source status when you return to Brief. A slow browser startup can recover on the next check. Local logs retain the reason for an interrupted import.
- Outlook can save a labeled text preview of an attached email or calendar item when it supplies the body without the original file. For a previous failure, choose Retry on the attachment.

- Brief closes connection check tabs after use and periodically replaces download tabs to limit memory use. Gmail and Outlook reuse verified pages for consecutive downloads. Actions in the same service share a tab. A long import no longer makes a connection check wait for its page.
- Settings shows active imports and saved history separately. Teams can resume after an interruption without showing the old stopped message.
- Mail can download queued files during a check. A rejected Outlook attachment now shows a reason and lets other eligible files continue.

- Settings keeps sign-in actions beside each account. To repair several sign-ins at once, open **Sources** in Inbox.

### Messaging polish

- Hover over or focus any person name in a conversation to see who it is. This includes senders, recipients, quoted senders and the title of a direct chat. For a name that is not in People, the card shows the number or address, the name the source suggests (for example "~ Lena"), the source and **Find in People**. A Slack name shows the Slack profile name. **Find in People** searches People for that person. It does not add or change a Contact. Teams names and Slack apps show no such card.
- New message is simpler for WhatsApp, Messages, Slack and Teams. It shows **Send via**, **To**, your message, your attachments and the actions. The send preview, the status panels, the history notice and the byte counts are gone. A WhatsApp file that goes as a document says **Sends as document**. If you cannot send yet, one line beside **Send** tells you why.
- After you select **Send**, New message opens the conversation as soon as the message leaves Brief. Brief imports that conversation at once, so replies show sooner.
- The conversation shows the state of each message that you send from Brief: **Sending…**, **Sent**, **Not sent** or **Not confirmed**. Use **Check**, **Retry**, **Send again…**, **Send remaining** or **Cancel remaining** under the message. **Send again…** always asks you to accept the risk of a duplicate. **Dismiss** hides a message that was not sent or not confirmed. It deletes nothing. A message that stops its draft from sending stays in view without **Dismiss**. A Slack reply in a thread shows its state in the thread.
- Only messages that you send after this update show a state. Older sends stay hidden, unless part of a send was never sent.
- Select **Drafts** in New message to see your chat drafts beside the composer. Choose a draft to continue it. A reply draft opens in its own conversation.

### Search and AI provider settings

- Search shows file progress, the monthly request balance and local model status. Open **Coverage by source** to check for gaps.
- The AI provider tab keeps the vendor selector, **Save** and **Activate vendor** in view. You can review edits to keys, models, instructions and priority matching before you save. Switching the active provider remains a separate action.

### Image and PDF search

- Settings shows the active AI provider. You can preview any vendor and select **Activate vendor** to switch. Use the **⋯** menu beside each account to include images and PDFs in Search and Ask. Brief now includes files added directly to Brief automatically, even if you previously excluded them.
- Windows ARM64 now includes a private Ollama runtime for local search. Brief starts it when needed and stops it on exit. You can use Nomic Text and Vision without a separate Ollama installation.

- Find local images by appearance or visible text. Search returns one result per PDF and links to matching pages. Open **Search details** in Knowledge to inspect the text, descriptions and embedding status.
- Ask can cite a specific image or PDF page. Saved answers keep the excerpt that Ask used if the original changes.
- File indexing now starts automatically. Brief downloads the local Nomic models and sends eligible images and PDF pages to your selected AI provider for descriptions and text recognition. The default is 1,000 requests per month across providers. Check coverage, change the limit and manage Nomic Vision in **Settings → Search and Assistant → Search**.
- Brief skips files on messages set to Never. When the last Never rule stops applying, Brief indexes their eligible files again.

### Personal test profiles (for contributors)

- Contributors on a Mac can build two local test profiles from their own Brief data with `npm run test:personal:setup`: an anonymized, frozen sample for repeatable tests, and a signed-in live profile for real send tests. Both stay in a private folder outside the checkout. See [personal test profiles](docs/agent-reference/personal-test-profiles.md).
- In development builds, a live test send guard lets an app on the live profile send only to the recipients of the contributor's local allowlist, and only up to a limit per run. A refused send keeps its text and says why. Packaged builds do not have the guard.
- The opt-in Playwright projects `personal` and `live` run on these profiles. `npm run test:personal:scan` checks tracked files for personal values before a commit. The `agent:profile` copy script is removed.

### WhatsApp history recovery (v1.124.1.0)

- Brief continues older WhatsApp history in small batches and retries gaps in chats with no stored messages. Local diagnostics report WA-JS compatibility and unread counts without message text or chat identifiers.
- Brief skips repeated direct messages when WhatsApp returns the same message under both a phone number and a linked ID. A local repair can hide older duplicates while retaining both versions and their files.

### Other changes

- Source Settings puts account actions in a borderless menu beside Work, Personal and Both. Google Drive disconnects with its Google account.
- Retired local Apple accounts no longer appear in Settings.
- Each account shows its connection state once. Its app rows show counts, import progress, and the last completed check. Slack uses the same import-window buttons as the other providers.
- Settings identifies retained counts with “kept” and uses compact import-window and time labels. Open the iCloud Mail row’s More menu to disconnect it.
- Brief waits for WhatsApp to acknowledge an outgoing message before importing it. Changing the Inbox sort returns the list to page 1.
- Gmail sends go out again. Brief refused each send after Gmail's compose form rewrote the saved message.
- When a mail provider refuses a send, Brief removes the draft that it saved there for the send and says why the message was not sent.
- New message opens the same empty draft again in place of a new one, and Drafts does not list a message that you never filled. After a mail is sent, New message starts a new message. A Slack send no longer waits for a whole Slack check. The new Teams chat page says that Brief cannot start a Teams chat.
- Settings keeps its source status during a heavy import, and reads it again by itself after a failed read. An Obsidian vault or Messages whose access check failed one time is checked again without **Check all connections**.

### Knowledge layouts and automatic downloads (v1.124.0.0)

- In the Knowledge Inbox, expand a message to see its files. File details help distinguish similar photos and videos. Brief shows when another matching message contains the same verified file.
- Browse Knowledge in Inbox, Table, Gallery or Conversations. Show the sharing message beside a file, or hide it for more space. Background updates keep the current preview visible. Teams files show their reported names.
- Set an automatic download limit for each supported message source in Settings. The default stays under 25 MB per file.

### Full Teams history (v1.123.0.0)

- **Added:** The Teams import asks Teams for older history of each selected conversation, back to the start of the history window. Each conversation keeps its own saved position, so an interrupted import continues where it stopped.
- **Changed:** The Teams row shows **Connected** only when every selected conversation is complete. Until then it shows **Partial history** with "N of M conversations are not complete".
- **Changed:** Before Brief asks Teams for older history on an account, it checks that a read leaves your unread position unchanged. Until that check passes, the row says that Brief reads only the messages that Teams has already loaded.
- **Changed:** To ask Teams for older history, Brief reloads Teams in its own browser and opens your own self-chat ("You"). That can mark your notes-to-self chat as read. Brief opens no other conversation. Your own Teams app and other browsers do not change.
- **Note:** A message that only the older-history read brings has no mentions, files or reactions. Brief does not check whether other people see a read receipt.

### WhatsApp unread messages and repairs (v1.122.0.0)

- Brief imports unread WhatsApp messages without opening the chat or marking them read. It shows when some history is still missing.
- Brief checks earlier imports for missing text and captions. It keeps readable messages when WhatsApp cannot provide a complete update.
- Brief checks WhatsApp for confirmation of sends and reactions. It never repeats an uncertain send automatically.

### Connection checks (v1.121.0.0)

- Settings and Inbox show which accounts are connecting and when Brief will retry. Use **Check all connections** to verify access without starting an import.
- Brief checks independent accounts together at startup. A delayed sync stays on its service row so you can see when a connected account last synced.

### Chat reply fixes (v1.120.1.0)

- The reply box stays in place when you start typing. Shift+Enter keeps the next line in the right place, even after bold text.
- Formatting warnings clear when you edit the source. Draft labels now refer to your device, and chat tooltips show account names instead of internal IDs.

### Chat, Inbox and contact cards (v1.120.0.0)

- **Chat and Inbox.** Chats fill the reader. Long emails scroll with the thread. Reaction borders are blue, and the star matches the other message icons. Find **Delete from Brief** in **Show more**.
- **Writing.** See supported formatting as you type. Use **Link** to add a URL to selected text in Slack and email, including replies from Inbox and contact details. Readers and Ask show saved links. You can review HTTP destinations before opening them.
- **Sending.** Progress and confirmation stay beside Send without moving your draft. Email gives you three seconds to undo.
- **Contacts.** Contact cards show the source and account together. Only **View profile** opens the profile. Replies prefer the account you came from when it is available.
- **Navigation and imports.** Switching accounts keeps the sidebar width. The navigation toggle has no tooltip. Find **Manage sources** above People when the sidebar is collapsed. Open **Import issues** to see missing content and suggested steps.

### Message recovery (v1.120.0.0)

- Slack retries keep sender names on other messages in the same conversation.

- Brief checks earlier Outlook Mail, Teams and Slack imports automatically. It retries incomplete Outlook bodies, restores supported Teams emoji and reads Slack messages stored in blocks. If a check cannot confirm the content, Brief protects previously saved text.

### WhatsApp message recovery (v1.119.0.0)

- Brief now keeps WhatsApp text, emojis and captions when messages scroll out of view. It automatically checks older imports and restores content that WhatsApp Web still supplies. Unread chats wait until you read them in WhatsApp.

### Teams in the shared Inbox and Chat (v1.118.0.0)

- **Changed:** Microsoft Teams is a normal source. It is in the Inbox source menu under Messaging, in **Manage sources** of the People rail, in Search and in Ask, as Slack is.
- **Changed:** Teams conversations are rows of the one Inbox list. They interleave by date with the other sources, with one pager. The separate Teams section of Inbox is gone.
- **Changed:** Ordinary Teams channel posts no longer list in Inbox. A channel post enters Inbox only when it mentions you, when you follow its discussion in Brief, or when you sent or were mentioned in an earlier message of its discussion. Chat messages enter Inbox as before. Open other channel posts from People.
- **Changed:** Teams conversations open in the same reader and thread pane as Slack, in Chat and in Inbox. The Inbox reader ends with the Teams composer in the same reply box as Slack, and **Reply** on a message stays in the reader. A Teams search result opens the message in its conversation.
- **Changed:** Brief keeps one star, Favorite, draft and follow store for all chat sources. Your saved Teams stars, Favorites, drafts and follows move into it.
- **Fixed:** A Teams sender now resolves to a Contact by the sender's verified email. A verified address that no Contact holds becomes a Contact, as for Slack. People filters now find Teams conversations.
- **Changed:** The first start after this update checks Contact recognition again for every source.
- **Changed:** The first start after this update moves the saved Teams data to the shared storage in one step. An older Brief cannot open the profile after that.
- **Not changed:** Teams settings, the Teams import and each Teams message action stay as before. The import still reads only what the Teams web client holds (**Partial history**). Knowledge does not list Teams files. Teams has no per-source message rules. Reactions stay on the Teams message toolbar.

### Drafts and conversations (v1.117.0.0)

- **New message** starts a blank email that saves in Brief. Open a provider draft from **Inbox → Drafts** to copy it once. Your edits stay in Brief.
- Send a new chat message directly from the composer. After you send a new email or chat message, Brief opens the conversation when the sent message is available.
- **Fixed:** Brief can send Outlook drafts whose formatting Outlook wraps when saving. On Windows, Brief can send attachments stored at long paths.
- **Fixed:** Opening a conversation from **Recent** shows the latest exchange together, including sent messages and replies.

### Browser sign-in takeover (v1.116.0.4)

- Brief shows instructions in a full-window screen when you start or retry a Chrome sign-in. Sign in or scan the QR code in Chrome, then close the Chrome window to return to the same screen. Select **Cancel** before Brief starts to check the sign-in.

### Browser sign-in (v1.116.0.3)

- Settings shows **Launching browser…** as soon as you start or retry an account sign-in.
- The Chrome window opens sooner when you select Connect, Reconnect or Repair sign-ins.

### Teams repairs (v1.116.0.2)

- **Fixed:** In the Teams message editor, a disabled **Save changes** button now looks disabled.
- **Fixed:** After Back to a Contact conversation, your own scroll stops Brief from moving the list back to the message that you opened.

### Gate repairs (v1.116.0.1)

- **Fixed:** A file added to a chat draft outside the open composer, for example from a second window, now shows in that composer at once. Before, it showed only after the next unrelated change.
- **Fixed:** Press Tab on the last link of an open contact profile card to go to the next control after the name. The card closes. Before, Tab stayed inside the card.
- **Fixed:** Back to a Contact conversation returns to the message that you read. Before, the list could jump to the newest message.
- **Fixed:** After a WhatsApp reply is sent, its quote leaves the composer. Before, the old quote stayed and could stop you from leaving the chat or quitting Brief.

### Microsoft Teams (v1.116.0.0)

- Use the same work account for Teams and Outlook. Select chats and channels in Microsoft settings. Teams imports the history available in the signed-in browser. It can change unread markers.
- Select MS Teams beside Favorites to show chats and channels in People. Follow discussions, star messages and open saved replies from Inbox, Search and Ask.
- Write separate drafts for channel posts and replies. Check Teams before you resend a message with an unknown delivery status. Brief keeps unconfirmed sends locked across restarts.

### One AI vendor (v1.115.0.0)

- **Changed:** Settings › Search and Assistant › AI provider starts with 1 row of vendors: OpenRouter, Claude, OpenAI, Ollama · this Mac and LLM API. OpenRouter is the default. Ask, Inbox priority matching, row summaries and group suggestions all use the vendor that you select. The page shows only the key or status and the options of that vendor.
- **Changed:** Priority matching follows the vendor. Matching text goes only to the selected vendor, not to a separate reranker or classifier vendor. If your matching used a different vendor than Ask, it now goes to your Ask vendor. On OpenRouter, a **Shortlist model** ranks the messages first, then the **Matching model** checks the top ones. On Claude, OpenAI, LLM API and Ollama, the Matching model checks the 80 most recent eligible messages, unread first.
- **Changed:** The Reranker is now the **Shortlist model** and the Classifier is now the **Matching model**. The Classifier type menu is gone. On OpenRouter, decision models and chat models are in 1 list.
- **Changed:** **Allow background matching** stays as it is when you change the vendor. Matching text then goes to the new vendor without a new tick. The line above the checkbox names the vendor.
- **New:** On a new profile, the matching switch, **Allow background matching**, **Use earlier Slack messages for matching** and **Include my sent replies** start on. Matching to a cloud vendor starts after you save its key.
- **Changed:** The first start after this update sets the same 4 choices on 1 time, also if you turned them off before. Matching text then goes to the selected cloud vendor. If its key is already saved in Settings, sending starts at once, with no action. Ollama keeps all matching text on this Mac. After that first start, Brief keeps the choices that you make. If a profile has data but its settings file is missing or Brief cannot read it, **Allow background matching** starts off and the Slack history choices do not change.
- **Changed:** **Ollama · this Mac** replaces Bonsai. It uses the Ollama that you run on this Mac, version 0.8.0 or later, and the models that you installed. Brief does not download, install, start or stop Ollama or its models. If Ollama is not running, Settings shows **Open Ollama** or **Get Ollama**, and **Check again**. A saved Bonsai choice now reads as Ollama, with no model saved.
- **Removed:** The Bonsai download, its llama-server runtime and its settings. Brief does not delete an old Bonsai model file. It can stay in `~/Models/Ternary-Bonsai-2-27B/` and in Brief's data folder (`models/bonsai/`). An old `run/llama-server.json` record can also stay in Brief's data folder. You can delete these files.

### Review similar names (v1.114.0.0)

- People opens on **All contacts**. Open **Review** to compare similar names, or choose **Review matches** on a Contact to see that person's matches.
- Brief asks before merging new Contacts by name alone. Select the people who belong together and confirm. Earlier merges stay in place.

### Source import recovery (v1.113.0.0)

- A changed source response pauses that import. Other sources on the same account can continue. Select **Check again** on the affected source to retry.
- Gmail can set aside an unreadable thread detail and continue importing other mail. If artwork fails to load in Settings, its label no longer overlaps neighboring rows.

### Account connection checks (v1.112.0.0)

- Brief checks enabled browser accounts when it opens and checks idle accounts again after 30 minutes. Services that share a sign-in share one check. If a provider is temporarily unreachable, Brief retries quietly. Settings offers **Sign in again** when the provider confirms the session ended.

### Compact source Settings (v1.111.0.0)

- Settings lists each supported source once. Select a source to see its accounts, services and import progress together. **Sign in again** appears beside the affected account. Work, Personal and Both align on the right of each desktop account header.

### Imports go on when 1 item fails (make-source-imports-resilient, v1.110.0.0)

- **Changed:** 1 message, event, contact, file, note or chat that a service cannot give no longer stops the account. Brief reads it again once, then sets it aside and imports the rest. A whole calendar, shared drive, mail folder, Slack conversation or WhatsApp chat that fails is set aside in the same way, and the other parts still import. This applies to all 13 sources.
- **Changed:** "Brief needs an update" now shows only when a whole page of a service changed, or when many items of 1 import fail in the same way.
- **New:** Each app row counts its set-aside parts, for example "5,424 messages imported. 2 conversations set aside." The account stays connected. Brief tries each set-aside part again at a later check: first after 1 hour, then with a longer wait each time, and at least once a day. A part that Brief cannot try again leaves the list after 30 days.
- **Changed:** Failure texts are in plain words and say what stopped: the account, the source or 1 part. No error code shows. A source of a stopped account says that it waits for the account, and does not ask you to sign in again when a sign-in does not help.
- **Fixed:** A row no longer keeps an old failure after a later import went on. A failure of Connect, Reimport or the first import after the start of Brief now clears in the same way as a failure of a scheduled check, with no restart.
- **Fixed:** 1 file that keeps failing no longer blocks the other files of WhatsApp, Slack or Apple Mail. It waits behind the other files. The row shows the failed files apart from the files that wait, for example "Files: 5 waiting to copy, 3 need attention".
- **Fixed:** A large iCloud address book now finishes its import across several checks. After 1 failed run, a finished Apple Mail or Apple Notes import no longer shows as importing again.
- **New:** A stopped Apple Account offers **Check again**, as the other providers do.

### Clearer connection settings (clarify-source-connection-settings, v1.110.0.0)

- **New:** Google, Microsoft, Slack, WhatsApp and Apple each have 1 connect block in Settings, in Setup and in **Repair sign-ins**. It shows 4 steps: Chrome opens, you sign in, you close the window, Brief checks. Each step shows when it waits, runs, is done or failed.
- **New:** After a sign-in, the connect block says the result. If no account connected, it says why: nobody signed in, another account signed in, the account limit, Chrome is not installed, another sign-in window is open, you cancelled, or the window stayed open too long. **Try again** shows when a new sign-in can help.
- **Changed:** Each account shows in 1 account block: its name, 1 line for the connection, and 1 row for each app with what Brief holds, for example "5,424 messages" and the last check. The connection and the import are 2 separate lines. A count that Brief does not know yet reads "Counting…", never 0.
- **New:** **Show the 2** on an app row opens the list of its set-aside parts, with the reason, the first failure and the next try of each.
- **Changed:** The sign-in facts, the passkey hints, the terms and the limits of each source are behind **What to know**. The Drive notice still shows before a Google sign-in.

### Contact profiles

- Select the Contact's avatar, name or identity in a profile hover card to open their profile. The name underlines on hover or focus. Shared identities offer a link for each holder; unavailable profiles have no link. The separate View profile text is gone.
- Open a Contact profile from a tagged mention in Search or Assistant, a message participant, or the Inbox sender card. Shared addresses offer a choice of profiles.
- Contact detail starts with the next meeting collapsed. Select its title and time to see the details.

### Contact messages

- Message actions now sit beside the sender or the first line of a grouped message. Clicking a message or photo no longer leaves its actions visible when you hover over another message.

### Prioritized Inbox

- The sender card now leads with the Contact profile. Source and account details sit below it. Attention rules has its own section, with Reset beside its heading when you made a personal choice. A matching message shows its priorities under Matched priority.

- New profiles use OpenRouter’s free NVIDIA Nemotron 3.5 Lightning for Ask and Inbox AI summaries.

- Each priority group opens newest first by default, including conversations you have already read.

- Background syncs and app restarts reuse completed priority checks when their inputs still match. Inbox restores valid AI summaries immediately after a restart. It reuses wording for the same message text and summary model, and shows each new batch as soon as it is ready. Hover or focus a row to see one line of original wording without changing its height.

- Longer messages can show an Assistant summary with a sparkles icon. Inbox previews use a smaller font, and summaries switch to compact wording when the pane is narrow. Hover over the row or focus it with the keyboard to read the original wording. Rows open while summaries are being prepared.

- Slack priority matching can use earlier messages to interpret a reply. Turn on Slack history in AI provider settings. Including your sent replies requires a separate choice.

- See conversations that match your active priorities, followed by Always. Each row previews the message that put it there.
- Prioritized starts with the last 14 days. Matching ranks eligible messages for active priorities, then checks the first two shortlist waves. Inbox shows ranking and matching progress and adds results as they arrive.
- Read each priority under a gray subheading. Hover or use the keyboard to see its done items.
- Open **For your information** and **Muted by rule** from the bottom of Inbox. Conversations that qualify only through a message-type rule appear in For your information.
- Clear active filters with the × beside the date picker. The expanded sidebar shows the full All accounts label.

### Message attachments

- Brief downloads message attachments under 25 MB automatically. Choose Download for larger files or files without a known size. Standalone Drive files stay online.
- Conversations show compact file previews. Knowledge lists attachments by the message that shared them. Hover or focus the source icon to identify the account. The file pane shows a short excerpt and a link to the source message.

### Setup order

- **Changed:** Setup now connects your sources in this order: Google, Microsoft, Slack, WhatsApp, Apple, Messages, then Obsidian.

### Sign in through Google Chrome

Gmail, Google Calendar, Google Contacts, Google Drive, Outlook Mail, Slack, WhatsApp, Apple Mail, Apple Contacts, Apple Calendar and Apple Notes now connect through a sign-in in Google Chrome. Brief no longer uses its own Google and Microsoft apps or the earlier Slack, WhatsApp and Apple readers. Messages and Obsidian do not change.

- **New:** You sign in yourself in a Google Chrome window, then close the window. Brief uses its own Chrome profile and never reads your own Chrome profile. Brief opens the window only when you select an action. Google Chrome is necessary for these sources.
- **New:** **Repair sign-ins** in Settings and in the Inbox Sources menu signs in again every account that needs it, in 1 window with 1 tab for each account.
- **New:** After the update, accounts that you connected before show **Sign in again**. Select **Repair sign-ins** to sign in to all of them at once. Your imported records stay.
- **Changed:** Apple Mail, Apple Contacts, Apple Calendar and Apple Notes read iCloud through 1 Apple Account sign-in. They need no Full Disk Access, Contacts or Calendars access. After a notice, Brief removes the records that it read on this Mac and imports them again from iCloud. The apps on your Mac do not change.
- **Changed:** Brief connects at most 1 WhatsApp number and 1 Apple Account. Several WhatsApp numbers no longer import side by side. Mail accounts of the Mail app that are not iCloud no longer appear.
- **Changed:** 1 Google sign-in connects Gmail, Google Calendar, Google Contacts and Google Drive. The Drive notice shows before the sign-in. You can still disconnect Drive alone.
- **Changed:** An import does not change which Slack conversations or WhatsApp chats show as unread. Loading WhatsApp Web or the Slack client can still show you as online and send read receipts. The sign-in notice says so.
- **Changed:** WhatsApp imports only the history that WhatsApp Web loads from your phone, and the first import is slow. WhatsApp documents do not download. Apple sources import only iCloud data. The attachments of an unread iCloud message download after you read it.
- **Changed:** On this path, Brief does not create WhatsApp groups, and iCloud Mail offers no forward.

### Independent priority matching routes

- **Changed:** Choose a **Reranker** and a **Classifier** for Inbox priority matching independently of Ask. Matching starts after you accept the new two-stage disclosure and save keys for both selected routes. An upgrade keeps stored matches and the matching switch.
- **New:** The default reranker uses Voyage 2.5 Lite through OpenRouter. The default classifier uses Jev through OpenRouter. Classification can also use supported decision models on LLM API or OpenAI, or supported structured chat models on OpenRouter or direct Anthropic.
- **Changed:** Matching ranks the complete eligible set for each active priority. It checks ranks 1–40 first, then 41–80, and adds each valid match as it arrives. A complete negative removes an existing match only when that target ranks within 80 for the same priority. If the reranker cannot score the full set, existing matches remain.
- **Changed:** Ask and Contact Group suggestions keep the Ask provider. A change to either matching route starts a new ranking run without clearing stored matches.

### Prioritized Inbox

- **Show done items** reveals completed conversations directly below their priority heading. **Hide done items** collapses them. The Needs your attention heading stays left-aligned when the page controls appear.

### Contact mentions

- **Fixed:** A Contact whose name is a phone number no longer shows extra space before the × in its chip. The chip now fits each name.
- **Changed:** When you pick a Contact with `@` in Search, Ask or the Assistant, the Contact now stays where you typed it. Before, it moved to the start of the field. The Contact also fits inside the top search bar now. Press Backspace once to select it and again to remove it.

### Contact message actions

- Hover over a sent or received chat message in a Contact conversation to see smaller actions above it. The message stays readable and in place.

### Browser sandbox

- Explore Brief in a self-hosted browser workspace. Follow a product manager’s pricing, rollout and renewal decisions across email, chats, meetings and Contacts. Sample Ask answers link to their supporting records. See the [hosting guide](docs/browser-sandbox.md).

### Inbox message actions

- **Changed:** In the Inbox message history, the actions of a message (Star, React, Reply, Mark unread, Show more) now float at the top right of the message when you point at it, as in Slack. Before, they showed below an incoming message and above an outgoing one. Messages no longer keep an empty row for the hidden actions, so more of the conversation fits. Narrow windows and touch input keep the actions in line with the message.

### Storybook component library

- Contributors can browse Brief’s shipped controls, feature components and full screens in Storybook. Each story identifies the component used by the desktop app. Subframe uses the merged stories as its reference. See the [component library guide](website/pages/contribute/storybook.md).

### Documentation

- Added a locally searchable guide to using and developing Brief. It covers account setup, privacy, Ask, ingestion and retrieval, and how to run contributor checks with an isolated profile. See the [documentation home](website/pages/index.md).

### Settings and account navigation

- Settings opens Preferences. Search, Ask and Inbox priority matching have separate tabs under Search and Assistant.
- The Settings index shows each account’s status. Select its status mark to see which apps need attention.
- Each account has a Work, Personal or Both control and a link to its imported data. Browse imported content opens the general Content view.
- Priority rules opens the existing editor in People.

### Gmail send confirmation while a composer is open

- **Fixed:** "Message sent" now shows within seconds after Gmail accepts a message, also while a composer is open. Before, the composer could show "Accepted by provider" for many minutes, because Brief waited for the next Gmail sync, which an open composer delays. Brief now reads that one sent message from Gmail to confirm it. The message still appears in Inbox › Sent after the next sync.

### Send confirmation

- **Changed:** After Gmail or Outlook accepts a message, Brief checks for the sent confirmation by itself at about 1, 3, 8, 20 and 60 seconds. "Message sent" shows only after the source confirms it.
- **Changed:** After Messages accepts an iMessage, Brief looks for it in Messages history at the same times and then shows "In message history".
- **Fixed:** A WhatsApp message that is sent no longer stays in the composer with an active Send button.

### Google refresh and send fixes, centered search

- **Fixed:** A new Gmail message without a file sends. It stopped with "Outcome unknown" before.
- **Fixed:** Gmail keeps checking an account that holds a message dated before 1970.
- **Fixed:** Google Drive keeps checking a shared drive after the drive itself changes.
- **Changed:** The top search box is centered in the top row and is no wider than the Inbox list.

### Source code and installer licenses

- Brief's original source code uses the GNU Affero General Public License, version 3.
- Mac and Windows installers include the source and license notices for the WhatsApp helper they ship.

- Selecting an @Contact in Ask sends only the Contact ID and display name. Ask looks up supporting records when the question needs them.

### Top bar, navigation and file header polish

- **Changed:** Collapse navigation is at the bottom of the navigation, left of the accounts menu. The accounts menu is narrower to make room.
- **Changed:** Brief and the B at the top of the navigation open Priorities. Use the icon at the bottom to expand or collapse the navigation.
- **Changed:** The keyboard shortcut hint in the top search box has no border.
- **Changed:** The top search box is as tall as the Assistant button and has a light gray border.
- **Added:** The collapsed navigation has an expander icon at the bottom, above the accounts menu and Settings.
- **Fixed:** With the Assistant open beside a Knowledge file, Close stays inside the file header. The date shortens first.

### Reader header follow-ups

- **Changed:** A file you open in Knowledge has the same header as every other item: source and account, date, "Open source message", File actions and Close, then the filename.
- **Changed:** A Slack thread in Inbox keeps the reader header above the Thread bar.
- **Fixed:** The Knowledge file header no longer shows cut-off icon names.
- **Fixed:** The Messages header keeps a space between the logo, "Messages" and "iMessage".
- **Fixed:** An Apple Notes note shows its Created and Modified times as dates.

### Collapsed navigation count

- **Changed:** The unread count under the Inbox icon in the collapsed navigation is 10px.

### One reader header, compact attachments and composer tooltips (unify-inbox-reader-headers)

- **Changed:** Every item you open in Inbox, Knowledge or the Assistant has the same header. The first line shows the source and account, then the date, an underlined "Open in …" link when the item has one, the star, Expand and Close. The second line is the title.
- **Changed:** An email shows one star, beside Reply and Mark unread on the sender line. It stars the message you are reading, and S does the same. The star on the Inbox row still stars or unstars the whole conversation.
- **Changed:** Attachments of an email are one row of small chips under the message. Click a name to open the file. Use the arrow on a chip for Reveal and Save a copy. A file that is not downloaded has a dashed chip with a Retry button.
- **Changed:** In the collapsed navigation, the unread count is small red text under the Inbox icon.
- **Added:** Each icon in a message or email composer shows its name when you rest the pointer on it or reach it with the keyboard.

### Ask calendar meetings

- Ask keeps future meetings out of questions about past activity. Upcoming results include each one-off meeting and the next matching occurrence of each series. Ask for the full schedule to see every matching occurrence in date order.

### Search results

- Refine a search in the top bar while viewing results. Open Assistant beside the field to resume your conversation. Save the search with the star beside the source tabs.

### Inbox date range

- **Added:** Inbox starts with the last 30 days. Choose a preset, the previous calendar year, or a custom number of months under Filters. Brief keeps the selection until you clear the filters or quit.

### Assistant citations and Inbox controls (refine-dock-citations-and-inbox-controls)

- **Fixed:** Citations in the Assistant dock look and work like the ones on the Assistant page again. Hover a numbered pill to see the saved source.
- **Changed:** A citation in the Assistant dock now opens the cited message or record in the main area, scrolled to it and highlighted for a moment. The dock stays open beside it.
- **Added:** Drag the left border of the Assistant dock to change its width. Double-click the border to restore the default width.
- **Added:** Copy message in the Show more menu of a chat message.
- **Changed:** A reply inside a Slack thread no longer shows Reply. Use the thread field below it.
- **Changed:** In Inbox, Filters and Sort are icon buttons, the source control reads All sources, and the Unread and Starred filters show no count.
- **Changed:** The Search field is white.

### Navigation, Ask and Knowledge (refine-knowledge-and-sidebar-ask)

- Ask Brief and the top-bar Ask shortcut open each question in a fresh sidebar chat. The current page stays open, and you can resume a previous draft from History.
- Click the B to expand the left navigation. The Assistant button shows its collapse control when the sidebar is open.
- Ask uses the same layout for every answer and keeps citations inline. The answer pane omits the Search/Ask toggle.
- Knowledge shows the Apple Notes source without its internal ID. Long notes scroll in the detail pane, and available PNG files have a preview.

### Security (gate-dev-switches-at-build-time)

- **Changed:** A packaged Brief can no longer be put into development mode. Before, a program on your Mac could start Brief with a special argument or environment variable and point it at its own web page or its own helper program, which then ran with Brief's permissions and saved sign-ins. Development options now exist only in builds made for development and testing.
- **Changed:** The Messages and Mail helpers that Brief starts no longer receive Brief's whole environment, so a key in your shell does not reach them.
- **For builders:** `npm run package:mac` now fails if the packaged app accepts a development option. A plain `npm run build` started by hand no longer honours fixtures or helper overrides; use `npm run dev`, or `npm run build:test` before a hand-run spec.

### Fixes after the Assistant and Inbox reply changes

- **Fixed:** In a narrow window or at high zoom, you can type in Search again. The Assistant button shows only its icon there.
- **Fixed:** A Slack thread in Inbox comes back when you open a record and go Back. Escape returns you to the reply count you opened it from, and a long original no longer hides the replies.
- **Fixed:** Reply on an email puts the cursor in the reply, also when you choose it at once after opening the email.
- **Fixed:** New message starts on the mail account you selected in Inbox.
- **Fixed:** After you close Assistant, text you type in a reply is no longer lost.
- **Fixed:** A code block in a note keeps keyboard focus, so the arrow keys scroll it.

### Assistant and Inbox replies

- Brief starts with the left navigation collapsed. Use its expand button to widen it. In Inbox, hover a person’s name to open their attention rules.
- Open Assistant beside Search to resume a chat, search history, or start a new question about the current screen. Select local records with the + in the question field.
- Use Collapse Assistant at the right edge of the Assistant heading. Open Assistant again to resume the same session and draft.
- Collapse a saved conversation to see the full list. Select its row to reopen it.
- Open an Inbox row and keep the current page and selection. Section headings keep their text color on hover, and replies have more space beside the thumbnail.
- Prioritized Inbox headings show the current conversation range and paging buttons. Messages start under the sender, direct-message avatars have a left inset, and emoji reaction counts keep their text color on hover.
- Reply, Reply all and Forward sit under an Inbox email. The draft expands as you type. Open in Gmail and Open in Apple Mail appear in the message heading.
- Open a Slack thread to read the original and replies together. Back returns to the channel, and each composer keeps its own draft.

### Contact mentions

- Type `@` in Search or Ask to select a Contact. Search finds records involving that person. Ask includes the Contact and up to 3 relevant excerpts in its first request.

### Knowledge

- **Added:** Knowledge in the sidebar brings source notes, message attachments, Drive files and files you add into one library. Search, filter, sort or star items. Source notes are read-only.
- **Added:** Open verified PDFs in the Knowledge pane. The page and zoom controls stay in the footer while the document scrolls.
- **Added:** Use **Open source message** to see the exact email or chat message in the Inbox reader. **Back to file** restores your place in the preview.
- **Added:** Selecting an attachment downloads the selected file if it is available and needs a local copy.
- **Added:** Add files from your device to keep private copies in Brief. You can remove a Brief copy while keeping the original.

### Collapsible left navigation (add-collapsible-left-navigation)

- **Added:** the left navigation has a Collapse navigation button beside the Brief wordmark. Collapsed, it is a narrow column of icons: New message, Priorities, Inbox, Assistant, Knowledge, People, the accounts menu and Settings. Each icon shows its name when you point at it, and Inbox keeps its unread count as a badge. A count above 999 shows in thousands, for example 1K. People shows its count in its menu, on All people. Expand navigation brings the wide navigation back.
- **Added:** when the navigation is collapsed, resting the pointer on it shows the full navigation over the page. It goes back when the pointer leaves, unless you click Expand navigation.
- **Added:** People has an arrow at the end of its row that shows and hides Favorites and Recent. The People label still opens the People page.
- **Added:** in the collapsed navigation, the People icon opens a menu with All people, Favorites and Recent.
- **Changed:** Favorites and Recent are under People, indented below it. Their headings are in capitals.
- **Changed:** Back and Forward are to the left of the search field in the top bar, in place of beside the wordmark.
- **Changed:** Assistant is above People.
- **Changed:** the source marks beside Favorites no longer have an arrow. The arrow shows only when no source is selected.
- Brief remembers on this device whether the navigation is collapsed and whether the People list is open.

### Account modes (add-account-modes)

- **Added:** the bottom of the left navigation has an accounts menu with 3 modes: All accounts, Work and Personal. Work shows the work accounts and Personal shows the personal accounts, on Inbox, the sidebar's conversations, People, Search and in what the Assistant reads. Brief keeps the choice.
- **Added:** each account in Settings has a kind: Work, Personal or Both. Brief picks a default (Slack is Work; iMessage, WhatsApp, Apple Notes and Apple Contacts are Personal; an email account follows its address). An account that is Both shows in every mode.
- **Changed:** Settings is a gear at the end of the same row.
- **Changed:** the gear has no red rule at its left on the Settings page. It is dark on a light fill there.
- **Changed:** the app version is the last line of Settings › General. The left navigation no longer shows it.
- A mode hides accounts only. Sync, search indexing and priority matching still cover every account, and the Priorities list and saved Assistant sessions are the same in every mode.

### Priorities, Settings and navigation layout

- **Changed:** on Priorities, the Remove button of a priority shows only while the pointer is on its line or the focus is in it.
- **Changed:** an empty quadrant shows a ready line with a handle and a Today mark, so it reads as a field to type in. A priority added with the mark set gets a Today mark.
- **Changed:** the line under the Priorities title says what priorities do: "Your priorities decide which messages Inbox shows under Needs your attention." It no longer asks for an LLM API key. Settings › Ask still has the key field.
- **Changed:** the Settings page is white, and "Settings" and its section headings are the same size as the Inbox heading.
- **Changed:** Settings, Priorities and People start at the same left and top position as the Inbox.
- **Changed:** the search field in the top bar ends at the right border of the Inbox list.
- **Changed:** New message is the first entry of the left navigation, above Priorities. The rule over Favorites has more space above and below it.
- **Changed:** the saved conversations in the Assistant list use the same type as Inbox rows.

### Page headings and fixes

- **Changed:** the Priorities page background is white, like the other main pages. The Urgent and not important quadrant and the Neither quadrant keep the beige background.
- **Changed:** the People and Priorities headings and "Ask a question" on the Assistant are the same size as the Inbox heading.
- **Fixed:** in a Contact's Ask pane, keyboard focus stays on Tool activity when the answer finishes.
- **Fixed:** a Contact's source-message rows show the mark for a shared address or number.

### Priorities and Inbox by priority (add-inbox-priorities)

- **Added:** Priorities is the new home page. It has 4 quadrants: Urgent and important, Important and not urgent, Urgent and not important, and Neither. Write each priority in your own words, up to 20 priorities.
- **Added:** drag a priority by its handle to rank it or to move it to another quadrant. On the keyboard, press Space or Enter on the handle, move the priority with the arrow keys, and press Space or Enter again to drop it.
- **Added:** each priority has a Today mark. Clear today's focus removes all marks. On your first visit of a new day, the page asks whether to Keep or Reset yesterday's marks and done counts.
- **Added:** Priority matching. In the background, Brief asks a decision model whether each recent incoming Inbox message serves each of your priorities, and it stores the answers. Inbox never waits for the model.
- **Changed:** Brief now sends message text in the background. For each incoming Inbox message of the last 30 days, Priority matching sends the title of the message (a chat message with no title uses its chat name), its body or preview, its participants (names, addresses, phone numbers or chat handles; a Slack user by name only), cut to 2,400 characters, and the texts of your priorities to llmapi.ai and to the provider of the Jev decision model. It sends nothing about a muted message or a message of yours. Matching runs only when an LLM API key is saved in Settings and the Priority matching switch is on. The switch is in Settings › Ask and is on by default. An Anthropic or OpenRouter key does not count: while another provider answers Ask, Priority matching shows its own LLM API key field.
- **Changed:** Needs your attention is grouped by priority. A message waits for a priority when it matches a priority in Urgent and important or in Important and not urgent, or one with a Today mark. The groups of priorities with a Today mark come first, and their headers start with "Today:". The other priorities of the 2 quadrants follow by rank. Last, an Always group holds the waiting messages that match no such priority.
- **Changed:** a reply no longer clears a message that waits for a priority. Done for now does. A reply still clears a message that waits because of an Always setting.
- **Added:** each waiting row has a Done for now button before its date. The conversation leaves the list, and the "N done" button of its group counts it. "N done" shows the done conversations of the group, and each one can be taken back. The notice after Done for now also offers Undo.
- **Added:** the sender card lists the priorities that the message matches.
- **Changed:** Caught up is now named For your information. The new name moves no message.
- **Changed:** the For your information and Muted by rule headers stay visible at the bottom of the list while you scroll.
- **Changed:** if you marked a conversation done before this update, its messages that would otherwise need your attention leave For your information. They are in no section of Prioritized Inbox, and "N done" does not count or list them. They stay in Standard Inbox, Content and Search. This also applies to some mail conversations that you replied to from Brief before this update, because Brief stored those replies as Done.
- **Removed:** the Today calendar page. Calendar events stay imported, and you can still find them in Content, Search and Ask and in a Contact's next event. The old Today address opens Priorities.
- **Changed:** Brief updates your profile when it opens (migration 098). Older builds cannot open the updated profile.
- **Note:** drag and drop uses the new packages `@dnd-kit/core`, `@dnd-kit/sortable` and `@dnd-kit/utilities`. They make no network requests.

### Ask

- Select OpenRouter in Ask settings. Use GLM 5.3 or select another model from the dropdown. Paste the key and click Save.
- Select a model in the Cerebras group to route Ask through Cerebras with your OpenRouter key.
- Ask can recover when a model sends a number or a true/false value as text to a tool.

### Assistant and messaging

- Open Assistant from the sidebar. Scan saved questions and answer previews beside the selected conversation.
- Use New message to choose an email or chat account. The composer shows the fields and actions for that account.
- Find favorite conversations and recent messages in the sidebar on every page.
- Open Content from Settings under Sources. The search field has a persistent border and keeps the shortcut inside it.

### Contact timelines and threads

- **Changed:** A Contact's conversation shows your exchanges with that person. Source tabs and counts use the same records as the timeline.
- **Changed:** Slack, WhatsApp and Messages use their source layouts in Contact, Chat and Inbox.
- **Added:** Open a Slack or email Thread beside a Contact's conversation. Close it to return to the same timeline and Ask draft.
- **Changed:** Next event appears above Ask. It collapses when you start a draft and keeps the event title and time visible.

### Stars and Inbox filters (unify-inbox-stars, move-unread-starred-to-filters)

- **Changed:** a conversation in Inbox has one star. It is set when the conversation is starred anywhere: in Gmail, Outlook, Apple Mail, Slack, WhatsApp or Brief.
- **Changed:** you can now remove a star that came from another app. Remove star takes the conversation out of Starred. Gmail and Outlook also remove the star in that app. For Apple Mail, Slack and WhatsApp, Brief remembers your choice and changes nothing in that app.
- **Changed:** starring a Gmail or Outlook conversation now stars its latest message in Gmail or Outlook too. Star sync must be allowed for the account, as for a message star.
- **Changed:** in Chat, a Slack conversation that is starred only in Slack now offers Remove favorite.
- **Changed:** an Inbox row shows its star and More only when you point at the row or move the focus into it. A set star always shows.
- **Changed:** Unread and Starred are now filters in the Filters row, before People and Attachments. Each shows its count. Turn both on to see the starred conversations that have an unread message.
- **Changed:** Inbox views in Sources lists All, Threads and Drafts & Sent. The list title stays Inbox when Unread or Starred is on.
- **Changed:** while Starred is on, People and Attachments are not available. Turning Starred on clears them.
- **Changed:** Clear filters also turns Unread and Starred off. Old Unread and Starred links still work and open Inbox with that filter on.

### People in three tabs (restructure-people-three-tabs)

- **Changed:** People has three tabs: Review, Attention rules and All contacts. Attention rules and Groups are no longer separate pages; their old addresses open the new tabs.
- **Added:** Review is one queue for new senders, possible duplicate Contacts and suggested Groups. Each new sender gets one card with four answers. The People item in the sidebar shows how many decisions wait.
- **Changed:** Attention rules is a board with the columns Always, By priority and Never. Each Group is a card in the column of its level, and each column lists the people you chose a level for. Message types are on the same board.
- **Added:** "Preview on this week" shows what your rules do to the messages of the last 7 days, and which messages a change moved.
- **Changed:** All contacts shows each person's attention and where it comes from, and changes none. "Manage attention" opens the board with the person shown in the current column; nothing is saved until you move the person or keep the level.
- **Added:** point at a person's attention, or at "Reset to group", to see which rule decides the level.
- **Changed:** the level "Based on priorities" is now named "By priority" everywhere. Your settings stay.
- **Removed:** the Favorites view (Favorites is a scope of All contacts and a card on the board), Group reorder, Group pin and archive, the People tools menu and By group browsing. Archived Groups show as normal Groups again.

### Inbox controls

- **Changed.** Sources in Inbox holds account selection, source health, Inbox views and Refresh Inbox.
- **Changed.** Star a conversation directly beside its date. More holds read and attention actions.
- **Fixed.** Active Inbox filters use the design library’s neutral border and blue wash.
- **Changed.** Back and Forward sit beside the Brief wordmark, including in compact navigation.

### Inbox scrolling

- **Fixed:** the Inbox list and conversation scroll independently. The navigation, page controls and Reply bar stay in place when you reach the end of a pane.

### A denser Inbox with fewer controls (compact-inbox-density-and-controls)

- **Changed:** the Inbox toolbar holds all its controls on one line: a View selector (All, Unread, Threads, Starred, Drafts & Sent, with their counts), Prioritized or Standard, Filters and Sort. The sidebar keeps one Inbox entry with the unread count, and New message.
- **Changed:** each Inbox row has two lines: the sender, the source logo, the subject and the time, then a short quote from the message. The account, conversation or channel now shows on the sender's card.
- **Changed:** point at a sender's name, or tap it, to open the sender's card. The card shows where the conversation lives and, for one Contact, lets you choose Always, Based on priorities or Never for that person, with "What do these do?" to explain the choices.
- **Removed:** the Why explanation. Rows no longer show why a message is in its section, and the Why button, the Why panel and "<Name> wrote last" are gone. The sections, the counts and your choices work as before.
- **Added:** the People filter offers Favorites, which lists the conversations with any of your Favorites. "Attention settings…" moved from the toolbar into the People filter.
- **Changed:** Sort reads Newest, Oldest and Unread. Your saved choice stays.
- **Changed:** the sections are compact bands with their count at the right, and the pager shows the range with previous and next buttons.
- **Changed:** in the reader, "2 earlier messages" is under the subject, the message starts close under the sender line, and the reply button reads "Reply to <first name>…".
- **Changed:** at a wide window the Inbox list is narrower and the reader wider.

### Contact favorites in Brief

- **Fixed:** Contacts starred in Google Contacts now appear in the left-nav Favorites list and show as favorited on their Contact page.
- **Changed:** Remove a Contact favorite in Brief to take it out of People Favorites and the left nav. Brief remembers your choice after sync and relaunch. The star in Google Contacts stays set.
- **Fixed:** the Favorite button on a Contact page, a conversation and Search responds while sources sync. Before, frequent sync updates kept the button disabled, and a click did nothing.
- **Fixed:** the left-nav Favorites list shows a favorite that you add or remove at once. Before, the change could take a second or more to appear while sources synced.

### Compact thread replies

- **Changed:** Expanded Slack and Messages replies in Inbox and Ask show the sender and time directly above the reply, beside the sender's photo or avatar. A single line connects the replies to the original message.

### Emoji picker and reactions (add-emoji-reactions-and-picker)

- **Added:** an Emoji button in the Slack, WhatsApp and Messages composers. It opens a picker with search, your recent emoji and the emoji categories. The emoji that you choose goes into your message at the cursor. Nothing is sent until you choose Send.
- **Added:** in a Slack composer, the picker also lists the workspace's saved custom emoji. A custom emoji goes into the message as its code, for example `:shipit:`, and the preview shows its image.
- **Added:** you can react to Slack and WhatsApp messages from Brief. Use React in a message's actions, the add-reaction button at the end of its reactions, or a reaction's details. You can also remove your own reaction there. Other people in the conversation see the reaction as yours.
- **Added:** your own reactions are marked. A reaction shows as pending until Slack or WhatsApp confirms it. If the source refuses it, the message says why and offers Dismiss.
- **Changed:** Brief now adds or removes a reaction on Slack and WhatsApp, but only when you choose an emoji for a message. Nothing else sends a reaction: not opening a message, not the picker, not a check and not Ask. This also applies to Slack workspaces that are already signed in. You do not need to sign in again. The Slack sign-in window now says so.
- **Changed:** WhatsApp keeps one reaction from you per message. A new emoji replaces your earlier one.
- **Changed:** Brief updates your profile when it opens (migration 095). Older builds cannot open the updated profile.
- **Note:** if Brief cannot tell whether a reaction arrived, for example when the connection drops, the reaction shows as not confirmed. Brief never sends it again by itself. It checks with the source later, and you can dismiss the mark.
- **Note:** a Slack reaction on your own message that you just sent from Brief can show in Brief only after Brief reads that conversation again.
- **Note:** Messages has no reactions in Brief, only the Emoji button. The picker has no skin tone choice yet. Windows keeps its earlier helpers for now, so reactions are not available there.
- **Note:** this needs Slack helper `brief-v0.2.9` and WhatsApp helper `brief-v0.19.0.6`.

### Emoji reaction counts and names (improve-message-reaction-details)

- **Changed:** Slack, iMessage, and WhatsApp show a count beside each emoji on a message. Hover over a reaction or focus it with the keyboard to see the names of the people who reacted.

### A newly connected account shows in Chat (fix-chat-hidden-accounts)

- **Fixed:** an account that you connect now shows in Chat at once, with its favorites, channels and direct messages. Before, a change to an account checkbox on the Chat sources page made Chat keep only the accounts that existed then, so a Slack workspace, WhatsApp number or Messages account connected later stayed hidden, with no sign of why.
- **Changed:** Chat now remembers the accounts that you hide, not the accounts that were shown. Clearing the last shown account of a source also clears the source in the source menu. Selecting a source in the source menu shows all of its accounts.
- **Note:** after this update every selected source shows all of its accounts one time. If you hid an account on purpose, hide it again on the Chat sources page.

### Inbox opens at once (warm-prioritized-inbox-open)

- **Changed:** Inbox and Unread open in Prioritized at once. Needs your attention and the Caught up and Muted by rule counts appear without a wait, then update in place.

### Slack custom emoji show as images (add-slack-custom-emoji-images)

- **Added:** a Slack workspace's custom emoji now show as images in messages and on reactions, in Content, Chat, the Inbox reader and a Contact's history. Before, a custom emoji showed as its code, for example `:chef-kiss:`.
- **Added:** Brief saves the images of a connected workspace on this Mac, in the background. Reading a message makes no request, and the images show offline. A large workspace takes roughly 50 to 100 MB.
- **Added:** an emoji that is removed in Slack keeps its image in earlier messages. A workspace that you disconnect and keep also keeps its emoji. Deleting the workspace's data deletes them.
- **Changed:** Brief now asks Slack for the workspace's list of custom emoji, once a day, and downloads the images from Slack's public image host (`emoji.slack-edge.com`) with no Slack session.
- **Changed:** emoji images now download between the steps of a long first import, 10 at a time, the ones your messages use first. Before, they waited for the whole import. A message that you send still goes first.
- **Note:** a code with no saved image stays as typed. This includes an emoji that is not downloaded yet. A workspace that is already disconnected must be signed in again to get its emoji. Search, Ask and saved Ask sources keep the code as text.
- **Note:** this needs helper `brief-v0.2.8`. Windows keeps its earlier helper for now and shows the codes as typed.

### Messages and notes keep their formatting (preserve-source-formatting)

- **Fixed:** every reader now shows the line breaks of a message, note or plain email as they were typed. Content, Inbox, Chat, a Contact's history and saved Ask sources show the same body. Ask answers do not change.
- **Fixed:** plain text shows exactly as typed, in Messages, Apple Notes, plain emails and plain event descriptions. A line such as `1) Sushi` or `# 1 pick` no longer becomes a list or a heading, a signature line under `--` no longer turns the line above it into a heading, and text between angle brackets, such as `<your name>`, no longer disappears. Links still open.
- **Fixed:** WhatsApp messages show bold, italic, strikethrough, monospace, lists and quotes as WhatsApp shows them. Before, WhatsApp bold showed as italic.
- **Fixed:** Slack messages keep their list levels, a quote ends at the end of its line, and a code block keeps its first line. An emoji code such as `:+1:` shows the emoji, in the message and in its reactions. A custom emoji code stays as typed.
- **Added:** Obsidian notes show callouts as labeled blocks and `==text==` as highlighted text.
- **Changed:** Slack messages that Brief imports from now on show a mention of a person in bold. Messages imported earlier keep the plain name.
- **Changed:** a saved Ask source of an email or a calendar event made before this release keeps the standard Markdown reading, because it does not record whether its text was plain; its line breaks now show. A source saved from now on shows its line breaks and its source's formatting.

### Inbox reading and navigation (polish-inbox-and-brief-navigation)

- **Changed:** Inbox opens **Prioritized** by default. Select **Standard** to see that visit's standard list.
- **Changed:** the Prioritized list starts with its attention sections. The introductory sentence is gone.
- **Changed:** saved Brief titles have more room in the left navigation.
- **Fixed:** the compact message actions appear above a reply and clear of its text in the Inbox reader.
- **Fixed:** when you close a message opened from an older link, the list stays in **Standard**. It no longer changes to Prioritized.

### Needs your attention gets shorter when you reply (prioritized-attention-by-turn)

- **Changed:** in Inbox Prioritized, **Needs your attention** now holds only the messages that wait for you. A message waits when someone wrote to you, at least one of your settings for it is **Always**, and you did not reply after it or mark it done. When Brief holds your reply, the conversation leaves the list. When the same person writes again, the new message waits.
- **Changed:** **Based on priorities** alone no longer puts a message in Needs your attention. With the default settings, a direct message or a mention from a known contact still waits, and a group message waits only from an **Always** sender.
- **Added:** a new section, **Caught up**, between Needs your attention and Muted by rule. It holds the messages you replied to, the ones you marked done, and the ones whose settings are all Based on priorities. It starts closed. The list head shows how many conversations wait for you.
- **Added:** quick actions on each Prioritized row. Point at a row, or tab to it, to see **Done for now**, **Mute conversation** and **Open Contact**. Done for now moves the conversation to Caught up and offers **Undo**. It stays in Brief only: it does not mark anything read and sends nothing to the source. A new message after Done waits again.
- **Added:** a **Why** link on each Prioritized row. It opens a short panel under the row with one sentence that says why the row is in its section, for example "Anna Lopez is a Favorite. You have not replied." The panel also has the person's **Always**, **Based on priorities** and **Never** choice, the same one as on the Contact page, and **What do these do?** to explain each choice. If a change moves the row to another section, Brief tells you and offers Undo.
- **Changed:** a mail reply that you send from Brief clears its conversation as soon as the mail provider confirms the send, before the next check. A forward or a new message does not. Slack, WhatsApp and Messages replies clear the conversation when Brief holds the sent message.
- **Changed:** a notice with Undo stays for 8 seconds, and stays open while you point at it or tab to it.
- **Changed:** Brief updates your profile when it opens (migration 092). Older builds cannot open the updated profile.

### Compact Contact detail (compact-contact-detail)

- **Changed:** the Contact header puts Favorite, Edit and More beside the name. More opens the existing Contact management actions.
- **Added:** **Next event** shows the nearest stored calendar event with the Contact. **Load more upcoming events** opens the event list while the conversation keeps its selected source.
- **Changed:** an empty chat reply box expands when you focus it and shows the channel's formatting controls. The Contact Ask pane puts Tool activity above the answer and offers a Sources disclosure below it.

### People favorites and suggested groups (refresh-people-and-suggest-groups)

- **Changed:** People now opens on **Favorites**: the Contacts you favorited in Brief and the people you starred in Google Contacts, most recent first, 50 per page. Each row says where the favorite comes from. A Google star stays read-only in Brief. Groups you pin also show here.
- **Changed:** People has three views: **Favorites**, **All contacts** and **Groups**. An address you saved with a group, search or filter still opens All contacts with it. In All contacts, a **Group** menu replaces the row of group tabs.
- **Changed:** Identities, Groups and priorities, Attention rules and your contact sources are now in one **People tools** button. Press Escape to close it.
- **Added:** in **Groups**, pin a group to Favorites or archive a local group. Archived and imported groups are under **Imported & legacy groups**. Pins and archive change only where a group shows; Ask still finds every group.
- **Added:** **Settings › People** can suggest groups automatically from recent conversations. It is off until you turn it on. It uses the backend and model selected in Settings › Ask, and pauses if you change them. It reads up to 200 messages from the last 90 days, a few times a day at most. You can edit its grouping instructions there, separately from Ask's instructions, and Retry a failed analysis.
- **Added:** review a suggested group before you create it: rename it, remove members, add anyone with the contact search, and choose **Always**, **Based on priorities** or **Never**. The priority applies right away when you select **Create group**. Your edits are kept if you leave and come back. A suggestion never changes a group, a priority or a source by itself.

### Quieter Ask answers and question box (refine-contact-ask-presentation)

- **Changed:** in the Ask pane on a Contact's page, answers no longer have the "Brief" label or the blue line at their left. Each answer starts at the same edge as the rest of the pane. The Ask page keeps its label and line.
- **Changed:** in every Ask answer, the line that says what Ask read ("Read 4 Gmail messages · 1 Slack message") now comes after the answer, followed by a small **Tool activity** link with an arrow. Click it, or press Enter or Space on it, to show or hide each tool call with its results, record links and errors. A finished answer shows it closed. While an answer is being written it stays open, unless you close it.
- **Changed:** the Ask question box now shows only the name of the model that will answer, for example "claude-sonnet-5", with an information button next to it. Point at the button or tab to it to see where the records go, for example "Records Claude reads are sent to Anthropic. Change the model in Settings." When Ask cannot answer (no key, or the local model is not ready), the box still shows the full message and the Settings link.

### Windows media memory checks

- **Fixed:** media memory checks remain available when Windows reuses process IDs in unrelated apps.

### Compact Inbox reader

- **Changed:** source problems use an alert icon. Open it to see account details and recovery actions.
- **Added:** a blue reply opener and an upward-growing tray for existing source composers. Collapse keeps drafts and pending operations. Apple Mail shows its current unavailable reason.
- **Changed:** mail and chat use compact, source-specific reader headers. Mail details retain full addressing and dates.
- **Added:** Expand reader and Restore split view on desktop. Width changes keep the reader and reading position.

### Inbox sort and filters (harmonize-inbox-view-controls, phases 2 and 3)

- **Added:** a **Sort** button at the end of the Inbox toolbar, on All and Unread. Choose **Newest first** (the default), **Oldest first** or, on All, **Unread first**, which shows conversations with unread messages before the others. Brief remembers your choice. In Prioritized, each section follows it. A new order starts the list again on page 1 and keeps the open conversation in the reader.
- **Added:** a **People** filter in the Filters row, on All and Unread. Search for a Contact by name to show only the conversations that person takes part in. The whole conversation shows, with its usual counts. The filter's button and the list head name the Contact.
- **Added:** an **Attachments** filter in the Filters row, on All and Unread. Turn it on to show only conversations that have at least one file. A file counts when the message shows it in its list of attachments, also when Brief has not downloaded it yet. A PDF that an email marks as inline counts too. Images that an email embeds to show inside its text (an image with a content ID), such as signature logos, do not count, also when the email marks them as attachments. Stickers in Messages and WhatsApp, deleted Slack files and files whose message was deleted at the source before Brief got the file do not count.
- **Changed:** the Filters button now counts People and Attachments too, and **Clear filters** clears them. Moving between Inbox and Unread in the sidebar keeps these filters. Threads, Starred and Drafts & Sent do not use them. The sidebar counts do not change because of them.
- **Changed:** while People or Attachments is on, Unread does not offer **Mark all read**, because it would also mark messages that the filtered list does not show.
- **Added:** if the Contact you chose in People is deleted or merged, the filter clears and the Inbox tells you that the Contact is no longer available.

### WhatsApp Link again status

- **Fixed:** after **Link again**, the WhatsApp account shows **Importing** as soon as your phone links. Before, Settings showed "WhatsApp removed Brief as a linked device" for up to 10 minutes, while WhatsApp sent your chat history.
- **Fixed:** if you scan **Link again** with a phone on a different number, Brief refuses the link at once. Before, Brief waited for that phone's first history sync to end.
- **Fixed:** a Disconnect during the first history sync stops that sync at once.

### Inbox toolbar and row actions (harmonize-inbox-view-controls, phase 1)

- **Changed:** the Inbox toolbar now shows Prioritized / Standard first, then an Attention rules button and a **Filters** button. The source menu moved into the Filters row that this button opens and closes. The button counts the filters in use ("Filters · 1"), and **Clear filters** returns to All sources. Brief remembers whether the row is open.
- **Changed:** Check Status and Refresh moved to the right of the list's title.
- **Changed:** both Prioritized sections now open and close from their header. Needs your attention starts open; Muted by rule starts closed.
- **Added:** each Inbox row offers **Mark as read** or **Mark as unread** when you point at it or tab to it. Mark as read reads the whole conversation, mail threads included. The row stays in place, nothing opens, and nothing changes in Gmail, Outlook, Slack or your other accounts.

### Consistent buttons and text actions (component consolidation, finishing work)

- **Changed:** buttons in Chat, Ask and the Inbox readers now look like buttons elsewhere in Brief. Send is the one filled button. Retry, Load earlier, Copy, Regenerate and similar actions are outlined Secondary buttons. Small toggles and links, such as **Show all**, **Follow**, **Unfollow**, **Show more starred messages** and **Reset**, are text actions that underline on hover.
- **Changed:** text actions on a Contact's page, in Chat and in chat messages in the Inbox are blue. Elsewhere they are red.
- **Changed:** icon buttons in the message toolbar, chat chips and the name-suggestion dismiss fill blue with a white icon on hover.
- **Fixed:** a file's actions now always sit after its file name, and they move to the next line together. Before, they could appear above the name, or one action could wrap on its own.
- **Fixed:** the icon actions in the Inbox reader and the Mark unread icon stay readable on hover.
- **Fixed:** attachment actions in chat bubbles and mail readers use the standard button height.

### Shared controls and People rows (complete-component-consolidation)

- **Improved:** Settings, Contacts, Inbox, Search, Ask and chat reuse the shared action controls. Native fields, drafts, source permissions and send behavior retain their existing owners.
- **Fixed:** optional group pills stay inside the name column in People. Long names keep the activity text and navigation arrow in place.
- **Improved:** AI settings and Slack sign-in fields associate labels and feedback with their native controls. A key-save refusal describes the cleared password field without marking it as invalid syntax.

### Contacts and Inbox controls (consolidate-contacts-inbox-pilot)

- **Fixed:** Name in Brief describes its automatic-name guidance. Attach identity associates its current error with the input and preserves typed values.
- **Improved:** Inbox conversation stars have larger touch targets without covering row text. Mail attachment actions reuse the shared controls and keep their existing source-specific behavior.

### New contact field accessibility (consolidate-shell-dialog-foundations)

- **Fixed:** **Name** now exposes its required indication. **Identities** now associates its hint and current validation error with the input. Entered values and existing Contact creation rules stay unchanged.
### Outlook Mail attachments

- **Fixed:** Outlook Mail file attachments download again. Microsoft reports an attachment's stored size, which is larger than the file, and Brief refused every file whose size did not match exactly. Checked on a real outlook.com mailbox.

### Original email view (native-email-rendering)

- **Changed:** an email now shows as its sender designed it, with its logo, banners, buttons and images, in the Inbox reading pane, the Content reader and Ask's thread reader. Plain-text email looks as before. In dark mode the email keeps its own light design.
- **Changed:** on a Contact's page, **Show email** opens an email in the side panel, in the same reader as the Inbox. Close returns to the panel shown before. Messages keep **Show more**.
- **Privacy:** images download only when you open an email, and Brief blocks known tracking images. The sender can still see your IP address and when you opened the email. Images you have not opened for a year are deleted from this Mac and download again the next time you open the email. The email's text and search stay.
- **Fixed:** hidden preview text in marketing email, such as a line of `Â` characters, no longer appears in Search, Ask or the text of an email. Stored email is updated in the background.

### Email sender names in Inbox (show-email-inbox-sender-names)

- **Changed:** incoming Gmail, Apple Mail and Outlook Mail Inbox rows show the Contact name first,
  then that email's sender name, then its address. Message names do not approve a Contact or change Known status.

### Apple Mail account discovery (fix-apple-mail-account-root-discovery)

- **Fixed:** an empty Exchange account root no longer stops email import from every Apple Mail account.
  Enabled accounts resume through the normal startup check. If the Mail store identity changed, explicit Reimport remains necessary.
  Existing mail stays readable, and root metadata cannot authorize deletion of imported messages.

### macOS worktree setup

- **Fixed:** reader media builds use the actual SDK version and a pinned macOS deployment target.
  The installer accepts verified signing variants from newer macOS versions and retains exact checksum checks.
  `BRIEF_MEDIA_DEVELOPER_DIR` selects a separate Xcode installation for reader media without changing the system toolchain.

### Editable quoted replies (keep-quoted-replies-editable)

- **Fixed:** images and unsupported formatting in quoted email no longer hide a new Reply or Reply all draft.
  Visible text placeholders preserve the surrounding content and remain editable in the outgoing email.
  If authored markup cannot open in rich mode, the complete draft stays editable in source mode for correction.
  Images do not load. Existing provider-draft conversion choices remain unchanged.

### Edit email recipients (edit-email-recipients)

- **Changed:** every mail composer shows To, Cc and Bcc as chips that you can add, remove and paste as a list.
  Suggestions come only from contacts and mail that Brief already holds. The **Cc** and **Bcc** links each show
  their row, and **Edit subject** shows a reply's subject. The reply box in the Inbox reader shows the real From,
  To and Cc before you type, and creates no draft until your first edit. Rules:
  [email-compose](openspec/specs/email-compose/spec.md) and
  [inbox-conversations](openspec/specs/inbox-conversations/spec.md).

### Reply from the Inbox reader (improve-inbox-reply-composers)

- **Added:** every email thread and every Slack, WhatsApp and iMessage conversation in Inbox, and in Ask's live
  reader, ends with a reply box. Opening or focusing the box creates nothing; the draft starts at your first edit.
- **Added:** for email, the box replies to the newest message. Its chip changes between **Reply**, **Reply all**
  and **Forward**. A reply draft you saved in the box opens again with its thread, also after a restart. Escape
  saves the draft; the box has no Close. For Apple Mail the box stays disabled with its reason until Apple Mail
  composition is validated.
- **Changed:** in the Inbox reader, Reply, Reply all and Forward are no longer below each email body. Use the box,
  or **Reply** in a message's toolbar, which points the box at that message.
- **Changed:** **Reply** on a Slack message in Inbox makes the box a thread reply and shows **Replying in thread**.
  On WhatsApp it adds the quote to the box. Inbox stays open. iMessage keeps **Reply in Messages**.
- **Changed:** all composers use the same icon controls: formatting icons above the field, and attach, mention and
  preview icons in the footer. Each source shows only the formatting it can send, and iMessage and SMS show no
  formatting row. Slack has no attach control, because Slack sending refuses files. The Contact reply box now shows the formatting row too.
- **Fixed:** **Reply** in an email message's toolbar was unavailable. In a standalone mail detail it now opens the
  inline Reply composer.
- **Fixed:** the message you click in Inbox stays in view while its body, media and files load, and shows a short
  highlight. It stops moving when you scroll, type or edit the reply box, and after 5 seconds.

### Compact Back and Forward controls (compact-shell-navigation)

- **Changed:** Back and Forward now use compact chevrons in the shared app bar, including Search and Ask. Destination names and keyboard shortcuts remain available in tooltips and accessible labels. Navigation behavior stays the same.

### See what Brief is importing (show-import-progress)

- **Added:** while an app imports, its Settings row says what Brief is reading: **Importing · 1,204 messages so far**,
  the import's steps (Signed in, Reading messages, Preparing search) and when the latest batch arrived. Google
  Calendar shows its calendars done of the total, Slack its chosen conversations, and Apple Calendar how far into the
  import window it has reached. After a minute with nothing new, the row says so and why, when the source reports a
  reason ("Google is slowing Brief down; it keeps trying").
- **Added:** when reading is done, the row shows **Preparing search** until search has caught up, then folds to one
  line with the oldest date it holds: **Connected · 12,480 messages · back to Oct 28, 2025 · checked 2 min ago**.
  A routine check never opens the import steps, and an Apple app waiting for another one says
  **Waiting · starts after Mail**.
- **Added:** signing in to Slack lists what Brief reads before the picker: the channels and direct messages it found,
  how many conversations are unread, and how far back the suggestion search has reached. Nothing is imported yet;
  **Choose conversations** opens the picker when you are ready.
- **Changed:** a Google account's Gmail, Calendar, Contacts and Drive now import side by side, and a second Google
  account no longer waits for the first. Gmail still runs at most 10 helper processes at once.

### Google account permissions include star sync (bundle-google-star-sync-permissions)

- **Changed:** Gmail star sync is included in the Google account's normal permission request. **Grant access to all** replaces its separate **Allow star sync** button.
- **Changed:** existing Google accounts require one permission review. Imported data and working connections stay in place while review is pending. A pending message star still waits for an explicit **Retry star sync** after permission is granted.

### Sign in to Slack with your browser (slack-sign-in-macos-sheet)

- **Added:** on a Mac, choose **Sign in with your browser** to add a Slack workspace through macOS's sign-in sheet,
  including company sign-ins that require a passkey (Microsoft Entra error 53003 in Brief's own window). Nothing to
  copy or paste. Brief's window and the session token stay available, and Windows is unchanged.
- **Changed:** Brief's own Slack sign-in window now identifies itself as plain Chrome, without the Electron and Brief
  names.

### Install Brief on another Mac (self-contained-mac-install)

- **Added:** Brief can be built into an app you install on another Apple Silicon Mac (`npm run package:mac`), with
  no Terminal, `.env` or separate installs there. Installing a newer build keeps macOS permissions and sign-ins.
- **Added:** a new Mac opens on **Set up Brief**: pick the sources you want, choose one import window for all of
  them, get Full Disk Access with a button that opens the right System Settings pane (Brief notices when you come
  back), then connect each source in turn and choose Ask and search models. **Run setup** in Settings opens it again.
- **Added:** Claude and LLM API keys are saved in Settings › Ask, encrypted on this Mac, and work at once, with no
  restart. Brief never shows a saved key again.
- **Added:** search's meaning-based matching works without installing Ollama: Brief starts its own copy when none is
  running. An Ollama you already run is still used.
- **Added:** choosing Bonsai on a Mac without llama.cpp offers to download the model (about 7.2 GB, resumable,
  verified) or to use a copy you already have, then Brief runs and stops the local model itself. A llama-server you
  started yourself is still used and never stopped.
- Google sign-in stays a Testing-mode app: list each Google address as a test user first, and expect to
  **Reconnect** about every 7 days.

### Apple Mail notices deleted messages (detect-apple-mail-removed-rows)

- **Fixed:** a message or draft deleted in Apple Mail stayed current in Brief, for example still listed in Drafts.
  The next Apple Mail check now marks it **Deleted at source**, keeping what Brief imported. If Mail moved it to
  Trash, the Trash copy is imported as its own message.

### Open in source opens the right item (fix-open-in-source-links)

- **Fixed:** **Open in Gmail** opened a 404 page. It now opens the message in the Google account that imported it.
- **Fixed:** **Open in Google Calendar** said "Could not find the requested event" for an event of any Google
  account other than the browser's default. It now opens the event in its own account.
- **Fixed:** **Open in Slack** stopped on Slack's "open the desktop app" page. It now opens the conversation in Slack
  in the browser with the message's thread shown; a reply shows its parent's thread.
- **Changed:** Apple Calendar events no longer have an **Open in Apple Calendar** button: Calendar gives no link to an
  event, and the button opened the event's URL field (often a meeting page) instead. That URL is shown in Import
  details.
- Links already stored are updated when Brief opens your profile (migration 088). Older builds cannot open the
  upgraded profile.

### Ask source reading

- Ask now starts with the answer and no Sources rail. Open a citation to read current content in the shared Inbox/Content reader; **View saved copy** retains the evidence used by the answer. Close returns to the answer with its reading position and follow-up draft intact.

### Contact page matches its mocks (align-contact-page-with-mocks)

- **Changed:** a Contact's header reads name, one meta line, then Favorite · Edit, with a 96 px avatar. The
  meta line is now **Relationship · Organization · Last <time>**; the organization comes from the person's own
  Apple or Google card. The header no longer repeats a "← People" link (Back returns there) or group pills (they
  are in Contact details).
- **Changed:** **Review name** is no longer a header button. A Contact without an approved name says **No name yet ·
  N name suggestions**, and its Edit carries a dot; Edit opens the name review in Contact details › Profile, where
  you approve a suggestion or link the identity to an existing contact. Attention is chosen in the pane's **Needs your
  attention**, saved at once, and approval keeps it.
- **Changed:** an email between only you and the person no longer shows a "To you" line; one with anyone else on it
  still does.
- **Changed:** the Contact header no longer has a More (…) menu: Attach identity…, Merge with…, Reset details…, Hide
  from People and Delete contact… are all in Contact details, behind Edit.
- **Changed:** the reply box spans the main column under a rule, with a channel chip, a channel menu that marks the
  chosen row, no Slack formatting toolbar, no WhatsApp or Messages send preview, and today's save shown as a time.
- **Changed:** text you type in the reply box follows you when you choose another channel. The channel you leave takes
  whatever the new one's draft held, so nothing is lost; choosing a mail channel opens a new message holding the text,
  and an earlier mail draft stays in Inbox › Drafts.
- **Changed:** the Ask pane drops its explanatory lines; your question shows its time inside it, answers are labelled
  "Brief" with small Copy and Regenerate, and no model line follows each answer.
- **Changed:** Contact details reads at 13 px: Clear beside Relationship, one-line Person/Service and attention choices,
  each source's identities in one bordered block headed by its account, and Reset details… and Hide from People
  pinned at the pane's foot. Its links are Answer Blue (docs/DESIGN.md "Contact page exception").

### Contact page: Ask and reply (add-contact-ask-and-reply)

- **Added:** a Contact's page now opens with **Ask about <name>** beside the conversation. Your questions there
  are ordinary saved Ask conversations, listed in the Brief rail with the person's name, and the pane reopens the
  latest one next time. Ask is told who the question is about but still reads every connected source. Answers
  stream and cite as on the Ask page, with a line saying what was read, for example "Read 4
  Gmail messages · 1 Slack message". **Open in Ask** shows the full conversation. Merging a Contact keeps its
  conversations; deleting a Contact you created keeps them, unlinked.
- **Added:** a reply box under the conversation writes to the person on any channel Brief can already send on:
  a Slack DM Brief holds, WhatsApp, iMessage or SMS, Gmail, Apple Mail or Outlook. It opens on the channel you last
  chose, else the one either of you used last, and sends only when you choose Send, through the same composer as
  Chat or Inbox, with the same drafts, permissions, Undo and recovery. A Slack or WhatsApp chat's draft is the
  same one Chat shows. A channel that needs a step (Enable sending for mail, Reconnect for Slack, Link for
  WhatsApp, Automation for Messages) says so; a Contact Brief cannot write to shows no box.
- **Changed:** the header's **Edit** now swaps the rail for **Contact details**: Name in Brief and Relationship
  are fields that save when you press Enter or leave them, followed by Groups, Needs your attention and
  Identities. **Done** saves what you are typing and returns to Ask. The header has a round avatar and an uppercase
  meta line.
- **Fixed:** a Slack DM you send from Brief now appears in that person's Contact conversation, as their own
  messages do.
- **Fixed:** after a Slack message is sent and published, the composer lets go of its draft: the box clears and the
  next message starts a fresh draft, including after a message with an @mention, instead of "Could not save this
  draft".
- **Fixed:** a message you send to a Slack channel is listed under "#name", as the channel's other messages are.
- **Fixed:** opening a Contact page no longer reads every account's coverage to decide whether the reply box needs
  Reconnect or Link: each reply channel brings that step with it, so the page's other reads are not held up.
- Migration 087 adds the link between Ask conversations and Contacts and each Contact's chosen reply channel.
  Older builds cannot open the upgraded profile.

### Source retention validation (WS-09)

- Added isolated regression coverage for account-scoped retention, all-version purge, saved Ask evidence and private
  send-attempt cleanup. Drive Keep/Delete documentation now matches the delivered sanitized-text/version ownership.
- Archived the WS-09 follow-up with approved warnings; source/computer acceptance and GAP-02 remain open.
- Reconciled Windows fixture ownership, native-only controls and permitted late launch-location fallback without
  changing product behavior or counting unverified restoration as a pass.

### Fixed

- `npm run dev` now restores missing or stale project dependencies and prepares the correct macOS or Windows resources automatically. Windows can recover even when the native process-host package link is missing. Machine-wide developer tools remain an explicit setup step, and incomplete repair stops with an actionable error.

- On macOS, `npm run dev` opens Brief's profile again. Since the Windows foundation it launched Brief-Dev on
  `out/main/index.js`, so Electron named the app "Electron" and opened `~/Library/Application Support/Electron`
  instead of `~/Library/Application Support/brief`; the launch now passes the project folder, as before. Brief-Dev
  also refuses to start under the name "Electron" unless the launch names its own profile (`--user-data-dir`).

### Navigation and recovery (WS-10)

- **Changed:** Brief now opens where you left it. After a normal quit, the next launch shows the same page or
  conversation, with Brief or Chat selected as you had it. It opens Today on a first launch, when that page's
  conversation, record, chat, draft or account is gone, or if it cannot tell within a moment. Reopening never
  sends, asks, regenerates or undoes anything, and a message it reopens stays unread until you open it yourself.
  A page that made the window crash is not reopened next time. A restored Search runs again, including the
  Google Drive match when Drive is connected. A restored New message opens empty; its saved text is in Inbox ›
  Drafts.

### Compose and sending (WS-08)

- **Changed:** quitting Brief during a mail message's five-second Undo no longer cancels it. The composer stays open
  with "Brief will quit after this message is sent." and Undo still works; the message is sent once, then Brief
  quits. A send still going after 30 seconds is stopped; if it may have reached the provider it shows Outcome unknown
  when Brief next opens and is never sent again. A crash, a force-quit or disconnecting the account never sends. This applies to Gmail and Outlook.
- A Gmail draft with formatting Brief can't keep (a remote image, a layout table, custom styling) now says what
  would be lost and offers **Convert this draft**, **Edit a separate copy** or **Continue in Gmail** (Outlook the
  same). Nothing is written to the draft until you choose. A separate copy stays in its conversation when Brief
  holds the message it replies to; otherwise it says it won't be threaded.
- If macOS stops Brief from controlling Messages, a Messages send now shows **Not sent** with how to allow it in
  System Settings, instead of Delivery uncertain. Nothing sends until you choose Send remaining. Send status names
  the conversation, not its internal ID.
- **Fixed:** a Gmail message whose send reply was lost stayed Outcome unknown even after Brief imported it from Sent,
  and could keep that account's Gmail import paused for up to 10 minutes, even after you closed it. Brief now
  confirms it by its exact message header once it is imported, and never by subject or thread (BUG-016).
- Repeating Messages work whose delivery is uncertain now always needs the duplicate-risk confirmation; Brief refuses
  it otherwise.
### Readers, attachments and Calendar test setup (WS-07)

- No change to what Brief does. Dev fixtures can now acquire real, decodable synthetic media for UAT: the Gmail
  fixture's `BRIEF_GMAIL_FIXTURE_CORPUS=media`, iMessage's and WhatsApp's `media` scenarios, and Apple Notes'
  `BRIEF_APPLE_NOTES_FIXTURE=states` for every body state. The corpus includes two different files with the same name.
  New tests pin exact bytes for same-name attachments, media access ending when an account is deleted, Outlook Mail and
  Slack media, the reader's body-state notices, and Today around the 2026-11-01 daylight-saving change.

### Fixed

- Gmail failures retain validated HTTP/helper/operation diagnostics without provider text or credentials. Temporary server outages no longer appear as rate limiting.
- Failed boot/manual Gmail checks replace stale retry blocks with bounded automatic backoff while preserving saved accounts, last success and imported mail. Cancellation, disconnect and credential fences remain enforced; regressions cover automatic recovery.
- Inbox conversation and discussion histories recover from an initial read failure when a relevant committed change arrives, including changes received during that read; retries remain bounded and abandoned selections stay fenced.

### Search and Drive (WS-05)

- Ask can read a Google Drive file's text when you ask about it: it fetches the file's current text from Google (Docs, Slides, the first tab of a Sheet, plain-text files), answers from it and cites it, and the tool activity says the text was sent to your Ask backend. Brief keeps that text for the file version it read, so Search can find words inside it, until the file changes or you delete it from Brief. Other file types are reported as not readable. Settings' Drive row says so.
- A Google Drive file someone stops sharing with you is now marked **Access lost**: it leaves Search and new Ask answers, and Ask stops sending what it read earlier, while answers that already cited it still open it, labelled. Your own files that you delete stay **Deleted at source** as before. Brief never treats being offline or a sign-in problem as either.
- Double quotes in Search now require the exact phrase: `"budget review"` returns only records that hold those words together and in that order, whether they were found by keyword, by meaning or through a matched person, and the tab counts follow. Unquoted searches stay broad, and accents still fold (`sao` finds São). The phrase also reaches Google as one condition for online Drive matches under All and Drive. Ask's search applies the same rule.

### Ask requires the backend you chose (WS-06)

- **Changed:** with Claude or LLM API selected and its API key not set, Ask no longer answers on the local model.
  The question box, Search's Ask switch, the top-bar ⌘↵ and Settings say which key is missing and link to Ask
  settings; nothing is sent and no chat is created. Choose Bonsai in Settings to answer on this Mac. Answers an
  earlier version ran locally for a missing key keep their "no API key" label.
- The Ask page now says it reads every connected source and is not limited by the Chat source or account you pick.
- **Fixed:** a regenerated or follow-up answer could stay shown as an empty, streaming answer after it had finished.
- **Fixed:** the AI section of Settings → Ask no longer says answers fall back to this computer without the chosen key.

### Windows ARM64 development foundation

- Set up native Windows ARM64 worktrees with verified developer tools, skills, local indexes and independent dependencies/resources. Develop and build a local unsigned Windows app with pinned helpers/media and owned process/file handling. Setup cancellation now waits for owned descendants.
- Full parity remains in validation: dedicated live-source/send and model acceptance, affected Mac checks and actual automatic managed-worktree setup stay in the active follow-up. Local packages are unsigned and unpublished. See [delivery evidence](docs/validation/windows-foundation-delivery.md).

### Added
- Reply, Reply all, Forward and New message share a formatted Markdown editor
  across Gmail, Apple Mail and Outlook when the account supports writing. Brief
  keeps private drafts and shows separately whether the latest revision is
  saved locally or at the provider. Drafts reopen after restart; exact provider
  bindings protect external changes and missing drafts.
- Apple Mail compose remains disabled pending native background, formatting
  and attachment validation. Existing Apple Mail reading is unchanged.
- Explicit **Send** gives five seconds to **Undo**. Unknown operations stay
  held for read-only checking and are never silently repeated. Provider
  acceptance is shown separately from an acquired Sent message. Sending
  requires the selected account's independent Gmail, native Mail Automation
  or Microsoft permission; reading remains available without it. Ask cannot
  draft or send. Full release evidence is tracked in
  [email compose validation](docs/validation/email-compose.md).
- While you write a Gmail message, Brief pauses importing that account's mail, so saving and sending are not
  refused as busy during a first import; the import carries on when you close or send the message, or after 10
  minutes without a change.
- Compose iMessage and SMS/MMS text and files in Brief with an explicit destination and transport review. Each native message part keeps its own acceptance or uncertain status; interrupted work never sends again automatically. Native replies and new groups open Messages.
- Send formatted text and selected person mentions from Brief to existing Slack DMs, group DMs, channels and threads using the current Slack session. Durable delivery status preserves drafts, distinguishes uncertain delivery, and offers explicit recovery without automatic reposting.
- Send WhatsApp text, verified quotes and group mentions, and staged native media or documents through a linked number after an explicit Send. You can address an approved new number or create a group with selected members. Brief keeps the draft and shows uncertain delivery when exact confirmation is missing; it never silently sends again.
- **Delete from Brief** on an imported record's Content page, Apple and Google card pages, and the version an Ask
  answer used. A confirmation says what goes (every retained version, the files Brief copied, the Ask source
  evidence from it) and what stays (the original in its app, your saved questions and answers with any quotations,
  and anything already sent to an Ask provider or in a backup). Brief stops showing and using the record at once,
  finishes removing it in the background and says so. A WhatsApp or Slack message is also erased from that account's
  local helper cache while the account stays connected (a Slack profile card's copy goes when you disconnect the
  workspace); if Brief cannot erase it yet, it says so and tries again. Sync, Reimport and reconnect never bring a
  deleted record back, and Brief never deletes anything at the source.
- Star or unstar an exact message from its toolbar in mail and chat readers,
  Threads, Contact histories and Ask's thread pane. The star survives restart
  and stays separate from conversation favorites. Gmail stars sync to the
  STARRED label and Outlook stars to the message flag after you choose
  **Allow star sync** for that account. Apple Mail, Slack, iMessage and
  WhatsApp stars stay **Only in Brief**. A failed sync keeps your choice as
  **Not synced · Retry** and is never sent again by itself. A change made in
  Gmail or Outlook is followed only when no newer choice of yours is pending.
- Inbox › Starred lists every starred message inside its conversation's row
  (`N starred messages`), and each one opens directly.

### Changed
- For developers: `npm run check` gives ESLint an 8 GB heap. Its type-aware default project for the e2e specs
  had grown past Node's default 4 GB limit.
- Chat › Favorites lists every favorite conversation, however old or empty
  its history, 50 at a time with Show more (REV-19).
- Slack Threads now includes discussions you started once someone else
  replies. **Follow** adds a discussion and **Unfollow** hides it even if it
  becomes relevant again. Neither writes anything to Slack. Each card says why
  it is shown (REV-20/21).
- Unread now says what it lists: its heading line reads "Only unread messages in Inbox", then Prioritized or
  Standard, the source choice and the counts. When nothing is unread there, it says unread messages outside Inbox
  (an archived email, an ordinary Slack channel) stay in their conversations, instead of suggesting nothing is
  unread.
- For developers: two dev-only test controls for the Inbox UAT. `BRIEF_GMAIL_FIXTURE_CORPUS=filing` adds archived,
  draft, sent, starred and 32 unread Inbox messages to the Gmail fixture, and `IMSG_STUB_SCENARIO=later-arrival`
  adds one later incoming message to the iMessage stub; `npm run dev` now forwards `IMSG_STUB_NOW` and the corpus
  knob. Both are ignored outside dev builds, and the default fixture corpora are unchanged.
- Messages and WhatsApp messages no longer turn read on their own after seven days. An incoming message stays unread
  until you open it or mark it read, however long that takes. When you first connect a Messages store or WhatsApp
  number, the previous seven days are unread and older messages are read; that starting point is fixed for the
  account, so Reimport, reconnecting, linking the same number again or importing older history never changes what is
  unread, and deleting the account's data from Brief keeps it, so connecting again later does not mark old messages
  unread. On first launch after updating, what was unread stays unread and nothing changes visibly. Gmail, Apple
  Mail, Outlook and Slack keep following their own read state, and nothing is sent to Messages or WhatsApp.
- Approving a suggested name, or first naming an unknown contact, no longer mutes it. The contact becomes known and
  follows its usual attention: Favorites, its Groups, then Services or Everyone else. The approval form shows that
  inherited setting ("Keep inherited") and saves a different one, including Never, only when you pick it. A contact
  you had already set explicitly keeps its choice. On first launch after updating, Brief clears the Never that
  earlier name approvals saved by default when nothing changed since; every other Never stays.
- A message, note, mail or contact card its source proves deleted now stays in Brief, labelled **Deleted at
  source**: Search and new Ask answers can still use the last version Brief imported, as history rather than
  current state, while Inbox, Unread, Threads, Today and current Contacts leave it out. Brief keeps every
  version it imported, including earlier edits, until you delete the record from Brief, so the profile grows
  with source edits. Missing pages, lost access, folder moves, notes excluded in Obsidian, cancelled events and
  disconnecting never count as deletion. Text a source deleted before this update cannot be recovered (an Obsidian
  note already missing from its vault keeps its content and is labelled).
- Ask answers now cite the exact version of a record they used, owned by that record instead of a separate copy in
  each chat. Deleting a record or an account from Brief removes that evidence: the answer and any quotation in it
  stay, and its citations show **Deleted from Brief**. Keep on Disconnect keeps everything.
- On first launch after updating, Brief converts existing records and saved Ask evidence in small background steps
  without fetching anything again; Settings › Search shows the progress until it finishes. Older Brief builds
  cannot open the updated profile.
- A Contact Brief built from your records no longer offers **Delete contact…**. **Reset details…** removes what
  you added (your name, relationship, Groups, attention choice, attached or shared identities) and lets Brief
  regroup it by its own rules; its records, cards, favorite, kind and earlier merges and splits stay, and a hidden
  Contact stays hidden. **Hide from People** takes it out of the People list straight away, and **Show in People**
  brings it back; it still appears in Search, Inbox, Content and Ask. **Delete contact…** remains for a Contact you
  created, gives each of its addresses and numbers back to the Contacts Brief builds, and a link to the deleted
  Contact opens a page saying it no longer exists, with a way back to People. If the Contact changed since you opened the dialog, Reset and Delete change nothing and
  ask you to review again (REV-25).
- **Merge with…** now asks before it merges: a confirmation names both Contacts with how many addresses, numbers and
  items each has, and says which one keeps its ID and details. If either Contact changed after you opened it, Brief merges
  nothing, says which one changed and offers **Review again**; two Contacts that are already one are never merged
  with themselves.
- **Undo** of a correction now removes exactly the one listed. A split is listed once and one Undo reverses all of
  it. If the correction was replaced by a newer one or already undone, Brief changes nothing and shows the
  corrections as they stand.
- On Identities, **Change…** stays open while Contacts update in the background, and saves nothing if someone was
  added to or removed from who holds that address or number since you opened it: it says so and shows who holds it
  now. A later page of the list says "Identities changed" with a Refresh button instead of jumping back.
- For developers: `BRIEF_CONTACTS_FIXTURE=groups` adds two acquired Contact Groups, "UAT Family" and "UAT Work"
  (one of whose members matches no card), to the Contacts fixture. It is ignored outside dev builds, and the
  default fixture is unchanged.

### Fixed
- A starred archived message from a contact set to Never no longer appears in
  Needs your attention (REV-13).
- Delete from Brief now also removes the message's Brief stars.
- Choosing a conversation under Inbox › Unread no longer removes its row at once: it stays on the page, shown read,
  until you Refresh, turn the page or change the view or source, while the counts drop at once (BUG-004).
- After approving a suggested name, the result card now shows the Contact's current attention, so a later Reset or
  choice in the attention panel no longer leaves the page showing two levels (BUG-005).
- Reset details… now counts only the addresses and numbers you attached or shared, not a number two cards share,
  and lists the favorite among what stays (BUG-008). After Reset details… gives an approved name back, the approval
  card closes instead of still saying "Name approved" (BUG-009). **Merge with…** opens on an empty search, so a
  result from before a merge, split or Undo can no longer be refused as "already one Contact" (BUG-010). It opens
  only when you ask for it, no longer by itself on the next Contact or after a merge or Undo (BUG-012).
- Expanded Messages discussions stay open at the reading position while a local read choice refreshes reply metadata. Mark unread confirmation no longer pushes narrow message text out of view. A failed refresh keeps the held discussion available for Retry.
- Merging Contacts after sharing, detaching and moving an address no longer folds details across separate people and leaves an empty extra Contact. Existing ambiguous artifacts are preserved for explicit repair.
- Merging two Contacts that both had your details keeps the surviving Contact's name, relationship, Groups and
  attention even when Brief quits before the merge finishes; the merge completes on the next launch. A Contact an
  earlier build merged without combining your details keeps the details it already showed, now as one.
- Splitting an address off a Contact that was merged into another since you opened its page now splits it from the
  Contact that holds it, and every refused Contact change says why in words.
- Moving a third address onto the same Contact with Attach no longer splits it off onto a new Contact.
- Messages drafts and their local preview show the held Contact or group name when it matches the exact account and conversation. Reviewed new-recipient addresses and saved destinations stay unchanged.
- Opening content, contacts, conversations and saved Ask history throughout the app uses a dedicated foreground reader, independent of quiet refreshes and model-driven scope queries. Both readers retain the existing readonly access checks and recovery behavior.
- The background conversion of existing records after updating no longer stops at the same point on every launch
  because of one unreadable old row; that row is skipped and counted. A Delete from Brief whose file cleanup is
  still pending finishes in the same session. A cleanup that failed waits for Retry instead of running again on its
  own. WhatsApp, Slack and Messages Content counts leave out a message you just deleted from Brief.

## [1.85.0.0] - 2026-10-13

### Fixed
- Brief no longer rewrites messages, notes and contacts that have not changed every time it checks a source, so
  background syncing uses far less work and the Inbox stays fast when nothing new arrives.
- Messages checks read only conversations with something new; older edits in quiet conversations still arrive
  with the regular full check.

## [1.84.0.0] - 2026-10-13

### Added
- Known and Unknown contact views, with source-labelled name suggestions,
  approval, guarded Undo and a preview before linking an identity to a contact.
  Name approval keeps a contact muted unless you choose another attention rule.
- Read-only Apple/Google Contact Groups with editable attention preferences;
  Brief-created Groups retain editable membership.
- Conversation attention rules that inherit acquired source stars and mutes,
  with local Override/Reset and finite-mute refresh. Exact message stars can
  promote held incoming messages; any matching Never still wins.
- Read-only Gmail muted-thread acquisition before message history import, so a
  large mailbox does not delay acquired attention preferences. Standard Inbox
  remains unchanged.

### Added
- Brief can now read Outlook mail from personal Microsoft accounts and from work or school accounts your
  organization allows, side by side with your other mail. Add them under Settings › Microsoft. Each account keeps
  its own import window, Inbox, Unread, Starred ("Flagged in Outlook"), Drafts and Sent, attachments, Search, Ask
  and Contacts, like Gmail and Apple Mail. Brief only reads: it never sends, moves, flags or marks anything in
  Outlook.
- When your organization requires an administrator to approve Brief, the account says so and offers **Copy
  approval link** for your IT team, then **Try again**. Brief never retries on its own.
- Disconnecting a Microsoft account keeps or deletes its imported mail, as for other sources, and links to the
  Microsoft page where you can remove Brief's access. Brief never revokes it itself.

## [1.83.0.0] - 2026-10-13

### Fixed
- Inbox refreshes faster when nothing has changed since its last read: such a refresh is answered without reading
  every account's messages again. Brief's own scheduled checks count as a change, so the gain shows on repeated
  reads a few seconds apart.
- Opening Inbox or Unread while an import runs shows page 1 at once again, then refreshes it in place.

## [1.82.0.0] - 2026-10-13

### Added
- Labelled Back and Forward controls below the search bar, with ⌘← / ⌘→
  shortcuts. Follow a source, record or person, then return to your question,
  draft and reading position. Choosing a main section starts a new trail.

### Fixed
- Kept Slack conversations and drafts remain readable after disconnecting the workspace.

## [1.81.0.0] - 2026-10-13

### Changed
- Readers lead with the email subject, channel, conversation or document title.
  Mail adds exact-message unread controls and blue clickable attachment names.
  Slack has compact sender runs; Messages and WhatsApp use conversation bubbles.
  Native reply counts expand held discussions inline. Notes, events, imported
  contact cards and Drive metadata use source-specific reading layouts.
- Removed the reader's previous/next/latest row and header read button. U still
  toggles the selected message. Per-message stars and mail compose/management controls are
  labeled unavailable placeholders; sending and provider changes remain deferred.

### Fixed
- Reader headings, white surfaces and compact chat spacing now follow the approved designs.
  Outgoing chat bubbles retain readable text and attachment controls in both appearances.

## [1.80.0.0] - 2026-10-12

### Added
- Inbox's filters now sit under Inbox in the sidebar: **Unread**, **Threads**,
  **Starred** and **Drafts & Sent**, each with its count. A chevron shows or
  hides them, and Brief remembers which. While they are hidden, Inbox shows the
  unread count; while they are shown, the count sits on Unread. Each view has
  its own address, so Back and links keep the view.
- Inbox's source menu adds **Email only** (Gmail and Apple Mail) and
  **Messaging only** (Messages, WhatsApp and Slack) beside All sources and each
  source. Brief remembers the choice across filters and launches, and every
  list and sidebar count follows it. An Inbox link that names a source opens in
  that source and makes it the choice; Ask citations open beside the answer
  and leave it unchanged.
- **Starred** lists every conversation that carries a star, in Inbox or not.
  Stars set in the source (Gmail's star, Apple Mail's flag, a starred Slack
  channel, a starred WhatsApp message) show in grey and are changed in that
  app. Your own Brief stars show in black and are kept only in Brief: star a
  row or the open conversation (S). A chat's Brief star is the same thing as
  its Chat favorite, so starring one in Inbox adds it to Chat › Favorites, and
  the reverse. Nothing is written to Gmail, Mail, Slack or WhatsApp.
- **Drafts & Sent** now includes mail: Gmail and Apple Mail drafts (read-only,
  edited in their app) beside Brief's own chat drafts, and sent Gmail, Apple
  Mail and chat messages, newest first. Opening one marks nothing read.
- **Mark all read** on Unread marks everything unread for the current source
  choice as read in Brief, with progress and Cancel. Messages that arrive
  after you choose it stay unread; if the Inbox changes while it prepares,
  nothing is marked and it offers Retry. Brief never marks anything read in a
  source.
- WhatsApp starred messages are imported at each check, beside messages. Until
  an account's first check after the update, Starred says its stars are not yet
  known.

### Changed
- The Unread count drops at once in the sidebar and above the list when you
  read something, without waiting for the next count. The row stays in the
  list, drawn read.
- Chat's Unread, Threads and Drafts & Sent pages moved into Inbox. The Chat
  rail keeps New chat, its source selector, Favorites, Channels and Direct
  Messages, and the Brief | Chat switch now changes only the rail. Old Chat
  links (`/chat`, `/chat/unread`, `/chat/threads`, `/chat/drafts`) open the
  matching Inbox view.
- Unread follows Inbox's rule now. Unread messages outside Inbox, for example
  in an ordinary Slack channel, no longer appear in an Unread list; they keep
  their unread count on their conversation in the Chat rail and are read
  there.
- Threads in Inbox follows the Inbox source choice; Email only or WhatsApp
  shows that there are no threads, without reading anything.
- Inbox keeps the first page of Inbox and Unread ready for the saved source
  choice instead of only for All sources. Chat's Unread is no longer prepared.
- Discarding a Brief chat draft now happens in the draft's editor, after a
  confirmation.
- The profile moves to schema 070. Older builds cannot open it.

## [1.79.0.0] - 2026-10-12

### Changed
- Ask citations to Slack, iMessage, WhatsApp, Gmail and Apple Mail messages open
  their chat or email thread beside the answer, using Inbox's reader and width.
  Archived mail and other held messages can open even when they are outside Inbox.
  Closing the thread returns to the answer, draft and Sources list. View saved
  copy still shows the exact evidence sent with the answer.

## [1.78.0.0] - 2026-10-12

### Fixed
- People with a Brazilian mobile number registered on WhatsApp before the
  ninth digit now show their contact card's name in Inbox and Chat instead of
  their number. Brief re-derives Contacts once after the update and keeps every
  split, merge and other choice you made about those numbers.
- WhatsApp group chats show the name their members gave them in Inbox,
  Unread, the reader and Chat, instead of the name of whoever wrote last or a
  long ID. Names stored before this fix are corrected at the next check, and
  Search finds the chat's messages by its new name.

## [1.77.0.0] - 2026-10-11

### Changed
- Clicking an Ask citation to a Slack, iMessage or WhatsApp message, or its
  hover card title or open action, now opens that exact held message in Inbox.
  A message outside Inbox can open as context in a qualifying conversation.
  If Inbox cannot open it, Brief offers the saved copy. The Sources list still
  opens the saved copy directly.

## [1.76.0.0] - 2026-10-11

### Changed
- Inbox, its Unread tab and Chat's Unread open almost at once from the
  sidebar. Brief keeps their first page ready in the window's memory (never
  on disk), shows it straight away and refreshes it quietly in place. A
  Disconnect in Settings clears those pages first, so a removed account never
  shows.
- Inbox and Unread load 25 items at a time instead of 50, and Inbox and Chat
  conversations load 25 messages at a time, with Load older adding 25 more.
- Choosing an Inbox item (a click, Enter, Previous or Next) marks it read
  straight away. Choosing a chat marks its whole conversation read in Brief
  (never in the provider); a later Mark unread still wins. An item opened
  without choosing it (Back, a link, a reload) is marked read as soon as it
  is shown, with no wait.

## [1.75.1.0] - 2026-10-11

### Fixed
- Reconnecting a Google account that had Drive no longer fails with "Google
  did not grant all previously connected sources". Reconnect asked Google for
  Gmail, Calendar and Contacts only, so the new sign-in always lacked Drive and
  Brief kept the old one. Every Google consent now asks for all four services.

### Changed
- Settings → Google shows one **Grant access to all** per account while any of
  its services needs access or a reconnect. It opens one Google screen for
  Gmail, Calendar, Contacts and Drive (any can be unticked there) and turns on
  every service granted. It replaces the per-service Grant access and Reconnect
  buttons and "Add for Drive only"; Add Google account asks for Drive too.
- A sign-in that would drop a service the account already shares now names
  that service, and keeps the existing connection as before.

## [1.75.0.0] - 2026-10-11

### Changed
- For developers: the database and main-process modules live in directories
  named for their noun. `src/db/` has `source/`, `chat/`, `contacts/`,
  `inbox/`, `slack/`, `whatsapp/`, `google/`, `apple/`, `imessage/`, `gmail/`,
  `obsidian/`, `ask/` and the existing `rag/`; `src/main/` has `workers/`
  (the four worker entries, their clients and protocols), `media/`,
  `storage/`, `google/` and the existing `sources/` and `ipc/`; cross-cutting
  owners and the source drivers stay at the roots. 330 files moved with their
  tests by `scripts/move-modules.mjs` (the move table, idempotent); imports,
  the worker entry points, the planning config, the tests, the scripts and the
  docs follow. Renames and import lines only: no behavior change. This
  completes the refactoring roadmap of 2026-10-09.

## [1.74.0.1] - 2026-10-11

### Changed
- For developers: CLAUDE.md is an index again (about 600 lines, down from
  2,450): the Inbox, every source, Contacts, Search, Ask, provider Chat, the
  per-migration history and the mail-backend harness moved verbatim into
  `docs/inbox.md`, `docs/sources/`, `docs/contacts.md`, `docs/search.md`,
  `docs/ask.md`, `docs/chat.md`, `docs/migrations.md` and
  `docs/validation/nextcloud-mail-harness.md`, each leaving a pointer with the
  rules an agent must not break without reading it. `tests/planningDocs.test.ts`
  fails above 700 lines and checks every pointed-to file exists. No code change.

## [1.74.0.0] - 2026-10-11

### Changed
- For developers: the import graph has no cycles. `shared/web/types.ts`'s
  members import each other by file, the three `*SourceSpec` types live in
  `backfill-protocol.ts`, `sourceFilePaths.ts` holds what file naming and the
  file store shared, and the `attention.ts` and `sourceInspection.ts` types
  meet in `shared/web/types/`; callers keep their import paths through
  re-exports, and the `no-import-cycles` rule's allowlist is empty. CLAUDE.md
  and docs/ARCHITECTURE.md describe the composed main runtime
  (`composeMain`). This completes increment S6 (a composed runtime, no SQL in
  main, no cycles) of the refactoring roadmap.

## [1.73.9.0] - 2026-10-11

### Changed
- For developers: the main process's state is composed once.
  `src/main/runtime.ts` exports `composeMain(deps)`, which builds the
  database accessor, the reader, retrieval and backfill clients, the source
  modules, the sync scheduler, storage maintenance, media, embeddings, the
  Contact projection and the lifecycle flags from explicit inputs;
  `src/main/index.ts` (779 to 331 lines) keeps the single-instance lock,
  `whenReady`, the boot order, IPC registration, the window and quit, and
  declares no module-level state. `tests/mainComposition.test.ts` pins it.
  No behavior change.

## [1.73.8.0] - 2026-10-11

### Changed
- For developers: the chat facts the Inbox reads (direction, system-message
  exclusion, direct vs group, mention, followed-thread reply, VIP, mute,
  star) live on the chat adapters (`src/db/chat/adapters/*Inbox.ts`,
  `inboxFacts.ts`, `readSql.ts`); `inboxMembership.ts`, `inboxAttention.ts`
  and `recordReadState.ts` read them through `CHAT_ADAPTERS`, and mail facts
  stay where they were. SQL text unchanged, identical results (Inbox, attention
  differential, read-state, feed, plan and chat tests pass unchanged). The
  `inbox-conversations` e2e check after "Load earlier" now polls the scroll
  instead of scrolling once, and a unit test pins 120 held Slack replies paging
  oldest to newest with the attention reply newest.

## [1.73.7.0] - 2026-10-10

### Changed
- For developers: `npm run check:new-source-kind` proves what a thirteenth
  source costs. On a scratch copy it adds a kind to `SOURCE_KINDS`, typechecks
  both projects and prints the failing files grouped by the per-kind table they
  belong to, failing when the set differs from the list docs/CONNECTORS.md's
  "adding a source" section carries (66 files today; a test keeps the script
  and the guide in step). Measured for the roadmap: 52 production files still
  name four or more kinds by hand, unchanged from the baseline, because the
  exhaustive switches name every kind by design.

## [1.73.6.0] - 2026-10-10

### Changed
- For developers: every dispatch on a source kind is an exhaustive `switch`
  with a `never` default (`src/shared/web/assertNever.ts`): the backfill
  dispatch (with a compile-time check that `BackfillSpec` covers every kind),
  the Disconnect dialog copy, the Settings brand view model (its entry source
  is now typed as a kind, not a string), Content attachment checks,
  `get_record`'s per-source facts, the rag indexer, Content summaries,
  threads, the Contact conversation sender rule, the Google sync dispatch,
  the sync runtime and the Content links. A thirteenth source kind now fails
  the typecheck at each of them instead of falling into a silent default. No
  behavior change.

## [1.73.5.0] - 2026-10-10

### Changed
- For developers: the main process runs no SQL of its own any more. Its 59
  statements moved, text unchanged, into sixteen noun modules under `src/db`
  (`chatDraftFiles` took sixteen; the rest went to the Apple, Google, Obsidian,
  source-account and record modules), and `tests/architecture.test.ts` gains
  `no-sql-outside-db`: a production file outside `src/db/` may not run a
  query. Connector readers of other applications' stores (Mail, Notes, the
  helper stores) are a documented exception; five MCP tool modules are
  allowlisted for a follow-up. No behavior change.

## [1.73.4.0] - 2026-10-10

### Changed
- For developers: the provider Chat reads dispatch through one adapter per
  chat source (`src/db/chat/adapters/{slack,imessage,whatsapp}.ts`,
  `CHAT_ADAPTERS`), each holding its source's message identity, SQL
  fragments, catalog and label lookups, recipient proofs and thread rules;
  the twelve `src/db/chat*.ts` modules no longer branch on the source.
  Results, order and page bounds are identical (the chat and plan tests pass
  unchanged); `ChatSource` derives from the source descriptors' chat flag.

## [1.73.3.1] - 2026-10-10

### Fixed
- For developers: `tests/sourceRegistries.test.ts` imported two names twice
  after the S4 merge, which failed `npm run check`'s typecheck on main (the
  tests themselves ran). Nothing in the app changed.

## [1.73.3.0] - 2026-10-10

### Changed
- For developers: `src/shared/web/sourceDescriptors.ts` holds one descriptor
  per source kind (display and row labels, logo, brand and its app, Search
  group, Content/Inbox/Settings positions, chat and card flags, sync lane,
  check cadence, permission). The brand table, Search groups, Inbox feed
  sources, source labels, content styles, the logo, the Inbox check status,
  connector copy, the sync cadence, `SOURCE_SYNC_LANE` and the Settings order
  keep their exported names and values but derive from it, and
  `tests/sourceRegistries.test.ts` pins the table against `SOURCE_KINDS` and
  every derivation, so a thirteenth source fails the tests until its
  descriptor exists. No behavior change.

## [1.73.2.0] - 2026-10-10

### Changed
- For developers: `src/renderer/src/lib/useSettingsActions.ts` (746 lines,
  every Settings handler in one hook) is 110 lines composing per-brand hooks
  under `lib/settingsActions/` (Google, Apple, WhatsApp, Obsidian, Slack and
  the app's own settings) over a shared pending/status state, with the same
  returned shape, so the Settings pages did not change. A new
  `useSettingsActions.test.ts` pins each brand's requests. No behavior change.

## [1.73.1.0] - 2026-10-10

### Fixed
- An Ask answer's saved row now catches up every 500 ms while text streams,
  as documented, not only every 400 characters or at the end: a window reload
  mid-answer loses at most half a second of text. Found by the
  characterisation tests below; the constant existed but was never armed.

### Changed
- For developers: `src/main/ipc/ask.ts` (458 lines) is the Ask handler
  object (148 lines: validation and routing); `src/main/ipc/askRun.ts` runs
  the stream as named functions over an explicit `AskRunDeps` (db, events,
  timers, settings, backend). The IPC contract is unchanged; Ask tests grew
  from 22 to 28.

## [1.73.0.0] - 2026-10-10

### Changed
- Inbox and Threads lists read less. The Standard Inbox's grouped page reads
  each account's Inbox rows through its own index and groups only what the
  page needs (page 1 of a 3 GB profile 299 → 143 to 158 ms, warm); the
  All-sources Unread feed drives each source's walk from its unread index and
  merges the accounts' cursors (81 → 18 ms); the Prioritized page follows
  (388 → 319 ms and 428 → 266 ms). Threads computes each account's roots,
  reply counts and unread counts in one statement. Results, order, page
  boundaries and cursors are identical; `src/db/hotReadPlans.test.ts` pins
  the new plans (Slack and iMessage) so a full scan cannot return unnoticed.
- For developers: a hand-crafted feed cursor earlier than the undated-row
  cursor is past every row, as before R3 (a feed never issues one).

## [1.72.0.0] - 2026-10-10

### Changed
- For developers: each source kind's stored-payload validator lives in its own
  module, `src/source/payloads/<kind>.ts`, exporting the payload type and
  `validate<Kind>Payload`, lifted verbatim from `src/source/contract.ts`
  (1,758 lines, now 174); `PAYLOAD_VALIDATORS` in `payloads/index.ts` is the
  registry, `src/source/kinds.ts` the kind list and `src/source/checks.ts` the
  shared field checks. One unit test per payload module runs the acceptance
  fixtures (valid, and each rejection). docs/CONNECTORS.md names the payload
  module as the first registration of a new source. Validation itself is
  unchanged: every stored record validates exactly as before.

## [1.71.3.1] - 2026-10-10

### Changed
- For developers: `npm run test:e2e:targeted` runs the end-to-end specs a
  branch can affect instead of the whole suite: QA Quick always, plus the gate
  specs that changed, import a changed helper, name a changed module or
  export, call a changed IPC request, run under a changed source's fixture
  flag or visit a route of a changed page; a change to a shared hub (the IPC
  contract, migrations, the preload, the registry, the reader protocol,
  `package.json`, the build configs) runs the whole gate project.
  `scripts/select-e2e.mjs --explain` prints why each spec was chosen. The
  full `npm run test:e2e` still runs on `main` after each merged wave and
  before a release.

## [1.71.3.0] - 2026-10-10

### Changed
- For developers: the four Google sources are one module each. `src/main/sources/google/sources.ts`
  (789 lines, one closure) is 22 lines composing `gmail.ts`, `calendar.ts`,
  `contacts.ts` and `drive.ts`, each building its `SourceModule` with explicit
  inputs over `shared.ts`, itself a composition of `signIn.ts` (the one Google
  consent slot, Add Google account vs Connect with an account key, the
  retention fence), `accountRuns.ts` (per-account runs, the credential check
  before a batch, the revoked-credential stop), `boot.ts` (resume, legacy
  credential adoption), `scopeStatus.ts` (the account rows) and `retention.ts`
  (the group Disconnect; the credential is released only when no sibling
  source needs it). Characterisation tests were green before the split
  (99 focused tests, 110 after). No behavior change.
## [1.71.2.0] - 2026-10-10

### Changed
- For developers: the WhatsApp source module is named collaborators instead of
  one 440-line closure. `src/main/sources/whatsapp/module.ts` (36 lines)
  composes `runtime.ts` (shared state, ports, Settings rows), `connection.ts`
  (pairing into a fresh store), `checks.ts` (the scheduled run, resume,
  follow-ups), `files.ts` (downloads and retry) and `disconnect.ts` (quiesce,
  release, `auth logout`, store removal) beside `pairing.ts`, each with
  explicit inputs. Characterisation tests were green before the split and the
  WhatsApp suite grew from 25 to 35 tests. No behavior change.
## [1.71.1.0] - 2026-10-10

### Changed
- For developers: the Slack source module is named collaborators instead of
  one 1,046-line closure. `src/main/sources/slack/module.ts` (54 lines)
  composes `runtime.ts` (shared state and ports), `connection.ts` (sign-in,
  both paths, the retention fence), `picker.ts` (catalog, counts, suggest,
  selection), `checks.ts` (the scheduled run, refusals, pause, lost session),
  `files.ts` (downloads, retry, Free up space), `disconnect.ts` (quiesce,
  release, sign-out, store removal) and `accountRows.ts` (Settings rows), each
  with explicit inputs. The driver's `runStep` is 17 lines over exported,
  separately tested steps (`createSlackStepContext`, `readSlackPickerStep`,
  `readSlackCheckCatalogStep`, `planSlackWalk`, `importWalk`, `threadReads`,
  `sweep`, `reconcileSlackMentionsStep`, `importSlackProfilePass`,
  `runSlackFilesStep`, `handleSlackStepError`, `assembleSlackRunResult`).
  Characterisation tests were green before the split and the Slack suite grew
  from 131 to 184 tests. No behavior change.

## [1.71.0.1] - 2026-10-10

### Changed
- For developers: the rules CLAUDE.md states are now inventoried in
  `docs/reviews/rule-audit-2026-10.md` (210 rules, each with the test that
  enforces it or why none does), and twelve of the grep-testable ones are
  static tests in `tests/architecture/sourceRules.ts`, run by
  `tests/sourceRules.test.ts` over the production tree and proved with a
  synthetic violation each: no `dangerouslySetInnerHTML` in the renderer,
  the Apple epoch literal only in `shared/node/time.ts`, no `node:readline`,
  `app.isPackaged` as a dev check only in `main/env.ts`, `libphonenumber-js`
  only in `shared/node/phone.ts`, WhatsApp's `session.db` named only by its
  store reader, no `linkTrim` import from stored Markdown, no `gog auth add`,
  reclaim pragmas only in `profileStorage.ts` and `open()`, no
  `include_granted_scopes`, no `persist:` partition in Slack sign-in, and an
  `unhandledRejection` handler in every worker entry. No behavior change.
## [1.71.0.0] - 2026-10-10

### Changed
- For developers: a new window read that only asks the reader now touches
  three places instead of five: its declaration (`channels.ts` and
  `contract.ts`, with `read: '<read name>'`), its db domain's reads table, and
  the hook that uses it. Nothing in `src/main` changes:
  `src/main/ipc/forward.ts` builds the handler from the declaration, after the
  usual sender and argument checks, and the typecheck refuses a forward whose
  read does not exist or whose arguments or result do not fit.
  `tests/ipcDeclaration.test.ts` checks the count. Sixteen reads (Inbox lists
  and counts, Content's list, Contact details and history, groups and
  attention rules) moved to this form, answering exactly as before.
- For developers: each `src/main/ipc/<domain>.ts` derives its request names
  from its handlers instead of keeping a list by hand, and a request handled
  twice, or nowhere, fails the typecheck by name as well as at startup.
- For developers: the reader's reads are declared by their db domain
  (`src/db/{inbox,chat,content,contact,today,askScope}Reads.ts`), each marked
  as a page or a count beside it; `src/main/reader-protocol.ts` composes
  `READS` from them and derives `READ_PRIORITY`, so neither is a second list
  to keep in step.

## [1.70.0.0] - 2026-10-10

### Fixed
- A source check that stops making progress no longer runs forever. If a
  check reports nothing for 10 minutes, Brief ends it, keeps everything it
  already imported, and Settings says "the check stopped making progress and
  was ended"; the next check is tried again after the usual short wait, in a
  fresh background process. Slow but working imports (a large first import, a
  long file copy or download) are never ended, and other accounts keep
  importing.
- If Brief's window crashes, it now reloads by itself at the page it showed,
  without stopping imports. If it crashes again within a minute it is left as
  is, rather than reloading in a loop.
- The development build's log (`main.log`) no longer grows without limit: past
  20 MB it rolls over into main.1.log to main.5.log, and older ones are
  deleted.

## [1.69.0.0] - 2026-10-10

### Changed
- For developers: the renderer reaches the preload bridge through one module,
  `src/renderer/src/lib/brief.ts`. Components and hooks call `brief()` instead
  of naming `window.brief`, and tests install a fake with `setBriefForTests()`
  instead of assigning to `window`. Every renderer call site and test moved,
  with no change to what Brief does.
- For developers: `npm run test:latency` is listed in README's day-to-day
  commands and docs/BUILD.md, and the two latency tests with stricter bounds
  name the command that runs them (it needs `BRIEF_LATENCY=1`).

## [1.68.0.0] - 2026-10-10

### Added
- Hover or focus an Ask citation to inspect its saved source, quoted text,
  date and coverage without leaving the answer. The preview stays open while
  you move into it, supports keyboard and touch, and opens the exact saved
  copy through its title or footer. Titles underline on hover or keyboard focus.
  The card adapts its text to fit without scrolling. Removed live sources
  and incomplete text remain clearly labelled.

## [1.67.0.0] - 2026-10-10

### Changed
- Today no longer holds the window while it reads the day's events: the read
  runs in Brief's background reader, so the rest of the window keeps
  responding while Today loads or refreshes.
- Splitting, merging, undoing or marking a Contact as a person or service now
  answers at once. The change is saved straight away and the regrouping runs
  in the background, so a large Contact no longer freezes the window for a
  second or more. While it runs, the Contact page says "Saved. Regrouping
  this Contact" and holds its editing controls (name, groups, identities,
  favorite, Attach, Delete), and People marks the Contact "Change saved,
  regrouping"; both update by themselves when the regrouping finishes. A
  merge normally keeps the names, relationships and groups you gave either
  Contact; undoing or splitting it before the regrouping finishes leaves
  each Contact's details where they were. Detaching an identity Brief
  grouped by its own rules still regroups at once, as before.
- Marking a message read or unread, saving or discarding a Chat draft,
  favoriting, following and choosing a Chat scope no longer freeze the
  window while an import is writing. Brief waits for the import's turn
  without blocking, and your changes still apply in the order you made them.

## [1.66.0.0] - 2026-10-10

### Changed
- Opening and scrolling a list no longer waits behind a count. Brief now
  answers the window's reads in order of need: pages, details and
  histories go before counts and summaries (coverage, Inbox and Chat
  counts, Ask's record counts), and a count that has waited two seconds
  takes its turn. When the sidebar and a page ask for the same counts at
  once, Brief reads them once and both get the answer.
- A slow read now fails on its own after 30 seconds, and only its view
  shows the error; the other views keep working. Brief restarts its
  background reader only when it has stopped answering altogether.
- Coverage in Inbox and Content (how much of each account is imported,
  pending bodies, the last check) now updates when something changes
  instead of every two seconds: about half a second after a check commits,
  a read choice or a connection change, and every five seconds while an
  account's first import keeps adding records. With nothing happening it
  reads twice a minute instead of thirty times. If coverage cannot load at
  first, Brief retries after 2, 4 and 8 seconds; once loaded, it keeps
  showing the last coverage, marked out of date, until the next change.
- Disconnect, Delete retained data and Retry now update open lists as each
  account's records are removed, not only when the whole operation ends.

## [1.64.1.0] - 2026-10-09

### Fixed
- When a view fails while it draws, Brief now shows a page that says so, with a
  Reload button, instead of an empty window. Reload opens Brief again on Today,
  so a page that fails every time cannot trap the window; Back still returns to
  it. Your sources and saved chats are not touched.

### Changed
- For developers: the four wall-clock latency tests (`*.latency.test.ts`) no
  longer run in `npm test`, where full-suite load made them fail on timing
  alone. `npm run test:latency` runs them by themselves, one file at a time
  (`BRIEF_LATENCY=1`); `npm run probe:hot-reads` stays the measure on the real
  profile.
- For developers: six completed OpenSpec changes are archived. The all-day
  calendar dates change and the Manuscript tightening change (its Settings
  brand pages and readable search excerpts) synced their requirements into the
  specs; the other four were archived without syncing, because their
  requirements are already in the specs or were replaced by later changes.

## [1.64.0.1] - 2026-10-09

### Changed
- For developers: one code style. Prettier formats the TypeScript, JavaScript
  and CSS (`.prettierrc`: 120 columns, single quotes, semicolons, trailing
  commas); `npm run format` writes it, and `npm run check` now runs the
  typecheck, `prettier --check .` and `eslint .`. ESLint is deliberately small
  and type-aware: unhandled promises and non-exhaustive switches fail the check,
  and an `any` is a warning. The one-time format commit is listed in
  `.git-blame-ignore-revs`; run `git config blame.ignoreRevsFile
  .git-blame-ignore-revs` once so `git blame` looks through it.
- `tests/architecture.test.ts` refuses new import cycles (`no-import-cycles`),
  naming the cycle it finds. The three cycles that exist today are listed in the
  rule's own temporary allowlist until a later refactoring increment removes
  them. No behavior of Brief changes.

## [1.64.0.0] - 2026-10-09

### Fixed
- Prioritized Inbox loads while sources keep checking. Its counts and both
  buckets' pages are read from one consistent snapshot that names the state it
  describes, so a Slack, Drive or mail check landing mid-read no longer rejects
  the read and leaves "Attention counts are unavailable". The window shows what
  it received and refreshes on the next change, without a retry loop.
- Prioritized counts and pages resolve each sender's setting once per Contact
  instead of once per message, several times faster on large Inboxes. Every
  message lands in the same bucket, with the same reasons, as before.

## [1.63.0.0] - 2026-10-09

### Changed
- Inbox groups mail threads, channels and direct conversations into one row with
  the latest held preview, while opening the exact message that needs attention.
  Chat shows surrounding imported history and independent native reply disclosures,
  including an exact attention marker inside a reply. Email opens the selected
  body and keeps other thread messages collapsed. Previous/Next and Latest context
  make navigation explicit; Reply continues to prepare a local draft.

### Fixed
- Prioritized buckets keep their own message counts when the same conversation
  appears in both. Reopening a message waits for its content to display before
  marking it read, and Mark unread clears an earlier failed read retry.
- Mail and Slack Inbox counts refresh on source changes, read choices and window
  focus without repeatedly regrouping unchanged conversations while idle.
  Initial loads and manual refreshes reuse the page’s own counts.
- Chat unread badges refresh when messages age out of the unread window.
  Replaced history messages surface a refresh notice even when totals stay equal,
  and a failed Mark unread action restores the previous displayed read state.
  Source changes received during history paging are rechecked after the load.

## [1.62.0.0] - 2026-10-08

### Fixed
- Prioritized Inbox now recovers when an import, read change or attention-rule
  update happens while it is loading. If changes continue, it keeps the last
  successful results and lets you refresh; it also tries again on the next
  regular check. Needs your attention and Muted by rule recover independently.

## [1.61.0.0] - 2026-10-08

### Changed
- Brief's screens were polished to match the Manuscript Red designs, with the
  same type and colors as before.
  - **Inbox:** each row now reads in three lines: who it is from and the
    subject, a quoted line of the message, then where it lives. The source
    picker, Prioritized / Standard, All / Unread, how recently Brief checked
    and Refresh sit in one toolbar above the list. Prioritized keeps its two
    groups, Needs your attention and Muted by rule, in the same row style.
  - **Reader:** a message opens under a bar that names its source and date,
    with Mark as read and Close beside it. Escape closes it.
  - **Today:** the day is a time grid with a red line at the current time,
    all-day events above it, and each calendar's status beside it.
  - **People and Contacts:** People counts people and services under its
    title. A Contact's page shows its relationship, address and last
    interaction in one line under the name. Its Relationship and Name show what
    is saved until you choose Edit.
  - **Ask:** an answer says how many records it read, which model answered
    and when. Its sources are numbered like the citations, each with a quoted
    line.
  - **Content:** shows tabs only for the sources you connected, with one line
    naming the others and a link to Settings.
  - **Search:** the favorite star sits beside the search field, and the
    keyword-only note links to Settings.
  - **Settings:** most buttons are quieter, and Settings shows each app's own
    logo.
- The sidebar shows how many Inbox messages are unread, and the version number
  sits on its own line under the Brief name.
- A list that fits on one page no longer shows Previous and Next.
- Attention rules, Groups and priority, and Prioritized describe what Based on
  priorities does now, without promising Today matching.

### Removed
- Parts of the screens that stood in for features Brief does not have yet are
  gone until those features are built:
  - Today's priorities, tasks, time blocks, capacity and week outline. They
    were never saved, so no data is lost.
  - Ask's Files view. Old links open the normal Ask view.
  - The message box on a Contact's page, which could not send. Its drafts
    were never saved.
  - The Ask box on People and every "Not in Brief yet" line.
- The Debug link is no longer in the sidebar.

## [1.60.0.0] - 2026-10-08

### Added
- Attention rules for Contacts, Groups and message types: Always, Based on
  priorities and Never, with inheritance, personal Reset and source exceptions.
- Prioritized Inbox with exact Needs your attention and Muted by rule counts,
  independent pages and reasons. Always can feature already-imported Slack
  messages; any resolved Never rule mutes the candidate without deleting it.
- Favorites defaults Always, Services Never and everyone else Based on priorities.
  Both inclusion levels are featured now; Today interpretation comes later.
- Open Attention rules from Settings as well as Inbox and Contacts.

### Changed
- The most attentive Group wins conflicts; individual Contact settings override
  inheritance. Existing typography, avatars and control treatments are retained.
- Ask reports canonical attention preferences while its Inbox filters remain
  Standard; preferences do not hide records or establish urgency.

### Fixed
- Prioritized Inbox finishes loading an empty source, keeps pages consistent
  when another account changes a sender's classification, and avoids redundant
  background reads outside the selected account.
- Refresh updates both Prioritized buckets immediately, and Standard count
  failures no longer keep the Prioritized view waiting.
- Contact Favorites refresh immediately after a successful save, including
  when an older status request finishes late.

## [1.59.0.0] - 2026-10-07

### Added
- New contact: add someone Brief has not met, or name someone yourself, with
  who they are to you (partner, manager, or your own word), their groups and
  their addresses or numbers. Brief tells you what it already holds for each:
  a nameless person becomes your new Contact; someone with a name asks whether
  the address moves or is shared.
- Every Contact can now carry a name you chose (it wins over the card's name
  in Brief), a relationship, and groups. Apple and Google Contacts are never
  changed.
- Groups and priority: make groups such as "Close family" or "Work VIPs", rank
  them, and give each a level (Forward, Usual or Quiet), with levels for
  everyone else and for services. People opens by group, with a tab per group.
  Inbox, Today and Search will use the levels in a later release.
- Identities: every address, number and handle in your records and who it
  belongs to. One identity can now belong to several people, such as a
  family landline or an office address, with a label you choose. Its messages
  show on each person's page, marked as shared.
- Delete contact: takes back everything you added; a Contact you created
  disappears, and one Brief built from your records is grouped by Brief's
  rules again. You can also hide someone from People.
- Ask can answer about your groups and relationships ("what did my work VIPs
  ask me this week?", "messages from my manager"), and says when an address is
  shared rather than crediting one person.

### Changed
- A Contact's Identities and corrections pane is grouped by source: each
  address book holds that person's cards with the numbers and addresses they
  list, and each app (Messages, Gmail, Slack…) shows the identities seen
  there with their item counts. Corrections moved into a small menu on each
  row and apply everywhere the identity appears.
- A phone number on two contact cards merges them into one person only when
  their first names agree ("Anna Maria Lopez" and "Dr. Anna Lopez"). Otherwise
  both people share the number, and its messages appear on both pages. On
  the first launch, Contacts that only such a shared phone had joined separate in
  the background (People says Contacts are updating); the part with more
  addresses keeps its links, and any merge you made yourself stays.
- What leaves your Mac: your relationship words, group names and the names
  you give Contacts appear in Ask's tool results, which go to the Ask backend
  you chose, like other tool results.

### Fixed
- A correction you make to a Contact (merge, split, or now attach or share)
  while Brief is regrouping Contacts in the background is no longer
  overwritten by the older regrouping; it applies at once.

## [1.58.0.0] - 2026-10-07

### Changed
- Every chat message now shares a top-right Reply, blue Mark unread and Show
  more toolbar, with Open record in its menu. It covers histories, Threads,
  Unread/imported Sent and Contact chat rows, supports keyboard/touch access,
  preserves drafts and sets only the selected message locally unread.
- Favorites hide conversations without a held message in the past six calendar
  months. A discreet Show more reveals older favorites; Manage favorites is
  removed from the rail. Direct and group DMs use person and people icons.
- Chat combines selected accounts into Favorites, Channels and Direct Messages.
  Each recent section shows 15 conversations; Show all browses the local catalog
  alphabetically and Show recent returns to the cached list.
- Slack stars appear alongside local favorites. Removing a local shortcut
  preserves its provider favorite; WhatsApp and iMessage native favorites remain
  deferred.
- Acquired Slack/WhatsApp mutes show a crossed bell without hiding unread counts.

### Fixed
- Threads shows held Slack discussions that mention you or the channel, or that
  you replied to, plus locally followed iMessage discussions. The original and
  latest replies appear inline; Show more expands intermediate responses in
  bounded batches. Pages show the 20 newest qualifying threads. Older Slack
  broadcast evidence is checked from the local store with incomplete coverage
  shown when matching evidence is unavailable. The cached badge counts this
  same list without loading messages or changing Slack subscriptions.
- Qualifying Slack originals remain visible after later replies arrive, even
  when the original's stored reply count is stale. Broadcast mentions become
  available as soon as their import page commits.
- Slack conversations without imported messages now use locally available
  counterpart/member names in navigation, Favorites and history. Quiet checks
  import matching profiles already held in the helper store; missing local
  identities or profiles retain honest ID fallbacks.
- iMessage Contact names now match across navigation, favorites and history.
- Switching Brief/Chat or resizing the navigation reuses loaded lists, while
  relevant acquired messages, preferences and Contact changes refresh them.

## [1.57.0.0] - 2026-10-06

### Changed
- Brief appears before Chat and starts selected on Today on each launch;
  saved source/account scope remains available when Chat is reopened.
- Direct Messages shows the 15 most recently messaged direct and group
  conversations across selected sources and accounts. Channels page separately.
- Matched the 24px margin above the first Brief date heading (including Today)
  to later date groups and the New chat/Unread gap. New brief uses the same
  creation icon as New chat, and Brief items share channels' light blue hover
  and keyboard-focus treatment.
- Halved the gap above the Brief/Chat switch to 40px.

### Fixed
- The All contexts row's inset border and padding keep its top edge and
  contents complete.
- Slack DMs show locally available counterpart names, with verified Contact
  names taking precedence. Multi-user DMs show member names instead of
  generated mpdm-/mdmm- labels or held user-ID lists; custom names are preserved.
- A failed Chat preference save restores the saved source/account selection
  while retaining the current Chat/Brief choice.

## [1.56.0.0] - 2026-10-05

### Added
- Chat navigation for imported Slack, WhatsApp and iMessage conversations,
  native replies or quotes, grouped unread messages and local favorites.
  MS Teams remains unavailable.
- Durable local message and reply drafts with known-recipient suggestions
  and verified private attachment copies. Send preserves the draft and says
  sending is unavailable; Sent shows actual imported outgoing messages.
- Brief navigation reopens saved Ask sessions across the app. Main Search
  keeps its existing behavior and does not follow Chat's source selection.
- Save a copy exports an existing verified local source attachment through
  the native file chooser. Keep retains local Chat work; Delete removes the
  chosen account's work while saved Ask evidence and other accounts remain.

### Fixed
- Slack conversation selections now save reliably while Contacts are being
  updated in the background.

## [1.55.0.0] - 2026-10-05

### Fixed
- Slack identities in Contacts now show their supplied name first, with the
  full Slack ID beneath it. Identities without a name say "Name not supplied",
  and their IDs remain visible for identifying and correcting a merge.

## [1.54.1.0] - 2026-10-05

### Fixed
- A conversation or thread Slack refuses to share (a restricted channel, for
  example) no longer stops the rest of the import. A refused thread no longer
  holds up the rest of its channel either. Brief tries what was refused again
  later, less often each time, starts afresh when you sign in again or pick the
  conversation again, and Content says which one and why.

## [1.54.0.0] - 2026-10-04

### Added
- Slack is now a source. In Settings → Slack, choose "Add Slack workspace"
  and sign in the way you do in a browser, with your workspace's own single
  sign-on and two-step check, in a window inside Brief. If your company's
  sign-in will not finish there, paste the sign-in link Slack's "Sign in on
  mobile" offers in a browser where you are already signed in, or sign in
  with a session token you copy from your own browser (for sign-ins that
  refuse any window but your browser's). Brief signs in as you: it installs
  no Slack app or bot and never reads your browser's saved sessions by
  itself. You can add more than one workspace, and each one imports on its
  own, so a large first import never holds up another workspace.
- After signing in, choose what to import. Every direct message and group DM
  is included; channels are yours to pick, ranked by where you write and are
  mentioned, with your starred channels already ticked. Each workspace imports from the window
  you pick (3 to 24 months), and you can change the channels later from
  Settings.
- Brief reads Slack slowly and one request at a time, and names itself to
  Slack as Brief. If Slack asks it to slow down, Brief pauses that workspace
  for 15 minutes and says so in Settings. Brief never sends a message,
  reacts, or marks anything read in Slack.
- Slack messages appear in Content (with the thread they belong to,
  reactions, files and an "Open in Slack" link), Inbox, Search (under
  Messages), Ask and People. Inbox shows your direct messages, group DMs and
  starred conversations, messages from the people you marked as VIPs in
  Slack, messages that mention you by name, and replies in threads you
  follow; a muted channel shows only messages that mention you. A message is
  unread until you read it in Slack or open it in Brief.
- Inbox has an Unread filter, with its count, for every source and account:
  Gmail and Apple Mail as the mailbox reports, Messages and WhatsApp for a
  week after they arrive, Slack as Slack reports, and your own read or unread
  choice in Brief on top. Brief never marks anything read in the source.
- A colleague's Slack profile joins the same person in People as their email
  address, phone number or address-book card. An address-book name wins over
  the name in Slack.
- Files from the last 3 months download as messages import; older files
  download when you open their message. When old files you have not opened
  in a while take up room, Settings offers "Free up space", which removes
  those copies after you confirm. The messages stay, and opening one
  downloads its file again.
- Brief checks Slack about every 30 seconds, unread conversations first, and
  catches edits made within the last 48 hours. New replies in older threads
  arrive too: within about 30 seconds in threads you follow, and within
  about 15 minutes elsewhere. An edit older than 48 hours is not picked up.
  A message deleted in Slack stays in Brief, because Slack does not report
  deletions.
- If Slack ends Brief's session, or macOS will not open the saved session,
  the workspace shows "Sign in again" and keeps its messages. Disconnect
  signs Brief's own session out of Slack (a session you pasted stays signed
  in, since it is your browser's) and deletes the Slack helper's data on
  this Mac, whether or not you keep the imported messages.
- Ask can find what needs your attention. Ask "what's unread?" and it lists
  or counts your unread Inbox items: the last 30 days by default, which the
  answer says, or any period you name ("unread since June"). Ask "where was I
  mentioned this week?" and it finds Slack messages that mention you by name
  (`@here` and `@channel` don't count). Ask about a Slack thread and it reads
  that one thread, its first message and every reply, instead of the whole
  channel. Asking never marks anything read.

### Changed
- Your Brief profile moves to a new format for Slack. Once this version has
  opened it, older versions of Brief refuse to open it.
- Inbox's unread counts across all your accounts load faster, most of all
  when one mailbox holds a large unread backlog.
- The first time you open Brief after this update, it spends a few seconds
  updating how it stores Gmail's unread state, and Ask's index catches up on
  Slack threads in the background.

## [1.53.0.1] - 2026-10-03

### Fixed
- Large WhatsApp media on a slow connection now finishes downloading instead of
  failing after about five minutes. Brief allows a download up to 30 minutes,
  and measures progress from the files the helper is writing rather than only
  the finished file.

## [1.53.0.0] - 2026-10-03

### Changed
- Inbox now shows Gmail messages with the `INBOX` label, Apple Mail messages in
  the account's Inbox folder, and incoming Messages and WhatsApp items. Sent,
  drafted, archived and automatically filed records remain available in Content.
- Inbox counts and page totals reflect those eligible items. A link to a record
  that left Inbox opens an explanation with a path to its Content detail.

### Fixed
- Apple Mail checks now record a retained message's folder move while keeping
  its stored body and verified attachment copy until Mail supplies complete
  replacement content.

## [1.52.0.0] - 2026-10-03

### Added
- Ask answers questions about everything Brief holds, not only about people.
  Ask about a subject ("the latest on tour lifecycle management"), a group
  chat ("what happened in the family chat this week") or your records as a
  whole ("who have I exchanged the most email with these two weeks", "which
  month was my busiest") and it searches by subject, opens the chat or mail
  thread, or counts, instead of first looking for a person.
- Ask can find a chat or mail thread by its name and read it from start to
  finish, and can count your mail and messages by person, chat, source, day,
  week or month without reading them one by one.

### Changed
- Ask reads several records at once, so answers that need many messages come
  back sooner.
- The first time you open Brief after this update, Ask's index updates in the
  background for a minute or two so it knows which messages belong to which
  chat and thread; nothing is downloaded again, and Ask says its results may
  be incomplete until it finishes.

### Fixed
- Ask no longer repeats a lookup that failed. On some models it filled every
  search option with placeholders such as "none", got the same refusal dozens
  of times and ended with "rate limit exceeded". Those placeholders are now
  ignored, a failed lookup is never run twice in one answer, and after five
  failures in a row Ask answers with what it has.
- Ask could fail with "database is locked" when Brief was indexing or
  importing at the same moment, most of all right after an update.
- Apple Mail could stop importing at launch with "database is locked" when
  Brief's other background work wrote at the same moment, leaving the newest
  messages missing until a later check.

## [1.51.0.0] - 2026-10-02

### Added
- Brief gives disk space back by itself. Its database used to keep a
  record of every sync check and never let go of it; on a long-used profile
  that was hundreds of megabytes. Those records are now removed as they stop
  being useful, and space freed by deleting a source's data is returned to
  your disk in the background, a minute after Brief opens, shortly after a
  deletion and once a day. There is nothing to set or run.
- The first time you open Brief after this update it may show "Updating your
  data…" for a few minutes while it tidies its database, once. Brief opens
  by itself when it is done. If your disk is nearly full it skips this and
  tries again at a later launch; if the tidy-up fails it is not tried again
  for a week; quitting while it runs is safe, and the window stays until it
  ends (quit with Cmd+Q).

### Changed
- Today and Ask's record listing are faster: each now reads only the rows it
  shows instead of every record Brief holds (Today in under a millisecond,
  was about 45 ms).
- The People page opens faster on a large profile: deciding whether a
  Contact is a person or a service now stops as soon as the answer is known
  (the first page's counts went from about one second to 70 ms on a profile
  with 300,000 participant rows).
- A Google Drive check no longer delays checks of Messages, Mail, Notes,
  Calendar and Contacts on this Mac; it waits with the other Google sources.
- When a sync check fails, Brief's log now says what kind of failure it was
  and where in Brief it happened, never the message's text, so a problem can
  be reported without sharing your data. The log also carries each
  background worker's own output, which it used to lose.
- Reads that take over 100 ms (a Content or People page, an Ask tool) are
  noted in the log by name and duration.

### Fixed
- Deleting one Google account's Gmail or Google Calendar data now says that
  its Google Drive file details stay too.
- The "Updating your data…" window uses Brief's own type and colours, and
  follows your light or dark appearance.

### Removed
- Two unused dependencies. `npm test` now refuses to run on a stale
  install and says to run `npm ci`.

## [1.50.0.0] - 2026-10-01

### Added
- Inbox rows lead with the person: their photo or initials, then their name,
  with the record beneath and the source shown small. Mail shows its sender
  (or who you wrote to), a chat its other person or group, and an event its
  organizer. Hovering a face shows who they are and opens their Contact.
- Inbox opens on All sources: mail and messages from every connected Gmail,
  Apple Mail, Messages and WhatsApp account in one list, newest first. Pick a
  single source or account from the Source menu as before.
- Inbox shows what you have not read in bold. Mail follows Gmail's and
  Mail's own unread state; a chat message you received in the last week is
  unread until you open it. Opening a message marks it read in Brief, and
  Mark as unread (or U) sets it back. Brief never changes Gmail or Mail.
- Inbox says how current it is in the top bar, beside Search: "Checked 4m
  ago" for the oldest check among its sources, or what needs you
  ("Reconnect needed"). Hover or click it to see each account's last check,
  what is still waiting, how many items are stored and a link to Settings.
  The list starts higher, since those lines no longer sit above it.

### Changed
- Text is larger and more consistent across Brief. There are four sizes, and
  nothing is smaller than 10pt. Everything you read is in one plain font,
  and names and titles keep the serif.
- Settings is organised the way you hold accounts: Apple, Google, WhatsApp
  and Obsidian, then each account, then each app. A Google account's Gmail,
  Calendar, Contacts and Drive sit together under its address. Each section
  has its own address (`/settings/google`), and on a narrow window Settings
  opens as a list. Each app row shows when it was last checked, and the
  actions for an app that is already on are in its More menu.
- Content, Inbox and Search show records the same way: two lines and one
  date style. Mail rows name who sent each message. Search excerpts read as
  prose, without Markdown marks or a repeated title.
- Tabs, view switches and buttons each look the same everywhere. A button you
  cannot use yet is outlined, not greyed.
- Features Brief does not have yet are named once per page in a single "Not
  in Brief yet" line. The placeholder columns, panels and buttons for them
  are gone.

### Security
- A mail row names its sender only by a Contact your cards or merges
  confirm. Anyone else shows by address, so a stranger who types a name you
  know cannot pass as that person in the list.
- In Inbox, someone you message one to one who is not on your contact cards
  shows by their number, so a name they set in WhatsApp cannot pass as
  someone you know.

## [1.49.0.0] - 2026-10-01

### Security
- A Contact's name now replaces an address only when one of your contact
  cards names that Contact. A card with no name, or a merge of Contacts no
  card names, no longer lets a name a sender wrote hide their address.
- A contact card stops vouching for an address as soon as a newer version of
  the card drops it, or while its account's data is being deleted, instead
  of only after Brief re-reads your Contacts.

## [1.48.0.0] - 2026-10-01

### Changed
- Content and Inbox show people by their Contact instead of a raw address,
  phone number or handle. In a message, email or event, each sender,
  recipient and attendee you have as a Contact reads as their name and opens
  their Contact page; the address they used shows on hover. Reactions and
  WhatsApp replies name people the same way.
- One-to-one Messages and WhatsApp chats are titled by the other person's
  Contact in both the list and the reader, and an unnamed group is named by
  the first names of up to three members.
- You read as "Me" in these views. Your own address or handle shows only on
  hover, including the handle a Messages chat used.
- Open lists and readers update when you merge or split Contacts.

### Security
- A Contact's name replaces an address only when one of your contact cards
  holds that address, or your own merge joined it. A sender who writes a name
  you know keeps their real address in view, so they cannot pass as that
  person.

## [1.47.0.0] - 2026-10-01

### Added
- The full Search page has tabs for Mail, Messages, Calendar, Notes and Drive,
  shown for the sources you have connected. Each tab searches only those
  sources, so it finds matches that were crowded out of All, and shows how many
  items contain your words. The tab stays in the address, so Back returns to it.
- People who match a search show as cards on the Search page and as chips in
  the search bar, each with what matched, or how many items you share and when
  you last talked. When more than three match, a "+N" chip opens the full page.

### Changed
- While a tab's results load, the previous results are dimmed until the new
  ones arrive.

## [1.46.0.0] - 2026-09-30

### Changed
- Today and Ask are hidden from the sidebar, along with the Topics placeholder.
  Today still opens from the Brief brand. Ask remains available from Search and
  saved chats.
- The full Search page uses the same search field appearance as the top bar.
- Content details show receivers as comma-separated lists. Long lists show two
  lines with a Show more control, and the sticky title meets the top search bar
  without a gap. The Inbox reader keeps its own toolbar above the title.

## [1.45.0.0] - 2026-09-30

### Added
- Search results read in two lines: what the item says, then where it lives.
  Messages show who sent them and which chat, group or direct message they
  came from, email shows its mailbox, and events show their calendar.
- Press Enter in the search bar to see all results, or ⌘↵ to ask Brief about
  what you typed.
- The full Search page has a Search / Ask switch. Choosing Ask sends what you
  searched for as a question and opens the answer; switching back shows your
  results, and switching again returns to the same conversation.

### Changed
- Google Drive matches found inside files now appear among the other results
  instead of in their own section, with a line noting they come from Google.
- Ask conversations work like a chat: the question box stays at the bottom,
  Enter sends a follow-up (Shift+Enter for a new line), and the conversation
  follows the answer as it arrives.

### Removed
- The "Reply draft" placeholder under Ask answers. Ask can still write reply
  text in an answer when you ask it to.

## [1.44.0.0] - 2026-09-30

### Fixed
- Google contacts saved without a name no longer merge into one giant
  Contact. Every nameless card, and anyone sharing an address with one, had
  been gathered into a single Contact titled "(unnamed card)". Searching for
  one of those people showed that Contact instead of the person, and Ask
  answered with hundreds of unrelated cards. Upgrading splits the merged
  Contact back into its people on the next Contacts pass.
- Opening a Contact's page no longer times out when the Contact has many
  addresses or cards. Its details load in milliseconds instead of taking over
  30 seconds, and Ask's look-ups for a Contact no longer freeze Brief.

### Changed
- A Contact with no name reads as its email address or phone number instead
  of "(unnamed card)".
- Links to a Contact that was only part of the giant merged Contact now read
  as not found, instead of opening the wrong person.

## [1.43.0.1] - 2026-09-30

### Fixed
- "Show more" on a long message now finishes loading the whole message
  instead of staying on "Loading the rest…".
- Each message on a Contact's page expands and collapses on its own, and
  stays expanded while you scroll.

## [1.43.0.0] - 2026-09-30

### Added
- Google Drive files from connected accounts appear in Content, local metadata
  Search and Ask. Files stay in Google Drive; Brief stores only file metadata.
- Search checks Google Drive online after typing pauses, including text matches
  inside files from the search bar or full Search page. These are labelled
  online results without excerpts. Opening a
  Drive detail may show a temporary first slide, first tab or thumbnail; the
  original opens in Google Drive in the browser.
- Manage multiple Drive accounts through the same Settings screen as the other
  Google sources. Shared files and shared drives are included.

### Changed
- Drive searches limit Google requests and show when online coverage is
  partial. File metadata is still available locally when Google is offline.

### Fixed
- Files removed or made inaccessible in Drive stop appearing in Brief after
  the next import. An expired Drive page resumes from a fresh cursor.
- Deleting retained Gmail data preserves the shared Google credential while
  Drive is still connected on that account.

## [1.42.0.1] - 2026-09-30

### Fixed
- Your own messages on a Contact's page are readable again: their text is
  white on the dark bubble instead of black on black.
- "Show more" on a long message or email now shows the whole message in
  place, instead of saying the rest is in the record.

## [1.42.0.0] - 2026-09-30

### Changed
- A Contact's page now reads as one conversation across every source.
  Messages, email and meetings with that person are in time order with the
  newest at the bottom, grouped by day: what they sent on the left, what you
  sent on the right, and group-chat messages from others shown with their
  name. Long messages and emails are shortened with "Show more", and photos
  appear as small previews in the message. Chips above the conversation show
  one source at a time, "Load older" brings earlier messages in above, and
  Back from a message returns you to it.
- A message box sits at the bottom of a Contact's page with "Reply via" to
  choose Messages, WhatsApp, Gmail or Apple Mail. Sending from Brief isn't
  available yet: the box explains that and keeps your draft while Brief is
  open.
- For Apple Mail, the message box shows your own address as From, read
  (never changed) from the Mac's Internet Accounts, including iCloud Mail
  addresses on your own domain.
- That Apple Mail address now counts as you everywhere, as your Google
  addresses do: it is no longer listed as a Contact, and mail you sent from it
  appears on your side of a conversation. Its domain is not treated as a work
  domain.
- The right side of a Contact's page now shows only Your Brief and the
  identity corrections. The Message button, the unused filters and the
  unavailable sections are gone.

## [1.41.0.0] - 2026-09-29

### Changed
- `npm run test:e2e` finishes in about 3 minutes instead of about 7.5,
  because it now runs three spec files at once. The checks that read real
  accounts or share an outside service (`qa-real-*`, `manuscript-*`,
  `sqlite-consumer-real-*`) still run one at a time. To debug a failure,
  run `npm run test:e2e -- --workers=1`, which runs every spec one at a time
  as before.

### Fixed
- Two e2e checks of hover styling no longer fail when another Brief window
  opens over the test window.
- An e2e check that drives Brief-Dev.app's main process now refuses to run in
  a different Brief instance if two launches ever end up with the same debug
  port, instead of silently checking the wrong app.

## [1.40.0.1] - 2026-09-29

### Fixed
- Fresh worktrees install successfully with `npm ci` after aligning the locked
  `semver` version with Sharp's dependency requirement.

## [1.40.0.0] - 2026-09-29

### Added
- Open a Gmail, Apple Mail, Messages or WhatsApp record in Content or Inbox
  to preview HEIC/HEIF photos, TIFF pages and
  safe static SVG attachments, play local audio and view more video formats.
  Conversion runs only for the selected attachment or page; originals remain
  available through Reveal in Finder.
- PDFs open on request in a separate local window with PDF.js page, zoom,
  search and password controls. Loading errors use a native dialog.
- Local previews have bounded storage and conversion limits. Leaving a detail
  stops unneeded work and playback; WhatsApp’s recent automatic downloads
  and older-message download behavior are unchanged.

### Fixed
- Returning to an attachment gets a fresh preview; unavailable local copies
  no longer offer a preview that cannot load.
- Adjusting audio controls keeps the recording selected instead of switching
  gallery attachments.

## [1.39.0.0] - 2026-09-28

### Added
- Obsidian vaults are a source. In Settings, choose "Add Obsidian vault",
  pick the vault's folder and say whether it holds work, personal or mixed
  notes (you can change that later). Brief reads the notes straight from the
  folder, never changes a file, and does not need Obsidian to be open.
  Changes in the vault show up within about a minute. Several vaults can be
  connected side by side, and each can be disconnected, keeping or deleting
  Brief's copy.
- Notes appear in Content with their properties, tags and links, and in
  Search and Ask. A note's date comes from its date property, a date in its
  file name, or the day it was last changed. Links open the linked note
  inside Brief, and "Open in Obsidian" opens the note in the Obsidian app.
- Images and videos embedded in a note show in its gallery, read from the
  vault without copying them; other embedded files can be revealed in Finder.
- Moving or renaming a note keeps it the same note. A deleted note, or one you
  excluded in Obsidian, leaves Search and Ask but stays readable in Content,
  marked. Obsidian's Excluded files setting is matched exactly as Obsidian
  matches it. Comments (`%%…%%`) never reach Search or Ask.

### Changed
- Apple Notes edits now show up within about a minute instead of five.

## [1.38.0.0] - 2026-09-28

### Added
- Content and Inbox can display downloaded images and play local videos from
  Gmail, Apple Mail, Messages and WhatsApp when you open a record. The bundled
  viewer provides zoom and fullscreen without autoplay or remote image loads.
  Unsupported originals remain available through Reveal in Finder.
- WhatsApp keeps downloading recent media automatically; opening older
  messages still requests their media through the existing download flow.

## [1.37.0.0] - 2026-09-28

### Changed
- Content, Inbox, saved Ask sources and Ask answers now share Markdown
  formatting, including tables, quotes, code and read-only task lists. Ask
  formats answers as they stream while preserving numbered source citations.
- Ask's Sources rail shows readable previews without Markdown delimiters.

## [1.36.0.0] - 2026-09-28

### Changed
- Ask no longer spends its first step looking up today's date and your
  accounts: each question is sent with that context, so answers start on the
  question itself. Follow-ups and regenerated answers reuse the context their
  question was asked with.
- Ask stops searching sooner when the records do not hold the answer, says
  what it checked, and looks at recent dates when you ask about recent or
  latest messages, reaching further back when nothing recent turns up.
- Ask works out "today", "tomorrow" and "last week" in your own time zone and
  says which dates it used. Near midnight it could look at the wrong day.
- LLM API answers are much faster by default: the default model is now
  GPT-6 Sol with effort none, which answered a real set of questions in about
  11 seconds instead of about 70, with better-graded answers. A model you
  picked yourself is kept.

### Added
- Settings → AI: an Effort control for the LLM API model, listing the
  reasoning levels the gateway offers for that model. Some models, such as
  gpt-6-luna, only work with tools when their effort is set to none.

### Fixed
- An LLM API answer no longer fails when the gateway's per-minute request
  limit is hit partway through: Brief waits the few seconds it asks for and
  continues.

## [1.35.0.0] - 2026-09-27

### Fixed
- Find matching records within the source, date, Contact and attachment kind
  you ask for, even when other records rank more highly in a global search.
- Ask shows what each tool returned, including Contacts, an empty listing
  while indexing, and errors. Open a tool step to inspect its saved result.
- Photo searches and lists use source-reported attachment kinds, so stickers
  and videos no longer count as photos. Next-page cursors keep the original
  filters, and saved source copies keep attachment facts after Disconnect.
  Brief does not read or describe image contents.
- Saved Ask evidence keeps text and attachment facts consistent when records
  change or are deleted during a search. WhatsApp attachments already downloaded
  remain available after their provider download link expires.

## [1.34.0.0] - 2026-09-27

### Fixed
- All-day events now stay on their own day, whatever time zone your Mac is
  in. Birthdays, holidays and other all-day events from Apple Calendar were
  missing from Today on the day they happen; they now appear there. Search
  results, a person's history, saved Ask sources and Ask's answers show an
  all-day event's date without a time, instead of the evening before.
- A person's last interaction on People, their page and in Ask counts an
  all-day event from its own day, and shows its date without a time.
- Asking about a date range finds all-day events by the day they start.
- Google Calendar all-day events no longer depend on the calendar's own time
  zone.
- Opening this version updates your Brief data once, fixing the all-day
  events already stored; older versions of Brief can no longer open it
  afterwards. A stored event with an impossible date is left as it was
  instead of stopping Brief from opening.

## [1.33.0.0] - 2026-09-27

### Changed
- Attachments appear in Finder with recognizable names and file extensions,
  directly in each account folder. Duplicate names add the message's timestamp
  to the minute, with a short attachment ID only when needed to distinguish
  another file. Existing copies receive readable names the first time you
  reveal them, including copies kept after disconnecting.
- Generic iMessage image attachments receive PNG, JPEG or ICO extensions when
  their local file headers identify the format. Their bytes stay unchanged.

## [1.32.0.0] - 2026-09-27

### Changed
- Inbox, Content, People and a person's page no longer freeze Brief while
  they load. Their reads now run in a separate background process, so the
  window keeps responding. Content's counts of stored and incomplete Gmail
  messages come back in milliseconds instead of seconds on a large mailbox,
  and moving between pages of People is near-instant.
- Opening this version updates your Brief data once. On a large profile this
  can take several seconds before the window appears (14 seconds on a 3 GB
  profile); older versions of Brief can no longer open it afterwards.
- People's counts stay right as imports arrive, and a page never mixes
  people from before and after a split or merge.

## [1.31.0.0] - 2026-09-27

### Changed
- Inbox, Content, People, a Contact's history and the Apple and Google card
  lists now show 50 items at a time, with Previous and Next buttons and where
  you are ("Page 4 of 69 · 151–200 of 3,424"). Scrolling to the bottom no
  longer loads more, so a long list stays quick however far you go.
- Opening an item and coming back returns you to the same page with that item
  selected. Opening a list from the sidebar starts on page 1.
- When new mail, messages or contacts arrive while you are on a later page,
  the page stays put and offers Refresh; page 1 still updates on its own.
  People goes back to page 1 only after you split or merge a Contact.
- If a page can't be read, the list says so and offers Retry instead of
  claiming there is nothing stored.

## [1.30.0.0] - 2026-09-27

### Fixed
- Settings loads preferences while source status is pending. Database counts
  run in the retrieval worker, WhatsApp history uses a focused read, and status
  refreshes and progress polling cannot overlap. Failed reads show unavailable
  or stale status and recover without terminating Search's worker.

- WhatsApp messages deleted by the sender or user stay out of Search and Ask,
  including matches on chat names, person results, listings and known IDs.
  Background indexing removes their old chunks and vectors. Content and Inbox
  keep the deletion marker, and saved answer copies remain unchanged.

## [1.29.0.0] - 2026-09-26

### Changed
- Search finds a person however you type them: part of their name (in any
  order, accents ignored), the start of an email address, or a phone number
  in any format, from four digits. Each matching person appears once in
  Contacts, with a note of what matched when it wasn't their name.
- Contact cards no longer appear as separate results in Search. A card that
  matches brings up its person in Contacts instead. A card imported moments
  ago still shows on its own until its person is ready, and one whose person
  doesn't fit in the Contacts list stays in the results, so a match never
  disappears.
- When what you type names one to three people, their recent messages, mail
  and events join the results, marked "with <name>", even when those records
  never mention the name. Typing an automated sender's full address (say,
  your bank's alerts address) brings back its mail too; typing only its name
  lists it without flooding the results.
- Splitting or merging a Contact changes what Search shows on the next
  search, with no re-indexing.
- An email address, order number or other reference typed as written (for
  example `ana@work.com` or `INV-2041`) now finds the records that mention
  it, in Search and in Ask.
- When Ask searches your records for a person, by name, email or phone
  number, it now also gets that person's other messages and mail, sees each
  person once instead of their separate contact cards, and says which
  results came through which person. When Ask narrows a search to some
  sources or dates, the person's records in that range are found even when
  they have many newer ones elsewhere.

### Fixed
- Ask could not list the messages of someone without a contact card, or of
  an address merged into a Contact, even though the Contact's page showed
  them. It now lists the same records the Contact's page does, and a Contact
  id from earlier in a conversation still works after a merge.
- Today showed an attendee with no contact card as "unmatched" even when
  Brief knew them. It now links to their Contact.
- Your Brief profile moves to a new format. Once this version has opened it,
  older versions of Brief refuse to open it.

## [1.28.0.0] - 2026-09-26

### Added
- WhatsApp is now a source. In Settings → Connectors, choose "Add WhatsApp
  account" and scan the code with WhatsApp on your phone (Settings → Linked
  devices → Link a device). Brief imports your direct and group chats from the
  window you pick (3 to 24 months), downloads photos, voice notes and other
  media, and asks your phone for older history while it is online. You can
  link more than one number.
- Brief links through wacli, an unofficial WhatsApp Web client that is not
  affiliated with WhatsApp or Meta. Linking a device is subject to WhatsApp's
  terms, and WhatsApp could flag an account that uses an unofficial client.
  Brief never sends a message, a reaction or a read receipt, and it keeps your
  "online" status quiet.
- WhatsApp messages appear in Content, Inbox, Search, Ask and People. A
  person's WhatsApp number joins the same Contact as their iMessage number or
  address-book card.
- Photos, videos, voice notes and documents from the last 3 months download
  as the messages import. Older media is listed with its message and
  downloads when you open that message, from Content, Inbox or a search
  result.
- WhatsApp's servers only keep media for about four weeks. When you open a
  message whose media has expired there, Brief asks your phone to send it
  again (your phone must be online and still have the file). Nothing asks
  your phone for media you don't open.
- A message deleted in WhatsApp stays listed as deleted, with who deleted it
  and when, but Brief removes its text and media.
- Disconnect removes Brief from your phone's Linked devices and deletes the
  WhatsApp helper's data on this Mac, whether or not you keep the imported
  messages. If WhatsApp itself removes Brief (for example after two weeks
  without Brief running), the account shows "Link again" and keeps its
  messages.

### Changed
- Your Brief profile moves to a new format for WhatsApp. Once this version has
  opened it, older versions of Brief refuse to open it.

## [1.27.0.0] - 2026-09-26

### Added
- Ask can now answer through LLM API (llmapi.ai), a service that gives you
  models such as Gemini, GPT and Claude behind one key. Put your key in `.env`
  as `LLMAPI_API_KEY`, then choose "LLM API (llmapi.ai gateway)" in Settings →
  AI. Brief uses Gemini 3.8 Flash unless you pick another model from the list
  Settings shows.
- When LLM API is selected, your records, personal ones included, are sent
  to llmapi.ai as the model reads them, and llmapi.ai passes them on to the
  company that runs the model you picked. Settings says so next to the choice.

### Changed
- If the cloud service you chose for Ask has no key set, the answer now says
  "no API key" (it used to say "no Anthropic key") and runs on this Mac, as
  before. A missing LLM API key never sends your question to Anthropic, and
  the other way round.

## [1.26.0.0] - 2026-09-25

### Added
- Brief can now import from several Google accounts at once, for example a
  personal and a work account. Each Google row in Settings has an "Add Google
  account" button that opens Google's account chooser, so you can pick an
  account other than the one your browser is signed in to.
- Each Google row lists every Google account under it, with its own state,
  message count and actions: Reimport, Cancel, add the missing Gmail, Google
  Calendar or Google Contacts access for that account, Disconnect, and delete
  kept data. Each Gmail account keeps the history window you chose when you
  connected it.

### Changed
- Signing in to another Google account no longer stops the one you already
  had. Disconnecting a Google account now stops only that account's Gmail,
  Google Calendar and Google Contacts, and signs out only that account. If
  Google revokes one account's access, only that account asks you to
  reconnect.
- Your own Google addresses are no longer listed as Contacts. Mail between
  two of your own accounts is treated as having no one else on it, and your
  work account's domain counts as a work domain for all your mail. Messages
  already imported keep their old label until Google sends them again.
- Your existing Google sign-in carries over when you upgrade, without signing
  in again.

### Upgrade note
- This version updates the database (schema 040). Earlier versions of Brief
  cannot open the profile afterwards.

## [1.25.0.0] - 2026-09-25

### Added
- Ask can answer on this Mac with Ternary Bonsai 2 27B, served by a
  `llama-server` you run from PrismML's llama.cpp build. docs/BUILD.md has the
  download and the command. Settings shows whether the server is ready, still
  loading its model, or not running. Brief only ever talks to it on a loopback
  address and never starts it for you.
- `scripts/bench-ask-local.ts` compares a local model on llama-server with
  Claude through Ask's own tools. It runs on a synthetic corpus, or on a copy of
  a profile with an optional blind judge.
- A shared sidebar and top bar bring Today, Inbox, Content, Contacts, source
  cards, Search, Ask, saved Chats and Settings into one layout. Compact
  navigation uses an accessible drawer; local Search still opens with Cmd-K.
- Inbox browses imported Content for one clearly selected source and optional
  account. Its Standard list uses cursor paging and an embedded reader with
  existing source-specific body and attachment actions. Source coverage,
  partial imports, denied access, retained data and pending deletion remain
  visible. Opening a row does not change a provider record.
- Today and Contact detail use the new page layouts around their existing
  calendar and consolidated-person data. Contact history and correction
  controls remain available. A question suggestion fills an Ask draft; only
  explicit submission starts an answer.
- Ask has topic and files presentations over the same saved chats, tool
  activity and answer controls. A Sources rail pages the actual frozen copies
  on the displayed chat branch and links back to the chosen view. Switching
  presentations changes layout, not retrieval scope or backend routing.

### Removed
- Ask no longer runs on Ollama, and the prompt-based tool mode for models
  without native tool calling is gone. Ollama is still used for search
  embeddings.
- Ask's long-term memory is parked. Brief no longer builds memory in the
  background, so nothing is sent to a model except the Ask questions you send
  yourself. Ask works as before, with its seven archive tools. The first
  launch removes any memory Brief had built on this Mac (schema 039 and the
  profile's `memory` folder). Sources, Contacts, Search and saved chats are
  untouched. Chats that used memory still open and can continue. The design
  and findings are in `docs/history/hindsight-memory-2026-09/`.

### Changed
- The local Ask choice, and the fallback when Claude has no API key, is now
  Bonsai instead of Ollama's `qwen2.5:14b`. A saved Ollama choice switches to
  Bonsai with its default model, and the saved Ollama model name is dropped
  (preferences version 15). Local answers are slow: a median of about six
  minutes on an M1 Pro, measured against 18 seconds on Claude.
- Renderer styling uses locally bundled Newsreader and Lato, scoped design
  tokens, and accessible owned controls. Content and Inbox share source-list
  state; full-page and embedded Content readers share live detail behavior.
- The five Manuscript presentations now share the editorial shell, rule-based
  page hierarchy, dense lists, supporting rails and compact/dark layouts seen
  in the supplied design. Inbox opens a split reader; Today shows factual
  calendar coverage and session planning; People shows real consolidated
  Contacts and ledger; Person + Topic presents saved Ask answers and frozen
  source copies. Keyboard navigation and native 200% zoom remain supported.
- Light is the default appearance. Settings can persist Light, Dark or System,
  and its content scrolls independently of the shared navigation.

### Notes
- Prioritized/unified Inbox triage, read/archive/flag controls, week and task
  planning, capacity, favorites, obligations, automatic summaries, Topic/Group
  entities and message actions are labeled unavailable. The files presentation
  does not extract or search attachment contents, rank file candidates or
  identify versions. There are no new connectors, provider writes, source
  scopes, IPC methods or database migrations.
- The complete reference export was pinned and all five in-scope pages were
  compared with the interactive prototype and a real-data app snapshot.
  Differences caused by unavailable product capabilities and actual record
  content are recorded in the P7 evidence. Person + Files visual acceptance
  remains deferred; the files view does not gain extraction or ranking.

## [1.24.0.0] - 2026-09-23

### Fixed
- Google Disconnect now records all three sources together, so an interrupted
  request cannot leave only part of the connection disabled.
- A failed Disconnect can be retried after restarting, including when keeping
  imported data. Settings preserves that choice and offers the correct Retry.
- Local cleanup failure no longer prevents unrelated sources from starting.
  Reconnecting waits for conflicting cleanup to finish so an old retry cannot
  remove a new Google sign-in.

## [1.23.0.0] - 2026-09-23

### Removed
- **Briefs are retired.** Contact pages and Today no longer show a Brief, and
  the Brief worker, its model tiers and its Settings entry are gone.
- **Topics and Groups are gone.** Nothing had written either since the source
  cutover, so both pages were always empty; their pages and sidebar entries are
  removed.
- **The legacy storage is removed.** The old Content store, its retirement
  machinery and the tables only it used are dropped (migration 035). Every
  imported record, account, checkpoint, private file copy, saved chat and
  Contact decision is kept.

### Fixed
- Settings is told at once when a Google sign-in lacks the Gmail, Calendar or
  Contacts permission, so "Add Gmail" appears without reopening Settings.
- An account whose Disconnect is under way is hidden from Content and the
  source cards, as it already was from Search and Ask.
- A file copy that failed, was retried, was cancelled or went missing no longer
  shows "N bytes stored" for Gmail and Apple Mail attachments.
- Quitting waits for the search worker to stop before the database closes.
- The main process no longer scans every imported record twice per sync; the
  worker reports which accounts a run changed.
- Deleted Google Contacts cards can no longer come back through enumeration.
- Apple Calendar's Connect reasons are all recognised by its test, which failed
  on Macs whose Calendar access produced a less common (but correct) reason.

### Changed
- **The app is safer to change.** The main process is split into one module
  per source behind a single typed, validated IPC contract; shared mechanics
  (file jobs, repositories, status text, driver loops, Disconnect) have one
  implementation each. Behavior is otherwise unchanged.
- **One Disconnect for every source.** Keep or Delete runs the same journaled
  steps for all eight sources; a step that fails reports that cleanup is still
  pending and Brief finishes it at the next launch.

### Notes
- **Schema 036.** Migration 035 drops the legacy tables; it refuses to run on a
  profile whose legacy cleanup never completed, leaving it unchanged. Migration
  036 gives the search index's coverage check its own cursor.
- **Older builds must not open this profile.** There is no down migration.
  This build refuses a profile newer than itself before writing anything, but
  builds from v1.22 and earlier cannot detect a newer profile: do not run them
  on a profile this version has opened.

## [1.22.0.0] - 2026-09-22

### Changed
- **A Contact is a person, not a card.** Brief now gathers the addresses, phone
  numbers, handles and contact cards it has imported into one Contact per
  person. Everyone who writes to you is a Contact, whether or not you have a
  card for them, titled by their address until a source supplies a name.
- **Every Contact explains itself.** Each identity on a Contact says why it is
  there — on this card, shares this phone number, carries the same name, or you
  merged it in — and any of them can be pulled back out with "Not the same
  person". You can also merge two Contacts by hand. Your decisions outrank the
  automatic rules and survive a reimport, a relaunch and a rebuild.
- **A shared phone number now merges two cards.** Brief used to keep two
  Address Book cards apart even when they shared a home phone. It merges them
  and tells you the number that did it; if that is your family's landline,
  one click separates them for good.
- **People and services are separated.** A Contact is guessed to be a person or
  an automated sender, correctable by you, and `/contacts` filters All / People
  / Services and shows people by default.
- Ask's `find_people` and `get_contact` cover Contacts with no card, and report
  each Contact's kind and the sources it appears in.

### Notes
- Migration 033 adds the consolidation tables and rebuilds the card table so
  cards can share a person. There is no down migration: an older build must not
  open a profile at 033.
- Nothing about this leaves the device: no model is called and no network
  request is made.
## [1.21.0.0] - 2026-09-22

### Changed
- **Less junk reaches the model, and answers cost less.** Marketing mail is
  mostly per-recipient tracking links: on the reference profile 70% of all
  indexed text sat inside URLs nobody will ever click. Those links now keep
  their words and their site name and lose their tracking address, so search
  snippets show text instead of link soup and Ask spends its budget on content.

### Privacy
- **Link wrappers no longer leak who you are.** Corporate mail security rewrites
  every link and stamps the recipient's address and tenant identifiers into it.
  Brief now unwraps those links back to their real destination before anything
  is indexed or sent, so that identifying information stops travelling to a
  cloud Ask backend. Nothing is ever fetched to do this, and your stored mail
  keeps its original links.

### Notes
- The first launch after this update rebuilds the search index in the
  background (migration 034). Search keeps answering while it runs and says
  when it is still catching up; nothing imported is changed or lost.

## [1.20.0.0] - 2026-09-22

### Changed
- **Ask looks things up itself.** Ask a question and the model you chose in
  Settings searches your mail, messages, notes, calendar and contacts with
  Brief's read-only tools, reads what it needs, and answers with numbered
  citations. You can open any tool step to see what it searched for and what
  it read, and open a citation to see exactly what the model was given. There
  is no source review step any more.
- **Choose the model for Ask in Settings:** Claude (the default) or Ollama on
  this Mac, each with its own model. Settings shows whether an Ollama model
  uses tools natively or through prompts; models without native tool support
  still work.
- **Switch between regenerated answers** with the ‹ › buttons under an answer.
- **Ask is always on.** There is no longer an Ask switch in Settings; Ask and
  your chats are always in the sidebar.

### Removed
- **Chats from before this version are deleted** when Brief upgrades, with the
  sources they saved. Chats you start with the new Ask are kept. Keep a copy of
  `brief.db` before upgrading if you want the old ones.
- The source review screen, the maximum-sources setting, and question filters
  (the local model that turned "from Anna last week" into chips). The model
  now narrows by people, sources and dates itself.

### Privacy
- **With Claude selected, Ask can now send personal records to Anthropic**,
  even when `BRIEF_LLM_PERSONAL_LOCAL=1` is set: Ask sends what its tools read
  to the model you chose. Choose Ollama to keep Ask on this Mac. Briefs are
  unchanged.

### Upgrade note
- Migration 031 adds tables and columns; migration 032 deletes chats from the
  old review flow and drops the columns only they used. Keep a copy of
  `brief.db` before upgrading: older builds cannot open the profile afterwards,
  and the old chats cannot be recovered without it.

## [1.19.0.0] - 2026-09-22

### Changed
- **Search is back to basics.** One simple engine, ported from
  sqlite-rag-mcp, matches keywords (any word, as a prefix) and, when the
  Nomic search model is on, meaning, and merges the two. Without the model it
  searches keywords only and says so. There are no filters in Search any more.
- **Ask is off by default.** Turn it on in Settings. While it is off, Ask and
  Chats leave the sidebar; saved chats are kept and come back when you turn it
  on. Ask now offers the engine's best matches, up to your maximum (1 to 50,
  default 8), narrowed by source and date filters only.

### Removed
- Local reranking of Ask's sources, the minimum-relevance setting, the "why it
  matched" line, people filters ("from Anna"), and the Qwen3-Embedding 8B
  option (a saved Qwen choice is turned off; Nomic stays available).

### Upgrade note
- Migration 030 rebuilds only the search index. Keep a copy of `brief.db`
  before upgrading: older builds cannot open the profile afterwards.

## [1.18.0.0] - 2026-09-22

### Added
- **Ask picks sources by relevance.** Instead of a fixed 8, Ask offers every
  source that is an exact email or phone match, holds every word of your
  question, or is close enough in meaning, up to 100. Settings → AI has the
  maximum (1 to 100) and, once a search model is on, a minimum relevance for
  that model (Nomic's default is 0.55; each model keeps its own).
- **Each review card says why it matched**, for example "Subject: budget, Q3 ·
  every word" or "Similar in meaning (0.71) · body", plus the filters it met.
- **The local model can rank Ask's sources before you review them.** It reads
  each source's title and matching excerpt, reorders them and gives a short
  reason; sources it finds unrelated move down and are unchecked, but stay
  visible so you can check them again. The review appears at once, shows how
  long ranking has taken, and has a **Review without reranking** button; Send
  never waits for it. On by default when the local model is installed; turn it
  off, pick a model or edit its instructions in Settings → AI.
- The review screen has **Select all**, **Deselect all** and a count of what
  Send will carry.

### Changed
- **Search uses meaning as well as keywords when a search model is on.** There
  is no mode to choose any more: Search matches keywords and meaning together,
  and keywords alone when no model is enabled or the model takes more than
  1.5 seconds, and the page says which it used.
- Ask finds sources with one search instead of several, so a source holding
  some of your words still counts, ranked below those holding all of them.
- Meaning-based matching can answer faster on large profiles: it uses a
  nearest-neighbor index, built from the vectors already stored, with the
  same results as before. Nothing is re-embedded.

### Privacy
- More of your sources can reach the Ask model per question: up to the
  maximum in Settings (100 by default), where it was 8. Only the sources you
  keep checked on the review screen are sent, as before, and routing is
  unchanged.
- Local reranking sends each candidate's title and a short excerpt to the
  model on this Mac only, before you review; it never uses a cloud model.

## [1.17.0.0] - 2026-09-21

### Added
- While the local model reads names and dates in a question, Search and Ask
  show how many seconds it has been going, with a **Search without filters**
  button (in Ask, **Find sources without filters**). Click it to stop
  waiting: Search keeps the results it already shows, and Ask finds sources
  for your question as typed. The cursor goes back to where you were typing.

### Changed
- Question filters now give the local model 30 seconds to read a question,
  instead of giving up after 10.
- The first question after the local model was unloaded is much faster. Brief
  now has the model read its instructions ahead of time, not just load: when
  you open Search or Ask, and again before a question if the model has been
  idle. On a test Mac the first question's filters went from about 35
  seconds, past the limit, to about 11. Leaving Ask open for a while no longer
  makes the next question run out of time.
- In Ask, the button says "Finding sources…" while it works (it said
  "Sending…").

### Fixed
- Question filters now use the same local model as Ask (qwen2.5:14b) unless
  you choose a different one. Saving any Question filters setting used to
  store that day's default model by name, so Macs set up earlier kept using
  llama3.1:8b for filters, and Ollama kept swapping two models in and out.
  Brief now moves those Macs to the current default on the next launch. An
  empty model field in Settings means "use the default". If you had chosen
  llama3.1:8b on purpose, pick it again in Settings.
- In Ask, a Find sources started before reloading the window could finish
  after a newer one and make Send wrongly say your sources had changed. Only
  the newest one counts now.

### Privacy
- Nothing new leaves your Mac. Getting the model ready sends only Brief's own
  labeling instructions to Ollama on this Mac, never your question or your
  messages, mail or notes.

## [1.16.0.0] - 2026-09-21

### Added
- Search and Ask now understand who and when in a question, in English and
  Portuguese: "emails from Anna last week", "what did I send Bob yesterday",
  "reuniões com a Carla em março". Brief shows what it understood as filters
  above the results ("From: Anna Silva", "Sep 7 – Sep 13, 2026", "Emails").
  Remove any of them with ×, and results update.
- When a name matches more than one contact, Brief lists them and filters only
  after you pick one or "Any of them". A name that isn't a contact, or a date
  it can't read, is searched as ordinary text, with a short note saying so.
- A question that is only about who and when ("what did Anna send me
  yesterday") now lists those records newest first instead of finding nothing.
- "Emails from Ana and Bob" finds mail from either of them, and "emails I
  sent" or "sent to me" now works for Gmail and Apple Mail too: Brief knows
  your Gmail address, and learns your Apple Mail addresses from your Sent
  mailbox.
- Settings → Question filters: turn the feature on or off, choose the local
  model, and edit the instructions it follows (Reset restores them). If the
  model isn't on your Mac yet, a Download button fetches it; it is never
  downloaded on its own.

### Privacy
- Question filters run only on this Mac through Ollama. The question is the
  only thing sent to the local model; no contact, message or note text is.
  They never use a cloud model, even when Ask answers with Anthropic.

### Changed
- Brief now uses one on-device model, qwen2.5:14b, for both question filters
  and local Ask answers (it was llama3.1:8b). Keeping one model loaded makes
  local answers start faster after a question is read, and it labels English
  and Portuguese questions more accurately. It is a 9 GB download from
  Settings. Local answers are somewhat slower to write than with the smaller
  model. Answers that use Anthropic are unchanged.
- Sender filters now match the same address or phone however each source
  wrote it (capital letters in Apple Mail, national or international phone
  forms).
- After this version, do not open your Brief profile with an older build
  (1.15 or earlier): the search tables gained columns that older builds cannot
  write, and their search index would stop updating.

## [1.15.0.0] - 2026-09-21

### Added
- Connected sources now check for new and edited mail, messages, notes,
  meetings and contacts on their own while Brief is open, without Reconnect or
  Reimport. Each source keeps its own schedule: Gmail and Messages about every
  minute, Apple Mail, Notes and both calendars about every five minutes,
  contacts about every fifteen. Closing Brief pauses checks until the next
  launch, and waking your Mac runs one catch-up.
- Settings and Content show, per account, when it was last checked, whether a
  check is running or waiting to retry and why, and separately how many
  attachment copies and search updates are still pending. Open Content,
  Search, Contacts and Today views refresh when new data arrives; saved Ask
  citations stay fixed to the copies you reviewed.

### Changed
- Large imports and checks work in bounded steps so every source keeps making
  progress, and Brief stays mostly idle between checks.
- An attachment copy that makes no progress for five minutes is stopped and
  marked for Retry. Quitting or cancelling puts an unfinished copy back in the
  queue instead of failing it. Messages and Apple Mail copies still have no
  file-size or total-transfer-time limit.
- A single message body over 32 MB (Gmail or Apple Mail) is left undownloaded
  and skipped instead of holding up the messages behind it; the file itself
  stays available through Reveal in Finder.
- These checks are not instant sync or a background daemon. What each provider
  and macOS expose remains the limit, and a record missing from a check is
  never treated as deleted.

### Fixed
- Removing old pre-upgrade Gmail, Messages, Mail, Notes or Calendar data could
  fail, leaving a source stuck with an error, because it tried to remove people
  Brief shows from your contact cards. Those people are now never touched by
  that cleanup.
- A recurring Apple Calendar event with several attendees could look changed
  after every relaunch because macOS returned its attendees in a different
  order. Events with several attendees are re-checked once after upgrading,
  then stay unchanged until they really change.

## [1.14.0.0] - 2026-09-20

### Added
- Search and Ask find imported mail, messages, notes, meetings and contact cards
  directly from their source records. Search works before embeddings finish;
  Ask reviews exact source revisions and keeps a frozen, inspectable citation
  copy in saved chats.
- Contacts link source cards to matching participants without merging distinct
  cards, and Today reads current Apple and Google Calendar occurrences.
- Account-specific keep and delete controls cover Apple Mail, Notes and
  Contacts, with durable cleanup and a guarded utility for retiring old data.

### Changed
- Ask keeps personal-content routing restrictions across edits and saved chat
  branches, including sources excluded from a later question.
- Search and Ask report keyword, semantic and hybrid coverage and fallbacks.

### Fixed
- Disconnecting one Apple Mail or Notes account resumes imports for enabled
  sibling accounts. Deleting Apple Contacts waits for its derived people to be
  removed, and interrupted cleanup remains pending for restart.
- Search, Today and saved-source views now discard stale results after navigation
  or overlapping requests.

### Removed
- The QMD search and model runtime, its Markdown projections, and legacy search
  consumers have been retired in favor of SQLite source retrieval.

## [1.13.0.0] - 2026-09-20

### Added
- Settings can prepare local source-search embeddings with Nomic v1.5 at 768
  dimensions by default, or Qwen3-Embedding 8B at 4,096 dimensions after manual
  selection. Download and activation require an explicit action.
- The development Debug page can compare keyword, semantic and hybrid results
  from imported sources, with separate indexing coverage and result provenance.

### Fixed
- A temporary Ollama failure during launch preserves completed embeddings so
  indexing can resume when the model is available again.

### Not yet
- The semantic engine starts disabled and does not change global Search, Ask or
  Today. Frozen-corpus relevance and real-source acceptance remain open.

## [1.12.0.0] - 2026-09-20

### Added
- The development Debug page can search imported Gmail, Apple Mail, Messages,
  Notes, both calendars and both contact-card sources. Results open their source
  detail, and the page shows indexing progress with retry and rebuild controls.

### Fixed
- Gmail imports now retry recognized quota errors even when the helper reports
  them as HTTP 403 text instead of a structured reason array. Previously these
  could stop an import with a generic “source-read” error.

### Not yet
- The new keyword index does not feed global Search, Ask, Today or person pages;
  those views will be connected in a later increment.

## [1.11.0.0] - 2026-09-19

### Added
- Google Contacts can import your saved contacts into a separate local Google
  cards view after explicit read-only consent. Cards retain their own Google
  identity and remain separate from Apple cards and people in Search/Ask/Today.
  The shared Google sign-in now covers Gmail, Calendar and Contacts; disconnect
  keeps or deletes local copies from all three, while later deletion of kept
  Google cards alone leaves the other data intact. Your contacts at Google are
  never changed by Brief.
- Your Mac's Calendar now imports into its own local storage when you choose
  Connect or Reimport Calendar in Settings. Each calendar account on the Mac —
  iCloud, a work Exchange account, On My Mac — is listed and connected on its
  own, and each keeps its own meetings. Brief covers the past 2 years and the
  next 12 months, and only ever reads: nothing in Calendar changes.
- Each meeting keeps its time in its own time zone, its calendar, whether it
  repeats and how, who organized it and who was invited with their answers.
  All-day events stay on their dates wherever you travel. Browse it all in the
  Content tab.
- A meeting you delete in Calendar is kept in Brief and labelled "No longer on
  the calendar", with when Brief noticed, instead of vanishing. A meeting marked
  cancelled is kept and labelled too. Imported meetings leave Brief only when you
  delete the imported data.
- Disconnecting a calendar account asks whether to keep or delete what it
  imported, the way Gmail and Messages do, and leaves your other calendar
  accounts importing.

### Changed
- Brief no longer imports Calendar on its own just because macOS granted it
  access. Existing installs keep the meetings they already had and show
  "Reimport Calendar" until you ask for it.

### Not yet
- **Today and meeting Briefs have no calendar data after you reimport.** They read
  the old calendar storage, which is cleared once the new import finishes, and
  they will be reconnected to the new storage in a later release. Calendar
  meetings are also not in Search or Ask yet.
- Going back to an older version of Brief after a reimport means its calendar
  data is gone: the old version cannot read the new storage, and the old copies
  were cleared. Reimporting on the old version brings them back.

## [1.10.0.0] - 2026-09-19

### Added
- Apple Contacts now imports into separate local source-card storage after an explicit Connect or Reimport. The Apple cards view shows imported cards without merging people who share a phone. This import does not yet feed legacy Contacts, Search, Ask or Today. Disconnect removes Brief’s Apple source cards while leaving Contacts.app, older Brief Contacts and saved chats intact.
- Apple Notes now imports into its own local source storage after you choose
  Connect or Reimport. Content shows each account's notes, folders, pin state,
  dates and honest body coverage. Imports resume safely after interruption;
  Disconnect removes Brief's copies without changing Notes. Search and Ask
  integration will follow in a later increment.
- Import Google Calendar through the same Google sign-in as Gmail. Brief reads
  every calendar you can see in that Google account, from the past 2 years to
  the next 12 months, and only ever reads: nothing changes at Google. Each
  meeting keeps its time in its own time zone, its calendar, whether it repeats,
  who organized it, and who was invited with their answers. Browse it in the
  Content tab.
- A meeting cancelled at Google stays in Brief, labelled Cancelled, with when
  Brief learned of it. A meeting that simply disappears from Google is not
  removed. Imported meetings leave Brief only when you delete the imported data.
- Brief checks for calendar changes when it starts and when you connect.

### Changed
- Google's sign-in screen now asks for read-only Calendar access as well as
  read-only Gmail access. You can untick either one. If Gmail is already
  connected, Google Calendar shows "Add Google Calendar", which asks Google again
  for the same account.
- Gmail and Google Calendar share one sign-in, so disconnecting either one stops
  both. The Disconnect dialog names your Google account and both, and one choice
  decides whether their imported data is deleted. You can later delete Google
  Calendar's kept data on its own and keep Gmail's.

### Not yet
- Google Calendar meetings are not in Search, Ask, Today or meeting Briefs yet.
  Those still use Apple Calendar. The same meeting on two calendars, or also
  synced through Apple Calendar, appears once per calendar.
- Google Keep is unavailable for Brief's personal Gmail account target under
  the tested Workspace-only Keep API access. It remains a distinct, unimplemented
  source; no Keep notes were read during the access check.

### Developer
- Added isolated Nextcloud mail comparison tooling and research. Real Gmail raw
  messages matched through its online API, but the tested local datastore lacked
  complete offline mail storage and a fixture cleanup exposed participant loss
  across accounts. Nextcloud has not been adopted by Brief.
- Added a developer check for local SQLite and Nomic search, using isolated test
  data. It records retrieval correctness, model results, speed and storage while
  preserving the existing dev app. Production search still uses QMD.

## [1.9.0.0] - 2026-09-19

### Added
- Import Messages into Brief's own storage. Each message keeps who sent it
  and who it went to, whether you sent or received it, its chat and its
  reactions. Recipients are the chat's members when the message was imported,
  because Messages does not record them per message. Browse them in the Content
  tab, each labeled with its chat.
- Copy Messages attachments into Brief, one at a time, with retry, cancel and
  Reveal in Finder. Brief only reads the originals. An attachment that is no
  longer on this Mac shows as unavailable. There is no text extraction or OCR.

### Changed
- Disconnecting Gmail or Messages now asks whether to delete the imported data.
  Deletion is off unless you turn it on each time, so by default Disconnect only
  stops syncing. You can delete kept data later from Settings. Saved chats keep
  the text already attached to them either way.
- Reimport Messages to switch to the new storage. When the import finishes,
  Brief removes its older copies of your messages. The new Messages data appears
  only in Content for now. Search, Ask, Today and contact pages will use it in
  later updates, and senders show as phone numbers or email addresses until then.
- Messages update when Brief starts and when you Reimport. Brief does not yet
  sync them continuously.
- Each source's Content detail page now shows that source's own details:
  Messages show the chat, From and To, and reactions; Apple Mail shows its
  mailbox and read and flagged state; Gmail shows its labels.

## [1.8.0.0] - 2026-09-19

### Added
- Inspect Apple Mail messages in Content with recipient roles, original headers,
  readable bodies and attachment details. Reimport Apple Mail to activate it.
- Keep private copies of locally available Apple Mail attachments, with Retry,
  Cancel and Reveal in Finder. Download server-only attachments in Mail first.
- See incomplete attachment coverage and messages excluded for missing dates.

### Changed
- Apple Mail imports resume from saved progress and use dedicated source storage.
  New imports appear in Content; Search and Ask integration follows later.
- Reimport preserves its requested window while another import runs. Cancel
  continues to target the active import after switching Content sources.

### Fixed
- Reject attachment filenames that could select another message's local file.
- Keep body preparation outside database write locks and reject stale updates.
- Avoid repeatedly reading large attachments while displaying import progress;
  Reveal still verifies file integrity.

## [1.7.0.0] - 2026-09-18

### Added
- Browse imported items by source in the new Content tab, with readable message
  bodies, recipient roles, labels and import details.
- Download Gmail attachments locally, with retry, cancel and Reveal in Finder.
  There is no application file-size cutoff; extraction and OCR remain deferred.

### Changed
- Reimport Gmail to activate dedicated source storage with resumable imports and
  retained message headers. New Gmail data appears in Content; Search, Ask and
  other legacy Gmail views await later migration work.

### Fixed
- Stop attachment downloads and require reconnection when Google revokes access.
- Avoid a second Contacts import when Connect overlaps startup work.
- Preserve macOS permission attribution in isolated Gmail and Messages checks.

## [1.6.0.0] - 2026-09-18

### Added

- SQLite source foundation for durable account and record identities, atomic import
  progress, complete snapshots, and rebuildable search projections. Source migration
  and the search cutover follow in later increments; existing connectors still use
  their current path.

### Changed

- Background Brief generation is paused until a future spec restores it. Automatic
  job queueing and generation tests are suspended, and Settings explains the pause.
  Saved Briefs, template summaries, and on-demand Ask remain available.

## [1.5.0.0] - 2026-09-16

Ask answers questions from your own messages, mail, notes and meetings. You
type a question, Brief finds the messages it will use and shows them to you,
and nothing is sent to a model until you press Send. The answer streams back
with a chip under each claim linking to the message it came from, and the
whole conversation is saved in a Chats list you can return to, rename or
delete.

### Added

- **Ask, at `/ask`.** Type a question and Brief searches your own data for the
  messages that answer it. You see those sources first, can remove any of
  them, and only then press Send. Each source goes to the model whole, so an
  answer is not built from a fragment.
- **Every claim cites its source.** The answer carries a chip under each
  sentence that used a message; clicking it opens that message. A citation the
  model invents never becomes a link, and the answer says some citations were
  removed.
- **Chats.** Every question and answer is saved under a Chats list in the
  sidebar, newest first, with the time and the number of messages. Rename a
  chat, delete it, or reopen it and keep asking. Editing an earlier question
  keeps the old answer on a branch instead of discarding it.
- **Your saved chats keep their sources.** A chat stores its own copy of every
  message it used, so the conversation still reads correctly after you
  disconnect that account or clear the search index. A marker in the sidebar
  says when a chat's sources are no longer in Brief. Deleting the chat is what
  removes those copies.
- **A model setting per feature.** Settings → AI now has an entry for Ask and
  one for Briefs, each choosing Anthropic or on-device Ollama, with the Ask
  instructions editable and resettable.

### Changed

- **Your content's privacy setting no longer depends on what you are still
  including.** Once a chat has touched personal content, it stays on the
  restrictive setting for the rest of that conversation, because the answers
  already written quote it. Removing a source takes its text out of later
  questions; it does not relax where the conversation may go.
- **`ambiguous` messages reach the cloud model like any other.** They were
  locked to the on-device model, which was 11,031 of 14,340 messages on a real
  profile and made most Briefs useless.
- **Turning on semantic search downloads 334 MB, not 2.1 GB.** Only the
  embedding model is fetched now. A Mac that already downloaded all three
  keeps them.

### Removed

- **The `BRIEF_LLM_TIER` environment variable.** It capped every feature from
  the environment, and the shipped template set it to 0, so every feature
  quietly ran on-device even with an API key set. Which model a feature uses
  is a setting now.

### Fixed

- **A long chat can be deleted.** Past roughly 500 exchanges in one
  conversation, deleting it failed and left it, and its saved copies of your
  messages, in place permanently. A failed delete now says so instead of
  closing the dialog and doing nothing.
- **Pressing Regenerate twice no longer starts two answers.** Both ran, both
  were billed, and the one you could not see kept writing.
- **A stopped answer no longer reappears underneath its replacement.**
- **Send says when a source went missing.** If a message is deleted between the
  moment you review the sources and the moment you send, the answer goes ahead
  without it and tells you, instead of quietly using fewer sources than you
  approved.
- **An answer interrupted by a database hiccup no longer shows a Stop button
  forever.**

## [1.4.0.0] - 2026-09-15

Search now answers as you type. Results appear a moment after you stop typing,
from the second character, on every page, and a half-typed email address
already finds the person. Enter no longer runs a search: it is saved for Ask, a
planned feature that answers questions from your messages.

### Added

- **Search as you type.** Results open beneath the search bar 150 ms after you
  stop typing, once you have typed at least 2 characters, on Home and every
  other page. On the full-window results page, typing updates the results in
  place without filling your back history.
- **Half-typed email addresses find people.** `anna@exa` already finds Anna,
  and finishing the address with a space matches the exact address.
- **A status line above the results.** It says "Updating search index…" while
  Brief rescans its index, including before the first results arrive, and
  "Search is unavailable" when a search fails, instead of "Searching…" forever.
  Screen readers announce it.
- **Snippets show the match.** A result's two-line snippet is a short window
  around the first place your words appear in the message, instead of its
  opening lines.

### Changed

- **Enter does nothing, and the Search button is gone.** Asking questions
  moves to the planned Ask feature.
- **Semantic search no longer changes search results.** Search always matches
  the words you type, even with semantic search on; the downloaded models
  prepare on-device embeddings for Ask. Settings now says so.
- **One-letter words are ignored** in a query, so "a" or "I" in a sentence
  doesn't slow search down, and `v1.2` searches for `v1`.
- **Leaving a page clears the search dropdown's old results,** so results from
  before, such as a source you just disconnected, never reappear.
- **Search skips work it doesn't need.** When contact names already fill the
  Contacts group, Brief no longer also searches contact documents.

### Removed

- **The AI Mode card in search results,** and the `?ai=1` search link that
  opened it. The question answering behind it stays for Ask.

### Fixed

- **A typed phone number or email address finds the person even when many
  messages mention the same words.** Before, the Contacts group could come back
  empty.
- **Pasting a very long text into search no longer fails every result group.**
  The first 16 words are searched.

## [1.3.0.0] - 2026-09-14

Each person in your Address Book is now one contact in Brief, whichever app a
message came from, and their search document carries the details from their
card. Paste a phone number in any format, or an email address, into search and
the right person comes up. People who share a family landline stay separate
people, and each of them shows the texts from that number.

### Added

- **Card details in contact search.** A contact's search document now lists
  their company, job title, department and nickname, every email address and
  phone number with its label, birthday and other dates, related names, social
  profiles, messaging handles, addresses and websites from Contacts.
- **Find a person by a pasted phone number or email address.** A phone number
  matches however it is written, such as `+1 508 555 1234`, `(508) 555-1234` or
  `5085551234`, and an email address matches as typed.
- **Contacts made from a calendar invite show the invite email** in their
  search document.

### Changed

- **One person, one contact.** Brief formats every phone number one way, using
  your Mac's region, so the same number from Contacts, iMessage and Mail now
  matches. After every import, contacts that share an email address or phone
  number are combined.
- **Two Address Book cards are never combined,** even when they share a home
  phone. A text from that phone shows on both, including texts that arrived
  before Contacts was connected.
- **Only your Address Book names the people in it.** A text or a calendar invite
  never renames a contact, and an email's sender name never renames someone who
  is, or was, in your Address Book.
- **Disconnecting Contacts keeps people apart.** After a Disconnect, or a sync
  that misses a card, people who shared a number stay separate contacts, and
  Reconnect finds the same contacts again instead of making duplicates.
- **A card moved to another account, or deleted and re-created under the same
  name, stays the same contact,** with its history.
- **iMessage reads your Address Book only while Contacts is connected.**
- Under the hood: database migration 009 converts stored identifiers in place
  and lets two cards hold one number, and migration 010 makes each source id
  belong to one contact. Stored phone numbers and emails are reformatted at the
  start of every import. New unit tests and an end-to-end test cover Connect,
  search by phone and email, a card edit, Disconnect and relaunch.

### Fixed

- **Disconnecting Contacts was undone at the next launch.** Brief re-imported
  the whole Address Book at every start. It now resumes Contacts only while
  access is granted.
- **The second card on a shared home phone lost that number,** so texts from it
  showed on one person only.
- **SMS handles with an imsg `(smsfp)` suffix became nameless contacts.** The
  suffix is removed and the number finds its person.

## [1.2.0.0] - 2026-09-14

Apple Calendar now works the way mail, notes and messages do in Brief. Every
meeting from six months back to six months ahead is imported, shows on Today,
can be found in search and opens as a full page. A missing or partial Calendar
permission now says so, instead of reading "Connected" with nothing in it.

### Added

- **Your meetings in Brief.** Each occurrence of an Apple Calendar event
  becomes an item with everything the calendar knows: time and time zone,
  place, video link, organizer, attendees and their responses, rooms, calendar
  and account, status, availability, whether it repeats, and the notes. Google
  and Outlook invite descriptions are turned into readable text.
- **Find meetings in search.** Search a meeting's title, its place, or a name in
  its notes or attendee list. A recurring meeting shows once, at the occurrence
  nearest to now.
- **Calendar permission problems are visible.** With no Calendar access, only
  "Add Events Only", or a grant the app no longer matches, Settings shows "Allow
  Full Access" and the reason instead of "Connected".

### Changed

- **Today and meeting Briefs read the imported meetings**, attendees included.
  Meeting Briefs always use the on-device model, because a calendar entry can
  be personal or work.
- **Contact names are harder to spoof.** A calendar invite never renames a
  contact, and an email's sender name never renames someone in your Address
  Book. A placeholder name, such as an email address or "(No name)", is still
  replaced by a real one.
- **Only an invite's organizer becomes a new contact.** Attendees link to people
  Brief already knows, so a large invite no longer fills your contacts.
- **Disconnecting a source keeps other sources' links to a person.**
  Disconnecting Calendar, Mail, Gmail or iMessage no longer drops the links
  your other sources have to the same contact.
- Under the hood: calendar events are stored as ordinary content (database
  migration 008 removes the old calendar tables, and Calendar imports again on
  the next launch), meetings are keyed so a calendar resync or a trip across
  time zones does not duplicate them, and new unit and end-to-end tests cover
  the Calendar path.

### Fixed

- **Calendar imported nothing on the development build.** Rebuilding the app
  silently invalidated its Calendar permission while Brief kept reporting
  "Connected". Brief now declares the macOS 14 full-access Calendar permission
  and refuses to read Calendar without it.
- **Imported meetings had no calendar or attendees.** The calendar reader
  released its connection to Calendar before reading each event.

## [1.1.0.0] - 2026-09-13

Search in Brief is rebuilt on qmd, a local search engine that runs in its own
process on your Mac. It finds a message by its subject as well as its body,
answers from the index your last session left while Brief catches up in the
background, and can also search by meaning with three on-device models you
download once. Nothing you search for or index leaves the Mac.

### Added

- **Semantic search, on your Mac.** Settings → Search → "Enable semantic
  search (downloads 2.1 GB)" downloads three models once, then a restart turns
  on search that matches what you mean as well as the words you typed. Brief
  embeds your messages in the background after each import, in passes that
  pick up where the last one stopped, and logs any message it could not
  embed. Cancel a download at any point and nothing half-written is left for
  Brief to load. Every copy of Brief on the Mac shares one download.
- **Find people by what you talked about.** Contact search also matches the
  subjects of your recent conversations with someone (the last 90 days), and
  their organization, job title and nickname, not only their name.
- **Search says why content is missing.** While the index is still building,
  or if search is unavailable, the Content group says so instead of "No
  matching content", and contacts and topics still show.

### Changed

- **Search runs when you press Enter** or click Search, not on every
  keystroke. Pressing Enter again on the results page runs the same search
  again and keeps the current results, and any AI Mode answer, on screen
  until the new ones arrive.
- **Search is powered by qmd.** Subjects weigh in ranking, and each word of a
  query also matches words that start with it. A domain like `gmail.com`
  still matches; a full email address or a URL typed as a query currently
  finds no messages.
- **Brief answers searches right after launch** from the index the last
  session left, instead of waiting for the first rescan.
- **Messages on disk are plain Markdown.** Each `.md` file now holds just the
  title and body; source, date, participants and links move to a `.md.meta`
  file beside it. Existing files are converted automatically on the first
  launch, including messages that previously had no file at all.
- **Disconnect removes the source from the search index too**, including its
  text in the index's write-ahead log, and the button reads "Disconnecting…"
  while that runs. Clear index also clears the search index and the contact
  search documents.
- **One Brief per profile.** Launching Brief again while it is open brings the
  open window forward instead of starting a second copy. A launch that fails
  to start shows why and quits.
- **Brief runs on Electron 44**, which needs macOS 13 or newer.
- Under the hood: the search and import workers share one process manager,
  the qmd package is pinned and probed under Brief's own runtime, and new
  unit, integration and end-to-end tests cover the search path, the corpus
  conversion, the model download and single-instance launches.

### Fixed

- **Connecting iMessage could hang forever** when a message contained a
  Unicode line or paragraph separator, which split the helper's reply in two.
- **Clear index can no longer be undone by a finishing import.** A rescan that
  landed while the index was being deleted could reopen the old index and
  keep serving cleared messages until the next restart.
- **A message with a blank subject** (only spaces, tabs or other invisible
  characters) now adds its first line to the contact's search document
  instead of adding nothing.

### Removed

- **The old SQLite full-text index.** Migration 006 drops `content_fts` and
  its triggers; qmd is the only content search, with no FTS5 fallback. An
  older Brief build cannot search a database this version has opened.
- **The typing delay and the two-character minimum** before a search, now
  that search runs on Enter.

### Security

- The semantic search models download from their publishers' `main` branch
  on Hugging Face and are not yet pinned to a commit or checked against a
  checksum. Brief logs the commit each download came from. Nothing downloads
  until you click Enable.

## [1.0.0.0] - 2026-09-12

Brief now stores and shows the **whole** of your messages and notes. Until
now it kept whatever one-line preview each source happened to offer — Apple's
255-character note snippet, Google's 200-character mail snippet, or nothing at
all — so a note you wrote over an hour and an email with three paragraphs both
came back as a single truncated line. Measured on a real index before this
release: the longest note body was exactly 255 characters, the longest email
exactly 201, and neither contained a single newline. They do now: 133,632 and
316,431 characters respectively, with paragraph breaks intact.

### Added

- **Read a full message or note inside Brief.** Click any row in a list,
  search result or Brief citation and the new Content screen opens with the
  complete text, the people on it, when it happened, and an "Open in Mail /
  Notes / Messages" button that hands the original to the app it came from.
- **Honest empty states.** When a body genuinely is not there, Brief says
  which kind of missing it is rather than showing a blank panel: the message
  really is empty, the body was never downloaded, the note is not synced from
  iCloud yet, the note is password-protected, or Brief could not read it. Six
  distinct states, each carried per row.
- **Your messages as Markdown on disk.** Every body is also written to
  `content-md/<source>/` under Brief's application-support folder, one file
  per message with its metadata at the top — a plain-text corpus you can grep,
  back up, or point other tools at.
- **Index tools in Debug.** "Rebuild search index" repairs search when it
  disagrees with what you can see on a Content screen. "Clear index and
  re-backfill" wipes everything and re-imports from scratch, now behind a
  confirmation that names how many rows you are about to delete.

### Changed

- **Importing no longer freezes the window.** Decoding, Markdown conversion
  and indexing moved to a separate process, so Brief keeps painting and
  responding while a mailbox imports. The window also opens before importing
  starts instead of after it.
- **Search reads message bodies, not previews.** Full text is what gets
  indexed now. Search needs two characters before it runs (a one-letter query
  over whole messages ranked the entire corpus to produce an ordering nobody
  could use).
- **List rows show a real second line.** The preview is derived from the
  message body when the source supplies no snippet of its own. Before this,
  every Gmail row and nearly every Apple Mail row printed its own subject line
  twice.
- **Imports are capped at one year** by default, applied in one place for
  every source rather than per connector.
- **Gmail fetching is rebuilt on the `gog` helper** instead of hand-rolled
  HTTP and MIME parsing. Brief still owns sign-in and still asks only for
  read-only access; your tokens never leave its own encrypted storage.

### Fixed

- **iMessage was importing 20 conversations, not all of them.** The helper
  caps its conversation list at 20 unless asked otherwise, so every older
  chat had been invisible — with no error and no empty result to notice.
  On the reference machine that was 20 of 1,232.
- **Apple Mail messages whose headers span multiple lines** no longer lose
  their entire body. Two separate causes, both silent, both reported to you
  as "the message really is empty".
- **Gmail import no longer gives up inside a rate-limit window**, and reports
  what actually failed instead of swallowing the helper's own error.
- **Hostile message content can no longer stall importing.** Several places
  that scanned markup could be made to take hours over a single crafted
  message; all of them are now bounded. Markup that cannot be safely rendered
  is neutralized by escaping it, so the text you were sent is still readable.
- **A lost database no longer takes your Markdown corpus with it.**

### Removed

- **Seed mode.** Brief no longer ships a synthetic demo dataset or a
  seed/real toggle in Settings; it always runs against your own accounts.
  Connectors are exercised in development through per-source fixtures
  instead. **Topics and Groups have no data source as a result** — those two
  screens are empty until content-based topic extraction ships.

## [0.11.0.0] - 2026-09-11

### Added

- **Increment 12: Gmail connector (read-only, OAuth).** Brief now imports your Gmail through Google's REST API: click Connect in Settings, sign in and consent in your default browser (loopback redirect + PKCE), pick a backfill window (3/6/12/24 months, default 12), and the import runs in the background while Settings already reads Connected. Cancel aborts a sign-in or an in-flight import (progress is kept; the next Connect resumes). Tokens are encrypted with Electron `safeStorage`; the OAuth client id/secret are `.env` config (`BRIEF_GMAIL_OAUTH_CLIENT_ID` / `_SECRET`, see `docs/BUILD.md` → "Google Cloud OAuth client"). Message metadata is fetched through Gmail's batch endpoint in batches of 10 with per-part rate-limit handling. Disconnect wipes local rows, revokes the token at Google (best effort), and links to Google's permissions page.
- **`scripts/probe-gmail-api.mjs` (`npm run probe:gmail`).** Captures real token-exchange, profile, list, batch, history and refresh responses (tokens stripped) into `seeds/gmail-fixture/probe/`. The batch parser's test fixture is the sanitized 2026-09-10 capture.
- **Personal/work classifier for email.** `classifyByEmailDomain` tags a message `personal` when every counterpart is on a consumer domain, `work` when every counterpart is on a declared work domain (`BRIEF_WORK_DOMAINS`) or the account's own non-consumer domain, and `ambiguous` otherwise.
- **In-process Gmail fixture (`BRIEF_GMAIL_FIXTURE=1` / `oauth-pending`)** for offline dev and e2e — no OAuth, no Keychain. `e2e/increment-12.spec.ts` covers connect, background backfill, search, disconnect, mode switch, Cancel, timeout and missing credentials; `e2e/qa-real-gmail.spec.ts` (opt-in `BRIEF_GMAIL_QA=1`) is the real-account Definition-of-Done check.
- **`docs/INCREMENT_13.md`** cold-start brief — first transcript connector (Granola or Otter).
- **`e2e/qa-increment-12.spec.ts`** — QA driver that walks the Gmail lifecycle through the real Settings UI (connect, search, contact page, disconnect, reconnect, cancel, timeout, missing credentials) with screenshots; plus 24 new edge/regression unit tests from the ship coverage audit (loopback edge cases, batch/list guards, cursor coercion, Apple Mail classifier wiring, worker startup prunes).

### Changed

- **Brief generation fan-out is windowed.** After a backfill (and on the hourly sweep) Brief jobs are enqueued only for contacts, topics and groups with Content in the last 30 days, instead of every entity in the index. Opening a stale entity still regenerates its Brief on demand.
- **Brief cache key includes the privacy context.** A cached Brief is regenerated when the same rows come back with a different personal/work/ambiguous tag.
- **`brief:openExternal` accepts `https:` URLs** (needed for Google's permissions page); the same predicate now guards renderer `window.open`, which therefore no longer opens `http:` or `mailto:` links (no renderer code used either). Refused schemes are still a logged no-op.
- **Switching seed ↔ real clears connector cursors** (`gmail-backfill.json`, `imessage-backfill.json`) together with the index, so a cursor never claims rows that were wiped. iMessage needs a Connect click after a mode switch.
- **Backfill-window constants consolidated** into `src/shared/backfillWindow.ts`; the iMessage and Apple Mail modules re-export it.
- **Brief worker skips unchanged input.** A job whose input hash matches the latest stored Brief is closed without an LLM call or a new row (a stored template fallback is still retried). `briefs` keeps the newest 3 versions per entity and `brief_jobs` drops finished rows after 7 days, both trimmed once at launch on upgrade, with new `brief_jobs` indexes (migration 003) so the dedupe and prune are seeks — a real-mode install had accumulated 274k rows / 140 MB from the hourly sweep.
- **Gmail retries 403 rate limits.** Google's `userRateLimitExceeded` / `rateLimitExceeded` 403s are handled like 429 (Retry-After, capped at 60 s, then backoff); daily-quota 403s stay terminal.
- **Settings copy is per connector**: Gmail's denied pill reads "Reconnect needed", its disconnect confirmation mentions the Google token, and its revoke link opens Google's permissions page instead of System Settings.

### Privacy

- **Apple Mail rows are now classified instead of blanket `ambiguous`.** Since Increment 11 every Apple Mail row was pinned to the on-device tier. With the new classifier, a message whose counterparts are all on consumer domains is tagged `personal` and may be routed to the cloud tiers (Claude) unless `BRIEF_LLM_PERSONAL_LOCAL=1`; messages involving your declared work domains are tagged `work`; anything else stays `ambiguous` (on-device only). Already-imported rows keep their old tag until you disconnect and reconnect Apple Mail.

### Fixed

- **`src/briefs/worker.test.ts` time bomb.** The suite pinned its fixture to May 2026 but let the worker read the wall clock, so it began failing 30 days later. The clock is now injected.
- **Seed content aged out of every recency window.** The synthetic seed's newest Content was dated 2026-05-08, so a month later Briefs read "0 items in the last 30 days" and `e2e/increment-5` failed. `SeedConnector` now re-anchors Content timestamps on load (newest row → start of today, spacing preserved), the same way it already re-anchored calendar events since Increment 4.
- **Calendar fixture 1:1 crossed midnight.** `BRIEF_CALENDAR_FIXTURE`'s "1:1 with Anna" was `now + 2h`, which falls on tomorrow after 22:00 local and made `e2e/increment-8` flake by time of day. It is now clamped inside today's window.
- **`e2e/increment-6-deep` connector-row count** was stale at 3 (Inc 9 era); it now asserts all six rows.
- **Seed re-anchor now applies to existing databases.** Re-upserting a Content row updates its timestamp (the ON CONFLICT clause used to keep the first value), so Debug → Reload seed and every launch move seed rows into today's windows instead of only on a fresh database.
- **Hardening from the pre-landing and adversarial reviews.** OAuth `state` compared in constant time; Gmail ids validated before they enter batch headers; profile/list/history responses shape-checked and empty bodies tolerated; a cancel that lands during the token exchange revokes the just-minted grant; row identity keyed on the requested id; RFC 5322 escaped quotes in display names no longer split an address; a malformed header entry skips one header instead of the page; a failed connector wipe rolls back instead of leaving the connection mid-transaction; `BRIEF_GMAIL_FIXTURE` is ignored in packaged builds.
- **Settings connector rows** kept Connect on one line next to the backfill dropdown, name all six connectors in the data-source hint and mode-switch confirm, and wrap the name cell instead of overlapping the pill in narrow windows (real-mode QA, 2026-09-11).

## [0.10.0.0] - 2026-05-11

### Added

- **Increment 11: Apple Mail connector (read-only).** Brief now reads your Apple Mail inbox via direct read-only SQLite access to the local `Envelope Index` store under `~/Library/Mail/V<N>/MailData/`. Closes the engineering-cheapest Apple-substrate connector sequence (Contacts + Notes + Calendar + iMessage + Mail) before Inc 12 picks up Gmail OAuth. Sender display names come straight from the index — no RFC2822 `"Anna" <a@x>` parsing. Stable id pattern `apple-mail:<message-id-header>` with `apple-mail:rowid:<rowid>` fallback. Backfill window 3/6/12/24 months user-selectable, default 12. Click Connect in Settings — if FDA was already granted for Notes or iMessage, no second prompt fires.
- **In-process Mail fixture (`BRIEF_APPLE_MAIL_FIXTURE=1`).** Three deterministic messages anchored to "now" let E2E and offline dev exercise the connector wiring without a real `Envelope Index` or FDA grant. Mirrors the Inc 8 calendar-fixture pattern (no separate stub binary like imsg).
- **`scripts/probe-mail-schema.sh`.** Step 0 schema-discovery script — copies the live `Envelope Index` to `/tmp` and dumps the schema so future macOS major bumps catch column-rename drift the same day. Schema discovered on macOS 26.x: `messages.sender|subject|summary` are FK INTEGERs into side-tables (`addresses`, `subjects`, `summaries`); RFC2822 Message-ID lives in `message_global_data.message_id_header` joined via the INTEGER `messages.message_id`. This diverged from the Inc 11 brief's pre-probe assumption that `messages.message_id` held the header text — the connector landed against the real shape.
- **`apple-mail` row in Settings.** FDA-gated alongside Notes + iMessage. Per-row backfill-window dropdown using a new shared `src/shared/appleMailBackfill.ts` constants module (renderer-safe, mirrors `imessageBackfill.ts`). Disconnect drops local Mail rows + the per-connector config; preserves cross-source Contacts via the same orphan-detection pattern Inc 9 introduced.
- **`docs/INCREMENT_12.md`** cold-start brief — Gmail, the fifth connector. References the existing Inc 7 doc as the canonical brief and rolls forward the drift that landed between Inc 7's planning (2026-05-08) and Inc 11's ship date.

### Changed

- **`ContentSource` + `RowContentSource` extended with `'apple-mail'`.** Mail emits both Content rows AND stub Contacts when senders have a display name; included in both type unions.
- **`scripts/dev-launch.cjs FORWARD` allow-list** extended with `BRIEF_APPLE_MAIL_FIXTURE` and `BRIEF_APPLE_MAIL_INDEX_PATH` so the env vars propagate through `/usr/bin/open` into the launched bundle.
- **`pickConnectors('real')` order** now ends with Apple Mail: Contacts → Notes → Calendar → Mail.

## [0.9.0.0] - 2026-05-11

### Added

- **Increment 8: Apple Calendar connector via EventKit.** Brief now reads your real Calendar.app + iCloud Calendar events. Click Connect in Settings, the OS Calendars prompt fires (programmatic, no FDA), and events flow into the Today / Pre-Meeting Brief surface. Recurring meetings expand to one row per occurrence; canceled events are reconciled away on the next watch tick. The connector implements `exportToSeed()` for the seed-parity contract.
- **Custom EventKit native binding (Inc 8 / D3).** `src/connectors/apple-calendar/native/` mirrors the Inc 6 apple-contacts scaffold (`binding.gyp` + `.mm` + NAPI + ad-hoc signing). Exposes `getAuthStatus`, `fetchEventsInRange(startMs, endMs)`, and `subscribeChanges` (wraps `EKEventStoreChangedNotification`). Dropped the third-party `dacay/eventkit-node` after evaluation — 9 stars, no change-watcher, MPL-2.0 supply-chain risk for a v1 product. The upstream lib is used only as a reference implementation.
- **`node-mac-permissions` adopted as the OS-prompt layer (Inc 8 / D4).** Added `src/connectors/_macPermissions.ts` adapter; both Apple Contacts (Inc 6 retroactive refactor) and Apple Calendar permission flows route through it. Single source of truth for the four-state `PermissionState` mapping. Future Apple connectors (Mail, Reminders) inherit the shape with a 5-line permission file.
- **Source-scoped windowed reconcile in `upsertBatch` (Inc 8 / D1).** New `reconcileWindowedSource(db, {source, startMs, endMs}, presentEvents)` helper deletes `calendar_events` rows in the window for a given source whose id is not in the batch. `AppleCalendarConnector` attaches a `calendarWindow` hint on the first batch of each fetch; canceled meetings disappear without leaving stale rows. Foreign-key cascade drops the matching `event_contacts` automatically.
- **Calendar fixture mode (`BRIEF_CALENDAR_FIXTURE=1`).** In-process `createCalendarFixture()` in `src/main/index.ts` returns a deterministic 3-event set anchored to "now" (1:1 with Anna in 2 hours, Q3 launch sync tomorrow, quarterly check-in in 3 days). Lets dev and E2E runs exercise the Today surface end-to-end without a real EventKit grant. Mirrors Inc 9's iMessage fixture pattern.
- **`apple-calendar` row in Settings.** Programmatic-OS-prompt path (no FDA modal). Disconnect drops local Calendar rows and surfaces `Privacy_Calendars` System Settings deep-link to optionally revoke the OS grant.
- **`docs/INCREMENT_11.md`** cold-start brief — Apple Mail (fourth Apple connector, completes the engineering-cheapest sequence before Gmail's OAuth bring-up).

### Changed

- **`Preferences.permissions.calendars` is now load-bearing.** Forward-compat key since Inc 6; Inc 8 wires it to the apple-calendar Connect flow.
- **Native module rebuild list extended.** `electron-builder install-app-deps` now rebuilds `apple-contacts`, `apple-calendar`, `node-mac-permissions`, and `better-sqlite3` together.
- **`scripts/build-dev-app.sh` adds `NSCalendarsUsageDescription`.** Without this string in `Info.plist`, EventKit's `requestAccessToEntityType:EKEntityTypeEvent` would silently deny — same trap as `NSContactsUsageDescription` in Inc 6. `electron-builder.yml mac.extendInfo` carries the production string.
- **CONNECTOR_IDS ordering.** Real-mode connectors now: Apple Contacts → Apple Notes → iMessage → Apple Calendar.

### Fixed

- **Ported the launch-via-`open(1)` wrapper from v0.8.1.0** (commit 4f78639 on `claude/reverent-nash-4de6cc`, missing from this branch which forked off v0.8.0.0). Added `scripts/dev-launch.cjs`; `npm run dev` now sets `ELECTRON_EXEC_PATH=$PWD/scripts/dev-launch.cjs` and the wrapper invokes `/usr/bin/open -W -n -a Brief-Dev.app --args …`. macOS LaunchServices becomes the responsible process, so TCC keys grants on `dev.briefapp.local` instead of on the parent Terminal. Without this, every connector's permission prompt landed on `com.apple.Terminal` and the bundle never appeared in System Settings → Privacy. Verified end-to-end on 2026-05-12: real Calendar prompt fires, grant persists, Today surface populates with real meetings.
- **`isDev` keys on `BRIEF_DEV_PROJECT_DIR`, not `app.isPackaged`.** Our renamed `Brief-Dev` executable makes Electron flag the bundle as packaged even in dev. Keying off `app.isPackaged` made the renderer load fall back to `file://` and miss `ELECTRON_RENDERER_URL`. Now keyed on the env var the launcher sets (absent in real packaged builds).
- **Bootstrap at top of `src/main/index.ts`** parses `--brief-env=KEY=VALUE` argv into `process.env` (open(1) doesn't propagate shell env), `chdir`s to `BRIEF_DEV_PROJECT_DIR`, mirrors `console.*` to `~/Library/Logs/Brief-Dev/main.log` (no TTY under launchd), and runs a TCC sanity check (warns if execPath isn't under `$BRIEF_DEV_APP_DIR`, fatal if execPath is inside a worktree).
- **`scripts/build-dev-app.sh` hard-fails on worktree paths.** A build inside `.claude/worktrees/` or `dist-dev/` would create a fresh TCC identity per worktree, breaking grant inheritance. Matches CLAUDE.md core architectural rule #6.

## [0.8.1.0] - 2026-05-11

### Fixed

- **Apple Contacts permissions stuck denied.** macOS was attributing every TCC privacy prompt — Contacts, Calendar, Full Disk Access — to Terminal.app instead of Brief-Dev, because `npm run dev` spawned the bundle as a child of node/npm/zsh. Grants landed on `com.apple.Terminal` and Brief-Dev never appeared in System Settings → Privacy. Fixed by launching via `/usr/bin/open -W -n -a` through the new `scripts/dev-launch.cjs` wrapper, which hands the launch to LaunchServices so the bundle is its own responsible process. Grants now land on `dev.briefapp.local` and the bundle appears in System Settings as expected.

### Added

- **`scripts/dev-launch.cjs`** — launches `Brief-Dev.app` via `open` so macOS TCC keys grants on the bundle, not on Terminal.app. Forwards a curated env allowlist via `--brief-env=KEY=VALUE` argv flags (because `open` does not propagate shell env), and resolves any relative entry path to absolute (because `open` resets cwd to `/`).
- **File-based dev logging.** Console writes mirror to `~/Library/Logs/Brief-Dev/main.log` when launched via the wrapper (no controlling TTY under launchd). Includes a `[boot] pid=… cwd=… argv=…` line on every launch for traceability.
- **Worktree-path guard in `scripts/build-dev-app.sh`.** Hard-fails when `BRIEF_DEV_APP_DIR` resolves under `.claude/worktrees/` or `dist-dev/`. Previously only warned on sync folders.
- **Boot-time TCC sanity check.** Warns if `process.execPath` isn't under the expected shared base, catching future regressions where someone reintroduces in-worktree builds.
- **Contacts-connect logging.** `[contacts-connect]` lines trace pre-status, OS prompt fire, and post-status for diagnosis when permissions misbehave.

### Changed

- **`isDev` discriminator.** Switched from `!app.isPackaged` to `!!process.env.BRIEF_DEV_PROJECT_DIR || !app.isPackaged`. `Brief-Dev.app`'s renamed executable makes `app.isPackaged` return TRUE in dev, so the env var (set by the wrapper) is the reliable signal — but Playwright `_electron` launches stock Electron with neither signal, so the union catches that case too.
- **`package.json` `dev` script** — sets `ELECTRON_EXEC_PATH=$PWD/scripts/dev-launch.cjs` instead of `ELECTRON_OVERRIDE_DIST_PATH` (which `electron-vite` never read).
- **`docs/BUILD.md`** — new canonical "Launching the bundle (responsible-process rule)" and "First-time permission grants (the canonical recipe)" sections, including the macOS 26.x flaky-FDA workaround. Stale `dist-dev/` paths and `ELECTRON_OVERRIDE_DIST_PATH` references purged.
- **`CLAUDE.md` rule #6** — extended with the launch invariant, the `app.isPackaged` gotcha, the env-propagation note, and the FDA recipe pointer.

## [0.8.0.0] - 2026-05-11

### Added

- **Increment 9: iMessage connector (read-only).** Brief now reads your real iMessage history. Click Connect in Settings, pick a backfill window (3 / 6 / 12 / 24 months, default 12), and messages flow into the contact graph. Each message becomes one Content row keyed on the iMessage GUID. The connector implements `exportToSeed()` for the seed-parity contract.
- **Embedded `imsg` helper binary (Inc 9 D1).** Ships the upstream `imsg` v0.8.1 Swift CLI from imsg.sh inside `Brief.app/Contents/Resources/imsg/`, talks JSON-RPC 2.0 over stdio. TCC inheritance: the embedded binary is signed under the parent bundle's identity, so granting Full Disk Access to Brief covers chat.db reads without a separate prompt. `scripts/install-imsg.cjs` postinstalls the pinned release (sha256-verified).
- **Capability-gated client (Inc 9 D4).** `ImsgClient<C extends 'read' | 'write'>` with type-level + runtime method allowlist. Read-only today; write methods (`messages.send`, `messages.react`, `messages.edit`) are statically unreachable from the `'read'` capability set. Single switch flips to write mode in a future increment without re-architecting.
- **Entity resolution with macOS Contacts fallback (Inc 9 D5).** Each iMessage handle resolves to a contact via this priority: imsg's resolved name → `findContactsByPhone` (new in Inc 9, mirrors Inc 6's email predicate) → `findContactsByEmail` → handle-as-stub. Phones normalize to E.164 before predicate calls so the same Bob shows up under one contact regardless of how each source formatted his number.
- **Backfill-window selector UI.** Settings → iMessage row exposes a dropdown (3/6/12/24 months) before Connect. Choice persists to `<userData>/connector-state/imessage-config.json` and is read on every boot-time backfill resume. IPC `connectConnector(id, options?)` now takes an options bag (forward-compatible for Inc 7's Gmail).
- **Shared dev-app path (`$HOME/Library/Application Support/Brief-Dev/`).** `scripts/build-dev-app.sh` defaults to this stable location instead of `dist-dev/` inside the worktree. macOS TCC keys grants on the bundle path + bundle ID, so FDA and Contacts permissions survive worktree switches and rebuilds. Locked into CLAUDE.md as a core architectural rule.
- **TCC inheritance E2E spec.** `e2e/increment-9.spec.ts` launches the real `Brief-Dev.app` via Playwright `_electron`, runs Connect, and emits `QA_TCC_RESULT=INHERITANCE_VERIFIED | INHERITANCE_BROKEN | UNVERIFIABLE_NO_FDA | SCHEMA_DRIFT_BUT_TCC_OK | UNEXPECTED`. /qa can parse this to verify TCC plumbing automatically.
- **iMessage fixture mode (`BRIEF_IMESSAGE_FIXTURE=1`).** Stub binary at `seeds/imsg-fixture/imsg-stub.sh` mimics imsg v0.8.1's JSON-RPC schema for unit + E2E tests without requiring a real chat.db or FDA grant. The connector pipeline (spawn → JSON-RPC → batch mapping → entity resolution → DB upsert) is fully exercised against fixtures.

### Changed

- **`scripts/build-dev-app.sh` strips xattrs before signing.** `cp -R` from `node_modules/electron/dist/Electron.app` inside CloudStorage carries Dropbox + Finder xattrs (`com.dropbox.attrs`, `com.apple.FinderInfo`). Those break the sealed-resources rules so `codesign --verify --deep --strict` rejects the bundle. macOS Sequoia validates code signatures strictly when `CNContactStore.requestAccessForEntityType:` fires — broken sig → request silently denied with no prompt. Fix: `xattr -cr` before each `codesign`, plus a post-sign `codesign --verify --deep --strict` gate that fails the build if verification fails.
- **`brief:connectConnector` IPC signature extended.** Now `(id: string, options?: { backfillDays?: number })`. The options bag is the forward-compatible shape Inc 7's Gmail connector will use for its own per-connect choices.
- **SettingsPage Connect routing.** When FDA is already granted, iMessage Connect skips the FdaRequestModal and calls `connectConnector` directly with the chosen backfill window. Apple Notes Connect always shows the modal — the modal doubles as Notes' consent confirmation surface.
- **`Preferences.permissions` carry-forward.** No prefs migration needed for Inc 9: iMessage shares the `full_disk_access` TCC key with Apple Notes from Inc 6. Granting FDA for either unlocks both.
- **CONNECTOR_IDS ordering.** Real-mode connectors now render in this order: Apple Contacts → Apple Notes → iMessage.

### Fixed

- **`e2e/increment-6-deep.spec.ts` stale row count.** Updated `toHaveCount(2)` → `toHaveCount(3)` to reflect the third real connector landed in Inc 9, plus added an iMessage row assertion.


### Added

- **Increment 6: real macOS connectors.** Brief now reads your actual Apple Contacts and Apple Notes — not just the synthetic seed. A new Settings page (`/settings`) lets you toggle between Seed (demo) and Real modes, see per-connector status, click Connect/Disconnect, and revoke macOS access from a single deep-link. Both connectors implement the full Connector contract including `exportToSeed()` so the seed-parity demo path keeps working.
- **Apple Contacts connector.** A native `Contacts.framework` binding (node-addon-api, ObjC++) reads CNContact records: name, emails, phones, postal addresses, birthday, URLs, nickname, organization, plus predicate-based fetches (`findContactsByName`, `findContactByIdentifier`, `findContactsByEmail`) and `getCurrentUserMe()`. Lives in `src/connectors/apple-contacts/native/`. Read-only by design (CLAUDE.md core rule #1); the binding is structured with §3 reserved as the add/edit/delete extension point.
- **Apple Notes connector.** Pure SQLite read against `~/Library/Group Containers/group.com.apple.notes/NoteStore.sqlite` via `better-sqlite3` in read-only mode. Yields one Content row per note with title, snippet, and Core Data → unix-ms timestamp conversion (`coreDataToMs` in `src/shared/time.ts`).
- **FDA-as-gate architecture.** Full Disk Access is treated as a single shared gate covering Apple Notes today, iMessage (Inc 9), and Apple Mail (Inc 11+). `Preferences.permissions` keys are now per-TCC-category (`contacts`, `calendars`, `full_disk_access`, `automation`) instead of per-connector. A new `FdaRequestModal` walks the user through System Settings → Privacy & Security → Full Disk Access, then offers a Restart Brief button that sets `fda_check_pending` and calls `app.relaunch()`. On the next boot, `evaluateBootFda` probes the file, syncs prefs, and returns a one-shot banner ('fda-granted' | 'fda-still-denied'). A live `startFdaWatcher` polls in the background while the user is in Settings so passive grants are detected without explicit restart.
- **Stable dev-app identity.** `scripts/build-dev-app.sh` clones Electron's runtime into `dist-dev/Brief-Dev.app` with bundle ID `dev.briefapp.local`, the required `NSContactsUsageDescription` / `NSAppleEventsUsageDescription`, and an ad-hoc signature. macOS keys TCC grants on this bundle, so a granted Contacts/FDA permission survives subsequent `npm run dev` runs. `electron-builder.yml` ships the same usage descriptions for production builds. Without this, the plain Electron.app's `com.github.Electron` identity makes `requestAccessForEntityType:CNEntityTypeContacts` silently deny.
- **Per-connector disconnect with data wipe.** `wipeAppleContactsData` and `wipeAppleNotesData` in `src/db/disconnect.ts` clear connector-specific rows in transactional, dependency-ordered DELETEs while preserving cross-source state (a contact with both apple-contacts and Gmail identifiers survives an apple-contacts disconnect). Disconnect returns a `revokeUrl` so the renderer can offer "Also revoke macOS access" as a separate, optional step.
- **Settings IPC surface.** New channels in `src/main/index.ts`: `brief:getPreferences`, `brief:setPreferences`, `brief:switchMode`, `brief:listConnectorStatus`, `brief:connectConnector`, `brief:disconnectConnector`, `brief:openExternal` (allow-listed to `x-apple.systempreferences:`), `brief:probeFda`, `brief:getBootBanner`, `brief:requestFdaRestart`, `brief:startFdaWatcher`, `brief:stopFdaWatcher`, `brief:getAppBundlePath`.
- **`docs/INCREMENT_7.md` refreshed and decision-locked.** Inc 7 (Gmail connector) cold-start brief now reflects Inc 6 reality (real Settings page exists, IPC names corrected, `classify-context.ts` already scaffolded, FDA-not-applicable). D1–D7 architectural decisions captured via `/plan-eng-review`: Gmail REST API + loopback OAuth + safeStorage tokens + `gmail.readonly` scope + 12-month default user-selectable backfill + History API polling watch + ExplainerModal-then-browser UX.

### Changed

- **`Preferences.permissions` shape: v1 → v2 migration.** Old keys `{ contacts, notes }` become `{ contacts, calendars, full_disk_access, automation }`. The `notes` flag carries forward as `full_disk_access`. PREFS_VERSION bumped from 1 to 2; migration happens transparently in `mergeDefaults` so existing preferences files upgrade on first read.
- **`setWindowOpenHandler` protocol allow-list.** The Electron `setWindowOpenHandler` now validates `details.url` against an allow-list (`http`, `https`, `mailto`, `x-apple.systempreferences`) before calling `shell.openExternal`. Closes a bypass of the IPC `brief:openExternal` allow-list — relevant once Inc 7 ships email HTML rendering. Pre-landing review finding, fixed before merge.
- **Apple Contacts Reconnect now opens System Settings on denied state.** The JS-side `requestContactsAccess` no longer short-circuits when status is `denied`; it falls through to the binding's `RequestAccess` which deep-links to Privacy & Security → Contacts via `OpenContactsPrivacyPane`. Before this, clicking Reconnect after a previous deny silently did nothing.
- **`classifyBySource` scaffolded.** New `src/index/classify-context.ts` returns `personal` for `apple-notes`, `ambiguous` everywhere else. Inc 7 extends this for Gmail email-domain rules; the module exists today so Notes routes correctly through the Tier 0 privacy gate.

### Fixed

- **Deterministic e2e for `apple-notes` backfill.** `e2e/increment-6-deep.spec.ts` now pins `BRIEF_NOTESTORE_PATH` to a guaranteed-missing path so backfill outcome doesn't depend on whether the developer's machine has granted FDA to Brief-Dev.app. Removes flake where the test's `getByRole('button')` resolved to "Disconnect" instead of "Connect" depending on host state.

## [0.6.0.0] - 2026-05-10

### Added

- **Increment 5: real LLM-generated Briefs.** The overview goes from "count of things" ("3 emails, 2 meetings") to "what it means" ("You and Kenji T. have had 1 recent interaction, focused on board prep"). A background worker drains a `brief_jobs` queue, calls the configured LLM, validates citation round-trip, and persists to the `briefs` table. The Increment-4 templater stays as the cold-cache fallback and as the trusted render-path on validator rejection.
- **Per-context LLM routing (Tier 0 / Tier 1 / Tier 2).** Tier 0 uses local Ollama (`llama3.1:8b` default); Tier 1 uses Anthropic Claude Sonnet 4.6; Tier 2 uses Claude Opus 4.7. Hard-coded privacy gates: `ambiguous` Content always stays on Tier 0 regardless of API key (CLAUDE.md core rule #5); missing `ANTHROPIC_API_KEY` silently downgrades requests; `BRIEF_LLM_PERSONAL_LOCAL=1` forces personal Content to Tier 0. Verified end-to-end with `/qa` against real Ollama and real Claude.
- **AI Mode chat surface from search.** The AI Mode card in the search dropdown is now a clickable button — click it to navigate to `/search?q=<query>&ai=1` and the answer auto-fires through the same per-context router. Inline answer state with tier + model footer shown to the user. Single-turn this increment; multi-turn history is deferred.
- **`brief:askAi` IPC.** Exposed on `window.brief.askAi({ question, context })`. Returns `{ ok, text, tier, modelId, inputTokens, outputTokens, durationMs }` or `{ ok: false, error }`. Defaults context to `ambiguous` so unscoped UI calls can never leak private data.
- **`.env` loader in the main process.** `process.loadEnvFile()` (Node 20.6+ built-in, no dotenv dep) at startup so `ANTHROPIC_API_KEY`, `BRIEF_LLM_TIER`, and the `BRIEF_LLM_MODEL_*` variants flow into `process.env` without needing shell exports. Shell vars take precedence; `.env` only fills missing keys. `.env_local_template` is checked into the repo as documentation.
- **Hourly Brief sweep backstop.** `enqueueAllBriefJobs` re-runs every hour to catch any entity whose hash drifted without an enqueue trigger. The partial index on `brief_jobs(status='pending')` dedupes pending entries cheaply.
- **`docs/INCREMENT_6.md`.** Cold-start brief for the next session (Gmail connector). Documents prerequisites, OAuth+`safeStorage` token storage, fixture-injection-via-`fetch` test strategy mirroring this increment's router seam.

### Changed

- **`brief:get*Brief` IPC handlers are now read-through caches.** Handlers in `src/main/index.ts` query the `briefs` table by `(entity_type, entity_id)`, return the cached row when `source_input_hash` matches the live Content set, and fall back to the templater + enqueue regeneration on cold cache or hash mismatch.
- **Backfill enqueues all entities for Brief generation.** `runBackfill` (in `src/index/orchestrator.ts`) calls `enqueueAllBriefJobs` after the upsert pipeline completes. Walks contacts, topics, groups, and any calendar event in the last 30 days; partial-index dedupe makes re-runs cheap.

### Fixed

- **`docs/INCREMENT_5.md` default model corrected to `llama3.1:8b`.** llama3.3 is 70B-only on Ollama; the 8B family is on llama3.1.
- **Tier 0 fallback + template-parrot test assertion.** `e2e/qa-real-llm.spec.ts` now asserts that `ollama:llama3.1:8b`-tagged Briefs do not byte-equal the templater's "N items in the last 30 days across M sources" output. Forcing function for the on-device prompt-tuning work tracked in TODOS.md as P3.

## [0.5.0.0] - 2026-05-10

### Added

- **Increment 4: Brief surface (template-rendered, no LLM yet).** Third magical-moment surface in template form. A `<BriefCard />` between header and Content list on every Contact / Topic / Group page; Home (`/`) is now "Today" with inline Meeting BriefCards for today's calendar events. By Topic / By Contact toggle filters the reference list. Overview text carries `{{cite:KIND:ID}}` placeholders that the renderer replaces with `<CitationChip />` JSX inline pills routing back to the cited entity. No LLM yet — that's Increment 5; the on-demand template path stays as the cold-cache fallback.
- **`/today` (Home) surface.** Today's calendar events from local-midnight to local-midnight, sorted ascending, each rendered with its own Meeting BriefCard. Empty state falls back to brand mark + nav links.
- **`/groups` and `/group/:id` routes.** Alphabetical Group list with locale-formatted counts; Group detail mirrors Topic detail with header + member rail + BriefCard + virtualized Content list. Sidebar nav now Today / Contacts / Topics / Groups / Debug.
- **`<BriefCard />` and `<CitationChip />` components.** `renderOverview` parses `{{cite:KIND:ID}}` placeholders with the same marker-split JSX pattern as `renderSnippet` from Increment 3 — no `dangerouslySetInnerHTML` anywhere. Chip labels are React text-escaped inside the chip; never re-tokenized. The toggle is a two-button segmented control with `aria-selected` state.
- **DB query module `src/db/briefs.ts`.** Four `getXBrief` composers (meeting / contact / topic / group) with templated overview text. `extractCitationIds(overview)` ↔ `citations` round-trip is the load-bearing invariant; 16 unit tests cover all four briefs across 12+ fixtures including the regression test for connector-supplied event titles containing `{{cite:` literals (which now strip safely before interpolation).
- **DB query module `src/db/calendar.ts`.** `listTodayEvents`, `getEvent`, `listEventAttendees`. Single LEFT JOIN through `event_contacts` resolves attendees in one query; rollup mapper folds rows per event with deterministic ordering (start_ts ASC, id ASC).
- **DB query module `src/db/groups.ts`.** Mirrors `topics.ts` exactly: `listGroups`, `getGroup`, `listGroupContent` (cursor-paginated, DISTINCT to avoid double-count when one Content row touches multiple group members), `listGroupContacts`. Transitive Content via `group_contacts → contacts → content_contacts → content`.
- **Pure time helpers at `src/shared/time.ts`.** `startOfTodayLocal` / `localMidnightMs` are DST-aware via `Intl.DateTimeFormat`. Spring-forward (23-hour day) and fall-back (25-hour day) tests prove the boundary math holds. Hoisted `Intl.DateTimeFormat` instances cached per IANA TZ.
- **Calendar timestamp re-anchor.** `reanchorCalendarEvents` in `src/connectors/seed.ts` shifts every seed calendar event so the earliest one lands at start-of-today-local on every load. Idempotent on re-run; guards malformed timestamps so backfill doesn't crash on bad data. Five new tests including a same-process two-backfill regression test.
- **10 new IPC channels** + typed preload bridge: `listTodayEvents`, `getEvent`, `listGroups`, `getGroup`, `listGroupContent`, `listGroupContacts`, `getMeetingBrief`, `getContactBrief`, `getTopicBrief`, `getGroupBrief`. ASCII handler diagram at the top of `src/main/index.ts` updated.
- **`docs/INCREMENT_5.md` cold-start brief** for the next agent shipping real LLM Briefs (Tier 0/1/2 router + background worker + read-through cache).
- **TODOS.md carries Increment 4 deferrals** with full context: Brief "Show all N" affordance when groups exceed 5 rows, CitationChip hover preview, Today refresh-on-tick, menu-bar (Tray API) revisit.

### Fixed

- **`{{cite:` injection guard on connector-supplied event titles.** Before this fix, a calendar event titled `Sync {{cite:topic:evil}}` would have its title interpolated raw into the Meeting Brief overview, making the renderer treat the literal `{{cite:topic:evil}}` as a citation placeholder. The composer now strips the `{{` opener (and only the opener — the chip label path is unaffected) before interpolation. Regression test in `src/db/briefs.test.ts`.
- **BriefCard pushed Virtuoso content list to 0 height** on contacts with tall briefs (Anna's seed: ~600px multi-group brief crushed `flex: 1; min-height: 0` to zero, Playwright reported the section as hidden, Virtuoso scrollHeight read as 0). Floor `min-height: 320px` on `.contact-content` / `.topic-content` keeps the list scrollable; the page itself takes over scrolling when the brief is tall. BriefCard is `flex: 0 0 auto` (no internal overflow-y) so it never intercepts pointer events on its toggle buttons.
- **`<ContentRow>` selector collision.** BriefCard's group rows render `<ContentRow>`, so `e2e/increment-1.spec.ts` tests 3-5 began hitting BriefCard rows before the Virtuoso list. Increment-1 selectors now scope to `.contact-content .content-row`.
- **`seed:anna-l` URL hardcoded in `e2e/increment-4.spec.ts`** — wrong because the orchestrator promotes connector IDs to canonical UUIDs. Tests now navigate via the `/contacts` list and click Anna's link (matches the Increment 1 pattern).
- **Citation chip + group hrefs un-encoded.** `topicChip` / `contactChip` and the BriefCard group headers now run entity IDs through `encodeURIComponent` before building the `/topic/:id` / `/contact/:id` href. Real-connector IDs containing `/`, `?`, `#`, or whitespace will route correctly when they arrive in Increment 6+.
- **Malformed `ev.start` / `ev.end` no longer crashes seed re-anchor.** `reanchorCalendarEvents` now skips rows whose timestamps don't parse instead of letting `new Date(NaN).toISOString()` throw.

### Changed

- **Home (`/`) is now the Today surface.** The previous Landing component (brand + tagline + nav links) is replaced. Empty-state Today still surfaces brand + Today / Contacts / Topics / Groups / Debug nav so the page never looks broken when the user has no events.
- **CLAUDE.md "Key files when building".** Added the Increment 4 modules (`time.ts`, `calendar.ts`, `groups.ts`, `briefs.ts`, `BriefCard.tsx`, `CitationChip.tsx`, `TodayPage.tsx`, `GroupListPage.tsx`, `GroupPage.tsx`, the seed re-anchor in `seed.ts`). New "Carry-overs" entries: Brief overview tokenizer pattern, citation token format, seed re-anchor.
- **`e2e/increment-0.spec.ts` and `e2e/qa-quick.spec.ts`** updated for the Home → Today shape change. Sidebar nav uses Debug link rather than the old `main a:has-text("debug page")` selector.

### For contributors

- 145 → 156 unit tests (+11). New suites: `time.test.ts` (11), `calendar.test.ts` (9), `groups.test.ts` (11), `briefs.test.ts` (16 — +1 regression test for `{{cite:` injection), `BriefCard.test.ts` (15). Existing `seed.test.ts` adds 5 (re-anchor + idempotency).
- 34 → 54 E2E tests (+20). New: `e2e/increment-4.spec.ts` (8 cases: Today surface, ContactPage BriefCard, toggle, CitationChip nav, GroupList alphabetical, GroupPage shape, TopicPage BriefCard mount, console error budget zero). All pass live in the Electron harness.

## [0.4.0.0] - 2026-05-10

### Added

- **Increment 3: Search across the index.** Third magical-moment surface. A persistent search input lives at the top of every view; type a query and see grouped results (Contacts, Topics, Content) with FTS5-ranked matches and `<mark>`-highlighted snippets. Type from Home → results render full-window at `/search?q=…`; type from any other view → results render in a dropdown anchored to the input. `Cmd+K` from anywhere focuses the input. First-result latency well under the 80 ms p95 budget on the seed dataset.
- **`/search?q=…` route.** Full-window results page that mirrors the dropdown's three-group layout. Empty `?q=` shows "Type to search"; URL syncs to whatever the user types into the SearchBar via a window-level `brief:search-query-change` event.
- **`brief:search` IPC handler** in [src/main/index.ts](src/main/index.ts), exposed through the typed `window.brief.search()` preload bridge with a `{ perGroupLimit?: number }` options object. Per-group default 8, capped at `MAX_LIMIT = 1000`.
- **DB query module `src/db/search.ts`** with `search(db, query, opts) → { contacts, topics, content }`. Three queries fanned out: LIKE on `contacts.display_name` and `topics.name` (small tables, no FTS overhead); FTS5 `MATCH` + `bm25()` ranking + `snippet()` for content body. Multi-token AND semantics across whitespace-split tokens. Empty query short-circuits with no DB call (verified via spy). 17 unit tests covering AND semantics, escaping, per-group cap, snippet markers, XSS regression.
- **FTS5 migration `002_search_fts.sql`** — contentless-external table mirrors `content.body / title / preview`, with INSERT/UPDATE/DELETE sync triggers and a one-time backfill for existing rows. `unicode61 remove_diacritics 2` tokenizer. 6 migration tests including idempotent re-open.
- **Cursor extraction.** `MAX_LIMIT`, `encodeCursor`, `decodeCursor`, and `MalformedCursorError` extracted to [src/db/_cursor.ts](src/db/_cursor.ts) so all read-side modules import from one source. `content.ts` and `topics.ts` re-export through it; existing 27 cursor-related tests stay green unmodified. Make-the-change-easy refactor before adding the search module.
- **Escape helpers** at [src/shared/node/escapeSearch.ts](src/shared/node/escapeSearch.ts) — `escapeLike`, `buildLikePattern`, `buildMultiLikePattern`, `buildFtsQuery`. Pure string functions used by the search query module; lives in `shared/` so both main and renderer bundles can import without dragging in better-sqlite3. 15 unit tests including LIKE special-char escape and FTS5 phrase quoting.
- **Top-bar shell layout.** Sidebar | (TopBar above Routes). The TopBar is mounted once at the App shell so the SearchBar input persists across route changes — typing on Home and auto-routing to `/search` does not re-mount the input or lose focus.
- **`<TopBar />` and `<SearchBar />` components.** SearchBar owns the input, debounces queries 50 ms before calling `window.brief.search`, broadcasts every keystroke as a `brief:search-query-change` event, dismisses the dropdown on Esc / click-outside / route change. Stale-result race guarded by `latestQueryRef` — out-of-order IPC responses can no longer overwrite newer results.
- **`<SearchResultsPanel mode="dropdown" | "full" />`.** Three result groups + collapsible AI Mode placeholder + Expand-to-full-window control (dropdown only). Same component renders both modes via the `mode` prop. Renders FTS snippets safely via the new `renderSnippet` helper.
- **`docs/INCREMENT_4.md`** — 520-line cold-start brief for the next agent shipping the Brief surface (template-rendered, no LLM yet). All six prerequisite decisions resolved, including the seed-timestamp re-anchor pre-step that blocks the "Today" surface from rendering empty on every fresh boot.
- **`TODOS.md`** P2 entry tracking the eventual content-row routing target (first participant or `/content/:id` once it exists).

### Fixed

- **XSS hardening on FTS snippets.** SQLite's `snippet()` does not escape HTML; if any connector body contains markup (Gmail HTML emails, Notion HTML blocks, etc.), the prior `<mark>` template would have made every search result an XSS vector. The DB layer now emits control-char markers (`U+0001` / `U+0002`) instead of literal `<mark>` tags. The renderer's new `renderSnippet` helper splits on those markers and wraps matches in real `<mark>` JSX elements — React text-escapes everything else automatically. `dangerouslySetInnerHTML` is gone from the search path. Two regression tests cover the XSS path: one at the DB layer asserting no `<mark>` appears in snippet output for a body containing `<script>`, one at the renderer layer asserting `<img onerror=…>` between markers stays text inside `<mark>`, never a JSX element.
- **SearchBar stale-result race.** Out-of-order IPC responses (older query resolves after newer one when typing slower than the 50 ms debounce) used to flash wrong results before the next keystroke corrected it. `latestQueryRef` guard now drops responses whose query no longer matches the current input.

### Changed

- **CLAUDE.md "Key files when building".** Added the Increment 3 modules (`_cursor.ts`, `search.ts`, `escapeSearch.ts`, `TopBar.tsx`, `SearchBar.tsx`, `SearchResultsPanel.tsx`, `SearchPage.tsx`) and the FTS5 migration. New "Carry-overs" section captures three durable lessons future agents need: snippet HTML safety pattern, `exactOptionalPropertyTypes` callback prop shape (`(() => void) | undefined`), and the `npm test` vs `npx vitest` ABI rebuild gotcha.
- **Shell CSS.** New `.shell__main` flex column wraps TopBar above Routes. Page-level `flex: 1; min-height: 0` propagates cleanly through the new ancestry — Increment 1+2 virtualized scrollers verified as non-regressed.

### For contributors

- 35 new tests added (89 unit total, was 81; 46 E2E total, was 34). Includes the renderer-side `renderSnippet` test covering the XSS fix path that the E2E spec doesn't reach.

## [0.3.0.0] - 2026-05-09

### Added

- **Increment 2: Topic view on seed data.** Second magical-moment surface visible. Open a Topic by name (e.g. "Q3 launch") and see every Contact who participated and every Content item across every source on one page — same per-source ContentRow variety as the Contact view, plus an editorial participant rail above the content list. First-paint p95 = 2.3 ms (budget 800 ms). Console error budget zero across all visited routes.
- **`/topics` route.** Alphabetical list of every Topic in the index with a `12 items · 4 people` count summary and `no items` empty-state. `.toLocaleString()` everywhere (QA-002 carry-over).
- **`/topic/:id` route.** Header (name + origin badge + count summary) + horizontal participant rail (32px Avatar + name caption, deterministic order: most-recent interaction DESC then displayName ASC) + virtualized Content list. Click a participant avatar → routes to that contact. Graceful "Topic not found" page for unknown ids.
- **DB query module `src/db/topics.ts`** with four pure functions: `listTopics`, `getTopic`, `listTopicContent` (cursor-paginated, reuses `encodeCursor`/`decodeCursor` from `content.ts`), `listTopicContacts` (capped at `MAX_LIMIT=1000` for IPC contract uniformity). Single GROUP BY across `topics → content_topics → content → content_contacts` computes content count, participant count, and last-interaction timestamp in one round-trip. 17 unit tests covering empty DB, alphabetical sort, count accuracy, unknown-id behavior, cursor round-trip, tied-timestamp tiebreak, dedupe, ordering, and out-of-range limit rejection.
- **4 IPC handlers** (`brief:listTopics`, `brief:getTopic`, `brief:listTopicContent`, `brief:listTopicContacts`) registered in the main process and exposed through the typed `window.brief` preload bridge. ASCII handler diagram at the top of `src/main/index.ts` updated.
- **Avatar component** extracted to `src/renderer/src/components/Avatar.tsx` (`{ name, uri, size?: 'sm'|'lg' }`). Replaces the inline monogram pattern previously duplicated in ContactListPage and ContactPage; the Topic participant rail is the third user. Output is byte-identical to the prior inline copies.
- **Toast primitive.** `placeholderOpenInSource(row)` in `src/renderer/src/lib/openInSource.ts` logs the deep-link URI **and** dispatches a `CustomEvent('brief:toast', { detail })`. A single `<ToastHost />` mounted at the App shell listens, renders one auto-dismissing toast bottom-right (~2 s), and replaces in place — no stacking on rapid clicks. Wired on both Topic and Contact ContentRow clicks so the "Open in source" affordance is visible everywhere even before per-connector deep-linking lands.
- **Clickable ContentRow.** `ContentRow` now accepts an optional `onClick?: (row) => void`. When present the row renders as a `<button>` with focus-visible styling so keyboard activation works without each call site re-implementing it. When absent it stays a presentational `<div>` (Increment 1 behavior preserved).
- **`docs/INCREMENT_3.md`** cold-start brief for Search overlay implementation. 271 lines, modeled on INCREMENT_2.md, with all six prerequisite decisions resolved (FTS5, top-bar input + Cmd+K, dropdown/full-window dual render, single IPC handler, cursor-helper extraction, recommended search semantics defaults).

### Changed

- **`docs/DESIGN.md` — Search surface.** Replaced Cmd-Shift-Space modal language with always-visible top-bar input + in-app `Cmd+K` focus + dropdown-or-full-window dual render. Updated five sections (lines 36-40, 64-65, 105-106, 151-154, 163-171) plus the component shelf to add `Top-bar search input` and `Search results panel`. Avoids the macOS Accessibility prompt on first run; keeps the search affordance discoverable without tutorial. Context chip + AI Mode answer marked as v1.x ships in Increment 5.
- **Topic-page origin badge.** Dropped the `topic-header__origin--{origin}` modifier suffix during pre-landing review (variants referenced undefined CSS classes; base `.topic-header__origin` style still applies).

## [0.2.0.0] - 2026-05-09

### Added

- **Increment 1: Contact view on seed data.** First magical-moment surface visible. Open a Contact and see every Content item across every source on one page, smooth scroll, first-paint p95 = 3.3 ms (budget was 800 ms). The "every tool on one page" claim is finally visual: 13 distinct source styles, per-source icon + accent color + timestamp format. Anna L.'s synthetic seed grew from ~5 items to ~1,200 across Gmail / Slack / iMessage / Notion / WhatsApp / Outlook / Dropbox / meeting transcripts.
- **`/contacts` route.** Alphabetical list of every Contact in the index with item count and monogram avatar fallback. Clicking a row routes to `/contact/:id`.
- **`/contact/:id` route.** Header (name, identifier rail, item count) + virtualized Content list via react-virtuoso. Cursor pagination (page size 100) loads more rows as you scroll past the bottom; held in component state, keyset on `(timestamp DESC, id DESC)`. Graceful "Contact not found" page for unknown ids — never an infinite "Loading…" spinner.
- **DB query modules** (`src/db/contacts.ts`, `src/db/content.ts`). Pure functions taking a `Db`, prepared statements only, no ORM. Single GROUP BY computes `lastInteractionAt` + `contentCount` for the contact list in one round-trip. `MAX_LIMIT = 1000` upper bound on every IPC handler that takes a `limit` param.
- **3 IPC handlers** (`brief:listContacts`, `brief:getContact`, `brief:listContactContent`) registered in the main process and exposed through the typed `window.brief` preload bridge. Renderer-facing types live in `src/shared/types.ts` so the renderer bundle never picks up better-sqlite3.
- **`scripts/seed/expand-anna.ts`** seed generator (deterministic LCG, idempotent via `expand-anna:` id prefix). Run `npm run seed:expand-anna` to regenerate. Anna's `contacts.json` entry gained source-tagged `source-id` identifiers for Notion, Confluence, Teams, and meeting-transcript so the orchestrator's participant resolver associates her per-source.
- **First-paint instrumentation** (`window.__briefFirstPaintMs`) consumed by Playwright across three navigations to assert p95 < 800 ms on every commit.
- **Sidebar shell** with `Contacts` and `Debug` nav links; HashRouter unchanged.
- **`docs/INCREMENT_2.md`** cold-start brief for the next agent picking up Topic View — same eight-section shape as INCREMENT_1.md, pins IPC shape, query reuse rules, Avatar extraction, and the `placeholderOpenInSource` helper for the deep-link affordance.

### Changed

- **`e2e/increment-0.spec.ts` updated** to reflect new seed counts (`content` is now 1,215; `contact_identifiers` is 41 after Anna's source-tagged additions) and the sidebar-wrapped landing page. Reload-seed idempotency timeout extended to 30 s for the larger seed.
- **`Increment 0` landing copy** replaced with a sidebar-wrapped page that links to `/contacts` and `/__debug`. The brand mark moved to the sidebar.

### Fixed

- **QA-001: contact header identifier rail leaked connector source-ids** (`seed:seed:anna-l`, `notion:notion-user-anna`, etc.) into the magical-moment surface. Filtered to `kind in {email, phone, handle}`. Source-ids stay in the DB as participant-resolution routing keys but never reach the UI.
- **QA-002: contact list item counts not locale-formatted.** Contact list rendered raw `1206 items` while contact detail rendered `1,206 items`. Routed both through `.toLocaleString()`.
- **Defensive fallback in `ContentRow`.** `SOURCE_STYLES[row.source] ?? SOURCE_STYLES.seed` so a future connector source not yet in the map degrades to the neutral seed style instead of crashing the row.
- **`listContentForContact` upper bound.** IPC accepts arbitrary numeric `limit`; capped at 1,000 to prevent a single call from pinning the renderer parsing thousands of rows.
- **Stale doc comment in `ContactPage.tsx`** referenced `performance.mark()` while the implementation uses `performance.now()`. Updated to match.

### Notes

- Per-increment cold-start briefs are now a documented pattern: every increment ships with its own `docs/INCREMENT_N.md` (Goal / What's already there / What to build / Carry-overs / DoD / Out of scope / Estimated effort) so a fresh agent can pick it up cold.
- Seed-tagged topics + content_topics already populate (7 / 21 rows); Increment 2's Topic view will read them directly. Topic auto-extraction stays out of scope until Increment 11+.
- Avatars are still monograms — `docs/DESIGN.md` calls for real-looking portraits as the magical-moment polish bar; bundling 12 license-clear images is queued in `TODOS.md` (P2).

## [0.1.0.0] - 2026-05-09

### Added

- **Increment 0 foundation.** First ship. End-to-end pipeline proven: synthetic seed JSON → SeedConnector → SQLite index → debug surface renders the 12 / 37 / 15 / 5 / 7 / 21 / 3 / 12 row counts.
- **Universal Connector interface** in `src/connectors/types.ts`. Every real connector (Increments 6+) implements the same `initialize / backfill / watch / exportToSeed` contract as the SeedConnector — guarantees Brief always runs in seed-only mode for demos and evals.
- **SQLite schema (11 tables)** for Contacts / Content / Topics / Groups / Briefs / brief_jobs, with COALESCE-based unique indexes that handle NULL identifier sources correctly. Migrations runner in `src/db/index.ts`.
- **Synthetic seed set** (`seeds/synthetic/`): 12 contacts, 15 content items, 5 calendar events, 7 topics, 3 groups. Hand-crafted with intentional weirdness (multiple identifiers per contact, mixed personal/work context, NULL-source iMessage handles) so Increment 1+ exercises real edge cases.
- **Electron + electron-vite + React shell.** Bootstrap opens DB → runs SeedConnector → opens BrowserWindow → renders Landing + `/__debug` debug page with row counts and a Reload-seed button. IPC plumbed via typed contextBridge (`window.brief.getStats / reloadSeed`).
- **Playwright E2E suite** in `e2e/increment-0.spec.ts`. 5 tests covering the Increment 0 acceptance criteria: launch, landing render, debug nav, all row counts, reload-seed idempotency. Drives a real Electron process via `_electron` API.
- **Day-0 documentation:** README with QA-tester runbook, CLAUDE.md with architectural rules, TODOS.md, and `docs/{PRODUCT,ARCHITECTURE,VOCABULARY,CONNECTORS,BUILD_PLAN}.md`.
- **Worktree-friendly setup:** `scripts/setup.sh` ensures `bun` on PATH and `scripts/postinstall.cjs` rebuilds native modules (`better-sqlite3`) for Electron's Node ABI on every install.

### Fixed

- **ESM preload + sandbox silent failure.** electron-vite emits an ESM preload bundle (`index.mjs`) because `package.json` is `"type": "module"`. Sandboxed preloads must be CommonJS — under `sandbox: true` the preload was running but `contextBridge.exposeInMainWorld` silently dropped, leaving `window.brief` undefined and crashing the renderer with `Cannot read properties of undefined (reading 'getStats')`. Caught by Playwright; smoke test missed it. Fix: `sandbox: false` (contextIsolation still enforces the boundary).

### Notes

- Increment 0 ships a regular `BrowserWindow`, not the menu-bar tray promised in `docs/BUILD_PLAN.md`. Tray surface is deferred to Increment 1 alongside the Pre-Meeting Brief popover layout. README documents this deviation under "What's NOT in Increment 0".
- `BRIEF_MODE=seed` is the only supported mode in this release. Real connectors arrive in Increment 6+.
