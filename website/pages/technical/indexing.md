# Indexing and embeddings

Search and Ask share an index derived from imported records. Brief can answer a keyword query as soon as eligible text reaches the index. Semantic search adds a local model that can match wording with similar meaning.

<DiagramFigure name="indexing" title="Two ways to find a passage" :height="372" />

## From one record to searchable chunks

1. After [ingestion](./ingestion) commits a change, the retrieval worker reads the eligible source version through `src/db/source/sourceRetrieval.ts`. It builds one document from the title, body or preview, participants and searchable metadata.
2. The indexer hashes that text to avoid repeating unchanged work. It divides the document into overlapping paragraph chunks and stores the chunks in SQLite. An FTS5 index supports keyword lookup. Chunking lets a passage in a long note match on its own.
3. If the user enables embeddings, the worker sends batches of chunks to the local Nomic Embed Text v1.5 model through Ollama. Each chunk gets a 768-dimensional vector. The worker uses the SQLite vector extension, `sqlite-vec`, for similarity search. Foreground searches take precedence over background embedding.
4. At query time, hybrid search combines the keyword and vector rankings using reciprocal rank fusion. Brief checks the record's eligibility and revision and returns one result per record, using its best matching passage. A quoted phrase is required even for semantic matches.

For example, searching for `renewal` can find that word in a note. With embeddings ready, `extend the agreement` can also surface a passage about renewal. Searching for `"extend the agreement"` requires those words as a phrase.

## Readiness and fallback

A fresh profile can use keyword search immediately. Brief prepares Nomic Text and Vision automatically when it finds eligible files. On macOS and Windows ARM64, Brief uses a compatible local Ollama server or starts its own private server for text embeddings. Vision runs locally through ONNX. The AI provider selected for Ask stays independent of this runtime.

If the model or vector extension is unavailable, hybrid search falls back to lexical results and reports a warning. Disabling embeddings keeps the stored vectors. Changing the model artifact invalidates them. Rebuilding the derived index preserves source records and import checkpoints.

When a note appears in Content but a query misses it, check eligibility, then indexing progress, then model readiness. An empty result during indexing does not establish that the source lacks the note. The `brief_context` [MCP tool](./mcp) reports indexing and semantic readiness. A connected Drive account also has a separate online lookup in desktop Search.

For ranking and storage, see `src/db/rag/` and `docs/search.md`. The model lifecycle is specified in `openspec/specs/embedding-model-settings/spec.md`.
