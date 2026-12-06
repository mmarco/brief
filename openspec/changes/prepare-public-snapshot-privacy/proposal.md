# Proposal

## Why

A contributor can identify the maintainer's live accounts and workstation from tracked source, tests and validation records. The Apple Mail QA guard also embeds a real destination. Prepare the tracked inputs for a reviewed public snapshot with a fresh history.

## What Changes

- Read the single permitted Apple Mail QA recipient from explicit maintainer-local configuration. Keep the independent per-run authorization.
- Replace personal identifiers in retained contributor materials and tests. Preserve the distinction between live observations and synthetic examples.
- Review images and nested archives selected for export. Record exclusions in the private preparation record.

## Capabilities

### Modified Capabilities

- `email-compose` gains a configuration requirement for development-only Apple Mail QA dispatch.

## Impact

The change affects native Mail QA authorization, real-account test setup and the public file selection. Its tests use isolated profiles and fake delivery. The change requires no new provider permissions, outbound destinations in normal operation, or macOS bundle identity changes. The maintainer owns the separate license commit.
