# Work through Inbox and Chat

Use **Inbox** to work through incoming messages and **Chat** to read a provider conversation over time. A single conversation can contain an older message that qualifies for Inbox, a newer reply that supplies context, and a draft that only you can see.

## Open the message that brought you to Inbox

1. Choose **Standard** for source Inbox membership or **Prioritized** for active priority matches followed by Always. Narrow the list by account or unread state if needed.
2. Open a conversation row. Prioritized previews the message that qualifies the row for its group. A sparkles icon marks an Assistant summary. Hover or focus the row to read the original wording. Standard can preview a newer held message. The reader selects the qualifying Inbox message and shows it in context.
3. Use **Previous Inbox message** and **Next Inbox message** to move among qualifying messages. Choose **Latest context** to jump to the newest held message. In mail, expand a body to read it. In Slack, open the reply summary for the original message to read its thread.
4. If you want to act later, distinguish **Unread** from **Done for now**. Unread is a local reading choice. Done clears a covered wait in Prioritized Inbox. [People and Inbox attention](./people-inbox) explains when a later message can bring the conversation back.

## Resume a conversation in Chat

Select the source and account in Chat, then open the conversation. Those Chat controls scope its list. The sidebar account mode also applies. A Slack channel timeline and a reply thread have separate destinations and drafts. In a thread, check the parent message before replying.

Use **Threads** for supported discussions and local follows. A thread card brings the original message together with recent held replies. Add a local favorite for a conversation you revisit. Global Search can also find held records across sources. Local favorites and provider stars have different effects. [Privacy and provider actions](./privacy)

Wait for a chat draft to show **Saved** before leaving. Return to its conversation or thread to resume it. If saving failed, keep the composer open and retry. The local draft is separate from imported conversation history. For account changes, attachments and uncertain delivery, see [Compose, send and recover](./compose).

If you reach the wrong message, use Back to return to the previous view. A missing reply may reflect the connected account, the held import window, or the source’s thread support. Check those before requesting a new import. Implementation details are in `docs/inbox.md`, `docs/chat.md` and `openspec/specs/chat-local-drafts/spec.md`.
