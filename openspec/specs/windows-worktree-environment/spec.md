# windows-worktree-environment Specification

## Purpose

Defines verified local Windows developer tooling, skills, isolated worktree dependencies and indexes, explicit setup stages and safe verification profiles.

## Requirements

### Requirement: Read-only machine readiness report

The Windows developer environment SHALL provide a read-only doctor that separately reports tool installation, architecture, skill availability, MCP connection evidence, index freshness, dependency readiness, app runtime readiness and parity acceptance. It SHALL NOT infer one state from another, expose secret values, install software or open a Brief profile.

#### Scenario: App-managed Node without machine npm

- **WHEN** Codex supplies Node but the ordinary developer environment lacks npm
- **THEN** the report identifies that distinction and does not declare the machine or app ready

#### Scenario: Configured but disconnected index server

- **WHEN** an MCP entry exists without successful connection evidence
- **THEN** configuration is reported separately from connection and indexed-read readiness

### Requirement: Verified resumable machine preparation

Machine preparation SHALL install versioned tools from verified sources, record target architecture and resumable outcomes, preserve unrelated configuration and the last verified installation, and report blocked elevation/restart or failed verification as incomplete. Setup SHALL NOT install a model or silently weaken operating-system policy.

#### Scenario: Fresh machine prerequisites

- **WHEN** preparation runs on a machine without the required developer tools
- **THEN** it SHALL establish standalone Node/npm, supported Python/uv, Git for Windows, GitHub CLI, ARM64 compiler/SDK prerequisites, OpenSpec and both repository index tools
- **AND** additional helper-build tools SHALL follow actual inspected build recipes

#### Scenario: Interrupted download or failed digest

- **WHEN** a tool download is interrupted or fails verification
- **THEN** no unverified artifact is promoted, the prior verified installation remains usable and setup reports the exact incomplete component

#### Scenario: Repeated preparation

- **WHEN** preparation runs again with the required verified versions already installed
- **THEN** it preserves unrelated PATH/configuration and does not redundantly reinstall those tools

### Requirement: Required skills and local index tooling

The environment SHALL verify the repository-required Superpowers/OpenSpec skills and referenced resources from both the primary checkout and linked worktrees. It SHALL preserve unrelated installed skills/plugins. repowise and jCodeMunch SHALL be configured with verified executable paths, without overwriting unrelated MCP settings or agent instructions. Indexing SHALL remain local, no-prose, no-provider-key and no-sharing according to the repository's rules.

#### Scenario: Plugin cache version changes

- **WHEN** a required plugin skill moves to a new installed version directory
- **THEN** discovery uses configured installed roots rather than a stale hardcoded cache path, or truthfully identifies the missing resource

#### Scenario: Native parser unavailable

- **WHEN** an index dependency cannot run natively on Windows ARM64
- **THEN** an explicitly recorded isolated x64 index-tool environment may be used without mixing application native modules or claiming an x64 app proves ARM64 support

### Requirement: Worktree-owned index identity and refresh

Each worktree SHALL resolve its canonical root, per-worktree Git directory, common Git directory and HEAD before index operations. Initialization and refresh SHALL produce results for that worktree's actual code. Hook setup SHALL preserve existing content and integrate post-merge, post-checkout, post-rewrite and post-commit exactly once. Background refresh SHALL serialize work for the same worktree without blocking Git on indexing or downloading dependencies/models.

#### Scenario: Two branches with different symbols

- **WHEN** two worktrees point to commits containing different symbols
- **THEN** each index resolves its own symbol/commit and their refresh locks/logs do not collide

#### Scenario: Linked worktree Git file

- **WHEN** the worktree's `.git` is a file
- **THEN** setup uses the resolved Git directory and never treats that file as the hooks/log directory

### Requirement: Explicit worktree setup stages

Windows worktree setup SHALL offer an explicit index-only mode and a full mode. Index-only mode SHALL not claim dependency/app readiness. Full mode SHALL run the locked install and required platform/native/resource checks, initialize the worktree indexes and return a nonzero result when a required component is unavailable. Each worktree SHALL own its mutable dependencies, native outputs and installed resources; only verified immutable download caches may be shared.

#### Scenario: Current Darwin-only manifest

- **WHEN** full setup runs before required platform-aware dependency changes exist
- **THEN** it reports an actionable incomplete setup rather than using forced installation or reporting success

#### Scenario: Different target architecture

- **WHEN** another worktree uses a different Node/Electron architecture
- **THEN** its `node_modules`, native outputs and staging are independent

### Requirement: Secrets and verification profiles remain separate from setup

Worktree setup SHALL NOT copy `.env`, OAuth credentials, provider helper stores or a real profile. Existing explicitly documented environment fallback MAY remain in effect without duplication. Automated setup/verification launches SHALL use explicitly owned profiles and validate their ownership before cleanup. Normal explicit user launches retain the app's normal profile behavior.

#### Scenario: Concurrent worktree apps

- **WHEN** two worktree verification launches run concurrently
- **THEN** they use distinct owned profiles and do not open or mutate the user's normal profile

### Requirement: Indexed implementation activation

Before a Windows implementation slice begins, its readiness record SHALL bind existing owners to exact indexed symbols, source HEAD, risk checks and existing tests, and name its test-first acceptance. Required input artifacts SHALL have verified provenance and hashes. Pending predecessors and inaccessible fork/source/toolchain evidence SHALL prevent activation.

#### Scenario: Producer has no future output yet

- **WHEN** a producer has verified source, recipe, tests and required inputs but has not produced its Windows output
- **THEN** producer activation may pass while that output remains unverified with no invented checksum, and a consumer requiring it remains blocked

#### Scenario: Missing private fork

- **WHEN** the exact Brief fork cannot be read and its Windows recipe cannot be verified
- **THEN** its producer remains blocked with the missing repository/revision/recipe evidence named, without substituting an upstream helper

#### Scenario: Only an install slice is ready

- **WHEN** machine/index readiness is verified but the current manifest prevents application dependency installation
- **THEN** the built-in-runner install slice may activate and full development/runtime/parity readiness remains false
