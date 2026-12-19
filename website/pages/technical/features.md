# How Brief’s features use the data

One message can appear in several places. Content shows the imported record. Inbox decides whether it belongs in a conversation that needs attention. Search can find its words, and Ask can cite the version it read. Each view answers a different question about the same source.

| Feature | What determines the result | Start in the checkout |
| --- | --- | --- |
| Content and media | Each source has its own record reader. A message can have an imported body and attachment metadata before a private file copy is ready to open. | `src/db/source/sourceInspection.ts`, `docs/designs/reader-media.md` |
| [Knowledge](../knowledge) | Find held notes, message attachments, Drive records and files added to Brief. Each item keeps its origin. | `src/db/knowledge/` |
| Inbox and Chat | Inbox applies membership and unread rules, then groups qualifying messages by conversation within an account. Chat shows held conversation history, including surrounding messages that did not qualify for Inbox. | `src/db/inbox/`, `src/db/chat/`, `docs/chat.md` |
| People | Contact projection gathers identities and interactions across sources. A name seen only in a message can be a suggestion. Recognition and the user’s explicit choices determine how Brief presents that person. | `src/db/contacts/`, `docs/contacts.md` |
| [Search](./indexing) | SQLite FTS5 matches indexed text. When local embeddings are available, Brief can also rank by meaning. Quoted words constrain both paths to the phrase. With Google Drive connected, the desktop Search UI also sends the typed query to Google to find text inside files. | `src/db/rag/`, `docs/search.md` |
| Ask | The model selected in Settings can request eligible records through nine read-only tools. A citation ties the answer back to the record version supplied to the model. | `src/ask/`, `src/mcp/`, `docs/ask.md` |
| [Priorities](./priorities) | When enabled, priority matching uses the selected AI vendor. On OpenRouter, a Shortlist model ranks eligible messages first. Other vendors check the 80 most recent eligible messages. The Matching model then classifies them in 2 waves. | `src/main/priorities/`, `docs/priorities.md` |

## Trace a missing result

Suppose **Orchid handoff** appears in Content but a search for its title returns nothing. Its presence in Content establishes that the source repository has a record. Check indexing progress and whether the record is eligible for retrieval. For an Obsidian note, exclusion in the vault can make a stored note unavailable to Search and Ask. An empty search result alone tells you little about the connector.

[Trace the ingestion steps](./ingestion) or [inspect the MCP tools Ask can use](./mcp).
