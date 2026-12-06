## ADDED Requirements

### Requirement: Platform-specific Codex environment configuration

The reviewed project-local environment definition SHALL use the installed app's actual schema, supply Windows setup and useful verification/dev actions, and retain the Mac setup contract. Git SHALL track only the reviewed environment definition while keeping private Codex state ignored. Full development readiness SHALL require actual fresh-worktree setup, tool/index resolution and an isolated runtime launch.

#### Scenario: Newly created managed worktree

- **WHEN** Codex creates a new worktree with the reviewed environment definition
- **THEN** its Windows setup action runs against that worktree and readiness reflects actual dependency/resource/runtime outcomes

#### Scenario: Uncached offline dependency

- **WHEN** a required package is unavailable from both the network and the verified local cache
- **THEN** setup fails truthfully and does not describe a partial cached preparation as a completed install
