# Define priorities and match Inbox messages

A priority describes an outcome you care about. Suppose a team sends daily updates about Orchid, but the contract is waiting for your approval. Write **Get the Orchid contract signed**. With matching enabled, Brief can bring the approval request forward in Prioritized Inbox even when a newer update mentions Orchid too. You can still read the broader conversation in Standard Inbox.

Your priority list belongs to the local profile. You can edit it offline. Matching messages against that list uses a network service as described below.

<DiagramFigure name="priorities" title="Which priorities are active?" :height="348" />

## Define a priority

1. Open **Priorities** and type the statement in the new line of a quadrant. Choose **Urgent and important**, **Important and not urgent**, **Urgent and not important**, or **Neither**.
2. Press Enter to save it. A profile holds up to 20 priorities, each 1–200 characters long. Drag a priority to change its quadrant or rank.
3. Select **Today** to give a priority focus. Priorities in either important quadrant are already active. A Today mark activates a priority in either of the other two quadrants as well. Today marks stay set until the user clears or resets them.

## What the matcher reads and sends

Matching uses the AI provider chosen in **Settings → Search and Assistant → AI provider**, the same provider that answers Ask. It needs a provider with decision models (LLM API, OpenRouter or OpenAI), that provider's key saved in Settings, and the Priority matching switch on. The decision model is chosen in the same tab and lists only models that answer decisions. Anthropic and Bonsai have no decision models, so matching is off with them. Opening the Priorities page or writing a local list requires none of this.

The matcher considers eligible incoming messages from the last 30 days. For one candidate, it sends up to 2,400 characters of title or chat name, body or preview, and participant details. It asks whether acting on that message moves each priority forward, including priorities that are currently inactive. A score of **0.5 or higher** counts as a match. A missing answer leaves that priority unanswered.

## How a match changes Inbox

Suppose **Get the Orchid contract signed** is in **Neither**. A message can match it without creating an active priority group. Mark it **Today**, and the next Prioritized Inbox read can use the saved match. Moving a priority, changing its rank or toggling Today reuses existing answers. Editing the priority's wording invalidates its previous answers so the matcher can evaluate the new question.

Under **Needs your attention**, Today-marked priorities come first, followed by the other urgent and important priorities, then the other important priorities. A conversation that qualifies for several groups appears once in the highest-ranked applicable group. **Always** collects conversations that qualify through that attention rule and have no active priority match.

Select **Show done items (N)** in a group heading to see its completed conversations directly below the heading. Select **Hide done items (N)** to collapse them. The count updates when you mark a conversation done or undo it.

To follow a sender from identity review to a Prioritized Inbox section, see [People and Inbox attention](../people-inbox).

The priority definitions and ranks live in `src/db/inbox/priorities.ts`. The matching answers are in `src/db/inbox/priorityAnswers.ts`. Main schedules model calls in `src/main/priorities/priorityMatcher.ts`. See `docs/priorities.md` for the matching fixture, day reset and retry behavior.
