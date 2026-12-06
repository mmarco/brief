# Change the schema safely

Start with the data you must preserve. A source record, its versions, an account checkpoint and a user-authored draft all have different owners. The search index can be rebuilt from eligible source records. Rebuild only the derived state that the change invalidates.

## Add the migration

1. Read `LATEST_SCHEMA_VERSION` and `MIGRATIONS` in `src/db/index.ts`, then locate the owner of the table you need to change. Check the latest migrations on your actual base. Choose an unused version and name.
2. Add the SQL under `src/db/migrations/` and register it in `MIGRATIONS`. Have the migration insert its own version row into `schema_migrations` inside the transaction. The runner checks the stamp. It applies versions missing from that table, even when a higher-numbered version is present.
3. If you must rebuild a referenced parent table, use the runner’s `foreignKeysOff` option for that migration. Dropping a parent with cascades enabled can remove its children. Preserve the keys and dependent rows and verify referential integrity. Use a precheck when an unsafe input must be refused before any pending migration starts.
4. Update the schema version in its owner and the migration history in `docs/migrations.md`. Preference migrations have their own version and owner. Change them only if the saved preference format changes.

## Prove the upgrade with owned data

Create an isolated test database at the predecessor schema. Seed a representative parent and child, relevant account scope, and any version or checkpoint the change touches. Run the real migration runner. Assert the new shape, the preserved identities and values, and the version stamp. Reopen the migrated database and check that no data is duplicated or lost. Include an older input that lacks the new field when that is a supported upgrade.

Use `npm exec -- vitest run src/db/migrationGuards.test.ts` for the existing stamp and compatibility guards, alongside your migration-specific test. The guard suite cannot establish that your new SQL preserves a particular row. For the app-level refusal path, use `npm run test:e2e:targeted -- --spec=e2e/profile-too-new.spec.ts`.

When an older build encounters a newer profile, Brief probes it read-only and refuses to start before workers or writes begin. Use a compatible build or a fresh [isolated development profile](../isolated-profile). Editing a version stamp or launching an older build on a personal profile is not a downgrade procedure. See `openspec/specs/profile-compatibility/spec.md`.
