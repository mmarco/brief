# Tasks

Base the isolated candidate on private main at `5b7b3a80`. Use `appleMailQa.ts` for the independent local recipient. Use the existing Google `ensureScope(accountKey)` path to reject the wrong verified identity before acquisition. Run focused Vitest checks for both QA owners and the compose bindings.

## 1. Candidate and QA authorization

- [x] 1.1 Record the private base commit. Inventory tracked uses of the confirmed personal values. Keep the values outside the change record.
- [x] 1.2 Add failing authorization tests beside the native Mail QA owner. Cover a missing setting, malformed input, manifest mismatch, outgoing mismatch and an exact match.
- [x] 1.3 Run the focused tests and confirm the expected failures. Update the existing authorization owner and its main-process caller.
- [x] 1.4 Verify rejection of extra recipients, manifest-only authorization, unsafe profiles and packaged execution. Run the owner and binding tests with fake delivery.
- [x] 1.5 Locate live-account QA tests with fixed identities. Verify missing and mismatched expected-account cases using fakes. Replace fixed values and rerun the affected checks.

## 2. Text and media

- [x] 2.1 Replace personal identifiers in retained tests and documentation. Preserve identity relationships, evidence provenance and historical outcomes.
- [x] 2.2 Inventory candidate images and archives. Inspect retained images visually. Inspect nested archive members or exclude the archive.
- [x] 2.3 Record exclusions outside the export. Resolve references from retained docs, tests and build inputs.

## 3. Snapshot verification

- [x] 3.1 Assemble the reviewed files in an isolated local destination. Verify the manifest against the candidate and exclude private history and configuration.
- [x] 3.2 Scan the candidate with redacted output. Compare known personal values locally. Review filenames, generated assets and image findings.
- [ ] 3.3 Run affected tests, link checks and repository gates for the candidate. Record the verified commit, commands, platform limits and unresolved findings.
