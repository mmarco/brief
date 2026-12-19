# Review people and understand Inbox attention

People opens on **All contacts** even when reviews are waiting. **Review** shows identity decisions. **Attention rules** controls how messages reach you.

## Compare similar names

1. Open **People → Review → Possibly the same person**. You can also choose **Review matches** on a Contact to open that person's group.
2. Compare the addresses, numbers and sources. Brief can suggest names with different accents, reversed order or an omitted middle name.
3. Select the Contacts that belong together. Choose **Review merge**.
4. Check which profile will remain. Confirm the merge.

The other Contacts stay separate. **Keep all separate** dismisses this group. **Skip for now** leaves it in Review. Brief keeps earlier merges. Your source address books stay unchanged.

## Review a new sender

Open **People → Review**. **New senders** includes undecided unknown people with a held incoming Direct message in the last 30 days. A suggested name that matches exactly one known Contact goes to **Possibly the same person**. **Suggested group** holds group proposals for review.

Check the identifier, the source of the suggested name and the latest held message. You can open the conversation before deciding.

| If you recognize… | Choose | Result in Brief |
| --- | --- | --- |
| A person you want to add | **A person I know** | Confirm the name, optionally choose a group, check the displayed attention level, then choose **Add to People**. |
| Another address or handle for an existing Contact | **Someone I already have** | Select and confirm the Contact. Brief merges the identity into that person. |
| An automated sender | **A service, not a person** | Brief classifies the sender as a service. |
| A sender you want to keep quiet | **Nobody I need to hear from** | **Keep muted** saves a personal Never choice. |

**Skip for now** advances without changing the Contact or the queue count. **Undo the last decision** is available for supported decisions during the same visit. The source address book and messages stay unchanged.

## Trace a conversation in Prioritized Inbox

A Contact can inherit attention from Favorites, a group, or the Services or Everyone else default. A personal Contact override takes precedence. Unknown senders default to **Never**. Check the effective setting before changing a whole group. Inbox also considers the conversation and applicable message-type rules.

Hover or focus a sender's name in Inbox to open their card. Choose **View profile** on the Contact card. When you open a profile from a conversation, the reply box prefers a unique direct destination on the same account. Check the recipient before you send. The card shows the source and account together below the name. Only **View profile** opens the profile. For 1 eligible Contact, **Attention rules** offers **Always**, **By priority** and **Never**. **Reset** appears beside the heading only after a personal override. A shared identity gives each holder a profile link without an editable rule. An unavailable profile has no link. A sender that no Contact holds shows **Find in People** in place of **View profile**. If the target message matches priorities, **Matched priority** lists them and marks a Today priority with **Today:**. The help stays closed until you open it. Opening the card does not mark the conversation read.

<DiagramFigure name="inbox-attention" title="Where an incoming message appears" :height="348" />

| What you see | Why it can appear there |
| --- | --- |
| **Muted by rule** | An effective Never on the sender, conversation or applicable type vetoes promotion, even if another rule says Always. |
| **Needs your attention** | An eligible incoming message is waiting. It may have an unanswered Always reason, or it may match an active priority while matching is enabled. A covering Done mark clears that wait. |
| **For your information** | An eligible, unmuted message has no current wait. **By priority** alone creates no wait. |

For example, a reply later in the same conversation can settle an Always wait. If the incoming message also matches an active priority, the priority wait can continue after the reply. Choose **Done for now** when you have handled the conversation. A newer incoming message can qualify again. The rules preview counts all three classifications. Needs your attention groups waiting conversations by active priority, followed by Always. A message-type Always rule alone sends an eligible conversation to For your information. Open For your information or Muted by rule at the bottom of Prioritized Inbox to see those conversations. Standard Inbox, source read state and message retention follow their own rules.

For Today marks and model matching, see [Define priorities](./technical/priorities). The detailed rules are in `docs/contacts.md`, `docs/inbox.md` and `openspec/specs/people-review/spec.md` in the checkout.
