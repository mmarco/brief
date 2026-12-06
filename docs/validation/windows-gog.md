# Windows ARM64 gog checkpoint

Task 21 uses the exact upstream gogcli v0.40.0 Windows ARM64 release at revision a3065f53c38f31ae1c7e0edfcb5923652ee08d03. The archive checksum was checked against the release's checksums.txt before reading its exact gog.exe entry. The executable checksum and PE ARM64 machine were independently verified.

The verified executable is staged at this worktree's ignored resources/gog/gog.exe. The lock contains its distinct Windows ZIP/executable/revision fields. Both Mac artifact hashes and the legacy installer selection remain unchanged; task 17 owns required platform-aware installation, repair and resource reuse. No binary is committed to Git.

Actual native version, help and full schema commands succeed with an owned empty configuration home and no developer PATH dependency. The schema covers Gmail search pages/full resources, raw messages, Discovery parameters and disk attachments, plus all eight draft create/update/reply/forward/get/list/send/delete operations. Body-file, HTML-file and note-file stdin support and the exact required flags match the existing writer. Reply uses the app's actual no-quote option.

Native negative probes reject an unapproved write command through the exact read allowlist and reject sending through gmail-no-send even when the writer command is explicitly allowlisted. They use a nonexistent test identity and an empty isolated configuration with no credentials; no provider request or real send is authorized or performed.

The final five-file run passes 130 assertions, including the existing client, process, writer and real schema contracts. The compose privacy assertion now inspects the actual Windows DACL while the temporary file exists; Mac retains its exact private-mode assertion through the same test helper. Token/body argv restrictions, HTML/plain MIME handling and temporary-file cleanup remain covered.

Both TypeScript projects and changed-file lint/format checks pass. Mac native execution remains explicitly deferred. No upstream source patch or new Go source build was needed for this published artifact. This checkpoint does not claim live-account, source sign-in, installed-app or full-suite acceptance.

Artifact source: [upstream v0.40.0 release](https://github.com/openclaw/gogcli/releases/tag/v0.40.0). Hashes, native version, schema digest and exact test totals are in the companion runtime JSON.
