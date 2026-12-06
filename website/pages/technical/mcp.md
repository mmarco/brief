# What Ask can read through MCP

Brief runs a Model Context Protocol (MCP) server named `brief` inside the desktop app. Ask calls it in-process. There is no public endpoint to configure in an external MCP client. The model selected in Settings sees the tool results used to answer a question. With a cloud backend, that can include source text.

<DiagramFigure name="ask" title="From a question to a citation" :height="384" />

## The nine tools

| Tool | Use it to answer | Detail |
| --- | --- | --- |
| `brief_context` | “What data is available?” | Refresh the context supplied with a question, including local time, source coverage, indexing progress and semantic search readiness. |
| `search` | “Which notes mention Orchid handoff?” | Rank matching records. Quotes require a phrase. Set `people: false` for a topic-only search. |
| `get_record` | “What does this note actually say?” | Read eligible records by ID. For Drive files the user asks about, `read_files` can fetch current text from Google and bind the read to a source version. |
| `list_records` | “Which messages arrived in this conversation last week?” | Page through a scoped set. Filters can narrow the result by source, time, thread or Inbox state. |
| `list_threads` | “Which conversation is the Orchid channel?” | Find mail or chat threads and return an identifier that other tools can use to scope a read. |
| `count_records` | “How many unread Inbox messages arrived last week?” | Count the matching records across the scope. Counting one visible result page can understate the total. |
| `find_people` | “Which Contacts are named Alex?” | Resolve a person by name or list people in a group, then use the matching Contact ID. |
| `get_contact` | “What does Brief know about this Contact?” | Read the selected Contact’s details, including known identities, groups and relationship information. |
| `calendar_range` | “What meetings are scheduled for Thursday?” | Read Apple and Google calendar occurrences in a bounded date range. Ask uses the wording of the question to select relevant occurrences. |

## From a question to a citation

Suppose the user asks, “What review date does my Orchid handoff note give?” Ask can use `search` to find the note, then pass its record ID to `get_record` to read the relevant text. Brief records which source version supplied that text. The answer can cite the note so the user can open its supporting evidence. For a count or a calendar inventory, the model can go straight to the corresponding tool.

## Access and limits

- The tools accept typed arguments and apply record eligibility and account scope. A known ID alone does not grant access. For example, loss of access to a Drive file also withholds its evidence from subsequent model replay.
- For questions such as “Which messages had images?”, the record tools can filter on source-reported attachment metadata. They do not return private file paths or bytes. Unknown attachment coverage leaves the question open.
- Ask can read and summarize. Sending mail or messages requires a separate explicit user action in a composer. A missing key for the selected cloud backend stops the request.

To inspect what an earlier answer actually received, see [Ask conversations and saved evidence](../ask-evidence).

The tool registry and input schemas live in `src/mcp/server.ts`, the transport in `src/mcp/inProcess.ts`, and the handlers in `src/mcp/tools/`. For exact filters, date rules, pagination and evidence handling, read `openspec/specs/brief-mcp-tools/spec.md` in the checkout.
