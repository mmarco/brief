# Microsoft Teams

Use the Teams row under a Microsoft work account. Outlook Mail and Teams use the same Brief browser profile. They keep separate feature tabs, selections, checkpoints and health states. A Teams failure does not reset Outlook.

A received message can supply its own read flag. Without an individual flag or your choice in Brief,
an unread count cannot identify a message. Brief does not open someone else's chat to obtain status.

## Select saved conversations

1. Open **Settings → Microsoft**. Select a work account.
2. Choose an import window. Select **Import all chats and channels** to include the available catalog. To limit the import, open **Choose chats and channels**. Search the saved catalog by name. Select individual conversations and then select **Connect** or **Reimport**.
3. Check the Teams status. **Importing** shows current activity and the saved coverage count. **Connected** means that each selected conversation reached the start of the import window or its first message. **Partial history** shows the conversations that are not complete. If Brief schedules another pass, the row shows the time until the next check. Select **Reimport** to continue now.
   NOTE: If the status says that Brief reads only the messages that Teams has already loaded, the unread-position check has not passed on this account. Brief then saves only the messages that the Teams web client holds.
4. To stop a running import, select **Pause**. To disconnect, choose whether to keep or delete the saved Teams data.

Brief keeps the last successful import time separate from the current pass. A new pass can show **Importing** after an earlier interruption. A page limit can leave partial history with saved checkpoints. A stopped pass does not erase saved messages or change unread evidence.

Before reading the cache, Brief starts listening for membership evidence and opens Teams. The profile button and the membership response can arrive in either order. Both must arrive within the [browser startup window](../designs/browser-session-sources.md#sign-in-repair-sign-ins-and-limits). A timeout in the local log identifies the step, such as `member-navigation`, `member-avatar`, `member-response`, `member-body` or `member-document`.

If the Teams profile control times out during cache import, Brief checks the identity again once. It stops if it cannot verify the same account. Settings shows the next scheduled check when one is available. After a check succeeds, Settings clears the interruption. The local log retains the failure until log rotation. Look for `[source-import]` and `[teams-history]` to identify the stage and reason. These entries exclude account identifiers and provider content.

## Read status in Teams chats

Brief checks direct, group and meeting chats during the normal cache pass. It compares the signed-in member's position before and after the content read. Both samples must agree on the latest message, read flag, position and bookmark.

The first value of `properties.consumptionhorizon` identifies the last read message. Brief checks the original time against the numeric message ID. It checks saved incoming messages through the latest verified ID, including those absent from the cache batch. The check covers today and the previous 29 local dates within the import window.

Brief checks the newest 10 incoming messages in each verified chat first. Each pass then checks up to 250 older messages across the account. The next pass obtains fresh evidence and continues from the saved message key. This checkpoint is separate from content and history.

**Mark as unread** can leave the position unchanged. Brief accepts a matching sequence and a bookmark exactly 1 millisecond before the latest message when the chat flag changes to unread. A zero bookmark clears the mark. A flag or count alone cannot identify the message.

Local choices take priority. Missing or unstable evidence preserves prior verified status until expiry. Brief infers no status for channel posts or replies. The status check opens no conversation and sends no read marker. See [Teams validation](../validation/teams.md).

## How Brief reads Teams history

Each import has 2 passes (import-full-teams-history).

1. The cache pass reads the messages that the Teams web client holds in Brief's browser profile. It gives the conversation catalog and the recent messages.
2. The history pass reads the older pages of each selected conversation that is not complete. It runs only when such a conversation exists.

The history pass does these steps in the signed-in Teams page of Brief's own browser profile:

1. It clears the IndexedDB, the Cache Storage and the service worker of the Teams origin. Cookies and local storage stay, so the sign-in stays.
2. It loads Teams again. The Teams client then syncs its local store again, which takes about a minute.
3. It opens your own self-chat ("You") through the people search. A cold Teams page sends its own request to the Teams message service only after this step.
4. It observes that request and sends it again in the page as a read of 1 conversation, then of its older pages.

Each conversation keeps its own saved position. An interrupted import continues from that position. Before the first history read on an account, Brief checks that a read leaves the unread position of a conversation unchanged. Without that check, Brief sends no history request.

CAUTION: The history pass clicks in the Teams interface of Brief's browser profile: the search box and the "(You)" result. Opening the self-chat can mark your own notes-to-self chat as read. Brief opens no other conversation, and Brief's own requests are reads only. If the people search shows no unique "(You)" result, Brief clicks nothing and reports partial history.

## Teams in Chat, Inbox, Search and Ask

Teams is a normal source of Brief (unify-teams-shared-surfaces). It has the source kind `teams` and one source account for each Microsoft work account. Each saved Teams message is one source record. Migrations 127 and 128 moved the saved Teams data to this model ([migration history](../migrations.md)).

- **Chat.** In People, select **Manage sources → MS Teams**. Teams conversations show in Favorites, Recent and Show all with the other selected sources. Open a saved channel and select the reply count to read its thread. The post and each reply thread have separate drafts. The reader never sends a read marker on open. See [Chat](../chat.md).
- **Inbox.** The Inbox source menu lists Microsoft Teams under Messaging, with its counts. Teams rows interleave by date with the other sources in the one Inbox list. A chat message enters Inbox. A channel message enters Inbox only for a verified mention, or as a reply in a discussion that you follow: you follow it in Brief, or you sent or were mentioned in a message of it. See [Inbox](../inbox.md#saved-teams-conversations).
- **Local choices.** Brief keeps one star, Favorite, draft and follow store for all chat sources. Teams uses the same stores as Slack, WhatsApp and Messages.
- **Search and Ask.** Search and Ask find Teams messages through the shared search index. A search hit opens the message in its conversation. A reply opens in its thread. [Ask](../ask.md#teams-citations) cites each saved revision by its Teams citation ID.
- **Contacts.** Brief resolves a Teams sender to a Contact by the sender's verified email. A verified address that no Contact holds becomes a Contact, as for Slack. The first launch after this change walks Contact recognition again for every source. See [Contacts](../contacts.md#teams-participants).

## Limits

- A message that only the history pass reads has no mentions, files or reactions. No recorded shape of the history answer names these fields. A channel message of this kind therefore enters Inbox only as a reply in a discussion that you follow, not for a mention. A message that the cache pass saved keeps its mentions, files and reactions when the history pass reads it again.
- A conversation that Teams refuses, that returns an unexpected answer or that Teams slows down 5 times in a row stops for the run and keeps its position. Brief tries it again after 1 hour, then after 2, 4 and up to 24 hours. A change of the selection or of the import window tries it again at once.
- Each history pass makes the Teams client in Brief's browser profile sync again. Your own Teams app and other browsers do not change.
- Knowledge lists filenames that the Teams cache supplies. These entries have no local copy or download action. Links in message text do not create file entries.
- Teams has no per-source message rules in Attention rules. Sender settings and conversation rules apply.
- Reactions stay on the Teams message toolbar.
- The Teams composer is still its own component inside the shared composer frame.
- Teams supplies no mute evidence. Mute shows as unsupported.

## Check message actions

Main checks the account generation and destination before dispatch. A channel action requires an existing team and channel. A reply also requires the original post. Only a verified author can edit or delete a message. Deletion requires confirmation. Channel and membership administration are outside this source.

A file upload and a message send have separate attempts. Confirm the upload before it starts. An uncertain attempt blocks automatic repetition. Require provider evidence for the exact effect before clearing a pending attempt.

The development fixture exercises actions on synthetic records. The native adapter supports plain text in selected existing chats, channel posts and replies. For edits and deletions, it checks the saved author and revision against the selected message and checks the native row ID, text and controls. A click leaves the action pending until Brief can verify the result. Live channel writes still require a test channel. New chats, mentions, files, reactions and read changes have controlled coverage only. See [Teams validation](../validation/teams.md) for the evidence for each operation.

## Automatic body recovery

A normal check reads the available cache for selected conversations. Brief keeps recognized Unicode emoji from inline images without loading those images. It ignores arbitrary image labels.

At the same Teams revision, Brief compares the old conversion with the stored text. If the text and message identity match, Brief can save the corrected body on the same record. Earlier citations retain their versions. Messages outside the available cache can remain incomplete.

The converter accepts one Unicode emoji sequence. For a Teams static emoticon with the Skype Emoji type, it also accepts paired emoji and the known smile asset with a matching identifier and path. A missing alternative on a different image cannot supply text. Brief does not need to download the Teams catalog for these forms.
