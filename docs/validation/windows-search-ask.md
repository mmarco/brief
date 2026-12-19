# Windows Search and Ask checkpoint

Native ARM64 checkpoint based on 4a92ae0c, 2026-10-20.
The combined Search/Ask/Obsidian regression run passes 245 tests with two
explicit Windows file-symlink privilege skips. Search's original targeted
baseline passed 66 tests.

The real sqlite-vec extension runs semantic retrieval in an owned Unicode NTFS
profile, including close/reopen. Its test embedder produces deterministic
vectors; it does not establish Nomic model compatibility. Existing scope and
hybrid tests still exercise the real vector extension.

The native app Search E2E passes lexical acquisition, clear lexical fallback,
restart persistence and account deletion. The local backend still refuses
remote hosts before any request. Settings and provider errors now say
"this computer"; backend defaults, independent keys, routing, sampling and
model acquisition remain unchanged.

Read-only bounded probes of default llama-server and Ollama loopback endpoints
both returned ECONNREFUSED. No runtime/model was installed or started.
Actual user-run Windows ARM64 Bonsai generation and Nomic embeddings, cloud
backends and real tool-driven Ask acceptance therefore remain unperformed.
NOTE: simplify-ai-provider-settings removed Bonsai. The local Ask check now
uses the user's own Ollama at `127.0.0.1:11434`.
Task 29 stays incomplete. Fresh Mac and full app gates remain in task 37.
