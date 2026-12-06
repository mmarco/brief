# Prove a connector with a fixture

Follow a known note through Brief before adding a source of your own. The Obsidian fixture contains `Projects/Launch Plan.md`. Its body includes the distinctive word `zebrafinch`. That gives you a way to check both the imported source record and the search index derived from it.

## Run the existing proof

Use a [prepared desktop checkout](./platform-setup) for the commands below. The Electron fixture uses an owned profile. You do not need a personal vault, provider login or model key for this example.

1. Inspect `seeds/obsidian-fixture/vault/Projects/Launch Plan.md`. Keep the checked-in input intact. To experiment with changed files, use a temporary copy of the vault.
2. Run the focused connector and payload tests from the repository root:

   ```sh
   npm exec -- vitest run src/connectors/obsidian/source-connector.test.ts src/source/payloads/obsidian.test.ts
   ```

   The connector tests exercise filesystem changes with an isolated vault. The payload tests check the contract consumed by ingestion. A passing mapper or validator alone does not establish that the UI can retrieve the note.
3. Run the fixture through the desktop boundary:

   ```sh
   npm run test:e2e:targeted -- --spec=e2e/obsidian.spec.ts
   ```

   To inspect the same fixture yourself, use the [isolated-profile guide](./isolated-profile). Connect Obsidian, find **Launch Plan** in Content, then search for **zebrafinch**. A title in Content proves the source repository has a row. A body-word hit on the same record also exercises retrieval.

<DiagramFigure name="fixture-proof" title="What each fixture check proves" :height="344" />

## Apply the pattern to a new source kind

| Owner | What to implement and verify |
| --- | --- |
| Source contract | Add the kind to `src/source/kinds.ts` and register its versioned payload and validator in `src/source/payloads/`. Include a valid fixture and a refusal case for each validation error. |
| Acquisition | Implement `Connector<SourceEnvelope>` in `src/connectors/`. Drive the real connector or client against synthetic input. Assert the account, source identity, mutation and checkpoint in its envelope. Database writes belong to ingestion. |
| Storage and retrieval | Register the kind in a stamped migration, implement the source repository and register it in `src/db/source/sourceRetrieval.ts`. Verify a stored record and a distinct body-word search hit. |
| Desktop integration | Wire the backfill driver, boot and scheduling rules, display descriptor, Content detail or cards reader, and retention module. Follow `docs/CONNECTORS.md` for the complete registration list. Run `npm exec -- vitest run tests/sourceRegistries.test.ts` to catch missing registrations. |

For a repeat import, assert that the same source identity still produces one record. Include a changed item and the source’s documented removal or exclusion behavior. If Content has the expected record but Search misses it, inspect eligibility and projection progress before changing acquisition. [How ingestion works](./technical/ingestion) · [Indexing and embeddings](./technical/indexing)
