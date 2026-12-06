# windows-platform Specification

## Purpose

Defines Brief’s native Windows ARM64 development, runtime, platform safety and local packaging foundation while full source and model parity acceptance remains separate.

## Requirements

### Requirement: Native ARM64 Windows acceptance

Brief SHALL support native Windows ARM64 development and packaged runtime acceptance. An isolated x64 environment MAY support a documented tooling investigation but SHALL NOT satisfy native application acceptance. Exact locked runtime/build native dependencies SHALL be verified by actual operations, including SQLite WAL/FTS and sqlite-vec queries, rather than import or file-presence checks alone.

#### Scenario: Wrong native architecture

- **WHEN** an application component has an incompatible architecture or a required DLL is missing
- **THEN** verification fails with the named component and does not declare ARM64 support complete

### Requirement: Platform-aware installation and development launch

Windows SHALL use one locked `npm ci` installation without required Darwin-only native builds. macOS SHALL continue verifying its required native bindings. `npm run dev` SHALL dispatch through the platform's supported launcher using absolute worktree entry/resource paths and literal arguments; macOS SHALL retain the existing shared bundle and LaunchServices behavior without unnecessary re-signing.

#### Scenario: Worktree path contains spaces and Unicode

- **WHEN** development runs from such a Windows worktree
- **THEN** it builds/launches that worktree and forwards the renderer address/arguments without shell interpretation

### Requirement: Apple acquisition is excluded by main capability checks

Windows SHALL exclude Apple Mail, Apple Notes, Apple Calendar, Apple Contacts and iMessage acquisition/native actions. Main SHALL reject unsupported source operations before loading bindings, reading Apple stores, spawning Apple helpers or requesting macOS permissions, independently of renderer presentation. Stored source kind registrations and readable held test evidence SHALL not be deleted merely because the platform cannot acquire that source.

#### Scenario: Direct unsupported connect IPC

- **WHEN** a renderer requests an iMessage connection on Windows
- **THEN** main returns the fixed unsupported-platform failure without an Apple effect

### Requirement: Exact Windows helper contracts and owned descendants

The app SHALL select pinned Windows helper artifacts by explicit platform/architecture/version/hash and provenance. gog and the Brief wacli/slacrawl forks SHALL preserve every command/schema the app currently requires. Failed installation SHALL retain the last verified artifact. Cancellation, Disconnect and quit SHALL await owned helper descendants without terminating unrelated processes. Uncertain writes SHALL not be redispatched automatically.

#### Scenario: Upstream helper lacks a Brief extension

- **WHEN** an available upstream executable lacks required recovery or erase commands
- **THEN** it is not accepted as a substitute for the Brief fork

#### Scenario: Child process exits but grandchild remains

- **WHEN** cancellation ends a parent while an owned descendant still holds a store or file
- **THEN** settlement remains incomplete until that descendant exits, and unrelated processes remain alive

### Requirement: Existing credentials and provider authorization boundaries

Windows SHALL retain main-owned safeStorage encryption for OAuth and Slack credentials, the current scoped WhatsApp linked-store exception, provider account/generation fences and separate read/write consent. The port SHALL not add a plaintext fallback, import Mac-encrypted credentials, expand provider write operations or change the chosen Ask backend/privacy-context routing.

#### Scenario: Outlook write consent denied

- **WHEN** a Windows account retains read access but writing is denied or needs admin approval
- **THEN** reads remain available and provider writes remain blocked under the existing consent state

### Requirement: Windows verified files and reservations

The existing shared file owners SHALL enforce containment, stable opened-file identity, legal local filenames and durable noncolliding reservations on Windows, including reparse points/junctions, case comparisons, reserved names, alternate data streams and sharing locks. Source bytes/metadata and the last verified copy SHALL survive failed replacement. File-action IPC SHALL continue to carry stored IDs rather than renderer paths.

#### Scenario: Reserved source filename

- **WHEN** a provider attachment is named `CON.txt`
- **THEN** its local copy receives a legal reserved name while the original source filename and bytes remain unchanged

#### Scenario: Junction or replaced authorized path

- **WHEN** access would escape through a reparse point or use a replacement identity
- **THEN** the resource is refused rather than trusting POSIX-only flags

### Requirement: Packaged Windows parity and profile preservation

An unpacked ARM64 build and per-user Windows installer SHALL contain the correct helpers, media resources, native addons/extensions and DLLs, work without developer tools on PATH, and preserve profile data during install/update/uninstall. A local unsigned build SHALL not be described as signed distribution; public signing/publication remains a separate release step.

#### Scenario: Installed app without developer PATH

- **WHEN** the packaged app launches with development tool locations removed from PATH
- **THEN** its workers, native modules and required resources work from the package

### Requirement: Windows memory statistics remain scoped to requested roots

Windows memory sampling SHALL count requested process roots and their reachable descendants once. An unrelated ancestry cycle SHALL NOT make those statistics unavailable. Walks SHALL remain bounded. Invalid requests and actual snapshot or selected-process sampling failures SHALL retain their unavailable result, distinct from a valid empty sample.

#### Scenario: Unrelated PID ancestry cycle

- **WHEN** a valid requested root has readable working-set statistics and an unrelated process chain contains a cycle
- **THEN** the sample includes the requested root and its reachable descendants, excludes the unrelated chain, and remains available

#### Scenario: Requested root is reachable through a cyclic snapshot

- **WHEN** a row reaches a requested root before its ancestry repeats
- **THEN** that row remains selected and overlapping requested roots do not count it twice

#### Scenario: Statistics are unavailable

- **WHEN** a request is invalid, the snapshot fails or a selected live process cannot be measured
- **THEN** sampling remains unavailable rather than reporting zero
