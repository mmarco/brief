# Work through Inbox and Chat

Use **Inbox** to work through incoming messages and **Chat** to read a provider conversation over time. A single conversation can contain an older message that qualifies for Inbox, a newer reply that supplies context, and a draft that only you can see.

## Use the reader

In a direct message or group DM, hover over a linked name in the header to see that person’s profile. You can also press Tab to focus a name. Select the name or press Enter to open the Contact.

WhatsApp photos and files appear without an empty-message notice. Select a photo preview to see the full image.

A WhatsApp album shows as one grid in Chat and in the Inbox reader, as in WhatsApp. The grid shows up to four photos or videos. When Brief holds more, the fourth tile shows **+N**, the number of other album items that are loaded. The caption shows once, under the grid. Select a tile to open it. Use **Previous item** and **Next item** to move through the album, and **Close preview** to close it. Each photo keeps its own star, reactions and reply: hover over its tile to see its actions. Albums that Brief imported before this update group after Brief reads the chat history again, one time. Chat feed cards, the Contact conversation and Ask still show each photo as its own message.

Choose **Expand reader** to give the conversation more room. Collapse it to return to the split view. Scroll the thread to read the entire email.

To remove a message from Brief, open **Show more** on that message and select **Delete from Brief**. Review the affected copies. Confirm only if you want to remove them. The original stays with the provider.

## Open the message that brought you to Inbox

1. Choose **Standard** for source Inbox membership or **Prioritized** for active priority matches followed by Always. Narrow the list by account or unread state if needed.
2. Open a conversation row. Prioritized previews the message that qualifies the row for its group. A sparkles icon marks an Assistant summary. Hover or focus the row to read the original wording. Standard can preview a newer held message. The reader selects the qualifying Inbox message and shows it in context.
3. Use **Previous Inbox message** and **Next Inbox message** to move among qualifying messages. Choose **Latest context** to jump to the newest held message. In mail, expand a body to read it. In Slack, open the reply summary for the original message to read its thread.
4. If you want to act later, distinguish **Unread** from **Done for now**. Unread is a local reading choice. Done clears a covered wait in Prioritized Inbox. [People and Inbox attention](./people-inbox) explains when a later message can bring the conversation back.

Read status covers today and the previous 29 calendar dates in your time zone across all Inbox sources.
If you choose a wider range, older messages stay visible without unread badges or read actions.
Brief checks source status during sync. Your choices in Brief take priority.

WhatsApp can report a count without identifying the unread messages. A chat can then disappear from
**Unread**. Use **All** to find it. Brief never guesses which messages the count refers to.

## Resume a conversation in Chat

Select the source and account in Chat, then open the conversation. Those Chat controls scope its list. The sidebar account mode also applies. A Slack channel timeline and a reply thread have separate destinations and drafts. In a thread, check the parent message before replying.

Open a contact from **Recent** to see the latest sent messages and replies in the same conversation. Select **Load older** to read earlier imported messages. A message that you send from Brief shows its state under it, for example **Sent** or **Not confirmed by WhatsApp**, until Brief imports it. A part that was not sent or not confirmed keeps its state after the import. A Slack reply in a thread shows its state under the reply in the thread.

Hover over or focus a person's name to see who it is. This works for senders, recipients, quoted senders and the title of a direct chat. [Use a Contact across sources](./contact) explains the card.

Use **Threads** for supported discussions and local follows. A thread card brings the original message together with recent held replies. Add a local favorite for a conversation you revisit. Global Search can also find held records across sources. Local favorites and provider stars have different effects. [Privacy and provider actions](./privacy)

Wait for a chat draft to show **Saved** before leaving. Return to its conversation or thread to resume it. You can also select **Drafts** in **New message** and choose the draft. If saving failed, keep the composer open and retry. The local draft is separate from imported conversation history. For account changes, attachments and uncertain delivery, see [Compose, send and recover](./compose).

## Work with saved Teams conversations

Brief updates read status in direct, group and meeting chats for the last 30 calendar days, even when no message arrives. Your choice in Brief takes priority. If you mark a chat unread in Teams, Brief shows the badge only when Teams identifies the message. Channel posts and replies without verified status stay visible without a source badge.

Teams works like the other chat sources. If Brief holds Teams history for your work account, select **People → Manage sources → MS Teams**. Teams conversations then show in Favorites, Recent and Show all with your other chats. Add a conversation to Favorites with the star. Select a reply count to open a thread. On a narrow screen, select **Back to channel** to return to the post.

Teams conversations are rows of the one Inbox list. They interleave by date with your mail and other chats. To see only Teams, open the Inbox source menu and select **Microsoft Teams** under Messaging. A chat message enters Inbox. A channel post enters Inbox only when it mentions you, or when it is a reply in a discussion that you follow or took part in. Open other channel posts from People. Select **Follow thread** to keep a discussion in **Inbox → Threads**. Select **Unfollow thread** to remove it. These choices are local to Brief.

Use **Search → Messages** to find saved text. A result opens the message in its conversation, and a reply in its thread. You can save a draft for the channel and a separate draft for each thread. Wait for **Saved in Brief** before you leave. Select the draft in **Inbox → Drafts** to resume it. Ask can find saved text and open a cited reply in its thread. A citation becomes unavailable if the message changes or you lose access.

In **Settings → Microsoft**, review the Teams row for your work account. Teams starts off. The history window and selected conversations apply only to Teams. Connect Teams to import the selected conversations back to the start of the history window. Brief first saves what the Teams web client holds, then asks Teams for older pages of each selected conversation that is not complete. The row shows **Connected** when every selected conversation is complete. Until then it shows **Partial history** with the number of conversations that are not complete. To ask Teams for older pages, Brief reloads Teams in its own browser and opens your own self-chat ("You"). That can mark your notes-to-self chat as read. Brief opens no other conversation. If delivery is uncertain, check Teams before you send another copy. <a href="./diagrams/teams.html" target="_blank" rel="noopener">See how the Microsoft account is shared</a>.

If you reach the wrong message, use Back to return to the previous view. A missing reply may reflect the connected account, the held import window, or the source’s thread support. Check those before requesting a new import. Implementation details are in `docs/inbox.md`, `docs/chat.md` and `openspec/specs/chat-local-drafts/spec.md`.
