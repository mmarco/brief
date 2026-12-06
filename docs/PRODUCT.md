# Brief product vision

<!-- impeccable:product-schema 1 -->

## Positioning

Brief is a local-first inbox + assistant built around two everyday questions. *Where did we leave things?* And, with more coming in than you can read, *which conversation needs me now?*

A colleague sends revised contract terms by email, then asks in chat whether they can sign. The terms and the question sit in different places. The question itself is easy to miss among routine updates. Bringing both into one Inbox solves only part of the problem. If your priority is to get the contract signed this week, the request for your approval deserves an early look. You need the earlier exchange to give a good answer.

That is the job of a relationship assistant. Let people say what matters to them, help them notice the conversations that move it forward, and put the evidence within reach. The user decides what to do.

## Who it serves

Brief is for people whose conversations regularly cross accounts and apps. A project lead may work with the same collaborator across two organizations. A family member may send a date by text and the travel details by email. In both cases, reconstructing the conversation takes time and makes it easy to overlook a promise.

## What ships now

| When you need to… | What Brief gives you today |
| --- | --- |
| Pick up a conversation | Open a Contact to see imported exchanges across sources and the next known calendar event with that person. Ask a follow-up from their page, or choose an available account and channel to reply. [Contact guide](../website/pages/contact.md) |
| Work out who needs an answer | Set attention rules for people and conversations. Define priorities in your own words. If you enable matching, qualifying incoming messages can appear under the priority they serve. Mark a conversation **Done for now** when you have handled it. [People and Inbox attention](../website/pages/people-inbox.md) |
| Recover a decision or a shared file | Search by keyword or, with local embeddings enabled, by meaning. In Knowledge, open an attachment’s source message to see why it was shared. Ask can answer across imported records and cite the evidence it used, including a saved excerpt you can inspect later. [Knowledge](../website/pages/knowledge.md) · [Ask and saved evidence](../website/pages/ask-evidence.md) |

## Where Brief needs to go

**When the Inbox is full.** Today, Brief can group eligible conversations under an active priority. The harder test is whether you can trust that view enough to stop scanning every channel. Can you tell why a message surfaced, notice when the filter missed an important request, and change what gets your attention as your priorities shift? Judge improvements by the consequential messages people catch and the unnecessary interruptions they avoid.

**Before a meeting.** Today you can open the next event on a Contact and ask what you last discussed. You still have to assemble the context yourself. The goal is to arrive at a one-to-one knowing what changed since the last conversation and which question you promised to answer. A useful preparation view would put those few exchanges within reach and let you check each one.

**Across a subject.** Search and Ask can recover a discussion from a phrase you remember. The harder case is returning to a project weeks later, after the participants, terminology, or decision have changed. Explore a way to revisit the people, decisions, and files behind a subject without repeating the original search. Test whether it helps someone explain how a decision changed.

**Between conversations.** Prioritized Inbox can show a message that needs attention. A promise you made in email may have been fulfilled in a different chat. Brief should help you notice the possible loose end, inspect both exchanges, and decide whether anything is still owed. An incorrect reminder in that situation costs trust.

These are product directions. The former automatic Brief cards and Topics are retired. The open question is which of these needs the current Contact, Inbox, Search, and Ask views can meet well enough on their own.

## Product Principles

- **Start with the person.** A name and a rough memory should be enough to begin. Let the user correct an identity and return to the original exchange.
- **Let the user define importance.** A quiet conversation can matter more than a busy channel. Show which priority or attention rule brought a conversation forward, and keep the wider Inbox available for review.
- **Show the limits of the evidence.** An account may be disconnected, an import incomplete, or a file unavailable. A missing reply in the records Brief holds is insufficient evidence that someone never replied.
- **Keep the user in control.** Imports and Ask tools are read-only. The user chooses accounts, attention rules, and provider actions. Keep the destination visible when a reply could go through several accounts.
- **Make data use understandable.** Brief stores imported records locally. A cloud Ask backend receives the question and supporting records. Connected Drive search and optional background priority matching also use network services. [Privacy and provider actions](../website/pages/privacy.md)

## Platform

web

Brief is an Electron desktop app with a web-based interface. macOS has the established native workflow. Windows ARM64 parity is still in validation. [Platform setup](../website/pages/platform-setup.md)

## Evidence on Hand

The vision began with the founder’s experience of reconstructing conversations across tools. That experience identifies a problem worth testing. It does not establish how often other people have it or whether Brief saves them time.

For the next round of user research, ask participants to bring a busy day’s Inbox and name what mattered to them that day. Compare the conversations they would act on with the ones Brief surfaced. Record both missed requests and distractions. For one request, observe whether they can recover the earlier decision and its source, how long that takes, and which other apps they open. Look for people returning to do the same job again the following week.
