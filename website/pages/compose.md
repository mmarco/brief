# Compose, send and recover

Before writing, check the sending account and destination. Two conversations with the same display name can lead to different accounts or recipients. For a Slack thread reply, open the thread on the original message. For mail, review **To**, **Cc**, **Bcc**, the subject and each attached file before Send.

## Know where the draft lives

| Situation | What to expect |
| --- | --- |
| Chat draft | Brief keeps prepared text and staged files locally for that source, account and conversation. Once saved, you can leave, return and resume the draft. Discard removes the preparation. |
| Email draft | Brief saves its private revision first. An eligible draft can autosave to Gmail, Outlook Mail or iCloud Mail (Apple Mail) after two seconds without typing. The save status distinguishes the local revision from a confirmed provider draft. |
| Draft edited in the provider app | Brief pauses autosave and sending when it detects a conflict. Inspect both versions. Load the provider version if that is the one to continue. Preserve your Brief edits with the offered copy option when needed. |

Email **Send** binds the reviewed revision and starts a five-second Undo period. Choose **Undo** during that period to leave the draft unsent. Editing during the delay also cancels the pending dispatch. Quitting normally during that countdown can let the send finish. Use Undo if you want to stop it. Chat composers show the controls supported by their source and target.

## Read the outcome before trying again

<DiagramFigure name="send-outcomes" title="After an explicit send" :height="336" />

- **Not sent.** Brief has evidence the attempt failed before sending or the provider definitely rejected it. Correct the reported issue, such as a missing permission. Use the retry action offered for that attempt.
- **Accepted by provider / Sent confirmed.** Acceptance means the provider took the request. For Gmail, Brief checks the sent message directly, even while the composer is open. The message appears in Inbox’s Sent view after the next sync. Neither status establishes that the recipient read it.
- **Outcome unknown / Delivery uncertain.** The request may have reached the provider. Check the existing attempt or source conversation first. For an email with an unknown outcome, **Check again** looks for evidence without resending. On Slack, **Check delivery** looks for that attempt. **Send again** creates another attempt and can produce a duplicate. Restarting Brief does not automatically resend it.

An iMessage send with multiple parts can have different outcomes for its text and files. Inspect the individual parts before deciding whether anything still needs to be sent. If a composer lacks an action, check the selected source and account permissions. The supported controls differ between email, Slack, WhatsApp and Messages.

See [privacy and provider actions](./privacy) for provider writes and [source troubleshooting](./source-help) for account problems. The checkout contracts include `openspec/specs/email-compose/spec.md`, `openspec/specs/slack-text-sending/spec.md`, `openspec/specs/whatsapp-sending/spec.md` and `openspec/specs/imessage-sending/spec.md`.
