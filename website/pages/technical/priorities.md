# Define priorities and match Inbox messages

A priority describes an outcome you care about. Suppose a team sends daily updates about Orchid, but the contract is waiting for your approval. Write **Get the Orchid contract signed**. With matching enabled, Brief can bring the approval request forward in Prioritized Inbox even when a newer update mentions Orchid too. You can still read the broader conversation in Standard Inbox.

Your priority list belongs to the local profile. You can edit it offline. Matching messages against that list uses a network service as described below.

<DiagramFigure name="priorities" title="Which priorities are active?" :height="348" />

## Define a priority

1. Open **Priorities** and type the statement in the new line of a quadrant. Choose **Urgent and important**, **Important and not urgent**, **Urgent and not important**, or **Neither**.
2. Press Enter to save it. A profile holds up to 20 priorities, each 1–200 characters long. Drag a priority to change its quadrant or rank.
3. Select **Today** to give a priority focus. Priorities in either important quadrant are already active. A Today mark activates a priority in either of the other two quadrants as well. Today marks stay set until the user clears or resets them.

## What the matcher reads and sends

Matching uses the AI vendor selected in **Settings → Search and Assistant → AI provider**, the same vendor that answers Ask. Under **Inbox priority matching**, choose the vendor's **Matching model**. On OpenRouter only, also choose a **Shortlist model**. The default Shortlist model is Voyage 2.5 Lite, and OpenRouter's default Matching model is Jev. A cloud vendor needs its key saved in Settings, the matching switch on and **Allow background matching**. On a new profile, both start on. An environment-only key does not start background matching. Ollama needs no key and sends nothing off the device. Opening Priorities and editing the local list need no model.

The matcher considers eligible incoming messages from the last 14 local calendar days. On OpenRouter, the Shortlist model ranks the full eligible set separately for each active priority, with unread and newest messages winning equal-score ties. On every other vendor, there is no ranking: the messages keep their order, unread first, then newest. Position 1–40 enters the first wave and position 41–80 enters the second. The selected targets then receive conversation-aware classification against every active priority. A score of **0.5 or higher** counts as a match. Earlier matches remain visible while the new run finishes. A complete negative can remove a match only when the target ranks within 80 for that same priority. A missing or invalid answer preserves the earlier match.

On OpenRouter, the Shortlist model receives each active priority query and eligible message documents. The Matching model receives the selected targets, active priorities and permitted earlier context. A document uses up to 2,400 characters of target title or chat name, body or preview, and participant details. OpenRouter and LLM API can forward requests to the model company. If the Shortlist model cannot score the whole eligible set within its supported request limit, Brief keeps stored matches and reports the limit. It does not publish a partial shortlist.

For a Slack reply such as “Does that include Juniper?”, earlier messages can identify what Juniper needs to support. Under **Inbox priority matching**, enable **Use earlier Slack messages for matching** to send that context. Brief can send up to 20 earlier messages from the same thread or unthreaded one-to-one DM within the preceding 168 hours. **Include my sent replies** allows your own earlier turns. Both settings start on for a new profile. An upgraded profile keeps its choices. Brief scores only the incoming target. Changing these settings rechecks eligible Slack targets, including previously unmatched replies.

## How a match changes Inbox

Prioritized Inbox shows waiting rows immediately. On every vendor except Claude, the vendor's Ask model can summarize longer messages from the accepted page in batches by priority. Each batch appears when it is ready. The first page restores saved summaries after a restart. A change to the message text or selected summary model triggers a new summary. Single lines of up to 120 Unicode characters stay in the sender's words. A narrow Inbox pane uses compact wording so the summary fits beside the sparkle. Widen the pane to see the detailed version when available. Hover or focus the row to see one line of original wording. Open the conversation to read the full message.

Suppose **Get the Orchid contract signed** is in **Neither**. Mark it **Today** to make it active. Brief selects eligible messages for that priority and classifies them. Moving an active priority within the active set changes display order without another model request. Editing its wording invalidates its previous answers so the matcher can evaluate the new question.

When you return from Priorities, Inbox shows ranking progress on OpenRouter, then the number of messages checked. It uses results already stored. Each new match can appear while other messages are still being checked. Syncs and restarts reuse complete decisions for the same model, priorities, target and supplied conversation context.

Under **Needs your attention**, Today-marked priorities come first, followed by the other urgent and important priorities, then the other important priorities. A conversation that qualifies for several groups appears once in the highest-ranked applicable group. **Always** collects conversations that qualify through that attention rule and have no active priority match.

Select **Show done items (N)** in a group heading to see its completed conversations directly below the heading. Select **Hide done items (N)** to collapse them. The count updates when you mark a conversation done or undo it.

To follow a sender from identity review to a Prioritized Inbox section, see [People and Inbox attention](../people-inbox).

The priority definitions and ranks live in `src/db/inbox/priorities.ts`. The matching answers are in `src/db/inbox/priorityAnswers.ts`. Main schedules model calls in `src/main/priorities/priorityMatcher.ts` and `rankedSession.ts`. See `docs/priorities.md` for the matching fixture, day reset and retry behavior.
