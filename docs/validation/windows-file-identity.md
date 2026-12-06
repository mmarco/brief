# Windows file identity and private-copy checkpoint

This checkpoint implements task 19 on native Windows ARM64 in the existing managed worktree. The filesystem is NTFS. It does not establish packaged-app, real-account, native Mac, or full product readiness.

## Verified file ownership

The existing source-file safety owner uses the shared contained-file opener on Windows. Every ancestor is checked, including ancestors above the declared root. Windows reparse points, alternate streams, drive-relative paths, UNC/device paths and an unverified final physical path are refused. The returned descriptor belongs to its caller; failed verification closes it. Reads, hashes, bounded format detection, exports and media reopens use the verified descriptor and identity.

A small Node-API 8 adapter obtains the physical volume and 128-bit file ID and final path from the actual handle. It borrows libuv descriptor handles; temporary path-inspection handles close through RAII. It supports the pinned native ARM64 Node and Electron runtimes. It neither acquires provider data nor exposes paths to the renderer.

The existing private SQLite file metadata uses exact canonical Windows integer tokens, retained as TEXT by INTEGER-affinity columns. Real tests cover values beyond JavaScript's safe integer range and the maximum uint64. Before existing inode-based owners use an identity, the native 128-bit ID must project exactly to the existing uint64 inode contract; otherwise verification refuses it. No truncated or hashed identity substitutes for a physical file ID. Mac numeric metadata and existing no-follow syscalls remain intact.

WhatsApp requests serialize exact nonnegative64-bit numeric JSON. Task22's exact fork inspection found signed64 Go fields, so native helper range compatibility must be reconciled and verified there; task19 fixture checks do not establish that range. Serialization and canonical authorization digests preserve exact integers; fixture parsing compares bigint descriptor facts. Private database tokens never become a new helper command or protocol schema. Actual Windows helper acceptance remains task 22.

## Replacement and tests

The shared bounded Windows replacement helper retries only EPERM, EACCES and EBUSY. It never deletes the previous destination as a retry strategy. Real exclusive Win32 sharing locks prove refusal preserves both copies and a later released lock permits atomic publication. The Mac path retains a single rename.

Linked-ancestor tests use real Windows junctions, and permission tests use DACL checks. Mac symlink and private-mode assertions remain. A compiler/source-bound ARM64 lock fixture avoids repeatedly compiling and launching a cold fixture inside a five-second phase budget. Five consecutive original-host runs passed. Diagnostic traces did not establish a lost status frame; no diagnostic host code is shipped.

Observed test-first failures, detailed commands and logs are retained in this worktree's ignored execution ledger. Final aggregate results and provenance are recorded in the companion runtime JSON. Native Mac validation is explicitly deferred; final cross-platform gates remain open.

## Build provenance

The required native rebuild verifies the local optional package link and lock before using a cached output. Four pinned Node 24.22 headers are checked against hashes from the official tag. The recipe binds source, loader, builder, manifest, headers and compiler. Compilation stages a PE ARM64 binary and promotes only a verified output. Reproducibility across two owned roots and preservation of the previous binary on compiler/link/header failure are covered by real builder tests.

Windows handle/path semantics follow [FILE_ID_INFO](https://learn.microsoft.com/en-us/windows/win32/api/winbase/ns-winbase-file_id_info), [GetFinalPathNameByHandleW](https://learn.microsoft.com/en-us/windows/win32/api/fileapi/nf-fileapi-getfinalpathnamebyhandlew), [GetLongPathNameW](https://learn.microsoft.com/en-us/windows/win32/api/fileapi/nf-fileapi-getlongpathnamew), and [libuv descriptor ownership](https://docs.libuv.org/en/v1.x/fs.html).

The risk scan's complexity and I/O-loop findings were inspected: ancestor checks must cover each path component before and after opening; replacement attempts are bounded; downloads cover four exact headers; native calls check each failure and retain explicit handle ownership. The cache-validation catch intentionally rebuilds rather than trusting an absent or invalid stamp. These are recorded review decisions, not a claim of final branch-review approval. The complete suite remains a required gate.

No real Brief profile, provider account, send, or model runtime was used for this checkpoint.
