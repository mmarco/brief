# Compose, send and recover

Before writing, check the sending account and destination. Two conversations with the same display name can lead to different accounts or recipients. For a Slack thread reply, open the thread on the original message. For mail, review **To**, **Cc**, **Bcc**, the subject and each attached file before Send.

## Format a draft

Use the formatting buttons to see the result as you type. Slack and WhatsApp show the formats each supports. Select **Edit source** to inspect the markers. Choose **Show formatting** to return. Email uses its own rich text editor. Teams, Messages and SMS use plain text.

## Know where the draft lives

| Situation | What to expect |
| --- | --- |
| Chat draft | Brief keeps prepared text and staged files locally for that source, account and conversation. Once saved, you can leave, return and resume the draft. Discard removes the preparation. |
| Chat draft in New message | Select **Drafts** in **New message** to see your chat drafts, newest first. Choose one to continue it in the same composer. A reply draft opens in its own conversation with its quote. Opening a draft does not send or change it. |
| New email | **New message** starts blank. Brief saves the draft and its attachments locally. |
| Draft already at the provider | Open it from **Inbox → Drafts** to copy it into Brief once. Reopen the same draft to resume your Brief copy. Edits to the copy stay in Brief. |

Check the recipients and attachments before you select **Send**. Brief immediately verifies the saved message and starts sending it. You cannot undo the send. This applies to new messages, replies, Reply All and forwards, including replies from Inbox and Contacts. The action row shows progress. Quitting normally lets a pending send finish.

## Send a new chat message

New message uses one simple composer for WhatsApp, Messages, Slack and Teams. It shows **Send via**, **To**, your message, one chip for each attachment, the actions and the save status, for example **Saved locally**.

1. In **Send via**, select the account.
2. In **To**, select the destination.
3. Write the message.
4. Attach files if necessary. Each chip shows the file name and size. Select **Remove** to take a file off. If WhatsApp sends a file as a document and not as a photo or video, its chip shows **Sends as document**.
5. For Messages, check the service beside **Send**, for example iMessage or SMS.
6. If **Send** is not available, read the line beside it. The line tells you what to correct.
7. Select **Send**.

After the message leaves Brief, New message opens the normal conversation. Brief does not wait for the next import. The conversation shows the message with its state under it, and Brief imports that conversation at once. For a new Messages recipient, New message shows **Sending…** until Messages shows the chat. If no part of the send left Brief, the draft stays in New message with **Retry**. A new email opens its sent thread after Brief imports the sent message.

## Read the outcome before trying again

<DiagramFigure name="send-outcomes" title="After an explicit send" :height="336" />

For a chat message, the state shows under the message in the conversation: **Sending…**, **Sent**, **Not sent** or **Not confirmed by** the source, for example **Not confirmed by WhatsApp**. Use the actions under the message. **Dismiss** hides a part that was not sent or not confirmed. It does not delete, send or cancel anything. While a part stops its draft from sending, the part stays in the conversation and offers no **Dismiss**. Only messages that you sent after this update show a state.

- **Not sent.** Brief has evidence the attempt failed before sending or the provider definitely rejected it. Correct the reported issue, such as a missing permission. Use the retry action offered for that attempt.
- **Accepted by provider / Sent confirmed.** Acceptance means the provider took the request. For Gmail, Brief checks the sent message directly, even while the composer is open. The message appears in Inbox’s Sent view after the next sync. Neither status establishes that the recipient read it.
- **Outcome unknown / Delivery uncertain.** The request may have reached the provider. Check the existing attempt or source conversation first. For an email with an unknown outcome, **Check again** looks for evidence without resending. For a chat message, **Check** looks for that attempt. **Send again…** creates another attempt and can produce a duplicate, so Brief asks you to accept that risk first. Restarting Brief does not automatically resend it.

An iMessage or WhatsApp send with multiple parts can have different outcomes for its text and files. WhatsApp sends text before files as separate parts of the same Send action. Inspect each part before you decide whether anything still needs to be sent. If a send stops before its last part, select **Send remaining** or **Cancel remaining** under the message. Brief does not dispatch a second time for an uncertain part. If an action is missing, check the selected source and account permissions. The supported controls differ between email, Slack, WhatsApp and Messages.

See [privacy and provider actions](./privacy) for provider writes and [source troubleshooting](./source-help) for account problems. The checkout contracts include `openspec/specs/email-compose/spec.md`, `openspec/specs/slack-text-sending/spec.md`, `openspec/specs/whatsapp-sending/spec.md` and `openspec/specs/imessage-sending/spec.md`.
