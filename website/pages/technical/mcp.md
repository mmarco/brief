# What Ask can read through MCP

Brief runs a Model Context Protocol (MCP) server named `brief` inside the desktop app. Ask calls it in-process. There is no public endpoint to configure in an external MCP client. The model selected in Settings sees the tool results used to answer a question. With a cloud backend, that can include source text.

<DiagramFigure name="ask" title="From a question to a citation" :height="384" />

## The nine tools

| Tool | Use it to answer | Detail |
| --- | --- | --- |
| `brief_context` | “What data is available?” | Refresh the context supplied with a question, including local time, source coverage, indexing progress and semantic search readiness. |
| `search` | “Which notes mention Orchid handoff?” | Rank matching records and return indexed file matches separately with revision and page citations. Quotes require a phrase. Set `people: false` for a topic-only search. |
| `get_record` | “What does this note or PDF page say?” | Read records by ID, or use an exact file reference to read up to five adjacent indexed pages. For Drive files the user asks about, `read_files` can fetch current text from Google. |
| `list_records` | “Which messages arrived in this conversation last week?” | Page through scoped records. File coverage is reported separately from the record listing. |
| `list_threads` | “Which conversation is the Orchid channel?” | Find mail or chat threads and return an identifier that other tools can use to scope a read. |
| `count_records` | “How many unread Inbox messages arrived last week?” | Count matching records across the scope. File and page coverage is separate and does not change the record total. |
| `find_people` | “Which Contacts are named Alex?” | Resolve a person by name or list people in a group, then use the matching Contact ID. |
| `get_contact` | “What does Brief know about this Contact?” | Read the selected Contact’s details, including known identities, groups and relationship information. |
| `calendar_range` | “What meetings are scheduled for Thursday?” | Read Apple and Google calendar occurrences in a bounded date range. Ask uses the wording of the question to select relevant occurrences. |

## From a question to a citation

Suppose the user asks, “What review date does my Orchid handoff note give?” Ask can use `search` to find the note, then pass its record ID to `get_record` to read the relevant text. Brief records which source version supplied that text. The answer can cite the note so the user can open its supporting evidence. For a count or a calendar inventory, the model can go straight to the corresponding tool.

For an image or PDF question, `search` returns file matches with the exact revision and matching page. Ask can use `get_record` with that file reference, page and limit to read bounded native text, OCR and visual description. A cover page can lead to an interior page; the answer must cite the interior page that supplies the claim. A citation opens the live page in Knowledge while that revision remains available. A saved excerpt remains available after a replacement if the source evidence is still authorized.

## Access and limits

- The tools accept typed arguments and apply record eligibility and account scope. A known ID alone does not grant access. For example, loss of access to a Drive file also withholds its evidence from subsequent model replay.
- For questions such as “Which messages had images?”, the record tools can filter on source-reported attachment metadata. They do not return private file paths or bytes. Unknown attachment coverage leaves the question open.
- A file reference never grants access by itself. Brief checks the current file revision and account scope before a read, then checks that a cited page was sent on the chat branch. Removing a managed file or deleting source evidence from Brief removes its saved file evidence.
- Ask can read and summarize. Sending mail or messages requires a separate explicit user action in a composer. A missing key for the selected cloud backend stops the request.

To inspect what an earlier answer actually received, see [Ask conversations and saved evidence](../ask-evidence).

The tool registry and input schemas live in `src/mcp/server.ts`, the transport in `src/mcp/inProcess.ts`, and the handlers in `src/mcp/tools/`. For exact filters, date rules, pagination and evidence handling, read `openspec/specs/brief-mcp-tools/spec.md` in the checkout.
